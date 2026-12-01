#!/usr/bin/env tsx
import dotenv from 'dotenv';
import { getServiceRoleSupabaseClient } from '../lib/supabase/server';

const STALE_AFTER_MS = 30 * 60 * 1000;
const BATCH_SIZE = 100;

async function cleanupStuckJobs() {
  dotenv.config();
  const supabase = getServiceRoleSupabaseClient();
  const now = new Date();
  const cutoff = new Date(now.getTime() - STALE_AFTER_MS).toISOString();
  const dispositions = [
    { recurring: true, status: 'pending', updates: { status: 'pending', completed_at: null } },
    {
      recurring: false,
      status: 'failed',
      updates: {
        status: 'failed',
        last_error: 'Stale running one-time job marked failed by the cleanup script',
        completed_at: now.toISOString(),
      },
    },
  ];

  for (const { recurring, status, updates } of dispositions) {
    const totalsByType = new Map<string, number>();
    let lastId: string | undefined;

    for (;;) {
      let query = supabase.from('job_queue').select('id')
        .eq('status', 'running')
        .eq('is_recurring', recurring)
        .lt('updated_at', cutoff)
        .order('id')
        .limit(BATCH_SIZE);
      if (lastId) query = query.gt('id', lastId);

      const { data: jobs, error: queryError } = await query;
      if (queryError) throw new Error(`Could not read stale jobs for disposition ${status}`);
      if (!jobs?.length) break;
      lastId = jobs[jobs.length - 1].id;

      const { data: updatedJobs, error: updateError } = await supabase.from('job_queue')
        .update(updates)
        .in('id', jobs.map(job => job.id))
        .eq('status', 'running')
        .eq('is_recurring', recurring)
        .lt('updated_at', cutoff)
        .select('task_type');
      if (updateError) throw new Error(`Could not update stale jobs to ${status}`);

      for (const { task_type } of updatedJobs ?? []) {
        totalsByType.set(task_type, (totalsByType.get(task_type) ?? 0) + 1);
      }
    }

    console.log(`Stale jobs moved to ${status}:`);
    if (totalsByType.size === 0) console.log('  None');
    for (const [taskType, total] of totalsByType) console.log(`  ${taskType}: ${total}`);
  }
}

cleanupStuckJobs().catch(error => {
  console.error(error instanceof Error ? error.message : 'Could not clean up stale jobs');
  process.exitCode = 1;
});
