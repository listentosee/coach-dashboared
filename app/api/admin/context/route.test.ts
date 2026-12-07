import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { GET, POST } from './route';

const mocks = vi.hoisted(() => ({ cookie: vi.fn(), profile: vi.fn() }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: mocks.cookie }) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: 'fixture-admin' } } }) },
    from: () => ({
      select: () => ({
        eq: (_column: string, id: string) => ({
          single: id === 'fixture-admin' ? async () => ({ data: { role: 'admin' } }) : mocks.profile,
        }),
      }),
    }),
  }),
}));

const coachId = '10101010-1010-4010-8010-101010101010';
const endpoint = 'https://coach.example.invalid/api/admin/context';
const disabledAt = '2026-12-07T20:00:00Z';

function setCoach() {
  return POST(new NextRequest(endpoint, {
    method: 'POST', body: JSON.stringify({ coach_id: coachId }),
  }), {});
}

function readCoach() {
  return GET(new NextRequest(endpoint), {});
}

beforeEach(() => {
  vi.resetAllMocks();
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
