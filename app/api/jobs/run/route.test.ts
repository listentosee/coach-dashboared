import type { SupabaseClient } from '@supabase/supabase-js';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialUnavailableError } from '@/lib/secrets';
import { GET, POST } from './route';

const mocks = vi.hoisted(() => ({
  readCredential: vi.fn(), runJobs: vi.fn(), serviceClient: vi.fn(), update: vi.fn(), logError: vi.fn(), captureMessage: vi.fn(),
}));

vi.mock('@/lib/secrets', () => ({
  readCredential: mocks.readCredential,
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));

vi.mock('@sentry/nextjs', () => ({ captureMessage: mocks.captureMessage }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: mocks.logError } }));
vi.mock('@/lib/jobs/runner', () => ({ runJobs: mocks.runJobs }));
vi.mock('@/lib/jobs/supabase', () => ({ getServiceRoleSupabaseClient: mocks.serviceClient }));

function request(headers: HeadersInit = {}, body?: object) {
  return new NextRequest('https://dashboard.example.invalid/api/jobs/run', {
    method: body ? 'POST' : 'GET',
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
}

describe('scheduled job runner authorization', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.readCredential.mockResolvedValue('test-secret');
    mocks.serviceClient.mockReturnValue({
      from: () => ({
        insert: () => ({ select: () => ({ single: async () => ({ data: { id: 'fixture-run' } }) }) }),
        update: mocks.update.mockImplementation(() => ({ eq: vi.fn() })),
      }),
    });
    mocks.runJobs.mockResolvedValue({ status: 'paused', processed: 0 });
  });

  afterEach(() => vi.unstubAllEnvs());

  it('rejects scheduler metadata without the scheduler credential', async () => {
    expect((await GET(request({ 'user-agent': 'vercel-cron/1.0' }))).status).toBe(401);
    expect(mocks.readCredential).not.toHaveBeenCalled();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
    expect(mocks.runJobs).not.toHaveBeenCalled();
  });

  it('rejects an incorrect scheduler credential', async () => {
    expect((await GET(request({ authorization: 'Bearer wrong-test-secret' }))).status).toBe(401);
    expect(mocks.runJobs).not.toHaveBeenCalled();
  });

  it('fails closed when the Vault scheduler verifier is unavailable', async () => {
    vi.stubEnv('CRON_SECRET', 'test-secret');
    mocks.readCredential.mockRejectedValueOnce(new CredentialUnavailableError());

    const response = await GET(request({ authorization: 'Bearer test-secret' }));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'Service temporarily unavailable' });
    expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('jobCronVerify', 'coach_ingress');
    expect(mocks.serviceClient).not.toHaveBeenCalled();
    expect(mocks.runJobs).not.toHaveBeenCalled();
  });

  it('runs with the configured scheduler credential', async () => {
    expect((await GET(request({ authorization: 'Bearer test-secret' }))).status).toBe(200);
    expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('jobCronVerify', 'coach_ingress');
    expect(mocks.runJobs).toHaveBeenCalledOnce();
  });

  it('honors the pause even if a scheduled request includes force', async () => {
    const response = await POST(request({ authorization: 'Bearer test-secret' }, { limit: 2, force: true }));

    expect(response.status).toBe(200);
    expect(mocks.runJobs).toHaveBeenCalledExactlyOnceWith({ limit: 2 });
    expect(await response.json()).toEqual({ status: 'paused', processed: 0 });
  });

  it('records the infrastructure error type and database code with a generic response', async () => {
    mocks.runJobs.mockRejectedValue({
      name: 'PostgrestError', code: '42501', message: 'fixture private detail', payload: { hidden: true },
    });

    const response = await GET(request({ authorization: 'Bearer test-secret' }));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Job runner failed' });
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

    expect((await GET(request({ authorization: 'Bearer test-secret' }))).status).toBe(500);
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      error_message: 'Error (42501)',
    }));
  });

  it('uses a generic diagnostic when the thrown object has no recognized name or code', async () => {
    mocks.runJobs.mockRejectedValue({
      name: 'fixture private detail', code: 'fixture private detail', message: 'fixture private detail',
    });

    expect((await GET(request({ authorization: 'Bearer test-secret' }))).status).toBe(500);
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ error_message: 'Error' }));
    expect(mocks.logError).toHaveBeenCalledExactlyOnceWith('Scheduled job runner failed', { errorName: 'Error' });
  });
});
