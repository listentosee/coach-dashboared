import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { GET, POST } from './route';

type AssistantLink = { assistant_id: string | null; status: string };
type CoachProfile = { id: string; disabled_at: string | null; first_name: string; last_name: string; email: string };

const mocks = vi.hoisted(() => ({
  cookie: vi.fn(), profile: vi.fn(), sessionRole: vi.fn(), workloadFactory: vi.fn(),
  coaches: vi.fn<() => CoachProfile[]>(), assistantLinks: vi.fn<() => Promise<AssistantLink[]>>(), competitorCounts: vi.fn(),
}));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: mocks.cookie }) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: 'fixture-admin' } } }) },
    from: () => ({
      select: () => ({
        eq: (_column: string, id: string) => ({
          single: id === 'fixture-admin' ? mocks.sessionRole : mocks.profile,
        }),
      }),
    }),
  }),
  getServiceRoleSupabaseClient: mocks.workloadFactory,
}));

const coachId = '10101010-1010-4010-8010-101010101010';
const openCoach = '20202020-2020-4020-8020-202020202020';
const endedCoach = '30303030-3030-4030-8030-303030303030';
const disabledCoach = '40404040-4040-4040-8040-404040404040';
const endpoint = 'https://coach.example.invalid/api/admin/context';
const disabledAt = '2026-12-07T20:00:00Z';

function setCoach(id = coachId) {
  return POST(new NextRequest(endpoint, {
    method: 'POST', body: JSON.stringify({ coach_id: id }),
  }), {});
}

function readCoach(includeList = false) {
  return GET(new NextRequest(includeList ? endpoint + '?include=eligible_coaches' : endpoint), {});
}

function readWorkloadTable(table: string) {
  let whereCoach: string | null = null;
  let allowedStatuses: string[] = [];
  const query = {
    select: (projection: string) => {
      const approved = {
        profiles: 'id, first_name, last_name, email',
        coach_assistants: 'assistant_id',
        coach_competitor_counts: 'coach_id, competitor_count',
      };
      expect(projection).toBe(approved[table as keyof typeof approved]);
      return query;
    },
    eq: (column: string, value: string) => {
      if (table === 'profiles') expect([column, value]).toEqual(['role', 'coach']);
      if (table === 'coach_assistants') {
        expect(column).toBe('assistant_id');
        whereCoach = value;
      }
      return query;
    },
    is: (column: string, value: null) => {
      expect([column, value]).toEqual(['disabled_at', null]);
      return query;
    },
    not: (column: string, operator: string, value: null) => {
      expect([column, operator, value]).toEqual(['assistant_id', 'is', null]);
      return query;
    },
    order: () => query,
    gt: () => query,
    in: (column: string, values: string[]) => {
      expect(column).toBe('status');
      allowedStatuses = values;
      return query;
    },
    async maybeSingle() {
      const rows = await mocks.assistantLinks();
      return {
        data: rows.find(link => link.assistant_id === whereCoach && allowedStatuses.includes(link.status)) ?? null,
        error: null,
      };
    },
    async limit() {
      const rows = await mocks.assistantLinks();
      return { data: rows.filter(link => link.assistant_id && allowedStatuses.includes(link.status)), error: null };
    },
    then(resolve: (result: unknown) => void) {
      const data = table === 'profiles'
        ? mocks.coaches().filter(row => row.disabled_at === null).map(({ disabled_at, ...record }) => record)
        : mocks.competitorCounts();
      resolve({ data, error: null });
    },
  };
  return query;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.sessionRole.mockResolvedValue({ data: { role: 'admin' } });
  mocks.workloadFactory.mockReturnValue({ from: readWorkloadTable });
  mocks.assistantLinks.mockResolvedValue([
    { assistant_id: openCoach, status: 'active' }, { assistant_id: endedCoach, status: 'ended' },
  ]);
  mocks.coaches.mockReturnValue([
    { id: coachId, disabled_at: null, first_name: 'Fixture', last_name: 'Coach', email: 'coach@example.invalid' },
    { id: openCoach, disabled_at: null, first_name: 'Assistant', last_name: 'Coach', email: 'assistant@example.invalid' },
    { id: endedCoach, disabled_at: null, first_name: 'Ended', last_name: 'Coach', email: 'ended@example.invalid' },
    { id: disabledCoach, disabled_at: disabledAt, first_name: 'Disabled', last_name: 'Coach', email: 'disabled@example.invalid' },
  ]);
  mocks.competitorCounts.mockReturnValue([{ coach_id: coachId, competitor_count: 4 }]);
  mocks.cookie.mockReturnValue({ value: coachId });
  mocks.profile.mockResolvedValue({
    data: { id: coachId, role: 'coach', disabled_at: null, first_name: 'Fixture', last_name: 'Coach' },
  });
});

