/**
 * Read every row of a Data API query.
 *
 * The Data API returns at most its configured maximum (1,000 rows by default) for one request,
 * and reports no error when it cuts a result short. Any total or list built from a single
 * `.select()` is therefore wrong once the table grows past that size. These helpers page through
 * the whole result with `.range()`.
 *
 * Rules for the query passed in:
 *  - Build a new query on every call. A query builder is not reused between pages.
 *  - Order it by a unique column (usually `.order('id')`). Paging an unordered result can
 *    repeat or skip rows.
 *  - Prefer `.select(columns, { count: 'exact' })`. With a count, paging stops when every row
 *    has arrived, whatever the server's page cap is. Without one, paging stops at the first
 *    page shorter than `pageSize`, which is only correct while the server cap is at least
 *    `pageSize`.
 */

export const DEFAULT_FETCH_PAGE_SIZE = 1000;
export const DEFAULT_ID_CHUNK_SIZE = 50;

type PageResult = {
  data: unknown[] | null;
  error: unknown;
  count?: number | null;
};

export type PageableQuery = {
  range: (from: number, to: number) => PromiseLike<PageResult>;
};

export async function fetchAllRows<T>(
  build: () => PageableQuery,
  { pageSize = DEFAULT_FETCH_PAGE_SIZE }: { pageSize?: number } = {},
): Promise<T[]> {
  const rows: T[] = [];

  while (true) {
    const { data, error, count } = await build().range(rows.length, rows.length + pageSize - 1);
    if (error) throw error;

    const page = (data ?? []) as T[];
    rows.push(...page);

    if (page.length === 0) break;
    if (typeof count === 'number') {
      if (rows.length >= count) break;
    } else if (page.length < pageSize) {
      break;
    }
  }

  return rows;
}

/**
 * Read every row matching a list of ids. The ids go into the request URL, so they are sent in
 * chunks; each chunk is paged with `fetchAllRows`. `build` receives one chunk and returns the
 * query filtered to it, for example `.in('competitor_id', chunk).order('id')`.
 */
export async function fetchAllRowsByIds<T>(
  ids: string[],
  build: (chunk: string[]) => PageableQuery,
  { chunkSize = DEFAULT_ID_CHUNK_SIZE, pageSize }: { chunkSize?: number; pageSize?: number } = {},
): Promise<T[]> {
  const rows: T[] = [];

  for (let start = 0; start < ids.length; start += chunkSize) {
    const chunk = ids.slice(start, start + chunkSize);
    rows.push(...(await fetchAllRows<T>(() => build(chunk), { pageSize })));
  }

  return rows;
}
