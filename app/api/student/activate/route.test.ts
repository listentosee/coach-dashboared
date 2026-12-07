import { captureMessage } from '@sentry/nextjs';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialUnavailableError } from '@/lib/secrets/errors';
import { ScopedIdentityUnavailableError } from '@/lib/supabase/scoped-token';
import { POST } from './route';

vi.mock('@sentry/nextjs', () => ({ captureMessage: vi.fn() }));

const mocks = vi.hoisted(() => ({
  createScopedServerClient: vi.fn(),
  redeemActivationToken: vi.fn(),
  updateUserById: vi.fn(),
  verifyTurnstile: vi.fn(),
  from: vi.fn(),
  readCompetitor: vi.fn(),
  insertActivity: vi.fn(),
  logError: vi.fn(),
}));

vi.mock('@/lib/supabase/scoped-token', () => ({
  ScopedIdentityUnavailableError: class ScopedIdentityUnavailableError extends Error {},
}));
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.createScopedServerClient }));
vi.mock('@/lib/supabase/auth-admin', () => ({ updateUserById: mocks.updateUserById }));
vi.mock('@/lib/auth/turnstile', () => ({
  requestHostnames: () => ['coach.test'],
  verifyTurnstile: mocks.verifyTurnstile,
}));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: mocks.logError } }));
vi.mock('@/lib/students/account', () => ({ redeemActivationToken: mocks.redeemActivationToken }));

const readApproval = vi.fn();
const insertAudit = vi.fn();
const token = Buffer.alloc(32, 1).toString('base64url');
const password = 'synthetic-passphrase';
const handle = 'cg-ab2cd3';
let fixtureClient = 0;
const supabase = { from: mocks.from };

function request(body = { token, password, captchaToken: 'fixture-captcha' }) {
  return new NextRequest('https://coach.test/api/student/activate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-vercel-forwarded-for': `192.0.2.${fixtureClient}` },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  fixtureClient++;
  vi.resetAllMocks();
  readApproval.mockResolvedValue({ data: { is_approved: true }, error: null });
  mocks.createScopedServerClient.mockResolvedValue(supabase);
  mocks.redeemActivationToken.mockResolvedValue({ competitorId: 'fixture-competitor', authUserId: 'fixture-auth' });
  mocks.updateUserById.mockResolvedValue({ error: null });
  mocks.verifyTurnstile.mockResolvedValue(true);
  mocks.readCompetitor.mockResolvedValue({ data: { game_handle: handle }, error: null });
  mocks.insertActivity.mockResolvedValue({ error: null });
  mocks.from.mockImplementation((table) => {
    if (table === 'activity_logs') return { insert: mocks.insertActivity };
    const query = {
      select: (projection: string) => {
        if (table === 'profiles') return { eq: () => ({ maybeSingle: readApproval }) };
        if (projection === 'coach_id') return {
          eq: () => ({ maybeSingle: async () => ({ data: { coach_id: 'fixture-coach' } }) }),
        };
        return query;
      },
      eq: vi.fn(() => query),
      neq: vi.fn(() => query),
      maybeSingle: mocks.readCompetitor,
    };
    return query;
  });
});

