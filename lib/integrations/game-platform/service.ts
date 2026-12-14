import { readCredential } from '@/lib/secrets';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { GamePlatformClient } from './client';
import {
  getGamePlatformProfile,
  upsertGamePlatformProfile,
  updateGamePlatformProfile,
} from './repository';
import type { GamePlatformSyncStatus } from './repository';
import { dedupeSolveRowsByChallengeSolveId } from './dedupe';
import { settleSyncRunOnFailure } from './sync-run';

export type AnySupabaseClient = SupabaseClient<any, any, any>;

export interface ServiceOptions {
  supabase: AnySupabaseClient;
  client?: GamePlatformClient;
  dryRun?: boolean;
  logger?: Pick<Console, 'error' | 'warn' | 'info' | 'debug'>;
}

export interface SyncCompetitorStatsParams extends ServiceOptions {
  competitorId: string;
  globalAfterTimeUnix?: number | null;
  skipFlashCtfSync?: boolean; // Skip Flash CTF API call if no new events detected
}

export interface SyncAllCompetitorStatsParams extends ServiceOptions {
  coachId?: string | null;
  forceFullSync?: boolean;
  batchSize?: number;
  cursor?: { createdAt: string; id: string } | null;
  wave?: boolean;
}

export interface SyncCompetitorStatsResult {
  competitorId: string;
  status: 'synced' | 'skipped_no_platform_id' | 'skipped_remote_missing' | 'skipped_no_new_data' | 'dry-run' | 'error';
  message?: string;
}

export interface SyncAllCompetitorStatsSummary {
  total: number;
  synced: number;
  skipped: number;
  results: SyncCompetitorStatsResult[];
  nextCursor?: { createdAt: string; id: string } | null;
  wrapped?: boolean;
  batchSize?: number;
}

const FEATURE_ENABLED = process.env.GAME_PLATFORM_INTEGRATION_ENABLED === 'true';
const DB_SUPABASE_URL = process.env.NEXT_PUBLIC_DB_SUPABASE_URL;
const DB_SUPABASE_PUBLISHABLE_KEY = process.env.NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY;
const ALLOWED_SYNC_STATUSES: GamePlatformSyncStatus[] = ['pending', 'user_created', 'approved', 'denied', 'error'];

function normalizeSyncStatus(
  value: any,
  fallback: GamePlatformSyncStatus = 'pending',
): GamePlatformSyncStatus {
  if (typeof value === 'string' && ALLOWED_SYNC_STATUSES.includes(value as GamePlatformSyncStatus)) {
    return value as GamePlatformSyncStatus;
  }
  return fallback;
}

