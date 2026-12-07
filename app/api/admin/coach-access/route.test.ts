import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), caller: vi.fn(), openWorkload: vi.fn(), target: vi.fn(), update: vi.fn(),
  updated: vi.fn(), audit: vi.fn(), updateUserById: vi.fn(), warn: vi.fn(),
  competitors: vi.fn(), teams: vi.fn(),
}));
vi.mock('@/lib/logging/safe-logger', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/logging/safe-logger')>(),
  logger: { warn: mocks.warn },
}));
vi.mock('@/lib/supabase/auth-admin', () => ({ updateUserById: mocks.updateUserById }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    auth: { getUser: mocks.getUser },
    from: () => ({ select: () => ({ eq: () => ({ single: mocks.caller }) }) }),
  }),
  getServiceRoleSupabaseClient: mocks.openWorkload,
}));

const callerId = '90c0adbb-6540-4d4d-9102-6aab46951d02';
const coachId = '782abc1a-ddd4-4420-ba5d-cdde3484bc2b';
const disabledAt = '2026-12-06T00:00:00.000Z';
const target = { id: coachId, role: 'coach', is_approved: true, disabled_at: null };
const profileUpdate = {
  eq: vi.fn(),
  is: vi.fn(),
  select: () => ({ maybeSingle: mocks.updated }),
};

function change(action: string, id = coachId) {
  return POST(new NextRequest('https://coach.example.invalid/api/admin/coach-access', {
    method: 'POST', body: JSON.stringify({ coachId: id, action }),
  }), {});
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: callerId } }, error: null });
  mocks.caller.mockResolvedValue({ data: { role: 'admin' }, error: null });
  mocks.target.mockResolvedValue({ data: target, error: null });
  profileUpdate.eq.mockReturnValue(profileUpdate);
  profileUpdate.is.mockReturnValue(profileUpdate);
  mocks.update.mockReturnValue(profileUpdate);
  mocks.updated.mockResolvedValue({ data: target, error: null });
  mocks.updateUserById.mockResolvedValue({ error: null });
  mocks.audit.mockResolvedValue({ error: null });
  mocks.competitors.mockResolvedValue({ count: 0, error: null });
  mocks.teams.mockResolvedValue({ count: 0, error: null });
  mocks.openWorkload.mockReturnValue({
    from: (table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({ eq: () => ({ maybeSingle: mocks.target }) }),
          update: mocks.update,
        };
      }
      if (table === 'competitors' || table === 'teams') {
        return { select: () => ({ eq: mocks[table] }) };
      }
      return { insert: mocks.audit };
    },
  });
});

it('refuses signed-out and non-admin callers before opening the admin workload', async () => {
  mocks.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
  expect((await change('disable')).status).toBe(401);
  mocks.caller.mockResolvedValueOnce({ data: { role: 'coach' }, error: null });
  expect((await change('disable')).status).toBe(403);
  expect(mocks.openWorkload).not.toHaveBeenCalled();
  expect(mocks.updateUserById).not.toHaveBeenCalled();
});

it('refuses the caller and refuses an admin target', async () => {
  expect((await change('disable', callerId)).status).toBe(403);
  expect(mocks.openWorkload).not.toHaveBeenCalled();
  mocks.target.mockResolvedValueOnce({ data: { ...target, role: 'admin' }, error: null });
  expect((await change('disable')).status).toBe(403);
  expect(mocks.updateUserById).not.toHaveBeenCalled();
  expect(mocks.update).not.toHaveBeenCalled();
});

it.each([['revoke', false], ['restore', true]] as const)('updates approval without changing Auth for %s', async (action, isApproved) => {
  mocks.updated.mockResolvedValueOnce({ data: { ...target, is_approved: isApproved }, error: null });
  const response = await change(action);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ data: { isApproved, disabled: false }, error: null });
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith({ is_approved: isApproved });
  expect(mocks.updateUserById).not.toHaveBeenCalled();
  expect(mocks.audit).toHaveBeenCalledExactlyOnceWith({
    user_id: callerId, action: `admin_coach_${action}`, entity_type: 'profiles',
    entity_id: coachId, metadata: { coach_id: coachId },
  });
});

it('refuses restore with 409 while the coach is disabled', async () => {
  mocks.target.mockResolvedValueOnce({ data: { ...target, is_approved: false, disabled_at: disabledAt }, error: null });

  expect((await change('restore')).status).toBe(409);
  expect(mocks.update).not.toHaveBeenCalled();
  expect(mocks.audit).not.toHaveBeenCalled();
});

it('bans with the stated duration before revoking approval and recording disable', async () => {
  mocks.updated.mockResolvedValueOnce({ data: { is_approved: false, disabled_at: disabledAt }, error: null });

  const response = await change('disable');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ data: { isApproved: false, disabled: true }, error: null });
  expect(mocks.updateUserById).toHaveBeenCalledExactlyOnceWith(coachId, { ban_duration: '876000h' });
  expect(mocks.updateUserById).toHaveBeenCalledBefore(mocks.update);
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith({ is_approved: false, disabled_at: expect.any(String) });
  expect(mocks.audit).toHaveBeenCalledExactlyOnceWith({
    user_id: callerId, action: 'admin_coach_disable', entity_type: 'profiles',
    entity_id: coachId, metadata: { coach_id: coachId },
  });
});