describe('POST /api/student/activate', () => {
  it('returns 401 and audits when the coach is unapproved', async () => {
    readApproval.mockResolvedValue({ data: { is_approved: false, email: 'coach@example.invalid' } });
    const response = await POST(request(), {});
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ data: null, error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } });
    expect(mocks.insertActivity).toHaveBeenCalledExactlyOnceWith({
      action: 'student_access_blocked',
      entity_type: 'competitor',
      entity_id: 'fixture-competitor',
      metadata: { surface: 'activate' },
    });
    expect(captureMessage).toHaveBeenCalledExactlyOnceWith('Student access blocked', {
      level: 'warning', tags: { surface: 'activate' },
    });
    expect(mocks.updateUserById).not.toHaveBeenCalled();
  });

  it('verifies the challenge, redeems once, sets the password and returns only the handle', async () => {
    const response = await POST(request(), {});

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ data: { handle }, error: null });
    expect(mocks.verifyTurnstile).toHaveBeenCalledExactlyOnceWith('fixture-captcha', {
      hostnames: ['coach.test'], action: 'student-activate',
    });
    expect(mocks.createScopedServerClient).toHaveBeenCalledExactlyOnceWith('coach_app');
    expect(mocks.redeemActivationToken).toHaveBeenCalledExactlyOnceWith(supabase, token);
    expect(mocks.updateUserById).toHaveBeenCalledExactlyOnceWith('fixture-auth', { password });
    expect(mocks.insertActivity).toHaveBeenCalledExactlyOnceWith({ action: 'student_account_activated' });
    expect(mocks.verifyTurnstile.mock.invocationCallOrder[0]).toBeLessThan(mocks.redeemActivationToken.mock.invocationCallOrder[0]);
    expect(mocks.redeemActivationToken.mock.invocationCallOrder[0]).toBeLessThan(mocks.updateUserById.mock.invocationCallOrder[0]);
  });

  it('returns a generic 410 on a replay', async () => {
    mocks.redeemActivationToken.mockResolvedValueOnce(null);
    const response = await POST(request(), {});

    expect(response.status).toBe(410);
    expect(await response.json()).toMatchObject({
      data: null,
      error: { message: 'This link has expired or was already used. Ask your coach for a new link.' },
    });
    expect(mocks.readCompetitor).not.toHaveBeenCalled();
    expect(mocks.updateUserById).not.toHaveBeenCalled();
  });

  it('refuses bad CAPTCHA before looking up the activation', async () => {
    mocks.verifyTurnstile.mockResolvedValueOnce(false);
    const response = await POST(request(), {});

    expect(response.status).toBe(403);
    expect(mocks.createScopedServerClient).not.toHaveBeenCalled();
    expect(mocks.redeemActivationToken).not.toHaveBeenCalled();
  });

  it('returns 400 for a short password and does not echo the request', async () => {
    const response = await POST(request({ token, password: 'short', captchaToken: 'fixture-captcha' }), {});

    expect(response.status).toBe(400);
    const body = await response.text();
    expect(body).not.toContain(token);
    expect(body).not.toContain('fixture-captcha');
    expect(mocks.verifyTurnstile).not.toHaveBeenCalled();
  });

  it('returns 503 when verification credentials are unavailable', async () => {
    mocks.verifyTurnstile.mockRejectedValueOnce(new CredentialUnavailableError());
    const response = await POST(request(), {});

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ data: null, error: { code: 'CREDENTIAL_UNAVAILABLE' } });
    expect(mocks.redeemActivationToken).not.toHaveBeenCalled();
  });

  it('returns 503 without consuming a token when the scoped identity is unavailable', async () => {
    mocks.createScopedServerClient.mockRejectedValueOnce(new ScopedIdentityUnavailableError());
    const response = await POST(request(), {});

    expect(response.status).toBe(503);
    expect(mocks.redeemActivationToken).not.toHaveBeenCalled();
  });

  it('returns a generic response when Auth rejects the password', async () => {
    mocks.updateUserById.mockResolvedValueOnce({ error: { status: 422, message: `${handle} ${password} ${token}` } });
    const response = await POST(request(), {});

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ data: null, error: { message: 'Could not set your password.' } });
    expect(mocks.insertActivity).not.toHaveBeenCalled();
  });

  it('keeps provider details out of logs if the activity write fails', async () => {
    mocks.insertActivity.mockResolvedValueOnce({ error: { message: `Fixture Student ${handle} ${token}` } });
    const response = await POST(request(), {});

    expect(response.status).toBe(200);
    expect(mocks.logError).toHaveBeenCalledExactlyOnceWith('Student activation audit write failed');
  });

  it('refuses a student with no eligible profile after redemption', async () => {
    mocks.readCompetitor.mockResolvedValueOnce({ data: null, error: null });
    const response = await POST(request(), {});

    expect(response.status).toBe(410);
    expect(mocks.updateUserById).not.toHaveBeenCalled();
    expect(mocks.insertActivity).not.toHaveBeenCalled();
  });
});
