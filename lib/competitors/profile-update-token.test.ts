import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findActiveProfileUpdateToken } from './profile-update-token';

const mocks = vi.hoisted(() => ({
  cookieClient: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn(), gt: vi.fn(), maybeSingle: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({
  getServiceRoleSupabaseClient: mocks.cookieClient,
}));

const scopedClient = { from: mocks.from };

describe('shared profile token lookup', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
    mocks.from.mockReturnValue({ select: mocks.select });
    mocks.select.mockReturnValue({ eq: mocks.eq });
    mocks.eq.mockReturnValue({ gt: mocks.gt });
    mocks.gt.mockReturnValue({ maybeSingle: mocks.maybeSingle });
  });

  afterEach(() => vi.useRealTimers());

  it('reads only the competitor ID and requires a future expiration', async () => {
    mocks.maybeSingle.mockResolvedValue({ data: { id: 'fixture' }, error: null });

    expect(await findActiveProfileUpdateToken('fixture-token', scopedClient)).toBe('fixture');
    expect(mocks.cookieClient).not.toHaveBeenCalled();
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith('competitors');
    expect(mocks.select).toHaveBeenCalledExactlyOnceWith('id, profile_update_token_expires');
    expect(mocks.eq).toHaveBeenCalledExactlyOnceWith('profile_update_token', 'fixture-token');
    expect(mocks.gt).toHaveBeenCalledExactlyOnceWith('profile_update_token_expires', '2026-12-01T00:00:00.000Z');
  });

  it('returns no ID when the exact token and expiry filter do not match', async () => {
    mocks.maybeSingle.mockResolvedValue({ data: null, error: null });

    expect(await findActiveProfileUpdateToken('fixture-token', scopedClient)).toBeNull();
  });

  it('propagates a database failure so callers can distinguish it from an invalid token', async () => {
    mocks.maybeSingle.mockResolvedValue({ data: null, error: new Error('fixture failure') });

    await expect(findActiveProfileUpdateToken('fixture-token', scopedClient)).rejects.toThrow('fixture failure');
  });
});
