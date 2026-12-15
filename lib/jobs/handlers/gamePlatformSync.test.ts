import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { JobRecord } from '../types';
import { handleGamePlatformSync } from './gamePlatformSync';

const { syncAll, enqueueJob } = vi.hoisted(() => ({ syncAll: vi.fn(), enqueueJob: vi.fn() }));
vi.mock('@/lib/integrations/game-platform/service', () => ({ syncAllCompetitorGameStats: syncAll }));
vi.mock('@/lib/jobs/queue', () => ({ enqueueJob }));

const next = { createdAt: '2026-01-01T00:00:00+00:00', id: 'b0000000-0000-4000-8000-000000000002' };
const payload = { coachId: null, batchSize: 25, forceFullSync: true };
const eq = vi.fn();
const update = vi.fn((_values: unknown) => ({ eq }));
const supabase = { from: vi.fn((_table: string) => ({ update })) } as any;
const logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn() } as any;
const run = (isRecurring: boolean, over: Record<string, unknown> = {}) => handleGamePlatformSync(
  { id: 'job-1', taskType: 'game_platform_sync', payload: { ...payload, ...over }, isRecurring } as unknown as JobRecord<'game_platform_sync'>,
  { supabase, logger },
);

beforeEach(() => {
  vi.clearAllMocks();
  eq.mockResolvedValue({ error: null });
  syncAll.mockResolvedValue({ total: 25, remaining: true, nextCursor: next });
});

describe('game platform sync job', () => {
  it('saves the cursor of a recurring job and queues nothing', async () => {
    await expect(run(true)).resolves.toMatchObject({ status: 'succeeded' });
    expect(syncAll).toHaveBeenCalledWith({
      supabase, coachId: null, forceFullSync: true, dryRun: false, batchSize: 25, cursor: null, allowWrap: true,
    });
    expect(supabase.from).toHaveBeenCalledWith('job_queue');
    expect(update).toHaveBeenCalledWith({ payload: { ...payload, cursor: next } });
    expect(eq).toHaveBeenCalledWith('id', 'job-1');
    expect(enqueueJob).not.toHaveBeenCalled();
  });

  it('queues the next batch of a one-time job', async () => {
    await run(false, { cursor: { createdAt: 'a', id: 'b' } });
    expect(syncAll).toHaveBeenCalledWith(expect.objectContaining({ allowWrap: false, cursor: { createdAt: 'a', id: 'b' } }));
    expect(enqueueJob).toHaveBeenCalledWith({ taskType: 'game_platform_sync', payload: { ...payload, cursor: next }, client: supabase });
    expect(update).not.toHaveBeenCalled();
  });

  it('ends a one-time job when no students remain', async () => {
    syncAll.mockResolvedValue({ total: 3, remaining: false, nextCursor: next });
    await expect(run(false)).resolves.toMatchObject({ status: 'succeeded' });
    expect(enqueueJob).not.toHaveBeenCalled();
  });

  it('passes a dry run on', async () => {
    await run(false, { dryRun: true });
    expect(syncAll).toHaveBeenCalledWith(expect.objectContaining({ dryRun: true }));
  });

  it('still succeeds when the cursor cannot be saved', async () => {
    eq.mockResolvedValue({ error: { message: 'secret detail' } });
    await expect(run(true)).resolves.toMatchObject({ status: 'succeeded' });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret detail');
  });
});
