import 'server-only';

import { gameHandleEmail } from '@/lib/identity/game-handle-format';
import { logger as safeLogger } from '@/lib/logging/safe-logger';
import { readCredential } from '@/lib/secrets';
import { CredentialUnavailableError } from '@/lib/secrets/errors';
import { dedupeSolveRows } from './dedupe';
import { createFlashCtfClient, type FlashCtfClient, type FlashCtfProgress } from './flash-ctf-client';
import { GamePlatformError } from './http';
import { linkStudents, setStudentSyncError, type LinkSummary } from './linking';
import { verifiedSyncedUserId, type AnySupabaseClient, type GamePlatformProfileRecord } from './repository';
import { createSkillbitClient, type SkillbitActivity, type SkillbitClient } from './skillbit-client';
import type { SyncCode } from './sync-codes';
import { settleSyncRunOnFailure } from './sync-run';

const LABS_OVERLAP_MS = 24 * 60 * 60 * 1_000;
const DEFAULT_BATCH_SIZE = 50;
const MAX_BATCH_SIZE = 200;
const RUN_LIMIT_MS = 120_000;
const MAX_FLASH_FAILURES_IN_A_ROW = 3;

interface ServiceOptions {
  supabase: AnySupabaseClient;
  dryRun?: boolean;
  logger?: Pick<Console, 'error' | 'warn' | 'info' | 'debug'>;
}

export interface SyncCursor {
  createdAt: string;
  id: string;
}

export interface SyncStudent {
  id: string;
  createdAt: string;
  gameHandle: string | null;
  skillbitUserId: number;
  syncError: string | null;
}

export interface StudentSyncResult {
  competitorId: string;
  status: 'synced' | 'skipped_no_new_data' | 'skipped_not_linked' | 'skipped_remote_missing' | 'dry-run' | 'error';
  code: SyncCode | null;
  flash: 'read' | 'failed' | 'rate_limited' | 'off';
  unreadable: number;
}

/** The integration switch wins: while it is off, every run is a dry run. */
function isDryRun(dryRun?: boolean): boolean {
  return dryRun === true || process.env.GAME_PLATFORM_INTEGRATION_ENABLED !== 'true';
}

function normalizeChallengeCategoryLabel(raw?: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;

  switch (cleaned) {
    case 'crypto':
    case 'cryptography':
      return 'Cryptography';
    case 'foren':
    case 'forensics':
      return 'Forensics';
    case 'reven':
    case 'reverse engineering':
    case 'reversing':
      return 'Reverse Engineering';
    case 'binexp':
    case 'binary exploitation':
      return 'Binary Exploitation';
    case 'osint':
      return 'OSINT';
    case 'web':
      return 'Web';
    case 'operating systems':
    case 'operating system':
    case 'os':
      return 'Operating Systems';
    case 'misc':
    case 'miscellaneous':
      return 'Miscellaneous';
    default:
      return cleaned.replace(/\b\w/g, (match) => match.toUpperCase());
  }
}

const OTHER_CATEGORY = 'Other';

