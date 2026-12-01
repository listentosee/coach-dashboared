import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

const mocks = vi.hoisted(() => ({ findEmailConflicts: vi.fn(), getUserById: vi.fn() }));

vi.mock('@/lib/supabase/server', () => ({
  getServiceRoleSupabaseClient: () => ({ auth: { admin: { getUserById: mocks.getUserById } } }),
}));
vi.mock('@/lib/validation/email-uniqueness', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/validation/email-uniqueness')>(),
  findEmailConflicts: mocks.findEmailConflicts,
}));

const email = 'coach@example.invalid';
const recordId = '6affea17-3fde-4973-bb3d-de4bf4cdce73';

function precheck() {
  return POST(new NextRequest('https://dashboard.example.invalid/api/validation/email', {
    method: 'POST',
    body: JSON.stringify({ emails: [email], purpose: 'coach_registration', ignoreProfileIds: [recordId] }),
  }));
}

describe('coach registration email precheck', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.findEmailConflicts.mockResolvedValue({
      normalizedEmails: [email],
      conflicts: [{ email, source: 'profile', recordId }],
    });
  });

  it('allows resending a link to an unconfirmed registration account', async () => {
    mocks.getUserById.mockResolvedValue({
      data: { user: { email, app_metadata: { coach_registration_pending: true } } }, error: null,
    });

    expect((await precheck()).status).toBe(200);
    expect(mocks.getUserById).toHaveBeenCalledExactlyOnceWith(recordId);
    expect(mocks.findEmailConflicts).toHaveBeenCalledWith({ emails: [email], supabase: expect.any(Object) });
  });

  it('rejects confirmed profiles without returning account details', async () => {
    mocks.getUserById.mockResolvedValue({
      data: { user: { email, email_confirmed_at: '2026-12-01', app_metadata: { coach_registration_pending: true } } },
      error: null,
    });

    const response = await precheck();
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'Email already in use' });
  });

  it('rejects competitor email conflicts without consulting Auth', async () => {
    mocks.findEmailConflicts.mockResolvedValue({
      normalizedEmails: [email],
      conflicts: [{ email, source: 'competitor_school', recordId }],
    });

    expect((await precheck()).status).toBe(409);
    expect(mocks.getUserById).not.toHaveBeenCalled();
  });
});
