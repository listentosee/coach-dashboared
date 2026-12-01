import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PUT } from './route';

const mocks = vi.hoisted(() => ({
  findActiveProfileUpdateToken: vi.fn(),
  serviceClient: vi.fn(),
  eq: vi.fn(),
  gt: vi.fn(),
  maybeSingle: vi.fn(),
  update: vi.fn(),
  assertEmailsUnique: vi.fn(),
  maybeAutoOnboardCompetitor: vi.fn(),
}));

vi.mock('@/lib/competitors/profile-update-token', () => ({
  findActiveProfileUpdateToken: mocks.findActiveProfileUpdateToken,
}));
vi.mock('@/lib/supabase/server', () => ({ getServiceRoleSupabaseClient: mocks.serviceClient }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: vi.fn() } }));
vi.mock('@/lib/utils/competitor-status', () => ({ calculateCompetitorStatus: () => 'fixture-status' }));
vi.mock('@/lib/validation/email-uniqueness', () => ({
  assertEmailsUnique: mocks.assertEmailsUnique,
  EmailConflictError: class extends Error {},
}));
vi.mock('@/lib/integrations/game-platform/auto-onboard', () => ({
  maybeAutoOnboardCompetitor: mocks.maybeAutoOnboardCompetitor,
}));
vi.mock('@/lib/validation/email-deliverability', () => ({ checkEmailDeliverability: vi.fn() }));

function updateProfile() {
  return PUT(new NextRequest('https://dashboard.example.invalid/api/competitors/profile/fixture-token/update', {
    method: 'PUT',
    body: JSON.stringify({
      first_name: 'Fixture', last_name: 'Fixture', grade: '12', gender: 'fixture',
      race: 'fixture', ethnicity: 'fixture', years_competing: 0, level_of_technology: 'fixture',
      competition_type: 'mayors_cup',
    }),
  }), { params: Promise.resolve({ token: 'fixture-token' }) });
}

describe('competitor profile token update', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    const query = {
      select: () => query,
      eq: mocks.eq.mockImplementation(() => query),
      gt: mocks.gt.mockImplementation(() => query),
      maybeSingle: mocks.maybeSingle,
      update: mocks.update.mockImplementation(() => query),
    };
    mocks.serviceClient.mockReturnValue({ from: () => query });
  });

  it('refuses an invalid token before reading or updating the competitor record', async () => {
    mocks.findActiveProfileUpdateToken.mockResolvedValue(null);

    const response = await updateProfile();

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'Profile not found or token expired' });
    expect(mocks.serviceClient).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('refuses the write if a previously verified token has already been consumed', async () => {
    mocks.findActiveProfileUpdateToken.mockResolvedValue('fixture');
    mocks.maybeSingle
      .mockResolvedValueOnce({ data: { parent_email: null }, error: null })
      .mockResolvedValueOnce({ data: null, error: null });

    const response = await updateProfile();

    expect(response.status).toBe(404);
    expect(mocks.eq.mock.calls).toEqual([
      ['id', 'fixture'], ['profile_update_token', 'fixture-token'],
      ['id', 'fixture'], ['profile_update_token', 'fixture-token'],
    ]);
    expect(mocks.gt).toHaveBeenCalledTimes(2);
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      profile_update_token: null, profile_update_token_expires: null,
    }));
    expect(mocks.maybeAutoOnboardCompetitor).not.toHaveBeenCalled();
  });
});
