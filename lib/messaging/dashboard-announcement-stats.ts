import type { SupabaseClient } from '@supabase/supabase-js';
import { logger } from '@/lib/logging/safe-logger';

export type DashboardCounts = { students: number; seen: number };

/** Seen totals per dashboard post. A post missing from the map has no available count. */
export async function loadDashboardCounts(
  supabase: Pick<SupabaseClient, 'rpc'>,
  campaignIds: string[],
): Promise<Map<string, DashboardCounts>> {
  if (campaignIds.length === 0) return new Map();
  const { data, error } = await supabase.rpc('get_dashboard_announcement_stats', { p_campaign_ids: campaignIds });
  if (error) {
    logger.error('Dashboard announcement counts could not be loaded');
    return new Map();
  }
  const rows = (data ?? []) as { campaign_id: string; total_students: number; total_seen: number }[];
  return new Map(rows.map((row) => [
    row.campaign_id, { students: Number(row.total_students), seen: Number(row.total_seen) },
  ]));
}
