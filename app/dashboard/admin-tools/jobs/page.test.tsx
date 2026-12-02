import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import JobQueuePage from './page';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), from: vi.fn(), profile: vi.fn(), createServerClient: vi.fn(),
  serviceClient: vi.fn(), redirect: vi.fn(), jobTable: vi.fn(), processingToggle: vi.fn(),
  selectQueue: vi.fn(), playbook: vi.fn(),
}));

vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: mocks.createServerClient }));
vi.mock('@/lib/jobs/supabase', () => ({ getServiceRoleSupabaseClient: mocks.serviceClient }));
vi.mock('@/components/dashboard/admin/job-playbook-dialog', () => ({
  JobPlaybookDialog: (props: unknown) => {
    mocks.playbook(props);
    return null;
  },
}));
vi.mock('@/components/dashboard/admin/job-health-dialog', () => ({ JobHealthDialog: () => null }));
vi.mock('@/components/dashboard/admin/quick-sync-actions', () => ({ QuickSyncActions: () => null }));
vi.mock('@/components/dashboard/admin/run-worker-button', () => ({ RunWorkerButton: () => null }));
vi.mock('@/components/dashboard/admin/refresh-queue-button', () => ({ RefreshQueueButton: () => null }));
vi.mock('@/components/dashboard/admin/create-job-dialog', () => ({ CreateJobDialog: () => null }));
vi.mock('@/components/dashboard/admin/job-queue-table', () => ({
  JobQueueTable: (props: unknown) => {
    mocks.jobTable(props);
    return null;
  },
}));
vi.mock('@/components/dashboard/admin/job-processing-toggle', () => ({
  JobProcessingToggle: (props: unknown) => {
    mocks.processingToggle(props);
    return null;
  },
}));

const fixtureJob = {
  id: 'fixture-job',
  task_type: 'fixture_task',
  status: 'failed',
  payload: { roles: ['coach'], detail: 'Fixture input' },
  last_error: 'Fixture job failure',
  output: { processed: 1 },
};

describe('jobs dashboard session', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('React', React);
    mocks.redirect.mockImplementation((path) => { throw new Error(`Redirect: ${path}`); });
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-admin' } }, error: null });
    mocks.profile.mockResolvedValue({ data: { role: 'admin' }, error: null });
    mocks.from.mockImplementation((table) => {
      if (table === 'profiles') return { select: () => ({ eq: () => ({ single: mocks.profile }) }) };
      if (table === 'job_queue_settings') {
        return { select: () => ({
          eq: () => ({
            single: async () => ({ data: { processing_enabled: false, paused_reason: 'Fixture pause' }, error: null }),
            maybeSingle: async () => ({ data: { processing_enabled: false, paused_reason: 'Fixture pause' }, error: null }),
          }),
        }) };
      }
      if (table === 'job_queue') {
        return { select: mocks.selectQueue };
      }
      throw new Error('Unexpected fixture table');
    });
    mocks.selectQueue.mockImplementation((_columns: string, options?: { head?: boolean }) => options?.head
      ? Promise.resolve({ count: 1, error: null })
      : { order: () => ({ limit: async () => ({ data: [fixtureJob], error: null }) }) });
    mocks.createServerClient.mockReturnValue({ auth: { getUser: mocks.getUser }, from: mocks.from });
    mocks.serviceClient.mockReturnValue({ from: mocks.from });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('redirects an anonymous user before any query', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    await expect(JobQueuePage({})).rejects.toThrow('Redirect: /auth/login');
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('redirects a coach before any queue query', async () => {
    mocks.profile.mockResolvedValue({ data: { role: 'coach' }, error: null });
    await expect(JobQueuePage({})).rejects.toThrow('Redirect: /dashboard');
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith('profiles');
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('renders jobs and pause state using the verified admin session', async () => {
    const markup = renderToStaticMarkup(await JobQueuePage({ searchParams: { status: 'failed' } }));

    expect(markup).toContain('Total jobs: 1');
    expect(mocks.jobTable).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      initialStatus: 'failed',
      jobs: [expect.objectContaining({ id: 'fixture-job', status: 'failed' })],
    }));
    expect(mocks.processingToggle).toHaveBeenCalledExactlyOnceWith({ enabled: false, pausedReason: 'Fixture pause' });
    expect(mocks.createServerClient).toHaveBeenCalledOnce();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('shows admin help for the current Vercel schedule and recurring queue jobs', async () => {
    renderToStaticMarkup(await JobQueuePage({}));

    expect(mocks.playbook).toHaveBeenCalledOnce();
    const { content, totalJobs } = mocks.playbook.mock.calls[0][0];
    expect(totalJobs).toBe(1);
    expect(content).toContain('Vercel Cron');
    expect(content).toContain('every five minutes');
    expect(content).toContain('Recurring Job');
    expect(content).toContain('Run Worker Now');
    expect(content).toContain('Job Queue Off');
    expect(content).toContain('Job health');
    expect(content).not.toMatch(/Supabase SQL Editor|Schedule Templates|JOB_QUEUE_RUNNER_SECRET/);
  });

  it('selects and passes stored diagnostics, payload, and output to the admin job table', async () => {
    renderToStaticMarkup(await JobQueuePage({}));

    const projection = mocks.selectQueue.mock.calls[0][0].split(', ');
    expect(projection).toEqual(expect.arrayContaining(['payload', 'last_error', 'output']));
    expect(projection).not.toContain('*');
    expect(mocks.jobTable).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      jobs: [fixtureJob],
    }));
  });
});
