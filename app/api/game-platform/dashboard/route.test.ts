import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { GET } from './route';

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock('next/headers', () => ({ cookies: () => ({ get: () => undefined }) }));
vi.mock('@/lib/supabase/server', () => {
  const client = { from: mocks.from, rpc: mocks.rpc, auth: { getUser: async () => ({ data: { user: { id: 'fixture-coach' } } }) } };
  return { createServerClient: () => client, getServiceRoleSupabaseClient: () => client };
});
vi.mock('@/lib/coaches/acting-roster', () => ({
  ADMIN_COACH_COOKIE: 'fixture',
  resolveActingRoster: async () => ({ ok: true, actor: 'coach', ownerId: 'fixture-coach' }),
}));

const id = (n: number) => `b0000000-0000-4000-8000-00000000000${n}`;
const team = { id: 'team-1', name: 'Fixture Team', division: 'high_school', affiliation: null, game_platform_synced_at: '2026-06-01T00:00:00Z', game_platform_id: null };
const competitor = (n: number, over: Record<string, unknown> = {}) => ({
  id: id(n), first_name: 'Fixture', last_name: `Student ${n}`, coach_id: 'fixture-coach', status: 'complete', years_competing: 1,
  game_platform_id: id(n), game_platform_synced_at: null, game_platform_sync_error: null, coach: { full_name: 'Fixture Coach' },
  team_members: [{ team_id: team.id, teams: team }], ...over,
});
const mapping = (n: number, over: Record<string, unknown> = {}) => ({
  competitor_id: id(n), synced_user_id: id(n), metactf_role: 'user', metactf_user_id: 500 + n, status: 'user_created', sync_error: null, ...over,
});
let tables: Record<string, unknown[]>;

beforeEach(() => {
  tables = {
    competitors: [
      competitor(1, { game_platform_synced_at: '2026-12-01T10:00:00Z', game_platform_sync_error: 'skillbit_identity_mismatch' }),
      competitor(2, { game_platform_synced_at: '2026-12-03T10:00:00Z' }),
      competitor(3, { game_platform_synced_at: '2026-12-02T10:00:00Z' }),
    ],
    game_platform_profiles: [mapping(1), mapping(2, { sync_error: 'an old message' }), mapping(3)],
    teams: [team, { ...team, id: 'team-2', name: 'Empty Team', game_platform_synced_at: '2026-06-01T00:00:00Z' }],
  };
  mocks.rpc.mockResolvedValue({ data: [], error: null });
  mocks.from.mockImplementation((table: string) => {
    const result = { data: tables[table] ?? [], error: null };
    const query: Record<string, unknown> = {
      maybeSingle: async () => ({ data: null, error: null }),
      then: (resolve: (value: typeof result) => unknown) => Promise.resolve(result).then(resolve),
    };
    for (const method of ['select', 'eq', 'in', 'order', 'limit', 'gte', 'not', 'is']) query[method] = () => query;
    return query;
  });
});

async function load() {
  const response = await GET(new NextRequest('https://coach.test/api/game-platform/dashboard'), {});
  expect(response.status).toBe(200);
  return (await response.json()).data;
}

it('turns stored error codes into sentences', async () => {
  const { alerts } = await load();
  expect(alerts.syncErrors).toEqual([
    { competitorId: id(1), name: 'Fixture Student 1', coachName: 'Fixture Coach', error: "This student's SkillBit account has changed. Contact the program team." },
    { competitorId: id(2), name: 'Fixture Student 2', coachName: 'Fixture Coach', error: 'The last score update failed. It will try again.' },
  ]);
});

it('has no Action Required list', async () => {
  expect((await load()).alerts).not.toHaveProperty('actionRequired');
});

it("shows a team's newest member sync", async () => {
  const { teams } = await load();
  expect(teams.map((entry: { name: string; lastSync: string | null }) => [entry.name, entry.lastSync])).toEqual([
    ['Fixture Team', '2026-12-03T10:00:00.000Z'], ['Empty Team', null],
  ]);
});
