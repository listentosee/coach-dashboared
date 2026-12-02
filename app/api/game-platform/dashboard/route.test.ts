import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), read: vi.fn(), select: vi.fn(), eq: vi.fn(), bindIds: vi.fn(),
  sessionRpc: vi.fn(), createScoped: vi.fn(), privateRpc: vi.fn(), coachCookie: vi.fn(), legacy: vi.fn(),
}));

vi.mock('next/headers', () => ({ cookies: async () => ({ get: mocks.coachCookie }) }));
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.createScoped }));
vi.mock('@/lib/supabase/server', () => ({
  getServiceRoleSupabaseClient: mocks.legacy,
  createServerClient: () => ({
    auth: { getUser: mocks.getUser },
    rpc: mocks.sessionRpc,
    from: (table: string) => {
      const query = {
        select: (projection: string) => { mocks.select(table, projection); return query; },
        eq: (key: string, value: string) => { mocks.eq(table, key, value); return query; },
        in: (key: string, values: string[]) => { mocks.bindIds(table, key, values); return query; },
        single: () => mocks.read(table),
        then: (resolve: (result: unknown) => void) => Promise.resolve(mocks.read(table)).then(resolve),
      };
      return query;
    },
  }),
}));

const coach = '20000000-0000-4000-8000-000000000001';
const admin = '20000000-0000-4000-8000-000000000002';
const student = '20000000-0000-4000-8000-000000000003';
const unbound = '20000000-0000-4000-8000-000000000004';
const other = '20000000-0000-4000-8000-000000000005';
const date = '2026-11-05T12:00:00.000Z';
const stats = { competitor_id: student, challenges_completed: 5, monthly_ctf_challenges: 1, last_activity: date };
const flashEvent = {
  synced_user_id: student, event_id: 'fixture-event', flash_ctf_name: 'Fixture Flash',
  challenges_solved: 1, points_earned: 12, max_points_possible: 22, rank: 3, started_at: date,
};
const boundCompetitor = {
  id: student, first_name: 'Fixture', last_name: 'Student', coach_id: coach, status: 'in_the_game',
  game_platform_id: student, game_platform_synced_at: date, team_members: [],
};
const mappings = [{
  competitor_id: student, synced_user_id: student, metactf_role: 'user',
  metactf_user_id: 12, last_synced_at: date, sync_error: null, status: 'approved',
}, {
  competitor_id: unbound, synced_user_id: other, metactf_role: 'user', metactf_user_id: 13,
}];
const privateRows = {
  lastSyncAt: date,
  stats: [stats],
  flashEvents: [{
    ...flashEvent,
    challenge_details: [
      { challenge_title: 'Fixture Challenge', challenge_category: 'crypto', challenge_points: 12, timestamp_unix: 1793880000 },
      { challenge_title: null, challenge_category: null, challenge_points: null, timestamp_unix: null },
    ],
  }],
};

function getDashboard() {
  return GET(new NextRequest('https://coach.example.invalid/api/game-platform/dashboard?range=all'));
}

function setAdmin(cookie?: string) {
  mocks.getUser.mockResolvedValue({ data: { user: { id: admin } }, error: null });
  mocks.coachCookie.mockReturnValue(cookie ? { value: cookie } : undefined);
}

let role: 'coach' | 'admin';
beforeEach(() => {
  vi.resetAllMocks();
  role = 'coach';
  mocks.getUser.mockResolvedValue({ data: { user: { id: coach } }, error: null });
  mocks.read.mockImplementation(async (table: string) => table === 'game_platform_stats'
    ? { data: null, error: { code: '42501', message: 'fixture private denial' } }
    : {
      data: ({
        profiles: { role },
        competitors: [boundCompetitor, { ...boundCompetitor, id: unbound, game_platform_id: other }],
        game_platform_profiles: mappings,
        game_platform_sync_state: [],
        game_platform_challenge_solves: [],
        game_platform_flash_ctf_events: [flashEvent],
        teams: [],
      })[table],
      error: null,
    });
  mocks.sessionRpc.mockResolvedValue({ data: [], error: null });
  mocks.createScoped.mockResolvedValue({ rpc: mocks.privateRpc });
  mocks.privateRpc.mockResolvedValue({ data: privateRows, error: null });
  mocks.legacy.mockImplementation(() => { throw new Error('Legacy client is forbidden'); });
});

