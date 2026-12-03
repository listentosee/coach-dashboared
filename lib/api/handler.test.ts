// Tests for `lib/api/handler.ts::apiHandler` — the canonical wrapper for
// route handlers (PAT-API-01). Covers:
// - AuthError → 401 / 403 mapping (regression guard for F37)
// - ApiException subclasses → their declared status code
// - ZodError → 422 with `{code: 'VALIDATION_ERROR', details: <zod-issues>}`
//   (regression guard for F31; previously routes had to catch ZodError manually)
// - Unhandled errors → 500 with sanitised payload (no original message leaked)

import { NextRequest, NextResponse } from 'next/server';
import { describe, expect, it, vi } from 'vitest';
import { z, ZodError } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { success } from '@/lib/api/response';
import { logger } from '@/lib/logging/safe-logger';
import { CredentialUnavailableError } from '@/lib/secrets/errors';
import { ApiException, AuthError, NotFoundError, ValidationError } from '@/lib/errors';

function fakeReq() {
  return new NextRequest('https://example.invalid/api/fixture');
}
function fakeCtx() {
  return {};
}

describe('apiHandler', () => {
  it('passes through a successful response unchanged', async () => {
    const wrapped = apiHandler(async () => NextResponse.json({ ok: true }, { status: 201 }));
    const res = await wrapped(fakeReq(), fakeCtx());
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ok: true });
  });

  describe('AuthError mapping (F37 regression guard)', () => {
    it('AuthError(NOT_AUTHENTICATED) → 401', async () => {
      const wrapped = apiHandler(async () => {
        throw new AuthError('NOT_AUTHENTICATED');
      });
      const res = await wrapped(fakeReq(), fakeCtx());
      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body.error.code).toBe('NOT_AUTHENTICATED');
      expect(body.error.message).toBe('Authentication required');
      expect(body.data).toBeNull();
    });

    it('AuthError(INSUFFICIENT_ROLE) → 403', async () => {
      const wrapped = apiHandler(async () => {
        throw new AuthError('INSUFFICIENT_ROLE');
      });
      const res = await wrapped(fakeReq(), fakeCtx());
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body.error.code).toBe('INSUFFICIENT_ROLE');
    });

  });

  describe('ApiException subclasses', () => {
    it('NotFoundError → 404', async () => {
      const wrapped = apiHandler(async () => {
        throw new NotFoundError('Profile');
      });
      const res = await wrapped(fakeReq(), fakeCtx());
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error.code).toBe('NOT_FOUND');
      expect(body.error.message).toBe('Profile not found');
    });

    it('ValidationError → 422 with details', async () => {
      const wrapped = apiHandler(async () => {
        throw new ValidationError({ field: 'wrong' });
      });
      const res = await wrapped(fakeReq(), fakeCtx());
      expect(res.status).toBe(422);
      const body = await res.json();
      expect(body.error.code).toBe('VALIDATION_ERROR');
      expect(body.error.details).toEqual({ field: 'wrong' });
    });

    it('arbitrary ApiException uses its declared status', async () => {
      const wrapped = apiHandler(async () => {
        throw new ApiException('RATE_LIMITED', 'Too many requests', 429, { retryAfterMs: 5000 });
      });
      const res = await wrapped(fakeReq(), fakeCtx());
      expect(res.status).toBe(429);
      const body = await res.json();
      expect(body.error.code).toBe('RATE_LIMITED');
      expect(body.error.details).toEqual({ retryAfterMs: 5000 });
    });
  });

  it('returns the response envelope for a successful mutation', async () => {
    const wrapped = apiHandler(async () => NextResponse.json(success({ saved: true }), { status: 201 }));
    const res = await wrapped(fakeReq(), fakeCtx());
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ data: { saved: true }, error: null });
  });

  it('maps an unavailable Vault credential to a fixed 503 response', async () => {
    const wrapped = apiHandler(async () => {
      throw new CredentialUnavailableError();
    });
    const res = await wrapped(fakeReq(), fakeCtx());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      data: null,
      error: { code: 'CREDENTIAL_UNAVAILABLE', message: 'Credential unavailable' },
    });
  });

  describe('ZodError → 422', () => {
    const schema = z.object({
      userId: z.string().uuid(),
      role: z.enum(['student', 'teacher']),
    });

    it('catches an unhandled ZodError and maps to 422', async () => {
      const wrapped = apiHandler(async () => {
        // Letting parse() throw — exactly the post-F31-fix flow.
        schema.parse({ userId: 'not-a-uuid', role: 'admin' });
        return NextResponse.json({ ok: true });
      });
      const res = await wrapped(fakeReq(), fakeCtx());
      expect(res.status).toBe(422);
      const body = await res.json();
      expect(body.error.code).toBe('VALIDATION_ERROR');
      expect(body.error.message).toBe('Invalid request data');
      expect(body.error.details).toEqual(['invalid_string', 'invalid_enum_value']);
    });

    it('keeps only issue codes when enum and literal errors contain request values', async () => {
      const fixtureEmail = 'fixture-person@example.invalid';
      const fixtureToken = 'fixture-token-123';
      const schemaWithSecrets = z.object({
        accountEmail: z.enum(['allowed@example.invalid']),
        profileToken: z.literal('expected-fixture-token'),
      });
      const wrapped = apiHandler(async (request) => {
        schemaWithSecrets.parse(await request.json());
        return NextResponse.json(success(null));
      });
      const res = await wrapped(new NextRequest('https://example.invalid/api/fixture', {
        method: 'POST',
        body: JSON.stringify({ accountEmail: fixtureEmail, profileToken: fixtureToken }),
      }), fakeCtx());
      const body = await res.text();
      expect(res.status).toBe(422);
      expect(JSON.parse(body)).toEqual({
        data: null,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid request data',
          details: ['invalid_enum_value', 'invalid_literal'],
        },
      });
      for (const privateValue of [fixtureEmail, fixtureToken, 'accountEmail', 'profileToken']) {
        expect(body).not.toContain(privateValue);
      }
    });

    it('a freshly-constructed ZodError still maps to 422', async () => {
      // Edge: a route could throw a ZodError it constructed manually.
      const wrapped = apiHandler(async () => {
        throw new ZodError([
          {
            code: 'custom',
            path: ['x'],
            message: 'fail',
          },
        ]);
      });
      const res = await wrapped(fakeReq(), fakeCtx());
      expect(res.status).toBe(422);
    });
  });

  describe('unhandled errors → sanitised 500', () => {
    it('returns generic message; original error not leaked', async () => {
      const loggerSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});
      const wrapped = apiHandler(async () => {
        throw new Error('connection to dead-host:5432 refused');
      });
      const res = await wrapped(fakeReq(), fakeCtx());
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error.code).toBe('INTERNAL_ERROR');
      expect(body.error.message).toBe('An unexpected error occurred');
      // Original message must NOT leak to the client.
      expect(JSON.stringify(body)).not.toContain('dead-host');
      // But it IS logged server-side for diagnostics.
      expect(loggerSpy).toHaveBeenCalledWith('Unhandled API error');
      loggerSpy.mockRestore();
    });
  });
});
