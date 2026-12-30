import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';
import { POST as runWorker } from '../../jobs/run-worker/route';

const request = () => new NextRequest('https://dashboard.invalid/api/admin/job-queue/health', { method: 'GET' })

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  from: vi.fn(),
  createServerClient: vi.fn(),
  serviceClient: vi.fn(),
  runJobs: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({ createServerClient: mocks.createServerClient }));
vi.mock('@/lib/jobs/supabase', () => ({ getServiceRoleSupabaseClient: mocks.serviceClient }));
vi.mock('@/lib/jobs/runner', () => ({ runJobs: mocks.runJobs }));

const recordedAt = '2026-01-01T00:00:00.000Z';
const fixtureJob = {
  id: 'fixture-job',
  task_type: 'fixture_task',
  status: 'running',
  created_at: recordedAt,
  updated_at: recordedAt,
  run_at: recordedAt,
  last_run_at: null,
  is_recurring: false,
  recurrence_interval_minutes: null,
  attempts: 1,
  max_attempts: 3,
  completed_at: null,
  last_error: null,
};
const fixtureRun = {
  id: 'fixture-run',
  started_at: recordedAt,
  completed_at: recordedAt,
  source: 'admin_manual',
  status: 'ok',
  processed: 1,
  succeeded: 1,
  failed: 0,
  message: null,
  error_message: null,
  results: null,
};
const fixtureSync = {
  started_at: recordedAt,
  completed_at: recordedAt,
  status: 'completed',
  competitors_synced: 1,
  competitors_failed: 0,
  error_message: null,
};

function installQueries({
  profile = { role: 'admin' },
  workerRuns = [fixtureRun],
  recentJobs = [fixtureJob],
  pendingJobs = [],
  syncRun = fixtureSync,
  deniedTable,
}: {
  profile?: { role: string } | null;
  workerRuns?: unknown[];
  recentJobs?: unknown[];
  pendingJobs?: unknown[];
  syncRun?: unknown;
  deniedTable?: string;
} = {}) {
  mocks.from.mockImplementation((table: string) => {
    let head = false;
    let state: string | undefined;
    function result() {
      if (table === deniedTable) {
        return { data: null, count: null, error: { code: '42501', message: 'fixture-private-error' } };
      }
      switch (table) {
        case 'profiles': return { data: profile, error: null };
        case 'job_queue':
          if (head) return { count: state === 'running' ? 1 : 0, error: null };
          return { data: state === 'pending' ? pendingJobs : recentJobs, error: null };
        case 'job_queue_settings':
          return { data: { processing_enabled: false, paused_reason: 'Fixture pause' }, error: null };
        case 'job_worker_runs': return { data: workerRuns, error: null };
        case 'game_platform_sync_runs': return { data: syncRun, error: null };
        default: throw new Error('Unexpected fixture table');
      }
    }
    const query = {
      select: vi.fn((_columns, options?: { head?: boolean }) => {
        head = options?.head ?? false;
        return query;
      }),
      eq: vi.fn((column, value: string) => {
        if (column === 'status') state = value;
        return query;
      }),
      order: vi.fn(() => query),
      limit: vi.fn(() => query),
      single: async () => result(),
      maybeSingle: async () => result(),
      then: (resolve: (value: ReturnType<typeof result>) => unknown) => Promise.resolve(result()).then(resolve),
    };
    return query;
  });
}

