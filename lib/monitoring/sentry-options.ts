import type { ErrorEvent } from '@sentry/nextjs';

/**
 * Shared Sentry options for the browser, Node.js and edge runtimes.
 *
 * FERPA: this app handles student records, so the SDK sends error reports
 * only. Every automatic data-collection category is off, breadcrumbs are off
 * (they record URLs, and some paths carry one-time tokens), tracing and
 * Session Replay are not enabled, and each event is scrubbed before it leaves.
 */

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

function withoutEmails(value: string | undefined): string | undefined {
  return value?.replace(EMAIL, '[email]');
}

/** Removes request and user details and masks email addresses in messages. */
export function scrubSentryEvent(event: ErrorEvent): ErrorEvent {
  delete event.request;
  delete event.user;
  delete event.breadcrumbs;
  delete event.extra;
  event.message = withoutEmails(event.message);
  for (const exception of event.exception?.values ?? []) {
    exception.value = withoutEmails(exception.value);
  }
  return event;
}

export function sentryOptions() {
  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
  return {
    dsn,
    enabled: Boolean(dsn),
    environment: process.env.NEXT_PUBLIC_VERCEL_ENV ?? process.env.VERCEL_ENV ?? process.env.NODE_ENV,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
    },
    maxBreadcrumbs: 0,
    beforeSend: scrubSentryEvent,
  };
}
