import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FlashCtfClient, FlashCtfProgress } from './flash-ctf-client';
import { GamePlatformError } from './http';
import { syncStudentScores, type SyncStudent } from './service';
import type { SkillbitActivity, SkillbitClient, SkillbitSolve } from './skillbit-client';
import { createFakeDatabase } from './test-support';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/secrets', () => ({ readCredential: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ getServiceRoleSupabaseClient: vi.fn() }));

const ada = 'b0000000-0000-4000-8000-000000000001';
const now = '2026-12-14T10:00:00.000Z';
const student = (over: Partial<SyncStudent> = {}): SyncStudent =>
  ({ id: ada, createdAt: '2026-01-01T00:00:00Z', gameHandle: 'cg-ab2cd3', skillbitUserId: 501, syncError: null, ...over });
const solve = (over: Partial<SkillbitSolve> = {}): SkillbitSolve => ({
  id: 101, points: 25, timestamp: '2026-12-01T10:00:00.000Z', category: 'Web Exploitation', challengeId: null, challengeName: null,
  raw: { id: 101, type: 'solve' }, ...over,
});
const activity = (solves: SkillbitSolve[], over: Partial<SkillbitActivity> = {}): SkillbitActivity =>
  ({ solves, latestActivityAt: '2026-12-02T10:00:00.000Z', unreadable: 0, ...over });
const event = (name: string, solveIds: number[]): FlashCtfProgress['flash_ctfs'][number] => ({
  flash_ctf_name: name, flash_ctf_time_start_unix: 1_796_000_000, challenges_solved: solveIds.length, points_earned: 50, rank: 3,
  challenge_solves: solveIds.map((challenge_solve_id) => ({
    challenge_solve_id, challenge_id: 2, challenge_title: 'Fixture', challenge_points: 50, challenge_category: 'crypto',
    timestamp_unix: 1_796_000_100, challenge_retired: false, nist_nice_work_roles: ['SP-SYS-001'],
  })),
});

function setup(options: {
  labs?: SkillbitActivity | Error; flash?: FlashCtfProgress | null | Error; state?: Record<string, unknown>;
  fail?: Parameters<typeof createFakeDatabase>[1]; student?: Partial<SyncStudent>; forceFullSync?: boolean;
} = {}) {
  const person = student(options.student);
  const db = createFakeDatabase({
    competitors: [{ id: ada, game_platform_id: ada, game_platform_sync_error: person.syncError, game_platform_synced_at: null }],
    game_platform_profiles: [{ id: 'm1', competitor_id: ada, synced_user_id: ada, metactf_user_id: 501, sync_error: person.syncError, last_synced_at: null }],
    game_platform_sync_state: options.state ? [{ synced_user_id: ada, ...options.state }] : [],
  }, options.fail);
  const labs = options.labs ?? activity([solve()]);
  const listActivity = vi.fn(async () => { if (labs instanceof Error) throw labs; return labs; });
  const getProgressByEmail = vi.fn(async () => { if (options.flash instanceof Error) throw options.flash; return options.flash ?? null; });
  const run = () => syncStudentScores({
    supabase: db.supabase, skillbit: { listActivity } as unknown as SkillbitClient, flash: { getProgressByEmail } satisfies FlashCtfClient,
    student: person, forceFullSync: options.forceFullSync ?? false,
  });
  const solves = () => db.tables.game_platform_challenge_solves ?? [];
  const state = () => db.tables.game_platform_sync_state[0];
  const stateWrite = () => db.writes.findLast((write) => write.table === 'game_platform_sync_state')!.rows[0];
  return { db, run, solves, state, stateWrite, listActivity, getProgressByEmail };
}

