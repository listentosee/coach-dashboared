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
  const deleteMapping = vi.fn();
  const updateCompetitor = vi.fn();
  const query = {
    select: () => query,
    delete: deleteMapping.mockImplementation(() => query),
    update: updateCompetitor.mockImplementation(() => query),
    maybeSingle: async () => ({ data: rows[0], error: null }),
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
    deleteMapping,
    updateCompetitor,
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

  it.each([
    { owner: coachId, initiator: 'fixture-assistant', rosterOwnerId: coachId },
    { owner: coachId, initiator: coachId, rosterOwnerId: undefined },
    { owner: null, initiator: 'fixture-actor', rosterOwnerId: undefined },
  ])('records queued disclosure actor and owner ($initiator / $owner)', async ({ owner, initiator, rosterOwnerId }) => {
    mocks.onboardCompetitor.mockResolvedValue({ status: 'synced' });
    const context = fixture([{ id: competitorId }]);

    const result = await handleGamePlatformOnboardCompetitors({
      ...job,
      payload: { ...job.payload, coachId: owner, initiatedByUserId: initiator },
    }, context);

    expect(result).toMatchObject({ status: 'succeeded', output: { synced: 1 } });
    expect(mocks.logDisclosure).toHaveBeenCalledOnce();
    const [, disclosure] = mocks.logDisclosure.mock.calls[0];
    expect(disclosure).toMatchObject({ competitorId, userId: initiator });
    if (rosterOwnerId) expect(disclosure).toHaveProperty('rosterOwnerId', rosterOwnerId);
    else expect(disclosure).not.toHaveProperty('rosterOwnerId');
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
  it('counts force-reonboard targets as skipped without clearing existing Game Platform fields', async () => {
    mocks.onboardCompetitor.mockResolvedValue({ status: 'skipped_sso_jit' });
    const context = fixture([{ id: competitorId }]);

    const result = await handleGamePlatformOnboardCompetitors({
      ...job,
      payload: { ...job.payload, forceReonboard: true },
    }, context);

    expect(result).toMatchObject({ status: 'succeeded', output: { processed: 1, synced: 0, skipped: 1, failed: 0 } });
    expect(context.deleteMapping).not.toHaveBeenCalled();
    expect(context.updateCompetitor).not.toHaveBeenCalled();
    expect(mocks.logDisclosure).not.toHaveBeenCalled();
  });
});
