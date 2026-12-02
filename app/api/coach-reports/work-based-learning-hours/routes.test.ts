import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getReport } from './route';
import { GET as exportReport } from './export/route';

const mocks = vi.hoisted(() => ({
  cookies: vi.fn(), createServerClient: vi.fn(), getServiceRoleSupabaseClient: vi.fn(),
  getUser: vi.fn(), from: vi.fn(), rpc: vi.fn(),
}));
vi.mock('next/headers', () => ({ cookies: mocks.cookies }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: mocks.createServerClient,
  getServiceRoleSupabaseClient: mocks.getServiceRoleSupabaseClient,
}));

const coach = { id: 'fixture-actor-coach', role: 'coach', full_name: 'Fixture Coach', school_name: 'Fixture School' };
const selected = { id: 'fixture-selected-coach', role: 'coach', full_name: 'Selected Coach', school_name: 'Selected School' };
const admin = { id: 'fixture-actor-admin', role: 'admin' };
const owned = '00000000-0000-4000-8000-000000000001';
const unverified = '00000000-0000-4000-8000-000000000002';
const foreign = '00000000-0000-4000-8000-000000000003';
const roster = [
  { id: owned, game_platform_id: owned, first_name: 'Fixture', last_name: 'Student', division: 'high_school' },
  { id: unverified, game_platform_id: foreign, first_name: 'Fixture', last_name: 'Unlinked', division: 'high_school' },
];
const mappings = [
  { competitor_id: owned, synced_user_id: owned, metactf_role: 'user', metactf_user_id: 1 },
  { competitor_id: unverified, synced_user_id: foreign, metactf_role: 'user', metactf_user_id: 2 },
];
const denial = { code: '42501', message: 'synthetic private DB detail' };
const stages = ['actor', 'selected profile', 'roster', 'mapping', 'RPC'] as const;
type Stage = typeof stages[number];
type Read = { table: string; filters: Record<string, unknown> };

function setup({
  actor = coach, actingCoachId = selected.id, selectedCoach = selected, mappingRows = mappings, blocked,
}: {
  actor?: typeof coach | typeof admin | null;
  actingCoachId?: string | null;
  selectedCoach?: typeof selected | null;
  mappingRows?: typeof mappings;
  blocked?: Stage;
} = {}) {
  const reads: Read[] = [];
  const responseFor = (table: string, filters: Record<string, unknown>) => {
    if (table === 'profiles') {
      const isActorLookup = filters.id === actor?.id;
      const stage = isActorLookup ? 'actor' : 'selected profile';
      if (stage === blocked) return { data: null, error: denial };
      return { data: isActorLookup ? actor : selectedCoach, error: null };
    }
    if (table === 'competitors') return {
      data: blocked === 'roster' ? null : roster, error: blocked === 'roster' ? denial : null,
    };
    if (table === 'game_platform_profiles') return {
      data: blocked === 'mapping' ? null : mappingRows, error: blocked === 'mapping' ? denial : null,
    };
    throw new Error('Unexpected fixture table');
  };
  mocks.from.mockImplementation((table: string) => ({
    select: () => {
      const filters: Record<string, unknown> = {};
      reads.push({ table, filters });
      const query = {
        eq: (column: string, value: unknown) => { filters[column] = value; return query; },
        in: (column: string, values: unknown[]) => { filters[column] = values; return query; },
        single: async () => responseFor(table, filters),
        maybeSingle: async () => responseFor(table, filters),
        then: (resolve: (value: ReturnType<typeof responseFor>) => unknown) => (
          Promise.resolve(responseFor(table, filters)).then(resolve)
        ),
      };
      return query;
    },
  }));
  mocks.getUser.mockResolvedValue({ data: { user: actor ? { id: actor.id } : null }, error: actor ? null : denial });
  mocks.cookies.mockResolvedValue({
    get: (name: string) => name === 'admin_coach_id' && actingCoachId ? { value: actingCoachId } : undefined,
  });
  mocks.rpc.mockResolvedValue({
    data: blocked === 'RPC' ? null : [
      { synced_user_id: owned, segment: 'On-Demand', activity: 'Cryptography', solves: 1, sessions: 1, minutes: 15 },
      { synced_user_id: owned, segment: 'Flash CTF', activity: 'Fixture Event', solves: 1, sessions: 1, minutes: 120 },
    ],
    error: blocked === 'RPC' ? denial : null,
  });
  return reads;
}

const endpoint = [
  { format: 'JSON', pathname: '', handler: getReport, error: 'Failed to load report' },
  { format: 'XLSX', pathname: '/export', handler: exportReport, error: 'Failed to export report' },
] as const;

