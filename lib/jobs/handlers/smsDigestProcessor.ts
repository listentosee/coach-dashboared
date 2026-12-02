import { CredentialUnavailableError, readCredential } from '@/lib/secrets';
import type { JobHandler, JobPayloadMap } from '../types';

export function getInternalBaseUrl() {
  const explicit =
    process.env.INTERNAL_JOBS_BASE_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.NEXT_PUBLIC_SITE_URL ||
    process.env.NEXT_PUBLIC_VERCEL_URL ||
    process.env.VERCEL_URL;

  const normalized = explicit
    ? explicit.startsWith('http')
      ? explicit
      : `https://${explicit}`
    : 'http://localhost:3000';

  return normalized.replace(/\/+$/, '');
}

export function buildInternalHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  const bypass =
    process.env.INTERNAL_JOBS_BYPASS_TOKEN ||
    process.env.VERCEL_AUTOMATION_BYPASS_SECRET ||
    process.env.VERCEL_AUTOMATION_BYPASS_TOKEN;

  if (bypass) {
    headers['x-vercel-protection-bypass'] = bypass;
  }

  return headers;
}

const unavailableResult = {
  status: 'failed',
  error: 'Service temporarily unavailable',
  retryInMs: 60_000,
} as const;

export const handleSmsDigestProcessor: JobHandler<'sms_digest_processor'> = async (job, { logger }) => {
  const payload: JobPayloadMap['sms_digest_processor'] = job.payload ?? {};
  const log = logger ?? console;

  try {
    const internalSecret = await readCredential('internalAutomation', 'coach_app');

    const baseUrl = getInternalBaseUrl();
    const url = `${baseUrl}/api/internal/notifications/unread`;

    log.info('[notifications] calling internal route');

    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      headers: {
        ...buildInternalHeaders(),
        'x-internal-automation-secret': internalSecret,
      },
      body: JSON.stringify({
        dryRun: payload.dryRun ?? false,
        coachId: payload.coachId ?? null,
        windowMinutes: payload.windowMinutes ?? undefined,
        force: payload.force ?? false,
        roles: payload.roles ?? ['coach'],
        allowSms: payload.allowSms ?? true,
      }),
    });

    if (response.status === 503) return unavailableResult;
    if (!response.ok) {
      log.error('[notifications] internal route failed', { status: response.status });
      return { status: 'failed', error: 'Internal notification route failed' };
    }

    const result = await response.json();

    log.info('[notifications] completed');

    return {
      status: 'succeeded',
      output: result,
    };
  } catch (error) {
    if (error instanceof CredentialUnavailableError) return unavailableResult;

    log.error('[notifications] job failed');
    return { status: 'failed', error: 'Internal notification request failed' };
  }
};
