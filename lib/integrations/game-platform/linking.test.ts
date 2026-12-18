import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GamePlatformError, type GamePlatformErrorKind } from './http';
import { linkStudents, setStudentSyncError } from './linking';
import type { SkillbitAddResult, SkillbitClient, SkillbitInvite, SkillbitMember } from './skillbit-client';
import { describeSyncError } from './sync-codes';
import { createFakeDatabase } from './test-support';

const captureMessage = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('@sentry/nextjs', () => ({ captureMessage }));

const id = (n: number) => `b0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ada = id(1);
const address = 'cg-ab2cd3@cyber-guild.org';
const student = (over: Record<string, unknown> = {}) => ({
  id: ada, game_handle: 'cg-ab2cd3', game_platform_id: null, game_platform_sync_error: null, status: 'profile', is_18_or_over: true,
  email_school: 'fixture@example.invalid', grade: '12', gender: 'fixture', race: 'fixture', ethnicity: 'fixture',
  level_of_technology: 'fixture', years_competing: 0, participation_agreement_date: '2026-01-01T00:00:00Z', ...over,
});
const mapping = (over: Record<string, unknown> = {}) => ({
  id: 'mapping-1', competitor_id: ada, coach_id: null, synced_user_id: ada, metactf_role: 'user', metactf_user_id: 501,
  metactf_username: 'fixture-user', status: 'approved', sync_error: null, ...over,
});
const linkedStudent = (over: Record<string, unknown> = {}) => student({ game_platform_id: ada, status: 'complete', ...over });
const member = (userId: number, email: string | null = address): SkillbitMember => ({ userId, username: 'fixture-user', email });
const clientWith = (members: SkillbitMember[] | Error, orgs: Array<{ id: number }> | Error = [{ id: 5 }]) => ({
  listOrgs: vi.fn(async () => { if (orgs instanceof Error) throw orgs; return orgs; }),
  listActiveMembers: vi.fn(async () => { if (members instanceof Error) throw members; return members; }),
  listInvites: vi.fn(async (): Promise<SkillbitInvite[]> => []),
  addMembers: vi.fn(async (_orgId: number, addresses: string[]): Promise<SkillbitAddResult[]> =>
    addresses.map((one) => ({ address: one, ok: true, kind: 'ghost_invite', userId: null, error: null }))),
  listActivity: vi.fn(),
}) satisfies SkillbitClient;

const logs = (['log', 'info', 'warn', 'error'] as const);
beforeEach(() => { captureMessage.mockClear(); logs.forEach((level) => vi.spyOn(console, level).mockImplementation(() => {})); });
afterEach(() => vi.restoreAllMocks());
const logged = () => JSON.stringify([logs.map((level) => vi.mocked(console[level]).mock.calls), captureMessage.mock.calls]);

describe('linkStudents', () => {
  it('links an exact address match', async () => {
    const db = createFakeDatabase({ competitors: [student()] });
    const result = await linkStudents({ supabase: db.supabase, client: clientWith([member(501)]) });
    expect(result).toEqual({
      summary: { linked: 1, mismatched: 0, duplicateAddresses: 0, failed: 0 },
      adds: { sent: 0, invited: 0, joined: 0, failed: 0, pending: 0, pendingOverDay: 0, pendingOverWeek: 0 },
      code: null,
    });
    expect(db.writtenTables()).toEqual(['game_platform_profiles', 'game_platform_stats', 'competitors']);
    expect(db.tables.game_platform_profiles).toEqual([expect.objectContaining({
      competitor_id: ada, coach_id: null, synced_user_id: ada, metactf_role: 'user', metactf_user_id: 501,
      metactf_username: 'fixture-user', status: 'approved', sync_error: null,
    })]);
    expect(db.tables.game_platform_stats).toEqual([expect.objectContaining({
      competitor_id: ada, challenges_completed: 0, monthly_ctf_challenges: 0, total_score: 0,
    })]);
    expect(db.tables.competitors[0]).toMatchObject({ game_platform_id: ada, status: 'complete' });
    expect(db.writes.flatMap((write) => write.rows.flatMap(Object.keys))).not.toContain('game_handle');
  });

  it('matches without regard to letter case', async () => {
    const db = createFakeDatabase({ competitors: [student()] });
    await linkStudents({ supabase: db.supabase, client: clientWith([member(501, 'CG-AB2CD3@Cyber-Guild.org')]) });
    expect(db.tables.competitors[0].game_platform_id).toBe(ada);
  });

  it('ignores an address with extra characters, another domain or a matching username only', async () => {
    const db = createFakeDatabase({ competitors: [student()] });
    const { summary } = await linkStudents({ supabase: db.supabase, client: clientWith([
      member(1, `x${address}`), member(2, `${address}.example.invalid`), member(3, 'cg-ab2cd3@example.invalid'),
      { userId: 4, username: 'cg-ab2cd3', email: null },
    ]) });
    expect(summary.linked).toBe(0);
    expect(db.writes).toEqual([]);
  });

  it('ignores members who are not students', async () => {
    const db = createFakeDatabase({ competitors: [student()] });
    const result = await linkStudents({ supabase: db.supabase, client: clientWith([member(9, 'coach-fixture@example.invalid')]) });
    expect(db.writes).toEqual([]);
    expect(JSON.stringify(result) + logged()).not.toContain('coach-fixture');
  });

  it('uses neither of two members with one address', async () => {
    const db = createFakeDatabase({ competitors: [student()] });
    const { summary } = await linkStudents({ supabase: db.supabase, client: clientWith([member(501), member(502)]) });
    expect(summary).toMatchObject({ linked: 0, duplicateAddresses: 1 });
    expect(db.writes).toEqual([]);
  });

  it('accepts one member that paging returns twice', async () => {
    const db = createFakeDatabase({ competitors: [student()] });
    const { summary } = await linkStudents({ supabase: db.supabase, client: clientWith([member(501), member(501)]) });
    expect(summary).toMatchObject({ linked: 1, duplicateAddresses: 0 });
  });

  it('records a changed number and keeps the link', async () => {
    const db = createFakeDatabase({ competitors: [linkedStudent()], game_platform_profiles: [mapping()] });
    const run = () => linkStudents({ supabase: db.supabase, client: clientWith([member(777)]) });
    expect((await run()).summary).toMatchObject({ linked: 0, mismatched: 1 });
    expect(db.tables.game_platform_profiles[0]).toMatchObject({ metactf_user_id: 501, status: 'approved', sync_error: 'skillbit_identity_mismatch' });
    expect(db.tables.competitors[0]).toMatchObject({ game_platform_id: ada, game_platform_sync_error: 'skillbit_identity_mismatch' });
    expect(captureMessage).toHaveBeenCalledTimes(1);
    expect(captureMessage.mock.calls[0][1]).toMatchObject({ tags: { students: 1 } });
    expect(logged()).not.toMatch(/cg-ab2cd3|b0000000|501|777/);

    db.writes.length = 0;
    expect((await run()).summary.mismatched).toBe(1);
    expect(captureMessage).toHaveBeenCalledTimes(1);
    expect(db.writes).toEqual([]);
  });

  it('clears a mismatch when the numbers agree again', async () => {
    const error = 'skillbit_identity_mismatch';
    const db = createFakeDatabase({
      competitors: [linkedStudent({ game_platform_sync_error: error })], game_platform_profiles: [mapping({ sync_error: error })],
    });
    await linkStudents({ supabase: db.supabase, client: clientWith([member(501)]) });
    expect(db.tables.competitors[0].game_platform_sync_error).toBeNull();
    expect(db.tables.game_platform_profiles[0].sync_error).toBeNull();
  });

  it('never gives a second student a number that another student holds', async () => {
    const db = createFakeDatabase({
      competitors: [linkedStudent(), student({ id: id(2), game_handle: 'cg-xy9zw8' })], game_platform_profiles: [mapping()],
    });
    const { summary } = await linkStudents({ supabase: db.supabase, client: clientWith([member(501, 'cg-xy9zw8@cyber-guild.org')]) });
    expect(summary).toMatchObject({ linked: 0, mismatched: 1 });
    expect(db.tables.game_platform_profiles).toHaveLength(1);
    expect(db.tables.competitors[1]).toMatchObject({ game_platform_id: null, game_platform_sync_error: 'skillbit_identity_mismatch' });
  });

  it('finishes a link that stopped half-way', async () => {
    const db = createFakeDatabase({ competitors: [student()], game_platform_profiles: [mapping()] });
    expect((await linkStudents({ supabase: db.supabase, client: clientWith([member(501)]) })).summary.linked).toBe(1);
    expect(db.writtenTables()).toEqual(['game_platform_stats', 'competitors']);
  });

  it('links again after the migration cleared the old number', async () => {
    const db = createFakeDatabase({
      competitors: [linkedStudent()], game_platform_stats: [{ id: 'stats-1', competitor_id: ada, total_score: 40 }],
      game_platform_profiles: [mapping({ metactf_user_id: null, metactf_username: null, status: 'pending' })],
    });
    await linkStudents({ supabase: db.supabase, client: clientWith([member(501)]) });
    expect(db.writtenTables()).toEqual(['game_platform_profiles']);
    expect(db.tables.game_platform_profiles[0]).toMatchObject({ metactf_user_id: 501, status: 'approved' });
    expect(db.tables.game_platform_stats).toEqual([{ id: 'stats-1', competitor_id: ada, total_score: 40 }]);
  });

  it('changes nothing on a second run', async () => {
    const db = createFakeDatabase({ competitors: [student()] });
    const run = () => linkStudents({ supabase: db.supabase, client: clientWith([member(501)]) });
    await run();
    db.writes.length = 0;
    expect((await run()).summary).toEqual({ linked: 0, mismatched: 0, duplicateAddresses: 0, failed: 0 });
    expect(db.writes).toEqual([]);
  });

  it('links the others when one write fails', async () => {
    const handles = ['cg-ab2cd3', 'cg-ab2cd4', 'cg-ab2cd5'];
    const db = createFakeDatabase(
      { competitors: handles.map((game_handle, n) => student({ id: id(n + 1), game_handle })) },
      { fail: ({ table, operation, rows }) => table === 'game_platform_profiles' && operation === 'upsert' && rows[0].competitor_id === id(2) },
    );
    const members = handles.map((handle, n) => member(501 + n, `${handle}@cyber-guild.org`));
    const { summary } = await linkStudents({ supabase: db.supabase, client: clientWith(members) });
    expect(summary).toMatchObject({ linked: 2, failed: 1 });
    expect(db.tables.competitors.map((row) => row.game_platform_id)).toEqual([id(1), null, id(3)]);
    expect(logged()).not.toMatch(/cg-ab2cd|cyber-guild/);
  });

  it.each([['zero', []], ['two', [{ id: 5 }, { id: 6 }]]])('stops on %s organizations', async (_label, orgs) => {
    const db = createFakeDatabase({ competitors: [student()] });
    const client = clientWith([member(501)], orgs);
    expect((await linkStudents({ supabase: db.supabase, client })).code).toBe('skillbit_org_scope');
    expect(client.listActiveMembers).not.toHaveBeenCalled();
    expect(db.writes).toEqual([]);
  });

  it('writes nothing when a later member page fails', async () => {
    const db = createFakeDatabase({ competitors: [student()] });
    const result = await linkStudents({ supabase: db.supabase, client: clientWith(new GamePlatformError('unavailable', 503)) });
    expect(result).toEqual({ summary: { linked: 0, mismatched: 0, duplicateAddresses: 0, failed: 0 }, adds: null, code: 'skillbit_member_list' });
    expect(db.writes).toEqual([]);
  });

  it.each<GamePlatformErrorKind>(['unavailable', 'not_found', 'rejected', 'invalid_response'])(
    'reports a failed organization list the same way: %s', async (kind) => {
      const client = clientWith([], new GamePlatformError(kind));
      expect((await linkStudents({ supabase: createFakeDatabase().supabase, client })).code).toBe('skillbit_member_list');
    });

  it.each<GamePlatformErrorKind>(['unauthorized', 'forbidden', 'rate_limited'])(
    'lets a refused key and a long rate limit stop the run: %s', async (kind) => {
      for (const client of [clientWith([], new GamePlatformError(kind)), clientWith(new GamePlatformError(kind))]) {
        await expect(linkStudents({ supabase: createFakeDatabase().supabase, client })).rejects.toMatchObject({ kind });
      }
    });

  it('reads more than 1,000 students', async () => {
    const others = Array.from({ length: 1_000 }, (_, n) => student({ id: id(n + 1), game_handle: `cg-old${n}` }));
    const last = student({ id: id(5_000) });
    const db = createFakeDatabase({ competitors: [last, ...others] });
    expect((await linkStudents({ supabase: db.supabase, client: clientWith([member(501)]) })).summary.linked).toBe(1);
    expect(db.reads.filter((table) => table === 'competitors')).toHaveLength(2);
    expect(last.game_platform_id).toBe(last.id);
  });

  it('stops before the first write when the students cannot be read', async () => {
    const db = createFakeDatabase({ competitors: [student()] }, { fail: ({ table, operation }) => table === 'game_platform_profiles' && operation === 'select' });
    await expect(linkStudents({ supabase: db.supabase, client: clientWith([member(501)]) })).rejects.toThrow('Could not load');
    expect(db.writes).toEqual([]);
  });
});

describe('linkStudents: adding students to the organization', () => {
  const coach = 'c0000000-0000-4000-8000-000000000001';
  const NOW = Date.parse('2026-12-20T12:00:00Z');
  const ready = (over: Record<string, unknown> = {}) => student({ auth_user_id: 'auth-1', coach_id: coach, is_active: true, ...over });
  const launch = (competitorId = ada) => ({ action: 'game_platform_saml_launch', entity_type: 'competitor', entity_id: competitorId });
  const world = (students: Record<string, unknown>[], over: { approved?: boolean; launches?: Record<string, unknown>[] } = {}) =>
    createFakeDatabase({
      competitors: students,
      profiles: [{ id: coach, is_approved: over.approved ?? true }],
      activity_logs: over.launches ?? [launch()],
    });
  const run = (db: ReturnType<typeof createFakeDatabase>, client: ReturnType<typeof clientWith>) =>
    linkStudents({ supabase: db.supabase, client, now: () => NOW });

  it('sends a signed-in student who is not a member, as a plain member with a ghost invite', async () => {
    const db = world([ready()]);
    const client = clientWith([]);
    const result = await run(db, client);
    expect(client.addMembers).toHaveBeenCalledWith(5, [address]);
    expect(result.adds).toEqual({ sent: 1, invited: 1, joined: 0, failed: 0, pending: 0, pendingOverDay: 0, pendingOverWeek: 0 });
    expect(result.summary.linked).toBe(0);
    expect(db.writes).toEqual([]);
  });

  it.each([
    ['has never opened the game', { launches: [] }, {}],
    ['has no login', {}, { auth_user_id: null }],
    ['has not finished the profile', {}, { status: 'pending' }],
    ['is turned off', {}, { is_active: false }],
    ['has an unapproved coach', { approved: false }, {}],
    ['has no coach', {}, { coach_id: null }],
    ['has a malformed handle', {}, { game_handle: 'cg-AB2CD3' }],
    ['launched as another student', { launches: [launch(id(9))] }, {}],
  ])('does not send a student who %s', async (_label, setting, over) => {
    const db = world([ready(over)], setting);
    const client = clientWith([]);
    const result = await run(db, client);
    expect(client.addMembers).not.toHaveBeenCalled();
    expect(client.listInvites).not.toHaveBeenCalled();
    expect(result.adds).toMatchObject({ sent: 0 });
  });

  it('does not send a member or a verified link', async () => {
    const asMember = clientWith([member(501)]);
    await run(world([ready()]), asMember);
    expect(asMember.addMembers).not.toHaveBeenCalled();

    const db = createFakeDatabase({
      competitors: [ready({ game_platform_id: ada, status: 'complete' })], profiles: [{ id: coach, is_approved: true }],
      activity_logs: [launch()], game_platform_profiles: [mapping()],
    });
    const linked = clientWith([]);
    await run(db, linked);
    expect(linked.addMembers).not.toHaveBeenCalled();
  });

  it('skips a pending invite and reports its age in counts only', async () => {
    const client = clientWith([]);
    client.listInvites.mockResolvedValue([
      { email: 'CG-AB2CD3@cyber-guild.org', createdAt: '2026-12-12T12:00:00.000Z' },
      { email: 'someone-else@example.invalid', createdAt: '2026-11-01T00:00:00.000Z' },
    ]);
    const result = await run(world([ready()]), client);
    expect(client.addMembers).not.toHaveBeenCalled();
    expect(result.adds).toEqual({ sent: 0, invited: 0, joined: 0, failed: 0, pending: 1, pendingOverDay: 1, pendingOverWeek: 1 });
  });

  it('counts an already-invited reply as invited, not failed', async () => {
    const client = clientWith([]);
    client.addMembers.mockResolvedValue([{ address, ok: false, kind: null, userId: null, error: 'ALREADY_INVITED' }]);
    expect((await run(world([ready()]), client)).adds).toMatchObject({ sent: 1, invited: 1, failed: 0 });
  });

  it('links a student whom the add made a member, from a second read of the member list', async () => {
    const db = world([ready()]);
    const client = clientWith([]);
    client.listActiveMembers.mockResolvedValueOnce([]).mockResolvedValueOnce([member(501)]);
    client.addMembers.mockResolvedValue([{ address, ok: true, kind: 'added', userId: 501, error: null }]);
    const result = await run(db, client);
    expect(result.adds).toMatchObject({ sent: 1, joined: 1, invited: 0 });
    expect(client.listActiveMembers).toHaveBeenCalledTimes(2);
    expect(result.summary.linked).toBe(1);
    expect(db.tables.competitors[0].game_platform_id).toBe(ada);
  });

  it('counts other row errors as failed and keeps linking', async () => {
    const other = ready({ id: id(2), game_handle: 'cg-ab2cd4' });
    const db = world([ready(), other], { launches: [launch(), launch(id(2))] });
    const client = clientWith([member(502, 'cg-ab2cd4@cyber-guild.org')]);
    client.addMembers.mockResolvedValue([{ address, ok: false, kind: null, userId: null, error: 'INVALID_IDENTIFIER' }]);
    const result = await run(db, client);
    expect(result.adds).toMatchObject({ sent: 1, failed: 1, invited: 0 });
    expect(result.summary.linked).toBe(1);
  });

  it.each<GamePlatformErrorKind>(['unavailable', 'invalid_response', 'rejected'])(
    'counts every student as failed when SkillBit cannot take the add (%s), and keeps linking', async (kind) => {
      for (const step of ['listInvites', 'addMembers'] as const) {
        const client = clientWith([]);
        client[step].mockRejectedValue(new GamePlatformError(kind));
        const result = await run(world([ready()]), client);
        expect(result.adds).toMatchObject({ failed: 1, sent: step === 'addMembers' ? 1 : 0 });
        expect(result.code).toBeNull();
      }
    });

  it.each<GamePlatformErrorKind>(['unauthorized', 'forbidden', 'rate_limited'])(
    'lets a refused key or a long rate limit stop the run during the add: %s', async (kind) => {
      const client = clientWith([]);
      client.addMembers.mockRejectedValue(new GamePlatformError(kind));
      await expect(run(world([ready()]), client)).rejects.toMatchObject({ kind });
    });

  it.each(['activity_logs', 'profiles'])('counts students as failed and keeps linking when %s cannot be read', async (table) => {
    const other = ready({ id: id(2), game_handle: 'cg-ab2cd4' });
    const db = createFakeDatabase({
      competitors: [ready(), other], profiles: [{ id: coach, is_approved: true }], activity_logs: [launch(), launch(id(2))],
    }, { fail: (call) => call.table === table && call.operation === 'select' });
    const client = clientWith([member(502, 'cg-ab2cd4@cyber-guild.org')]);
    const result = await run(db, client);
    expect(client.addMembers).not.toHaveBeenCalled();
    expect(result.adds).toMatchObject({ sent: 0, failed: 1 });
    expect(result.summary.linked).toBe(1);
    expect(logged()).not.toMatch(/cg-ab2cd|cyber-guild/);
  });

  it('logs and reports no address', async () => {
    const client = clientWith([]);
    client.addMembers.mockRejectedValue(new GamePlatformError('unavailable'));
    const result = await run(world([ready()]), client);
    expect(JSON.stringify(result) + logged()).not.toMatch(/cg-ab2cd|cyber-guild/);
  });
});

describe('setStudentSyncError', () => {
  it('reports a failed write', async () => {
    const db = createFakeDatabase({ competitors: [linkedStudent()] }, { fail: ({ operation }) => operation === 'update' });
    await expect(setStudentSyncError(db.supabase, ada, 'skillbit_user_missing')).rejects.toThrow('Could not record');
  });
});

describe('describeSyncError', () => {
  it('turns codes into sentences a coach can act on', () => {
    expect(describeSyncError('skillbit_identity_mismatch')).toBe("This student's SkillBit account has changed. Contact the program team.");
    expect(describeSyncError('skillbit_user_missing')).toBe("SkillBit can't find this student's account. Contact the program team.");
    expect(describeSyncError('GamePlatform request failed with status 500')).toBe('The last score update failed. It will try again.');
    expect(describeSyncError(null)).toBeNull();
  });
});
