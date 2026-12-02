// lib/reports/work-based-learning-hours.ts
import type { SupabaseClient } from '@supabase/supabase-js';
import { verifiedSyncedUserId, type GamePlatformProfileRecord } from '@/lib/integrations/game-platform/repository';
import { resolveWblPeriod, type WblPeriod } from '@/lib/reports/wbl-periods';
import {
  fetchWblRows, groupWblRows, summarizeWbl,
  DEFAULT_WBL_PARAMS,
  type WblParams, type WblStudent, type WblSummary, type RosterEntry,
} from '@/lib/integrations/game-platform/work-based-learning-hours';

export interface WblReport {
  period: WblPeriod;
  params: WblParams;
  coach: { id: string; name: string | null; school: string | null } | null;
  division: string; // 'all' | division enum
  students: WblStudent[];
  summary: WblSummary;
  generatedAt: string; // ISO
}

export const WBL_DIVISION_FILTERS = ['all', 'middle_school', 'high_school', 'college'] as const;

const coachProfileColumns = 'id, role, full_name, school_name';

/** Resolves the verified actor's roster and activity through their cookie session. */
export async function loadWblReport(opts: {
  client: SupabaseClient;
  actorId: string;
  actingCoachId: string | null;
  periodSlug: string | null | undefined;
  division?: string;
  params?: WblParams;
  generatedAt?: string;
}): Promise<WblReport> {
  const period = resolveWblPeriod(opts.periodSlug);
  const params = opts.params ?? DEFAULT_WBL_PARAMS;
  const division = opts.division && (WBL_DIVISION_FILTERS as readonly string[]).includes(opts.division)
    ? opts.division : 'all';
  const generatedAt = opts.generatedAt ?? new Date().toISOString();

  const empty: WblReport = {
    period, params, coach: null, division,
    students: [], summary: summarizeWbl([]), generatedAt,
  };
  const { client } = opts;
  const { data: actor, error: actorError } = await client.from('profiles')
    .select(coachProfileColumns).eq('id', opts.actorId).maybeSingle();
  if (actorError) throw actorError;
  if (!actor || (actor.role !== 'coach' && actor.role !== 'admin')) return empty;

  let coachProfile = actor;
  if (actor.role === 'admin') {
    if (!opts.actingCoachId) return empty;

    const { data: selectedCoach, error: profileError } = await client.from('profiles')
      .select(coachProfileColumns).eq('id', opts.actingCoachId).eq('role', 'coach').maybeSingle();
    if (profileError) throw profileError;
    if (!selectedCoach) return empty;

    coachProfile = selectedCoach;
  }

  // Division filters apply to the resolved coach's RLS-scoped roster.
  let rosterQuery = client.from('competitors')
    .select('id, first_name, last_name, division, game_platform_id')
    .eq('coach_id', coachProfile.id);
  if (division !== 'all') rosterQuery = rosterQuery.eq('division', division);
  const { data: competitors, error: rosterErr } = await rosterQuery;
  if (rosterErr) throw rosterErr;

  const competitorIds = (competitors ?? []).map((c) => c.id);

  // Use the same server-owned bindings as the invoker RPC's activity policies.
  const mappingByCompetitor = new Map<string, Pick<GamePlatformProfileRecord, 'competitor_id' | 'synced_user_id' | 'metactf_role' | 'metactf_user_id'>>();
  if (competitorIds.length) {
    const { data: mappings, error: mappingError } = await client
      .from('game_platform_profiles').select('competitor_id, synced_user_id, metactf_role, metactf_user_id')
      .in('competitor_id', competitorIds);
    if (mappingError) throw mappingError;

    for (const m of mappings ?? []) {
      if (m.competitor_id) mappingByCompetitor.set(m.competitor_id, m);
    }
  }

  const roster: RosterEntry[] = (competitors ?? []).map((c) => ({
    competitorId: c.id,
    firstName: c.first_name ?? '',
    lastName: c.last_name ?? '',
    division: c.division ?? null,
    syncedUserId: verifiedSyncedUserId(c, mappingByCompetitor.get(c.id)),
  }));

  const syncedUserIds = Array.from(
    new Set(roster.map((r) => r.syncedUserId).filter((s): s is string => Boolean(s))),
  );

  const rows = await fetchWblRows(client, syncedUserIds, period, params);
  const students = groupWblRows(rows, roster);

  return {
    period, params, division, generatedAt,
    coach: { id: coachProfile.id, name: coachProfile.full_name ?? null, school: coachProfile.school_name ?? null },
    students,
    summary: summarizeWbl(students),
  };
}
