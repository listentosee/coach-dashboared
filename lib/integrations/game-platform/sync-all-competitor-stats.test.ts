import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GamePlatformClient } from './client';
import { syncAllCompetitorGameStats, type AnySupabaseClient } from './service';

vi.mock('@/lib/secrets', () => ({ readCredential: vi.fn() }));
vi.mock('@/lib/jobs/queue', () => ({ enqueueRosterJob: vi.fn() }));

const coachId = '00000000-0000-4000-8000-000000000001';
const competitorId = '00000000-0000-4000-8000-000000000002';
const otherId = '00000000-0000-4000-8000-000000000003';
const handle = '00000000-0000-4000-8000-000000000004';
const history = '2026-01-02T03:04:05.000Z';
const createdAt = '2026-02-03T00:00:00.000Z';
const competitor = { id: competitorId, coach_id: coachId, game_platform_id: competitorId, created_at: createdAt };
const other = { ...competitor, id: otherId, game_platform_id: otherId };
const denial = { code: '42501', message: 'private synthetic error' };

function fixture(rows: Array<typeof competitor> = []) {
  const rpc = vi.fn().mockImplementation(async (name: string) => {
    if (name === 'game_stats_begin') return { data: { handle, lastCompletedAt: history }, error: null };
    if (name === 'game_stats_flash_plan') return { data: { hasNewEvent: false, missingIndexes: [] }, error: null };
    if (name === 'game_stats_finish') return { data: true, error: null };
    throw new Error('Unexpected workload RPC');
  });
  const readRows = vi.fn().mockResolvedValue({ data: rows, error: null });
  const readCompetitor = vi.fn().mockResolvedValue({ data: competitor, error: null });
  const limit = vi.fn();
  const cursorFilter = vi.fn();
  const from = vi.fn((table: string) => {
    if (table !== 'competitors') throw new Error('Unexpected batch table on the legacy data client');
    const query = {
      select: () => query,
      eq: () => query,
      not: () => query,
      order: () => query,
      limit: (value: number) => { limit(value); return query; },
      or: (value: string) => { cursorFilter(value); return query; },
      maybeSingle: readCompetitor,
      then: (resolve: (value: unknown) => unknown) => readRows().then(resolve),
    };
    return query;
  });
  const supabase = { from } as unknown as AnySupabaseClient;
  const workload = { rpc } as unknown as Pick<AnySupabaseClient, 'rpc'>;
  const sentinel = vi.fn().mockResolvedValue({
    flash_ctfs: [{ flash_ctf_name: 'Fixture event' }, { flash_ctf_name: 'Fixture event' }],
  });
  const client = { getFlashCtfProgress: sentinel } as unknown as GamePlatformClient;
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { options: { supabase, workload, client, logger, coachId, dryRun: true }, rpc, from, readRows, readCompetitor, limit, cursorFilter, sentinel, logger };
}