describe('admin queue health session', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-admin' } }, error: null });
    mocks.createServerClient.mockReturnValue({ auth: { getUser: mocks.getUser }, from: mocks.from });
    mocks.serviceClient.mockReturnValue({ from: mocks.from });
    installQueries();
  });

  it('reports the five-minute private worker schedule with the existing shape', async () => {
    const response = await GET(request(), {});
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: {
      vercelCron: { configured: true, endpoint: '/api/jobs/run', schedule: '*/5 * * * *' },
    }, error: null });
  });

  it('rejects an anonymous caller before any query', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    expect((await GET(request(), {})).status).toBe(401);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('rejects a coach after the profile check and before any queue query', async () => {
    installQueries({ profile: { role: 'coach' } });
    expect((await GET(request(), {})).status).toBe(401);
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith('profiles');
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('returns counts and run history using the admin session', async () => {
    const response = await GET(request(), {});
    const { data: body } = await response.json();

    expect(response.status).toBe(200);
    expect(body.queueCounts).toContainEqual({ status: 'running', count: 1 });
    expect(body.recentJobs).toEqual([fixtureJob]);
    expect(body.worker).toMatchObject({ processingEnabled: false, pausedReason: 'Fixture pause' });
    expect(body.workerRuns).toEqual([fixtureRun]);
    expect(body.gamePlatformSyncRun).toEqual(fixtureSync);
    expect(body.error).toBeNull();
    expect(mocks.createServerClient).toHaveBeenCalledOnce();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it.each(['job_queue', 'job_queue_settings', 'job_worker_runs', 'game_platform_sync_runs'])(
    'reports returned permission errors from %s as partial data without raw errors',
    async (deniedTable) => {
      installQueries({ deniedTable });
      const { data: body } = await (await GET(request(), {})).json();

      expect(body.error).toBe('Partial data loaded');
      expect(JSON.stringify(body)).not.toContain('fixture-private-error');
    },
  );

  it('returns the stored diagnostics to the verified admin', async () => {
    const failedJob = { ...fixtureJob, last_error: 'Fixture job failure' };
    const failedRun = {
      ...fixtureRun, status: 'error', message: 'Fixture worker message', error_message: 'Fixture worker error',
      results: [{ id: 'fixture-job', status: 'failed', attempts: 1, lastError: 'Fixture job failure', output: { count: 0 } }],
    };
    const failedSync = { ...fixtureSync, error_message: 'Fixture sync error' };
    installQueries({ recentJobs: [failedJob], workerRuns: [failedRun], syncRun: failedSync });

    const { data: body } = await (await GET(request(), {})).json();

    expect(body.recentJobs).toEqual([failedJob]);
    expect(body.worker.stuck.running).toEqual([expect.objectContaining(failedJob)]);
    expect(body.workerRuns).toEqual([failedRun]);
    expect(body.gamePlatformSyncRun).toEqual(failedSync);
  });

  it('takes the next run of a recurring job from run_at', async () => {
    const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
    const recurring = { ...fixtureJob, status: 'pending', is_recurring: true, recurrence_interval_minutes: 60 };
    const late = { ...recurring, id: 'late', run_at: minutesFromNow(-30), last_run_at: minutesFromNow(-10) };
    const waiting = { ...recurring, id: 'waiting', run_at: minutesFromNow(30), last_run_at: minutesFromNow(-180) };
    installQueries({ pendingJobs: [late, waiting] });

    const { data: body } = await (await GET(request(), {})).json();

    expect(body.worker.stuck.overdue).toEqual([{ ...late, nextRunAt: late.run_at, overdueMinutes: 30 }]);
  });

  it('preserves the separate verified admin entrance to the worker', async () => {
    const update = vi.fn(() => ({ eq: vi.fn() }));
    mocks.serviceClient.mockReturnValue({
      from: vi.fn(() => ({
        insert: () => ({ select: () => ({ single: async () => ({ data: { id: 'fixture-run' } }) }) }),
        update,
      })),
    });
    mocks.runJobs.mockResolvedValue({ status: 'paused', processed: 0 });

    const response = await runWorker(new NextRequest('https://dashboard.invalid/api/admin/jobs/run-worker', { method: 'POST' }), {});
    expect(await response.json()).toMatchObject({ data: { success: true, processed: 0 }, error: null });
    expect(mocks.runJobs).toHaveBeenCalledExactlyOnceWith({ limit: 5, force: false });
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith('profiles');
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ status: 'paused' }));
  });

  it('records a fixed worker failure without returning or storing its private diagnostic message', async () => {
    const update = vi.fn(() => ({ eq: vi.fn() }));
    mocks.serviceClient.mockReturnValue({
      from: vi.fn(() => ({
        insert: () => ({ select: () => ({ single: async () => ({ data: { id: 'fixture-run' } }) }) }),
        update,
      })),
    });
    mocks.runJobs.mockRejectedValue(new Error('Synthetic backend diagnostic'));

    const response = await runWorker(new NextRequest('https://dashboard.invalid/api/admin/jobs/run-worker', { method: 'POST' }), {});
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      data: null,
      error: { code: 'INTERNAL_ERROR', message: 'Failed to run worker' },
    });
    expect(update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      status: 'error',
      error_message: 'Failed to run worker',
    }));
  });
});
