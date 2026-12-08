import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { POST } from './route';
import { retiredEmail } from '@/lib/coaches/retire-assistant';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), caller: vi.fn(), openWorkload: vi.fn(), target: vi.fn(),
  rpc: vi.fn(), getUserById: vi.fn(), updateUserById: vi.fn(), warn: vi.fn(),
  competitors: vi.fn(), teams: vi.fn(), activeAssistant: vi.fn(), retirementState: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/logging/safe-logger', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/logging/safe-logger')>(),
  logger: { warn: mocks.warn },
}));
vi.mock('@/lib/supabase/auth-admin', () => ({
  getUserById: mocks.getUserById,
  updateUserById: mocks.updateUserById,
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    auth: { getUser: mocks.getUser },
    from: () => ({ select: () => ({ eq: () => ({ single: mocks.caller }) }) }),
  }),
  getServiceRoleSupabaseClient: mocks.openWorkload,
}));

const callerId = '90c0adbb-6540-4d4d-9102-6aab46951d02';
const coachId = '782abc1a-ddd4-4420-ba5d-cdde3484bc2b';
const assistantId = '782abc1a-ddd4-4420-ba5d-cdde3484bc2c';
const originalEmail = 'assistant@example.test';
const retiredRefusal = 'This assistant account was retired. Send a new invitation or have them register again.';
const disabledAt = '2026-12-06T00:00:00.000Z';
const target = { id: coachId, role: 'coach', is_approved: true, disabled_at: null };
const disabledTarget = { ...target, is_approved: false, disabled_at: disabledAt };
const disableConflict = "Archive this coach's students and teams before disabling. Revoke approval to block access now.";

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
  mocks.rpc.mockResolvedValue({ data: target, error: null });
  mocks.getUserById.mockResolvedValue({ data: { user: { id: coachId, banned_until: null } }, error: null });
  mocks.updateUserById.mockResolvedValue({ error: null });
  mocks.competitors.mockResolvedValue({ count: 0, error: null });
  mocks.teams.mockResolvedValue({ count: 0, error: null });
  mocks.activeAssistant.mockResolvedValue({ data: null, error: null });
  mocks.retirementState.mockResolvedValue({ data: { released_email: null }, error: null });
  mocks.openWorkload.mockReturnValue({
    from: (table: string) => {
      if (table === 'profiles') {
        return {
          select: (columns: string) => ({
            eq: () => ({ maybeSingle: columns === 'released_email' ? mocks.retirementState : mocks.target }),
          }),
        };
      }
      if (table === 'coach_assistants') {
        return { select: () => ({ eq: () => ({ or: () => ({ maybeSingle: mocks.activeAssistant }) }) }) };
      }
      if (table === 'competitors' || table === 'teams') {
        return { select: () => ({ eq: mocks[table] }) };
      }
      throw new Error('Unexpected table in coach access route');
    },
    rpc: mocks.rpc,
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
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it.each([['revoke', false], ['restore', true]] as const)('updates approval without changing Auth for %s', async (action, isApproved) => {
  mocks.rpc.mockResolvedValueOnce({ data: { ...target, is_approved: isApproved }, error: null });
  const response = await change(action);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ data: { isApproved, disabled: false }, error: null });
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('admin_set_coach_access', {
    p_actor: callerId, p_coach: coachId, p_action: action,
  });
  expect(mocks.getUserById).not.toHaveBeenCalled();
  expect(mocks.updateUserById).not.toHaveBeenCalled();
});

it('refuses restore while the coach is disabled', async () => {
  mocks.target.mockResolvedValueOnce({ data: disabledTarget, error: null });
  const response = await change('restore');
  expect(response.status).toBe(409);
  expect((await response.json()).error.message).toBe('Enable the coach before restoring approval.');
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('bans before committing the disable and returns the committed access state', async () => {
  mocks.rpc.mockResolvedValueOnce({ data: disabledTarget, error: null });
  const response = await change('disable');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ data: { isApproved: false, disabled: true }, error: null });
  expect(mocks.updateUserById).toHaveBeenCalledExactlyOnceWith(coachId, { ban_duration: '876000h' });
  expect(mocks.updateUserById).toHaveBeenCalledBefore(mocks.rpc);
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('admin_set_coach_access', {
    p_actor: callerId, p_coach: coachId, p_action: 'disable',
  });
});

