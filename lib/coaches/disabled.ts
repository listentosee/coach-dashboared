import type { AnySupabaseClient } from '@/lib/integrations/game-platform/repository';

export const COACH_DISABLED_SKIP = 'coach_disabled';

export function excludeDisabledCoaches<Q extends { is(column: string, value: null): Q }>(query: Q): Q {
  return query.is('disabled_at', null);
}

export async function isCoachDisabled(supabase: AnySupabaseClient, coachId: string): Promise<boolean> {
  try {
    const { data, error } = await supabase.from('profiles')
      .select('disabled_at')
      .eq('id', coachId)
      .maybeSingle();
    return Boolean(error) || data?.disabled_at !== null;
  } catch {
    return true;
  }
}
