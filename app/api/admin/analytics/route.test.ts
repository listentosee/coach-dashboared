import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { GET } from './route';

const fixtures = vi.hoisted(() => ({
  admin: { id: 'admin', role: 'admin', full_name: 'Fixture Admin', disabled_at: null },
  coaches: [
    { id: 'head', role: 'coach', full_name: 'Head Coach', disabled_at: null },
    { id: 'open', role: 'coach', full_name: 'Active Assistant', disabled_at: null },
    { id: 'invited', role: 'coach', full_name: 'Invited Assistant', disabled_at: null },
    { id: 'ended', role: 'coach', full_name: 'Former Assistant', disabled_at: null },
    { id: 'disabled', role: 'coach', full_name: 'Disabled Assistant', disabled_at: '2026-12-07' },
  ],
  links: [
    { assistant_id: 'open', status: 'active' },
    { assistant_id: 'invited', status: 'invited' },
    { assistant_id: 'disabled', status: 'active' },
    { assistant_id: 'ended', status: 'ended' },
    { assistant_id: null, status: 'invited' },
  ],
  verifiedRole: vi.fn(),
  workloadFactory: vi.fn(),
}));

type Row = Record<string, unknown>;

function from(table: string) {
  let rows: Row[] = table === 'profiles' ? [fixtures.admin, ...fixtures.coaches]
    : table === 'coach_assistants' ? fixtures.links
      : [];
  const data = () => ({ data: rows, count: rows.length, error: null });
  const query = {
    select: () => query,
    eq: (key: string, value: string) => { rows = rows.filter(row => row[key] === value); return query; },
    is: (key: string, value: null) => { rows = rows.filter(row => row[key] === value); return query; },
    not: (key: string, _op: string, value: null) => { rows = rows.filter(row => row[key] !== value); return query; },
    in: (key: string, values: string[]) => {
      rows = rows.filter(row => values.includes(String(row[key])));
      return query;
    },
    or: () => query,
    order: () => query,
    limit: async () => data(),
    range: async () => data(),
    single: fixtures.verifiedRole,
    then: (resolve: (result: unknown) => void) => resolve(data()),
  };
  return query;
}

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: fixtures.admin.id } } }) },
    from,
  }),
  getServiceRoleSupabaseClient: fixtures.workloadFactory,
}));

function request() {
  return GET(new NextRequest('https://coach.example.invalid/api/admin/analytics'), {});
}

beforeEach(() => {
  vi.resetAllMocks();
  fixtures.verifiedRole.mockResolvedValue({ data: { role: 'admin' } });
  fixtures.workloadFactory.mockReturnValue({ from });
});

it('counts enabled roster coaches, including ended assistants, with no double subtraction for disabled assistants', async () => {
  const response = await request();

  expect(response.status).toBe(200);
  const { data } = await response.json();
  expect(data.totals.coachCount).toBe(2);
  expect(data.coaches.map((row: { id: string }) => row.id)).toEqual(['head', 'ended']);
});

it('does not inspect assistant link IDs before verifying the administrator', async () => {
  fixtures.verifiedRole.mockResolvedValueOnce({ data: { role: 'coach' } });

  expect((await request()).status).toBe(403);
  expect(fixtures.workloadFactory).not.toHaveBeenCalled();
});
