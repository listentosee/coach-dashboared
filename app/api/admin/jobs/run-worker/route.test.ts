import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), profile: vi.fn(), scopedClient: vi.fn(), runJobs: vi.fn(),
  insert: vi.fn(), inserted: vi.fn(), update: vi.fn(), updated: vi.fn(), logError: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    auth: { getUser: mocks.getUser },
    from: () => ({ select: () => ({ eq: () => ({ single: mocks.profile }) }) }),
  }),
}));
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.scopedClient }));
vi.mock('@/lib/jobs/supabase', () => ({ getServiceRoleSupabaseClient: vi.fn() }));
vi.mock('@/lib/jobs/runner', () => ({ runJobs: mocks.runJobs }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: mocks.logError } }));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-admin' } }, error: null });
  mocks.profile.mockResolvedValue({ data: { role: 'admin' }, error: null });
  mocks.inserted.mockResolvedValue({ data: { id: 'fixture-run' }, error: null });
  mocks.updated.mockResolvedValue({ data: { id: 'fixture-run' }, error: null });
  mocks.scopedClient.mockResolvedValue({
    from: () => ({
      insert: mocks.insert.mockReturnValue({ select: () => ({ single: mocks.inserted }) }),
      update: mocks.update.mockReturnValue({ eq: () => ({ select: () => ({ single: mocks.updated }) }) }),
    }),
  });
  mocks.runJobs.mockResolvedValue({ status: 'paused', processed: 0, message: 'Job processing is paused by an administrator.' });
});

describe('manual job runner authorization', () => {
  it('rejects a missing session before looking up the profile or minting', async () => {
    mocks.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });

    expect((await POST()).status).toBe(401);
    expect(mocks.profile).not.toHaveBeenCalled();
    expect(mocks.scopedClient).not.toHaveBeenCalled();
    expect(mocks.runJobs).not.toHaveBeenCalled();
  });

  it('rejects a non-admin profile before minting', async () => {
    mocks.profile.mockResolvedValueOnce({ data: { role: 'coach' }, error: null });

    expect((await POST()).status).toBe(403);
    expect(mocks.scopedClient).not.toHaveBeenCalled();
    expect(mocks.runJobs).not.toHaveBeenCalled();
  });

  it('binds coach_admin only after admission and keeps pause semantics', async () => {
    const response = await POST();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true, message: 'Job processing is paused by an administrator.', processed: 0,
    });
    expect(mocks.getUser).toHaveBeenCalledBefore(mocks.profile);
    expect(mocks.profile).toHaveBeenCalledBefore(mocks.scopedClient);
    expect(mocks.scopedClient).toHaveBeenCalledExactlyOnceWith('coach_admin');
    expect(mocks.insert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      source: 'admin_manual', http_method: 'POST', user_agent: 'admin-tools/run-worker',
    }));
    expect(mocks.inserted).toHaveBeenCalledBefore(mocks.runJobs);
    expect(mocks.runJobs).toHaveBeenCalledExactlyOnceWith({ limit: 5, force: false });
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: 'paused', processed: 0 }));
  });

  it('returns a fixed error if the manual telemetry identity cannot be minted', async () => {
    mocks.scopedClient.mockRejectedValueOnce(new Error('fixture private identity error'));

    const response = await POST();

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'Worker unavailable' });
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.runJobs).not.toHaveBeenCalled();
  });

  it('reports a denied telemetry insert before calling the worker', async () => {
    mocks.inserted.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'fixture private detail' } });

    const response = await POST();

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'Worker unavailable' });
    expect(mocks.runJobs).not.toHaveBeenCalled();
  });

  it('reports an RLS-filtered finalization after processing', async () => {
    mocks.updated.mockResolvedValueOnce({ data: null, error: { code: 'PGRST116', message: 'fixture private detail' } });

    const response = await POST();

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'Worker finished, but its status could not be recorded.' });
    expect(mocks.runJobs).toHaveBeenCalledOnce();
  });

  it('records a processing failure using the existing scoped client without exposing the error', async () => {
    mocks.runJobs.mockRejectedValueOnce(new Error('fixture private error'));
    const response = await POST();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Failed to run worker' });
    expect(mocks.scopedClient).toHaveBeenCalledTimes(1);
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      status: 'error', error_message: 'Failed to run worker',
    }));
    expect(JSON.stringify(mocks.logError.mock.calls)).not.toContain('fixture private error');
  });
});
