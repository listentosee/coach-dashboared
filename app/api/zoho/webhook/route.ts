import { CredentialUnavailableError, readCredential } from '@/lib/secrets';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createScopedServerClient } from '@/lib/supabase/scoped-server';
import crypto from 'node:crypto';
import { getZohoAccessToken } from '../_lib/token';
import { logger } from '@/lib/logging/safe-logger';
import { rejectInvalidJsonRequest } from '@/lib/auth/inbound-proof';

const MAX_PDF_BYTES = 5 * 1024 * 1024;
const pdfHeader = Buffer.from('%PDF-');
const admittedEvent = z.union([
  z.object({ outcome: z.enum(['missing', 'print_mode', 'recorded', 'already_completed', 'busy']) }).strict(),
  z.object({ outcome: z.literal('reserved'), handle: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
]);

function normalizeStatus(value: unknown) {
  const status = typeof value === 'string' ? value.toLowerCase() : '';
  return status === 'completed' || status === 'declined' || status === 'expired' ? status : 'sent';
}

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

function completionUnavailable() {
  logger.error('Zoho webhook processing failed');
  return NextResponse.json({ error: 'Agreement service is temporarily unavailable.' }, { status: 503 });
}

export async function POST(req: NextRequest) {
  const signature = req.headers.get('x-zs-webhook-signature');
  if (signature !== null && !/^[A-Za-z0-9+/]{43}=$/.test(signature)) {
    return new NextResponse('invalid signature', { status: 401 });
  }

  const invalidRequest = rejectInvalidJsonRequest(req);
  if (invalidRequest) return invalidRequest;

  const raw = Buffer.from(await req.arrayBuffer());
  if (signature !== null) {
    let secret: string;
    try {
      secret = await readCredential('zohoVerify', 'coach_ingress');
    } catch (error) {
      if (!(error instanceof CredentialUnavailableError)) throw error;
      return NextResponse.json({ error: 'Webhook verification is temporarily unavailable.' }, { status: 503 });
    }

    const expected = crypto.createHmac('sha256', secret).update(raw).digest('base64');
    if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
      return new NextResponse('invalid signature', { status: 401 });
    }
  }

  let payload;
  try {
    payload = JSON.parse(raw.toString('utf8'));
  } catch {
    return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }

  if (signature === null) {
    return NextResponse.json({
      ok: true,
      message: 'Test webhook received successfully',
      timestamp: new Date().toISOString(),
    });
  }

  const requestId: unknown = payload?.requests?.request_id;
  if (typeof requestId !== 'string' || !/^[0-9]{1,32}$/.test(requestId)) {
    return NextResponse.json({ ok: true, message: 'No matching agreement; ignoring' });
  }

  try {
    const ingress = await createScopedServerClient('coach_ingress');
    const admission = await ingress.rpc('admit_zoho_webhook_event', {
      p_request_id: requestId,
      p_status: normalizeStatus(payload?.requests?.request_status),
    });
    const receipt = admittedEvent.safeParse(admission.data);
    if (admission.error || !receipt.success || receipt.data.outcome === 'busy') return completionUnavailable();
    if (receipt.data.outcome === 'missing') {
      return NextResponse.json({ ok: true, message: 'No matching agreement; ignoring' });
    }
    if (receipt.data.outcome === 'print_mode') {
      return NextResponse.json({ ok: true, message: 'Print mode agreement; webhook ignored' });
    }
    if (receipt.data.outcome !== 'reserved') return NextResponse.json({ ok: true });

    const { handle } = receipt.data;
    try {
      const pdf = await fetchSignedPdf(requestId);
      const uploaded = await ingress.storage.from('signatures').upload(`signed/${requestId}.pdf`, pdf, {
        contentType: 'application/pdf', upsert: false,
      });
      if (uploaded.error && !isDuplicateUpload(uploaded.error)) throw new Error('Zoho signed PDF upload failed');
      const completed = await ingress.rpc('complete_zoho_webhook_agreement', { p_handle: handle });
      if (completed.error || completed.data !== true) throw new Error('Zoho completion was not recorded');
      return NextResponse.json({ ok: true });
    } catch {
      try {
        await ingress.rpc('release_zoho_webhook_completion', { p_handle: handle });
      } catch {
        // The private reservation also expires if the database is unavailable.
      }
      return completionUnavailable();
    }
  } catch {
    return completionUnavailable();
  }
}
