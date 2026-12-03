import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const mocks = vi.hoisted(() => ({ scoped: vi.fn(), rpc: vi.fn(), legacy: vi.fn(), logError: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.scoped }));
vi.mock('@/lib/supabase/server', () => ({ getServiceRoleSupabaseClient: mocks.legacy }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: mocks.logError } }));

const validToken = 'a'.repeat(64);
const profile = {
  first_name: 'Fixture',
  last_name: 'Participant',
  grade: '12',
  gender: null,
  race: null,
  ethnicity: null,
  years_competing: 2,
  level_of_technology: 'pc',
  is_18_or_over: false,
  email_personal: 'fixture@example.invalid',
  parent_name: 'Fixture Parent',
  parent_email: 'fixture-parent@example.invalid',
};
const invalidLink = { error: 'Profile not found or token expired' };

function getProfile(token = validToken) {
  return GET(new NextRequest('https://dashboard.example.invalid/api/competitors/profile/fixture-token'), {
    params: Promise.resolve({ token }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.scoped.mockResolvedValue({ rpc: mocks.rpc });
  mocks.rpc.mockResolvedValue({ data: profile, error: null });
  mocks.legacy.mockImplementation(() => { throw new Error('Unexpected legacy service credential'); });
});

describe('competitor profile token read', () => {
  it('returns the twelve form fields with one scoped call and no caching', async () => {
    const response = await getProfile();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ profile });
    expect(mocks.scoped).toHaveBeenCalledExactlyOnceWith('coach_app');
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('read_competitor_profile_for_update', { p_token: validToken });
    expect(mocks.legacy).not.toHaveBeenCalled();
    expect(mocks.logError).not.toHaveBeenCalled();
  });

  it('refuses a malformed token before opening any database client', async () => {
    const response = await getProfile('not-a-profile-token');
    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual(invalidLink);
    expect(mocks.scoped).not.toHaveBeenCalled();
    expect(mocks.legacy).not.toHaveBeenCalled();
    expect(mocks.logError).not.toHaveBeenCalled();
  });

  it('uses the same refusal for a well-formed token with no active row', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: null });
    const response = await getProfile();
    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual(invalidLink);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.logError).not.toHaveBeenCalled();
  });

  it('retains null form fields in a successful response', async () => {
    const nullableProfile = Object.fromEntries(Object.keys(profile).map(key => [
      key, key === 'first_name' || key === 'last_name' ? profile[key] : null,
    ]));
    mocks.rpc.mockResolvedValue({ data: nullableProfile, error: null });
    const response = await getProfile();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ profile: nullableProfile });
  });

  it.each([
    { data: { ...profile, coach_id: 'private-fixture' }, error: null },
    { data: { ...profile, is_18_or_over: 'private-fixture' }, error: null },
    { data: null, error: new Error('private-fixture') },
  ])('returns and logs only generic errors when the scoped read fails', async (receipt) => {
    mocks.rpc.mockResolvedValue(receipt);
    const response = await getProfile();
    expect(response.status).toBe(500);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ error: 'Internal server error' });
    expect(mocks.logError).toHaveBeenCalledExactlyOnceWith('Profile lookup failed');
  });
});
