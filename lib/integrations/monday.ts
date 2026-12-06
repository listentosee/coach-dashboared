import { createHash } from 'node:crypto';
import { logger } from '@/lib/logging/safe-logger';
import {
  buildCoachColumnValues, MONDAY_COACH_COLUMNS, toMondayPhone, type MondayCoachRecord,
} from './monday/coach-columns';
import { MondayError, mondayGraphqlDetail, mondayGraphqlReason } from './monday/errors';

export type { MondayCoachRecord } from './monday/coach-columns';

export interface MondayCoachUpsertProfile {
  email: string;
  fullName: string;
  firstName: string;
  lastName: string;
  schoolName?: string | null;
  organization?: string | null;
  mobileNumber?: string | null;
  phoneCountryCode?: string;
  division?: string | null;
  region?: string | null;
  mondayCoachId?: string | null;
}

interface MondayEmailItem {
  id: string;
  column_values?: Array<{ text?: string | null }>;
}

interface MondayEmailPage {
  cursor: string | null;
  items: MondayEmailItem[];
}

const exactEmailFields = 'cursor items { id }';
const textEmailFields = 'cursor items { id column_values(ids: ["' + MONDAY_COACH_COLUMNS.email + '"]) { ... on TextValue { text } } }';

export class MondayClient {
  private apiToken: string;
  private boardId: string;
  private baseUrl = 'https://api.monday.com/v2';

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

  async upsertCoach(profile: MondayCoachRecord | MondayCoachUpsertProfile): Promise<string> {
    const email = profile.email.trim().toLowerCase();
    if (!email) throw new MondayError('Monday coach upsert requires an email', 'missing_email_column');

    const itemId = profile.mondayCoachId || await this.findItemIdByEmail(email);
    const columnValues = 'meta' in profile
      ? buildCoachColumnValues(profile)
      : this.legacyCoachColumnValues(profile, email);

    const variables = { boardId: this.boardId, columnValues: JSON.stringify(columnValues) };
    if (itemId) {
      const result = await this.requestGraphql<{ change_multiple_column_values: { id: string } | null }>(
        `mutation UpdateCoach($boardId: ID!, $itemId: ID!, $columnValues: JSON!) {
          change_multiple_column_values(board_id: $boardId, item_id: $itemId, column_values: $columnValues) {
            id
          }
        }`,
        { ...variables, itemId },
      );
      if (!result.change_multiple_column_values?.id) {
        throw new MondayError('Monday did not return the updated coach item', 'no_item_returned');
      }
      return result.change_multiple_column_values.id;
    }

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

  // Task 6 switches the finish route to the v2 record and removes this adapter.
  private legacyCoachColumnValues(profile: MondayCoachUpsertProfile, email: string): Record<string, unknown> {
    const columns = MONDAY_COACH_COLUMNS;
    const text = {
      [columns.email]: email,
      [columns.firstName]: profile.firstName,
      [columns.lastName]: profile.lastName,
      [columns.schoolName]: profile.schoolName,
      [columns.organization]: profile.organization,
      [columns.region]: profile.region,
    };
    const values: Record<string, unknown> = {};
    for (const [column, value] of Object.entries(text)) {
      const trimmed = value?.trim();
      if (trimmed) values[column] = trimmed;
    }
    const phone = toMondayPhone(profile.mobileNumber ?? '');
    if (phone) values[columns.phone] = phone;
    return values;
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

  private async requestGraphql<T>(
    query: string,
    variables: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<T> {
    const operation = /^\s*(?:query|mutation)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(query)?.[1];
    const detail = operation ? { operation } : {};
    const response = await fetch(this.baseUrl, {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      headers: {
        Authorization: this.apiToken,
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
