import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { handleClaimedFilloutSurveyEnrichment } from './fillout-survey-enrichment';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({ readCredential: vi.fn(), rpc: vi.fn(), fetch: vi.fn() }));
vi.mock('@/lib/secrets', () => ({ readCredential: mocks.readCredential }));

const job = { id: 'fixture-job', attempts: 2 };
const submissionId = '7bc207ca-a921-4dc0-8bc9-4f52f191404f';
const hiddenClaim = 'a'.repeat(48);
const fetchReceipt = { outcome: 'ready', audience: 'competitor', submissionId };
const run = () => handleClaimedFilloutSurveyEnrichment(job, { rpc: mocks.rpc });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', mocks.fetch);
  mocks.rpc.mockResolvedValueOnce({ data: fetchReceipt, error: null });
  mocks.rpc.mockResolvedValueOnce({ data: 'completed', error: null });
  mocks.readCredential.mockResolvedValue('fixture-worker-key');
});
afterEach(() => vi.unstubAllGlobals());

it('fetches the configured form and completes only the same job and attempt with the answer projection', async () => {
  const question = { id: 'q1', name: 'Question', type: 'LongAnswer', value: 'Answer' };
  mocks.fetch.mockResolvedValue(Response.json({ submission: {
    submissionId,
    questions: [{ name: 'claim_token', value: hiddenClaim }, question],
    urlParameters: [{ name: 'claim_token', value: 'private' }],
    lastUpdatedAt: '2026-12-02T18:00:00Z',
  } }));
  expect(await run()).toEqual({ status: 'succeeded', output: { enriched: 1, skipped: 0 } });
  expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('filloutEnrichment', 'coach_app');
  expect(mocks.fetch).toHaveBeenCalledExactlyOnceWith(
    'https://api.fillout.com/v1/api/forms/ca1hRrHGijus/submissions/' + submissionId,
    expect.objectContaining({ redirect: 'error', signal: expect.any(AbortSignal) }),
  );
  expect(mocks.rpc.mock.calls).toEqual([
    ['begin_fillout_survey_enrichment', { p_job_id: job.id, p_attempt: 2 }],
    ['complete_fillout_survey_enrichment', {
      p_job_id: job.id, p_attempt: 2, p_submission_time: null,
      p_last_updated_at: '2026-12-02T18:00:00.000Z', p_questions: [question], p_claim_token: hiddenClaim,
    }],
  ]);
});

it('skips a superseded job before obtaining a provider credential', async () => {
  mocks.rpc.mockReset().mockResolvedValueOnce({ data: { outcome: 'skipped' }, error: null });
  expect(await run()).toEqual({ status: 'succeeded', output: { enriched: 0, skipped: 1 } });
  expect(mocks.readCredential).not.toHaveBeenCalled();
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it('retries a private provider failure using a fixed error and never calls completion', async () => {
  mocks.fetch.mockRejectedValue(new Error('private provider detail'));
  expect(await run()).toEqual({ status: 'failed', error: 'Fillout survey enrichment failed', retryInMs: 60_000 });
  expect(mocks.rpc).toHaveBeenCalledOnce();
});

it('rejects a different provider submission and over-limit response bodies', async () => {
  mocks.fetch.mockResolvedValueOnce(Response.json({ submission: { submissionId: 'foreign', questions: [] } }));
  expect(await run()).toMatchObject({ status: 'failed' });
  expect(mocks.rpc).toHaveBeenCalledOnce();

  mocks.rpc.mockReset().mockResolvedValueOnce({ data: fetchReceipt, error: null });
  mocks.fetch.mockResolvedValueOnce(Response.json({ padding: 'x'.repeat(256 * 1024) }));
  expect(await run()).toMatchObject({ status: 'failed' });
  expect(mocks.rpc).toHaveBeenCalledOnce();
});
