import type { AnySupabaseClient } from './repository';

type Row = Record<string, any>;
type Operation = 'select' | 'insert' | 'upsert' | 'update';
export interface FakeCall { table: string; operation: Operation; rows: Row[] }

const MAX_ROWS = 1_000; // PostgREST returns no more than this per request.
const PRIMARY_KEYS: Record<string, string> = { game_platform_sync_state: 'synced_user_id' };
const failure = { message: 'fixture database failure' };

/**
 * An in-memory Supabase client for tests: it keeps rows, applies conflict keys as Postgres does,
 * and records every write in order. `fail` makes one call return an error.
 */
export function createFakeDatabase(tables: Record<string, Row[]> = {}, options: { fail?: (call: FakeCall) => boolean } = {}) {
  const writes: FakeCall[] = [];
  const reads: string[] = [];
  const rpcs: Array<{ name: string; args: unknown }> = [];
  const functions: Record<string, (args: any) => { data: unknown; error: unknown }> = {};
  let nextId = 1;

  function from(table: string) {
    const stored = (tables[table] ??= []);
    const filters: Array<(row: Row) => boolean> = [];
    const orders: Array<{ column: string; ascending: boolean }> = [];
    let operation: Operation = 'select';
    let payload: Row[] = [];
    let conflict: string[] = [];
    let window: [number, number] = [0, MAX_ROWS - 1];
    let single: 'one' | 'maybe' | null = null;

    function run() {
      const matching = stored.filter((row) => filters.every((filter) => filter(row)));
      const call: FakeCall = { table, operation, rows: payload };
      if (options.fail?.(call)) return { data: null, error: failure };
      if (operation === 'select') {
        reads.push(table);
        const compare = (a: Row, b: Row) => {
          for (const { column, ascending } of orders) {
            if (a[column] !== b[column]) return (a[column] < b[column] ? -1 : 1) * (ascending ? 1 : -1);
          }
          return 0;
        };
        const [start, end] = window;
        return { data: [...matching].sort(compare).slice(start, Math.min(end + 1, start + MAX_ROWS)), error: null };
      }
      writes.push(structuredClone(call));
      if (operation === 'update') {
        matching.forEach((row) => Object.assign(row, payload[0]));
        return { data: matching, error: null };
      }
      const keyOf = (row: Row) => JSON.stringify(conflict.map((column) => row[column] ?? null));
      if (operation === 'upsert' && new Set(payload.map(keyOf)).size < payload.length) {
        writes.pop();
        return { data: null, error: { message: 'ON CONFLICT DO UPDATE command cannot affect row a second time' } };
      }
      const data = payload.map((row) => {
        const existing = operation === 'upsert' ? stored.find((other) => keyOf(other) === keyOf(row)) : undefined;
        if (existing) return Object.assign(existing, row);
        const created = { id: `row-${nextId++}`, ...row };
        stored.push(created);
        return created;
      });
      return { data, error: null };
    }

    const result = () => {
      const { data, error } = run();
      if (error || !single) return { data: error ? null : structuredClone(data), error };
      if (single === 'one' && data!.length !== 1) return { data: null, error: { message: 'expected one row' } };
      return { data: structuredClone(data![0] ?? null), error: null };
    };

    const builder: any = {
      select: () => builder,
      insert: (rows: Row | Row[]) => { operation = 'insert'; payload = [rows].flat(); return builder; },
      update: (row: Row) => { operation = 'update'; payload = [row]; return builder; },
      upsert: (rows: Row | Row[], settings?: { onConflict?: string }) => {
        operation = 'upsert';
        payload = [rows].flat();
        conflict = (settings?.onConflict ?? PRIMARY_KEYS[table] ?? 'id').split(',');
        return builder;
      },
      eq: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return builder; },
      in: (column: string, values: unknown[]) => { filters.push((row) => values.includes(row[column])); return builder; },
      gt: (column: string, value: any) => { filters.push((row) => row[column] > value); return builder; },
      not: (column: string, _operator: 'is', _value: null) => { filters.push((row) => row[column] != null); return builder; },
      // Only the sync cursor uses this: rows after (created_at, id).
      or: (text: string) => {
        const match = /^created_at\.gt\.([^,]+),and\(created_at\.eq\.([^,]+),id\.gt\.([^)]+)\)$/.exec(text);
        if (!match) throw new Error(`Unsupported filter: ${text}`);
        filters.push((row) => row.created_at > match[1] || (row.created_at === match[2] && row.id > match[3]));
        return builder;
      },
      order: (column: string, settings?: { ascending?: boolean }) => {
        orders.push({ column, ascending: settings?.ascending ?? true });
        return builder;
      },
      limit: (count: number) => { window = [0, count - 1]; return builder; },
      range: (start: number, end: number) => { window = [start, end]; return builder; },
      single: () => { single = 'one'; return builder; },
      maybeSingle: () => { single = 'maybe'; return builder; },
      then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
        Promise.resolve().then(result).then(resolve, reject),
    };
    return builder;
  }

  const supabase = {
    from,
    rpc: async (name: string, args: unknown) => {
      rpcs.push({ name, args });
      return functions[name]?.(args) ?? { data: null, error: failure };
    },
  } as unknown as AnySupabaseClient;
  return { supabase, tables, writes, reads, rpcs, functions, writtenTables: () => writes.map((write) => write.table) };
}
