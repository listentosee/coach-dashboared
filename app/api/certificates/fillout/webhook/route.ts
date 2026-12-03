import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { readCredential } from '@/lib/secrets';
import { isBoundedProof, matchesProof, rejectInvalidJsonRequest } from '@/lib/auth/inbound-proof';
import { createScopedServerClient } from '@/lib/supabase/scoped-server';
import { logger } from '@/lib/logging/safe-logger';
import {
  asRecord, audienceForFormId, claimToken, FilloutBodyTooLargeError,
  projectAnswers, readFilloutJson, submissionIdPattern, text,
} from '@/lib/integrations/fillout/surveys';

const MAX_BODY_BYTES = 256 * 1024;
const MAX_BATCH_SIZE = 16;
const count = z.number().int().nonnegative();
const receipt = z.object({ stored: count, ignored: count, queued: count, hintMismatches: count }).strict();

function submissionsFrom(payload: unknown) {
  if (Array.isArray(payload)) return payload;
  const root = asRecord(payload);
  if (!root) return [{}];
  if (asRecord(root.submission)) return [root.submission];
  if (Array.isArray(root.responses)) return root.responses;
  if (Array.isArray(root.submissions)) return root.submissions;
  return [root];
}

function readParameters(submission: Record<string, unknown>) {
  const params = new Map<string, string>();
  const fields = Array.isArray(submission.urlParameters) ? submission.urlParameters : [];
  for (const value of fields) {
    const field = asRecord(value);
    const parameter = text(field?.value);
    if (!parameter) continue;
    for (const key of [text(field?.name), text(field?.id)]) {
      if (key) params.set(key, parameter);
    }
  }
  return params;
}

function prepareSubmission(
  candidate: unknown, root: Record<string, unknown> | null, query: URLSearchParams, single: boolean,
) {
  const submission = asRecord(candidate);
  if (!submission) return null;
  const params = readParameters(submission);
  const envelopeParams = root && root !== submission ? readParameters(root) : new Map();
  const submissionId = text(submission.submissionId) || text(submission.submission_id)
    || (single ? text(root?.submissionId) || text(query.get('submissionId')) || text(query.get('submission_id')) : null);
  if (!submissionId || !submissionIdPattern.test(submissionId)) return null;

  const formId = text(submission.formId) || text(submission.form_id) || text(root?.formId)
    || text(query.get('formId')) || text(query.get('form_id'));
  const formAudience = audienceForFormId(formId);
  const declared = (params.get('type') || text(submission.type) || envelopeParams.get('type')
    || text(root?.type) || text(query.get('type')))?.toLowerCase();
  const declaredAudience = declared === 'coach' || declared === 'competitor' ? declared : null;
  if (formAudience && declaredAudience && formAudience !== declaredAudience) return null;
  const audience = declaredAudience ?? formAudience;
  if (!audience) return null;

  // A batch envelope can supply the form and audience. Its subject hints
  // and claim token cannot identify each individual submission in a batch.
  const hint = params.get('id') || text(submission.id)
    || (single ? envelopeParams.get('id') || text(root?.id) || text(query.get('id')) : null);
  const parameterClaim = claimToken(params.get('claim_token') || text(submission.claim_token)
    || (single ? envelopeParams.get('claim_token') || text(root?.claim_token) || query.get('claim_token') : null));
  const { hiddenClaim, ...answers } = projectAnswers(submission, parameterClaim);

  return {
    submission_id: submissionId,
    audience,
    form_id: formAudience ? formId : null,
    hint: typeof hint === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(hint) ? hint : null,
    claim_token: audience === 'competitor' ? parameterClaim ?? hiddenClaim : null,
    ...answers,
  };
}

function unavailable() {
  return NextResponse.json({ error: 'Service temporarily unavailable' }, { status: 503 });
}

function ignored(count: number) {
  return NextResponse.json({ ok: true, stored: 0, ignored: count, queued: 0, hintMismatches: 0 });
}

export async function GET() {
  return NextResponse.json({ ok: true, route: '/api/certificates/fillout/webhook', methods: ['POST'] });
}

export async function POST(req: NextRequest) {
  const invalid = rejectInvalidJsonRequest(req);
  if (invalid) return invalid;

  const presented = (
    req.headers.get('x-fillout-webhook-secret') ||
    req.headers.get('x-webhook-secret') ||
    req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || ''
  ).trim();
  const unauthorized = () => NextResponse.json({ error: 'Invalid webhook proof' }, { status: 401 });
  if (!isBoundedProof(presented)) return unauthorized();

  try {
    if (!matchesProof(presented, await readCredential('filloutVerify', 'coach_ingress'))) return unauthorized();
  } catch {
    return unavailable();
  }

  let payload: unknown;
  try {
    payload = await readFilloutJson(req, MAX_BODY_BYTES);
  } catch (error) {
    if (error instanceof FilloutBodyTooLargeError) {
      return NextResponse.json({ error: 'Request body too large' }, { status: 413 });
    }
    return ignored(1);
  }
  const submissions = submissionsFrom(payload);
  if (submissions.length === 0 || submissions.length > MAX_BATCH_SIZE) return ignored(submissions.length || 1);
  const prepared = submissions.map(submission =>
    prepareSubmission(submission, asRecord(payload), req.nextUrl.searchParams, submissions.length === 1)
  ).filter(submission => submission !== null);
  if (prepared.length === 0) return ignored(submissions.length);

  try {
    const ingress = await createScopedServerClient('coach_ingress');
    const { data, error } = await ingress.rpc('record_fillout_surveys', { p_submissions: prepared });
    const parsed = receipt.safeParse(data);
    if (error || !parsed.success) return unavailable();
    const counts = { ...parsed.data, ignored: parsed.data.ignored + submissions.length - prepared.length };
    logger.info('Fillout webhook processed', counts);
    return NextResponse.json({ ok: true, ...counts });
  } catch {
    return unavailable();
  }
}
