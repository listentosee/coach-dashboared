import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CredentialUnavailableError } from '@/lib/secrets/errors';
import { GamePlatformError } from './http';
import { syncAllCompetitorGameStats } from './service';
import type { SkillbitMember } from './skillbit-client';
import { createFakeDatabase } from './test-support';

const { readCredential, captureMessage } = vi.hoisted(() => ({ readCredential: vi.fn(), captureMessage: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@sentry/nextjs', () => ({ captureMessage }));
vi.mock('@/lib/secrets', () => ({ readCredential }));
vi.mock('@/lib/supabase/server', () => ({ getServiceRoleSupabaseClient: vi.fn() }));

const id = (n: number) => `b0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const createdAt = (n: number) => `2026-01-01T00:${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}+00:00`;
const cursorAt = (n: number) => ({ createdAt: createdAt(n), id: id(n) });
const alphabet = 'abcdefghjk';
const handle = (n: number) => `cg-aaa${[...String(n).padStart(3, '0')].map((digit) => alphabet[Number(digit)]).join('')}`;

type Options = Partial<Parameters<typeof syncAllCompetitorGameStats>[0]>;
function setup(count: number, over: { unlinked?: number[]; members?: SkillbitMember[] } = {}) {
  const numbers = Array.from({ length: count }, (_, n) => n + 1);
  const db = createFakeDatabase({
    competitors: numbers.map((n) => ({
      id: id(n), coach_id: n % 2 ? 'coach-odd' : 'coach-even', created_at: createdAt(n), game_handle: handle(n), game_platform_id: id(n),
      game_platform_sync_error: null, status: 'pending',
    })),
    game_platform_profiles: numbers.filter((n) => !over.unlinked?.includes(n)).map((n) => ({
      id: `m${n}`, competitor_id: id(n), synced_user_id: id(n), metactf_role: 'user', metactf_user_id: 500 + n, sync_error: null,
    })),
  });
  const order: string[] = [];
  const skillbit = {
    listOrgs: vi.fn(async () => { order.push('orgs'); return [{ id: 5 }]; }),
    listActiveMembers: vi.fn(async () => over.members ?? []),
    listInvites: vi.fn(async () => []),
    addMembers: vi.fn(async (_orgId: number, addresses: string[]) =>
      addresses.map((address) => ({ address, ok: false, kind: null, userId: null, error: 'INVALID_IDENTIFIER' }))),
    listActivity: vi.fn(async (userId: number) => { order.push(`labs ${userId - 500}`); return { solves: [], latestActivityAt: null, unreadable: 0 }; }),
  };
  const flash = { getProgressByEmail: vi.fn(async (_email: string) => null) };
  const run = (options: Options = {}) =>
    syncAllCompetitorGameStats({ supabase: db.supabase, allowWrap: true, clients: { skillbit, flash }, ...options });
  return { db, skillbit, flash, run, order, runRow: () => db.tables.game_platform_sync_runs[0] };
}

beforeEach(() => {
  vi.stubEnv('GAME_PLATFORM_INTEGRATION_ENABLED', 'true');
  readCredential.mockReset();
  for (const level of ['error', 'warn'] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('syncAllCompetitorGameStats', () => {
  it('links first, then reads the batch', async () => {
    const { run, order, runRow } = setup(2, { unlinked: [2], members: [{ userId: 502, username: null, email: `${handle(2)}@cyber-guild.org` }] });
    const result = await run();
    expect(order).toEqual(['orgs', 'labs 1', 'labs 2']);
    expect(result).toMatchObject({
      total: 2, synced: 0, skipped: 2, failed: 0, unreadable: 0, codes: [], links: { linked: 1 },
      nextCursor: cursorAt(2), remaining: false, wrapped: false,
    });
    expect(runRow()).toMatchObject({ status: 'completed', sync_type: 'wave', competitors_synced: 0, competitors_failed: 0, error_message: null });
  });

  it('reads only verified students', async () => {
    const { run, skillbit, flash } = setup(2, { unlinked: [1] });
    expect((await run()).results.map((result) => result.status)).toEqual(['skipped_not_linked', 'skipped_no_new_data']);
    expect(skillbit.listActivity.mock.calls).toEqual([[502]]);
    expect(flash.getProgressByEmail).toHaveBeenCalledTimes(1);
  });

  it('reads one coach when asked', async () => {
    const { run } = setup(4);
    expect((await run({ coachId: 'coach-even' })).results.map((result) => result.competitorId)).toEqual([id(2), id(4)]);
  });

  it('stops starting students after 120 seconds and keeps the cursor at the last finished one', async () => {
    const { run, skillbit } = setup(4);
    let time = 0;
    skillbit.listActivity.mockImplementation(async () => { time += 60_000; return { solves: [], latestActivityAt: null, unreadable: 0 }; });
    expect(await run({ now: () => time })).toMatchObject({ total: 2, remaining: true, nextCursor: cursorAt(2) });
  });

  it('always finishes at least one student', async () => {
    const { run, skillbit } = setup(3);
    let time = 0;
    skillbit.listOrgs.mockImplementation(async () => { time = 500_000; return [{ id: 5 }]; });
    expect(await run({ now: () => time })).toMatchObject({ total: 1, remaining: true, nextCursor: cursorAt(1) });
  });

  it('stops Flash CTF after three failures in a row', async () => {
    const failing = setup(6);
    failing.flash.getProgressByEmail.mockRejectedValue(new GamePlatformError('unavailable', 503));
    expect((await failing.run()).codes).toEqual(['flash_ctf_failed']);
    expect(failing.flash.getProgressByEmail).toHaveBeenCalledTimes(3);
    expect(failing.skillbit.listActivity).toHaveBeenCalledTimes(6);

    const recovering = setup(6);
    const down = new GamePlatformError('unavailable', 503);
    recovering.flash.getProgressByEmail.mockRejectedValueOnce(down).mockRejectedValueOnce(down).mockResolvedValueOnce(null)
      .mockRejectedValueOnce(down).mockRejectedValueOnce(down);
    await recovering.run();
    expect(recovering.flash.getProgressByEmail).toHaveBeenCalledTimes(6);

    const limited = setup(3);
    limited.flash.getProgressByEmail.mockRejectedValue(new GamePlatformError('rate_limited', 429));
    await limited.run();
    expect(limited.flash.getProgressByEmail).toHaveBeenCalledTimes(1);
  });

  it('continues without Flash CTF when its key is missing', async () => {
    const { run, runRow } = setup(1);
    readCredential.mockImplementation(async (operation: string) => {
      if (operation === 'gamePlatformCtfApi') throw new CredentialUnavailableError('empty');
      return 'fixture-key';
    });
    const fetchImpl = vi.fn(async (url: URL | RequestInfo) => new Response(JSON.stringify(
      { items: String(url).includes('/orgs?') ? [{ id: 5 }] : [], page: 1, pages: 1, total: 0 })));
    vi.stubGlobal('fetch', fetchImpl);
    expect((await run({ clients: undefined })).codes).toEqual(['flash_ctf_credential']);
    expect(readCredential.mock.calls).toEqual([['gamePlatformApi', 'coach_app'], ['gamePlatformCtfApi', 'coach_app']]);
    expect(fetchImpl.mock.calls.every(([url]) => String(url).startsWith('https://app.skillbit.com/'))).toBe(true);
    expect(runRow()).toMatchObject({ status: 'completed', error_message: 'flash_ctf_credential' });
  });

  it('fails the run when the SkillBit key is missing or refused', async () => {
    const missing = setup(1);
    const unavailable = new CredentialUnavailableError('empty');
    readCredential.mockRejectedValue(unavailable);
    await expect(missing.run({ clients: undefined })).rejects.toBe(unavailable);

    const refused = setup(1);
    const unauthorized = new GamePlatformError('unauthorized', 401);
    refused.skillbit.listActivity.mockRejectedValue(unauthorized);
    await expect(refused.run()).rejects.toBe(unauthorized);

    for (const { runRow, db } of [missing, refused]) {
      expect(runRow().status).toBe('failed');
      expect(new Set(db.writtenTables())).toEqual(new Set(['game_platform_sync_runs']));
    }
  });

  it('continues with scores when linking stops', async () => {
    const { run, skillbit, runRow } = setup(1);
    skillbit.listOrgs.mockResolvedValue([]);
    skillbit.listActivity.mockRejectedValue(new GamePlatformError('unavailable', 503));
    expect(await run()).toMatchObject({ codes: ['skillbit_org_scope', 'skillbit_unavailable'], failed: 1 });
    expect(runRow()).toMatchObject({ status: 'completed', error_message: 'skillbit_org_scope, skillbit_unavailable', competitors_failed: 1 });
  });

  it('continues after one student fails unexpectedly, without the error text', async () => {
    const { run, skillbit } = setup(2);
    skillbit.listActivity.mockRejectedValueOnce(new Error('cg-aaaaab secret detail'));
    const result = await run();
    expect(result.results.map(({ status, code }) => [status, code])).toEqual([['error', 'sync_write_failed'], ['skipped_no_new_data', null]]);
    expect(JSON.stringify([result, vi.mocked(console.error).mock.calls])).not.toContain('secret detail');
  });

  it('wraps to the first student only when allowWrap is true', async () => {
    const stop = setup(50);
    expect(await stop.run({ allowWrap: false, batchSize: 50 })).toMatchObject({ total: 50, remaining: true, nextCursor: cursorAt(50) });
    expect(await stop.run({ allowWrap: false, batchSize: 50, cursor: cursorAt(50) })).toMatchObject({ total: 0, remaining: false, wrapped: false });
    const recurring = setup(3);
    expect(await recurring.run({ batchSize: 2, cursor: cursorAt(3) })).toMatchObject({ total: 2, wrapped: true, nextCursor: cursorAt(2) });
    expect(await recurring.run({ batchSize: 2, cursor: cursorAt(2) })).toMatchObject({ total: 1, wrapped: false, nextCursor: cursorAt(3) });
  });

  it('reads 50 students unless told otherwise, and never more than 200', async () => {
    const { run } = setup(210);
    expect((await run()).total).toBe(50);
    expect((await run({ batchSize: 1_000 })).total).toBe(200);
  });

  it('reports the add counts, and a fixed code when SkillBit rejects a student', async () => {
    const { run, db, runRow } = setup(1, { unlinked: [1] });
    Object.assign(db.tables.competitors[0], { auth_user_id: 'auth-1', game_platform_id: null, status: 'profile', is_active: true });
    db.tables.profiles = [{ id: 'coach-odd', is_approved: true }];
    db.tables.activity_logs = [{ id: 'l1', action: 'game_platform_saml_launch', entity_type: 'competitor', entity_id: id(1) }];
    const result = await run();
    expect(result.adds).toMatchObject({ sent: 1, failed: 1 });
    expect(result.codes).toContain('skillbit_member_add');
    expect(runRow().error_message).toContain('skillbit_member_add');
  });

  it('makes no API call and no student write when the integration is off or dryRun is true', async () => {
    for (const off of [true, false]) {
      vi.stubEnv('GAME_PLATFORM_INTEGRATION_ENABLED', off ? 'false' : 'true');
      const { run, skillbit, flash, db } = setup(2);
      const result = await run({ dryRun: !off, batchSize: 2 });
      expect(result).toMatchObject({ total: 2, skipped: 2, links: null, adds: null, remaining: false });
      expect(result.results.map(({ status }) => status)).toEqual(['dry-run', 'dry-run']);
      expect(skillbit.listOrgs).not.toHaveBeenCalled();
      expect(skillbit.listActivity).not.toHaveBeenCalled();
      expect(flash.getProgressByEmail).not.toHaveBeenCalled();
      expect(readCredential).not.toHaveBeenCalled();
      expect(new Set(db.writtenTables())).toEqual(new Set(['game_platform_sync_runs']));
    }
  });
});
