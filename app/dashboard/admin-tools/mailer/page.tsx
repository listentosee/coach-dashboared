import { redirect } from 'next/navigation';
import { z } from 'zod';
import { createServerClient } from '@/lib/supabase/server';
import { createScopedServerClient } from '@/lib/supabase/scoped-server';
import type { CampaignRow } from '@/components/dashboard/admin/campaign-status-table';
import { MailerDashboardClient } from './mailer-dashboard-client';

export const dynamic = 'force-dynamic';

const historyLimit = 50;
const campaignIdsSchema = z.array(z.string().uuid()).max(historyLimit);
const count = z.number().int().nonnegative();
const historyStatsRow = z.object({
  campaign_id: z.string().uuid(),
  total_recipients: count,
  total_unconfirmed: count,
  total_delivered: count,
  total_bounced: count,
  total_dropped: count,
  total_blocked: count,
  total_skipped: count,
  total_opened: count,
  total_clicked: count,
}).strict();
const historyStatsSchema = z.array(historyStatsRow).max(historyLimit);
type CampaignStats = Omit<z.infer<typeof historyStatsRow>, 'campaign_id'>;

function MailerLoadError() {
  return (
    <div className="container mx-auto py-6 px-4 space-y-6">
      <h1 className="text-3xl font-bold text-meta-light">Mailer Dashboard</h1>
      <p role="alert" className="text-meta-light">Failed to load mailer dashboard.</p>
    </div>
  );
}

export default async function MailerDashboardPage() {
  const supabase = createServerClient();

  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) {
    redirect('/auth/login');
  }

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .maybeSingle();

  if (profileError) return <MailerLoadError />;
  if (profile?.role !== 'admin') {
    redirect('/dashboard');
  }

  try {
    const [coaches, drafts, history] = await Promise.all([
      supabase.from('profiles')
        .select('id, full_name, email')
        .eq('role', 'coach')
        .order('full_name'),
      supabase.from('competitor_announcement_campaigns')
        .select('id, subject, body_markdown, created_at')
        .eq('status', 'draft')
        .order('created_at', { ascending: false }),
      supabase.from('competitor_announcement_campaigns')
        .select('id, subject, body_markdown, status, created_at, completed_at')
        .neq('status', 'draft')
        .order('created_at', { ascending: false })
        .limit(historyLimit),
    ]);
    if (coaches.error || drafts.error || history.error) return <MailerLoadError />;

    const historyRows = history.data ?? [];
    const parsedIds = campaignIdsSchema.safeParse(historyRows.map((campaign) => campaign.id));
    if (!parsedIds.success || new Set(parsedIds.data).size !== parsedIds.data.length) return <MailerLoadError />;

    const statsByCampaign = new Map<string, CampaignStats>();
    if (parsedIds.data.length > 0) {
      const adminClient = await createScopedServerClient('coach_admin');
      const { data, error } = await adminClient.rpc('announcement_admin_history_stats', {
        p_actor: user.id,
        p_campaign_ids: parsedIds.data,
      });
      if (error) return <MailerLoadError />;

      const stats = historyStatsSchema.safeParse(data);
      if (!stats.success || stats.data.length !== parsedIds.data.length) return <MailerLoadError />;
      for (const { campaign_id, ...counts } of stats.data) {
        statsByCampaign.set(campaign_id, counts);
      }
      if (statsByCampaign.size !== parsedIds.data.length) return <MailerLoadError />;
    }

    const campaigns: CampaignRow[] = [];
    for (const campaign of historyRows) {
      const counts = statsByCampaign.get(campaign.id);
      if (!counts) return <MailerLoadError />;
      campaigns.push({
        id: campaign.id,
        subject: campaign.subject,
        body_markdown: campaign.body_markdown ?? '',
        status: campaign.status,
        created_at: campaign.created_at,
        completed_at: campaign.completed_at,
        ...counts,
      });
    }

    return (
      <div className="container mx-auto py-6 px-4 space-y-6">
        <div>
          <h1 className="text-3xl font-bold text-meta-light">Mailer Dashboard</h1>
          <p className="text-meta-muted mt-2">
            Compose and send email announcements to game platform competitors.
          </p>
        </div>

        <MailerDashboardClient coaches={coaches.data ?? []} drafts={drafts.data ?? []} campaigns={campaigns} />
      </div>
    );
  } catch {
    return <MailerLoadError />;
  }
}
