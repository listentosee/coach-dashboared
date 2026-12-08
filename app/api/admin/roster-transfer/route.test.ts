import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DELETE, GET, POST } from './route';

const mock = vi.hoisted(() => ({
  session: vi.fn(), workload: vi.fn(), user: vi.fn(), rpc: vi.fn(),
  authProfile: vi.fn(), monday: vi.fn(), credential: vi.fn(), warn: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: mock.session, getServiceRoleSupabaseClient: mock.workload,
}));
vi.mock('@/lib/supabase/auth-admin', () => ({ getUserById: mock.authProfile }));
vi.mock('@/lib/integrations/monday', () => ({ MondayClient: class { updateCoachStatus = mock.monday; } }));
vi.mock('@/lib/secrets', () => ({ readCredential: mock.credential }));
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
const noRetry = 'This Monday update is no longer available.';
const promotedAt = '2026-12-07T19:00:00+00:00';
const address = 'promoted@example.test';
type Row = Record<string, unknown>;
type AuditMetadata = { from_coach_id: string; to_coach_id: string; assistant_outcome: string };
type AuditRow = { action: string; entity_type: string; entity_id: string; metadata: AuditMetadata; created_at: string };
let adminRole: string;
let adminDisabledAt: string | null;
let profiles: Row[];
let assistants: Row[];
let competitors: Row[];
let teams: Row[];
let audit: AuditRow[];
let rowCap: number;

function row(id: string, name: string, override: Row = {}): Row {
  return {
    id, role: 'coach', full_name: name, disabled_at: null, is_approved: true,
    coach_registration_pending: false, monday_coach_id: 'fixture-item', ...override,
  };
}

function fulfilled(data: unknown) { return { data, error: null }; }

