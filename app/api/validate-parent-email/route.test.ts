import { captureMessage } from '@sentry/nextjs';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialUnavailableError } from '@/lib/secrets'
import { POST } from './route';

vi.mock('@sentry/nextjs', () => ({ captureMessage: vi.fn() }));

const mocks = vi.hoisted(() => ({ findActiveProfileUpdateToken: vi.fn(), deliverability: vi.fn(), serviceClient: vi.fn(), scopedClient: vi.fn() }));

vi.mock('@/lib/secrets', () => ({
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));

vi.mock('@/lib/competitors/profile-update-token', () => ({
  findActiveProfileUpdateToken: mocks.findActiveProfileUpdateToken,
}));
vi.mock('@/lib/supabase/server', () => ({ getServiceRoleSupabaseClient: mocks.serviceClient }));
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.scopedClient }));
vi.mock('@/lib/validation/email-deliverability', () => ({ checkEmailDeliverability: mocks.deliverability }));

const readApproval = vi.fn();
const insertAudit = vi.fn();
const email = 'fixture@example.invalid';
const scopedClient = { from: vi.fn() };

function check(profileToken?: string) {
  return POST(new NextRequest('https://dashboard.example.invalid/api/validate-parent-email', {
    method: 'POST',
    headers: { Cookie: 'sb-fixture-auth-token=fixture-student' },
    body: JSON.stringify({ email, profileToken }),
  }), {});
}

describe('parent email validation', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    readApproval.mockResolvedValue({ data: { is_approved: true }, error: null });
    insertAudit.mockResolvedValue({ error: null });
    scopedClient.from.mockImplementation((table: string) => ({
      insert: insertAudit,
      select: () => ({ eq: () => ({ maybeSingle: table === 'profiles'
        ? readApproval
        : async () => ({ data: { coach_id: 'fixture-coach' } }) }) }),
    }));
    mocks.scopedClient.mockResolvedValue(scopedClient);
    mocks.findActiveProfileUpdateToken.mockResolvedValue(null);
    mocks.deliverability.mockResolvedValue({ isValid: true });
  });

  it('returns 503 on credential unavailability', async () => {
    mocks.findActiveProfileUpdateToken.mockResolvedValue('competitor');
    mocks.deliverability.mockRejectedValue(new CredentialUnavailableError());

    const response = await check('fixture');

    expect(response.status).toBe(503);
  });

  it('rejects a missing token before looking up a competitor or calling the provider', async () => {
    expect((await check()).status).toBe(401);
    expect(mocks.findActiveProfileUpdateToken).not.toHaveBeenCalled();
    expect(mocks.deliverability).not.toHaveBeenCalled();
  });

  it.each(['unknown', 'expired'])('refuses a %s token with the same response', async (token) => {
    const response = await check(token);

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ data: null, error: { code: 'NOT_AUTHENTICATED', message: 'Invalid profile link.' } });
    expect(mocks.findActiveProfileUpdateToken).toHaveBeenCalledExactlyOnceWith(token, scopedClient);
    expect(mocks.deliverability).not.toHaveBeenCalled();
  });

  it('never calls the provider if token verification is unavailable', async () => {
    mocks.findActiveProfileUpdateToken.mockRejectedValue(new Error('verification unavailable'));

    expect((await check('fixture')).status).toBe(500);
    expect(mocks.deliverability).not.toHaveBeenCalled();
  });

  it('returns 401 and audits when the coach is unapproved', async () => {
    mocks.findActiveProfileUpdateToken.mockResolvedValue('competitor');
    readApproval.mockResolvedValue({ data: { is_approved: false, email } });
    const response = await check('fixture');
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ data: null, error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } });
    expect(insertAudit).toHaveBeenCalledExactlyOnceWith({
      action: 'student_access_blocked',
      entity_type: 'competitor',
      entity_id: 'competitor',
      metadata: { surface: 'parent_email_check' },
    });
    expect(captureMessage).toHaveBeenCalledExactlyOnceWith('Student access blocked', {
      level: 'warning', tags: { surface: 'parent_email_check' },
    });
    expect(mocks.deliverability).not.toHaveBeenCalled();
  });

  it('calls the provider for a verified profile token', async () => {
    mocks.findActiveProfileUpdateToken.mockResolvedValue('competitor');

    const response = await check('fixture');

    expect(response.status).toBe(200);
    expect(mocks.scopedClient).toHaveBeenCalledExactlyOnceWith('coach_app');
    expect(mocks.findActiveProfileUpdateToken).toHaveBeenCalledExactlyOnceWith('fixture', scopedClient);
    expect(mocks.serviceClient).not.toHaveBeenCalled();
    expect(await response.json()).toEqual({ data: { valid: true }, error: null });
    expect(mocks.deliverability).toHaveBeenCalledExactlyOnceWith(email);
  });
});
