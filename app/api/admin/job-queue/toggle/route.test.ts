import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), from: vi.fn(), profile: vi.fn(), createServerClient: vi.fn(),
  serviceClient: vi.fn(), update: vi.fn(), matchSettings: vi.fn(), updated: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({ createServerClient: mocks.createServerClient }));
vi.mock('@/lib/jobs/supabase', () => ({ getServiceRoleSupabaseClient: mocks.serviceClient }));

function toggle(body: unknown) {
  return POST(new NextRequest('https://dashboard.example.invalid/api/admin/job-queue/toggle', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }), {});
}

describe('admin queue settings session', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-admin' } }, error: null });
    mocks.profile.mockResolvedValue({ data: { role: 'admin' }, error: null });
    mocks.from.mockImplementation((table) => {
      if (table === 'profiles') return { select: () => ({ eq: () => ({ single: mocks.profile }) }) };
      return { update: mocks.update };
    });
    mocks.update.mockReturnValue({ eq: mocks.matchSettings });
    mocks.matchSettings.mockReturnValue({ select: () => ({ single: mocks.updated }) });
    mocks.createServerClient.mockReturnValue({ auth: { getUser: mocks.getUser }, from: mocks.from });
    mocks.serviceClient.mockReturnValue({ from: mocks.from });
  });

  it('rejects an anonymous caller before any query', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    expect((await toggle({ enabled: false })).status).toBe(401);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('rejects a coach before modifying the singleton', async () => {
    mocks.profile.mockResolvedValue({ data: { role: 'coach' }, error: null });
    expect((await toggle({ enabled: false })).status).toBe(401);
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith('profiles');
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('toggles the singleton through the same verified session', async () => {
    const updatedAt = '2026-01-01T00:00:00.000Z';
    mocks.updated
      .mockResolvedValueOnce({ data: { processing_enabled: false, paused_reason: 'Fixture pause', updated_at: updatedAt }, error: null })
      .mockResolvedValueOnce({ data: { processing_enabled: true, paused_reason: null, updated_at: updatedAt }, error: null });

    const pause = await toggle({ enabled: false, reason: 'Fixture pause', id: 2 });
    const resume = await toggle({ enabled: true, reason: 'Fixture reason ignored on resume' });

    expect(await pause.json()).toEqual({ data: { processingEnabled: false, pausedReason: 'Fixture pause', updatedAt }, error: null });
    expect(await resume.json()).toEqual({ data: { processingEnabled: true, pausedReason: null, updatedAt }, error: null });
    expect(mocks.update).toHaveBeenNthCalledWith(1, { processing_enabled: false, paused_reason: 'Fixture pause' });
    expect(mocks.update).toHaveBeenNthCalledWith(2, { processing_enabled: true, paused_reason: null });
    expect(mocks.matchSettings.mock.calls).toEqual([['id', 1], ['id', 1]]);
    expect(mocks.createServerClient).toHaveBeenCalledTimes(2);
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('returns a fixed error when the settings update is denied', async () => {
    mocks.updated.mockResolvedValue({ data: null, error: { code: '42501', message: 'fixture-private-error' } });
    const response = await toggle({ enabled: false });

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Failed to update settings" } });
  });
});
