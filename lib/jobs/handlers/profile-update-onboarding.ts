import 'server-only';

import { z } from 'zod';
import { readCredential } from '@/lib/secrets';
import { CredentialUnavailableError } from '@/lib/secrets/errors';
import { GamePlatformClient, type CreateUserPayload } from '@/lib/integrations/game-platform/client';
import {
  buildCoachCreatePayload,
  buildPreferredUsername,
  isDryRunOverride,
  normalizeSyncStatus,
} from '@/lib/integrations/game-platform/service';
import type { JobContext, JobRecord, JobResult } from '@/lib/jobs/types';

const nullableText = z.string().nullable();
const claimRead = z.union([
  z.object({ outcome: z.enum(['already_synced', 'requires_profile']) }).strict(),
  z.object({
    outcome: z.literal('ready'),
    competitor: z.object({
      id: z.string().uuid(),
      first_name: z.string(), last_name: z.string(),
      email_school: nullableText, email_personal: nullableText,
      grade: nullableText, division: nullableText,
      syned_school_id: z.string(), syned_region_id: z.string(),
    }).strict(),
    coachBinding: nullableText,
    coach: z.object({
      id: z.string().uuid(), first_name: nullableText, last_name: nullableText, full_name: nullableText,
      email: nullableText, school_name: nullableText, division: nullableText,
    }).strict().nullable(),
  }).strict(),
]);

const fixedFailure = { status: 'failed', error: 'Profile Game Platform onboarding failed', retryInMs: 60_000 } as const;
const counts = (synced: number, skipped: number, followUpFailed = 0): JobResult => ({
  status: 'succeeded',
  output: { processed: 1, synced, skipped, followUpFailed },
});

async function getOrCreateUser(client: GamePlatformClient, payload: CreateUserPayload) {
  const subject = payload.syned_user_id;
  if (!subject) throw new Error('Missing Game Platform subject');
  try {
    return await client.getUser({ syned_user_id: subject });
  } catch (error) {
    if (typeof error !== 'object' || error === null || !('status' in error) || error.status !== 404) throw error;
    return client.createUser(payload);
  }
}

function confirmedIdentity(
  result: { syned_user_id: string; metactf_user_id: number; metactf_username?: string; metactf_user_status?: string },
  subject: string,
) {
  if (result.syned_user_id !== subject || !Number.isInteger(result.metactf_user_id)
    || result.metactf_user_id < 1 || result.metactf_user_id > 2_147_483_647) {
    throw new Error('Game Platform identity was not confirmed');
  }
  return {
    p_provider_id: result.metactf_user_id,
    p_username: result.metactf_username ?? null,
    p_status: normalizeSyncStatus(result.metactf_user_status),
  };
}

export async function handleClaimedProfileUpdateOnboarding(
  job: Pick<JobRecord, 'id' | 'attempts'>,
  workload: NonNullable<JobContext['workload']>,
  runFollowUp: (input: { competitorId: string; client: GamePlatformClient }) => Promise<number>,
): Promise<JobResult> {
  let admitted = false;
  let reason = 'provider_failed';
  let followUp: { competitorId: string; client: GamePlatformClient };

  try {
    const read = await workload.rpc('read_profile_onboarding_job', {
      p_job_id: job.id, p_attempt: job.attempts,
    });
    const receipt = claimRead.safeParse(read.data);
    if (read.error || !receipt.success) return fixedFailure;
    if (receipt.data.outcome !== 'ready' || isDryRunOverride()) return counts(0, 1);
    const { competitor, coachBinding, coach } = receipt.data;
    admitted = true;

    const email = competitor.email_personal || competitor.email_school;
    if (!email) {
      reason = 'missing_email';
      throw new Error('Missing onboarding email');
    }

    const token = await readCredential('gamePlatformApi', 'coach_app');
    const client = new GamePlatformClient({ token });
    let coachSubject = coachBinding;
    if (!coachSubject) {
      reason = 'coach_unavailable';
      if (!coach) throw new Error('Missing scoped coach profile');
      const remote = await getOrCreateUser(client, buildCoachCreatePayload(coach));
      const binding = confirmedIdentity(remote, coach.id);
      const saved = await workload.rpc('record_profile_onboarding_coach', {
        p_job_id: job.id, p_attempt: job.attempts, p_provider_id: binding.p_provider_id,
        p_username: binding.p_username, p_status: binding.p_status,
      });
      if (saved.error || saved.data !== true || !['approved', 'user_created'].includes(binding.p_status)) {
        throw new Error('Game Platform coach is unavailable');
      }
      coachSubject = coach.id;
    }

    reason = 'provider_failed';
    const remote = await getOrCreateUser(client, {
      first_name: competitor.first_name,
      last_name: competitor.last_name,
      email,
      preferred_username: buildPreferredUsername(competitor),
      role: 'user',
      syned_school_id: competitor.syned_school_id,
      syned_region_id: competitor.syned_region_id,
      syned_coach_user_id: coachSubject,
      syned_user_id: competitor.id,
    });
    const binding = confirmedIdentity(remote, competitor.id);
    const saved = await workload.rpc('complete_profile_onboarding_job', {
      p_job_id: job.id, p_attempt: job.attempts, p_provider_id: binding.p_provider_id,
      p_username: binding.p_username, p_status: binding.p_status,
      p_observed_email: email, p_observed_coach_binding: coachSubject,
    });
    if (saved.error || typeof saved.data !== 'boolean') throw new Error('Scoped onboarding did not complete');
    if (!saved.data) return counts(0, 1);
    followUp = { competitorId: competitor.id, client };
  } catch (error) {
    if (error instanceof CredentialUnavailableError) throw error;
    if (admitted) {
      try {
        await workload.rpc('record_profile_onboarding_failure', {
          p_job_id: job.id, p_attempt: job.attempts, p_reason: reason,
        });
      } catch {
        // The queue retains a fixed failure if this claim can no longer write.
      }
    }
    return fixedFailure;
  }

  try {
    return counts(1, 0, await runFollowUp(followUp));
  } catch {
    return counts(1, 0, 1);
  }
}
