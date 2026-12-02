import type { NextRequest } from 'next/server';
import { logger } from '@/lib/logging/safe-logger';
import { readCredential } from '@/lib/secrets';
import type { TurnstileAction } from './turnstile-actions';

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TEST_SECRET = '1x0000000000000000000000000000000AA';
const providerErrorCodes = new Set([
  'missing-input-secret', 'invalid-input-secret', 'missing-input-response',
  'invalid-input-response', 'bad-request', 'timeout-or-duplicate', 'internal-error',
]);

interface VerifyTurnstileOptions {
  hostnames: readonly string[];
  action: TurnstileAction;
}

interface SiteverifyOutcome {
  success?: unknown;
  hostname?: unknown;
  action?: unknown;
  'error-codes'?: unknown;
}

function normalizeHost(value: string): string {
  return value.trim().toLowerCase().replace(/:\d+$/, '');
}

/** Vercel reports the visitor-facing host in x-forwarded-host. */
export function requestHostnames(request: Pick<NextRequest, 'headers'>): string[] {
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host') || '';
  const hostname = normalizeHost(host.split(',')[0]);
  return hostname ? [hostname] : [];
}

function verificationFailed(outcome?: SiteverifyOutcome): false {
  const reportedHost = typeof outcome?.hostname === 'string' ? normalizeHost(outcome.hostname) : '';
  const hostname = /^(?=.{1,253}$)(?=.*[a-z])[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(reportedHost)
    ? reportedHost
    : null;
  const errorCodes = Array.isArray(outcome?.['error-codes'])
    ? outcome['error-codes'].filter((value): value is string => typeof value === 'string' && providerErrorCodes.has(value))
    : [];
  logger.warn('turnstile_verification_failed', { errorCodes, hostname });
  return false;
}

export async function verifyTurnstile(token: string, { hostnames, action }: VerifyTurnstileOptions): Promise<boolean> {
  if (!token.trim() || token.length > 2048) return false;
  const secret = await readCredential('turnstileVerify', 'coach_ingress');
  if (secret === TEST_SECRET && process.env.VERCEL_ENV === 'production') return verificationFailed();

  let outcome: SiteverifyOutcome;
  try {
    const response = await fetch(SITEVERIFY_URL, {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({ secret, response: token }),
    });
    if (!response.ok) return verificationFailed();
    outcome = await response.json();
  } catch {
    return verificationFailed();
  }

  if (outcome?.success !== true) return verificationFailed(outcome);
  if (secret === TEST_SECRET) return true;

  const served = typeof outcome.hostname === 'string' ? normalizeHost(outcome.hostname) : '';
  if (!served || !hostnames.map(normalizeHost).includes(served) || outcome.action !== action) {
    return verificationFailed(outcome);
  }

  return true;
}
