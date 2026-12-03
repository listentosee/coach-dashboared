import { beforeEach, describe, expect, it, vi } from 'vitest';
import { findActiveProfileUpdateToken } from './profile-update-token';

const mocks = vi.hoisted(() => ({ scoped: vi.fn(), rpc: vi.fn(), legacy: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.scoped }));
vi.mock('@/lib/supabase/server', () => ({ getServiceRoleSupabaseClient: mocks.legacy }));

const token = 'a'.repeat(64);
const competitorId = '00000000-0000-4000-8000-000000000001';

beforeEach(() => {
  vi.resetAllMocks();
  mocks.scoped.mockResolvedValue({ rpc: mocks.rpc });
  mocks.legacy.mockImplementation(() => { throw new Error('Legacy service client used'); });
});

describe('shared profile token lookup', () => {
  it('uses coach_app to verify one exact token and accepts a scalar competitor ID', async () => {
    mocks.rpc.mockResolvedValue({ data: competitorId, error: null });
    expect(await findActiveProfileUpdateToken(token)).toBe(competitorId);
    expect(mocks.scoped).toHaveBeenCalledExactlyOnceWith('coach_app');
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('active_competitor_profile_id', { p_token: token });
    expect(mocks.legacy).not.toHaveBeenCalled();
  });

  it.each(['', 'a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64), 'é'.repeat(64), token + '\n'])(
    'rejects a malformed value before opening any client',
    async (invalid) => {
      expect(await findActiveProfileUpdateToken(invalid)).toBeNull();
      expect(mocks.scoped).not.toHaveBeenCalled();
      expect(mocks.legacy).not.toHaveBeenCalled();
    },
  );

  it('returns null for a non-active exact match', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: null });
    expect(await findActiveProfileUpdateToken(token)).toBeNull();
  });

  it('rejects any receipt other than a UUID or null', async () => {
    mocks.rpc.mockResolvedValue({ data: { id: competitorId }, error: null });
    await expect(findActiveProfileUpdateToken(token)).rejects.toThrow('Invalid profile lookup receipt');
  });

  it('propagates database failure so callers can distinguish it from an invalid token', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: new Error('fixture failure') });
    await expect(findActiveProfileUpdateToken(token)).rejects.toThrow('fixture failure');
  });
});