describe('scoped Game Platform batch bookkeeping', () => {
  beforeEach(() => vi.clearAllMocks());

  it('starts and finishes an empty incremental batch using only the reviewed workload RPCs', async () => {
    const f = fixture();
    const report = await syncAllCompetitorGameStats(f.options);
    expect(report).toMatchObject({ total: 0, synced: 0, skipped: 0, results: [] });
    expect(report).not.toHaveProperty('handle');
    expect(f.sentinel).not.toHaveBeenCalled();
    expect(f.rpc.mock.calls).toEqual([
      ['game_stats_begin', { p_coach_context: coachId, p_wave: false, p_read_history: true }],
      ['game_stats_finish', { p_run_handle: handle, p_coach_context: coachId, p_completed: true, p_synced: 0, p_failed: 0 }],
    ]);
  });

  it('passes the actual batch roster and preserves the sentinel name count after a provider read', async () => {
    const f = fixture([competitor, other]);
    f.rpc.mockImplementationOnce(async () => ({ data: { handle, lastCompletedAt: history }, error: null }));
    f.rpc.mockImplementationOnce(async () => ({ data: { hasNewEvent: false, missingIndexes: [1] }, error: null }));
    const report = await syncAllCompetitorGameStats(f.options);
    expect(report).toMatchObject({ total: 2, synced: 0, skipped: 2 });
    expect(f.sentinel).toHaveBeenCalledExactlyOnceWith({ syned_user_id: competitorId });
    expect(f.rpc.mock.calls[1]).toEqual(['game_stats_flash_plan', {
      p_run_handle: handle, p_coach_context: coachId,
      p_event_names: ['Fixture event', 'Fixture event'], p_competitor_ids: [competitorId, otherId],
    }]);
    expect(f.sentinel.mock.invocationCallOrder[0]).toBeLessThan(f.rpc.mock.invocationCallOrder[1]);
  });

  it('retains wave cursors, the forced Flash bypass, and the wave size limit', async () => {
    const f = fixture([competitor]);
    const report = await syncAllCompetitorGameStats({
      ...f.options, wave: true, batchSize: 500, forceFlashCtfSync: true,
      cursor: { createdAt: '2026-02-01T00:00:00.000Z', id: otherId },
    });
    expect(f.limit).toHaveBeenCalledExactlyOnceWith(200);
    expect(f.cursorFilter).toHaveBeenCalledOnce();
    expect(report).toMatchObject({ batchSize: 200, nextCursor: { createdAt, id: competitorId }, wrapped: false });
    expect(f.sentinel).not.toHaveBeenCalled();
    expect(f.rpc.mock.calls[0]).toEqual([
      'game_stats_begin', { p_coach_context: coachId, p_wave: true, p_read_history: false },
    ]);
    expect(f.rpc.mock.calls.map(([name]) => name)).toEqual(['game_stats_begin', 'game_stats_finish']);
  });

  it('fails explicitly before roster/provider work when run admission is denied', async () => {
    const f = fixture([competitor]);
    f.rpc.mockResolvedValueOnce({ data: null, error: denial });
    await expect(syncAllCompetitorGameStats(f.options)).rejects.toThrow('Failed to start Game Platform stats sync');
    expect(f.from).not.toHaveBeenCalled();
    expect(f.sentinel).not.toHaveBeenCalled();
    expect(f.rpc).toHaveBeenCalledTimes(1);
  });

  it.each([
    { data: null, error: denial },
    { data: { hasNewEvent: false, missingIndexes: [99] }, error: null },
  ])('turns an unconfirmed Flash plan into an explicit run failure', async (flash) => {
    const f = fixture([competitor]);
    f.rpc.mockResolvedValueOnce({ data: { handle, lastCompletedAt: history }, error: null });
    f.rpc.mockResolvedValueOnce(flash);
    await expect(syncAllCompetitorGameStats(f.options)).rejects.toThrow('Failed to plan Flash CTF sync');
    expect(f.readCompetitor).not.toHaveBeenCalled();
    expect(f.rpc.mock.calls[2]).toEqual(['game_stats_finish', {
      p_run_handle: handle, p_coach_context: coachId, p_completed: false, p_synced: null, p_failed: null,
    }]);
  });

  it('keeps an upstream lookup failure best effort without masking SQL permission failures', async () => {
    const f = fixture([competitor]);
    f.sentinel.mockRejectedValueOnce(denial);
    const report = await syncAllCompetitorGameStats(f.options);
    expect(report.skipped).toBe(1);
    expect(f.rpc.mock.calls.map(([name]) => name)).toEqual(['game_stats_begin', 'game_stats_finish']);
    expect(f.logger.warn).toHaveBeenCalledExactlyOnceWith('Flash CTF sentinel lookup failed');
  });

  it('records a roster read failure through the scoped finish operation', async () => {
    const f = fixture();
    f.readRows.mockResolvedValueOnce({ data: null, error: denial });
    await expect(syncAllCompetitorGameStats(f.options)).rejects.toThrow('Failed to list competitors for stats sync');
    expect(f.rpc.mock.calls[1]).toEqual(['game_stats_finish', {
      p_run_handle: handle, p_coach_context: coachId, p_completed: false, p_synced: null, p_failed: null,
    }]);
  });

  it('records an individual failure and keeps the rest of the selected batch', async () => {
    const f = fixture([competitor, other]);
    f.readCompetitor.mockResolvedValueOnce({ data: null, error: denial });
    const report = await syncAllCompetitorGameStats({ ...f.options, forceFullSync: true });
    expect(report.results).toEqual([
      { competitorId, status: 'error', message: 'Competitor synchronization failed' },
      { competitorId: otherId, status: 'dry-run' },
    ]);
    expect(f.rpc.mock.calls[0]).toEqual([
      'game_stats_begin', { p_coach_context: coachId, p_wave: false, p_read_history: false },
    ]);
    expect(f.rpc.mock.calls.at(-1)).toEqual(['game_stats_finish', {
      p_run_handle: handle, p_coach_context: coachId, p_completed: true, p_synced: 0, p_failed: 1,
    }]);
    expect(f.logger.error).toHaveBeenCalledExactlyOnceWith('Game Platform competitor stats sync failed');
  });

  it('does not report success when finalization was denied', async () => {
    const f = fixture();
    f.rpc.mockResolvedValueOnce({ data: { handle, lastCompletedAt: null }, error: null });
    f.rpc.mockResolvedValueOnce({ data: null, error: denial });
    await expect(syncAllCompetitorGameStats(f.options)).rejects.toThrow('Failed to finalize Game Platform stats sync');
    expect(f.rpc).toHaveBeenCalledTimes(2);
  });
});