async function resolveClient(client?: GamePlatformClient, logger?: Pick<Console, 'error' | 'warn' | 'info'>) {
  if (client) return client;
  const token = await readCredential('gamePlatformApi', 'coach_app');
  return new GamePlatformClient({ token, logger });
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

function isDryRunOverride(dryRun?: boolean): boolean {
  // Respect feature flag: when integration is disabled, always treat as dry run
  return !FEATURE_ENABLED;
}

async function updateCompetitorSyncError(supabase: AnySupabaseClient, competitorId: string, message: string | null) {
  const timestamp = message ? null : new Date().toISOString();

  await supabase
    .from('competitors')
    .update({
      game_platform_sync_error: message,
      ...(timestamp ? { game_platform_synced_at: timestamp } : {}),
    })
    .eq('id', competitorId);

  const status: GamePlatformSyncStatus = message ? 'error' : 'approved';
  const profile = await updateGamePlatformProfile(
    supabase,
    { competitorId },
    {
      status,
      syncError: message,
      lastSyncedAt: timestamp,
    },
  );

  if (!profile) {
    await upsertGamePlatformProfile(supabase, {
      competitorId,
      metactfRole: 'user',
      syncedUserId: null,
      status,
      syncError: message,
      lastSyncedAt: timestamp,
    });
  }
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

export async function syncCompetitorGameStats({
  supabase,
  client,
  competitorId,
  dryRun,
  logger,
  globalAfterTimeUnix,
  skipFlashCtfSync,
}: SyncCompetitorStatsParams): Promise<SyncCompetitorStatsResult> {
  const { data: competitor, error } = await supabase
    .from('competitors')
    .select('id, first_name, last_name, coach_id, game_platform_id, game_platform_sync_error, team_members:team_members(team_id, teams!inner(game_platform_id))')
    .eq('id', competitorId)
    .maybeSingle();

  if (error || !competitor) {
    throw new Error(`Competitor ${competitorId} not found: ${error?.message ?? 'unknown error'}`);
  }

  if (!competitor.game_platform_id) {
    return {
      competitorId,
      status: 'skipped_no_platform_id',
      message: 'Competitor missing game_platform_id',
    };
  }

  const syncedUserId = competitor.game_platform_id;
  const effectiveDryRun = isDryRunOverride(dryRun);
  const shouldClearSyncErrors = Boolean(competitor.game_platform_sync_error);

  if (effectiveDryRun) {
    return {
      competitorId,
      status: 'dry-run',
    };
  }

  const resolvedClient = await resolveClient(client, logger);

  const statsClient: AnySupabaseClient = (DB_SUPABASE_URL && DB_SUPABASE_PUBLISHABLE_KEY)
    ? getServiceRoleSupabaseClient()
    : supabase;

  // Use global sync timestamp if provided, otherwise fall back to per-user timestamp
  let afterTimeUnix: number | null = null;
  let existingSyncState: {
    last_odl_synced_at: string | null;
    last_remote_accessed_at: string | null;
    last_login_at?: string | null;
  } | null = null;

  if (globalAfterTimeUnix !== undefined) {
    // Global timestamp provided by batch sync
    afterTimeUnix = globalAfterTimeUnix;
  } else {
    // Fall back to per-user timestamp (for standalone competitor syncs)
    const { data: syncState } = await supabase
      .from('game_platform_sync_state')
      .select('last_odl_synced_at, last_remote_accessed_at, last_login_at')
      .eq('synced_user_id', syncedUserId)
      .maybeSingle();

    existingSyncState = syncState ?? null;
    const lastOdlSyncedAt = syncState?.last_odl_synced_at;
    afterTimeUnix = lastOdlSyncedAt ? Math.floor(new Date(lastOdlSyncedAt).getTime() / 1000) : null;
  }

  const profileMapping = await getGamePlatformProfile(supabase, { competitorId }).catch(() => null);
  let lastLoginAt: string | null = existingSyncState?.last_login_at ?? null;
  let userSnapshot: any = null;
  const shouldFetchLastLogin = !lastLoginAt || profileMapping?.status === 'user_created';

  if (shouldFetchLastLogin) {
    try {
      userSnapshot = await resolvedClient.getUser({ syned_user_id: syncedUserId });
      const lastLoginUnix = (userSnapshot as any)?.last_login_unix_timestamp;
      if (typeof lastLoginUnix === 'number') {
        lastLoginAt = new Date(lastLoginUnix * 1000).toISOString();
      }
    } catch (err: any) {
      logger?.warn?.('Failed to fetch MetaCTF user for last_login', { error: err });
    }
  }

  if (lastLoginAt && profileMapping?.status === 'user_created') {
    try {
      await updateGamePlatformProfile(
        supabase,
        { competitorId },
        { status: 'approved', syncError: null },
      );
    } catch (err: any) {
      logger?.warn?.('Failed to promote MetaCTF status after login', { error: err });
    }
  }

  logger?.info?.(
    afterTimeUnix
      ? `Incremental ODL sync for ${syncedUserId} after ${new Date(afterTimeUnix * 1000).toISOString()}`
      : `Full ODL sync for ${syncedUserId} (first sync)`
  );

  let scores: any = null;
  let scoresError: unknown = null;
  let blockedStatus: 'missing_user' | 'not_approved' | null = null;
  let blockedMessage: string | null = null;

  try {
    scores = await resolvedClient.getScores({
      syned_user_id: syncedUserId,
      after_time_unix: afterTimeUnix,
    });
  } catch (err: any) {
    if (err?.status === 404) {
      blockedStatus = 'missing_user';
      blockedMessage = typeof err?.message === 'string'
        ? err.message
        : `ODL scores unavailable for ${syncedUserId}`;
      logger?.info?.(`ODL scores missing for ${syncedUserId}`);
    } else if (err?.status === 403) {
      blockedStatus = 'not_approved';
      blockedMessage = typeof err?.message === 'string'
        ? err.message
        : `ODL scores forbidden for ${syncedUserId}`;
      logger?.info?.(`ODL scores forbidden for ${syncedUserId}`);
    } else {
      scoresError = err;
      logger?.warn?.(`Failed to fetch ODL scores for ${syncedUserId}`, { error: err });
    }
  }

  if (blockedStatus) {
    let message = blockedMessage ?? `ODL scores unavailable for ${syncedUserId}`;

  if (blockedStatus === 'not_approved') {
    try {
      const user = userSnapshot ?? await resolvedClient.getUser({ syned_user_id: syncedUserId });
      const rawStatus = (user as any)?.metactf_user_status;
      if (typeof rawStatus === 'string' && rawStatus.length) {
        message = `${message} (metactf_user_status: ${rawStatus})`;
        await updateGamePlatformProfile(
            supabase,
            { competitorId },
            {
              status: normalizeSyncStatus(rawStatus),
              syncError: message,
              lastSyncedAt: new Date().toISOString(),
              syncedUserId,
            },
          );
        }
      } catch (lookupError: any) {
        logger?.warn?.(`Failed to fetch MetaCTF user status for ${syncedUserId}`, { error: lookupError });
      }
    }

    await updateCompetitorSyncError(supabase, competitorId, message);

  const { error: syncStateMissingError } = await statsClient
    .from('game_platform_sync_state')
    .upsert({
      synced_user_id: syncedUserId,
      last_attempt_at: new Date().toISOString(),
      last_result: 'failure',
      error_message: message.slice(0, 500),
      last_login_at: lastLoginAt ?? existingSyncState?.last_login_at ?? null,
    });

    if (syncStateMissingError) {
      throw new Error(`Failed to persist sync failure state: ${syncStateMissingError.message}`);
    }

    return {
      competitorId,
      status: blockedStatus === 'missing_user' ? 'skipped_remote_missing' : 'error',
      message,
    };
  }

  if (scoresError) {
    const message = scoresError instanceof Error
      ? scoresError.message
      : 'Failed to fetch ODL scores';

  const syncStateFailurePayload = {
    synced_user_id: syncedUserId,
    last_attempt_at: new Date().toISOString(),
    last_result: 'failure' as const,
    error_message: message.slice(0, 500),
    last_login_at: lastLoginAt ?? existingSyncState?.last_login_at ?? null,
  };

    const { error: syncStateFailureError } = await statsClient
      .from('game_platform_sync_state')
      .upsert(syncStateFailurePayload);

    if (syncStateFailureError) {
      throw new Error(`Failed to persist sync failure state: ${syncStateFailureError.message}`);
    }

    const status = (scoresError as any)?.status;
    if (typeof status === 'number' && status < 500) {
      await updateCompetitorSyncError(supabase, competitorId, message);
    }

    return {
      competitorId,
      status: 'error',
      message,
    };
  }

  let flash: any = null;

  // Only fetch Flash CTF data if sentinel detected new events (or if we're forcing a full sync)
  if (!skipFlashCtfSync) {
    try {
      flash = await resolvedClient.getFlashCtfProgress({ syned_user_id: syncedUserId });
    } catch (err: any) {
      if (err?.status === 404) {
        logger?.info?.(`No Flash CTF progress for ${syncedUserId}`);
      } else {
        logger?.warn?.(`Failed to fetch Flash CTF progress for ${syncedUserId}`, { error: err });
      }
    }
  }

  const normalizedScores = Array.isArray(scores) ? scores[0] : scores;
  const odlSolves = Array.isArray(normalizedScores?.challenge_solves)
    ? normalizedScores.challenge_solves
    : [];

  const hasNewOdlSolves = odlSolves.length > 0;

  // Skip calculating totals here - handled by separate sweep job
  const lastActivityUnix = normalizedScores?.last_accessed_unix_timestamp ?? null;
  const lastActivity = lastActivityUnix ? new Date(lastActivityUnix * 1000).toISOString() : null;
  const flashEntries: any[] = flash?.flash_ctfs ?? [];

  const syncedTeamId = Array.isArray((competitor as any).team_members) && (competitor as any).team_members[0]?.teams?.game_platform_id
    ? (competitor as any).team_members[0].teams.game_platform_id
    : null;
  const metactfUserId = normalizedScores?.metactf_user_id
    ?? profileMapping?.metactf_user_id
    ?? null;

  const flashSolveRows: any[] = [];
  const flashEventRows: any[] = [];

  let latestFlashStart: string | null = null;

  for (const entry of flashEntries) {
    const start = entry?.flash_ctf_time_start_unix ? new Date(entry.flash_ctf_time_start_unix * 1000).toISOString() : null;
    const end = entry?.flash_ctf_time_end_unix ? new Date(entry.flash_ctf_time_end_unix * 1000).toISOString() : null;
    const eventId = entry?.event_id ?? `${entry?.flash_ctf_name ?? 'flash_ctf'}:${entry?.flash_ctf_time_start_unix ?? Date.now()}`;

    flashEventRows.push({
      synced_user_id: syncedUserId,
      metactf_user_id: metactfUserId,
      event_id: eventId,
      flash_ctf_name: entry?.flash_ctf_name ?? null,
      challenges_solved: entry?.challenges_solved ?? 0,
      points_earned: entry?.points_earned ?? null,
      rank: entry?.rank ?? null,
      max_points_possible: entry?.max_points_possible ?? null,
      started_at: start,
      ended_at: end,
      raw_payload: entry,
    });

    if (start && (!latestFlashStart || start > latestFlashStart)) {
      latestFlashStart = start;
    }

    if (Array.isArray(entry?.challenge_solves)) {
      for (const solve of entry.challenge_solves) {
        const solveId = solve?.challenge_solve_id;
        if (!solveId) continue;
        flashSolveRows.push({
          synced_user_id: syncedUserId,
          metactf_user_id: metactfUserId,
          synced_team_id: syncedTeamId,
          challenge_solve_id: solveId,
          challenge_id: solve?.challenge_id ?? null,
          challenge_title: solve?.challenge_title ?? null,
          challenge_category: normalizeChallengeCategoryLabel(solve?.challenge_category) ?? null,
          challenge_points: solve?.challenge_points ?? null,
          solved_at: solve?.timestamp_unix ? new Date(solve.timestamp_unix * 1000).toISOString() : null,
          source: 'flash_ctf',
          raw_payload: solve,
        });
      }
    }
  }

  const odlSolveRows = odlSolves
    .map((solve: any) => {
      const solveId = solve?.challenge_solve_id;
      if (!solveId) return null;
      return {
        synced_user_id: syncedUserId,
        metactf_user_id: metactfUserId,
        synced_team_id: syncedTeamId,
        challenge_solve_id: solveId,
        challenge_id: solve?.challenge_id ?? null,
        challenge_title: solve?.challenge_title ?? null,
        challenge_category: normalizeChallengeCategoryLabel(solve?.challenge_category) ?? null,
        challenge_points: solve?.challenge_points ?? null,
        solved_at: solve?.timestamp_unix ? new Date(solve.timestamp_unix * 1000).toISOString() : null,
        source: 'odl',
        raw_payload: solve,
      };
    })
    .filter(Boolean) as any[];

  // MetaCTF challenge_solve_id collides across events, so a single payload can
  // contain the same (synced_user_id, challenge_solve_id) twice. De-dupe before
  // upserting or Postgres rejects the batch ("ON CONFLICT DO UPDATE command
  // cannot affect row a second time"). See ./dedupe.
  const dedupedOdlSolveRows = dedupeSolveRowsByChallengeSolveId(odlSolveRows);
  const dedupedFlashSolveRows = dedupeSolveRowsByChallengeSolveId(flashSolveRows);

  if (dedupedOdlSolveRows.length) {
    const { error: upsertOdlError } = await statsClient
      .from('game_platform_challenge_solves')
      .upsert(dedupedOdlSolveRows, { onConflict: 'synced_user_id,challenge_solve_id' });
    if (upsertOdlError) {
      throw new Error(`Failed to upsert ODL challenge solves: ${upsertOdlError.message}`);
    }
  }

  if (dedupedFlashSolveRows.length) {
    const { error: upsertFlashSolveError } = await statsClient
      .from('game_platform_challenge_solves')
      .upsert(dedupedFlashSolveRows, { onConflict: 'synced_user_id,challenge_solve_id' });
    if (upsertFlashSolveError) {
      throw new Error(`Failed to upsert Flash CTF challenge solves: ${upsertFlashSolveError.message}`);
    }
  }

  if (flashEventRows.length) {
    const { error: upsertFlashEventError } = await statsClient
      .from('game_platform_flash_ctf_events')
      .upsert(flashEventRows, { onConflict: 'synced_user_id,event_id' });
    if (upsertFlashEventError) {
      throw new Error(`Failed to upsert Flash CTF events: ${upsertFlashEventError.message}`);
    }
  }

  // Determine if competitor needs totals refresh
  const needsRefresh = hasNewOdlSolves || flashEntries.length > 0;

  // Check if stats row exists - if not, we need to create it even if there's no activity
  const { data: existingStats } = await statsClient
    .from('game_platform_stats')
    .select('id, last_activity')
    .eq('competitor_id', competitorId)
    .maybeSingle();

  const needsStatsRowCreation = !existingStats;

  // Even if there's no new data, update last_activity if it has changed
  if (existingStats && lastActivity) {
    const currentLastActivity = existingStats.last_activity;
    const hasActivityChanged = !currentLastActivity || currentLastActivity !== lastActivity;

    if (hasActivityChanged) {
      await statsClient
        .from('game_platform_stats')
        .update({ last_activity: lastActivity, updated_at: new Date().toISOString() })
        .eq('id', existingStats.id);
    }
  }

  const syncStatePayload = {
    synced_user_id: syncedUserId,
    last_odl_synced_at: new Date().toISOString(),
    last_flash_ctf_synced_at: latestFlashStart,
    last_remote_accessed_at: lastActivity,
    last_attempt_at: new Date().toISOString(),
    last_result: 'success' as const,
    error_message: null as string | null,
    last_login_at: lastLoginAt ?? existingSyncState?.last_login_at ?? null,
    // Set refresh flag to true if new activity detected OR if stats row doesn't exist, otherwise false
    needs_totals_refresh: needsRefresh || needsStatsRowCreation,
  };

  const { error: upsertSyncStateError } = await statsClient
    .from('game_platform_sync_state')
    .upsert(syncStatePayload);
  if (upsertSyncStateError) {
    throw new Error(`Failed to update sync state: ${upsertSyncStateError.message}`);
  }

  if (shouldClearSyncErrors) {
    await updateCompetitorSyncError(supabase, competitorId, null);
  }

  if (needsRefresh) {
    logger?.info?.(`Marked ${syncedUserId} for totals refresh (${odlSolves.length} new ODL, ${flashEntries.length} flash events)`);
  } else if (needsStatsRowCreation) {
    logger?.info?.(`Marked ${syncedUserId} for totals refresh (stats row doesn't exist)`);
  }

  const syncTimestamp = new Date().toISOString();

  const { error: competitorSyncMetaError } = await supabase
    .from('competitors')
    .update({
      game_platform_synced_at: syncTimestamp,
      game_platform_sync_error: null,
    })
    .eq('id', competitorId);

  if (competitorSyncMetaError) {
    logger?.warn?.('Failed to update competitor sync timestamp', {
      competitorId,
      error: competitorSyncMetaError.message,
    });
  }

  try {
    const updatedProfile = await updateGamePlatformProfile(
      supabase,
      { competitorId },
      {
        status: 'approved',
        syncError: null,
        lastSyncedAt: syncTimestamp,
        syncedUserId,
      },
    );

    if (!updatedProfile) {
      await upsertGamePlatformProfile(supabase, {
        competitorId,
        metactfRole: 'user',
        syncedUserId,
        status: 'approved',
        syncError: null,
        lastSyncedAt: syncTimestamp,
      });
    }
  } catch (profileError) {
    logger?.warn?.('Failed to update competitor game platform profile after stats sync', {
      competitorId,
      error: profileError instanceof Error ? profileError.message : String(profileError),
    });
  }

  // Return 'synced' only if we actually found new data, otherwise 'skipped_no_new_data'
  // Note: We only check ODL solves here because the API filters by after_time_unix.
  // Flash CTF data is not filtered by the API, so we sync it opportunistically when processing ODL updates.
  const hasNewData = hasNewOdlSolves;

  return {
    competitorId,
    status: hasNewData ? 'synced' : 'skipped_no_new_data',
  };
}

export interface RefreshCompetitorTotalsParams extends ServiceOptions {
  competitorId: string;
  syncedUserId: string;
}

export async function refreshCompetitorTotals({
  supabase,
  client,
  competitorId,
  syncedUserId,
  dryRun,
  logger,
}: RefreshCompetitorTotalsParams): Promise<void> {
  const effectiveDryRun = isDryRunOverride(dryRun);

  if (effectiveDryRun) {
    logger?.info?.(`[DRY RUN] Would refresh totals for ${syncedUserId}`);
    return;
  }

  const statsClient: AnySupabaseClient = (DB_SUPABASE_URL && DB_SUPABASE_PUBLISHABLE_KEY)
    ? getServiceRoleSupabaseClient()
    : supabase;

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
  client,
  dryRun,
  logger,
  coachId,
  batchSize = 100,
  forceAll = false,
  cursor = null,
}: SweepPendingTotalsRefreshParams) {
  const effectiveDryRun = isDryRunOverride(dryRun);
  const statsClient: AnySupabaseClient = (DB_SUPABASE_URL && DB_SUPABASE_PUBLISHABLE_KEY)
    ? getServiceRoleSupabaseClient()
    : supabase;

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
          client,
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
        client,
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

type SyncWaveCursor = { createdAt: string; id: string };

const DEFAULT_SYNC_WAVE_BATCH_SIZE = 50;
const MAX_SYNC_WAVE_BATCH_SIZE = 200;

function clampSyncWaveBatchSize(value?: number) {
  if (!value || Number.isNaN(value)) return DEFAULT_SYNC_WAVE_BATCH_SIZE;
  return Math.max(1, Math.min(MAX_SYNC_WAVE_BATCH_SIZE, Math.floor(value)));
}

function parseSyncWaveCursor(raw: unknown): SyncWaveCursor | null {
  if (!raw || typeof raw !== 'object') return null;
  const createdAt = (raw as any).createdAt;
  const id = (raw as any).id;
  if (typeof createdAt !== 'string' || typeof id !== 'string') return null;
  if (!createdAt || !id) return null;
  return { createdAt, id };
}

async function fetchCompetitorBatch(params: {
  supabase: AnySupabaseClient;
  coachId?: string | null;
  cursor: SyncWaveCursor | null;
  batchSize: number;
}) {
  const { supabase, coachId, cursor, batchSize } = params;

  let query = supabase
    .from('competitors')
    .select('id, coach_id, game_platform_id, created_at')
    .not('game_platform_id', 'is', null)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(batchSize);

  if (coachId) {
    query = query.eq('coach_id', coachId);
  }

  if (cursor) {
    query = query.or(
      `created_at.gt.${cursor.createdAt},and(created_at.eq.${cursor.createdAt},id.gt.${cursor.id})`,
    );
  }

  const { data, error } = await query;
  if (error) {
    throw new Error(`Failed to list competitors for stats sync batch: ${error.message}`);
  }

  let rows = (data ?? []) as Array<any>;
  let wrapped = false;

  if (rows.length === 0 && cursor) {
    wrapped = true;
    let resetQuery = supabase
      .from('competitors')
      .select('id, coach_id, game_platform_id, created_at')
      .not('game_platform_id', 'is', null)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .limit(batchSize);

    if (coachId) {
      resetQuery = resetQuery.eq('coach_id', coachId);
    }

    const { data: resetData, error: resetError } = await resetQuery;
    if (resetError) {
      throw new Error(`Failed to list competitors for stats sync batch (reset): ${resetError.message}`);
    }
    rows = (resetData ?? []) as Array<any>;
  }

  const last = rows.length > 0 ? rows[rows.length - 1] : null;
  const nextCursor = last
    ? { createdAt: String(last.created_at), id: String(last.id) }
    : (wrapped ? null : cursor);

  return { rows, nextCursor, wrapped };
}

export async function syncAllCompetitorGameStats({
  supabase,
  client,
  dryRun,
  logger,
  coachId,
  forceFullSync,
  batchSize,
  cursor,
  wave,
}: SyncAllCompetitorStatsParams): Promise<SyncAllCompetitorStatsSummary> {
  const statsClient: AnySupabaseClient = (DB_SUPABASE_URL && DB_SUPABASE_PUBLISHABLE_KEY)
    ? getServiceRoleSupabaseClient()
    : supabase;

  const useWave = wave === true || typeof batchSize === 'number';
  const resolvedBatchSize = useWave ? clampSyncWaveBatchSize(batchSize) : null;
  const parsedCursor = useWave ? parseSyncWaveCursor(cursor ?? null) : null;

  // Create a sync run record to track this batch
  const { data: syncRun, error: syncRunError } = await statsClient
    .from('game_platform_sync_runs')
    .insert({
      status: 'running',
      sync_type: useWave ? 'wave' : 'incremental',
    })
    .select()
    .single();

  if (syncRunError || !syncRun) {
    throw new Error(`Failed to create sync run: ${syncRunError?.message}`);
  }

  const syncRunId = syncRun.id;

  // Any throw below marks the run row 'failed' before it propagates.
  return settleSyncRunOnFailure(statsClient, syncRunId, async () => {
    // Get the last successful sync timestamp to use as after_time_unix for all competitors
    let globalAfterTime: number | null | undefined = undefined;

    if (forceFullSync) {
      globalAfterTime = null;
      logger?.info?.('forceFullSync enabled - performing full sync for all competitors (ignoring last sync timestamp)');
    } else if (!useWave) {
      const { data: lastSync } = await statsClient
        .from('game_platform_sync_runs')
        .select('completed_at')
        .eq('status', 'completed')
        .neq('sync_type', 'wave')
        .order('completed_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      globalAfterTime = lastSync?.completed_at
        ? Math.floor(new Date(lastSync.completed_at).getTime() / 1000)
        : null;

      if (globalAfterTime) {
        logger?.info?.(`Using global sync timestamp: ${new Date(globalAfterTime * 1000).toISOString()}`);
      } else {
        logger?.info?.('No previous sync found - performing full sync for all competitors');
      }
    } else {
      logger?.info?.('Wave sync enabled - using per-competitor sync timestamps');
    }

    let competitors: Array<any> = [];
    let nextCursor: SyncWaveCursor | null = null;
    let wrapped = false;

    if (useWave && resolvedBatchSize) {
      const batch = await fetchCompetitorBatch({
        supabase,
        coachId,
        cursor: parsedCursor,
        batchSize: resolvedBatchSize,
      });
      competitors = batch.rows;
      nextCursor = batch.nextCursor;
      wrapped = batch.wrapped;
    } else {
      let competitorQuery = supabase
        .from('competitors')
        .select('id, coach_id, game_platform_id')
        .not('game_platform_id', 'is', null);

      if (coachId) {
        competitorQuery = competitorQuery.eq('coach_id', coachId);
      }

      const { data, error } = await competitorQuery;

      if (error) {
        // Mark sync run as failed
        await statsClient
          .from('game_platform_sync_runs')
          .update({ status: 'failed', error_message: error.message })
          .eq('id', syncRunId);
        throw new Error(`Failed to list competitors for stats sync: ${error.message}`);
      }

      competitors = data ?? [];
    }

    // Sentinel user detection for Flash CTF events
    // Flash CTF events are monthly and global - if one user has a new event, all users can participate
    // We check a "sentinel" user to detect new events, and also identify competitors who
    // are missing data for known events so they get synced too.
    let hasNewFlashCtfEvent = false;
    const competitorsNeedingFlashSync = new Set<string>(); // competitor IDs that need Flash CTF sync
    const resolvedClient = await resolveClient(client, logger);

    if (competitors && competitors.length > 0) {
      const sentinelUser = competitors[0]; // Use first competitor as sentinel

      try {
        logger?.info?.(`Checking sentinel user ${sentinelUser.game_platform_id} for new Flash CTF events`);

        const sentinelFlash = await resolvedClient.getFlashCtfProgress({
          syned_user_id: sentinelUser.game_platform_id!,
        });

        // Per MetaCTF API spec, event_id doesn't exist - use flash_ctf_name for identification
        const sentinelEventNames = (sentinelFlash?.flash_ctfs || [])
          .map((e: any) => e.flash_ctf_name)
          .filter(Boolean);

        if (sentinelEventNames.length > 0) {
          // Check which events we already know about by name
          const { data: knownEvents } = await statsClient
            .from('game_platform_flash_ctf_events')
            .select('flash_ctf_name')
            .in('flash_ctf_name', sentinelEventNames);

          const knownEventNames = new Set((knownEvents || []).map((e: any) => e.flash_ctf_name));
          const newEventNames = sentinelEventNames.filter((name: string) => !knownEventNames.has(name));

          if (newEventNames.length > 0) {
            hasNewFlashCtfEvent = true;
            logger?.info?.(`New Flash CTF event(s) detected: ${newEventNames.join(', ')}`);
          } else {
            logger?.info?.(`No new Flash CTF events (checked ${sentinelEventNames.length} known events)`);
          }

          // Even if no new events globally, check which competitors are missing
          // data for existing events (e.g. newly enrolled students, or students
          // whose prior sync was skipped). Compare each competitor's synced event
          // count against the total known events.
          if (!hasNewFlashCtfEvent) {
            const competitorGameIds = (competitors || [])
              .filter(c => c.game_platform_id)
              .map(c => ({ id: c.id, gpId: c.game_platform_id! }));

            if (competitorGameIds.length > 0) {
              const { data: eventCounts } = await statsClient
                .from('game_platform_flash_ctf_events')
                .select('synced_user_id')
                .in('synced_user_id', competitorGameIds.map(c => c.gpId));

              // Count events per synced user
              const countBySyncedId = new Map<string, number>();
              for (const row of eventCounts || []) {
                countBySyncedId.set(row.synced_user_id, (countBySyncedId.get(row.synced_user_id) || 0) + 1);
              }

              const totalKnownEvents = sentinelEventNames.length;
              for (const { id, gpId } of competitorGameIds) {
                const userEventCount = countBySyncedId.get(gpId) || 0;
                if (userEventCount < totalKnownEvents) {
                  competitorsNeedingFlashSync.add(id);
                }
              }

              if (competitorsNeedingFlashSync.size > 0) {
                logger?.info?.(`${competitorsNeedingFlashSync.size} competitor(s) missing Flash CTF events - will sync their Flash CTF data`);
              }
            }
          }
        } else {
          logger?.info?.('Sentinel user has no Flash CTF events');
        }
      } catch (err: any) {
        // Don't fail the entire sync if sentinel check fails - just log and continue
        logger?.warn?.(`Failed to check sentinel user for Flash CTF events: ${err.message}`);
      }
    }

    const results: SyncCompetitorStatsResult[] = [];

    if (useWave && resolvedBatchSize) {
      logger?.info?.(`Starting wave sync for ${competitors?.length ?? 0} competitors (batch size ${resolvedBatchSize})`);
    } else {
      logger?.info?.(`Starting incremental sync for ${competitors?.length ?? 0} competitors`);
    }

    for (const competitor of competitors || []) {
      // Sync Flash CTF if: new event detected globally, or this specific competitor is missing events
      const shouldSyncFlash = hasNewFlashCtfEvent || competitorsNeedingFlashSync.has(competitor.id);
      // Isolate per-competitor failures: a single competitor throwing must not
      // abort the whole wave, or the run never completes and the wave cursor
      // never advances — wedging every future run on the same poisoned batch.
      try {
        const result = await syncCompetitorGameStats({
          supabase,
          client,
          competitorId: competitor.id,
          dryRun,
          logger,
          globalAfterTimeUnix: globalAfterTime,
          skipFlashCtfSync: !shouldSyncFlash,
        });
        results.push(result);
      } catch (err: any) {
        const message = err instanceof Error ? err.message : String(err);
        logger?.error?.(`Stats sync failed for competitor ${competitor.id}`, { error: message });
        results.push({ competitorId: competitor.id, status: 'error', message });
      }
    }

    const synced = results.filter((r) => r.status === 'synced').length;
    const failed = results.filter((r) => r.status === 'error').length;
    const skipped = results.filter((r) =>
      r.status === 'skipped_no_new_data' ||
      r.status === 'skipped_no_platform_id' ||
      r.status === 'skipped_remote_missing' ||
      r.status === 'dry-run'
    ).length;

    // Mark sync run as completed
    await statsClient
      .from('game_platform_sync_runs')
      .update({
        status: 'completed',
        completed_at: new Date().toISOString(),
        competitors_synced: synced,
        competitors_failed: failed,
      })
      .eq('id', syncRunId);

    return {
      total: competitors?.length ?? 0,
      synced,
      skipped,
      results,
      nextCursor: useWave ? nextCursor : undefined,
      wrapped: useWave ? wrapped : undefined,
      batchSize: useWave ? resolvedBatchSize : undefined,
    };
  }, logger);
}
