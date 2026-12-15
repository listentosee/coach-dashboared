import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as coachRoster } from './route';
import { GET as pagedRoster } from './paged/route';

const mocks = vi.hoisted(() => ({ from: vi.fn(), getUser: vi.fn(), isUserAdmin: vi.fn() }));
vi.mock('next/headers', () => ({ cookies: () => ({ get: () => undefined }) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ from: mocks.from, auth: { getUser: mocks.getUser } }),
}));
vi.mock('@/lib/utils/admin-check', () => ({ isUserAdmin: mocks.isUserAdmin }));

const linked = 'b0000000-0000-4000-8000-000000000001';
const mappings = [{ competitor_id: linked, synced_user_id: linked, metactf_role: 'user', metactf_user_id: 501, sync_error: null }];
const competitors = [
  {
    id: linked, coach_id: 'fixture-coach', status: 'profile', game_handle: 'cg-ab2cd3', auth_user_id: 'fixture-auth',
    game_platform_id: linked,
  },
  { id: 'awaiting-account', coach_id: 'fixture-coach', status: 'profile', game_handle: null, auth_user_id: null },
  { id: 'awaiting-profile', coach_id: 'fixture-coach', status: 'pending', game_handle: null, auth_user_id: null },
];

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-coach' } } });
  mocks.from.mockImplementation((table) => {
    const data = table === 'competitors' ? competitors : table === 'game_platform_profiles' ? mappings : [];
    const query = {
      select: () => query,
      order: () => query,
      range: () => query,
      eq: () => query,
      in: () => query,
      maybeSingle: async () => ({ data: table === 'profiles' ? { role: 'coach' } : null, error: null }),
      then: (resolve: (value: { data: typeof data; count: number; error: null }) => unknown) =>
        Promise.resolve({ data, count: data.length, error: null }).then(resolve),
    };
    return query;
  });
});

describe.each([
  { name: 'coach roster', isAdmin: false, route: coachRoster, url: '/api/competitors', key: 'competitors' },
  { name: 'paged admin roster', isAdmin: true, route: pagedRoster, url: '/api/competitors/paged', key: 'rows' },
])('$name', ({ isAdmin, route, url, key }) => {
  it('returns only the public sign-in state and handle for each owned row', async () => {
    mocks.isUserAdmin.mockResolvedValue(isAdmin);
    const response = await route(new NextRequest(`https://coach.test${url}`), {});
    expect(response.status).toBe(200);

    const { data } = await response.json();
    const rows = data[key];
    expect(rows).toMatchObject([
      { id: linked, game_platform_id: linked, game_handle: 'cg-ab2cd3', student_sign_in: 'ready' },
      { id: 'awaiting-account', game_handle: null, student_sign_in: 'pending' },
      { id: 'awaiting-profile', game_handle: null, student_sign_in: null },
    ]);
    for (const row of rows) {
      expect(row).not.toHaveProperty('auth_user_id');
      expect(row).not.toHaveProperty('game_platform_last_login_at');
    }
    expect(mocks.from).not.toHaveBeenCalledWith('game_platform_sync_state');
  });
});
