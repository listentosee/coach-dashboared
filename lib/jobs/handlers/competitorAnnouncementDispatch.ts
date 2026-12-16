import { UNTRACKED_LINKS } from '@/lib/integrations/sendgrid/tracking-settings';
import { CredentialUnavailableError, readCredential } from '@/lib/secrets';
import type { JobHandler, JobPayloadMap } from '../types';
import { readEnv } from '../env';
import { fetchAllRows } from '@/lib/supabase/fetch-all-rows';
import { ANNOUNCEMENT_RECIPIENTS, type AnnouncementAudience } from '@/lib/messaging/announcement-recipients';

const SENDGRID_BATCH_SIZE = 1000;

interface CampaignRow {
  id: string;
  subject: string;
  body_html: string;
  status: string;
  audience?: AnnouncementAudience;
}

interface RecipientRow {
  id: string;
  competitor_id?: string;
  coach_id?: string;
  email: string;
  status: string;
}

export const handleCompetitorAnnouncementDispatch: JobHandler<'competitor_announcement_dispatch'> = async (
  job,
  { logger, supabase },
) => {
  const payload: JobPayloadMap['competitor_announcement_dispatch'] = job.payload;
  const log = logger ?? console;
  const { campaignId } = payload;

  if (!campaignId) {
    return { status: 'failed', error: 'Missing campaignId in job payload' };
  }

  try {
    // ---- 1. Load campaign ----
    const { data: campaign, error: campaignError } = await supabase
      .from('competitor_announcement_campaigns')
      .select('id, subject, body_html, status, audience')
      .eq('id', campaignId)
      .single<CampaignRow>();

    if (campaignError || !campaign) {
      log.error('[competitor-announcement-dispatch] Campaign not found', {
        campaignId,
        error: campaignError?.message,
      });
      return { status: 'failed', error: `Campaign not found: ${campaignId}` };
    }

    if (campaign.status !== 'pending') {
      log.info('[competitor-announcement-dispatch] Campaign not in pending status, skipping', {
        campaignId,
        currentStatus: campaign.status,
      });
      return {
        status: 'succeeded',
        output: { campaignId, skipped: true, reason: `Campaign status is '${campaign.status}', expected 'pending'` },
      };
    }

    // ---- 2. Load queued recipients from the audience's table ----
    // Table names stay literal so scripts/db-roles/scan.ts can inventory each operation.
    const toCoaches = campaign.audience === 'coaches';
    const source = ANNOUNCEMENT_RECIPIENTS[toCoaches ? 'coaches' : 'competitors'];
    const updateRecipients = (patch: Record<string, unknown>) => toCoaches
      ? supabase.from('coach_announcement_recipients').update(patch)
      : supabase.from('competitor_announcement_recipients').update(patch);
    let recipients: RecipientRow[];
    try {
      recipients = await fetchAllRows<RecipientRow>(() => (toCoaches
        ? supabase.from('coach_announcement_recipients').select('id, coach_id, email, status', { count: 'exact' })
        : supabase.from('competitor_announcement_recipients').select('id, competitor_id, email, status', { count: 'exact' }))
        .eq('campaign_id', campaignId)
        .eq('status', 'queued')
        .order('id'));
    } catch {
      log.error('[competitor-announcement-dispatch] Failed to load recipients', { campaignId });
      return { status: 'failed', error: 'Failed to load recipients' };
    }

    if (recipients.length === 0) {
      log.info('[competitor-announcement-dispatch] No queued recipients, marking campaign as sent', {
        campaignId,
      });

      await supabase
        .from('competitor_announcement_campaigns')
        .update({ status: 'sent', completed_at: new Date().toISOString() })
        .eq('id', campaignId);

      return {
        status: 'succeeded',
        output: { campaignId, sent: 0, reason: 'No queued recipients' },
      };
    }

    log.info('[competitor-announcement-dispatch] Processing campaign', {
      campaignId,
      recipientCount: recipients.length,
    });

    // ---- 3. Read SendGrid config ----
    const sendgridApiKey = await readCredential('sendgridMail', 'coach_app');

    const fromEmail = readEnv('SENDGRID_FROM_EMAIL') || 'noreply@example.com';
    const fromName = readEnv('SENDGRID_FROM_NAME') || 'Coach Dashboard';

    // ---- 4. Build personalizations and send in batches ----
    const batches: RecipientRow[][] = [];
    for (let i = 0; i < recipients.length; i += SENDGRID_BATCH_SIZE) {
      batches.push(recipients.slice(i, i + SENDGRID_BATCH_SIZE));
    }

    log.info('[competitor-announcement-dispatch] Sending batches', {
      campaignId,
      totalRecipients: recipients.length,
      batchCount: batches.length,
    });

    let totalSent = 0;
    let batchFailure = false;

    for (let batchIndex = 0; batchIndex < batches.length; batchIndex++) {
      const batch = batches[batchIndex];

      const personalizations = batch.map((r) => ({
        to: [{ email: r.email }],
        custom_args: {
          email_type: source.emailType,
          campaign_id: campaignId,
          [source.idColumn]: r[source.idColumn],
        },
      }));

      const sendgridPayload: Record<string, unknown> = {
        personalizations,
        from: {
          email: fromEmail,
          name: fromName,
        },
        subject: campaign.subject,
        content: [{ type: 'text/html', value: campaign.body_html }],
        tracking_settings: UNTRACKED_LINKS,
      };

      // Include unsubscribe group if configured
      const unsubscribeGroupId = readEnv('SENDGRID_UNSUBSCRIBE_GROUP_ID');
      if (unsubscribeGroupId && parseInt(unsubscribeGroupId, 10) > 0) {
        sendgridPayload.asm = { group_id: parseInt(unsubscribeGroupId, 10) };
      }

      try {
        const response = await fetch('https://api.sendgrid.com/v3/mail/send', {
          method: 'POST',
          redirect: 'error',
          headers: {
            Authorization: `Bearer ${sendgridApiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(sendgridPayload),
        });

        if (response.status === 202) {
          totalSent += batch.length;
          log.info('[competitor-announcement-dispatch] Batch sent successfully', {
            campaignId,
            batchIndex,
            batchSize: batch.length,
          });
        } else {
          await response.body?.cancel().catch(() => {});
          log.error('[competitor-announcement-dispatch] SendGrid API error', {
            campaignId,
            batchIndex,
            status: response.status,
          });

          // Mark all recipients in this batch and remaining batches as failed
          const failedRecipientIds = batches
            .slice(batchIndex)
            .flat()
            .map((r) => r.id);

          await updateRecipients({
              status: 'failed' as string,
              error: `SendGrid API error: ${response.status}`,
              updated_at: new Date().toISOString(),
            })
            .in('id', failedRecipientIds);

          await supabase
            .from('competitor_announcement_campaigns')
            .update({ status: 'failed' })
            .eq('id', campaignId);

          batchFailure = true;
          break;
        }
      } catch {
        log.error('[competitor-announcement-dispatch] Network error calling SendGrid', {
          campaignId,
          batchIndex,
        });

        // Mark remaining recipients as failed
        const failedRecipientIds = batches
          .slice(batchIndex)
          .flat()
          .map((r) => r.id);

        await updateRecipients({
            status: 'failed' as string,
            error: 'SendGrid network request failed',
            updated_at: new Date().toISOString(),
          })
          .in('id', failedRecipientIds);

        await supabase
          .from('competitor_announcement_campaigns')
          .update({ status: 'failed' })
          .eq('id', campaignId);

        batchFailure = true;
        break;
      }
    }

    if (batchFailure) {
      return {
        status: 'failed',
        error: `Campaign ${campaignId} failed during SendGrid dispatch. ${totalSent} recipients sent before failure.`,
      };
    }

    // ---- 5. All batches succeeded — finalize campaign ----
    // Transition remaining 'queued' recipients to 'unconfirmed' (dispatched to
    // SendGrid but no delivery webhook received yet). This avoids campaigns
    // getting stuck in 'sending' when providers like Yahoo/AOL never fire events.
    const { error: unconfirmedErr } = await updateRecipients({ status: 'unconfirmed', updated_at: new Date().toISOString() })
      .eq('campaign_id', campaignId)
      .eq('status', 'queued');

    if (unconfirmedErr) {
      log.error('[competitor-announcement-dispatch] Failed to mark recipients as unconfirmed', {
        campaignId,
        error: unconfirmedErr.message,
      });
      // Non-fatal: fall back to 'sending' so webhooks can still close it
      await supabase
        .from('competitor_announcement_campaigns')
        .update({ status: 'sending' })
        .eq('id', campaignId);
    } else {
      // Mark campaign as complete immediately
      await supabase
        .from('competitor_announcement_campaigns')
        .update({ status: 'sent', completed_at: new Date().toISOString() })
        .eq('id', campaignId);
    }

    log.info('[competitor-announcement-dispatch] Campaign dispatched successfully', {
      campaignId,
      totalSent,
    });

    return {
      status: 'succeeded',
      output: { campaignId, sent: totalSent },
    };
  } catch (error) {
    if (error instanceof CredentialUnavailableError) {
      return { status: 'failed', error: 'SendGrid credential unavailable', retryInMs: 60_000 };
    }
    log.error('[competitor-announcement-dispatch] Job failed with unexpected error', { campaignId });
    return { status: 'failed', error: 'Unexpected error dispatching campaign' };
  }
};