class Query {
  private filters: Record<string, (value: unknown) => boolean> = {};
  private orClause: string | undefined;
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
  or(clause: string) { this.orClause = clause; return this; }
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
        return profiles.filter((profile) => this.matches(profile, Object.entries(filters)))
          .filter((profile) => !this.orClause || profile.is_approved === true || this.orClause.includes('id.eq.' + profile.id));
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

function promotionEvidence() {
  profiles = profiles.map((profile) => profile.id === assistant ? { ...profile, is_approved: true } : profile);
  assistants = assistants.map((item) => item.id === link
    ? { ...item, status: 'ended', end_reason: 'promoted', ended_at: promotedAt }
    : item);
  audit.push({
    action: 'admin_roster_transferred', entity_type: 'profiles', entity_id: outgoing, created_at: promotedAt,
    metadata: { from_coach_id: outgoing, to_coach_id: assistant, assistant_outcome: 'promoted' },
  });
}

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
    row(disabled, 'Disabled Coach', { disabled_at: promotedAt }),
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
  audit = [];
  rowCap = Infinity;
  mock.user.mockResolvedValue({ data: { user: { id: admin } }, error: null });
  mock.session.mockReturnValue({ auth: { getUser: mock.user }, from: (table: string) => new Query(table, true) });
  mock.workload.mockReturnValue({ from: (table: string) => new Query(table, false), rpc: mock.rpc });
  mock.credential.mockResolvedValue('fixture-token');
  mock.monday.mockResolvedValue(undefined);
  mock.authProfile.mockResolvedValue({
    data: { user: { id: assistant, email: '  PROMOTED@example.test  ', email_confirmed_at: promotedAt } }, error: null,
  });
  mock.rpc.mockImplementation(async (procedure, args) => {
    if (procedure === 'end_assistant') {
      const active = assistants.find((item) => item.id === args.p_link_id);
      if (active) Object.assign(active, { status: 'ended', end_reason: args.p_reason });
      return fulfilled({ link_id: args.p_link_id });
    }
    if (procedure === 'admin_transfer_roster') {
      const promoted = args.p_to === assistant;
      if (promoted) promotionEvidence();
      return fulfilled({ competitors_moved: 2, teams_moved: 1, promoted });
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
    adminDisabledAt = promotedAt;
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
  it('returns exact counts and all eligible empty recipients with the outgoing active assistant first', async () => {
    const response = await get();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      error: null,
      data: {
        competitorsCount: 2,
        teamsCount: 1,
        recipients: [
          { id: assistant, name: 'Zed Assistant', isActiveAssistant: true },
          { id: recipient, name: 'Amy Recipient', isActiveAssistant: false },
        ],
        assistant: { id: link, status: 'active', name: 'Zed Assistant' },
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
      recipients: [{ id: eligibleLater, name: 'Eligible From A Later Page', isActiveAssistant: false }],
    });
  });

  it('uses the invited address for display and does not offer an unapproved invitee as the promotion candidate', async () => {
    assistants[0].status = 'invited';

    const response = await get();
    expect((await response.json()).data).toMatchObject({
      recipients: [{ id: recipient, name: 'Amy Recipient', isActiveAssistant: false }],
      assistant: { id: link, status: 'invited', name: address },
    });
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
    mock.rpc.mockResolvedValueOnce({ data: null, error: { code: '23514', message: 'fixture detail' } });
    const response = await remove();
    expect(response.status).toBe(404);
    expect((await response.json()).error.message).toBe(missingLink);
  });

  it('ends the selected head coach’s specific link through the atomic RPC', async () => {
    const response = await remove();

    expect(await response.json()).toEqual({ data: { ended: true }, error: null });
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith('end_assistant', {
      p_actor: admin, p_link_id: link, p_reason: 'admin',
    });
    expect(assistants[0]).toMatchObject({ status: 'ended', end_reason: 'admin' });
  });
});

describe('transfer and Monday promotion', () => {
  it('maps a refused recipient to 409 with fixed copy and no provider call', async () => {
    mock.rpc.mockResolvedValueOnce({ data: null, error: { code: '23514', message: 'fixture detail' } });

    const response = await post();
    expect(response.status).toBe(409);
    expect((await response.json()).error.message).toBe(rejectedRecipient);
    expect(mock.monday).not.toHaveBeenCalled();
  });

  it('returns the committed transfer counts and does not call Monday for a regular replacement', async () => {
    expect(await (await post()).json()).toEqual({
      data: { competitorsMoved: 2, teamsMoved: 1, promoted: false, mondayPending: false },
      error: null,
    });
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith('admin_transfer_roster', {
      p_actor: admin, p_from: outgoing, p_to: recipient,
    });
    expect(mock.monday).not.toHaveBeenCalled();
  });

  it('uses the stored Monday item after the promoted transfer has committed', async () => {
    const response = await post({ fromCoachId: outgoing, toCoachId: assistant, confirm: 'TRANSFER' });
    expect((await response.json()).data).toEqual({
      competitorsMoved: 2, teamsMoved: 1, promoted: true, mondayPending: false,
    });
    expect(mock.monday).toHaveBeenCalledExactlyOnceWith({ itemId: 'fixture-item', status: 'Completed' });
    expect(mock.rpc).toHaveBeenCalledBefore(mock.monday);
    expect(mock.credential).toHaveBeenCalledExactlyOnceWith('mondayApi', 'coach_app');
    expect(mock.authProfile).not.toHaveBeenCalled();
  });

  it('returns a pending status and a fixed log when Monday fails after commit', async () => {
    mock.monday.mockRejectedValueOnce(new Error('provider detail ' + address + ' ' + assistant));

    const response = await post({ fromCoachId: outgoing, toCoachId: assistant, confirm: 'TRANSFER' });
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({
      competitorsMoved: 2, teamsMoved: 1, promoted: true, mondayPending: true,
    });
    expect(assistants[0]).toMatchObject({ status: 'ended', end_reason: 'promoted' });
    expect(audit).toHaveLength(1);
    expect(mock.warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(mock.warn.mock.calls)).not.toContain(address);
    expect(JSON.stringify(mock.warn.mock.calls)).not.toContain(assistant);
  });
});

describe('retry promotion Monday status', () => {
  it('repeats only the Monday update and uses a confirmed Auth email if there is no stored item ID', async () => {
    promotionEvidence();
    Object.assign(profiles[1], { monday_coach_id: null, email: 'spoof@example.test' });

    const response = await retry();

    expect(await response.json()).toEqual({ data: { mondayPending: false }, error: null });
    expect(mock.authProfile).toHaveBeenCalledExactlyOnceWith(assistant);
    expect(mock.monday).toHaveBeenCalledExactlyOnceWith({ itemId: null, email: address, status: 'Completed' });
    expect(mock.rpc).not.toHaveBeenCalled();
    expect(audit).toHaveLength(1);
  });

  it.each(['wrong source', 'wrong outcome', 'no promoted link', 'unapproved', 'disabled', 'open assistant'])(
    'refuses a retry when the retained link or current eligibility is invalid (%s)', async (scenario) => {
      promotionEvidence();
      if (scenario === 'wrong source') assistants[0].head_coach_id = recipient;
      if (scenario === 'wrong outcome') assistants[0].end_reason = 'transfer';
      if (scenario === 'no promoted link') assistants = assistants.filter((item) => item.id !== link);
      if (scenario === 'unapproved') profiles[1].is_approved = false;
      if (scenario === 'disabled') profiles[1].disabled_at = promotedAt;
      if (scenario === 'open assistant') assistants.push({ head_coach_id: recipient, assistant_id: assistant, status: 'active' });

      const response = await retry();

      expect(response.status).toBe(409);
      expect((await response.json()).error.message).toBe(noRetry);
      expect(mock.rpc).not.toHaveBeenCalled();
      expect(mock.monday).not.toHaveBeenCalled();
      expect(mock.authProfile).not.toHaveBeenCalled();
    },
  );

  it('does not treat an audit log entry as proof of a promotion', async () => {
    promotionEvidence();
    assistants = assistants.filter((item) => item.id !== link);

    expect((await retry()).status).toBe(409);
    expect(audit).toHaveLength(1);
    expect(mock.monday).not.toHaveBeenCalled();
  });

  it('does not send Monday a profile email or unconfirmed Auth email', async () => {
    promotionEvidence();
    Object.assign(profiles[1], { monday_coach_id: null, email: 'spoof@example.test' });
    mock.authProfile.mockResolvedValueOnce({ data: { user: { id: assistant, email: address } }, error: null });

    expect(await (await retry()).json()).toEqual({ data: { mondayPending: true }, error: null });
    expect(mock.monday).not.toHaveBeenCalled();
    expect(mock.rpc).not.toHaveBeenCalled();
  });
});