it.each(['revoke', 'restore', 'disable', 'enable'])('returns the fixed audit error for %s', async (action) => {
  if (action === 'enable') {
    mocks.target.mockResolvedValueOnce({ data: disabledTarget, error: null });
    mocks.getUserById.mockResolvedValueOnce({
      data: { user: { id: coachId, banned_until: '2026-12-06T02:00:00.000Z' } }, error: null,
    });
  }
  const date = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-06T01:00:00.000Z'));
  try {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PCA01', message: 'fixture@example.invalid' } });
    const response = await change(action);
    expect(response.status).toBe(500);
    expect((await response.json()).error.message).toBe('Could not record this change.');
    if (action === 'disable') {
      expect(mocks.updateUserById.mock.calls).toEqual([
        [coachId, { ban_duration: '876000h' }], [coachId, { ban_duration: 'none' }],
      ]);
    } else if (action === 'enable') {
      expect(mocks.updateUserById.mock.calls).toEqual([
        [coachId, { ban_duration: 'none' }], [coachId, { ban_duration: '3600000ms' }],
      ]);
    } else {
      expect(mocks.updateUserById).not.toHaveBeenCalled();
    }
  } finally {
    date.mockRestore();
  }
});

it('keeps the access transaction untouched when the prior Auth state cannot be read', async () => {
  mocks.getUserById.mockResolvedValueOnce({ data: { user: null }, error: { message: 'fixture@example.invalid' } });
  const response = await change('disable');
  expect(response.status).toBe(500);
  expect((await response.json()).error.message).toBe('Could not update coach sign-in.');
  expect(mocks.updateUserById).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('keeps the access transaction untouched when the Auth ban fails', async () => {
  mocks.updateUserById.mockResolvedValueOnce({ error: { message: 'fixture@example.invalid' } });
  const response = await change('disable');
  expect(response.status).toBe(500);
  expect((await response.json()).error.message).toBe('Could not update coach sign-in.');
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('restores the previous Auth restriction after a thrown transport failure when the profile is still enabled', async () => {
  mocks.rpc.mockRejectedValueOnce(new Error('fixture@example.invalid'))
    .mockResolvedValueOnce({ data: disabledTarget, error: null });
  const failed = await change('disable');
  expect(failed.status).toBe(500);
  expect((await failed.json()).error.message).toBe('Could not update coach access.');
  expect(mocks.target).toHaveBeenCalledTimes(2);
  expect((await change('disable')).status).toBe(200);
  expect(mocks.updateUserById.mock.calls).toEqual([
    [coachId, { ban_duration: '876000h' }], [coachId, { ban_duration: 'none' }],
    [coachId, { ban_duration: '876000h' }],
  ]);
});

it.each([0, 502, 503, 504])('keeps Auth enabled after a lost response (%s) when the profile is enabled', async (status) => {
  mocks.target.mockResolvedValueOnce({ data: disabledTarget, error: null })
    .mockResolvedValueOnce({ data: target, error: null });
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'fixture@example.invalid' }, status });
  const date = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-06T01:00:00.000Z'));
  try {
    mocks.getUserById.mockResolvedValueOnce({
      data: { user: { id: coachId, banned_until: '2026-12-06T02:00:00.000Z' } }, error: null,
    });

    const response = await change('enable');
    expect(response.status).toBe(500);
    expect((await response.json()).error.message).toBe('Could not update coach access.');
    expect(mocks.target).toHaveBeenCalledTimes(2);
    expect(mocks.updateUserById).toHaveBeenCalledExactlyOnceWith(coachId, { ban_duration: 'none' });
    expect(mocks.warn).not.toHaveBeenCalled();
  } finally {
    date.mockRestore();
  }
});

it('keeps the Auth ban after a lost response when the profile is disabled', async () => {
  mocks.target.mockResolvedValueOnce({ data: target, error: null })
    .mockResolvedValueOnce({ data: disabledTarget, error: null });
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: '' }, status: 0 });

  const response = await change('disable');
  expect(response.status).toBe(500);
  expect((await response.json()).error.message).toBe('Could not update coach access.');
  expect(mocks.target).toHaveBeenCalledTimes(2);
  expect(mocks.updateUserById).toHaveBeenCalledExactlyOnceWith(coachId, { ban_duration: '876000h' });
});

it.each(['error', 'throw', 'missing coach'] as const)('keeps the current Auth state when the profile cannot be confirmed (%s)', async (readFailure) => {
  mocks.target.mockResolvedValueOnce({ data: target, error: null });
  if (readFailure === 'throw') {
    mocks.target.mockRejectedValueOnce(new Error('fixture@example.invalid'));
  } else {
    mocks.target.mockResolvedValueOnce({
      data: null,
      error: readFailure === 'error' ? { message: 'fixture@example.invalid' } : null,
    });
  }
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: '' }, status: 0 });

  const response = await change('disable');
  expect(response.status).toBe(500);
  expect((await response.json()).error.message).toBe('Could not update coach access.');
  expect(mocks.target).toHaveBeenCalledTimes(2);
  expect(mocks.updateUserById).toHaveBeenCalledExactlyOnceWith(coachId, { ban_duration: '876000h' });
  expect(mocks.warn).toHaveBeenCalledExactlyOnceWith('Could not reconcile coach sign-in after an uncertain access change');
});

