import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runJobs } from './runner';
import { CredentialUnavailableError } from '@/lib/secrets/errors';
import { ScopedIdentityUnavailableError } from '@/lib/supabase/scoped-token';

const mocks = vi.hoisted(() => ({
  getClient: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn(),
  claimJobs: vi.fn(), loggerError: vi.fn(), handler: vi.fn(), markJobFailed: vi.fn(),
  createScopedServerClient: vi.fn(), markJobSucceeded: vi.fn(), pruneSucceededJob: vi.fn(), zohoHandler: vi.fn(), filloutHandler: vi.fn(),
}));

vi.mock('@sentry/nextjs', () => ({ captureMessage: vi.fn(), captureException: vi.fn() }));
vi.mock('@/lib/jobs/handlers', () => ({ getJobHandler: () => mocks.handler }));
vi.mock('@/lib/jobs/handlers/fillout-survey-enrichment', () => ({ handleClaimedFilloutSurveyEnrichment: mocks.filloutHandler }));
vi.mock('@/lib/jobs/handlers/zoho-agreement-completion', () => ({ handleClaimedZohoAgreementCompletion: mocks.zohoHandler }));
vi.mock('@/lib/jobs/queue', () => ({
  claimJobs: mocks.claimJobs,
  markJobFailed: mocks.markJobFailed,
  markJobSucceeded: mocks.markJobSucceeded,
  pruneSucceededJob: mocks.pruneSucceededJob,
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.createScopedServerClient }));
vi.mock('@/lib/jobs/supabase', () => ({ getServiceRoleSupabaseClient: mocks.getClient }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: mocks.loggerError } }));

const workerClient = { from: mocks.from, rpc: vi.fn() };
const handlerClient = {};
const unavailable = {
  status: 'paused',
  processed: 0,
  message: 'Job processing state is unavailable.',
};