function unixToIso(seconds: number | undefined): string | null {
  const date = new Date((seconds || NaN) * 1_000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function labsSolveRows(student: SyncStudent, activity: SkillbitActivity, writeAfter: number) {
  return dedupeSolveRows(activity.solves.filter((solve) => Date.parse(solve.timestamp) > writeAfter).map((solve) => ({
    synced_user_id: student.id,
    metactf_user_id: student.skillbitUserId,
    challenge_solve_id: solve.id,
    challenge_id: solve.challengeId,
    challenge_title: solve.challengeName,
    challenge_category: normalizeChallengeCategoryLabel(solve.category) ?? OTHER_CATEGORY,
    challenge_points: solve.points,
    solved_at: solve.timestamp,
    source: 'odl',
    event_key: '',
    raw_payload: solve.raw,
  })));
}

/** metactf_user_id stays empty: the linked number is SkillBit's, and MetaCTF has its own. */
function flashRows(student: SyncStudent, progress: FlashCtfProgress | null) {
  const entries = (progress?.flash_ctfs ?? [])
    .map((entry) => ({ entry, eventId: `${entry.flash_ctf_name}:${entry.flash_ctf_time_start_unix}` }));
  const events = entries.map(({ entry, eventId }) => ({
    synced_user_id: student.id,
    metactf_user_id: null,
    event_id: eventId,
    flash_ctf_name: entry.flash_ctf_name,
    challenges_solved: entry.challenges_solved,
    points_earned: entry.points_earned,
    rank: entry.rank,
    max_points_possible: entry.max_points_possible ?? null,
    started_at: unixToIso(entry.flash_ctf_time_start_unix),
    ended_at: unixToIso(entry.flash_ctf_time_end_unix),
    raw_payload: entry,
  }));
  const solves = entries.flatMap(({ entry, eventId }) => entry.challenge_solves.map((solve) => ({
    synced_user_id: student.id,
    metactf_user_id: null,
    challenge_solve_id: solve.challenge_solve_id,
    challenge_id: solve.challenge_id,
    challenge_title: solve.challenge_title,
    challenge_category: normalizeChallengeCategoryLabel(solve.challenge_category) ?? OTHER_CATEGORY,
    challenge_points: solve.challenge_points,
    solved_at: unixToIso(solve.timestamp_unix),
    source: 'flash_ctf',
    event_key: eventId,
    raw_payload: solve,
  })));
  return { events: [...new Map(events.map((event) => [event.event_id, event])).values()], solves: dedupeSolveRows(solves) };
}

async function upsertRows(supabase: AnySupabaseClient, table: string, rows: object[], onConflict: string): Promise<boolean> {
  if (!rows.length) return true;
  const { error } = await supabase.from(table).upsert(rows, { onConflict });
  return !error;
}

const SOLVE_KEY = 'synced_user_id,source,event_key,challenge_solve_id';

/** A refused key or a long rate limit fails every later call too, so it stops the whole run. */
function stopsTheRun(error: unknown): boolean {
  return error instanceof GamePlatformError && ['unauthorized', 'forbidden', 'rate_limited'].includes(error.kind);
}

/**
 * Reads one linked student from both systems. Each system keeps its own result: a failure in one
 * leaves the other's rows and timestamp alone.
 */
export async function syncStudentScores({ supabase, skillbit, flash, student, forceFullSync }: {
  supabase: AnySupabaseClient;
  skillbit: SkillbitClient;
  flash: FlashCtfClient | null;
  student: SyncStudent;
  forceFullSync: boolean;
}): Promise<StudentSyncResult> {
  const startedAt = new Date().toISOString();
  const { data: previous, error: stateError } = await supabase.from('game_platform_sync_state')
    .select('last_odl_synced_at').eq('synced_user_id', student.id).maybeSingle();
  if (stateError) throw new Error('Could not read the sync state');

  let activity: SkillbitActivity | null = null;
  let labsCode: 'skillbit_user_missing' | 'skillbit_unavailable' | null = null;
  try {
    activity = await skillbit.listActivity(student.skillbitUserId);
  } catch (error) {
    if (!(error instanceof GamePlatformError)) throw error;
    if (error.kind === 'not_found' || (error.kind === 'forbidden' && error.code === 'OUT_OF_SCOPE')) {
      labsCode = 'skillbit_user_missing';
    } else if (stopsTheRun(error)) {
      throw error;
    } else {
      labsCode = 'skillbit_unavailable';
    }
  }

  let progress: FlashCtfProgress | null = null;
  let flashResult: StudentSyncResult['flash'] = 'off';
  if (flash && student.gameHandle) {
    try {
      progress = await flash.getProgressByEmail(gameHandleEmail(student.gameHandle));
      flashResult = 'read';
    } catch (error) {
      if (!(error instanceof GamePlatformError)) throw error;
      flashResult = error.kind === 'rate_limited' ? 'rate_limited' : 'failed';
    }
  }

  const lastLabsSync = previous?.last_odl_synced_at ? Date.parse(previous.last_odl_synced_at) : null;
  const writeAfter = forceFullSync || lastLabsSync === null ? -Infinity : lastLabsSync - LABS_OVERLAP_MS;
  const labsRows = activity ? labsSolveRows(student, activity, writeAfter) : [];
  const flashCtf = flashRows(student, progress);

  const labsWritten = await upsertRows(supabase, 'game_platform_challenge_solves', labsRows, SOLVE_KEY);
  const flashWritten = await upsertRows(supabase, 'game_platform_challenge_solves', flashCtf.solves, SOLVE_KEY)
    && await upsertRows(supabase, 'game_platform_flash_ctf_events', flashCtf.events, 'synced_user_id,event_id');

  // A mismatch stays until linking sees the numbers agree again.
  const hasMismatch = student.syncError === ('skillbit_identity_mismatch' satisfies SyncCode);
  let studentWritten = true;
  if (labsCode === 'skillbit_user_missing' && !hasMismatch && student.syncError !== labsCode) {
    studentWritten = await setStudentSyncError(supabase, student.id, labsCode).then(() => true, () => false);
  } else if (activity && labsWritten) {
    const clearError = student.syncError !== null && !hasMismatch;
    const competitor = await supabase.from('competitors')
      .update({ game_platform_synced_at: startedAt, ...(clearError ? { game_platform_sync_error: null } : {}) }).eq('id', student.id);
    const mapping = await supabase.from('game_platform_profiles')
      .update({ last_synced_at: startedAt, updated_at: startedAt, ...(clearError ? { sync_error: null } : {}) }).eq('competitor_id', student.id);
    studentWritten = !competitor.error && !mapping.error;
  }

  const flashCode = flashResult === 'failed' || flashResult === 'rate_limited' ? 'flash_ctf_failed' as const : null;
  const unreadable = activity?.unreadable ?? 0;
  const wroteRows = (labsWritten && labsRows.length > 0)
    || (flashWritten && flashCtf.solves.length + flashCtf.events.length > 0);
  let writeFailed = !labsWritten || !flashWritten || !studentWritten;

  // Only the columns this run knows. It may set the totals flag; only the totals job clears it.
  const { error: saveError } = await supabase.from('game_platform_sync_state').upsert({
    synced_user_id: student.id,
    last_attempt_at: startedAt,
    last_result: writeFailed || labsCode ? 'failure' : 'success',
    error_message: writeFailed ? 'sync_write_failed' satisfies SyncCode : labsCode ?? flashCode,
    updated_at: startedAt,
    ...(activity && labsWritten && studentWritten && unreadable === 0 ? { last_odl_synced_at: startedAt } : {}),
    ...(activity?.latestActivityAt ? { last_remote_accessed_at: activity.latestActivityAt } : {}),
    ...(flashResult === 'read' && flashWritten ? { last_flash_ctf_synced_at: startedAt } : {}),
    ...(wroteRows ? { needs_totals_refresh: true } : {}),
  });
  writeFailed ||= Boolean(saveError);

  const result = { competitorId: student.id, flash: flashResult, unreadable };
  if (writeFailed) return { ...result, status: 'error', code: 'sync_write_failed' };
  if (labsCode === 'skillbit_user_missing') return { ...result, status: 'skipped_remote_missing', code: labsCode };
  if (labsCode) return { ...result, status: 'error', code: labsCode };
  return { ...result, status: wroteRows ? 'synced' : 'skipped_no_new_data', code: flashCode };
}

async function getOrCreateStatsRow(
  supabase: AnySupabaseClient,
  competitorId: string,
) {
  const { data, error } = await supabase
    .from('game_platform_stats')
    .select('id')
    .eq('competitor_id', competitorId)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to load existing stats row: ${error.message}`);
  }

  return data;
}

export interface RefreshCompetitorTotalsParams extends ServiceOptions {
  competitorId: string;
  syncedUserId: string;
}

export async function refreshCompetitorTotals({
  supabase,
  competitorId,
  syncedUserId,
  dryRun,
  logger,
}: RefreshCompetitorTotalsParams): Promise<void> {
  const effectiveDryRun = isDryRun(dryRun);

  if (effectiveDryRun) {
    logger?.info?.(`[DRY RUN] Would refresh totals for ${syncedUserId}`);
    return;
  }

  const statsClient = supabase;

  const { data: solveRows, error: solveError } = await statsClient
    .from('game_platform_challenge_solves')
    .select('challenge_points, solved_at')
    .eq('synced_user_id', syncedUserId);

  if (solveError) {
    throw new Error(`Failed to load challenge solves for totals refresh: ${solveError.message}`);
  }

  const totalChallenges = solveRows?.length ?? 0;
  const totalPoints = (solveRows || []).reduce((sum, row) => sum + (row.challenge_points ?? 0), 0);
  const lastSolveAt = (solveRows || []).reduce<string | null>((latest, row) => {
    if (!row.solved_at) return latest;
    if (!latest || row.solved_at > latest) return row.solved_at;
    return latest;
  }, null);

  const { data: flashRows, error: flashError } = await statsClient
    .from('game_platform_flash_ctf_events')
    .select('challenges_solved, started_at')
    .eq('synced_user_id', syncedUserId);

  if (flashError) {
    throw new Error(`Failed to load Flash CTF events for totals refresh: ${flashError.message}`);
  }

  const monthlyCtfChallenges = (flashRows || []).reduce(
    (sum, row) => sum + (row.challenges_solved ?? 0),
    0,
  );
  const lastFlashAt = (flashRows || []).reduce<string | null>((latest, row) => {
    if (!row.started_at) return latest;
    if (!latest || row.started_at > latest) return row.started_at;
    return latest;
  }, null);

  // Update totals in game_platform_stats
  const existing = await getOrCreateStatsRow(statsClient, competitorId);

  const lastActivity = lastSolveAt && lastFlashAt
    ? (lastSolveAt > lastFlashAt ? lastSolveAt : lastFlashAt)
    : (lastSolveAt ?? lastFlashAt ?? null);

  const totalsPayload: any = {
    challenges_completed: totalChallenges,
    monthly_ctf_challenges: monthlyCtfChallenges,
    total_score: totalPoints,
    last_activity: lastActivity,
    updated_at: new Date().toISOString(),
  };

  if (existing?.id) {
    const { error: updateError } = await statsClient
      .from('game_platform_stats')
      .update(totalsPayload)
      .eq('id', existing.id);
    if (updateError) {
      throw new Error(`Failed to update totals: ${updateError.message}`);
    }
  } else {
    const { error: insertError } = await statsClient
      .from('game_platform_stats')
      .insert({
        competitor_id: competitorId,
        ...totalsPayload,
      });
    if (insertError) {
      throw new Error(`Failed to insert totals: ${insertError.message}`);
    }
  }

  // Clear the refresh flag on success
  const { error: clearFlagError } = await statsClient
    .from('game_platform_sync_state')
    .update({ needs_totals_refresh: false })
    .eq('synced_user_id', syncedUserId);

  if (clearFlagError) {
    logger?.warn?.(`Failed to clear totals refresh flag for ${syncedUserId}`, { error: clearFlagError });
  }

  logger?.info?.(`Refreshed totals for ${syncedUserId} from local solves: ${totalChallenges} challenges, ${totalPoints} points`);
}

export interface SweepPendingTotalsRefreshParams extends ServiceOptions {
  coachId?: string | null;
  batchSize?: number;
  forceAll?: boolean;
  cursor?: { id: string } | null;
}

export async function sweepPendingTotalsRefresh({
  supabase,
  dryRun,
  logger,
  coachId,
  batchSize = 100,
  forceAll = false,
  cursor = null,
}: SweepPendingTotalsRefreshParams) {
  const effectiveDryRun = isDryRun(dryRun);
  const statsClient = supabase;

  if (forceAll) {
    let competitorQuery = supabase
      .from('competitors')
      .select('id, game_platform_id')
      .not('game_platform_id', 'is', null)
      .order('id', { ascending: true })
      .limit(batchSize);

    if (coachId) {
      competitorQuery = competitorQuery.eq('coach_id', coachId);
    }

    if (cursor?.id) {
      competitorQuery = competitorQuery.gt('id', cursor.id);
    }

    const { data: competitors, error: competitorError } = await competitorQuery;
    if (competitorError) {
      throw new Error(`Failed to load competitors for force totals sweep: ${competitorError.message}`);
    }

    if (!competitors || competitors.length === 0) {
      logger?.info?.('No competitors found for force totals sweep');
      return {
        total: 0,
        refreshed: 0,
        failed: 0,
        results: [],
        nextCursor: null as { id: string } | null,
      };
    }

    const results: Array<{ syncedUserId: string; status: 'success' | 'failed'; error?: string }> = [];
    let refreshed = 0;
    let failed = 0;

    for (const competitor of competitors) {
      if (!competitor.game_platform_id) continue;
      try {
        await refreshCompetitorTotals({
          supabase,
                  competitorId: competitor.id,
          syncedUserId: competitor.game_platform_id,
          dryRun: effectiveDryRun,
          logger,
        });
        results.push({ syncedUserId: competitor.game_platform_id, status: 'success' });
        refreshed++;
      } catch (err: any) {
        logger?.error?.(`Failed to refresh totals for ${competitor.game_platform_id}`, { error: err });
        results.push({
          syncedUserId: competitor.game_platform_id,
          status: 'failed',
          error: err?.message ?? 'Unknown error',
        });
        failed++;
      }
    }

    const last = competitors[competitors.length - 1];
    const nextCursor = competitors.length >= batchSize && last?.id ? { id: last.id as string } : null;

    return {
      total: competitors.length,
      refreshed,
      failed,
      results,
      nextCursor,
    };
  }

  // Find all competitors needing totals refresh
  let pendingQuery = statsClient
    .from('game_platform_sync_state')
    .select('synced_user_id')
    .eq('needs_totals_refresh', true)
    .limit(batchSize);

  const { data: pendingStates, error: queryError } = await pendingQuery;

  if (queryError) {
    throw new Error(`Failed to query pending totals refresh: ${queryError.message}`);
  }

  const pendingUserIds = (pendingStates || []).map(s => s.synced_user_id);

  if (pendingUserIds.length === 0) {
    logger?.info?.('No competitors need totals refresh');
    return {
      total: 0,
      refreshed: 0,
      failed: 0,
      results: [],
      nextCursor: null as { id: string } | null,
    };
  }

  logger?.info?.(`Found ${pendingUserIds.length} competitors needing totals refresh`);

  // Map synced_user_id back to competitor_id
  let competitorQuery = supabase
    .from('competitors')
    .select('id, game_platform_id')
    .in('game_platform_id', pendingUserIds);

  if (coachId) {
    competitorQuery = competitorQuery.eq('coach_id', coachId);
  }

  const { data: competitors, error: competitorError } = await competitorQuery;

  if (competitorError) {
    throw new Error(`Failed to load competitors for refresh: ${competitorError.message}`);
  }

  const results: Array<{ syncedUserId: string; status: 'success' | 'failed'; error?: string }> = [];
  let refreshed = 0;
  let failed = 0;

  for (const competitor of competitors || []) {
    if (!competitor.game_platform_id) continue;

    try {
      await refreshCompetitorTotals({
        supabase,
              competitorId: competitor.id,
        syncedUserId: competitor.game_platform_id,
        dryRun: effectiveDryRun,
        logger,
      });
      results.push({ syncedUserId: competitor.game_platform_id, status: 'success' });
      refreshed++;
    } catch (err: any) {
      logger?.error?.(`Failed to refresh totals for ${competitor.game_platform_id}`, { error: err });
      results.push({
        syncedUserId: competitor.game_platform_id,
        status: 'failed',
        error: err?.message ?? 'Unknown error',
      });
      failed++;
      // Continue processing other competitors even if one fails
    }
  }

  return {
    total: pendingUserIds.length,
    refreshed,
    failed,
    results,
    nextCursor: null as { id: string } | null,
  };
}

function parseCursor(raw: unknown): SyncCursor | null {
  const { createdAt, id } = (raw ?? {}) as Partial<SyncCursor>;
  return typeof createdAt === 'string' && createdAt && typeof id === 'string' && id ? { createdAt, id } : null;
}

interface BatchRow {
  id: string;
  created_at: string;
  game_handle: string | null;
  game_platform_id: string | null;
  game_platform_sync_error: string | null;
}

async function fetchBatch(
  supabase: AnySupabaseClient, coachId: string | null, cursor: SyncCursor | null, batchSize: number,
): Promise<BatchRow[]> {
  let query = supabase.from('competitors')
    .select('id, created_at, game_handle, game_platform_id, game_platform_sync_error')
    .not('game_platform_id', 'is', null)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(batchSize);
  if (coachId) query = query.eq('coach_id', coachId);
  if (cursor) {
    query = query.or(`created_at.gt.${cursor.createdAt},and(created_at.eq.${cursor.createdAt},id.gt.${cursor.id})`);
  }
  const { data, error } = await query;
  if (error) throw new Error('Could not load students for the score sync');
  return (data ?? []) as BatchRow[];
}

type StudentMapping = Pick<GamePlatformProfileRecord,
  'competitor_id' | 'synced_user_id' | 'metactf_role' | 'metactf_user_id' | 'sync_error'>;

async function fetchMappings(supabase: AnySupabaseClient, rows: BatchRow[]): Promise<Map<string | null, StudentMapping>> {
  if (!rows.length) return new Map();
  const { data, error } = await supabase.from('game_platform_profiles')
    .select('competitor_id, synced_user_id, metactf_role, metactf_user_id, sync_error')
    .in('competitor_id', rows.map((row) => row.id));
  if (error) throw new Error('Could not load game platform links for the score sync');
  return new Map(((data ?? []) as StudentMapping[]).map((mapping) => [mapping.competitor_id, mapping]));
}

interface SyncClients {
  skillbit: SkillbitClient;
  flash: FlashCtfClient | null;
}

async function createClients(): Promise<SyncClients> {
  const skillbit = createSkillbitClient(await readCredential('gamePlatformApi', 'coach_app'));
  try {
    return { skillbit, flash: createFlashCtfClient(await readCredential('gamePlatformCtfApi', 'coach_app')) };
  } catch (error) {
    if (!(error instanceof CredentialUnavailableError)) throw error;
    return { skillbit, flash: null };
  }
}

/**
 * One batch: link students, then read scores for the next students after the cursor.
 * A recurring job passes allowWrap and starts again from the first student at the end of the list.
 */
export async function syncAllCompetitorGameStats({
  supabase, coachId = null, forceFullSync = false, dryRun, batchSize, cursor, allowWrap, clients, now = Date.now,
}: {
  supabase: AnySupabaseClient;
  coachId?: string | null;
  forceFullSync?: boolean;
  dryRun?: boolean;
  batchSize?: number;
  cursor?: SyncCursor | null;
  allowWrap: boolean;
  clients?: SyncClients;
  now?: () => number;
}): Promise<{
  total: number;
  synced: number;
  skipped: number;
  failed: number;
  unreadable: number;
  links: LinkSummary | null;
  codes: SyncCode[];
  results: StudentSyncResult[];
  nextCursor: SyncCursor | null;
  remaining: boolean;
  wrapped: boolean;
}> {
  const startedAt = now();
  const size = Math.max(1, Math.min(MAX_BATCH_SIZE, Math.floor(batchSize || DEFAULT_BATCH_SIZE)));
  const start = parseCursor(cursor);
  const dry = isDryRun(dryRun);

  const { data: run, error: runError } = await supabase.from('game_platform_sync_runs')
    .insert({ status: 'running', sync_type: 'wave' }).select('id').single();
  if (runError || !run) throw new Error('Could not record the sync run');

  // Any throw below marks the run row 'failed' before it propagates.
  return settleSyncRunOnFailure(supabase, run.id, async () => {
    const codes = new Set<SyncCode>();
    let links: LinkSummary | null = null;
    let active: SyncClients | null = null;

    if (!dry) {
      active = clients ?? await createClients();
      if (!active.flash) codes.add('flash_ctf_credential');
      const linking = await linkStudents({ supabase, client: active.skillbit });
      links = linking.summary;
      if (linking.code) codes.add(linking.code);
      if (links.mismatched) codes.add('skillbit_identity_mismatch');
      if (links.failed) codes.add('sync_write_failed');
    }

    let rows = await fetchBatch(supabase, coachId, start, size);
    const wrapped = rows.length === 0 && start !== null && allowWrap;
    if (wrapped) rows = await fetchBatch(supabase, coachId, null, size);
    const mappings = await fetchMappings(supabase, rows);

    const results: StudentSyncResult[] = [];
    let flash = active?.flash ?? null;
    let flashFailures = 0;

    for (const row of rows) {
      // The first student always runs, so a slow start can never hold the cursor in place.
      if (results.length > 0 && now() - startedAt >= RUN_LIMIT_MS) break;

      const mapping = mappings.get(row.id);
      const skipped = { competitorId: row.id, code: null, flash: 'off', unreadable: 0 } as const;
      if (!active) {
        results.push({ ...skipped, status: 'dry-run' });
        continue;
      }
      if (!mapping?.metactf_user_id || !verifiedSyncedUserId(row, mapping)) {
        results.push({ ...skipped, status: 'skipped_not_linked' });
        continue;
      }

      let result: StudentSyncResult;
      try {
        result = await syncStudentScores({
          supabase, skillbit: active.skillbit, flash, forceFullSync,
          student: {
            id: row.id, createdAt: row.created_at, gameHandle: row.game_handle, skillbitUserId: mapping.metactf_user_id,
            syncError: row.game_platform_sync_error ?? mapping.sync_error,
          },
        });
      } catch (error) {
        if (stopsTheRun(error)) throw error;
        safeLogger.error('Game platform score sync failed for a student', { competitorId: row.id });
        result = { ...skipped, status: 'error', code: 'sync_write_failed' };
      }
      results.push(result);
      if (result.code) codes.add(result.code);

      if (result.flash === 'read') flashFailures = 0;
      if (result.flash === 'failed') flashFailures += 1;
      if (result.flash === 'rate_limited' || flashFailures >= MAX_FLASH_FAILURES_IN_A_ROW) flash = null;
    }

    const synced = results.filter((result) => result.status === 'synced').length;
    const failed = results.filter((result) => result.status === 'error').length;
    const last = rows[results.length - 1];

    const { error: completeError } = await supabase.from('game_platform_sync_runs').update({
      status: 'completed',
      completed_at: new Date().toISOString(),
      competitors_synced: synced,
      competitors_failed: failed,
      error_message: codes.size ? [...codes].join(', ') : null,
    }).eq('id', run.id);
    if (completeError) throw new Error('Could not complete the sync run');

    return {
      total: results.length,
      synced,
      skipped: results.length - synced - failed,
      failed,
      unreadable: results.reduce((sum, result) => sum + result.unreadable, 0),
      links,
      codes: [...codes],
      results,
      nextCursor: dry || !last ? start : { createdAt: last.created_at, id: last.id },
      remaining: !dry && (results.length < rows.length || rows.length === size),
      wrapped,
    };
  }, safeLogger);
}
