import type { SupabaseClient } from '@supabase/supabase-js';
import { logger } from '@/lib/logging/safe-logger';

export type StudentScores =
  | { state: 'not_linked' }
  | { state: 'linked'; points: number; challenges: number; lastActivity: string | null }
  | { state: 'unavailable' };

/** The caller passes the competitor it resolved from the verified session, never an ID from a request. */
export async function readStudentScores(
  supabase: Pick<SupabaseClient, 'from'>,
  competitorId: string,
): Promise<StudentScores> {
  try {
    // The table has no unique rule on competitor_id, so take the newest row.
    const { data, error } = await supabase.from('game_platform_stats')
      .select('challenges_completed, total_score, last_activity')
      .eq('competitor_id', competitorId)
      .order('last_activity', { ascending: false, nullsFirst: false })
      .limit(1)
      .maybeSingle();
    if (!error) {
      return data
        ? { state: 'linked', points: data.total_score ?? 0, challenges: data.challenges_completed ?? 0, lastActivity: data.last_activity }
        : { state: 'not_linked' };
    }
  } catch {
    // A failed request and a database error show the student the same card.
  }
  logger.error('Student dashboard score lookup failed');
  return { state: 'unavailable' };
}
