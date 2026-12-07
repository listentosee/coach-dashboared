import { captureMessage } from '@sentry/nextjs';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

vi.mock('@sentry/nextjs', () => ({ captureMessage: vi.fn() }));

const mocks = vi.hoisted(() => ({
  findActiveProfileUpdateToken: vi.fn(), serviceClient: vi.fn(), scopedClient: vi.fn(), from: vi.fn(), eq: vi.fn(),
}));

vi.mock('@/lib/competitors/profile-update-token', () => ({
  findActiveProfileUpdateToken: mocks.findActiveProfileUpdateToken,
}));
vi.mock('@/lib/supabase/server', () => ({ getServiceRoleSupabaseClient: mocks.serviceClient }));
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.scopedClient }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: vi.fn() } }));

const readApproval = vi.fn();
const insertAudit = vi.fn();
const scopedClient = { from: mocks.from };

function getProfile() {
  return GET(new NextRequest('https://dashboard.example.invalid/api/competitors/profile/fixture-token', {
    headers: { Cookie: 'sb-fixture-auth-token=fixture-student' },
  }), {
    params: Promise.resolve({ token: 'fixture-token' }),
  });
}

describe('competitor profile token read', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    readApproval.mockResolvedValue({ data: { is_approved: true }, error: null });
    insertAudit.mockResolvedValue({ error: null });
    mocks.scopedClient.mockResolvedValue(scopedClient);
  });

  it('refuses an invalid token without loading the competitor row', async () => {
    mocks.findActiveProfileUpdateToken.mockResolvedValue(null);

    const response = await getProfile();

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Profile not found or token expired" } });
    expect(mocks.serviceClient).not.toHaveBeenCalled();
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('returns 401 and audits when the coach is unapproved', async () => {
    mocks.findActiveProfileUpdateToken.mockResolvedValue('fixture');
    readApproval.mockResolvedValue({ data: { is_approved: false, email: 'coach@example.invalid' } });
    mocks.from.mockImplementation((table: string) => ({
      insert: insertAudit,
      select: () => ({ eq: () => ({ maybeSingle: table === 'profiles'
        ? readApproval
        : async () => ({ data: { coach_id: 'fixture-coach' } }) }) }),
    }));
    const response = await getProfile();
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ data: null, error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } });
    expect(insertAudit).toHaveBeenCalledExactlyOnceWith({
      action: 'student_access_blocked',
      entity_type: 'competitor',
      entity_id: 'fixture',
      metadata: { surface: 'profile_read' },
    });
    expect(captureMessage).toHaveBeenCalledExactlyOnceWith('Student access blocked', {
      level: 'warning', tags: { surface: 'profile_read' },
    });
  });

  it('reads the profile only while the verified token still identifies it', async () => {
    const profile = { id: 'fixture' };
    const query = {
      select: () => query,
      eq: mocks.eq.mockImplementation(() => query),
      gt: () => query,
      maybeSingle: async () => ({ data: profile, error: null }),
    };
    mocks.from.mockImplementation((table: string) => {
      if (table === 'activity_logs') return { insert: insertAudit };
      if (table === 'profiles') return { select: () => ({ eq: () => ({ maybeSingle: readApproval }) }) };
      return {
        ...query,
        select: (projection: string) => projection === 'coach_id'
          ? { eq: () => ({ maybeSingle: async () => ({ data: { coach_id: 'fixture-coach' } }) }) }
          : query,
      };
    });
    mocks.serviceClient.mockReturnValue(scopedClient);
    mocks.findActiveProfileUpdateToken.mockResolvedValue('fixture');

    const response = await getProfile();

    expect(response.status).toBe(200);
    expect(mocks.scopedClient).toHaveBeenCalledExactlyOnceWith('coach_app');
    expect(mocks.findActiveProfileUpdateToken).toHaveBeenCalledExactlyOnceWith('fixture-token', scopedClient);
    expect(mocks.serviceClient).not.toHaveBeenCalled();
    expect(await response.json()).toEqual({ data: { profile }, error: null });
    expect(mocks.eq.mock.calls).toEqual([
      ['id', 'fixture'],
      ['profile_update_token', 'fixture-token'],
    ]);
  });
});