it('lifts the Auth ban before enabling and returns false for a legacy null approval flag', async () => {
  mocks.target.mockResolvedValueOnce({ data: { ...disabledTarget, is_approved: null }, error: null });
  mocks.rpc.mockResolvedValueOnce({ data: { is_approved: null, disabled_at: null }, error: null });
  const response = await change('enable');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ data: { isApproved: false, disabled: false }, error: null });
  expect(mocks.updateUserById).toHaveBeenCalledExactlyOnceWith(coachId, { ban_duration: 'none' });
  expect(mocks.updateUserById).toHaveBeenCalledBefore(mocks.rpc);
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('admin_set_coach_access', {
    p_actor: callerId, p_coach: coachId, p_action: 'enable',
  });
});

it('leaves Auth untouched if Assist Coach did not mark the target disabled', async () => {
  const response = await change('enable');
  expect(response.status).toBe(409);
  expect(mocks.getUserById).not.toHaveBeenCalled();
  expect(mocks.updateUserById).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('refuses a repeat Enable when the profile is enabled and Auth is still banned', async () => {
  mocks.target.mockResolvedValueOnce({ data: { ...target, disabled_at: null }, error: null });
  mocks.getUserById.mockResolvedValueOnce({
    data: { user: { id: coachId, banned_until: '2126-12-07T00:00:00.000Z' } },
    error: null,
  });

  const response = await change('enable');
  expect(response.status).toBe(409);
  expect((await response.json()).error.message).toBe('This coach is already enabled in Assist Coach.');
  expect(mocks.getUserById).not.toHaveBeenCalled();
  expect(mocks.updateUserById).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it.each(['competitors', 'teams'] as const)('refuses Disable with live %s before changing Auth', async (table) => {
  mocks[table].mockResolvedValueOnce({ count: 1, error: null });
  const response = await change('disable');
  expect(response.status).toBe(409);
  expect((await response.json()).error.message).toBe(disableConflict);
  expect(mocks.competitors).toHaveBeenCalledExactlyOnceWith('coach_id', coachId);
  expect(mocks.teams).toHaveBeenCalledExactlyOnceWith('coach_id', coachId);
  expect(mocks.getUserById).not.toHaveBeenCalled();
  expect(mocks.updateUserById).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it.each(['competitors', 'teams'] as const)('refuses Disable if the %s count fails', async (table) => {
  mocks[table].mockResolvedValueOnce({ count: null, error: { message: 'fixture@example.invalid' } });
  const response = await change('disable');
  expect(response.status).toBe(500);
  expect((await response.json()).error.message).toBe('Could not load coach access.');
  expect(mocks.getUserById).not.toHaveBeenCalled();
  expect(mocks.updateUserById).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('restores the prior Auth state and returns a roster conflict if a roster grows after preflight', async () => {
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: '23514' } });
  const response = await change('disable');
  expect(response.status).toBe(409);
  expect((await response.json()).error.message).toBe(disableConflict);
  expect(mocks.target).toHaveBeenCalledTimes(1);
  expect(mocks.updateUserById.mock.calls).toEqual([
    [coachId, { ban_duration: '876000h' }], [coachId, { ban_duration: 'none' }],
  ]);
});

it('returns a generic sign-in error if Auth compensation fails', async () => {
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: '23514' } });
  mocks.updateUserById.mockResolvedValueOnce({ error: null })
    .mockResolvedValueOnce({ error: { message: 'fixture@example.invalid' } });
  const response = await change('disable');
  expect(response.status).toBe(500);
  expect((await response.json()).error.message).toBe('Could not update coach sign-in.');
  expect(mocks.updateUserById).toHaveBeenLastCalledWith(coachId, { ban_duration: 'none' });
  expect(mocks.warn).toHaveBeenCalledExactlyOnceWith('Could not restore coach sign-in after access change failed');
});

function headWithActiveAssistant() {
  mocks.activeAssistant.mockResolvedValueOnce({ data: { assistant_id: assistantId }, error: null });
  mocks.getUserById.mockImplementation(async (id: string) => ({
    data: { user: { id, email: originalEmail, banned_until: null } }, error: null,
  }));
}

it('refuses to enable a retired account before touching Auth', async () => {
  mocks.target.mockResolvedValueOnce({ data: { ...disabledTarget, released_email: originalEmail }, error: null });
  const response = await change('enable');
  expect(response.status).toBe(409);
  expect((await response.json()).error.message).toBe(retiredRefusal);
  expect(mocks.getUserById).not.toHaveBeenCalled();
  expect(mocks.updateUserById).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('maps the database refusal to the same retired-account copy', async () => {
  mocks.target.mockResolvedValueOnce({ data: disabledTarget, error: null });
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: '23514' }, status: 409 });
  const response = await change('enable');
  expect(response.status).toBe(409);
  expect((await response.json()).error.message).toBe(retiredRefusal);
});

it('releases the email when the disabled coach is an active assistant', async () => {
  mocks.activeAssistant.mockResolvedValueOnce({ data: { assistant_id: coachId }, error: null });
  mocks.getUserById.mockResolvedValueOnce({
    data: { user: { id: coachId, email: originalEmail, banned_until: null } }, error: null,
  });
  mocks.rpc.mockResolvedValueOnce({ data: { ...disabledTarget, retired_assistant_id: coachId }, error: null });
  const response = await change('disable');
  expect(response.status).toBe(200);
  expect(mocks.updateUserById).toHaveBeenCalledExactlyOnceWith(coachId, { email: retiredEmail(coachId), ban_duration: '876000h' });
  expect(mocks.updateUserById).toHaveBeenCalledBefore(mocks.rpc);
});

it('retires the assistant when a head coach is disabled', async () => {
  headWithActiveAssistant();
  mocks.rpc.mockResolvedValueOnce({ data: { ...disabledTarget, retired_assistant_id: assistantId }, error: null });
  expect((await change('disable')).status).toBe(200);
  expect(mocks.updateUserById.mock.calls).toEqual([
    [coachId, { ban_duration: '876000h' }],
    [assistantId, { email: retiredEmail(assistantId), ban_duration: '876000h' }],
  ]);
  expect(mocks.updateUserById.mock.invocationCallOrder[1]).toBeLessThan(mocks.rpc.mock.invocationCallOrder[0]);
});

it('restores the head coach when the assistant cannot be retired', async () => {
  headWithActiveAssistant();
  mocks.updateUserById.mockResolvedValueOnce({ error: null }).mockResolvedValueOnce({ error: {} });
  const response = await change('disable');
  expect(response.status).toBe(500);
  expect((await response.json()).error.message).toBe('Could not update coach sign-in.');
  expect(mocks.updateUserById.mock.calls).toEqual([
    [coachId, { ban_duration: '876000h' }],
    [assistantId, { email: retiredEmail(assistantId), ban_duration: '876000h' }],
    [coachId, { ban_duration: 'none' }],
  ]);
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('restores both accounts when the audit fails', async () => {
  headWithActiveAssistant();
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PCA01' }, status: 400 });
  const response = await change('disable');
  expect(response.status).toBe(500);
  expect((await response.json()).error.message).toBe('Could not record this change.');
  expect(mocks.updateUserById).toHaveBeenCalledTimes(4);
  expect(mocks.updateUserById).toHaveBeenCalledWith(coachId, { ban_duration: 'none' });
  expect(mocks.updateUserById).toHaveBeenCalledWith(assistantId, { email: originalEmail, ban_duration: 'none' });
});

it('keeps the assistant retired when a known failure follows a concurrent retirement', async () => {
  headWithActiveAssistant();
  mocks.retirementState.mockResolvedValueOnce({ data: { released_email: originalEmail }, error: null });
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PCA01' }, status: 400 });
  const response = await change('disable');
  expect((await response.json()).error.message).toBe('Could not record this change.');
  expect(mocks.updateUserById).toHaveBeenCalledTimes(3);
  expect(mocks.updateUserById).not.toHaveBeenCalledWith(assistantId, { email: originalEmail, ban_duration: 'none' });
});

it('retires in Auth an assistant the database retired without preparation', async () => {
  mocks.getUserById.mockImplementation(async (id: string) => ({
    data: { user: { id, email: originalEmail, banned_until: null } }, error: null,
  }));
  mocks.rpc.mockResolvedValueOnce({ data: { ...disabledTarget, retired_assistant_id: assistantId }, error: null });
  expect((await change('disable')).status).toBe(200);
  expect(mocks.updateUserById).toHaveBeenNthCalledWith(1, coachId, { ban_duration: '876000h' });
  expect(mocks.updateUserById).toHaveBeenNthCalledWith(2, assistantId, { email: retiredEmail(assistantId), ban_duration: '876000h' });
  expect(mocks.updateUserById.mock.invocationCallOrder[1]).toBeGreaterThan(mocks.rpc.mock.invocationCallOrder[0]);
});

it('keeps an ordinary Disable unchanged with one ban and no retirement', async () => {
  mocks.rpc.mockResolvedValueOnce({ data: { ...disabledTarget, retired_assistant_id: null }, error: null });
  expect((await change('disable')).status).toBe(200);
  expect(mocks.updateUserById).toHaveBeenCalledExactlyOnceWith(coachId, { ban_duration: '876000h' });
});