it('refuses a disabled coach without setting the acting coach cookie', async () => {
  mocks.profile.mockResolvedValue({ data: { id: coachId, role: 'coach', disabled_at: disabledAt } });

  const response = await setCoach();

  expect(response.status).toBe(404);
  expect((await response.json()).error.message).toBe('Coach not found');
  expect(response.headers.has('set-cookie')).toBe(false);
});

it.each(['coach', 'admin', 'gm'])('sets the acting coach cookie for an enabled %s target', async (role) => {
  mocks.profile.mockResolvedValue({ data: { id: coachId, role, disabled_at: null } });

  const response = await setCoach();

  expect(response.status).toBe(200);
  expect(response.cookies.get('admin_coach_id')?.value).toBe(coachId);
});

it('clears a cookie naming a coach who has since been disabled', async () => {
  mocks.profile.mockResolvedValue({ data: { id: coachId, role: 'coach', disabled_at: disabledAt } });

  const response = await readCoach();

  expect((await response.json()).data).toEqual({ coach_id: null, coach_name: null });
  expect(response.cookies.get('admin_coach_id')).toMatchObject({ value: '', maxAge: 0, path: '/' });
});

it('returns the enabled coach without rewriting the cookie', async () => {
  const response = await readCoach();

  expect((await response.json()).data).toEqual({ coach_id: coachId, coach_name: 'Fixture Coach' });
  expect(response.headers.has('set-cookie')).toBe(false);
});

it('keeps plain GET unchanged and avoids the workload lookup', async () => {
  const response = await readCoach();

  expect((await response.json()).data).toEqual({ coach_id: coachId, coach_name: 'Fixture Coach' });
  expect(mocks.workloadFactory).not.toHaveBeenCalled();
});

it('refuses the optional directory to a signed-in non-admin before using the workload', async () => {
  mocks.sessionRole.mockResolvedValueOnce({ data: { role: 'coach' } });

  expect((await readCoach(true)).status).toBe(403);
  expect(mocks.workloadFactory).not.toHaveBeenCalled();
});

it('adds only displayed fields for enabled coaches without an open assistant link', async () => {
  const response = await readCoach(true);

  expect(response.status).toBe(200);
  expect((await response.json()).data).toEqual({
    coach_id: coachId,
    coach_name: 'Fixture Coach',
    eligible_coaches: [
      { id: endedCoach, name: 'Ended Coach', email: 'ended@example.invalid', competitor_count: 0 },
      { id: coachId, name: 'Fixture Coach', email: 'coach@example.invalid', competitor_count: 4 },
    ],
  });
});

it.each(['invited', 'active'])('refuses a coach who is an assistant on an %s link', async (status) => {
  mocks.assistantLinks.mockResolvedValueOnce([{ assistant_id: openCoach, status }]);

  const response = await setCoach(openCoach);

  expect(response.status).toBe(404);
  expect((await response.json()).error.message).toBe('Coach not found');
  expect(response.headers.has('set-cookie')).toBe(false);
});

it('permits selecting a coach whose assistant link ended', async () => {
  const response = await setCoach(endedCoach);

  expect(response.status).toBe(200);
  expect(response.cookies.get('admin_coach_id')?.value).toBe(endedCoach);
});

it('clears a stale selected assistant in the switcher response', async () => {
  mocks.cookie.mockReturnValue({ value: openCoach });
  mocks.profile.mockResolvedValue({ data: { id: openCoach, role: 'coach', disabled_at: null } });

  const response = await readCoach(true);

  expect((await response.json()).data).toMatchObject({ coach_id: null, coach_name: null, context_cleared: true });
  expect(response.cookies.get('admin_coach_id')).toMatchObject({ value: '', maxAge: 0 });
});
