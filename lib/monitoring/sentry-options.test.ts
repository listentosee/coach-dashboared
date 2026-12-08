import { afterEach, describe, expect, it, vi } from 'vitest';
import { scrubSentryEvent, sentryOptions } from './sentry-options';

afterEach(() => vi.unstubAllEnvs());

describe('scrubSentryEvent', () => {
  it('removes request, user, breadcrumbs and extra data', () => {
    const event = scrubSentryEvent({
      type: undefined,
      request: { url: 'https://app.invalid/update-profile/fixture-token', cookies: { a: 'b' } },
      user: { id: 'fixture-user', ip_address: '203.0.113.1' },
      breadcrumbs: [{ message: 'fixture' }],
      extra: { body: 'fixture' },
    });
    expect(event).not.toHaveProperty('request');
    expect(event).not.toHaveProperty('user');
    expect(event).not.toHaveProperty('breadcrumbs');
    expect(event).not.toHaveProperty('extra');
  });

  it('masks email addresses in the message and exception values', () => {
    const event = scrubSentryEvent({
      type: undefined,
      message: 'No profile for Student.One@fixture.invalid',
      exception: { values: [{ type: 'Error', value: 'duplicate key (email)=(a.b+c@fixture.invalid)' }] },
    });
    expect(event.message).toBe('No profile for [email]');
    expect(event.exception?.values?.[0].value).toBe('duplicate key (email)=([email])');
  });
});

describe('sentryOptions', () => {
  it('stays off without a DSN', () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
    expect(sentryOptions().enabled).toBe(false);
  });

  it('turns every automatic data-collection category off and enables no tracing', () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', 'https://key@o1.ingest.invalid/1');
    const options = sentryOptions();
    expect(options.enabled).toBe(true);
    expect(options.dataCollection).toEqual({
      userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false,
      graphQL: { document: false, variables: false }, genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false }, databaseQueryData: false, queues: false,
      stackFrameVariables: false,
    });
    expect(options.maxBreadcrumbs).toBe(0);
    expect(options).not.toHaveProperty('tracesSampleRate');
    expect(options.beforeSend).toBe(scrubSentryEvent);
  });
});
