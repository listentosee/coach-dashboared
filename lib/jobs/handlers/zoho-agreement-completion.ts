import 'server-only';

import { z } from 'zod';
import { getZohoAccessToken } from '@/lib/integrations/zoho/token';
import type { createScopedServerClient } from '@/lib/supabase/scoped-server';
import type { JobRecord, JobResult } from '@/lib/jobs/types';

const MAX_PDF_BYTES = 5 * 1024 * 1024;
const pdfHeader = Buffer.from('%PDF-');
const retry = { status: 'failed', error: 'Zoho agreement completion failed', retryInMs: 60_000 } as const;
const beginReceipt = z.union([
  z.object({ outcome: z.enum(['already_completed', 'print_mode']) }).strict(),
  z.object({ outcome: z.literal('ready'), requestId: z.string().regex(/^[0-9]{1,32}$/) }).strict(),
]);

async function fetchSignedPdf(requestId: string) {
  const accessToken = await getZohoAccessToken();
  const response = await fetch(`${process.env.ZOHO_SIGN_BASE_URL}/api/v1/requests/${requestId}/pdf`, {
    redirect: 'error',
    cache: 'no-store',
    headers: { Authorization: `Zoho-oauthtoken ${accessToken}` },
  });
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_PDF_BYTES) {
    await response.body?.cancel();
    throw new Error('Zoho signed PDF unavailable');
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_PDF_BYTES) {
        await reader.cancel();
        throw new Error('Zoho signed PDF exceeds limit');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const pdf = Buffer.concat(chunks, size);
  if (!pdf.subarray(0, pdfHeader.length).equals(pdfHeader)) throw new Error('Invalid Zoho signed PDF');
  return pdf;
}

function isDuplicateUpload(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  // The pinned Storage SDK returns the upload response's error body directly.
  if ('code' in error && error.code === 'KeyAlreadyExists') return true;
  return 'error' in error && error.error === 'Duplicate' && (
    ('statusCode' in error && (error.statusCode === 409 || error.statusCode === '409'))
    || ('status' in error && error.status === 409)
  );
}

export async function handleClaimedZohoAgreementCompletion(
  job: Pick<JobRecord, 'id' | 'attempts'>,
  client: Pick<Awaited<ReturnType<typeof createScopedServerClient>>, 'rpc' | 'storage'>,
): Promise<JobResult> {
  try {
    const begin = await client.rpc('begin_zoho_agreement_completion', {
      p_job_id: job.id, p_attempt: job.attempts,
    });
    const receipt = beginReceipt.safeParse(begin.data);
    if (begin.error || !receipt.success) return retry;
    if (receipt.data.outcome !== 'ready') return { status: 'succeeded', output: { completed: 0, skipped: 1 } };

    const { requestId } = receipt.data;
    const pdf = await fetchSignedPdf(requestId);
    const uploaded = await client.storage.from('signatures').upload(`signed/${requestId}.pdf`, pdf, {
      contentType: 'application/pdf', upsert: false,
    });
    if (uploaded.error && !isDuplicateUpload(uploaded.error)) return retry;
    const completed = await client.rpc('complete_zoho_agreement_job', {
      p_job_id: job.id, p_attempt: job.attempts,
    });
    if (completed.error || completed.data !== true) return retry;
    return { status: 'succeeded', output: { completed: 1, skipped: 0 } };
  } catch {
    return retry;
  }
}
