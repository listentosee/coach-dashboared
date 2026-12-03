import 'server-only';

import { z } from 'zod';
import { readCredential } from '@/lib/secrets';
import {
  asRecord, claimToken, formIdForAudience, projectAnswers, readFilloutJson, submissionIdPattern,
} from '@/lib/integrations/fillout/surveys';
import type { createScopedServerClient } from '@/lib/supabase/scoped-server';
import type { JobRecord, JobResult } from '@/lib/jobs/types';

const providerTimeoutMs = 8_000;
const maxProviderBytes = 256 * 1024;
const retry = { status: 'failed', error: 'Fillout survey enrichment failed', retryInMs: 60_000 } as const;
const skipped = { status: 'succeeded', output: { enriched: 0, skipped: 1 } } as const;
const beginReceipt = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('skipped') }).strict(),
  z.object({ outcome: z.literal('ready'), audience: z.enum(['competitor', 'coach']),
    submissionId: z.string().regex(submissionIdPattern) }).strict(),
]);

export async function handleClaimedFilloutSurveyEnrichment(
  job: Pick<JobRecord, 'id' | 'attempts'>,
  client: Pick<Awaited<ReturnType<typeof createScopedServerClient>>, 'rpc'>,
): Promise<JobResult> {
  try {
    const begin = await client.rpc('begin_fillout_survey_enrichment', {
      p_job_id: job.id, p_attempt: job.attempts,
    });
    const receipt = beginReceipt.safeParse(begin.data);
    if (begin.error || !receipt.success) return retry;
    if (receipt.data.outcome === 'skipped') return skipped;

    const { audience, submissionId } = receipt.data;
    const form = formIdForAudience(audience);
    const key = await readCredential('filloutEnrichment', 'coach_app');
    const base = (process.env.FILLOUT_API_BASE || 'https://api.fillout.com/v1/api').replace(/\/$/, '');
    const response = await fetch(`${base}/forms/${encodeURIComponent(form)}/submissions/${encodeURIComponent(submissionId)}`, {
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(providerTimeoutMs),
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
    });
    if (!response.ok) {
      await response.body?.cancel();
      return retry;
    }
    const payload = asRecord(await readFilloutJson(response, maxProviderBytes));
    const submission = asRecord(payload?.submission);
    if (!submission || submission.submissionId !== submissionId || !Array.isArray(submission.questions)) return retry;

    // Provider URL parameters are read only to remove any copy of the
    // certificate secret. Only the hidden question can supply a late claim.
    const params = Array.isArray(submission.urlParameters) ? submission.urlParameters : [];
    const claimParameter = params.map(asRecord).find(param => param?.name === 'claim_token' || param?.id === 'claim_token');
    const { hiddenClaim, submission_time, last_updated_at, questions } = projectAnswers(submission, claimToken(claimParameter?.value));
    const completed = await client.rpc('complete_fillout_survey_enrichment', {
      p_job_id: job.id, p_attempt: job.attempts,
      p_submission_time: submission_time,
      p_last_updated_at: last_updated_at,
      p_questions: questions,
      p_claim_token: audience === 'competitor' ? hiddenClaim : null,
    });
    if (completed.error) return retry;
    if (completed.data === 'skipped') return skipped;
    if (completed.data !== 'completed') return retry;
    return { status: 'succeeded', output: { enriched: 1, skipped: 0 } };
  } catch {
    return retry;
  }
}
