import { excludeDisabledCoaches } from '@/lib/coaches/disabled';
import { redirect } from 'next/navigation';
import { createServerClient } from '@/lib/supabase/server';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { getServiceRoleSupabaseClient } from '@/lib/jobs/supabase';
import { type CampaignRow } from '@/components/dashboard/admin/campaign-status-table';
import { MailerDashboardClient } from './mailer-dashboard-client';
import { loadDashboardCounts } from '@/lib/messaging/dashboard-announcement-stats';
import { loadCoachPickerOptions } from '@/lib/messaging/coach-announcement';
import type { DraftOption } from '@/components/dashboard/admin/mailer-composer';
import { logger } from '@/lib/logging/safe-logger';
import { PageToolbar } from '@/components/dashboard/page-toolbar';

export const dynamic = 'force-dynamic';

export default async function MailerDashboardPage() {
  const supabase = createServerClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    redirect('/auth/login');
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();

  if (!profile || profile.role !== 'admin') {
    redirect('/dashboard');
  }

  // Fetch coaches for the composer filter dropdown
  const { data: coaches } = await excludeDisabledCoaches(
    supabase
      .from('profiles')
      .select('id, full_name, email')
      .eq('role', 'coach'),
  ).order('full_name');

  const coachRows = (coaches as { id: string; full_name: string | null; email: string | null }[] | null) ?? [];

  const serviceSupabase = getServiceRoleSupabaseClient();

  // Coaches and assistants for Coaches mode. A failure must not take down the rest of the Mailer.
  const coachOptions = await loadCoachPickerOptions(serviceSupabase).catch(() => {
    logger.error('[mailer] Failed to load the coach picker list');
    return null;
  });

  // Fetch drafts for the composer
  const { data: rawDrafts } = await serviceSupabase
    .from('competitor_announcement_campaigns')
    .select('id, subject, body_markdown, created_at, audience, post_to_inbox, send_email, coach_recipient_ids')
    .eq('status', 'draft')
    .order('created_at', { ascending: false });

  const draftRows = (rawDrafts as DraftOption[] | null) ?? [];

  // Fetch campaign history with stats (exclude drafts)
  const { data: rawCampaigns } = await serviceSupabase
    .from('competitor_announcement_campaigns')
    .select('id, subject, body_markdown, status, created_at, completed_at, post_to_dashboard, audience, post_to_inbox, send_email, coach_recipient_ids')
    .neq('status', 'draft')
    .order('created_at', { ascending: false })
    .limit(50);

  const dashboardIds = (rawCampaigns ?? []).filter((c) => c.post_to_dashboard).map((c) => c.id);
  const dashboardById = await loadDashboardCounts(serviceSupabase, dashboardIds);

  const campaigns: CampaignRow[] = [];
  for (const c of rawCampaigns ?? []) {
    const { data: stats } = await serviceSupabase.rpc('get_campaign_stats', {
      p_campaign_id: c.id,
    });
    const s = Array.isArray(stats) ? stats[0] : stats;
    campaigns.push({
      id: c.id,
      subject: c.subject,
      body_markdown: c.body_markdown ?? '',
      status: c.status,
      created_at: c.created_at,
      completed_at: c.completed_at,
      audience: c.audience,
      post_to_inbox: c.post_to_inbox,
      send_email: c.send_email,
      coach_recipient_ids: c.coach_recipient_ids,
      dashboard: c.post_to_dashboard ? dashboardById.get(c.id) ?? 'unavailable' : null,
      total_recipients: Number(s?.total_recipients ?? 0),
      total_unconfirmed: Number(s?.total_unconfirmed ?? 0),
      total_delivered: Number(s?.total_delivered ?? 0),
      total_bounced: Number(s?.total_bounced ?? 0),
      total_dropped: Number(s?.total_dropped ?? 0),
      total_blocked: Number(s?.total_blocked ?? 0),
      total_skipped: Number(s?.total_skipped ?? 0),
      total_opened: Number(s?.total_opened ?? 0),
      total_clicked: Number(s?.total_clicked ?? 0),
    });
  }

  return (
    <div className="container mx-auto py-6 px-4 space-y-6">
      <PageToolbar title="Mailer Dashboard" />

      <MailerDashboardClient coaches={coachRows} coachOptions={coachOptions} drafts={draftRows} campaigns={campaigns} />
    </div>
  );
}
