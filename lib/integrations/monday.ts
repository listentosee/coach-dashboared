import { createHash } from 'node:crypto';
import { logger } from '@/lib/logging/safe-logger';
import { normalizeEmail } from '@/lib/validation/email-uniqueness';
import { mondaySchoolIdSchema, type SchoolLookupMatch } from '@/lib/validation/school-lookup';
import {
  buildCoachColumnValues, MONDAY_COACH_COLUMNS, type MondayCoachRecord, type MondayCoachRegistrationOptions,
} from './monday/coach-columns';
import { MondayError, mondayGraphqlDetail, mondayGraphqlReason } from './monday/errors';

export type { MondayCoachRecord } from './monday/coach-columns';

interface MondayEmailItem {
  id: string;
  column_values?: Array<{ text?: string | null }>;
}

interface MondayEmailPage {
  cursor: string | null;
  items: MondayEmailItem[];
}

interface MondaySchoolItem {
  id: string;
  name: string;
  column_values: Array<{ id: string; text: string | null }>;
}

const schoolColumns = {
  street: 'text_mktktyqh',
  city: 'text_mktkzxa3',
  zip: 'text_mktky2z3',
  district: 'text_mktk9w1y',
} as const;
const schoolColumnIds = JSON.stringify(Object.values(schoolColumns));

const exactEmailFields = 'cursor items { id }';
const textEmailFields = 'cursor items { id column_values(ids: ["' + MONDAY_COACH_COLUMNS.email + '"]) { ... on TextValue { text } } }';

export class MondayClient {
  private apiToken: string;
  private boardId: string;

  constructor(apiToken: string) {
    this.apiToken = apiToken;
    this.boardId = process.env.MONDAY_BOARD_ID!;

    if (!this.apiToken) {
      throw new MondayError('Monday API credential is required', 'missing_config');
    }
    if (this.boardId !== '9846525471') {
      throw new MondayError('MONDAY_BOARD_ID must identify the configured coach registration board', 'missing_config');
    }
  }

  static async searchSchools(apiToken: string, query: string): Promise<SchoolLookupMatch[]> {
    const result = await MondayClient.requestGraphql<{
      boards: Array<{ items_page: { items: MondaySchoolItem[] } | null }>;
    }>(
      `query SearchCaliforniaSchools($filter: ItemsQuery!) {
        boards(ids: [9769607880]) {
          items_page(limit: 10, query_params: $filter) {
            items { id name column_values(ids: ${schoolColumnIds}) { id text } }
          }
        }
      }`,
      { filter: {
        operator: 'and',
        rules: [
          { column_id: 'name', operator: 'contains_text', compare_value: [query] },
          { column_id: 'text_mktk3n0d', operator: 'any_of', compare_value: ['CA'] },
        ],
      } },
      apiToken,
    );
    const items = result.boards?.[0]?.items_page?.items;
    if (!Array.isArray(items)) {
      throw new MondayError('Monday did not return school items', 'invalid_response');
    }

    return items.slice(0, 10).filter(item =>
      mondaySchoolIdSchema.safeParse(item.id).success && typeof item.name === 'string'
    ).map(item => {
      const text = (id: string) => {
        const value = item.column_values?.find(column => column.id === id)?.text;
        return typeof value === 'string' ? value : '';
      };
      return {
        id: item.id,
        name: item.name,
        street: text(schoolColumns.street),
        city: text(schoolColumns.city),
        zip: text(schoolColumns.zip),
        district: text(schoolColumns.district),
      };
    });
  }

  async getCoachItemStatus(itemId: string): Promise<{ boardId: string; statusText: string | null } | null> {
    const result = await this.requestGraphql<{
      items: Array<{ board: { id: string }; column_values: Array<{ text: string | null }> }>;
    }>(
      `query CoachItemStatus($itemId: ID!) {
        items(ids: [$itemId]) {
          board { id }
          column_values(ids: ["${MONDAY_COACH_COLUMNS.status}"]) { text }
        }
      }`,
      { itemId },
    );
    if (!Array.isArray(result.items)) {
      throw new MondayError('Monday did not return coach items', 'invalid_response');
    }

    const item = result.items[0];
    if (!item) return null;
    if (typeof item.board?.id !== 'string' || !Array.isArray(item.column_values)) {
      throw new MondayError('Monday did not return the coach board and columns', 'invalid_response');
    }
    return { boardId: item.board.id, statusText: item.column_values[0]?.text ?? null };
  }

  async updateCoachStatus({ itemId, email, status }: {
    itemId?: string | null;
    email?: string | null;
    status: 'Ast. Coach' | 'Completed';
  }): Promise<void> {
    const verifiedEmail = normalizeEmail(email);
    const coachItemId = itemId || (verifiedEmail && await this.findItemIdByEmail(verifiedEmail));
    if (!coachItemId) throw new MondayError('Monday coach item not found', 'no_item_returned');

    await this.updateCoachColumns(coachItemId, { [MONDAY_COACH_COLUMNS.status]: { label: status } });
  }

