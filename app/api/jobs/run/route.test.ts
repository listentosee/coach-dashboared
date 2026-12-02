import type { SupabaseClient } from '@supabase/supabase-js';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialUnavailableError } from '@/lib/secrets';
import { GET, POST } from './route';

const mocks = vi.hoisted(() => ({
  readCredential: vi.fn(), runJobs: vi.fn(), scopedClient: vi.fn(), insert: vi.fn(), inserted: vi.fn(), update: vi.fn(), updated: vi.fn(), logError: vi.fn(), captureMessage: vi.fn(),
}));

vi.mock('@/lib/secrets', () => ({
  readCredential: mocks.readCredential,
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));

vi.mock('@sentry/nextjs', () => ({ captureMessage: mocks.captureMessage }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: mocks.logError } }));
vi.mock('@/lib/jobs/runner', () => ({ runJobs: mocks.runJobs }));
vi.mock('@/lib/jobs/supabase', () => ({ getServiceRoleSupabaseClient: vi.fn() }));
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.scopedClient }));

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
    mocks.inserted.mockResolvedValue({ data: { id: 'fixture-run' }, error: null });
    mocks.updated.mockResolvedValue({ data: { id: 'fixture-run' }, error: null });
    mocks.scopedClient.mockResolvedValue({
      from: () => ({
        insert: mocks.insert.mockReturnValue({ select: () => ({ single: mocks.inserted }) }),
        update: mocks.update.mockReturnValue({ eq: () => ({ select: () => ({ single: mocks.updated }) }) }),
      }),
    });
    mocks.runJobs.mockResolvedValue({ status: 'paused', processed: 0 });
  });

  afterEach(() => vi.unstubAllEnvs());

  it('rejects scheduler metadata without the scheduler credential', async () => {
    expect((await GET(request({ 'user-agent': 'vercel-cron/1.0' }))).status).toBe(401);
    expect(mocks.readCredential).not.toHaveBeenCalled();
    expect(mocks.scopedClient).not.toHaveBeenCalled();
    expect(mocks.runJobs).not.toHaveBeenCalled();
  });

  it('rejects an incorrect scheduler credential', async () => {
    expect((await GET(request({ authorization: 'Bearer wrong-test-secret' }))).status).toBe(401);
    expect(mocks.scopedClient).not.toHaveBeenCalled();
    expect(mocks.runJobs).not.toHaveBeenCalled();
  });

  it('fails closed when the Vault scheduler verifier is unavailable', async () => {
    vi.stubEnv('CRON_SECRET', 'test-secret');
    mocks.readCredential.mockRejectedValueOnce(new CredentialUnavailableError());

    const response = await GET(request({ authorization: 'Bearer test-secret' }));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'Service temporarily unavailable' });
    expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('jobCronVerify', 'coach_ingress');
    expect(mocks.scopedClient).not.toHaveBeenCalled();
    expect(mocks.runJobs).not.toHaveBeenCalled();
  });

  it('runs with the configured scheduler credential', async () => {
    expect((await GET(request({ authorization: 'Bearer test-secret' }))).status).toBe(200);
    expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('jobCronVerify', 'coach_ingress');
    expect(mocks.scopedClient).toHaveBeenCalledExactlyOnceWith('coach_app');
    expect(mocks.readCredential).toHaveBeenCalledBefore(mocks.scopedClient);
    expect(mocks.insert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      source: 'vercel_cron_secret', http_method: 'GET',
    }));
    expect(mocks.inserted).toHaveBeenCalledBefore(mocks.runJobs);
    expect(mocks.runJobs).toHaveBeenCalledOnce();
  });

  it('fails before claiming jobs when scoped minting fails', async () => {
    mocks.scopedClient.mockRejectedValueOnce(new Error('fixture private identity detail'));

    const response = await GET(request({ authorization: 'Bearer test-secret' }));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'Worker unavailable' });
    expect(mocks.runJobs).not.toHaveBeenCalled();
  });

  it('fails before claiming jobs if the telemetry insert is denied', async () => {
    mocks.inserted.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'fixture private detail' } });

    const response = await GET(request({ authorization: 'Bearer test-secret' }));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'Worker unavailable' });
    expect(mocks.runJobs).not.toHaveBeenCalled();
  });

  it('reports an RLS-filtered finalization after processing rather than returning a success', async () => {
    mocks.updated.mockResolvedValueOnce({ data: null, error: { code: 'PGRST116', message: 'fixture private detail' } });

    const response = await GET(request({ authorization: 'Bearer test-secret' }));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'Worker finished, but its status could not be recorded.' });
    expect(mocks.runJobs).toHaveBeenCalledOnce();
  });

  it('does not return or store raw job errors', async () => {
    const result = {
      status: 'ok', processed: 1, failed: 1, succeeded: 0,
      results: [{ id: 'fixture-job', status: 'failed', attempts: 1, lastError: 'fixture private detail' }],
    };
    mocks.runJobs.mockResolvedValueOnce(result);

    const response = await GET(request({ authorization: 'Bearer test-secret' }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ...result, results: [{ ...result.results[0], lastError: 'Job failed' }],
    });
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      results: [{ ...result.results[0], lastError: 'Job failed' }],
    }));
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
