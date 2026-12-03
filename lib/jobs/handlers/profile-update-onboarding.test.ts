import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleClaimedProfileUpdateOnboarding } from './profile-update-onboarding';
import type { JobContext } from '../types';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), createUser: vi.fn(), readCredential: vi.fn(),
  followUp: vi.fn(), dryRun: vi.fn(), rpc: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/secrets', () => ({ readCredential: mocks.readCredential }));
vi.mock('@/lib/integrations/game-platform/client', () => ({
  GamePlatformClient: class {
    getUser = mocks.getUser;
    createUser = mocks.createUser;
  },
}));
vi.mock('@/lib/integrations/game-platform/service', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/integrations/game-platform/service')>(),
  isDryRunOverride: mocks.dryRun,
}));

const competitorId = '00000000-0000-4000-8000-000000000201';
const coachId = '00000000-0000-4000-8000-000000000202';
const job = { id: '00000000-0000-4000-8000-000000000203', attempts: 2 };
const claim = { p_job_id: job.id, p_attempt: 2 };
const ready = {
  outcome: 'ready',
  competitor: {
    id: competitorId, first_name: 'Fixture', last_name: 'Student', email_school: 'school@example.invalid',
    email_personal: 'personal@example.invalid', grade: '12', division: 'high_school',
    syned_school_id: 'Fixture School', syned_region_id: 'high_school',
  },
  coachBinding: coachId, coach: null,
};
const provider = (id = competitorId) => ({
  syned_user_id: id, metactf_user_id: 9, metactf_username: 'fixture-user', metactf_user_status: 'approved',
});
const fixedFailure = { status: 'failed', error: 'Profile Game Platform onboarding failed', retryInMs: 60_000 };

const run = () => handleClaimedProfileUpdateOnboarding(
  job, { rpc: mocks.rpc } as NonNullable<JobContext['workload']>, mocks.followUp,
);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.dryRun.mockReturnValue(false);
  mocks.readCredential.mockResolvedValue('fixture-credential');
  mocks.getUser.mockRejectedValue({ status: 404 });
  mocks.createUser.mockResolvedValue(provider());
  mocks.followUp.mockResolvedValue(0);
  mocks.rpc.mockImplementation(async (routine: string) => ({
    data: routine === 'read_profile_onboarding_job' ? ready : true, error: null,
  }));
});

describe('claimed profile onboarding worker', () => {
  it('derives the provider target from the scoped read and runs follow-ups only after atomic completion', async () => {
    expect(await run()).toEqual({
      status: 'succeeded', output: { processed: 1, synced: 1, skipped: 0, followUpFailed: 0 },
    });
    expect(mocks.getUser).toHaveBeenCalledExactlyOnceWith({ syned_user_id: competitorId });
    expect(mocks.createUser).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      role: 'user', email: ready.competitor.email_personal, preferred_username: 'fixture.student',
      syned_user_id: competitorId, syned_coach_user_id: coachId,
    }));
    expect(mocks.rpc.mock.calls).toEqual([
      ['read_profile_onboarding_job', claim],
      ['complete_profile_onboarding_job', {
        ...claim, p_provider_id: 9, p_username: 'fixture-user', p_status: 'approved',
        p_observed_email: ready.competitor.email_personal, p_observed_coach_binding: coachId,
      }],
    ]);
    expect(mocks.rpc.mock.invocationCallOrder[1]).toBeLessThan(mocks.followUp.mock.invocationCallOrder[0]);
    expect(mocks.followUp).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ competitorId }));
  });

  it('recovers a provider-confirmed user after a retry without creating another account', async () => {
    mocks.getUser.mockResolvedValueOnce(provider());
    expect(await run()).toMatchObject({ status: 'succeeded', output: { synced: 1 } });
    expect(mocks.createUser).not.toHaveBeenCalled();
    expect(mocks.rpc.mock.calls[1][0]).toBe('complete_profile_onboarding_job');
  });

  it('provisions the derived coach before sending a student when the coach has no binding', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: {
      ...ready, coachBinding: null, coach: {
        id: coachId, first_name: 'Fixture', last_name: 'Coach', full_name: null,
        email: 'coach@example.invalid', school_name: 'Fixture School', division: 'high_school',
      },
    }, error: null });
    mocks.createUser.mockResolvedValueOnce(provider(coachId)).mockResolvedValueOnce(provider());
    expect(await run()).toMatchObject({ status: 'succeeded', output: { synced: 1 } });
    expect(mocks.createUser.mock.calls[0][0]).toMatchObject({ role: 'coach', syned_user_id: coachId });
    expect(mocks.rpc.mock.calls[1]).toEqual(['record_profile_onboarding_coach', {
      ...claim, p_provider_id: 9, p_username: 'fixture-user', p_status: 'approved',
    }]);
    expect(mocks.createUser.mock.calls[1][0]).toMatchObject({ role: 'user', syned_coach_user_id: coachId });
  });

  it.each([
    { data: null, error: new Error('private database error') },
    { data: { ...ready, parent_email: 'outside@example.invalid' }, error: null },
  ])('does no provider or legacy work after an unadmitted read', async (receipt) => {
    mocks.rpc.mockResolvedValueOnce(receipt);
    expect(await run()).toEqual(fixedFailure);
    expect(mocks.readCredential).not.toHaveBeenCalled();
    expect(mocks.followUp).not.toHaveBeenCalled();
  });

  it('preserves the disabled feature flag without a provider or legacy request', async () => {
    mocks.dryRun.mockReturnValue(true);
    expect(await run()).toMatchObject({ status: 'succeeded', output: { synced: 0, skipped: 1 } });
    expect(mocks.readCredential).not.toHaveBeenCalled();
    expect(mocks.followUp).not.toHaveBeenCalled();
  });

  it('rejects provider identity mismatch and records only a fixed failure category', async () => {
    mocks.createUser.mockResolvedValueOnce(provider(coachId));
    expect(await run()).toEqual(fixedFailure);
    expect(mocks.rpc.mock.calls[1]).toEqual(['record_profile_onboarding_failure', {
      ...claim, p_reason: 'provider_failed',
    }]);
    expect(mocks.followUp).not.toHaveBeenCalled();
  });

  it('keeps provider-confirmed completion distinct from an optional follow-up failure', async () => {
    mocks.followUp.mockRejectedValue(new Error('private follow-up detail'));
    expect(await run()).toMatchObject({ status: 'succeeded', output: { synced: 1, followUpFailed: 1 } });
    expect(mocks.rpc.mock.calls).toHaveLength(2);
  });
});