beforeEach(() => { vi.useFakeTimers({ now: new Date(now) }); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('syncStudentScores', () => {
  it("writes Labs solves with the spec's values", async () => {
    const { run, solves, listActivity, getProgressByEmail, db, stateWrite } = setup({
      labs: activity([solve(), solve({ id: 102, category: null, challengeId: 7, challengeName: 'Fixture challenge' })]),
    });
    await expect(run()).resolves.toEqual({ competitorId: ada, status: 'synced', code: null, flash: 'read', unreadable: 0 });
    expect(listActivity).toHaveBeenCalledWith(501);
    expect(getProgressByEmail).toHaveBeenCalledWith('cg-ab2cd3@cyber-guild.org');
    const { id: _id, ...first } = solves()[0];
    expect(first).toEqual({
      synced_user_id: ada, metactf_user_id: 501, challenge_solve_id: 101, challenge_id: null, challenge_title: null,
      challenge_category: 'Web Exploitation', challenge_points: 25, solved_at: '2026-12-01T10:00:00.000Z',
      source: 'odl', event_key: '', raw_payload: { id: 101, type: 'solve' },
    });
    expect(solves()[1]).toMatchObject({ challenge_category: 'Other', challenge_id: 7, challenge_title: 'Fixture challenge' });
    expect(stateWrite()).toMatchObject({ last_result: 'success', error_message: null, last_remote_accessed_at: '2026-12-02T10:00:00.000Z' });
    expect(db.tables.competitors[0].game_platform_synced_at).toBe(now);
    expect(db.tables.game_platform_profiles[0].last_synced_at).toBe(now);
  });

  it('writes solves newer than the last sync minus 24 hours', async () => {
    const labs = activity([solve({ id: 1, timestamp: '2026-12-01T11:59:00.000Z' }), solve({ id: 2, timestamp: '2026-12-01T12:01:00.000Z' })]);
    const state = { last_odl_synced_at: '2026-12-02T12:00:00+00:00' };
    const written = async (options: Parameters<typeof setup>[0]) => {
      const { run, solves } = setup({ labs, ...options });
      await run();
      return solves().map((row) => row.challenge_solve_id);
    };
    await expect(written({ state })).resolves.toEqual([2]);
    await expect(written({})).resolves.toEqual([1, 2]);
    await expect(written({ state, forceFullSync: true })).resolves.toEqual([1, 2]);
  });

  it('accepts the same solve number from Labs and two Flash CTF events', async () => {
    const { run, solves, db } = setup({ flash: { flash_ctfs: [event('March', [101]), event('April', [101])] } });
    await run();
    expect(solves().map((row) => [row.source, row.event_key, row.challenge_solve_id])).toEqual([
      ['odl', '', 101], ['flash_ctf', 'March:1796000000', 101], ['flash_ctf', 'April:1796000000', 101],
    ]);
    expect(solves()[1]).toMatchObject({ challenge_category: 'Cryptography', challenge_title: 'Fixture', metactf_user_id: null });
    expect(db.tables.game_platform_flash_ctf_events.map((row) => row.event_id)).toEqual(['March:1796000000', 'April:1796000000']);
  });

  it('writes one row when paging returns a solve twice, or MetaCTF an event twice', async () => {
    const { run, solves, db } = setup({
      labs: activity([solve(), solve({ points: 30 })]), flash: { flash_ctfs: [event('March', [5, 5]), event('March', [5])] },
    });
    await expect(run()).resolves.toMatchObject({ status: 'synced', code: null });
    expect(solves()).toHaveLength(2);
    expect(solves()[0].challenge_points).toBe(30);
    expect(db.tables.game_platform_flash_ctf_events).toHaveLength(1);
  });

  it('advances the Labs timestamp to the start of the read', async () => {
    const { run, state, listActivity } = setup();
    const read = listActivity.getMockImplementation()!;
    listActivity.mockImplementation(async () => { vi.setSystemTime(new Date('2026-12-14T10:05:00Z')); return read(); });
    await run();
    expect(state().last_odl_synced_at).toBe(now);
    expect(state().last_flash_ctf_synced_at).toEqual(expect.any(String));
  });

  it('keeps the timestamp when a row is unreadable', async () => {
    const { run, solves, stateWrite } = setup({ labs: activity([solve()], { unreadable: 1 }) });
    await expect(run()).resolves.toMatchObject({ status: 'synced', unreadable: 1 });
    expect(solves()).toHaveLength(1);
    expect(stateWrite()).not.toHaveProperty('last_odl_synced_at');
  });

  it.each(['game_platform_challenge_solves', 'game_platform_sync_state', 'competitors'])(
    'reports a failed write to %s and keeps the timestamp', async (table) => {
      const { run, db } = setup({ fail: { fail: (call) => call.table === table && call.operation !== 'select' } });
      await expect(run()).resolves.toMatchObject({ status: 'error', code: 'sync_write_failed' });
      const states = db.tables.game_platform_sync_state;
      expect(states[0]?.last_odl_synced_at).toBeUndefined();
      if (states[0]) expect(states[0]).toMatchObject({ last_result: 'failure', error_message: 'sync_write_failed' });
    });

  it('sets the totals flag only when rows were written', async () => {
    const some = setup();
    await some.run();
    expect(some.stateWrite().needs_totals_refresh).toBe(true);
    const none = setup({ labs: activity([]), state: { needs_totals_refresh: true } });
    await expect(none.run()).resolves.toMatchObject({ status: 'skipped_no_new_data' });
    expect(none.stateWrite()).not.toHaveProperty('needs_totals_refresh');
    expect(none.state().needs_totals_refresh).toBe(true);
  });

  it('keeps Labs when Flash CTF fails', async () => {
    for (const [error, flash] of [[new GamePlatformError('unauthorized', 401), 'failed'], [new GamePlatformError('rate_limited', 429), 'rate_limited']] as const) {
      const { run, solves, stateWrite, db } = setup({ flash: error });
      await expect(run()).resolves.toEqual({ competitorId: ada, status: 'synced', code: 'flash_ctf_failed', flash, unreadable: 0 });
      expect(solves()).toHaveLength(1);
      expect(stateWrite()).toMatchObject({ last_result: 'success', error_message: 'flash_ctf_failed', last_odl_synced_at: now });
      expect(stateWrite()).not.toHaveProperty('last_flash_ctf_synced_at');
      expect(db.tables.competitors[0].game_platform_sync_error).toBeNull();
    }
  });

  it('keeps Flash CTF when Labs fails', async () => {
    const { run, solves, stateWrite, db } = setup({ labs: new GamePlatformError('unavailable', 503), flash: { flash_ctfs: [event('March', [5])] } });
    await expect(run()).resolves.toMatchObject({ status: 'error', code: 'skillbit_unavailable', flash: 'read' });
    expect(solves().map((row) => row.source)).toEqual(['flash_ctf']);
    expect(stateWrite()).toMatchObject({ last_result: 'failure', error_message: 'skillbit_unavailable', last_flash_ctf_synced_at: now, needs_totals_refresh: true });
    expect(stateWrite()).not.toHaveProperty('last_odl_synced_at');
    expect(db.tables.competitors[0]).toMatchObject({ game_platform_sync_error: null, game_platform_synced_at: null });
  });

  it('treats no Flash CTF record as a successful read', async () => {
    const { run, stateWrite } = setup({ flash: null });
    await expect(run()).resolves.toMatchObject({ code: null, flash: 'read' });
    expect(stateWrite().last_flash_ctf_synced_at).toBe(now);
  });

  it.each([['not found', new GamePlatformError('not_found', 404)], ['out of scope', new GamePlatformError('forbidden', 403, 'OUT_OF_SCOPE')]])(
    'marks a missing student and keeps the link: %s', async (_label, labs) => {
      const { run, db } = setup({ labs });
      await expect(run()).resolves.toMatchObject({ status: 'skipped_remote_missing', code: 'skillbit_user_missing' });
      expect(db.tables.competitors[0]).toMatchObject({ game_platform_id: ada, game_platform_sync_error: 'skillbit_user_missing' });
      expect(db.tables.game_platform_profiles[0]).toMatchObject({ metactf_user_id: 501, sync_error: 'skillbit_user_missing' });
    });

  it.each([new GamePlatformError('unauthorized', 401), new GamePlatformError('forbidden', 403, 'READ_ONLY'), new GamePlatformError('rate_limited', 429)])(
    'stops the run on a refused key: %s', async (labs) => {
      await expect(setup({ labs }).run()).rejects.toBe(labs);
    });

  it('a successful read clears an old error but not a mismatch', async () => {
    const old = setup({ student: { syncError: 'skillbit_user_missing' } });
    await old.run();
    expect(old.db.tables.competitors[0].game_platform_sync_error).toBeNull();
    expect(old.db.tables.game_platform_profiles[0].sync_error).toBeNull();
    for (const labs of [undefined, new GamePlatformError('not_found', 404)]) {
      const mismatch = setup({ student: { syncError: 'skillbit_identity_mismatch' }, labs });
      await mismatch.run();
      expect(mismatch.db.tables.competitors[0].game_platform_sync_error).toBe('skillbit_identity_mismatch');
      expect(mismatch.db.tables.game_platform_profiles[0].sync_error).toBe('skillbit_identity_mismatch');
    }
  });

  it('reads Labs only when the student has no handle', async () => {
    const { run, getProgressByEmail } = setup({ student: { gameHandle: null } });
    await expect(run()).resolves.toMatchObject({ status: 'synced', flash: 'off' });
    expect(getProgressByEmail).not.toHaveBeenCalled();
  });
});
