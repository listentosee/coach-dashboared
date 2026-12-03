import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobContext, JobRecord } from '../types';
import { handleGamePlatformOnboardCompetitors } from './gamePlatformOnboardCompetitors';

const mocks = vi.hoisted(() => ({
  onboardCompetitor: vi.fn(),
  logDisclosure: vi.fn(),
}));
vi.mock('@/lib/integrations/game-platform/service', () => ({
  onboardCompetitorToGamePlatform: mocks.onboardCompetitor,
}));
vi.mock('@/lib/audit/audit-logger', () => ({ AuditLogger: { logDisclosure: mocks.logDisclosure } }));

const coachId = 'fixture-coach';
const competitorId = 'fixture-competitor';
const now = new Date('2000-01-01T00:00:00.000Z');
const job: JobRecord<'game_platform_onboard_competitors'> = {
  id: 'fixture-job',
  taskType: 'game_platform_onboard_competitors',
  payload: { coachId, competitorIds: [competitorId] },
  status: 'running',
  runAt: now,
  attempts: 0,
  maxAttempts: 5,
  lastError: null,
  output: null,
  createdAt: now,
  updatedAt: now,
  completedAt: null,
};

function fixture(rows: Array<{ id: string }>) {
  const queriedBackfill = vi.fn();
  const query = {
    select: () => query,
    in: () => query,
    eq: () => query,
    is: queriedBackfill.mockImplementation(() => query),
    order: () => query,
    limit: () => query,
    then: (resolve: (result: { data: typeof rows; error: null }) => unknown) =>
      Promise.resolve({ data: rows, error: null }).then(resolve),
  };
  const supabase = { from: () => query } as unknown as JobContext['supabase'];
  return {
    supabase,
    queriedBackfill,
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  };
}

describe('queued competitor onboarding', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('records a disclosure under the coach that initiated a successful job', async () => {
    mocks.onboardCompetitor.mockResolvedValue({ status: 'synced' });
    const context = fixture([{ id: competitorId }]);

    const result = await handleGamePlatformOnboardCompetitors(job, context);

    expect(result).toMatchObject({ status: 'succeeded', output: { synced: 1 } });
    expect(mocks.logDisclosure).toHaveBeenCalledExactlyOnceWith(context.supabase, {
      competitorId,
      disclosedTo: 'MetaCTF Game Platform',
      purpose: 'Competitor onboarding for cybersecurity competition participation',
      userId: coachId,
      dataFields: ['first_name', 'last_name', 'email_school', 'grade', 'division'],
    });
  });

  it('attributes a public profile disclosure to no human user while retaining the coach scope', async () => {
    mocks.onboardCompetitor.mockResolvedValue({ status: 'synced' });
    const context = fixture([{ id: competitorId }]);
    const result = await handleGamePlatformOnboardCompetitors({
      ...job, payload: { ...job.payload, source: 'profile_update', onlyActive: false },
    }, context);

    expect(result).toMatchObject({ status: 'succeeded', output: { synced: 1 } });
    expect(mocks.onboardCompetitor).toHaveBeenCalledWith(expect.objectContaining({
      competitorId, coachContextId: coachId,
    }));
    expect(mocks.logDisclosure).toHaveBeenCalledExactlyOnceWith(context.supabase, expect.objectContaining({
      competitorId, userId: null,
    }));
  });

  it('requests a retry for a failed provider call from a public profile job', async () => {
    mocks.onboardCompetitor.mockRejectedValue(new Error('private provider response'));
    const result = await handleGamePlatformOnboardCompetitors({
      ...job, payload: { ...job.payload, source: 'profile_update', onlyActive: false },
    }, fixture([{ id: competitorId }]));

    expect(result).toEqual({ status: 'failed', error: 'Profile Game Platform onboarding failed', retryInMs: 60_000 });
    expect(mocks.logDisclosure).not.toHaveBeenCalled();
  });

  it('keeps a scoped job empty after its explicit target is discarded', async () => {
    const context = fixture([]);

    const result = await handleGamePlatformOnboardCompetitors(job, context);

    expect(result).toMatchObject({ status: 'succeeded', output: { skipped: 1, processed: 0 } });
    expect(context.queriedBackfill).not.toHaveBeenCalled();
    expect(mocks.onboardCompetitor).not.toHaveBeenCalled();
    expect(mocks.logDisclosure).not.toHaveBeenCalled();
  });

  it('omits the disclosure when the provider work is skipped', async () => {
    mocks.onboardCompetitor.mockResolvedValue({ status: 'skipped_requires_profile' });
    const result = await handleGamePlatformOnboardCompetitors(job, fixture([{ id: competitorId }]));

    expect(result).toMatchObject({ status: 'succeeded', output: { skipped: 1 } });
    expect(mocks.logDisclosure).not.toHaveBeenCalled();
  });
});
