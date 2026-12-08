import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DELETE, GET, POST } from './route';
import { retiredEmail } from '@/lib/coaches/retire-assistant';

const mock = vi.hoisted(() => ({
  session: vi.fn(), workload: vi.fn(), user: vi.fn(), rpc: vi.fn(),
  authProfile: vi.fn(), updateAuth: vi.fn(), warn: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: mock.session, getServiceRoleSupabaseClient: mock.workload,
}));
vi.mock('@/lib/supabase/auth-admin', () => ({ getUserById: mock.authProfile, updateUserById: mock.updateAuth }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: vi.fn(), warn: mock.warn } }));

const admin = '00000000-0000-4000-8000-000000000001';
const outgoing = '00000000-0000-4000-8000-000000000002';
const assistant = '00000000-0000-4000-8000-000000000003';
const recipient = '00000000-0000-4000-8000-000000000004';
const rostered = '00000000-0000-4000-8000-000000000005';
const disabled = '00000000-0000-4000-8000-000000000006';
const pending = '00000000-0000-4000-8000-000000000007';
const unapproved = '00000000-0000-4000-8000-000000000008';
const elsewhere = '00000000-0000-4000-8000-000000000009';
const teamsOnly = '00000000-0000-4000-8000-000000000010';
const link = '00000000-0000-4000-8000-000000000011';
const otherLink = '00000000-0000-4000-8000-000000000012';
const rejectedRecipient = 'Choose a coach who has finished registration and has no students or teams.';
const missingLink = 'Assistant link not found.';
const fixtureTime = '2026-12-07T19:00:00+00:00';
const address = 'assistant@example.test';
type Row = Record<string, unknown>;
let adminRole: string;
let adminDisabledAt: string | null;
let profiles: Row[];
let assistants: Row[];
let competitors: Row[];
let teams: Row[];
let rowCap: number;

function row(id: string, name: string, override: Row = {}): Row {
  return {
    id, role: 'coach', full_name: name, disabled_at: null, is_approved: true,
    coach_registration_pending: false, released_email: null, ...override,
  };
}

function fulfilled(data: unknown) { return { data, error: null }; }

class Query {
  private filters: Record<string, (value: unknown) => boolean> = {};
  private limitRows = Infinity;
  private orderBy: string | undefined;

  constructor(private readonly table: string, private readonly session: boolean) {}
  select(columns: string) {
    if (columns.includes('(')) throw new Error('Unexpected embedded relation');
    return this;
  }
  eq(column: string, value: unknown) {
    this.filters[column] = (actual) => actual === value;
    return this;
  }
  neq(column: string, value: unknown) {
    this.filters[column] = (actual) => actual !== value;
    return this;
  }
  gt(column: string, value: string) {
    this.filters[column] = (actual) => typeof actual === 'string' && actual > value;
    return this;
  }
  is(column: string, value: unknown) { return this.eq(column, value); }
  in(column: string, options: unknown[]) {
    this.filters[column] = (actual) => options.includes(actual);
    return this;
  }
  order(column: string) { this.orderBy = column; return this; }
  limit(count: number) { this.limitRows = count; return this; }

  private matches(row: Row, fields: [string, (value: unknown) => boolean][]) {
    return fields.every(([column, check]) => check(row[column]));
  }

  private rows(): Row[] {
    const filters = { ...this.filters };
    if (this.session && this.table === 'profiles') {
      return [{ id: admin, role: adminRole, disabled_at: adminDisabledAt }]
        .filter((profile) => this.matches(profile, Object.entries(filters)));
    }
    if (this.session) throw new Error('Unexpected session relation');
    switch (this.table) {
      case 'profiles':
        return profiles.filter((profile) => this.matches(profile, Object.entries(filters)));
      case 'coach_assistants':
        return assistants.filter((item) => this.matches(item, Object.entries(filters)));
      case 'competitors':
        return competitors.filter((item) => this.matches(item, Object.entries(filters)));
      case 'teams':
        return teams.filter((item) => this.matches(item, Object.entries(filters)));
      default:
        throw new Error('Unexpected workload relation');
    }
  }