describe('game platform dashboard scoped projection', () => {
  it('does not access the database or mint a workload as an unauthenticated caller', async () => {
    mocks.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });

    expect((await getDashboard()).status).toBe(401);
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.createScoped).not.toHaveBeenCalled();
  });

  it.each(['profiles', 'competitors', 'game_platform_profiles'])('does not mint when the required session %s read fails', async (blockedTable) => {
    const originalRead = mocks.read.getMockImplementation()!;
    mocks.read.mockImplementation((table: string) => table === blockedTable
      ? { data: null, error: { code: '42501', message: 'fixture private denial' } }
      : originalRead(table));

    const response = await getDashboard();

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(await response.json())).not.toContain('fixture private denial');
    expect(mocks.createScoped).not.toHaveBeenCalled();
    expect(mocks.privateRpc).not.toHaveBeenCalled();
  });

  it('shows scoped own-coach stats when the session lacks direct access and keeps ordinary reads on the session', async () => {
    mocks.coachCookie.mockReturnValue({ value: other });

    const response = await getDashboard();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.legacy).not.toHaveBeenCalled();
    expect(mocks.getUser).toHaveBeenCalledBefore(mocks.read);
    expect(mocks.read).toHaveBeenCalledBefore(mocks.createScoped);
    expect(mocks.createScoped).toHaveBeenCalledExactlyOnceWith('coach_app');
    expect(mocks.eq).toHaveBeenCalledWith('competitors', 'coach_id', coach);
    expect(mocks.privateRpc).toHaveBeenCalledExactlyOnceWith('game_dashboard_private_rows', {
      p_actor: coach, p_coach_context: coach, p_competitor_ids: [student, unbound], p_synced_ids: [student],
    });
    expect(mocks.select).not.toHaveBeenCalledWith('game_platform_stats', expect.anything());
    expect(mocks.read).not.toHaveBeenCalledWith('game_platform_stats');
    expect(mocks.select.mock.calls).toEqual(expect.arrayContaining([
      ['game_platform_sync_state', 'synced_user_id, last_attempt_at, last_result, last_login_at, error_message'],
      ['game_platform_challenge_solves', 'synced_user_id, challenge_title, challenge_category, challenge_points, source, solved_at'],
      ['game_platform_flash_ctf_events', 'synced_user_id, event_id, flash_ctf_name, challenges_solved, points_earned, max_points_possible, rank, started_at'],
    ]));
    expect(mocks.select.mock.calls.every(([, projection]) => !projection.includes('raw_payload'))).toBe(true);
    expect(mocks.sessionRpc).toHaveBeenCalledExactlyOnceWith('get_dashboard_category_totals', { p_synced_user_ids: [student] });
    expect(body.global).toMatchObject({ syncedCompetitors: 1, monthlyCtfParticipants: 1, lastSyncedAt: date });
    expect(body.leaderboard).toContainEqual(expect.objectContaining({
      competitorId: student, challenges: 5, lastActivity: date,
    }));
    expect(body.flashCtfMomentum.students).toEqual([{
      competitorId: student, name: 'Fixture Student', totalCtfs: 1, totalScore: 12,
      events: [{
        eventName: 'Fixture Flash', date, challenges: 1, points: 12, pointsPossible: 22, rank: 3,
        challengeDetails: [
          { name: 'Fixture Challenge', category: 'Cryptography', points: 12, solvedAt: date },
          { name: 'Unknown Challenge', category: 'Uncategorized', points: 0, solvedAt: date },
        ],
      }],
    }]);
  });

  it.each([undefined, coach])('uses coach_admin for the verified admin context %s', async (cookie) => {
    role = 'admin';
    setAdmin(cookie);

    const response = await getDashboard();

    expect(response.status).toBe(200);
    expect(mocks.createScoped).toHaveBeenCalledExactlyOnceWith('coach_admin');
    if (cookie) expect(mocks.eq).toHaveBeenCalledWith('competitors', 'coach_id', cookie);
    else expect(mocks.eq).not.toHaveBeenCalledWith('competitors', 'coach_id', expect.anything());
    expect(mocks.privateRpc).toHaveBeenCalledExactlyOnceWith('game_dashboard_private_rows', {
      p_actor: admin, p_coach_context: cookie ?? null, p_competitor_ids: [student, unbound], p_synced_ids: [student],
    });
    expect(mocks.select).not.toHaveBeenCalledWith('game_platform_stats', expect.anything());
    expect((await response.json()).leaderboard).toContainEqual(expect.objectContaining({ competitorId: student, challenges: 5 }));
  });

  it('preserves the global sync stamp without students or local activity reads', async () => {
    const originalRead = mocks.read.getMockImplementation()!;
    mocks.read.mockImplementation((table: string) => table === 'competitors'
      ? { data: [], error: null }
      : originalRead(table));
    mocks.privateRpc.mockResolvedValue({ data: { lastSyncAt: date, stats: [], flashEvents: [] }, error: null });

    const response = await getDashboard();

    expect(response.status).toBe(200);
    expect(mocks.privateRpc).toHaveBeenCalledExactlyOnceWith('game_dashboard_private_rows', {
      p_actor: coach, p_coach_context: coach, p_competitor_ids: [], p_synced_ids: [],
    });
    expect(mocks.sessionRpc).not.toHaveBeenCalled();
    expect((await response.json()).global.lastSyncedAt).toBe(date);
  });

  it.each([
    ['permission denied', () => mocks.privateRpc.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'private detail' } })],
    ['identity unavailable', () => mocks.createScoped.mockRejectedValueOnce(new Error('private detail'))],
    ['malformed rows', () => mocks.privateRpc.mockResolvedValueOnce({ data: { ...privateRows, flashEvents: [{...flashEvent, challenge_details: null}] }, error: null })],
    ['unexpected roster row', () => mocks.privateRpc.mockResolvedValueOnce({ data: { ...privateRows, flashEvents: [{ ...privateRows.flashEvents[0], synced_user_id: other }] }, error: null })],
    ['stats for a competitor outside the checked roster', () => mocks.privateRpc.mockResolvedValueOnce({ data: { ...privateRows, stats: [stats, { ...stats, competitor_id: other }] }, error: null })],
  ])('fails explicitly and safely when the private projection is %s', async (_label, arrange) => {
    arrange();

    const response = await getDashboard();

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'Game Platform dashboard unavailable' });
  });
});
