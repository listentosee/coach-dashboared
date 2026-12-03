import type { SupabaseClient } from '@supabase/supabase-js';
import {
  CLOUD_EVENT_ID_HEADER, CLOUD_EVENT_SOURCE_HEADER, CLOUD_EVENT_SPEC_VERSION_HEADER, CLOUD_EVENT_TYPE_HEADER,
  SCHEDULE_CLOUD_EVENT_TYPE, SCHEDULE_EXPRESSION_HEADER, SCHEDULE_ID_HEADER, SCHEDULE_NAME_HEADER,
  SCHEDULE_NAMESPACE_HEADER, SCHEDULE_SCHEDULED_AT_HEADER, SCHEDULE_SOURCE_HEADER,
} from '@vercel/schedules';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  insert: vi.fn(), runJobs: vi.fn(), serviceClient: vi.fn(), update: vi.fn(), logError: vi.fn(), captureMessage: vi.fn(),
}));

vi.mock('@sentry/nextjs', () => ({ captureMessage: mocks.captureMessage }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: mocks.logError } }));
vi.mock('@/lib/jobs/runner', () => ({ runJobs: mocks.runJobs }));
vi.mock('@/lib/jobs/supabase', () => ({ getServiceRoleSupabaseClient: mocks.serviceClient }));

function scheduledRequest(body?: object) {
  return new Request('https://dashboard.example.invalid/api/jobs/run', {
    method: 'POST',
    headers: {
      [CLOUD_EVENT_SPEC_VERSION_HEADER]: '1.0',
      [CLOUD_EVENT_TYPE_HEADER]: SCHEDULE_CLOUD_EVENT_TYPE,
      [CLOUD_EVENT_SOURCE_HEADER]: 'fixture-scheduler',
      [CLOUD_EVENT_ID_HEADER]: 'execution-fixture',
      [SCHEDULE_ID_HEADER]: 'schedule-fixture',
      [SCHEDULE_NAME_HEADER]: 'job-runner',
      [SCHEDULE_NAMESPACE_HEADER]: 'default',
      [SCHEDULE_SCHEDULED_AT_HEADER]: '2026-12-03T19:00:00Z',
      [SCHEDULE_SOURCE_HEADER]: 'static',
      [SCHEDULE_EXPRESSION_HEADER]: '*/5 * * * *',
      'user-agent': 'scheduler-fixture',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe('private scheduled job runner', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.insert.mockReturnValue({ select: () => ({ single: async () => ({ data: { id: 'fixture-run' } }) }) });
    mocks.serviceClient.mockReturnValue({
      from: () => ({
        insert: mocks.insert,
        update: mocks.update.mockImplementation(() => ({ eq: vi.fn() })),
      }),
    });
    mocks.runJobs.mockResolvedValue({ status: 'paused', processed: 0 });
  });

  it('rejects a request without schedule metadata before the worker starts', async () => {
    const request = new Request('https://dashboard.example.invalid/api/jobs/run', { method: 'POST' });
    expect((await POST(request)).status).toBe(400);
    expect(mocks.serviceClient).not.toHaveBeenCalled();
    expect(mocks.runJobs).not.toHaveBeenCalled();
  });

  it('runs a scheduled invocation with the default limit and records its worker run', async () => {
    const response = await POST(scheduledRequest());
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('');
    expect(mocks.runJobs).toHaveBeenCalledExactlyOnceWith({ limit: undefined });
    expect(mocks.insert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      source: 'vercel_cron_secret', http_method: 'POST', user_agent: 'scheduler-fixture',
    }));
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      status: 'paused', processed: 0,
    }));
  });

  it('honors the pause even if a scheduled request includes force', async () => {
    expect((await POST(scheduledRequest({ limit: 2, force: true }))).status).toBe(200);
    expect(mocks.runJobs).toHaveBeenCalledExactlyOnceWith({ limit: 2 });
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'paused' }));
  });

  it('records the infrastructure error type and database code with a generic response', async () => {
    mocks.runJobs.mockRejectedValue({
      name: 'PostgrestError', code: '42501', message: 'fixture private detail', payload: { hidden: true },
    });

    await expect(POST(scheduledRequest())).rejects.toThrow(/^Job runner failed$/);
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      status: 'error', error_message: 'PostgrestError (42501)',
    }));
    expect(mocks.logError).toHaveBeenCalledExactlyOnceWith('Scheduled job runner failed', {
      errorName: 'PostgrestError', errorCode: '42501',
    });
  });

  it('retains the database code when the queue claim helper wraps a failed RPC', async () => {
    const { claimJobs } = await import('../../../../lib/jobs/queue');
    const client = {
      rpc: vi.fn().mockResolvedValue({ data: null, error: { code: '42501', message: 'fixture RPC failure' } }),
    } as unknown as SupabaseClient;
    mocks.runJobs.mockImplementationOnce(() => claimJobs({ client }));

    await expect(POST(scheduledRequest())).rejects.toThrow(/^Job runner failed$/);
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      error_message: 'Error (42501)',
    }));
  });

  it('uses a generic diagnostic when the thrown object has no recognized name or code', async () => {
    mocks.runJobs.mockRejectedValue({
      name: 'fixture private detail', code: 'fixture private detail', message: 'fixture private detail',
    });

    await expect(POST(scheduledRequest())).rejects.toThrow(/^Job runner failed$/);
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ error_message: 'Error' }));
    expect(mocks.logError).toHaveBeenCalledExactlyOnceWith('Scheduled job runner failed', { errorName: 'Error' });
  });
});