function request(pathname: string) {
  return new NextRequest(`https://fixture.invalid/api/coach-reports/work-based-learning-hours${pathname}?period=fall-2025&division=high_school`);
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.createServerClient.mockReturnValue({ auth: { getUser: mocks.getUser }, from: mocks.from, rpc: mocks.rpc });
  mocks.getServiceRoleSupabaseClient.mockImplementation(() => { throw new Error('Unexpected legacy factory'); });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

describe.each(endpoint)('$format WBL endpoint', ({ format, handler, pathname, error }) => {
  it('uses one verified cookie client and ignores the admin cookie for an ordinary coach', async () => {
    const reads = setup();
    const response = await handler(request(pathname));

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(mocks.createServerClient).toHaveBeenCalledExactlyOnceWith();
    expect(mocks.getUser).toHaveBeenCalledBefore(mocks.from);
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled();
    expect(reads).toEqual([
      { table: 'profiles', filters: { id: coach.id } },
      { table: 'competitors', filters: { coach_id: coach.id, division: 'high_school' } },
      { table: 'game_platform_profiles', filters: { competitor_id: [owned, unverified] } },
    ]);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('get_work_based_learning_hours', expect.objectContaining({
      p_synced_user_ids: [owned], p_start: '2025-08-01T00:00:00.000Z', p_end: '2026-01-01T00:00:00.000Z',
    }));
    if (format === 'JSON') {
      expect(await response.json()).toMatchObject({
        coach: { id: coach.id, name: 'Fixture Coach', school: 'Fixture School' },
        period: { slug: 'fall-2025' }, division: 'high_school',
        summary: { studentCount: 2, totalMinutes: 135, odlMinutes: 15, ctfMinutes: 120 },
      });
    } else {
      expect(response.headers.get('Content-Type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      expect(response.headers.get('Content-Disposition')).toContain(
        'attachment; filename="Work_Based_Learning_Hours_Fixture_Coach_fall-2025.xlsx"',
      );
      expect(response.headers.get('Content-Disposition')).toContain(
        "filename*=UTF-8''Work_Based_Learning_Hours_Fixture_Coach_fall-2025.xlsx",
      );
      expect(new Uint8Array(await response.arrayBuffer()).slice(0, 4)).toEqual(new Uint8Array([80, 75, 3, 4]));
    }
  });

  it('allows the verified admin to read the selected existing coach through the same cookie client', async () => {
    const reads = setup({ actor: admin });
    const response = await handler(request(pathname));
    expect(response.status).toBe(200);
    expect(reads.slice(0, 3)).toEqual([
      { table: 'profiles', filters: { id: admin.id } },
      { table: 'profiles', filters: { id: selected.id, role: 'coach' } },
      { table: 'competitors', filters: { coach_id: selected.id, division: 'high_school' } },
    ]);
    expect(mocks.rpc).toHaveBeenCalledOnce();
    expect(mocks.createServerClient).toHaveBeenCalledOnce();
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled();
    if (format === 'JSON') expect(await response.json()).toMatchObject({ coach: { id: selected.id } });
    else expect(response.headers.get('Content-Disposition')).toContain('Selected_Coach');
  });

  it.each([
    { label: 'no coach context', actingCoachId: null, selectedCoach: selected },
    { label: 'a retired or non-coach context', actingCoachId: selected.id, selectedCoach: null },
  ])('returns an empty report for an admin with $label', async ({ actingCoachId, selectedCoach }) => {
    const reads = setup({ actor: admin, actingCoachId, selectedCoach });
    const response = await handler(request(pathname));
    expect(response.status).toBe(200);
    expect(reads.every(({ table }) => table === 'profiles')).toBe(true);
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled();
    if (format === 'JSON') {
      expect(await response.json()).toMatchObject({ coach: null, students: [], summary: { studentCount: 0 } });
    } else expect(response.headers.get('Content-Disposition')).toContain('Hours_coach_fall-2025.xlsx');
  });

  it('keeps a legitimate empty mapping as a report without activity', async () => {
    setup({ mappingRows: [] });
    const response = await handler(request(pathname));

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(mocks.rpc).not.toHaveBeenCalled();
    if (format === 'JSON') {
      expect(await response.json()).toMatchObject({ summary: { studentCount: 2, totalMinutes: 0 } });
    }
  });

  it('returns 401 for an unverified session before reading report data', async () => {
    setup({ actor: null });
    const response = await handler(request(pathname));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'Unauthorized' });
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each(stages)('returns a fixed failure when %s access is denied', async (blocked) => {
    const reads = setup({ actor: blocked === 'selected profile' ? admin : coach, blocked });
    const response = await handler(request(pathname));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error });
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled();
    if (blocked !== 'RPC') expect(mocks.rpc).not.toHaveBeenCalled();
    if (blocked === 'actor' || blocked === 'selected profile') {
      expect(reads.every(({ table }) => table === 'profiles')).toBe(true);
    }
    expect(vi.mocked(console.error).mock.calls.flat()).not.toContain(denial);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(denial.message);
  });
});
