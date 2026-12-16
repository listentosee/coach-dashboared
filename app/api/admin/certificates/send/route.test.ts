import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialUnavailableError } from '@/lib/secrets';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  readCredential: vi.fn(), isAdmin: vi.fn(), audit: vi.fn(), fetch: vi.fn(), update: vi.fn(),
  certificates: vi.fn(), coachRoleFilter: vi.fn(), coachDisabledFilter: vi.fn(), coachIdFilter: vi.fn(),
}));

vi.mock('@/lib/secrets', () => ({
  readCredential: mocks.readCredential,
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));
vi.mock('@/lib/utils/admin-check', () => ({ isUserAdmin: mocks.isAdmin }));
vi.mock('@/lib/audit/audit-logger', () => ({ AuditLogger: { logAction: mocks.audit } }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: 'fixture-admin' } } }) } }),
  getServiceRoleSupabaseClient: () => ({
    from: (table: string) => table === 'profiles' ? {
      select: () => ({ eq: mocks.coachRoleFilter }),
    } : ({
      select: () => ({ not: () => ({ is: mocks.certificates }) }),
      update: mocks.update,
    }),
  }),
}));

const candidate = {
  id: 'fixture-certificate',
  competitor_id: 'fixture-competitor',
  claim_token: null,
  competitors: { email_school: 'fixture@example.invalid' },
};

const enabledCoachId = '10101010-1010-4010-8010-101010101010';
const disabledCoachId = '20202020-2020-4020-8020-202020202020';

function send(overrides = {}) {
  return POST(new NextRequest('https://coach.example.invalid/api/admin/certificates/send', {
    method: 'POST',
    body: JSON.stringify({ audience: 'competitor', ...overrides }),
  }), {});
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', mocks.fetch);
  mocks.isAdmin.mockResolvedValue(true);
  mocks.certificates.mockResolvedValue({ data: [candidate], error: null });
  mocks.update.mockReturnValue({ eq: async () => ({}), in: async () => ({}) });
  mocks.readCredential.mockRejectedValue(new CredentialUnavailableError());
  const enabledCoach = { id: enabledCoachId, full_name: 'Enabled fixture', email: 'enabled@example.invalid' };
  const disabledCoach = { id: disabledCoachId, full_name: 'Disabled fixture', email: 'disabled@example.invalid' };
  const filtered = { data: [enabledCoach], error: null };
  mocks.coachRoleFilter.mockReturnValue(Object.assign(
    Promise.resolve({ data: [enabledCoach, disabledCoach], error: null }),
    { is: mocks.coachDisabledFilter, in: async () => ({ data: [enabledCoach, disabledCoach], error: null }) },
  ));
  mocks.coachDisabledFilter.mockReturnValue(Object.assign(Promise.resolve(filtered), { in: mocks.coachIdFilter }));
  mocks.coachIdFilter.mockResolvedValue(filtered);
});

afterEach(() => vi.unstubAllGlobals());

describe('certificate SendGrid access', () => {
  it('does not look up a credential for a forbidden request', async () => {
    mocks.isAdmin.mockResolvedValue(false);

    expect((await send()).status).toBe(403);
    expect(mocks.readCredential).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('keeps no-recipient and dry-run previews independent of Vault', async () => {
    mocks.certificates.mockResolvedValueOnce({ data: [], error: null });

    expect((await send()).status).toBe(200);
    expect((await send({ dryRun: true })).status).toBe(200);
    expect(mocks.readCredential).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('returns a fixed 503 before changing claim tokens if the admin credential is unavailable', async () => {
    const response = await send();

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Certificate email is temporarily unavailable." } });
    expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('sendgridMail', 'coach_admin');
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});

describe('email links', () => {
  it.each(['competitor', 'coach'])('sends %s links as written, without click tracking', async (audience) => {
    mocks.readCredential.mockResolvedValue('mock-key');
    mocks.fetch.mockResolvedValue({ status: 202 });

    expect((await send({ audience })).status).toBe(200);

    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(mocks.fetch.mock.calls[0][1].body).tracking_settings)
      .toEqual({ click_tracking: { enable: false, enable_text: false } });
  });
});

describe('coach certificate and survey recipients', () => {
  it('filters disabled coaches from a bulk preview', async () => {
    const response = await send({ audience: 'coach', dryRun: true });

    expect(response.status).toBe(200);
    expect(mocks.coachDisabledFilter).toHaveBeenCalledExactlyOnceWith('disabled_at', null);
    expect((await response.json()).data).toMatchObject({
      recipients: [{ id: enabledCoachId }],
      skippedDisabled: 0,
    });
  });

  it('counts explicit disabled coaches as skipped and sends only to the enabled recipient', async () => {
    mocks.readCredential.mockResolvedValue('mock-key');
    mocks.fetch.mockResolvedValue({ status: 202 });

    const response = await send({ audience: 'coach', ids: [enabledCoachId, disabledCoachId] });

    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({ sent: 1, skippedDisabled: 1 });
    expect(mocks.coachIdFilter).toHaveBeenCalledExactlyOnceWith('id', [enabledCoachId, disabledCoachId]);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(mocks.fetch.mock.calls[0][1].body);
    expect(payload.personalizations).toMatchObject([{ custom_args: { coach_profile_id: enabledCoachId } }]);
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.audit.mock.calls[0][1]).toMatchObject({ entity_id: enabledCoachId });
  });

  it('returns the skip count without sending when all selected coaches are disabled', async () => {
    mocks.coachIdFilter.mockResolvedValueOnce({ data: [], error: null });

    const response = await send({ audience: 'coach', ids: [disabledCoachId] });

    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({ sent: 0, skippedDisabled: 1 });
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});
