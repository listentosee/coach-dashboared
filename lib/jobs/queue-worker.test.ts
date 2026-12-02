import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { claimJobs, markJobFailed, markJobSucceeded, pruneSucceededJob } from './queue';

const { legacy, rpc, scoped } = vi.hoisted(() => ({ legacy: vi.fn(), rpc: vi.fn(), scoped: vi.fn() }));
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: scoped }));
vi.mock('./supabase', () => ({ getServiceRoleSupabaseClient: legacy }));

const client = { rpc } as unknown as SupabaseClient;
const jobId = 'fixture-worker-job';
const row = { id: jobId, task_type: 'game_platform_sync', status: 'running', payload: {} };

beforeEach(() => vi.resetAllMocks());

describe('scoped worker queue contracts', () => {
  it('calls only the fixed claim and settlement RPCs on the supplied worker client', async () => {
    rpc.mockResolvedValueOnce({ data: [row], error: null });
    rpc.mockResolvedValueOnce({ data: { ...row, status: 'succeeded' }, error: null });
    rpc.mockResolvedValueOnce({ data: { ...row, status: 'pending' }, error: null });
    rpc.mockResolvedValueOnce({ data: true, error: null });

    await expect(claimJobs({ limit: 8, client })).resolves.toMatchObject([{ id: jobId, status: 'running' }]);
    await expect(markJobSucceeded({ jobId, attempts: 1, output: { touched: 1 }, client }))
      .resolves.toMatchObject({ id: jobId, status: 'succeeded' });
    await expect(markJobFailed({ jobId, attempts: 1, error: 'Fixed fixture', retryInMs: 60_000, client }))
      .resolves.toMatchObject({ id: jobId, status: 'pending' });
    await expect(pruneSucceededJob(jobId, client)).resolves.toBeUndefined();

    expect(rpc.mock.calls).toEqual([
      ['job_worker_claim', { p_limit: 8 }],
      ['job_worker_succeed', { p_job_id: jobId, p_attempts: 1, p_output: { touched: 1 } }],
      ['job_worker_fail', { p_job_id: jobId, p_attempts: 1, p_error: 'Fixed fixture', p_retry_in_ms: 60_000 }],
      ['job_worker_prune_succeeded', { p_job_id: jobId }],
    ]);
    expect(legacy).not.toHaveBeenCalled();
    expect(scoped).not.toHaveBeenCalled();
  });

  it.each([
    ['claim', () => claimJobs({ client }), 'Failed to claim jobs'],
    ['succeed', () => markJobSucceeded({ jobId, attempts: 1, client }), 'Failed to mark job as succeeded'],
    ['fail', () => markJobFailed({ jobId, attempts: 1, error: 'Fixed fixture', client }), 'Failed to mark job as failed'],
    ['prune', () => pruneSucceededJob(jobId, client), 'Failed to prune completed job'],
  ])('surfaces %s denial without leaking database detail or trying the legacy key', async (_, call, message) => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'private fixture error' } });
    await expect(call()).rejects.toMatchObject({ code: '42501', message });
    expect(legacy).not.toHaveBeenCalled();
    expect(scoped).not.toHaveBeenCalled();
  });
});
