import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { PUT } from './route';

const mocks = vi.hoisted(() => ({
  from: vi.fn(), update: vi.fn(), eq: vi.fn(), select: vi.fn(), is: vi.fn(), single: vi.fn(),
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: 'fixture-admin' } } }) },
  }),
}));
vi.mock('@/lib/utils/admin-check', () => ({ isUserAdmin: async () => true }));
vi.mock('@/lib/jobs/supabase', () => ({
  getServiceRoleSupabaseClient: () => ({ from: mocks.from }),
}));

const coachId = '10101010-1010-4010-8010-101010101010';

function updateSchool() {
  return PUT(new NextRequest(`https://coach.example.invalid/api/admin/school-geo/${coachId}`, {
    method: 'PUT',
    body: JSON.stringify({ school_geo: { lat: 12.5, lon: -45.5 } }),
  }), { params: Promise.resolve({ id: coachId }) });
}

beforeEach(() => {
  vi.resetAllMocks();
  const query = { update: mocks.update, eq: mocks.eq, select: mocks.select, is: mocks.is, single: mocks.single };
  mocks.from.mockReturnValue(query);
  mocks.update.mockReturnValue(query);
  mocks.eq.mockReturnValue(query);
  mocks.select.mockReturnValue(query);
  mocks.is.mockReturnValue(query);
});

it('updates only an enabled coach and returns the selected geography', async () => {
  mocks.single.mockResolvedValue({ data: { id: coachId, school_geo: { lat: 12.5, lon: -45.5 } }, error: null });

  const response = await updateSchool();

  expect(response.status).toBe(200);
  expect((await response.json()).data).toMatchObject({ id: coachId, school_geo: { lat: 12.5, lon: -45.5 } });
  expect(mocks.from).toHaveBeenCalledExactlyOnceWith('profiles');
  expect(mocks.eq.mock.calls).toEqual([['id', coachId], ['role', 'coach']]);
  expect(mocks.select).toHaveBeenCalledExactlyOnceWith('id, school_geo');
  expect(mocks.is).toHaveBeenCalledExactlyOnceWith('disabled_at', null);
  expect(mocks.single).toHaveBeenCalledTimes(1);
});

it('returns the existing 404 for a coach excluded from the update', async () => {
  mocks.single.mockResolvedValue({ data: null, error: { code: 'PGRST116' } });

  const response = await updateSchool();

  expect(response.status).toBe(404);
  expect((await response.json()).error.message).toBe('Coach not found');
});
