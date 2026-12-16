import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { CredentialUnavailableError, readCredential } from '@/lib/secrets';
import { isBoundedProof, matchesProof, rejectInvalidJsonRequest } from '@/lib/auth/inbound-proof';
import { getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { logger } from '@/lib/logging/safe-logger';
import { ANNOUNCEMENT_RECIPIENTS } from '@/lib/messaging/announcement-recipients';

const sendGridEventSchema = z.object({
  event: z.string().nullish(),
  email: z.string().nullish(),
  custom_args: z.record(z.unknown()).nullish(),
}).passthrough();
const webhookPayloadSchema = z.union([sendGridEventSchema, z.array(sendGridEventSchema)]);

type SendGridEventPayload = z.infer<typeof sendGridEventSchema>;

function getEventArg(event: SendGridEventPayload, key: string): string | null {
  const direct = event[key];
  if (direct !== undefined && direct !== null && String(direct).trim()) {
    return String(direct);
  }
  const customArgs = event.custom_args;
  if (customArgs && typeof customArgs === 'object') {
    const nested = (customArgs as Record<string, unknown>)[key];
    if (nested !== undefined && nested !== null && String(nested).trim()) {
      return String(nested);
    }
  }
  return null;
}

function normalizeEmail(value: unknown): string | null {
  if (!value) return null;
  const trimmed = String(value).trim().toLowerCase();
  return trimmed ? trimmed : null;
}

export async function POST(req: NextRequest) {
  const invalid = rejectInvalidJsonRequest(req);
  if (invalid) return invalid;

  const providedToken = req.nextUrl.searchParams.get('token') || req.headers.get('x-sendgrid-webhook-token');
  if (!isBoundedProof(providedToken)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const expectedToken = await readCredential('sendgridVerify', 'coach_ingress');
    if (!matchesProof(providedToken, expectedToken)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
  } catch (error) {
    if (error instanceof CredentialUnavailableError) {
      return NextResponse.json({ error: 'Service temporarily unavailable' }, { status: 503 });
    }
    throw error;
  }

  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    logger.warn('SendGrid webhook payload was not valid JSON');
    return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }

  let events: z.infer<typeof webhookPayloadSchema>;
  try {
    events = webhookPayloadSchema.parse(payload);
  } catch (error) {
    if (!(error instanceof z.ZodError)) throw error;
    return NextResponse.json({ error: 'Invalid webhook payload' }, { status: 422 });
  }

  const rows = Array.isArray(events) ? events : [events];
  if (rows.length === 0) return NextResponse.json({ ok: true, processed: 0 });

  const supabase = getServiceRoleSupabaseClient();
  const invalidEvents = new Set(['bounce', 'dropped', 'blocked']);
  const announcementTerminalStatuses = new Set(['delivered', 'bounced', 'dropped', 'blocked', 'skipped', 'unconfirmed']);
  let processed = 0;
  let ignored = 0;
  let updatedAgreements = 0;
  let markedInvalid = 0;
  let updatedAnnouncementRecipients = 0;
  let completedCampaigns = 0;

  for (const event of rows) {
    processed += 1;

    const emailType = getEventArg(event, 'email_type');
    const eventType = (event.event ? String(event.event) : '').trim().toLowerCase();

    // ---- Competitor certificate email events ----
    if (emailType === 'competitor_certificate') {
      const certificateId = getEventArg(event, 'certificate_id');
      if (!certificateId || !eventType) {
        ignored += 1;
        continue;
      }

      if (eventType === 'open' || eventType === 'click') {
        const tsColumn = eventType === 'open' ? 'opened_at' : 'clicked_at';
        const { error: engagementErr } = await supabase
          .from('competitor_certificates')
          .update({ [tsColumn]: new Date().toISOString(), updated_at: new Date().toISOString() })
          .eq('id', certificateId)
          .is(tsColumn, null);

        if (!engagementErr) {
          updatedAnnouncementRecipients += 1;
        }
        continue;
      }

      if (eventType === 'delivered') {
        const { error: deliveredErr } = await supabase
          .from('competitor_certificates')
          .update({ emailed_at: new Date().toISOString(), updated_at: new Date().toISOString() })
          .eq('id', certificateId)
          .is('emailed_at', null);

        if (!deliveredErr) {
          updatedAgreements += 1;
        }
        continue;
      }

      ignored += 1;
      continue;
    }

    // ---- Announcement email events (competitor and coach campaigns) ----
    const announcement = Object.values(ANNOUNCEMENT_RECIPIENTS).find((source) => source.emailType === emailType);
    if (announcement) {
      const campaignId = getEventArg(event, 'campaign_id');
      const recipientId = getEventArg(event, announcement.idColumn);
      // Table names stay literal so scripts/db-roles/scan.ts can inventory each operation.
      const toCoaches = announcement === ANNOUNCEMENT_RECIPIENTS.coaches;
      const updateRecipient = (patch: Record<string, unknown>) => toCoaches
        ? supabase.from('coach_announcement_recipients').update(patch)
        : supabase.from('competitor_announcement_recipients').update(patch);

      if (!campaignId || !recipientId || !eventType) {
        ignored += 1;
        continue;
      }

      // Map SendGrid event type to recipient status
      let recipientStatus: string | null = null;

      if (eventType === 'delivered') {
        recipientStatus = 'delivered';
      } else if (eventType === 'bounce') {
        recipientStatus = 'bounced';
      } else if (eventType === 'dropped') {
        recipientStatus = 'dropped';
      } else if (eventType === 'blocked') {
        recipientStatus = 'blocked';
      }

      // Handle open/click engagement events (set timestamp, first occurrence only)
      if (eventType === 'open' || eventType === 'click') {
        const tsColumn = eventType === 'open' ? 'opened_at' : 'clicked_at';
        const { error: engagementErr } = await updateRecipient({ [tsColumn]: new Date().toISOString(), updated_at: new Date().toISOString() })
          .match({ campaign_id: campaignId, [announcement.idColumn]: recipientId })
          .is(tsColumn, null);

        if (!engagementErr) {
          updatedAnnouncementRecipients += 1;
        }
        continue;
      }

      if (!recipientStatus) {
        // Not a delivery-outcome event (e.g., 'processed') — skip
        ignored += 1;
        continue;
      }

      // Update the recipient row
      const updatePayload: Record<string, unknown> = {
        status: recipientStatus,
        updated_at: new Date().toISOString(),
      };
      if (recipientStatus !== 'delivered') {
        updatePayload.error = `Email delivery ${recipientStatus}`;
      }

      const { data: matched, error: recipientUpdateErr } = await updateRecipient(updatePayload)
        .match({ campaign_id: campaignId, [announcement.idColumn]: recipientId })
        .select('id');

      if (recipientUpdateErr) {
        logger.warn('[sendgrid-webhook] Failed to update announcement recipient');
        continue;
      }
      // No such recipient in this campaign: the event cannot complete it.
      if (!matched?.length) {
        ignored += 1;
        continue;
      }

      updatedAnnouncementRecipients += 1;

      // Check if all recipients for this campaign have reached a terminal status.
      // If so, mark the campaign as 'sent' with completed_at.
      const { count: nonTerminalCount, error: countErr } = await (toCoaches
        ? supabase.from('coach_announcement_recipients').select('id', { count: 'exact', head: true })
        : supabase.from('competitor_announcement_recipients').select('id', { count: 'exact', head: true }))
        .eq('campaign_id', campaignId)
        .not('status', 'in', `(${Array.from(announcementTerminalStatuses).join(',')})`);

      if (!countErr && nonTerminalCount === 0) {
        const { error: campaignUpdateErr } = await supabase
          .from('competitor_announcement_campaigns')
          .update({ status: 'sent', completed_at: new Date().toISOString() })
          .eq('id', campaignId)
          .eq('status', 'sending');

        if (!campaignUpdateErr) {
          completedCampaigns += 1;
          logger.info('[sendgrid-webhook] Campaign completed — all recipients terminal');
        }
      }

      continue;
    }

    // ---- Release parent email verification events ----
    if (emailType !== 'release_parent_email_verification') {
      ignored += 1;
      continue;
    }

    const agreementId = getEventArg(event, 'agreement_id');
    const competitorId = getEventArg(event, 'competitor_id');
    if (!agreementId || !competitorId || !eventType) {
      ignored += 1;
      continue;
    }

    if (invalidEvents.has(eventType)) {
      const errorText = `Email delivery failed (${eventType})`;
      const { error: agreementErr } = await supabase
        .from('agreements')
        .update({
          recipient_email_verification_status: eventType,
          recipient_email_verification_error: errorText,
        })
        .eq('id', agreementId);

      if (!agreementErr) updatedAgreements += 1;

      const incomingEmail = normalizeEmail(event.email);
      if (!incomingEmail) continue;

      const { data: competitor, error: competitorErr } = await supabase
        .from('competitors')
        .select('id, parent_email')
        .eq('id', competitorId)
        .maybeSingle();

      if (competitorErr || !competitor) continue;

      const currentParentEmail = normalizeEmail((competitor as any).parent_email);
      if (!currentParentEmail || currentParentEmail !== incomingEmail) continue;

      const { error: invalidErr } = await supabase
        .from('competitors')
        .update({
          parent_email_is_valid: false,
          parent_email_validated_at: new Date().toISOString(),
          parent_email_invalid_reason: errorText,
        })
        .eq('id', competitorId);

      if (!invalidErr) markedInvalid += 1;
      continue;
    }

    if (eventType === 'delivered') {
      const { error: agreementErr } = await supabase
        .from('agreements')
        .update({
          recipient_email_verification_status: 'delivered',
          recipient_email_verification_error: null,
        })
        .eq('id', agreementId)
        .neq('recipient_email_verification_status', 'bounce')
        .neq('recipient_email_verification_status', 'dropped')
        .neq('recipient_email_verification_status', 'blocked');

      if (!agreementErr) updatedAgreements += 1;
      continue;
    }

    ignored += 1;
  }

  return NextResponse.json({
    ok: true,
    processed,
    ignored,
    updatedAgreements,
    markedInvalid,
    updatedAnnouncementRecipients,
    completedCampaigns,
  });
}

export const runtime = 'nodejs';
