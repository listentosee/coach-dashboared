/**
 * Game Platform sync run records (`game_platform_sync_runs`).
 *
 * A sync batch writes its row as 'running' and settles it as 'completed' at the end.
 * `settleSyncRunOnFailure` covers the path in between: if the batch throws for any reason,
 * the row is marked 'failed' and the error is rethrown, so the job still fails and no row
 * is left 'running' for good.
 */

export const SYNC_RUN_UNEXPECTED_FAILURE = 'Sync run failed: unexpected error';

// Accepts any Supabase client: only the update on game_platform_sync_runs is used.
type SyncRunClient = { from: (table: string) => any };

type SyncRunLogger = { warn?: (...args: any[]) => void } | Console;

export async function settleSyncRunOnFailure<T>(
  client: SyncRunClient,
  syncRunId: string,
  run: () => Promise<T>,
  logger?: SyncRunLogger,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    // The stored message is fixed text plus the error's class name. The error's own
    // message can carry provider detail or record identifiers, so it is not stored.
    const errorName = error instanceof Error ? error.name : 'unknown';
    try {
      // Only a row still 'running' is settled: a failure path that already recorded
      // its own outcome keeps it.
      const { error: settleError } = await client
        .from('game_platform_sync_runs')
        .update({ status: 'failed', error_message: `${SYNC_RUN_UNEXPECTED_FAILURE} (${errorName})` })
        .eq('id', syncRunId)
        .eq('status', 'running');
      if (settleError) {
        logger?.warn?.('Failed to settle the sync run after an unexpected error');
      }
    } catch {
      logger?.warn?.('Failed to settle the sync run after an unexpected error');
    }
    throw error;
  }
}
