/**
 * One row per conflict key of `game_platform_challenge_solves` (for one student): the system,
 * the Flash CTF event and the solve number. Solve numbers repeat across systems and events.
 *
 * A batch with the same key twice fails in Postgres ("ON CONFLICT DO UPDATE command cannot
 * affect row a second time"), and paging can return one solve twice. The last row wins.
 */
export function dedupeSolveRows<T extends { source: string; event_key: string; challenge_solve_id: number }>(rows: T[]): T[] {
  return [...new Map(rows.map((row) => [
    JSON.stringify([row.source, row.event_key, row.challenge_solve_id]), row,
  ])).values()];
}
