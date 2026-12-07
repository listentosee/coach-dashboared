import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  profile: vi.fn(),
  assistant: vi.fn(),
  context: vi.fn(),
  competitor: vi.fn(),
  filter: vi.fn(),
  rpc: vi.fn(),
  rawUpdate: vi.fn(),
}));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: mocks.context }) }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: vi.fn() } }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    auth: { getUser: mocks.getUser },
    rpc: mocks.rpc,
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: mocks.filter.mockImplementation(() => query),
        single: mocks.competitor,
        maybeSingle: table === 'profiles' ? mocks.profile : mocks.assistant,
        update: mocks.rawUpdate.mockImplementation(() => query),
        insert: async () => ({ error: null }),
      };
      return query;
    },
  }),
}));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-coach' } } });
  mocks.assistant.mockResolvedValue({ data: null, error: null });
  mocks.profile.mockResolvedValue({ data: { role: 'coach' }, error: null });
  mocks.competitor.mockResolvedValue({ data: { id: '90c0adbb-6540-4d4d-9102-6aab46951d02' }, error: null });
  mocks.rpc.mockReturnValue({
    maybeSingle: async () => ({
      data: { profile_update_token: 'fixture-token', profile_update_token_expires: '2000-01-08T00:00:00.000Z' },
      error: null,
    }),
  });
});

function regenerate() {
  return POST(new NextRequest('https://dashboard.example.invalid/fixture', {
    method: 'POST',
    headers: { host: 'dashboard.example.invalid' },
  }), { params: Promise.resolve({ id: '90c0adbb-6540-4d4d-9102-6aab46951d02' }) });
}

it('issues the database-generated link without a normal session writing token columns', async () => {
  const response = await regenerate();

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ data: {
    profileUpdateUrl: 'https://dashboard.example.invalid/update-profile/fixture-token',
    expiresAt: '2000-01-08T00:00:00.000Z',
  }, error: null });
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('regenerate_competitor_profile_link', {
    p_competitor_id: '90c0adbb-6540-4d4d-9102-6aab46951d02',
    p_acting_coach_id: null,
  });
  expect(mocks.rawUpdate).not.toHaveBeenCalled();
});

it('passes the selected coach context only after an admin can read the target in that scope', async () => {
  mocks.profile.mockResolvedValue({ data: { role: 'admin' }, error: null });
  mocks.context.mockReturnValue({ value: 'fixture-selected-coach' });

  expect((await regenerate()).status).toBe(200);
  expect(mocks.filter).toHaveBeenCalledWith('coach_id', 'fixture-selected-coach');
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('regenerate_competitor_profile_link', {
    p_competitor_id: '90c0adbb-6540-4d4d-9102-6aab46951d02',
    p_acting_coach_id: 'fixture-selected-coach',
  });
});

it('returns a sanitized rejection before rotation on missing ownership', async () => {
  mocks.competitor.mockResolvedValue({ data: null, error: null });

  expect((await regenerate()).status).toBe(404);
  expect(mocks.rpc).not.toHaveBeenCalled();
  expect(mocks.rawUpdate).not.toHaveBeenCalled();
});

it('returns the coach approval error when rotation returns no row for an owned competitor', async () => {
  const noRow = async () => ({ data: null, error: null });
  mocks.rpc.mockReturnValue({ single: noRow, maybeSingle: noRow });

  const response = await regenerate();
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ data: null, error: {
    code: 'COACH_NOT_APPROVED', message: 'Available after your registration is approved.',
  } });
});

it('uses the head coach’s approval gate when an assistant requests a profile link', async () => {
  mocks.assistant.mockResolvedValue({ data: { head_coach_id: 'fixture-head' }, error: null });
  mocks.rpc.mockReturnValue({ maybeSingle: async () => ({ data: null, error: null }) });

  const response = await regenerate();

  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ error: { code: 'COACH_NOT_APPROVED' } });
  expect(mocks.filter).toHaveBeenCalledWith('coach_id', 'fixture-head');
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('regenerate_competitor_profile_link', {
    p_competitor_id: '90c0adbb-6540-4d4d-9102-6aab46951d02',
    p_acting_coach_id: null,
  });
});
