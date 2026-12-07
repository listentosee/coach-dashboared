import type { AnySupabaseClient } from '@/lib/integrations/game-platform/repository';

export const ADMIN_COACH_COOKIE = 'admin_coach_id';

export type ActingRoster =
  | { ok: true; ownerId: string; actor: 'coach' | 'assistant' | 'admin' }
  | { ok: false; reason: 'admin_needs_context' | 'not_a_coach' };

export async function resolveActingRoster(
  supabase: AnySupabaseClient,
  userId: string,
  adminCoachCookie: string | null,
): Promise<ActingRoster> {
  let profile: { role: string; disabled_at?: string | null };
  try {
    const { data, error } = await supabase.from('profiles')
      .select('role, disabled_at').eq('id', userId).maybeSingle();
    if (error || !data) return { ok: false, reason: 'not_a_coach' };
    profile = data;
  } catch {
    return { ok: false, reason: 'not_a_coach' };
  }

  if (profile.role === 'admin') {
    return adminCoachCookie
      ? { ok: true, ownerId: adminCoachCookie, actor: 'admin' }
      : { ok: false, reason: 'admin_needs_context' };
  }
  if (profile.role !== 'coach') return { ok: false, reason: 'not_a_coach' };

  const ownRoster = { ok: true, ownerId: userId, actor: 'coach' } as const;
  if (profile.disabled_at) return ownRoster;

  try {
    const { data, error } = await supabase.from('coach_assistants')
      .select('head_coach_id').eq('assistant_id', userId).eq('status', 'active').maybeSingle();
    if (error || !data?.head_coach_id) return ownRoster;
    return { ok: true, ownerId: data.head_coach_id, actor: 'assistant' };
  } catch {
    return ownRoster;
  }
}
