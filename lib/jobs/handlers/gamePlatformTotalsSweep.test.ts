import { beforeEach, expect, it, vi } from 'vitest';
import { CredentialUnavailableError } from '@/lib/secrets/errors';
import type { GamePlatformTotalsSweepPayload, JobContext, JobRecord } from '../types';
import { handleGamePlatformTotalsSweep } from './gamePlatformTotalsSweep';

const mocks = vi.hoisted(() => ({
  enqueueJob: vi.fn(), enqueueJobContinuation: vi.fn(), sweepPendingTotalsRefresh: vi.fn(),
}));

vi.mock('@/lib/jobs/queue', () => ({
  enqueueJob: mocks.enqueueJob,
  enqueueJobContinuation: mocks.enqueueJobContinuation,
}));
vi.mock('@/lib/integrations/game-platform/service', () => ({
  sweepPendingTotalsRefresh: mocks.sweepPendingTotalsRefresh,
}));

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const supabase = {} as JobContext['supabase'];
const context: JobContext = { logger, supabase };
const claim = { id: 'fixture-sweep-job', attempts: 3 };
const stats = {
  total: 2, refreshed: 1, failed: 1,
  results: [{ syncedUserId: 'fixture-synced-user', status: 'success' }],
  nextCursor: { id: 'fixture-next-cursor' },
};
const fixedFailure = { status: 'failed', error: 'Failed to enqueue next totals sweep batch' };

function makeJob(payload: GamePlatformTotalsSweepPayload = {}): JobRecord<'game_platform_totals_sweep'> {
  const now = new Date('2026-01-01T00:00:00Z');
  return {
    ...claim,
    taskType: 'game_platform_totals_sweep',
    payload,
    status: 'running',
    runAt: now,
    maxAttempts: 5,
    lastError: null,
    output: null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.sweepPendingTotalsRefresh.mockResolvedValue(stats);
  mocks.enqueueJob.mockResolvedValue({ id: 'fixture-child', status: 'pending' });
  mocks.enqueueJobContinuation.mockResolvedValue({ id: 'fixture-child', status: 'pending' });
});

it('preserves successful sweep inputs and output and enqueues the next cursor using the exact claim', async () => {
  const payload = {
    coachId: 'fixture-coach', batchSize: 2, cursor: { id: 'fixture-prior-cursor' }, dryRun: true, forceAll: true,
  };

  expect(await handleGamePlatformTotalsSweep(makeJob(payload), context)).toEqual({ status: 'succeeded', output: stats });
  expect(mocks.sweepPendingTotalsRefresh).toHaveBeenCalledExactlyOnceWith({ ...payload, supabase });
  expect(mocks.enqueueJobContinuation).toHaveBeenCalledExactlyOnceWith(claim, stats.nextCursor.id);
  expect(mocks.enqueueJob).not.toHaveBeenCalled();
});

it('preserves defaults and performs no continuation for a regular sweep or exhausted final batch', async () => {
  expect(await handleGamePlatformTotalsSweep(makeJob(), context)).toEqual({ status: 'succeeded', output: stats });
  expect(mocks.sweepPendingTotalsRefresh).toHaveBeenCalledExactlyOnceWith({
    supabase, dryRun: false, coachId: null, batchSize: 100, forceAll: false, cursor: null,
  });

  const exhausted = { ...stats, nextCursor: null };
  mocks.sweepPendingTotalsRefresh.mockResolvedValueOnce(exhausted);
  expect(await handleGamePlatformTotalsSweep(makeJob({ forceAll: true }), context)).toEqual({
    status: 'succeeded', output: exhausted,
  });
  expect(mocks.enqueueJobContinuation).not.toHaveBeenCalled();
});

it('returns a fixed permission failure and logs only partial aggregate counts', async () => {
  mocks.enqueueJobContinuation.mockRejectedValueOnce({
    code: '42501', message: 'synthetic private continuation detail',
  });

  expect(await handleGamePlatformTotalsSweep(makeJob({ forceAll: true }), context)).toEqual(fixedFailure);
  expect(logger.warn).toHaveBeenCalledExactlyOnceWith('Failed to enqueue next totals sweep batch', {
    total: 2, refreshed: 1, failed: 1,
  });
  expect(mocks.enqueueJob).not.toHaveBeenCalled();
});

it('fails when the continuation returns no receipt for an advancing totals cursor', async () => {
  mocks.enqueueJobContinuation.mockResolvedValueOnce(null);
  expect(await handleGamePlatformTotalsSweep(makeJob({ forceAll: true }), context)).toEqual(fixedFailure);
});

it('retains the retry for a temporarily unavailable credential', async () => {
  mocks.enqueueJobContinuation.mockRejectedValueOnce(new CredentialUnavailableError());

  expect(await handleGamePlatformTotalsSweep(makeJob({ forceAll: true }), context)).toEqual({
    ...fixedFailure, retryInMs: 60_000,
  });
});
