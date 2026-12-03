// PAT-API-01 + PAT-ERR-01: Wrap every route handler for consistent error handling

import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { CredentialUnavailableError } from '@/lib/secrets/errors';

type Handler = (req: NextRequest, ctx: any) => Promise<NextResponse>;

export function apiHandler(handler: Handler): Handler {
  return async (req, ctx) => {
    try {
      return await handler(req, ctx);
    } catch (err) {
      // AuthError extends ApiException, so the ApiException branch below
      // catches it. The explicit AuthError branch is kept for clarity —
      // auth errors are a common-enough failure mode that surfacing them
      // independently in the code reads better than inferring from
      // instanceof ApiException + code inspection.
      if (err instanceof AuthError) {
        const status = err.code === 'NOT_AUTHENTICATED' ? 401 : 403;
        return NextResponse.json(
          { data: null, error: { code: err.code, message: err.message } },
          { status }
        );
      }
      if (err instanceof ApiException) {
        return NextResponse.json(
          {
            data: null,
            error: {
              code: err.code,
              message: err.message,
              ...(err.details ? { details: err.details } : {}),
            },
          },
          { status: err.status }
        );
      }
      if (err instanceof CredentialUnavailableError) {
        return NextResponse.json(
          { data: null, error: { code: 'CREDENTIAL_UNAVAILABLE', message: 'Credential unavailable' } },
          { status: 503 }
        );
      }
      // Zod validation errors map to 422 automatically. Previously every
      // route had to `try { schema.parse(body) } catch (ZodError) { throw
      // new ValidationError(...) }` — centralizing the mapping here means
      // routes can call `schema.parse(body)` directly and the wrapper
      // surfaces a clean 422. Fixes F31 class (labs/provision raw `.parse()`
      // → 500 instead of 422, from the 2026-04-20 unit-test backfill audit).
      if (err instanceof ZodError) {
        return NextResponse.json(
          {
            data: null,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Invalid request data',
              details: err.errors.map((issue) => issue.code),
            },
          },
          { status: 422 }
        );
      }
      logger.error('Unhandled API error');
      return NextResponse.json(
        { data: null, error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' } },
        { status: 500 }
      );
    }
  };
}
