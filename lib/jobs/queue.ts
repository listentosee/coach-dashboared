import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { createScopedServerClient } from '@/lib/supabase/scoped-server';
import type { JobRecord, JobStatus, JobTaskType } from './types';

export type RosterQueueActor = { id: string; coachId: string; isAdmin: boolean };

type RosterEnqueueRequest =
  | { taskType: 'game_platform_onboard_competitors'; competitorIds: string[]; bulk?: boolean }
  | { taskType: 'game_platform_onboard_coaches'; teamId: string };

type AdminEnqueueRequest =
  | { taskType: 'game_platform_sync'; coachId: string | null; dryRun: boolean }
  | { taskType: 'game_platform_totals_sweep'; coachId: string | null; dryRun: boolean; batchSize: number; forceAll: boolean }
  | { taskType: 'team_image_bulk_generate' }
  | { taskType: 'competitor_announcement_dispatch'; campaignId: string };

const jobEnqueueReceipt = z.object({
  id: z.string().uuid(),
  status: z.enum(['pending', 'running']),
}).strict();

export type JobEnqueueReceipt = z.infer<typeof jobEnqueueReceipt>;

interface ClaimOptions {
  limit?: number;
  client: SupabaseClient<any, any, any>;
}

interface MarkSuccessOptions {
  jobId: string;
  attempts: number;
  output?: unknown;
  client: SupabaseClient<any, any, any>;
}

interface MarkFailureOptions {
  jobId: string;
  attempts: number;
  error: string;
  retryInMs?: number;
  client: SupabaseClient<any, any, any>;
}

type JobRow = {
  id: string;
  task_type: JobTaskType;
  payload: unknown;
  status: JobStatus;
  run_at: string;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  output: unknown;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
};

function toJobRecord(row: JobRow): JobRecord {
  return {
    id: row.id,
    taskType: row.task_type,
    payload: (row.payload ?? {}) as any,
    status: row.status,
    runAt: new Date(row.run_at),
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    lastError: row.last_error,
    output: row.output,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
    completedAt: row.completed_at ? new Date(row.completed_at) : null,
  };
}

function requireEnqueueReceipt(data: unknown, error: { code: string } | null): JobEnqueueReceipt {
  const receipt = jobEnqueueReceipt.safeParse(data);
  if (error || !receipt.success) {
    throw Object.assign(new Error('Failed to enqueue job'), { code: error?.code });
  }
  return receipt.data;
}

// Callers supply actor and scope only after the verified roster check.
export async function enqueueRosterJob(
  actor: RosterQueueActor,
  request: RosterEnqueueRequest,
): Promise<JobEnqueueReceipt> {
  const scoped = actor.isAdmin
    ? await createScopedServerClient('coach_admin')
    : await createScopedServerClient('coach_app');
  const isCompetitor = request.taskType === 'game_platform_onboard_competitors';
  const { data, error } = await scoped.rpc('job_enqueue_roster', {
    p_actor: actor.id,
    p_coach_context: actor.coachId,
    p_team_id: isCompetitor ? null : request.teamId,
    p_competitor_ids: isCompetitor ? request.competitorIds : null,
    p_bulk: isCompetitor ? request.bulk ?? false : false,
  });
  return requireEnqueueReceipt(data, error);
}

// The request task is selected by the admin entry point, using its verified actor.
export async function enqueueAdminJob(actorId: string, request: AdminEnqueueRequest): Promise<JobEnqueueReceipt> {
  const scoped = await createScopedServerClient('coach_admin');
  const { data, error } = await scoped.rpc('job_enqueue_admin', {
    p_actor: actorId,
    p_task: request.taskType,
    p_coach_id: 'coachId' in request ? request.coachId : null,
    p_dry_run: 'dryRun' in request ? request.dryRun : null,
    p_batch_size: 'batchSize' in request ? request.batchSize : null,
    p_force_all: 'forceAll' in request ? request.forceAll : null,
    p_campaign_id: 'campaignId' in request ? request.campaignId : null,
  });
  return requireEnqueueReceipt(data, error);
}

export async function enqueueMessageAlert(actorId: string, messageId: string): Promise<JobEnqueueReceipt> {
  const scoped = await createScopedServerClient('coach_app');
  const { data, error } = await scoped.rpc('job_enqueue_alert', {
    p_actor: actorId,
    p_message_id: messageId,
  });
  return requireEnqueueReceipt(data, error);
}

export async function enqueueJobContinuation(
  parent: Pick<JobRecord, 'id' | 'attempts'>,
  targetId: string,
): Promise<JobEnqueueReceipt | null> {
  const scoped = await createScopedServerClient('coach_app');
  const { data, error } = await scoped.rpc('job_enqueue_child', {
    p_parent_id: parent.id,
    p_parent_attempt: parent.attempts,
    p_target_id: targetId,
  });
  if (!error && data === null) return null;
  return requireEnqueueReceipt(data, error);
}

export async function claimJobs(options: ClaimOptions): Promise<JobRecord[]> {
  const { limit = 1, client } = options;
  const { data, error } = await client.rpc('job_worker_claim', {
    p_limit: limit,
  });

  if (error) {
    throw Object.assign(new Error('Failed to claim jobs'), { code: error.code });
  }

  if (!data) return [];

  return (Array.isArray(data) ? data : [data]).map(toJobRecord);
}

export async function markJobSucceeded(options: MarkSuccessOptions): Promise<JobRecord> {
  const { jobId, attempts, output, client } = options;
  const { data, error } = await client.rpc('job_worker_succeed', {
    p_job_id: jobId,
    p_attempts: attempts,
    p_output: output ?? null,
  });

  if (error || !data) {
    throw Object.assign(new Error('Failed to mark job as succeeded'), { code: error?.code });
  }

  return toJobRecord(data);
}

export async function markJobFailed(options: MarkFailureOptions): Promise<JobRecord> {
  const { jobId, attempts, error: message, retryInMs, client } = options;
  const { data, error } = await client.rpc('job_worker_fail', {
    p_job_id: jobId,
    p_attempts: attempts,
    p_error: message,
    p_retry_in_ms: retryInMs ?? null,
  });

  if (error || !data) {
    throw Object.assign(new Error('Failed to mark job as failed'), { code: error?.code });
  }

  return toJobRecord(data);
}

export async function pruneSucceededJob(jobId: string, client: SupabaseClient<any, any, any>): Promise<void> {
  const { error } = await client.rpc('job_worker_prune_succeeded', { p_job_id: jobId });
  if (error) throw Object.assign(new Error('Failed to prune completed job'), { code: error.code });
}
