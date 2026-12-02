import type { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptySchoolGeo } from '@/lib/analytics/school-geo';
import { PUT } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  from: vi.fn(),
  select: vi.fn(),
  eq: vi.fn(),
  single: vi.fn(),
  scoped: vi.fn(),
  rpc: vi.fn(),
  legacy: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth: { getUser: mocks.getUser }, from: mocks.from }),
}));
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.scoped }));
vi.mock('@/lib/jobs/supabase', () => ({ getServiceRoleSupabaseClient: mocks.legacy }));

const actor = 'a4f13509-cc33-4acc-8f3a-54843dafec16';
const coach = 'd5947e72-a67d-46da-9f74-7265aa750755';
const expected = { ...emptySchoolGeo(), lat: 32.25, city: 'Fixture City' };

function put(body: unknown, id = coach) {
  const request = new Request('http://localhost/api/admin/school-geo/' + id, {
    method: 'PUT', body: JSON.stringify(body),
  }) as NextRequest;
  return PUT(request, { params: Promise.resolve({ id }) });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: actor } }, error: null });
  mocks.from.mockReturnValue({ select: mocks.select });
  mocks.select.mockReturnValue({ eq: mocks.eq });
  mocks.eq.mockReturnValue({ single: mocks.single });
  mocks.single.mockResolvedValue({ data: { role: 'admin' }, error: null });
  mocks.scoped.mockResolvedValue({ rpc: mocks.rpc });
  mocks.rpc.mockResolvedValue({ data: { id: coach, school_geo: expected }, error: null });
  mocks.legacy.mockImplementation(() => { throw new Error('Unexpected legacy service client'); });
});

describe('PUT school geography', () => {
  it('uses the admitted actor and fixed admin scope with only the normalized school fields', async () => {
    const response = await put({
      school_geo: { lat: '32.25', city: ' Fixture City ', unrelated: 'x' },
      p_actor: coach,
      role: 'coach_app',
    }, coach.toUpperCase());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, id: coach, school_geo: expected });
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith('profiles');
    expect(mocks.select).toHaveBeenCalledExactlyOnceWith('role');
    expect(mocks.eq).toHaveBeenCalledExactlyOnceWith('id', actor);
    expect(mocks.scoped).toHaveBeenCalledExactlyOnceWith('coach_admin');
    expect(mocks.single.mock.invocationCallOrder[0]).toBeLessThan(mocks.scoped.mock.invocationCallOrder[0]);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('admin_set_coach_school_geo', {
      p_actor: actor, p_coach: coach, p_school_geo: expected,
    });
    expect(mocks.legacy).not.toHaveBeenCalled();
  });

  it('does not mint a workload credential on auth or role failure', async () => {
    mocks.getUser.mockResolvedValueOnce({
      data: { user: { id: actor } }, error: { message: 'invalid session' },
    });
    expect((await put({ school_geo: {} })).status).toBe(401);
    expect(mocks.from).not.toHaveBeenCalled();

    mocks.single.mockResolvedValueOnce({ data: { role: 'coach' }, error: null });
    expect((await put({ school_geo: {} })).status).toBe(403);
    expect(mocks.scoped).not.toHaveBeenCalled();
  });

  it('preserves clearing the fields and reports a missing coach as 404', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: null });
    const response = await put({});
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'Coach not found' });
    expect(mocks.rpc.mock.calls[0][1].p_school_geo).toEqual(emptySchoolGeo());
  });

  it('rejects a malformed request or target before minting', async () => {
    expect((await put(null)).status).toBe(400);
    expect((await put({ school_geo: {} }, 'not-a-uuid')).status).toBe(404);
    expect(mocks.scoped).not.toHaveBeenCalled();
  });

  it.each([
    { data: null, error: { code: '42501', message: 'private database details' } },
    { data: { id: actor, school_geo: expected }, error: null },
    { data: { id: coach, school_geo: { ...expected, unexpected: 'private data' } }, error: null },
  ])('returns a fixed failure for a denied or invalid RPC result', async (receipt) => {
    mocks.rpc.mockResolvedValueOnce(receipt);
    const response = await put({ school_geo: {} });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Failed to save school geography' });
    expect(mocks.legacy).not.toHaveBeenCalled();
  });

  it('returns a fixed failure if token creation fails', async () => {
    mocks.scoped.mockRejectedValueOnce(new Error('private infrastructure details'));
    const response = await put({ school_geo: {} });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Failed to save school geography' });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
