import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runJobs } from './runner';
import { CredentialUnavailableError } from '@/lib/secrets/errors';

const mocks = vi.hoisted(() => ({
  getClient: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn(),
  claimJobs: vi.fn(), loggerError: vi.fn(), handler: vi.fn(), markJobFailed: vi.fn(),
  getJobHandler: vi.fn(), markJobSucceeded: vi.fn(), captureException: vi.fn(),
}));

vi.mock('@sentry/nextjs', () => ({ captureMessage: vi.fn(), captureException: mocks.captureException }));
vi.mock('@/lib/jobs/handlers', () => ({ getJobHandler: mocks.getJobHandler }));
vi.mock('@/lib/jobs/queue', () => ({
  claimJobs: mocks.claimJobs,
  markJobFailed: mocks.markJobFailed,
  markJobSucceeded: mocks.markJobSucceeded,
}));
vi.mock('@/lib/jobs/supabase', () => ({ getServiceRoleSupabaseClient: mocks.getClient }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: mocks.loggerError } }));

const workerClient = { from: mocks.from };
const unavailable = {
  status: 'paused',
  processed: 0,
  message: 'Job processing state is unavailable.',
};

describe('queue pause state', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getClient.mockReturnValue(workerClient);
    mocks.from.mockReturnValue({ select: mocks.select });
    mocks.select.mockReturnValue({ eq: mocks.eq });
    mocks.eq.mockReturnValue({ maybeSingle: mocks.maybeSingle });
    mocks.maybeSingle.mockResolvedValue({ data: { processing_enabled: true, paused_reason: null }, error: null });
    mocks.claimJobs.mockResolvedValue([]);
    mocks.getJobHandler.mockReturnValue(mocks.handler);
  });

  it.each([
    {
      kind: 'returned read error',
      setReadResult: () => mocks.maybeSingle.mockResolvedValue({
        data: { processing_enabled: true, paused_reason: null },
        error: { name: 'PostgrestError', code: '42501', message: 'Private fixture detail' },
      }),
      log: ['Job queue pause state read failed', { errorName: 'PostgrestError', errorCode: '42501' }],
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

  it('reads only the singleton projection and claims once when explicitly enabled', async () => {
    expect(await runJobs({ limit: 100 })).toEqual({ status: 'ok', processed: 0, message: 'no jobs available' });
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith('job_queue_settings');
    expect(mocks.select).toHaveBeenCalledExactlyOnceWith('processing_enabled, paused_reason');
    expect(mocks.eq).toHaveBeenCalledExactlyOnceWith('id', 1);
    expect(mocks.claimJobs).toHaveBeenCalledExactlyOnceWith({ limit: 10, client: workerClient });
    expect(mocks.loggerError).not.toHaveBeenCalled();
  });

  it('records a retryable fixed failure for an unavailable Vault credential', async () => {
    const job = { id: 'fixture-job', taskType: 'game_platform_sync', status: 'pending', attempts: 1, lastError: null };
    mocks.claimJobs.mockResolvedValueOnce([job]);
    mocks.handler.mockRejectedValueOnce(new CredentialUnavailableError());
    mocks.markJobFailed.mockResolvedValueOnce(job);

    await runJobs();

    expect(mocks.markJobFailed).toHaveBeenCalledExactlyOnceWith({
      jobId: job.id, error: 'Credential unavailable', retryInMs: 60_000, client: workerClient,
    });
  });

  it('marks a job of an unknown type failed and still runs the next job', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const record = { attempts: 1, maxAttempts: 5, isRecurring: false };
    mocks.claimJobs.mockResolvedValue([
      { ...record, id: 'old', taskType: 'game_platform_onboard_coaches' },
      { ...record, id: 'next', taskType: 'coach_alert_digest', isRecurring: true },
    ]);
    mocks.getJobHandler.mockImplementation((type: string) => {
      if (type === 'game_platform_onboard_coaches') throw new Error('No job handler registered');
      return mocks.handler;
    });
    mocks.markJobFailed.mockResolvedValue({ id: 'old', status: 'failed', attempts: 1, lastError: 'fixture' });
    mocks.markJobSucceeded.mockResolvedValue({ id: 'next', status: 'pending', attempts: 1, lastError: null });

    const result = await runJobs();

    expect(result).toEqual({
      status: 'ok',
      processed: 2,
      succeeded: 1,
      failed: 1,
      results: [
        { id: 'old', status: 'failed', attempts: 1, lastError: 'fixture' },
        { id: 'next', status: 'pending', attempts: 1, lastError: null },
      ],
    });
    expect(mocks.markJobFailed).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ jobId: 'old', retryInMs: undefined }),
    );
    expect(mocks.handler).toHaveBeenCalledOnce();
    expect(mocks.markJobSucceeded).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ jobId: 'next' }));
    error.mockRestore();
  });
});
