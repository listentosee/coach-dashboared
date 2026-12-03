import 'server-only';

const formIds = {
  competitor: process.env.NEXT_PUBLIC_FILLOUT_COMPETITOR_FORM_ID || 'ca1hRrHGijus',
  coach: process.env.NEXT_PUBLIC_FILLOUT_COACH_FORM_ID || 'bJKURVuG1zus',
};

export type FilloutAudience = keyof typeof formIds;
export const submissionIdPattern = /^[A-Za-z0-9_-]{1,128}$/;
const claimPattern = /^(?:[0-9A-Fa-f]{48}|[A-Za-z0-9_-]{27})$/;
const maxQuestions = 32;
const maxQuestionValueBytes = 8 * 1024;
const maxQuestionsBytes = 16 * 1024;

export function formIdForAudience(audience: FilloutAudience) {
  return formIds[audience];
}

export function audienceForFormId(formId: string | null): FilloutAudience | null {
  if (formId === formIds.competitor) return 'competitor';
  if (formId === formIds.coach) return 'coach';
  return null;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

export function text(value: unknown): string | null {
  return typeof value === 'string' ? value.trim() || null : null;
}

export function claimToken(value: unknown): string | null {
  const candidate = text(value);
  return candidate && claimPattern.test(candidate) ? candidate : null;
}

function isClaimField(value: unknown) {
  const key = text(value)?.toLowerCase();
  return key === 'claim_token' || key === 'claimtoken' || key === 'claim-token';
}

function boundedLabel(value: unknown) {
  const candidate = text(value);
  return candidate && !candidate.includes('\0') && Buffer.byteLength(candidate) <= 256 ? candidate : null;
}

function timestamp(value: unknown) {
  const candidate = text(value);
  if (!candidate || candidate.length > 40 || !/^\d{4}-\d{2}-\d{2}T/.test(candidate)) return null;
  const date = new Date(candidate);
  if (!Number.isFinite(date.getTime())) return null;
  const iso = date.toISOString();
  return iso.length === 24 && !iso.startsWith('0000-') ? iso : null;
}

function isStorableAnswer(value: unknown, depth = 0): boolean {
  if (depth > 12) return false;
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return !value.includes('\0');
  if (Array.isArray(value)) return value.every(item => isStorableAnswer(item, depth + 1));
  const record = asRecord(value);
  return record !== null && Object.entries(record).every(([key, child]) =>
    !key.includes('\0') && Buffer.byteLength(key) <= 256 && isStorableAnswer(child, depth + 1)
  );
}

export function projectAnswers(submission: Record<string, unknown>, parameterClaim: string | null) {
  const raw = Array.isArray(submission.questions) ? submission.questions : [];
  const hiddenClaims = new Set<string>();
  for (const item of raw) {
    const question = asRecord(item);
    const token = claimToken(question?.value);
    if (token && (isClaimField(question?.id) || isClaimField(question?.name))) hiddenClaims.add(token);
  }
  const claims = [...hiddenClaims];
  const redactions = parameterClaim ? [...claims, parameterClaim] : claims;
  const questions: { id: string | null; name: string | null; type: string | null; value: unknown }[] = [];
  let questionBytes = 2;
  for (const item of raw) {
    if (questions.length >= maxQuestions) break;
    const question = asRecord(item);
    if (!question || isClaimField(question.id) || isClaimField(question.name)) continue;
    const id = boundedLabel(question.id);
    const name = boundedLabel(question.name);
    if (!id && !name) continue;
    const value = question.value ?? null;
    if (!isStorableAnswer(value) || Buffer.byteLength(JSON.stringify(value)) > maxQuestionValueBytes) continue;
    const projected = { id, name, type: boundedLabel(question.type), value };
    const projectedJson = JSON.stringify(projected);
    if (redactions.some(token => projectedJson.includes(token))) continue;
    const size = Buffer.byteLength(projectedJson) + 1;
    // Leave space for jsonb's canonical formatting and the submission metadata.
    if (questionBytes + size > maxQuestionsBytes) continue;
    questionBytes += size;
    questions.push(projected);
  }
  return {
    submission_time: timestamp(submission.submissionTime),
    last_updated_at: timestamp(submission.lastUpdatedAt),
    questions,
    hiddenClaim: claims.length === 1 ? claims[0] : null,
  };
}

export class FilloutBodyTooLargeError extends Error {}

export async function readFilloutJson(input: Request | Response, limit: number): Promise<unknown> {
  if (!input.body) return {};
  if (Number(input.headers.get('content-length')) > limit) {
    await input.body.cancel();
    throw new FilloutBodyTooLargeError();
  }
  const reader = input.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new FilloutBodyTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = Buffer.concat(chunks, size).toString('utf8');
  return body.trim() ? JSON.parse(body) as unknown : {};
}
