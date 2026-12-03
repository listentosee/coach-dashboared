import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialUnavailableError } from '@/lib/secrets';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  readCredential: vi.fn(), isAdmin: vi.fn(), audit: vi.fn(), fetch: vi.fn(), update: vi.fn(),
  certificates: vi.fn(),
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
    from: () => ({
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