  async maybeSingle() { return fulfilled(this.rows()[0] ?? null); }
  async single() { return this.maybeSingle(); }
  then<T>(resolve: (result: { data: Row[]; count: number; error: null }) => T) {
    const rows = this.rows();
    const column = this.orderBy;
    const sorted = column ? [...rows].sort((a, b) => String(a[column]).localeCompare(String(b[column]))) : rows;
    return Promise.resolve(resolve({ data: sorted.slice(0, Math.min(rowCap, this.limitRows)), count: rows.length, error: null }));
  }
}

function request(method: string, search = '', body?: unknown) {
  return new NextRequest('https://fixture.example/api/admin/roster-transfer' + search, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const get = (from = outgoing) => GET(request('GET', '?from=' + from), {});
const post = (body: unknown = { fromCoachId: outgoing, toCoachId: recipient, confirm: 'TRANSFER' }) =>
  POST(request('POST', '', body), {});
const retry = (from = outgoing, to = assistant) =>
  POST(request('POST', '?retry=monday', { fromCoachId: from, toCoachId: to }), {});
const remove = (head = outgoing, linkId = link) => DELETE(request('DELETE', '', { headCoachId: head, linkId }), {});

beforeEach(() => {
  vi.resetAllMocks();
  adminRole = 'admin';
  adminDisabledAt = null;
  profiles = [
    row(outgoing, 'Outgoing Coach'),
    row(assistant, 'Zed Assistant', { is_approved: false }),
    row(recipient, 'Amy Recipient'),
    row(rostered, 'Coach With Students'),
    row(teamsOnly, 'Coach With Teams'),
    row(disabled, 'Disabled Coach', { disabled_at: fixtureTime }),
    row(pending, 'Pending Coach', { coach_registration_pending: true }),
    row(unapproved, 'Unapproved Coach', { is_approved: false }),
    row(elsewhere, 'Assistant Of Another Coach'),
  ];
  assistants = [
    { id: link, head_coach_id: outgoing, assistant_id: assistant, status: 'active', invited_email: address },
    { id: otherLink, head_coach_id: recipient, assistant_id: elsewhere, status: 'active', invited_email: 'private@example.test' },
  ];
  competitors = [{ coach_id: outgoing }, { coach_id: outgoing }, { coach_id: rostered }];
  teams = [{ coach_id: outgoing }, { coach_id: teamsOnly }];
  rowCap = Infinity;
  mock.user.mockResolvedValue({ data: { user: { id: admin } }, error: null });
  mock.session.mockReturnValue({ auth: { getUser: mock.user }, from: (table: string) => new Query(table, true) });
  mock.workload.mockReturnValue({ from: (table: string) => new Query(table, false), rpc: mock.rpc });
  mock.authProfile.mockResolvedValue({
    data: { user: { id: assistant, email: address, email_confirmed_at: fixtureTime } }, error: null,
  });
  mock.updateAuth.mockResolvedValue({ error: null });
  mock.rpc.mockImplementation(async (procedure, args) => {
    if (procedure === 'end_assistant') {
      const found = assistants.find((item) => item.id === args.p_link_id);
      const retiredAssistantId = found?.status === 'active' ? found.assistant_id : null;
      if (found) Object.assign(found, { status: 'ended', end_reason: args.p_reason });
      return fulfilled({ link_id: args.p_link_id, retired_assistant_id: retiredAssistantId });
    }
    if (procedure === 'admin_transfer_roster') {
      const prior = assistants.find((item) => item.head_coach_id === args.p_from && item.status === 'active');
      return fulfilled({ competitors_moved: 2, teams_moved: 1, retired_assistant_id: prior?.assistant_id ?? null });
    }
    throw new Error('Unexpected fixture function');
  });
});

describe('admin roster transfer admission', () => {
  it.each([get.bind(null, outgoing), post.bind(null, undefined), retry.bind(null, outgoing, assistant), remove.bind(null, outgoing, link)])(
    'requires a verified admin before using the workload', async (invoke) => {
      adminRole = 'coach';
      expect((await invoke()).status).toBe(403);
      expect(mock.workload).not.toHaveBeenCalled();
      expect(mock.rpc).not.toHaveBeenCalled();
    },
  );

  it('fails for a signed-out caller and for a disabled admin', async () => {
    mock.user.mockResolvedValueOnce({ data: { user: null }, error: null });
    expect((await get()).status).toBe(401);
    adminDisabledAt = fixtureTime;
    expect((await post()).status).toBe(403);
    expect(mock.workload).not.toHaveBeenCalled();
  });

  it.each([undefined, 'transfer', ' TRANSFER '])('requires the exact typed confirmation (%s)', async (confirm) => {
    const response = await post({ fromCoachId: outgoing, toCoachId: recipient, confirm });

    expect(response.status).toBe(400);
    expect(mock.rpc).not.toHaveBeenCalled();
  });
});

describe('roster transfer preview', () => {
  it('returns exact counts and never offers an open assistant as a recipient', async () => {
    profiles[1].is_approved = true;
    const response = await get();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      error: null,
      data: {
        competitorsCount: 2,
        teamsCount: 1,
        recipients: [
          { id: recipient, name: 'Amy Recipient' },
        ],
        assistant: { id: link, status: 'active', name: 'Zed Assistant' },
        isAssistant: false,
      },
    });
  });

  it('finds all occupied owners and eligible coaches under an enforced row cap', async () => {
    rowCap = 2;
    const eligibleLater = '00000000-0000-4000-8000-000000000013';
    profiles.push(row(eligibleLater, 'Eligible From A Later Page'));
    // The first occupied owner fills an entire result page. The second owner
    // must still be discovered before either coach is offered as a recipient.
    competitors.push(...Array.from({ length: 5 }, () => ({ coach_id: assistant })));
    competitors.push({ coach_id: recipient });

    const response = await get();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({
      competitorsCount: 2,
      teamsCount: 1,
      recipients: [{ id: eligibleLater, name: 'Eligible From A Later Page' }],
    });
  });

  it('uses the invited address for display and omits an unapproved invitee', async () => {
    assistants[0].status = 'invited';

    const response = await get();
    expect((await response.json()).data).toMatchObject({
      recipients: [{ id: recipient, name: 'Amy Recipient' }],
      assistant: { id: link, status: 'invited', name: address },
    });
  });
  it.each(['active', 'invited', 'ended'])('reports whether the selected coach is an active assistant (%s)', async (status) => {
    assistants[0].status = status;
    const response = await get(assistant);
    expect(response.status).toBe(200);
    expect((await response.json()).data.isAssistant).toBe(status === 'active');
  });
});

