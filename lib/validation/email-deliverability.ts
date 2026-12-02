import type { IncomingMessage } from 'node:http';
import { get } from 'node:https';
import { json } from 'node:stream/consumers';
import { suppressTracing, withScope } from '@sentry/nextjs';
import { readCredential } from '@/lib/secrets';
import { logger } from '@/lib/logging/safe-logger';

export interface EmailDeliverabilityResult {
  isValid: boolean;
  deliverability: string;
  reason: string | null;
  wasChecked: boolean;
}

type Deliverability = {
  status?: string;
  is_mx_valid?: boolean;
  is_smtp_valid?: boolean;
  is_format_valid?: boolean;
};

function fetchDeliverability(apiKey: string, email: string) {
  const query = new URLSearchParams({ api_key: apiKey, email });

  // Both query values are private. Avoid Next's full-URL fetch spans and keep
  // the Node HTTPS request outside Sentry traces and HTTP breadcrumbs.
  return withScope((scope) => {
    scope.setClient(undefined);
    return suppressTracing(() => new Promise<IncomingMessage>((resolve, reject) => {
      get({
        hostname: 'emailreputation.abstractapi.com',
        path: `/v1/?${query}`,
        signal: AbortSignal.timeout(8_000),
      }, resolve).once('error', reject);
    }));
  });
}

/**
 * Checks email deliverability via Abstract Email Reputation API.
 * Endpoint: https://emailreputation.abstractapi.com/v1
 * Returns isValid: true with wasChecked: false on any failure (graceful degradation).
 */
export async function checkEmailDeliverability(
  email: string,
): Promise<EmailDeliverabilityResult> {
  const apiKey = await readCredential('abstractEmail', 'coach_app');

  try {
    const response = await fetchDeliverability(apiKey, email);
    const status = response.statusCode ?? 0;
    if (status < 200 || status >= 300) {
      response.resume();
      logger.warn('Abstract API returned non-OK status', { status });
      return { isValid: true, deliverability: 'ERROR', reason: null, wasChecked: false };
    }

    const data = await json(response) as { email_deliverability?: Deliverability } | null;
    const ed = data?.email_deliverability ?? {};
    const deliverability: string = (ed.status || 'unknown').toLowerCase();
    const isMxValid: boolean = ed.is_mx_valid ?? true;
    const isSmtpValid: boolean = ed.is_smtp_valid ?? true;
    const isFormatValid: boolean = ed.is_format_valid ?? true;

    if (!isFormatValid) {
      return {
        isValid: false,
        deliverability,
        reason: 'This email address format is invalid.',
        wasChecked: true,
      };
    }

    if (deliverability === 'undeliverable') {
      let reason = 'This email address appears to be undeliverable.';
      if (!isMxValid) reason = 'This email domain does not exist or cannot receive email.';
      else if (!isSmtpValid) reason = 'This email address was rejected by the mail server.';
      return { isValid: false, deliverability, reason, wasChecked: true };
    }

    if (!isMxValid) {
      return {
        isValid: false,
        deliverability,
        reason: 'This email domain does not exist or cannot receive email.',
        wasChecked: true,
      };
    }

    if (deliverability === 'risky' && !isSmtpValid) {
      return {
        isValid: false,
        deliverability,
        reason: 'This email address could not be verified and may not receive messages.',
        wasChecked: true,
      };
    }

    return { isValid: true, deliverability, reason: null, wasChecked: true };
  } catch {
    logger.warn('Email deliverability check failed');
    return { isValid: true, deliverability: 'ERROR', reason: null, wasChecked: false };
  }
}