  async upsertCoach(profile: MondayCoachRecord, options?: MondayCoachRegistrationOptions): Promise<string> {
    const email = profile.email.trim().toLowerCase();
    if (!email) throw new MondayError('Monday coach upsert requires an email', 'missing_email_column');

    const itemId = profile.mondayCoachId || await this.findItemIdByEmail(email);
    const columnValues = buildCoachColumnValues(profile, itemId ? 'update' : 'create', options);
    if (itemId) return this.updateCoachColumns(itemId, columnValues);

    const variables = { boardId: this.boardId, columnValues: JSON.stringify(columnValues) };
    const idempotencyKey = createHash('sha256').update(JSON.stringify(['coach-create', this.boardId, email])).digest('hex');
    const result = await this.requestGraphql<{ create_item: { id: string } | null }>(
      `mutation CreateCoach($boardId: ID!, $itemName: String!, $columnValues: JSON!) {
        create_item(board_id: $boardId, item_name: $itemName, column_values: $columnValues) {
          id
        }
      }`,
      { ...variables, itemName: profile.fullName },
      idempotencyKey,
    );
    if (!result.create_item?.id) throw new MondayError('Monday did not return the new coach item', 'no_item_returned');
    return result.create_item.id;
  }

  private async updateCoachColumns(itemId: string, columnValues: Record<string, unknown>): Promise<string> {
    const result = await this.requestGraphql<{ change_multiple_column_values: { id: string } | null }>(
      `mutation UpdateCoach($boardId: ID!, $itemId: ID!, $columnValues: JSON!) {
        change_multiple_column_values(board_id: $boardId, item_id: $itemId, column_values: $columnValues) {
          id
        }
      }`,
      { boardId: this.boardId, itemId, columnValues: JSON.stringify(columnValues) },
    );
    if (!result.change_multiple_column_values?.id) {
      throw new MondayError('Monday did not return the updated coach item', 'no_item_returned');
    }
    return result.change_multiple_column_values.id;
  }

  private async findItemIdByEmail(email: string): Promise<string | null> {
    const exact = await this.requestGraphql<{ items_page_by_column_values: MondayEmailPage | null }>(
      `query FindCoachByEmail($boardId: ID!, $columns: [ItemsPageByColumnValuesQuery!]!) {
        items_page_by_column_values(board_id: $boardId, columns: $columns) { ${exactEmailFields} }
      }`,
      { boardId: this.boardId, columns: [{ column_id: MONDAY_COACH_COLUMNS.email, column_values: [email] }] },
    );
    if (!exact.items_page_by_column_values) {
      throw new MondayError('Monday did not return the coach board', 'board_not_returned');
    }
    const exactMatch = await this.firstMatchingEmailItem(exact.items_page_by_column_values, exactEmailFields, () => true);
    if (exactMatch) return exactMatch;

    // The exact lookup matches the entire stored Text value. Check padded legacy entries on a miss.
    const fallback = await this.requestGraphql<{ boards: Array<{ items_page: MondayEmailPage | null }> }>(
      `query FindCoachByPaddedEmail($boardId: ID!, $filter: ItemsQuery!) {
        boards(ids: [$boardId]) {
          items_page(query_params: $filter) { ${textEmailFields} }
        }
      }`,
      {
        boardId: this.boardId,
        filter: { rules: [{ column_id: MONDAY_COACH_COLUMNS.email, compare_value: [email], operator: 'contains_text' }] },
      },
    );
    const fallbackPage = fallback.boards?.[0]?.items_page;
    if (!fallbackPage) throw new MondayError('Monday did not return the coach board', 'board_not_returned');
    return this.firstMatchingEmailItem(fallbackPage, textEmailFields, item =>
      item.column_values?.some(value => value.text?.trim().toLowerCase() === email) ?? false,
    );
  }

  private async firstMatchingEmailItem(
    firstPage: MondayEmailPage,
    itemFields: string,
    matches: (item: MondayEmailItem) => boolean,
  ): Promise<string | null> {
    let firstId: string | null = null;
    let count = 0;
    let page = firstPage;
    for (;;) {
      if (!Array.isArray(page.items)) throw new MondayError('Monday did not return the coach items', 'invalid_response');
      for (const item of page.items) {
        if (matches(item)) {
          firstId ??= item.id;
          count += 1;
        }
      }
      if (!page.cursor) break;
      const next = await this.requestGraphql<{ next_items_page: MondayEmailPage | null }>(
        `query NextCoachEmailPage($cursor: String!) {
          next_items_page(cursor: $cursor) { ${itemFields} }
        }`,
        { cursor: page.cursor },
      );
      if (!next.next_items_page) throw new MondayError('Monday did not return the coach items', 'invalid_response');
      page = next.next_items_page;
    }
    if (count > 1) logger.warn('Multiple Monday coach items matched registration', { count });
    return firstId;
  }

  private requestGraphql<T>(
    query: string,
    variables: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<T> {
    return MondayClient.requestGraphql<T>(query, variables, this.apiToken, idempotencyKey);
  }

  private static async requestGraphql<T>(
    query: string,
    variables: Record<string, unknown>,
    apiToken: string,
    idempotencyKey?: string,
  ): Promise<T> {
    const operation = /^\s*(?:query|mutation)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(query)?.[1];
    const detail = operation ? { operation } : {};
    const response = await fetch('https://api.monday.com/v2', {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      headers: {
        Authorization: apiToken,
        'Content-Type': 'application/json',
        'API-Version': '2026-10',
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: JSON.stringify({ query, variables }),
    });
    if (!response.ok) {
      throw new MondayError(`Monday API returned HTTP ${response.status}`, `http_${response.status}`, detail);
    }

    const result: { data?: T; errors?: unknown[] } | null = await response.json().catch(() => null);
    if (!result) throw new MondayError('Monday GraphQL request failed', 'invalid_response', detail);
    if (!result.data || result.errors?.length) {
      throw new MondayError('Monday GraphQL request failed', mondayGraphqlReason(result.errors), { ...detail, ...mondayGraphqlDetail(result.errors) });
    }
    return result.data;
  }
}