describe('queue pause state', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    workerClient.rpc.mockReset();
    mocks.getClient.mockReturnValue(handlerClient);
    mocks.createScopedServerClient.mockResolvedValue(workerClient);
    mocks.from.mockReturnValue({ select: mocks.select });
    mocks.select.mockReturnValue({ eq: mocks.eq });
    mocks.eq.mockReturnValue({ maybeSingle: mocks.maybeSingle });
    mocks.maybeSingle.mockResolvedValue({ data: { processing_enabled: true, paused_reason: null }, error: null });
    mocks.claimJobs.mockResolvedValue([]);
  });

  it.each([
    {
      kind: 'returned read error',
      setReadResult: () => mocks.maybeSingle.mockResolvedValue({
        data: { processing_enabled: true, paused_reason: null },
        error: { name: 'PostgrestError', code: '08006', message: 'Private fixture detail' },
      }),
      log: ['Job queue pause state read failed', { errorName: 'PostgrestError', errorCode: '08006' }],
    },
    {
      kind: 'thrown read',
      setReadResult: () => mocks.maybeSingle.mockRejectedValue(new TypeError('Private fixture detail')),
      log: ['Job queue pause state read failed', { errorName: 'TypeError' }],
    },
    {
      kind: 'missing singleton',
      setReadResult: () => mocks.maybeSingle.mockResolvedValue({ data: null, error: null }),
      log: ['Job queue pause state row is missing'],
    },
    {
      kind: 'malformed state',
      setReadResult: () => mocks.maybeSingle.mockResolvedValue({
        data: { processing_enabled: 'private fixture value', paused_reason: null },
        error: null,
      }),
      log: ['Job queue pause state is malformed'],
    },
  ])('does not claim on $kind, even for an internal force call', async ({ setReadResult, log }) => {
    setReadResult();

    expect(await runJobs()).toEqual(unavailable);
    expect(await runJobs({ force: true })).toEqual(unavailable);
    expect(mocks.claimJobs).not.toHaveBeenCalled();
    expect(mocks.loggerError.mock.calls).toEqual([log, log]);
  });

  it('omits unrecognized names and codes from the settings read log', async () => {
    mocks.maybeSingle.mockRejectedValue({
      name: 'Private fixture name',
      code: 'Private fixture code',
      message: 'Private fixture detail',
    });

    expect(await runJobs()).toEqual(unavailable);
    expect(mocks.loggerError).toHaveBeenCalledExactlyOnceWith('Job queue pause state read failed', {
      errorName: 'Error',
    });
  });

  it('honors an explicit pause whatever options are passed', async () => {
    mocks.maybeSingle.mockResolvedValue({
      data: { processing_enabled: false, paused_reason: 'Private fixture pause reason' },
      error: null,
    });

    const paused = {
      status: 'paused',
      processed: 0,
      message: 'Job processing is paused by an administrator.',
    };
    expect(await runJobs()).toEqual(paused);
    expect(await runJobs({ limit: 1, force: true })).toEqual(paused);
    expect(await runJobs({ limit: 5, force: false })).toEqual(paused);
    expect(mocks.claimJobs).not.toHaveBeenCalled();
    expect(mocks.loggerError).not.toHaveBeenCalled();
  });

  it('surfaces a scoped pause read permission denial before a claim', async () => {
    mocks.maybeSingle.mockResolvedValueOnce({
      data: null,
      error: { name: 'PostgrestError', code: '42501', message: 'Private fixture detail' },
    });

    await expect(runJobs()).rejects.toMatchObject({
      message: 'Worker queue settings access denied',
      code: '42501',
    });
    expect(mocks.claimJobs).not.toHaveBeenCalled();
  });

  it('reads only the singleton projection and claims once when explicitly enabled', async () => {
    expect(await runJobs({ limit: 100 })).toEqual({ status: 'ok', processed: 0, message: 'no jobs available' });
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith('job_queue_settings');
    expect(mocks.select).toHaveBeenCalledExactlyOnceWith('processing_enabled, paused_reason');
    expect(mocks.eq).toHaveBeenCalledExactlyOnceWith('id', 1);
    expect(mocks.claimJobs).toHaveBeenCalledExactlyOnceWith({ limit: 10, client: workerClient });
    expect(mocks.createScopedServerClient).toHaveBeenCalledExactlyOnceWith('coach_app');
    expect(mocks.getClient).not.toHaveBeenCalled();
    expect(mocks.loggerError).not.toHaveBeenCalled();
  });

  it('records a retryable fixed failure for an unavailable Vault credential', async () => {
    const job = { id: 'fixture-job', taskType: 'game_platform_sync', status: 'pending', attempts: 1, lastError: null };
    mocks.claimJobs.mockResolvedValueOnce([job]);
    mocks.handler.mockRejectedValueOnce(new CredentialUnavailableError());
    mocks.markJobFailed.mockResolvedValueOnce(job);

    await runJobs();

    expect(mocks.markJobFailed).toHaveBeenCalledExactlyOnceWith({
      jobId: job.id, attempts: 1, error: 'Credential unavailable', retryInMs: 60_000, client: workerClient,
    });
  });

  it('keeps queue completion and prune on the scoped client while forwarding the same worker identity separately from handler data', async () => {
    const job = { id: 'fixture-job', taskType: 'game_platform_sync', status: 'running', attempts: 1, lastError: null };
    const output = { result: 'fixture' };
    mocks.claimJobs.mockResolvedValueOnce([job]);
    mocks.handler.mockResolvedValueOnce({ status: 'succeeded', output });
    mocks.markJobSucceeded.mockResolvedValueOnce({ ...job, status: 'succeeded' });

    expect(await runJobs()).toMatchObject({ status: 'ok', processed: 1, succeeded: 1 });
    expect(mocks.handler).toHaveBeenCalledExactlyOnceWith(job, expect.objectContaining({ supabase: handlerClient }));
    expect(mocks.handler.mock.calls[0]?.[1].workload).toBe(workerClient);
    expect(mocks.createScopedServerClient).toHaveBeenCalledExactlyOnceWith('coach_app');
    expect(mocks.markJobSucceeded).toHaveBeenCalledExactlyOnceWith({
      jobId: job.id, attempts: 1, output, client: workerClient,
    });
    expect(mocks.pruneSucceededJob).toHaveBeenCalledExactlyOnceWith(job.id, workerClient);
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith('job_queue_settings');
  });

  it.each(['profile_update', 'agreement_completed'])('processes a claimed %s job without the legacy client when already synced', async (source) => {
    const job = { id: 'fixture-job', taskType: 'game_platform_onboard_competitors', status: 'running',
      attempts: 3, payload: { source } };
    mocks.claimJobs.mockResolvedValueOnce([job]);
    workerClient.rpc.mockResolvedValueOnce({ data: { outcome: 'already_synced' }, error: null });
    mocks.markJobSucceeded.mockResolvedValueOnce({ ...job, status: 'succeeded' });

    await runJobs();

    expect(workerClient.rpc).toHaveBeenCalledExactlyOnceWith('read_profile_onboarding_job', {
      p_job_id: job.id, p_attempt: 3,
    });
    expect(mocks.getClient).not.toHaveBeenCalled();
    expect(mocks.handler).not.toHaveBeenCalled();
    expect(mocks.markJobSucceeded).toHaveBeenCalledExactlyOnceWith({
      jobId: job.id, attempts: 3, output: { processed: 1, synced: 0, skipped: 1, followUpFailed: 0 }, client: workerClient,
    });
  });

  it('runs a claimed Zoho completion using the scoped worker without opening a legacy client', async () => {
    const job = { id: 'fixture-job', taskType: 'zoho_complete_agreement', status: 'running', attempts: 2 };
    const output = { completed: 1, skipped: 0 };
    mocks.claimJobs.mockResolvedValueOnce([job]);
    mocks.zohoHandler.mockResolvedValueOnce({ status: 'succeeded', output });
    mocks.markJobSucceeded.mockResolvedValueOnce({ ...job, status: 'succeeded' });

    await runJobs();

    expect(mocks.zohoHandler).toHaveBeenCalledExactlyOnceWith(job, workerClient);
    expect(mocks.getClient).not.toHaveBeenCalled();
    expect(mocks.handler).not.toHaveBeenCalled();
    expect(mocks.markJobSucceeded).toHaveBeenCalledExactlyOnceWith({
      jobId: job.id, attempts: 2, output, client: workerClient,
    });
  });

  it('runs a claimed Fillout enrichment without opening a legacy client', async () => {
    const job = { id: 'fixture-job', taskType: 'fillout_enrich_survey', status: 'running', attempts: 2 };
    const output = { enriched: 1, skipped: 0 };
    mocks.claimJobs.mockResolvedValueOnce([job]);
    mocks.filloutHandler.mockResolvedValueOnce({ status: 'succeeded', output });
    mocks.markJobSucceeded.mockResolvedValueOnce({ ...job, status: 'succeeded' });

    await runJobs();

    expect(mocks.filloutHandler).toHaveBeenCalledExactlyOnceWith(job, workerClient);
    expect(mocks.getClient).not.toHaveBeenCalled();
    expect(mocks.handler).not.toHaveBeenCalled();
    expect(mocks.markJobSucceeded).toHaveBeenCalledExactlyOnceWith({
      jobId: job.id, attempts: 2, output, client: workerClient,
    });
  });

  it('records a fixed job failure and omits success when the handler workload is denied', async () => {
    const job = { id: 'fixture-job', taskType: 'game_platform_sync', status: 'running', attempts: 1 };
    mocks.claimJobs.mockResolvedValueOnce([job]);
    mocks.handler.mockRejectedValueOnce(Object.assign(new Error('private database detail'), { code: '42501' }));
    mocks.markJobFailed.mockResolvedValueOnce({ ...job, status: 'failed', lastError: 'Job handler failed' });

    const result = await runJobs();

    expect(result).toMatchObject({ status: 'ok', processed: 1, succeeded: 0, failed: 1 });
    expect(mocks.markJobFailed).toHaveBeenCalledExactlyOnceWith({
      jobId: job.id, attempts: 1, error: 'Job handler failed', client: workerClient,
    });
    expect(mocks.markJobSucceeded).not.toHaveBeenCalled();
    expect(mocks.pruneSucceededJob).not.toHaveBeenCalled();
  });

  it('surfaces prune permission denial without marking a completed job as failed', async () => {
    const job = { id: 'fixture-job', taskType: 'game_platform_sync', status: 'running', attempts: 1, lastError: null };
    const error = Object.assign(new Error('Failed to prune completed job'), { code: '42501' });
    mocks.claimJobs.mockResolvedValueOnce([job]);
    mocks.handler.mockResolvedValueOnce({ status: 'succeeded' });
    mocks.markJobSucceeded.mockResolvedValueOnce({ ...job, status: 'succeeded' });
    mocks.pruneSucceededJob.mockRejectedValueOnce(error);

    await expect(runJobs()).rejects.toBe(error);
    expect(mocks.markJobFailed).not.toHaveBeenCalled();
  });

  it('fails before the pause read and claim when workload identity is unavailable', async () => {
    const error = new ScopedIdentityUnavailableError();
    mocks.createScopedServerClient.mockRejectedValueOnce(error);

    await expect(runJobs()).rejects.toBe(error);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.claimJobs).not.toHaveBeenCalled();
    expect(mocks.getClient).not.toHaveBeenCalled();
  });
});
