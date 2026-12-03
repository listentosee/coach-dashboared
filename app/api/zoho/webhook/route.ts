// Admission: Zoho requests can change records only after signature verification. An unsigned probe receives a static acknowledgement.
import { z } from 'zod';
import { CredentialUnavailableError, readCredential } from '@/lib/secrets';
import { NextRequest, NextResponse } from 'next/server';
import { getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import crypto from 'crypto';
import { getZohoAccessToken } from '../_lib/token';
import { logger } from '@/lib/logging/safe-logger';
import { AuditLogger } from '@/lib/audit/audit-logger';
import { maybeAutoOnboardCompetitor } from '@/lib/integrations/game-platform/auto-onboard';
import { rejectInvalidJsonRequest } from '@/lib/auth/inbound-proof';

const webhookSchema = z.object({
  requests: z.object({
    request_id: z.string().nullish(),
    request_status: z.string().nullish(),
  }).nullish(),
});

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

  let event: z.infer<typeof webhookSchema>;
  try {
    event = webhookSchema.parse(payload);
  } catch (error) {
    if (!(error instanceof z.ZodError)) throw error;
    return NextResponse.json({ error: 'Invalid webhook payload' }, { status: 422 });
  }
  const requestId = event.requests?.request_id;
  const requestStatus = event.requests?.request_status;

  const supabase = getServiceRoleSupabaseClient();

  if (requestId) {

    const normalized =
      (requestStatus || '').toLowerCase() === 'completed' ? 'completed' :
      (requestStatus || '').toLowerCase() === 'declined' ? 'declined' :
      (requestStatus || '').toLowerCase() === 'expired' ? 'expired' : 'sent';

    // Load the agreement first to inspect metadata (e.g., print mode)
    const { data: existing } = await supabase
      .from('agreements')
      .select('id, competitor_id, template_kind, metadata, status')
      .eq('request_id', requestId)
      .single();

    if (!existing) {
      return NextResponse.json({ ok: true, message: 'No matching agreement; ignoring' });
    }

    const isPrintMode = !!(existing as any)?.metadata?.isPrintMode

    // For print mode requests, ignore all webhook status changes and keep 'print_ready'
    if (isPrintMode) {
      if (existing.status !== 'completed_manual' && existing.status !== 'print_ready') {
        await supabase
          .from('agreements')
          .update({ status: 'print_ready', updated_at: new Date().toISOString() })
          .eq('id', existing.id)
      }
      return NextResponse.json({ ok: true, message: 'Print mode agreement; webhook ignored' })
    }

    // For non-completion statuses, update immediately
    if (normalized !== 'completed') {
      await supabase
        .from('agreements')
        .update({ status: normalized, updated_at: new Date().toISOString() })
        .eq('id', existing.id)
    } else {
      // For completion: fetch PDF and stamp competitor BEFORE marking agreement as completed.
      // This prevents a split-brain state where agreements.status='completed' but the
      // competitor date field and signed_pdf_path are never set (if PDF fetch fails).
      try {
        const accessToken = await getZohoAccessToken();
        const pdfRes = await fetch(`${process.env.ZOHO_SIGN_BASE_URL}/api/v1/requests/${requestId}/pdf`, {
          redirect: 'error',
          headers: { Authorization: `Zoho-oauthtoken ${accessToken}` },
        });

        if (!pdfRes.ok) {
          throw new Error(`Zoho PDF fetch failed with status ${pdfRes.status}`);
        }

        const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
        if (pdfBuf.length === 0) {
          throw new Error('Zoho returned empty PDF buffer');
        }

        const pdfPath = `signed/${requestId}.pdf`;

        await supabase.storage.from('signatures').upload(pdfPath, pdfBuf, {
          contentType: 'application/pdf',
          upsert: true,
        });

        // Stamp competitor row: adult -> participation_agreement_date; minor -> media_release_date
        const dateField = existing.template_kind === 'adult' ? 'participation_agreement_date' : 'media_release_date';
        await supabase.from('competitors')
          .update({ [dateField]: new Date().toISOString() })
          .eq('id', existing.competitor_id);

        // Now that PDF is stored and competitor is stamped, mark agreement as completed
        await supabase
          .from('agreements')
          .update({
            status: 'completed',
            completion_source: 'zoho',
            signed_pdf_path: pdfPath,
            updated_at: new Date().toISOString(),
          })
          .eq('id', existing.id);

        // Recalculate and update competitor status
        const { data: updatedCompetitor } = await supabase
          .from('competitors')
          .select('*')
          .eq('id', existing.competitor_id)
          .single();

        if (updatedCompetitor) {
          const { calculateCompetitorStatus } = await import('@/lib/utils/competitor-status');
          const previousStatus = updatedCompetitor.status;
          const newStatus = calculateCompetitorStatus(updatedCompetitor);

          await supabase
            .from('competitors')
            .update({ status: newStatus })
            .eq('id', existing.competitor_id);

          await maybeAutoOnboardCompetitor({
            supabase,
            competitorId: existing.competitor_id,
            previousStatus,
            nextStatus: newStatus,
            userId: null,
            logger,
          });
        }

        // Log agreement signed action for audit trail
        await AuditLogger.logAgreement(supabase, {
          agreementId: existing.id,
          competitorId: existing.competitor_id,
          action: 'agreement_signed',
          userId: null,
          metadata: {
            provider: 'zoho',
            template_kind: existing.template_kind,
            request_id: requestId,
            signed_via: 'zoho_webhook',
            signed_at: new Date().toISOString(),
            system_actor: 'zoho_webhook'
          }
        });
      } catch (error) {
        if (error instanceof CredentialUnavailableError) {
          return NextResponse.json({ error: 'Agreement service is temporarily unavailable.' }, { status: 503 });
        }
        logger.error('Zoho webhook completion failed');
      }
    }
  }

  return NextResponse.json({ ok: true });
}
