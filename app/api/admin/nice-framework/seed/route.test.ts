import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

const mocked = vi.hoisted(() => ({
  getUser: vi.fn(),
  from: vi.fn(),
  select: vi.fn(),
  eq: vi.fn(),
  single: vi.fn(),
  scoped: vi.fn(),
  rpc: vi.fn(),
  legacy: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth: { getUser: mocked.getUser }, from: mocked.from }),
  getServiceRoleSupabaseClient: mocked.legacy,
}));
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocked.scoped }));

const actor = 'b3a00000-0000-4000-8000-000000000031';
const elements = [
  { element_identifier: 'DD-WRL-401', title: 'Fixture work role', text: 'Fixture text', ignored: true },
  { element_identifier: 'S-WRL-X-2', title: 'Fixture supplemental role', text: '' },
  { element_identifier: 'DD-TASK-401', title: 'Fixture task' },
];
const providerUrl = 'https://csrc.nist.gov/csrc/media/Projects/cprt/documents/nice/v2_nf_components.json';

function respond(value: unknown) {
  return new Response(JSON.stringify(value), { status: 200 });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', mocked.fetch);
  mocked.getUser.mockResolvedValue({ data: { user: { id: actor } }, error: null });
  mocked.from.mockReturnValue({ select: mocked.select });
  mocked.select.mockReturnValue({ eq: mocked.eq });
  mocked.eq.mockReturnValue({ single: mocked.single });
  mocked.single.mockResolvedValue({ data: { role: 'admin' }, error: null });
  mocked.fetch.mockResolvedValue(respond({ elements }));
  mocked.scoped.mockResolvedValue({ rpc: mocked.rpc });
  mocked.rpc.mockResolvedValue({ data: 2, error: null });
  mocked.legacy.mockImplementation(() => { throw new Error('Unexpected legacy service client'); });
});

afterEach(() => vi.unstubAllGlobals());

describe('NICE seed', () => {
  it('preserves the fixed NIST request and role filter, then runs one scoped upsert', async () => {
    const response = await POST();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true, count: 2, message: 'Successfully loaded 2 NICE work roles',
    });
    expect(mocked.from).toHaveBeenCalledExactlyOnceWith('profiles');
    expect(mocked.select).toHaveBeenCalledExactlyOnceWith('role');
    expect(mocked.eq).toHaveBeenCalledExactlyOnceWith('id', actor);
    expect(mocked.fetch).toHaveBeenCalledExactlyOnceWith(providerUrl, { cache: 'no-store' });
    expect(mocked.scoped).toHaveBeenCalledExactlyOnceWith('coach_admin');
    expect(mocked.single.mock.invocationCallOrder[0]).toBeLessThan(mocked.fetch.mock.invocationCallOrder[0]);
    expect(mocked.fetch.mock.invocationCallOrder[0]).toBeLessThan(mocked.scoped.mock.invocationCallOrder[0]);
    expect(mocked.rpc).toHaveBeenCalledExactlyOnceWith('admin_seed_nice_work_roles', {
      p_actor: actor,
      p_roles: [
        { work_role_id: 'DD-WRL-401', title: 'Fixture work role', description: 'Fixture text', category: 'DD' },
        { work_role_id: 'S-WRL-X-2', title: 'Fixture supplemental role', description: '', category: 'S' },
      ],
    });
    expect(mocked.legacy).not.toHaveBeenCalled();
  });

  it('keeps the source and scope unavailable without an admitted admin', async () => {
    mocked.getUser.mockResolvedValueOnce({ data: { user: { id: actor } }, error: { message: 'bad session' } });
    expect((await POST()).status).toBe(401);
    expect(mocked.from).not.toHaveBeenCalled();
    mocked.single.mockResolvedValueOnce({ data: { role: 'coach' }, error: null });
    expect((await POST()).status).toBe(403);
    expect(mocked.fetch).not.toHaveBeenCalled();
    expect(mocked.scoped).not.toHaveBeenCalled();
  });

  it.each([
    { elements: [] },
    { elements: [{ element_identifier: 'DD-WRL-401', title: 27 }] },
    { elements: [elements[0], elements[0]] },
    { elements: [{ element_identifier: 73, title: 'Malformed identifier' }] },
  ])('refuses an invalid or empty feed before minting', async (body) => {
    mocked.fetch.mockResolvedValueOnce(respond(body));
    const response = await POST();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Failed to seed NICE Framework data' });
    expect(mocked.scoped).not.toHaveBeenCalled();
  });

  it('refuses an unsuccessful source response before minting', async () => {
    mocked.fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect((await POST()).status).toBe(500);
    expect(mocked.scoped).not.toHaveBeenCalled();
  });

  it.each([
    { data: null, error: { code: '42501', message: 'private database details' } },
    { data: 1, error: null },
    { data: '2', error: null },
  ])('returns a fixed error for database denial or a mismatched count', async (reply) => {
    mocked.rpc.mockResolvedValueOnce(reply);
    const response = await POST();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Failed to seed NICE Framework data' });
  });
});
