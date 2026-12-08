import { excludeDisabledCoaches } from '@/lib/coaches/disabled';
import type { AnySupabaseClient } from '@/lib/integrations/game-platform/repository';

export const OPEN_ASSISTANT_STATUSES = ['invited', 'active'] as const;

export async function loadOpenAssistantIds(supabase: AnySupabaseClient): Promise<Set<string>> {
  const ids = new Set<string>();
  const pageSize = 500;
  let after: string | null = null;

  for (;;) {
    let query = supabase.from('coach_assistants')
      .select('assistant_id')
      .in('status', OPEN_ASSISTANT_STATUSES)
      .not('assistant_id', 'is', null)
      .order('assistant_id');
    if (after) query = query.gt('assistant_id', after);

    const { data, error } = await query.limit(pageSize);
    if (error) throw error;
    const rows = data ?? [];
    for (const row of rows) {
      if (row.assistant_id) ids.add(row.assistant_id);
    }
    if (rows.length < pageSize) return ids;
    after = rows.at(-1)?.assistant_id ?? null;
    if (!after) return ids;
  }
}

function enabledCoachCount(supabase: AnySupabaseClient) {
  return excludeDisabledCoaches(supabase.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'coach'));
}

export async function countRosterCoaches(supabase: AnySupabaseClient, openAssistantIds: ReadonlySet<string>): Promise<number> {
  const { count, error } = await enabledCoachCount(supabase);
  if (error) throw error;

  // Count only the enabled coaches among the linked profiles. Small batches
  // keep the ID filter below request URL limits while retaining exact counts.
  const ids = Array.from(openAssistantIds);
  const batchSize = 100;
  let assistantCount = 0;
  for (let start = 0; start < ids.length; start += batchSize) {
    const result = await enabledCoachCount(supabase).in('id', ids.slice(start, start + batchSize));
    if (result.error) throw result.error;
    assistantCount += result.count ?? 0;
  }
  return Math.max(0, (count ?? 0) - assistantCount);
}
