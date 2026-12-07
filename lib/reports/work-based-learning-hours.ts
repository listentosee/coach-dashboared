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

/**
 * Resolve a coach's roster + engagement rows into a full report.
 * - userClient: RLS-scoped (auth'd) client used to read the coach's own roster.
 * - statsClient: service-role client used ONLY to run the aggregation RPC with the
 *   resolved roster's synced_user_ids (never a broad query).
 * - coachDisplay: verified name and school supplied for an admitted assistant.
 */
export async function loadWblReport(opts: {
  userClient: SupabaseClient;
  statsClient: SupabaseClient;
  coachContextId: string | null;
  coachDisplay?: { full_name: string | null; school_name: string | null } | null;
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
  if (!opts.coachContextId) return empty;

  // Coach profile (name/school for header + Methodology).
  const coachProfile = opts.coachDisplay === undefined
    ? (await opts.userClient.from('profiles')
        .select('full_name, school_name').eq('id', opts.coachContextId).single()).data
    : opts.coachDisplay;

  // Roster (RLS-scoped). Division filter applied here.
  let rosterQuery = opts.userClient
    .from('competitors')
    .select('id, first_name, last_name, division, game_platform_id')
    .eq('coach_id', opts.coachContextId);
  if (division !== 'all') rosterQuery = rosterQuery.eq('division', division);
  const { data: competitors, error: rosterErr } = await rosterQuery;
  if (rosterErr) throw rosterErr;

  const competitorIds = (competitors ?? []).map((c) => c.id);

  // Scope the elevated aggregate to the same server-owned bindings as the activity policies.
  const mappingByCompetitor = new Map<string, Pick<GamePlatformProfileRecord, 'competitor_id' | 'synced_user_id' | 'metactf_role' | 'metactf_user_id'>>();
  if (competitorIds.length) {
    const { data: mappings } = await opts.userClient
      .from('game_platform_profiles').select('competitor_id, synced_user_id, metactf_role, metactf_user_id')
      .in('competitor_id', competitorIds);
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

  const rows = await fetchWblRows(opts.statsClient, syncedUserIds, period, params);
  const students = groupWblRows(rows, roster);

  return {
    period, params, division, generatedAt,
    coach: {
      id: opts.coachContextId,
      name: coachProfile?.full_name ?? null,
      school: coachProfile?.school_name ?? null,
    },
    students,
    summary: summarizeWbl(students),
  };
}
