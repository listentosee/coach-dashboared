import { describe, expect, it, vi } from 'vitest';
import { claimJobs } from './queue';

vi.mock('./supabase', () => ({ getServiceRoleSupabaseClient: vi.fn() }));

const row = {
  id: 'fixture-job', task_type: 'game_platform_sync', payload: {}, status: 'running',
  run_at: '2026-12-01T00:00:00Z', attempts: 1, max_attempts: 5, last_error: null, output: null,
  created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', completed_at: null,
};

describe('claimJobs', () => {
  it('carries is_recurring into the job record', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [{ ...row, is_recurring: true }, row], error: null });

    const jobs = await claimJobs({ limit: 2, client: { rpc } as any });

    expect(jobs.map((job) => job.isRecurring)).toEqual([true, false]);
  });
});