describe('admin removal of an exact assistant link', () => {
  it.each([
    { head: outgoing, linkId: otherLink, ended: false },
    { head: outgoing, linkId: link, ended: true },
  ])('denies a mismatched or ended link with the same fixed 404', async ({ head, linkId, ended }) => {
    if (ended) assistants[0].status = 'ended';

    const response = await remove(head, linkId);
    expect(response.status).toBe(404);
    expect((await response.json()).error.message).toBe(missingLink);
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it('maps an already-ended race to the same fixed 404', async () => {
    mock.rpc.mockResolvedValueOnce({ data: null, error: { code: '23514', message: 'fixture detail' }, status: 409 });
    const response = await remove();
    expect(response.status).toBe(404);
    expect((await response.json()).error.message).toBe(missingLink);
  });

  it('retires the assistant when an admin ends the selected link', async () => {
    const response = await remove();

    expect(await response.json()).toEqual({ data: { ended: true }, error: null });
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith('end_assistant', {
      p_actor: admin, p_link_id: link, p_reason: 'admin',
    });
    expect(assistants[0]).toMatchObject({ status: 'ended', end_reason: 'admin' });
    expect(mock.updateAuth).toHaveBeenCalledExactlyOnceWith(assistant, { email: retiredEmail(assistant), ban_duration: '876000h' });
    expect(mock.updateAuth).toHaveBeenCalledBefore(mock.rpc);
  });
  it('ends an invitation with no Auth call', async () => {
    assistants[0].status = 'invited';
    assistants[0].assistant_id = null;
    expect((await remove()).status).toBe(200);
    expect(mock.authProfile).not.toHaveBeenCalled();
    expect(mock.updateAuth).not.toHaveBeenCalled();
  });

  it('keeps Auth retired and reports success when the removal response is lost', async () => {
    profiles[1].released_email = address;
    mock.rpc.mockRejectedValueOnce(new Error('fixture transport failure'));
    expect(await (await remove()).json()).toEqual({ data: { ended: true }, error: null });
    expect(mock.updateAuth).toHaveBeenCalledTimes(1);
  });

  it('keeps Auth retired after a known removal refusal on an already retired account', async () => {
    profiles[1].released_email = address;
    mock.rpc.mockResolvedValueOnce({ data: null, error: { code: '23514' }, status: 409 });
    expect((await remove()).status).toBe(404);
    expect(mock.updateAuth).toHaveBeenCalledTimes(1);
  });
});

describe('roster transfer', () => {
  it('restores the assistant when the transfer is refused', async () => {
    mock.rpc.mockResolvedValueOnce({ data: null, error: { code: '23514', message: 'fixture detail' }, status: 409 });

    const response = await post();
    expect(response.status).toBe(409);
    expect((await response.json()).error.message).toBe(rejectedRecipient);
    expect(mock.updateAuth).toHaveBeenCalledTimes(2);
    expect(mock.updateAuth).toHaveBeenLastCalledWith(assistant, { email: address, ban_duration: 'none' });
  });

  it('retires the outgoing assistant before transferring and returns the committed counts', async () => {
    expect(await (await post()).json()).toEqual({
      data: { competitorsMoved: 2, teamsMoved: 1 },
      error: null,
    });
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith('admin_transfer_roster', {
      p_actor: admin, p_from: outgoing, p_to: recipient,
    });
    expect(mock.updateAuth).toHaveBeenCalledExactlyOnceWith(assistant, { email: retiredEmail(assistant), ban_duration: '876000h' });
    expect(mock.updateAuth).toHaveBeenCalledBefore(mock.rpc);
  });

  it('transfers with no Auth call when there is no active assistant', async () => {
    assistants[0].status = 'invited';
    expect((await post()).status).toBe(200);
    expect(mock.authProfile).not.toHaveBeenCalled();
    expect(mock.updateAuth).not.toHaveBeenCalled();
  });

  it('keeps the assistant retired after a lost transfer response', async () => {
    profiles[1].released_email = address;
    mock.rpc.mockRejectedValueOnce(new Error('fixture transport failure'));
    const response = await post();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      data: null, error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' },
    });
    expect(mock.updateAuth).toHaveBeenCalledExactlyOnceWith(assistant, { email: retiredEmail(assistant), ban_duration: '876000h' });
  });

  it('restores after a lost response when the profile is not retired', async () => {
    mock.rpc.mockResolvedValueOnce({ data: null, error: { code: 'fixture_error' }, status: 504 });
    expect((await post()).status).toBe(500);
    expect(mock.updateAuth).toHaveBeenCalledTimes(2);
    expect(mock.updateAuth).toHaveBeenLastCalledWith(assistant, { email: address, ban_duration: 'none' });
  });

  it('undoes a prepared retirement when the link ended before the transfer', async () => {
    mock.rpc.mockResolvedValueOnce(fulfilled({ competitors_moved: 2, teams_moved: 1, retired_assistant_id: null }));
    expect((await post()).status).toBe(200);
    expect(mock.updateAuth).toHaveBeenCalledTimes(2);
    expect(mock.updateAuth).toHaveBeenLastCalledWith(assistant, { email: address, ban_duration: 'none' });
  });

  it('returns the counts without restoring Auth if the assistant retired before the transfer', async () => {
    profiles[1].released_email = address;
    mock.rpc.mockResolvedValueOnce(fulfilled({ competitors_moved: 2, teams_moved: 1, retired_assistant_id: null }));
    expect(await (await post()).json()).toEqual({ data: { competitorsMoved: 2, teamsMoved: 1 }, error: null });
    expect(mock.updateAuth).toHaveBeenCalledExactlyOnceWith(
      assistant, { email: retiredEmail(assistant), ban_duration: '876000h' },
    );
  });

  it('rejects the removed Monday retry', async () => {
    const response = await retry();
    expect(response.status).toBe(400);
    expect((await response.json()).error.message).toBe('Invalid retry action.');
    expect(mock.workload).not.toHaveBeenCalled();
    expect(mock.rpc).not.toHaveBeenCalled();
  });
});
