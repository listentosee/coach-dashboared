import { createHash } from 'node:crypto';
import { MondayBoardMapper } from './monday/board-mapper';
import { MondayError, mondayGraphqlDetail, mondayGraphqlReason } from './monday/errors';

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

interface MondayEmailPage {
  cursor: string | null;
  items: Array<{ id: string; column_values: Array<{ email?: string | null }> }>;
}

export class MondayClient {
  private apiToken: string;
  private boardId: string;
  private baseUrl = 'https://api.monday.com/v2';
  private boardMapper: MondayBoardMapper;

  constructor() {
    this.apiToken = process.env.MONDAY_API_TOKEN!;
    this.boardId = process.env.MONDAY_BOARD_ID!;
    this.boardMapper = MondayBoardMapper.getInstance();

    if (!this.apiToken) {
      throw new MondayError('MONDAY_API_TOKEN environment variable is required', 'missing_config');
    }
    if (!this.boardId) {
      throw new MondayError('MONDAY_BOARD_ID environment variable is required', 'missing_config');
    }
  }

  async upsertCoach(profile: MondayCoachUpsertProfile): Promise<string> {
    const email = profile.email.trim().toLowerCase();
    const columnIds = await this.boardMapper.getColumnIds(this.boardId, [
      'Email', 'First Name', 'Last Name', 'School Name', 'Organization', 'Phone', 'Division', 'Region',
    ]);
    const emailColumnId = columnIds.get('Email');
    if (!email || !emailColumnId) {
      throw new MondayError('Monday coach upsert requires an email and a mapped Email column', 'missing_email_column');
    }

    const itemId = profile.mondayCoachId || await this.findItemIdByEmail(email, emailColumnId);
    const schoolColumnId = columnIds.get('School Name') ?? columnIds.get('Organization');
    const identityValues = [
      [columnIds.get('First Name'), profile.firstName],
      [columnIds.get('Last Name'), profile.lastName],
      [schoolColumnId, profile.schoolName?.trim() || profile.organization],
      [columnIds.get('Division'), profile.division],
      [columnIds.get('Region'), profile.region],
    ];
    const columnValues: Record<string, string | Record<string, string>> = {
      [emailColumnId]: { email, text: email },
    };

    for (const [columnId, value] of identityValues) {
      if (columnId && value?.trim()) columnValues[columnId] = value.trim();
    }

    const phoneColumnId = columnIds.get('Phone');
    const phone = profile.mobileNumber?.trim();
    if (phoneColumnId && phone) {
      columnValues[phoneColumnId] = { phone, countryShortName: profile.phoneCountryCode ?? 'US' };
    }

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

  private async findItemIdByEmail(email: string, emailColumnId: string): Promise<string | null> {
    const itemFields = `
      cursor
      items {
        id
        column_values(ids: [$emailColumnId]) {
          ... on EmailValue { email }
        }
      }
    `;
    const result = await this.requestGraphql<{ boards: Array<{ items_page: MondayEmailPage }> }>(
      `query FindCoachByEmail($boardId: ID!, $emailColumnId: String!, $filter: ItemsQuery!) {
        boards(ids: [$boardId]) {
          items_page(query_params: $filter) { ${itemFields} }
        }
      }`,
      {
        boardId: this.boardId,
        emailColumnId,
        filter: { rules: [{ column_id: emailColumnId, compare_value: [email], operator: 'contains_text' }] },
      },
    );

    let page = result.boards?.[0]?.items_page;
    if (!page) throw new MondayError('Monday did not return the coach board', 'board_not_returned');

    for (;;) {
      const match = page.items.find(item =>
        item.column_values.some(value => value.email?.trim().toLowerCase() === email),
      );
      if (match) return match.id;
      if (!page.cursor) return null;

      const next = await this.requestGraphql<{ next_items_page: MondayEmailPage }>(
        `query NextCoachEmailPage($cursor: String!, $emailColumnId: String!) {
          next_items_page(cursor: $cursor) { ${itemFields} }
        }`,
        { cursor: page.cursor, emailColumnId },
      );
      page = next.next_items_page;
    }
  }

  private async requestGraphql<T>(
    query: string,
    variables: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<T> {
    const response = await fetch(this.baseUrl, {
      method: 'POST',
      headers: {
        Authorization: this.apiToken,
        'Content-Type': 'application/json',
        'API-Version': '2024-01',
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: JSON.stringify({ query, variables }),
    });
    // The operation name is written in this file; it is never caller data.
    const operation = /^\s*(?:query|mutation)\s+([A-Za-z]+)/.exec(query)?.[1];
    const detail = operation ? { operation } : {};
    if (!response.ok) {
      throw new MondayError(`Monday API returned HTTP ${response.status}`, `http_${response.status}`, detail);
    }

    const result: { data?: T; errors?: unknown[] } | null = await response.json().catch(() => null);
    if (!result) throw new MondayError('Monday GraphQL request failed', 'invalid_response', detail);
    if (!result.data || result.errors?.length) {
      throw new MondayError('Monday GraphQL request failed', mondayGraphqlReason(result.errors), {
        ...detail, ...mondayGraphqlDetail(result.errors),
      });
    }
    return result.data;
  }
}
