import { beforeEach, expect, it, vi } from 'vitest';
import { handleGamePlatformFlashCtfSync } from './gamePlatformFlashCtfSync';
import { handleGamePlatformSync } from './gamePlatformSync';
import type { JobContext, JobRecord } from '../types';

const mocks = vi.hoisted(() => ({
  competitors: vi.fn(), teams: vi.fn(), from: vi.fn(), update: vi.fn(), eq: vi.fn(),
}));
vi.mock('@/lib/integrations/game-platform/service', () => ({
  syncAllCompetitorGameStats: mocks.competitors,
  syncAllTeamsWithGamePlatform: mocks.teams,
}));

const workload = { rpc: vi.fn() };
const supabase = { from: mocks.from } as unknown as JobContext['supabase'];
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const context = { supabase, workload, logger };
const oldCursor = { createdAt: '2026-01-01T00:00:00Z', id: 'fixture-previous' };
const nextCursor = { createdAt: '2026-01-02T00:00:00Z', id: 'fixture-next' };
const summary = {
  total: 1,
  synced: 1,
  skipped: 0,
  results: [{ status: 'synced' }],
  nextCursor,
  wrapped: true,
};
const job = {
  id: 'fixture-job',
  status: 'running',
  runAt: new Date(0),
  attempts: 1,
  maxAttempts: 5,
  lastError: null,
  output: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  completedAt: null,
} satisfies Omit<JobRecord, 'taskType' | 'payload'>;
const syncJob = {
  ...job,
  taskType: 'game_platform_sync',
  payload: { coachId: 'fixture-coach', mode: 'wave', batchSize: 12, cursor: oldCursor, dryRun: true },
} satisfies JobRecord<'game_platform_sync'>;
const flashJob = {
  ...job,
  taskType: 'game_platform_flash_ctf_sync',
  payload: { coachId: 'fixture-coach', cursor: oldCursor, dryRun: true },
} satisfies JobRecord<'game_platform_flash_ctf_sync'>;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.competitors.mockResolvedValue(summary);
  mocks.teams.mockResolvedValue({ total: 1, synced: 1 });
  mocks.from.mockReturnValue({ update: mocks.update });
  mocks.update.mockReturnValue({ eq: mocks.eq });
  mocks.eq.mockResolvedValue({ error: null });
});

it('forwards the exact workload and keeps wave cursor and team provisioning on the legacy data client', async () => {
  const result = await handleGamePlatformSync(syncJob, context);

  expect(result).toEqual({
    status: 'succeeded',
    output: { competitors: summary, teams: { total: 1, synced: 1 } },
  });
  expect(mocks.competitors).toHaveBeenCalledExactlyOnceWith({
    supabase, workload, logger, dryRun: true, coachId: 'fixture-coach', forceFullSync: false,
    forceFlashCtfSync: false, batchSize: 12, cursor: oldCursor, wave: true,
  });
  expect(mocks.competitors.mock.calls[0]?.[0].workload).toBe(workload);
  expect(mocks.from).toHaveBeenCalledExactlyOnceWith('job_queue');
  expect(mocks.eq).toHaveBeenCalledExactlyOnceWith('id', job.id);
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith({ payload: { ...syncJob.payload, cursor: nextCursor } });
  expect(mocks.teams).toHaveBeenCalledExactlyOnceWith({
    supabase, logger, dryRun: true, coachId: 'fixture-coach', allowCoachProvisioning: true,
  });
});

it('forwards the exact workload for forced Flash and keeps the default batch and saved cursor', async () => {
  const result = await handleGamePlatformFlashCtfSync(flashJob, context);

  expect(result).toEqual({
    status: 'succeeded', output: { total: 1, synced: 1, failed: 0, skipped: 0, wrapped: true, nextCursor },
  });
  expect(mocks.competitors).toHaveBeenCalledExactlyOnceWith({
    supabase, workload, logger, dryRun: true, coachId: 'fixture-coach', forceFullSync: false,
    forceFlashCtfSync: true, batchSize: 25, cursor: oldCursor, wave: true,
  });
  expect(mocks.competitors.mock.calls[0]?.[0].workload).toBe(workload);
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith({ payload: { ...flashJob.payload, batchSize: 25, cursor: nextCursor } });
  expect(mocks.teams).not.toHaveBeenCalled();
});

it.each([
  { name: 'general sync', run: (input: JobContext) => handleGamePlatformSync(syncJob, input) },
  { name: 'Flash sync', run: (input: JobContext) => handleGamePlatformFlashCtfSync(flashJob, input) },
])('requires the workload for $name before provider or cursor work', async ({ run }) => {
  await expect(run({ supabase, logger })).rejects.toThrow('Game Platform sync workload unavailable');
  expect(mocks.competitors).not.toHaveBeenCalled();
  expect(mocks.from).not.toHaveBeenCalled();
  expect(mocks.teams).not.toHaveBeenCalled();
});

it.each([
  { name: 'general sync', run: () => handleGamePlatformSync(syncJob, context) },
  { name: 'Flash sync', run: () => handleGamePlatformFlashCtfSync(flashJob, context) },
])('propagates workload denial for $name without marking success or advancing the cursor', async ({ run }) => {
  const denied = Object.assign(new Error('Game Platform sync unavailable'), { code: '42501' });
  mocks.competitors.mockRejectedValueOnce(denied);

  await expect(run()).rejects.toBe(denied);
  expect(mocks.from).not.toHaveBeenCalled();
  expect(mocks.teams).not.toHaveBeenCalled();
});
