import fs from 'fs';
import path from 'path';
import { redirect } from 'next/navigation';
import { createServerClient } from '@/lib/supabase/server';
import { JobPlaybookDialog } from '@/components/dashboard/admin/job-playbook-dialog';
import { JobProcessingToggle } from '@/components/dashboard/admin/job-processing-toggle';
import { JobHealthDialog } from '@/components/dashboard/admin/job-health-dialog';
import { QuickSyncActions } from '@/components/dashboard/admin/quick-sync-actions';
import { RunWorkerButton } from '@/components/dashboard/admin/run-worker-button';
import { RefreshQueueButton } from '@/components/dashboard/admin/refresh-queue-button';
import { CreateJobDialog } from '@/components/dashboard/admin/create-job-dialog';
import { JobQueueTable, type JobQueueRow } from '@/components/dashboard/admin/job-queue-table';

interface SearchParams {
  status?: string;
}

const STATUS_LABELS: Record<string, string> = {
  all: 'All',
  pending: 'Pending',
  running: 'Running',
  succeeded: 'Succeeded',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

export const dynamic = 'force-dynamic';

function loadQuickStart(): string {
  return fs.readFileSync(path.join(process.cwd(), 'docs', 'cron-jobs', 'ADMIN-QUICK-START.md'), 'utf8');
}

export default async function JobQueuePage({ searchParams }: { searchParams?: SearchParams }) {
  const supabase = createServerClient();

  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user) {
    redirect('/auth/login');
  }

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();

  if (profileError || profile?.role !== 'admin') {
    redirect('/dashboard');
  }

  const statusValues = Object.keys(STATUS_LABELS);
  const requestedStatus = searchParams?.status;
  const statusFilter = requestedStatus && statusValues.includes(requestedStatus)
    ? requestedStatus
    : 'all';

  const { data: jobs } = await supabase
    .from('job_queue')
    .select('id, task_type, payload, status, run_at, attempts, max_attempts, last_error, output, created_at, updated_at, completed_at, is_recurring, recurrence_interval_minutes, expires_at, last_run_at')
    .order('created_at', { ascending: false })
    .limit(500);
  const { count: totalJobs } = await supabase.from('job_queue').select('id', { count: 'exact', head: true });
  const { data: settings } = await supabase
    .from('job_queue_settings')
    .select('processing_enabled, paused_reason, updated_at')
    .eq('id', 1)
    .single();
  const quickStartContent = loadQuickStart();

  return (
    <div className="container mx-auto py-4 px-4">
      {/* Compressed Header */}
      <div className="mb-3 flex items-center justify-between gap-4">
        <div className="flex-1 min-w-0">
          <h1 className="text-2xl font-bold text-foreground">Job Queue</h1>
          <p className="text-sm text-muted-foreground">
            Monitor background sync jobs and run manual actions when needed.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          <JobPlaybookDialog content={quickStartContent} totalJobs={totalJobs ?? 0} variant="default" />
          <JobHealthDialog variant="default" />
        </div>
      </div>

      {/* Quick Sync Actions */}
      <QuickSyncActions className="mb-4" />

      {/* Processing Toggle - Right above status boxes */}
      <div className="mb-3 flex items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <JobProcessingToggle
            enabled={settings?.processing_enabled ?? true}
            pausedReason={settings?.paused_reason ?? undefined}
          />
          <RunWorkerButton />
          <CreateJobDialog />
          <RefreshQueueButton />
        </div>
        <p className="text-xs text-muted-foreground flex-shrink-0">Total jobs: {totalJobs ?? 0}</p>
      </div>

      <JobQueueTable
        jobs={(jobs ?? []) as JobQueueRow[]}
        initialStatus={statusFilter}
      />

    </div>
  );
}