it('keeps profile and audit unchanged when the Auth ban fails', async () => {
  mocks.updateUserById.mockResolvedValueOnce({ error: { message: 'fixture@example.invalid' } });

  const response = await change('disable');
  expect(response.status).toBe(500);
  expect(await response.text()).not.toContain('fixture@example.invalid');
  expect(mocks.update).not.toHaveBeenCalled();
  expect(mocks.audit).not.toHaveBeenCalled();
});

it('returns 500 after a failed profile write and allows a repeat to finish the disable', async () => {
  mocks.updated
    .mockResolvedValueOnce({ data: null, error: new Error('fixture@example.invalid') })
    .mockResolvedValueOnce({ data: { is_approved: false, disabled_at: disabledAt }, error: null });

  const failed = await change('disable');
  expect(failed.status).toBe(500);
  expect(await failed.text()).not.toContain('fixture@example.invalid');
  expect(mocks.audit).not.toHaveBeenCalled();
  expect((await change('disable')).status).toBe(200);
  expect(mocks.updateUserById.mock.calls).toEqual([[coachId, { ban_duration: '876000h' }], [coachId, { ban_duration: '876000h' }]]);
  expect(mocks.audit).toHaveBeenCalledTimes(1);
});

it('lifts the Auth ban before clearing the disabled flag while approval stays revoked', async () => {
  mocks.target.mockResolvedValueOnce({ data: { ...target, is_approved: false, disabled_at: disabledAt }, error: null });
  mocks.updated.mockResolvedValueOnce({ data: { is_approved: false, disabled_at: null }, error: null });

  const response = await change('enable');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ data: { isApproved: false, disabled: false }, error: null });
  expect(mocks.updateUserById).toHaveBeenCalledExactlyOnceWith(coachId, { ban_duration: 'none' });
  expect(mocks.updateUserById).toHaveBeenCalledBefore(mocks.update);
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith({ disabled_at: null });
  expect(mocks.audit).toHaveBeenCalledExactlyOnceWith({
    user_id: callerId, action: 'admin_coach_enable', entity_type: 'profiles',
    entity_id: coachId, metadata: { coach_id: coachId },
  });
});

it('reports a boolean approval state for legacy rows with a null flag', async () => {
  mocks.target.mockResolvedValueOnce({ data: { ...target, is_approved: null, disabled_at: disabledAt }, error: null });
  mocks.updated.mockResolvedValueOnce({ data: { is_approved: null, disabled_at: null }, error: null });

  const response = await change('enable');
  expect(await response.json()).toEqual({ data: { isApproved: false, disabled: false }, error: null });
});

it('leaves Auth untouched if Assist Coach did not mark the target disabled', async () => {
  const response = await change('enable');

  expect(response.status).toBe(409);
  expect(mocks.updateUserById).not.toHaveBeenCalled();
  expect(mocks.update).not.toHaveBeenCalled();
  expect(mocks.audit).not.toHaveBeenCalled();
});

const disableConflict = "Archive this coach's students and teams before disabling. Revoke approval to block access now.";

it.each(['competitors', 'teams'] as const)('refuses Disable with live %s before changing Auth', async (table) => {
  mocks[table].mockResolvedValueOnce({ count: 1, error: null });

  const response = await change('disable');

  expect(response.status).toBe(409);
  expect((await response.json()).error.message).toBe(disableConflict);
  expect(mocks.competitors).toHaveBeenCalledExactlyOnceWith('coach_id', coachId);
  expect(mocks.teams).toHaveBeenCalledExactlyOnceWith('coach_id', coachId);
  expect(mocks.updateUserById).not.toHaveBeenCalled();
  expect(mocks.update).not.toHaveBeenCalled();
  expect(mocks.audit).not.toHaveBeenCalled();
});

it.each(['competitors', 'teams'] as const)('refuses Disable if the %s count fails', async (table) => {
  mocks[table].mockResolvedValueOnce({ count: null, error: { message: 'fixture@example.invalid' } });

  const response = await change('disable');

  expect(response.status).toBe(500);
  expect((await response.json()).error.message).toBe('Could not load coach access.');
  expect(mocks.updateUserById).not.toHaveBeenCalled();
  expect(mocks.update).not.toHaveBeenCalled();
  expect(mocks.audit).not.toHaveBeenCalled();
});

it('lifts the Auth ban and returns the roster conflict when the database refuses the Disable', async () => {
  mocks.updated.mockResolvedValueOnce({ data: null, error: { code: '23514' } });

  const response = await change('disable');

  expect(response.status).toBe(409);
  expect((await response.json()).error.message).toBe(disableConflict);
  expect(mocks.updateUserById.mock.calls).toEqual([
    [coachId, { ban_duration: '876000h' }],
    [coachId, { ban_duration: 'none' }],
  ]);
  expect(mocks.audit).not.toHaveBeenCalled();
});

it('reports a generic sign-in error when the Auth ban cannot be lifted', async () => {
  mocks.updated.mockResolvedValueOnce({ data: null, error: { code: '23514' } });
  mocks.updateUserById.mockResolvedValueOnce({ error: null })
    .mockResolvedValueOnce({ error: { message: 'fixture@example.invalid' } });

  const response = await change('disable');

  expect(response.status).toBe(500);
  expect((await response.json()).error.message).toBe('Could not update coach sign-in.');
  expect(mocks.updateUserById).toHaveBeenLastCalledWith(coachId, { ban_duration: 'none' });
  expect(mocks.warn).toHaveBeenCalledExactlyOnceWith('Could not lift coach ban after roster conflict');
  expect(mocks.audit).not.toHaveBeenCalled();
});
