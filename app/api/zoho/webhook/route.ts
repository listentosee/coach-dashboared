import { CredentialUnavailableError, readCredential } from '@/lib/secrets';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createScopedServerClient } from '@/lib/supabase/scoped-server';
import crypto from 'node:crypto';
import { logger } from '@/lib/logging/safe-logger';
import { rejectInvalidJsonRequest } from '@/lib/auth/inbound-proof';

const admittedEvent = z.object({
  outcome: z.enum(['missing', 'print_mode', 'recorded', 'already_completed', 'queued', 'duplicate']),
}).strict();

function normalizeStatus(value: unknown) {
  const status = typeof value === 'string' ? value.toLowerCase() : '';
  return status === 'completed' || status === 'declined' || status === 'expired' ? status : 'sent';
}

function admissionUnavailable() {
  logger.error('Zoho webhook admission failed');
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
    if (admission.error || !receipt.success) return admissionUnavailable();
    if (receipt.data.outcome === 'missing') {
      return NextResponse.json({ ok: true, message: 'No matching agreement; ignoring' });
    }
    if (receipt.data.outcome === 'print_mode') {
      return NextResponse.json({ ok: true, message: 'Print mode agreement; webhook ignored' });
    }
    return NextResponse.json({ ok: true });
  } catch {
    return admissionUnavailable();
  }
}
