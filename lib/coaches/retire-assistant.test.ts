import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import {
  assistantIsRetired, prepareAssistantRetirement, retiredEmail,
  settleAssistantRetirement, undoAssistantRetirement,
} from './retire-assistant';

const { getUserById, updateUserById, warn } = vi.hoisted(() => ({
  getUserById: vi.fn(),
  updateUserById: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/auth-admin', () => ({ getUserById, updateUserById }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { warn } }));

const id = '10000000-0000-4000-8000-000000000101';
const otherId = '10000000-0000-4000-8000-000000000102';
const originalEmail = 'a@fixture.invalid';
const prepared = { assistantId: id, previousEmail: originalEmail, previousBanUntil: 0 };

function mockAuthAccount(email = originalEmail, bannedUntil: string | null = null) {
  getUserById.mockResolvedValue({ data: { user: { id, email, banned_until: bannedUntil } }, error: null });
}

describe('assistant sign-in retirement', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    updateUserById.mockResolvedValue({ error: null });
  });

  afterEach(() => vi.restoreAllMocks());

  it('builds the retired address from the profile ID', () => {
    expect(retiredEmail(id)).toBe(`retired-${id}@cyber-guild.org`);
  });

  it('sets the retired address and the ban in one Auth update', async () => {
    mockAuthAccount();
    expect(await prepareAssistantRetirement(id)).toEqual(prepared);
    expect(updateUserById).toHaveBeenCalledExactlyOnceWith(id, { email: retiredEmail(id), ban_duration: '876000h' });
  });

  it('throws and changes nothing when the Auth user cannot be read', async () => {
    getUserById.mockResolvedValue({ data: { user: null }, error: {} });
    await expect(prepareAssistantRetirement(id)).rejects.toThrow();
    expect(updateUserById).not.toHaveBeenCalled();
  });

  it('sends no update when Auth already holds the retired address', async () => {
    mockAuthAccount(retiredEmail(id), '2126-01-01T00:00:00Z');
    expect((await prepareAssistantRetirement(id)).previousEmail).toBeNull();
    expect(updateUserById).not.toHaveBeenCalled();
  });

  it('restores the address and the remaining ban', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000);
    expect(await undoAssistantRetirement({ ...prepared, previousBanUntil: 3_601_000 })).toBe(true);
    expect(updateUserById).toHaveBeenCalledExactlyOnceWith(id, { email: originalEmail, ban_duration: '3600000ms' });
  });

  it('logs a fixed string and returns false when the restore fails', async () => {
    updateUserById.mockResolvedValue({ error: { message: originalEmail } });
    expect(await undoAssistantRetirement(prepared)).toBe(false);
    expect(warn).toHaveBeenCalledExactlyOnceWith('Could not restore assistant sign-in after removal failed');
  });

  it('settles with no call when Auth and the database agree', async () => {
    expect(await settleAssistantRetirement(prepared, id)).toBe(true);
    expect(await settleAssistantRetirement(null, null)).toBe(true);
    expect(updateUserById).not.toHaveBeenCalled();
  });

  it('undoes a prepared retirement the database did not commit', async () => {
    expect(await settleAssistantRetirement(prepared, null)).toBe(true);
    expect(updateUserById).toHaveBeenCalledExactlyOnceWith(id, { email: originalEmail, ban_duration: 'none' });
  });

  it('retires in Auth an assistant the database retired without preparation', async () => {
    mockAuthAccount();
    expect(await settleAssistantRetirement(null, id)).toBe(true);
    expect(updateUserById).toHaveBeenCalledExactlyOnceWith(id, { email: retiredEmail(id), ban_duration: '876000h' });
  });

  it('settles both accounts when the database retired a different assistant', async () => {
    mockAuthAccount('other@fixture.invalid');
    expect(await settleAssistantRetirement(prepared, otherId)).toBe(true);
    expect(updateUserById).toHaveBeenNthCalledWith(1, id, { email: originalEmail, ban_duration: 'none' });
    expect(updateUserById).toHaveBeenNthCalledWith(2, otherId, { email: retiredEmail(otherId), ban_duration: '876000h' });
  });

  it('returns false and logs a fixed message if committed retirement cannot sync to Auth', async () => {
    getUserById.mockRejectedValue(new Error(originalEmail));
    expect(await settleAssistantRetirement(null, id)).toBe(false);
    expect(warn).toHaveBeenCalledExactlyOnceWith('Could not retire assistant sign-in after removal committed');
  });

  it('reads retirement from the profile and preserves an unknown outcome', async () => {
    const maybeSingle = vi.fn()
      .mockResolvedValueOnce({ data: { released_email: originalEmail }, error: null })
      .mockResolvedValueOnce({ data: { released_email: null }, error: null })
      .mockRejectedValueOnce(new Error());
    const eq = vi.fn().mockReturnValue({ maybeSingle });
    const select = vi.fn().mockReturnValue({ eq });
    const workload = { from: vi.fn().mockReturnValue({ select }) } as unknown as ReturnType<typeof getServiceRoleSupabaseClient>;
    expect(await assistantIsRetired(workload, id)).toBe(true);
    expect(await assistantIsRetired(workload, id)).toBe(false);
    expect(await assistantIsRetired(workload, id)).toBeNull();
    expect(workload.from).toHaveBeenCalledWith('profiles');
    expect(select).toHaveBeenCalledWith('released_email');
    expect(eq).toHaveBeenCalledWith('id', id);
  });
});
