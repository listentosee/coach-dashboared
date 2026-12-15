import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { refreshStudentTotals, sweepPendingTotalsRefresh } from './service';
import { createFakeDatabase, type FakeCall } from './test-support';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/secrets', () => ({ readCredential: vi.fn() }));

const [a, b, c] = ['a', 'b', 'c'].map((letter) => `${letter}0000000-0000-4000-8000-000000000001`);
const totals = (id: string, points: number) => ({
  synced_user_id: id, challenges_completed: points / 10, total_score: points, monthly_ctf_challenges: 1, last_activity: '2026-12-01T10:00:00+00:00',
});
const students = (...ids: string[]) => ids.map((id) => ({ competitorId: id, syncedUserId: id }));

function setup(fail?: (call: FakeCall) => boolean) {
  const db = createFakeDatabase({
    competitors: [a, b, c].map((id) => ({ id, game_platform_id: id, coach_id: id === c ? 'coach-2' : 'coach-1' })),
    game_platform_stats: [{ id: 'stats-a', competitor_id: a, total_score: 1, challenges_completed: 1 }],
    game_platform_sync_state: [a, b, c].map((id) => ({ synced_user_id: id, needs_totals_refresh: true })),
  }, { fail });
  db.functions.get_game_platform_totals = ({ p_synced_user_ids }) =>
    ({ data: p_synced_user_ids.map((id: string, n: number) => totals(id, (n + 1) * 100)), error: null });
  const flags = () => db.tables.game_platform_sync_state.map((row) => row.needs_totals_refresh);
  return { ...db, flags };
}

beforeEach(() => {
  vi.stubEnv('GAME_PLATFORM_INTEGRATION_ENABLED', 'true');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('refreshStudentTotals', () => {
  it('asks once for the whole batch', async () => {
    const { supabase, rpcs, reads } = setup();
    await expect(refreshStudentTotals({ supabase, students: students(a, b) })).resolves.toEqual([
      { syncedUserId: a, status: 'success' }, { syncedUserId: b, status: 'success' },
    ]);
    expect(rpcs).toEqual([{ name: 'get_game_platform_totals', args: { p_synced_user_ids: [a, b] } }]);
    expect(reads).not.toContain('game_platform_challenge_solves');
    expect(reads).not.toContain('game_platform_flash_ctf_events');
  });

  it('updates an existing stats row and inserts a missing one', async () => {
    const { supabase, tables, flags } = setup();
    await refreshStudentTotals({ supabase, students: students(a, b) });
    expect(tables.game_platform_stats).toHaveLength(2);
    expect(tables.game_platform_stats[0]).toMatchObject({
      id: 'stats-a', competitor_id: a, challenges_completed: 10, total_score: 100, monthly_ctf_challenges: 1, last_activity: '2026-12-01T10:00:00+00:00',
    });
    expect(tables.game_platform_stats[1]).toMatchObject({ competitor_id: b, total_score: 200 });
    expect(flags()).toEqual([false, false, true]);
  });

  it('clears the flag only after the stats write succeeds', async () => {
    const { supabase, flags } = setup(({ table, operation }) => table === 'game_platform_stats' && operation === 'insert');
    await expect(refreshStudentTotals({ supabase, students: students(a, b) })).resolves.toEqual([
      { syncedUserId: a, status: 'success' }, { syncedUserId: b, status: 'failed' },
    ]);
    expect(flags()).toEqual([false, true, true]);
  });

  it('marks every student failed and clears no flag when the function fails', async () => {
    const { supabase, functions, flags, writes } = setup();
    functions.get_game_platform_totals = () => ({ data: null, error: { message: 'fixture' } });
    const results = await refreshStudentTotals({ supabase, students: students(a, b) });
    expect(results.map(({ status }) => status)).toEqual(['failed', 'failed']);
    expect(flags()).toEqual([true, true, true]);
    expect(writes).toEqual([]);
  });

  it('fails a student that the function left out', async () => {
    const { supabase, functions, flags } = setup();
    functions.get_game_platform_totals = () => ({ data: [totals(a, 100)], error: null });
    const results = await refreshStudentTotals({ supabase, students: students(a, b) });
    expect(results.map(({ status }) => status)).toEqual(['success', 'failed']);
    expect(flags()).toEqual([false, true, true]);
  });
});

describe('sweepPendingTotalsRefresh', () => {
  it('refreshes the flagged students of one coach', async () => {
    const { supabase, flags, rpcs } = setup();
    await expect(sweepPendingTotalsRefresh({ supabase, coachId: 'coach-2' })).resolves.toMatchObject({ refreshed: 1, failed: 0, nextCursor: null });
    expect(rpcs).toHaveLength(1);
    expect(flags()).toEqual([true, true, false]);
  });

  it('keeps the forceAll cursor', async () => {
    const { supabase } = setup();
    const first = await sweepPendingTotalsRefresh({ supabase, forceAll: true, batchSize: 2 });
    expect(first).toMatchObject({ total: 2, refreshed: 2, failed: 0, nextCursor: { id: b } });
    await expect(sweepPendingTotalsRefresh({ supabase, forceAll: true, batchSize: 2, cursor: first.nextCursor }))
      .resolves.toMatchObject({ total: 1, refreshed: 1, nextCursor: null });
  });

  it('writes nothing in a dry run or while the integration is off', async () => {
    for (const value of ['true', 'false']) {
      vi.stubEnv('GAME_PLATFORM_INTEGRATION_ENABLED', value);
      for (const forceAll of [true, false]) {
        const { supabase, writes, rpcs, flags } = setup();
        await sweepPendingTotalsRefresh({ supabase, forceAll, dryRun: value === 'true' });
        expect([writes, rpcs]).toEqual([[], []]);
        expect(flags()).toEqual([true, true, true]);
      }
    }
  });
});
