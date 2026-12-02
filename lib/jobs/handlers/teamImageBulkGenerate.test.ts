import { beforeEach, expect, it, vi } from 'vitest';
import { CredentialUnavailableError } from '@/lib/secrets/errors';
import type { JobContext, JobRecord, TeamImageBulkGeneratePayload } from '../types';
import { handleTeamImageBulkGenerate } from './teamImageBulkGenerate';

const mocks = vi.hoisted(() => ({
  enqueueJob: vi.fn(),
  enqueueJobContinuation: vi.fn(),
  teamsWithoutImage: vi.fn(),
  teamsById: vi.fn(),
  pendingForTeamIds: vi.fn(),
  pendingStatus: vi.fn(),
}));

vi.mock('../queue', () => ({
  enqueueJob: mocks.enqueueJob,
  enqueueJobContinuation: mocks.enqueueJobContinuation,
}));

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const context: JobContext = {
  supabase: {
    from: (table: string) => {
      if (table === 'teams') {
        return { select: () => ({ is: mocks.teamsWithoutImage, in: mocks.teamsById }) };
      }
      if (table === 'team_image_candidates') {
        return { select: () => ({ in: mocks.pendingForTeamIds }) };
      }
      throw new Error('Unexpected fixture table');
    },
  } as unknown as JobContext['supabase'],
  logger,
};
const claim = { id: 'fixture-bulk-job', attempts: 2 };
const teamIds = ['fixture-team-1', 'fixture-team-2', 'fixture-team-3'];
const loggedFailure = { status: 'failed', error: 'Failed to enqueue team image generation' };

function makeJob(payload: TeamImageBulkGeneratePayload = {}): JobRecord<'team_image_bulk_generate'> {
  const now = new Date('2026-01-01T00:00:00Z');
  return {
    ...claim,
    taskType: 'team_image_bulk_generate',
    payload,
    status: 'running',
    runAt: now,
    maxAttempts: 5,
    lastError: null,
    output: null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  const teams = { data: teamIds.map(id => ({ id })), error: null };
  mocks.teamsWithoutImage.mockResolvedValue(teams);
  mocks.teamsById.mockResolvedValue(teams);
  mocks.pendingForTeamIds.mockReturnValue({ eq: mocks.pendingStatus });
  mocks.pendingStatus.mockResolvedValue({ data: [], error: null });
  mocks.enqueueJob.mockResolvedValue({ id: 'fixture-child', status: 'pending' });
  mocks.enqueueJobContinuation.mockResolvedValue({ id: 'fixture-child', status: 'pending' });
});

it('fans out only eligible teams using the current claim and counts a race no-op as skipped', async () => {
  mocks.pendingStatus.mockResolvedValueOnce({ data: [{ team_id: teamIds[1] }], error: null });
  mocks.enqueueJobContinuation.mockResolvedValueOnce({ id: 'fixture-child', status: 'pending' })
    .mockResolvedValueOnce(null);

  const result = await handleTeamImageBulkGenerate(makeJob({ teamIds, requestedBy: 'fixture-requester' }), context);

  expect(result).toEqual({ status: 'succeeded', output: { enqueued: 1, skipped: 2, totalEligible: 3 } });
  expect(mocks.teamsById).toHaveBeenCalledExactlyOnceWith('id', teamIds);
  expect(mocks.pendingForTeamIds).toHaveBeenCalledExactlyOnceWith('team_id', teamIds);
  expect(mocks.pendingStatus).toHaveBeenCalledExactlyOnceWith('status', 'pending');
  expect(mocks.enqueueJobContinuation.mock.calls).toEqual([[claim, teamIds[0]], [claim, teamIds[2]]]);
  expect(mocks.enqueueJob).not.toHaveBeenCalled();
});

it('keeps empty results as success without a candidate lookup or continuation', async () => {
  mocks.teamsWithoutImage.mockResolvedValueOnce({ data: [], error: null });

  expect(await handleTeamImageBulkGenerate(makeJob(), context)).toEqual({
    status: 'succeeded', output: { enqueued: 0, message: 'no eligible teams' },
  });
  expect(mocks.teamsWithoutImage).toHaveBeenCalledExactlyOnceWith('image_url', null);
  expect(mocks.pendingForTeamIds).not.toHaveBeenCalled();
  expect(mocks.enqueueJobContinuation).not.toHaveBeenCalled();
});

it('fails visibly when the pending candidate read is denied, before any child is enqueued', async () => {
  mocks.pendingStatus.mockResolvedValueOnce({
    data: null, error: { code: '42501', message: 'synthetic private candidate detail' },
  });

  expect(await handleTeamImageBulkGenerate(makeJob(), context)).toEqual({
    status: 'failed', error: 'Failed to check pending team image candidates',
  });
  expect(mocks.enqueueJobContinuation).not.toHaveBeenCalled();
  expect(mocks.enqueueJob).not.toHaveBeenCalled();
});

it('reports fixed continuation failure and retains partial progress as numeric counts', async () => {
  mocks.enqueueJobContinuation.mockResolvedValueOnce({ id: 'fixture-child', status: 'pending' })
    .mockRejectedValueOnce({ code: '42501', message: 'synthetic private continuation detail' });

  expect(await handleTeamImageBulkGenerate(makeJob(), context)).toEqual(loggedFailure);
  expect(mocks.enqueueJobContinuation.mock.calls).toEqual([[claim, teamIds[0]], [claim, teamIds[1]]]);
  expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
    '[team-image-bulk-generate] continuation failed', { enqueued: 1, skipped: 0, totalEligible: 3 },
  );
  expect(mocks.enqueueJob).not.toHaveBeenCalled();
});

it('keeps credential unavailability retryable and hides details', async () => {
  mocks.enqueueJobContinuation.mockRejectedValueOnce(new CredentialUnavailableError());

  expect(await handleTeamImageBulkGenerate(makeJob(), context)).toEqual({
    ...loggedFailure, retryInMs: 60_000,
  });
  expect(mocks.enqueueJobContinuation).toHaveBeenCalledExactlyOnceWith(claim, teamIds[0]);
});

it('uses a fixed failure for a denied team read', async () => {
  mocks.teamsWithoutImage.mockResolvedValueOnce({
    data: null, error: { code: '42501', message: 'synthetic private team detail' },
  });

  expect(await handleTeamImageBulkGenerate(makeJob(), context)).toEqual({
    status: 'failed', error: 'Failed to load teams for image generation',
  });
  expect(mocks.pendingForTeamIds).not.toHaveBeenCalled();
});
