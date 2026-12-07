import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as listReleaseCompetitors } from './admin/releases/route';
import { GET as exportWorkHours } from './coach-reports/work-based-learning-hours/export/route';
import { GET as readWorkHours } from './coach-reports/work-based-learning-hours/route';
import { POST as issueAccountLink } from './competitors/[id]/account-link/route';
import { GET as readDisclosures } from './competitors/[id]/disclosure-log/route';
import { POST as regenerateLink } from './competitors/[id]/regenerate-link/route';
import { PUT as toggleCompetitor } from './competitors/[id]/toggle-active/route';
import { PUT as updateCompetitor } from './competitors/[id]/update/route';
import { POST as bulkImport } from './competitors/bulk-import/route';
import { POST as checkDuplicates } from './competitors/check-duplicates/route';
import { POST as createCompetitor } from './competitors/create/route';
import { POST as maintainStatus } from './competitors/maintenance/update-statuses/route';
import { GET as listCompetitors } from './competitors/route';
import { POST as onboardCompetitor } from './game-platform/competitors/[id]/route';
import { GET as readGameDashboard } from './game-platform/dashboard/route';
import { GET as downloadReportCard } from './game-platform/report-card/[competitorId]/pdf/route';
import { GET as readReportCard } from './game-platform/report-card/[competitorId]/route';
import { POST as syncGameTeam } from './game-platform/teams/[id]/sync/route';
import { GET as listPagedReleases } from './releases/paged/route';
import { DELETE as removeTeamMember } from './teams/[id]/members/[competitor_id]/route';
import { POST as addTeamMember } from './teams/[id]/members/add/route';
import { GET as listTeamMembers } from './teams/[id]/members/route';
import { DELETE as deleteTeam } from './teams/[id]/route';
import { PUT as updateTeam } from './teams/[id]/update/route';
import { DELETE as deleteTeamImage, POST as uploadTeamImage } from './teams/[id]/upload-image/route';
import { POST as createTeam } from './teams/create/route';
import { GET as listTeams } from './teams/route';
import { POST as cancelAgreement } from './zoho/cancel/route';
import { GET as downloadAgreement } from './zoho/download/route';
import { POST as sendAgreement } from './zoho/send/route';
import { POST as uploadManualAgreement } from './zoho/upload-manual/route';

const mocks = vi.hoisted(() => ({
  server: vi.fn(),
  coachContext: vi.fn(),
  launch: vi.fn(),
  zohoToken: vi.fn(),
  readOwnerDisplay: vi.fn(),
  renderPdf: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: mocks.coachContext }) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: mocks.server,
  getServiceRoleSupabaseClient: mocks.server,
}));
vi.mock('@/lib/logging/safe-logger', () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock('@/lib/jobs/queue', () => ({ enqueueJob: vi.fn() }));
vi.mock('@/lib/validation/email-uniqueness', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/validation/email-uniqueness')>(),
  assertEmailsUnique: vi.fn(),
}));
vi.mock('@/lib/students/coach-approval', () => ({ isCoachApproved: async () => true }));
vi.mock('@/lib/students/account', () => ({
  provisionStudentAccount: async () => ({ handle: 'fixture-handle' }),
  issueActivationToken: async () => ({ token: 'fixture-token', expiresAt: '2026-12-08T00:00:00Z' }),
  StudentActivationDeniedError: class extends Error {},
}));
vi.mock('@/lib/integrations/game-platform/service', () => ({
  syncTeamWithGamePlatform: async () => ({ status: 'dry_run' }),
  deleteTeamFromGamePlatform: async () => ({ status: 'dry_run' }),
}));
vi.mock('./zoho/_lib/token', () => ({ getZohoAccessToken: mocks.zohoToken }));
vi.mock('@/lib/coaches/roster-owner-display', () => ({ readRosterOwnerDisplay: mocks.readOwnerDisplay }));
vi.mock('playwright', () => ({ chromium: { launch: mocks.launch } }));
vi.mock('playwright-core', () => ({ chromium: { launch: mocks.launch } }));
vi.mock('@/lib/reports/wbl-workbook', () => ({
  buildWblWorkbook: async (report: { coach: { id: string; name: string; school: string | null } }) =>
    new TextEncoder().encode(JSON.stringify(report.coach)),
}));

const head = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const actor = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const student = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const team = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const agreement = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const newCompetitor = {
  first_name: 'New', last_name: 'Competitor', email_school: 'new@example.test',
  is_18_or_over: false, division: 'high_school', grade: '11',
};

type Row = Record<string, unknown>;
type Fixtures = Record<string, Row[]>;

function rosterFixtures(status: 'active' | 'ended'): Fixtures {
  const competitor = {
    id: student, coach_id: head, first_name: 'Roster', last_name: 'Student', email_school: 'roster@example.test',
    division: 'high_school', grade: '11', status: 'profile', is_active: true, team_members: [],
  };
  return {
    profiles: [
      { id: actor, role: 'coach', disabled_at: null, full_name: 'Assistant' },
      { id: head, role: 'coach', disabled_at: null, full_name: 'Head', school_name: 'Fixture School' },
    ],
    coach_assistants: [{ assistant_id: actor, head_coach_id: head, status }],
    competitors: [competitor],
    teams: [{ id: team, coach_id: head, name: 'Roster Team', division: 'high_school', image_url: null }],
    team_members: [],
    agreements: [{
      id: agreement, competitor_id: student, request_id: 'fixture-request', provider: 'zoho',
      status: 'print_ready', template_kind: 'minor', metadata: { isPrintMode: true },
      competitors: { coach_id: head }, signed_pdf_path: 'fixture.pdf',
    }],
    release_eligible_competitors: [competitor],
    activity_logs: [],
  };
}

function testClient(rows: Fixtures, sessionRoster = false) {
  const storage = {
    upload: vi.fn(async () => ({ error: null })),
    remove: vi.fn(async () => ({ error: null })),
    download: vi.fn(async () => ({ data: new Blob(['fixture.pdf']), error: null })),
  };
  const rpc = vi.fn((name: string, _args: Row) => {
    const response = Promise.resolve({ data: 'profile', error: null });
    return name === 'regenerate_competitor_profile_link'
      ? Object.assign(response, {
          maybeSingle: async () => ({
            data: { profile_update_token: 'fixture-token', profile_update_token_expires: '2026-12-08T00:00:00Z' },
            error: null,
          }),
        })
      : response;
  });
  return {
    auth: { getUser: async () => ({ data: { user: { id: actor } }, error: null }) },
    from: (table: string) => {
      const query = new FixtureQuery(rows[table] ?? (rows[table] = []));
      return sessionRoster && table === 'competitors' ? query.eq('coach_id', expectedOwner(rows)) : query;
    },
    storage: { from: () => storage },
    rpc,
  };
}

class FixtureQuery {
  private predicates: Array<(row: Row) => boolean> = [];
  private insertValues: Row[] = [];
  private updateValues?: Row;
  private deleteRows = false;
  private rowLimit = Infinity;

  constructor(private readonly rows: Row[]) {}

  select() { return this; }
  order() { return this; }
  range() { return this; }
  limit(count: number) { this.rowLimit = count; return this; }
  eq(column: string, value: unknown) {
    this.predicates.push((row) => row[column] === value);
    return this;
  }
  in(column: string, values: unknown[]) {
    this.predicates.push((row) => values.includes(row[column]));
    return this;
  }
  is(column: string, value: unknown) { return this.eq(column, value); }
  neq(column: string, value: unknown) {
    this.predicates.push((row) => row[column] !== value);
    return this;
  }
  not() { return this; }
  or(filter: string) {
    if (filter.startsWith('email_school.eq.')) {
      this.predicates.push((row) => filter.includes(`email_school.eq.${row.email_school},`));
    }
    return this;
  }
  insert(values: Row | Row[]) {
    this.insertValues = (Array.isArray(values) ? values : [values]).map((row) => ({ id: 'inserted', ...row }));
    return this;
  }
  update(values: Row) { this.updateValues = values; return this; }
  delete() { this.deleteRows = true; return this; }

  private resultRows() {
    if (this.insertValues.length) {
      this.rows.push(...this.insertValues);
      return this.insertValues;
    }
    const matches = this.rows.filter((row) => this.predicates.every((matches) => matches(row)));
    if (this.deleteRows) {
      for (const row of matches) this.rows.splice(this.rows.indexOf(row), 1);
    }
    if (this.updateValues) {
      for (const row of matches) Object.assign(row, this.updateValues);
    }
    return matches.slice(0, this.rowLimit);
  }

  async single() {
    const rows = this.resultRows();
    return { data: rows.length === 1 ? rows[0] : null, error: rows.length === 1 ? null : { code: 'PGRST116' } };
  }

  async maybeSingle() {
    const rows = this.resultRows();
    return { data: rows.length === 1 ? rows[0] : null, error: rows.length > 1 ? { code: 'PGRST116' } : null };
  }

  then<T>(resolve: (result: { data: Row[]; count: number; error: null }) => T) {
    const data = this.resultRows();
    return Promise.resolve(resolve({ data, count: data.length, error: null }));
  }
}

function request(method: string, query = '', body?: Record<string, unknown> | FormData) {
  const multipart = body instanceof FormData;
  return new NextRequest(`https://fixture.test/api/route${query}`, {
    method,
    body: multipart ? body : body === undefined ? undefined : JSON.stringify(body),
    headers: multipart || !body ? undefined : { 'Content-Type': 'application/json' },
  });
}

function params<T>(value: T) { return { params: Promise.resolve(value) }; }

function formWithFile(name: string, file: File) {
  const form = new FormData();
  form.set(name, file);
  return form;
}

type ResultCheck = (response: Response, fixtures: Fixtures, client: ReturnType<typeof testClient>) => void | Promise<void>;
type RosterCase = {
  route: string;
  invoke: (fixtures: Fixtures) => Promise<Response>;
  active: number;
  ended: number;
  verify?: ResultCheck;
  sessionRoster?: boolean;
};

const routeCases: RosterCase[] = [
  {
    route: 'GET /admin/releases', invoke: () => listReleaseCompetitors(request('GET'), {}), active: 200, ended: 200,
    verify: async (response, fixtures) => {
      const { data } = await response.json();
      expect(data.competitors.map((row: Row) => row.id)).toEqual(fixtures.coach_assistants[0].status === 'active' ? [student] : []);
    },
  },
  {
    route: 'GET /coach-reports/work-based-learning-hours', invoke: () => readWorkHours(request('GET'), {}), active: 200, ended: 200,
    verify: async (response, fixtures) => {
      const { data } = await response.json();
      expect(data.coach).toEqual(expectedDisplay(fixtures));
      expectDisplayLookup(fixtures);
    },
  },
  {
    route: 'GET /coach-reports/work-based-learning-hours/export', invoke: () => exportWorkHours(request('GET')), active: 200, ended: 200,
    verify: async (response, fixtures) => {
      expect(await response.json()).toEqual(expectedDisplay(fixtures));
      expectDisplayLookup(fixtures);
    },
  },
  {
    route: 'POST /competitors/[id]/account-link',
    invoke: () => issueAccountLink(request('POST'), params({ id: student })),
    active: 200, ended: 404, verify: verifyAudit,
  },
  {
    route: 'GET /competitors/[id]/disclosure-log',
    invoke: () => readDisclosures(request('GET'), params({ id: student })),
    active: 200, ended: 403,
  },
  {
    route: 'POST /competitors/[id]/regenerate-link',
    invoke: () => regenerateLink(request('POST'), params({ id: student })),
    active: 200, ended: 404,
    verify: (response, fixtures, client) => {
      if (activeLink(fixtures)) {
        expect(client.rpc).toHaveBeenCalledWith('regenerate_competitor_profile_link', {
          p_competitor_id: student, p_acting_coach_id: null,
        });
      } else {
        expect(client.rpc).not.toHaveBeenCalled();
      }
      verifyAudit(response, fixtures, client);
    },
  },
  {
    route: 'PUT /competitors/[id]/toggle-active',
    invoke: () => toggleCompetitor(request('PUT', '', { is_active: false }), params({ id: student })),
    active: 200, ended: 404,
    verify: (_response, fixtures) => expect(fixtures.competitors[0].is_active).toBe(!activeLink(fixtures)),
  },
  {
    route: 'PUT /competitors/[id]/update',
    invoke: () => updateCompetitor(request('PUT', '', newCompetitor), params({ id: student })),
    active: 200, ended: 404, verify: verifyAudit,
  },
  {
    route: 'POST /competitors/bulk-import',
    invoke: () => bulkImport(request('POST', '', {
      rows: [newCompetitor],
      importMeta: { fileName: 'Fixture Student.csv', columnMapping: { email: 'student@example.test' } },
    }), {}),
    active: 200, ended: 200,
    verify: async (response, fixtures, client) => {
      expect((await response.json()).data.inserted).toBe(1);
      expect(fixtures.competitors.find((row) => row.id === 'inserted')?.coach_id).toBe(expectedOwner(fixtures));
      verifyAudit(response, fixtures, client);
    },
  },
  {
    route: 'POST /competitors/check-duplicates',
    invoke: () => checkDuplicates(request('POST', '', { first_name: 'Roster', last_name: 'Student' }), {}),
    active: 200, ended: 200,
    verify: async (response, fixtures) => {
      expect((await response.json()).data.exactMatches).toBe(activeLink(fixtures) ? 1 : 0);
    },
  },
  {
    route: 'POST /competitors/create', invoke: () => createCompetitor(request('POST', '', newCompetitor), {}), active: 201, ended: 201,
    verify: (response, fixtures, client) => {
      expect(fixtures.competitors.find((row) => row.id === 'inserted')?.coach_id).toBe(expectedOwner(fixtures));
      verifyAudit(response, fixtures, client);
    },
  },
  {
    route: 'POST /competitors/maintenance/update-statuses', invoke: () => maintainStatus(request('POST'), {}), active: 200, ended: 200,
    // This legacy RPC path gets its roster directly from session RLS.
    sessionRoster: true,
    verify: async (response, fixtures, client) => {
      expect((await response.json()).data.result.updated).toBe(activeLink(fixtures) ? 1 : 0);
      expect(client.rpc.mock.calls.map(([, arg]) => arg.p_competitor_id)).toEqual(activeLink(fixtures) ? [student] : []);
      verifyAudit(response, fixtures, client);
    },
  },
  {
    route: 'GET /competitors', invoke: () => listCompetitors(request('GET'), {}), active: 200, ended: 200,
    verify: async (response, fixtures) => {
      expect((await response.json()).data.competitors.map((row: Row) => row.id)).toEqual(activeLink(fixtures) ? [student] : []);
    },
  },
  {
    route: 'POST /game-platform/competitors/[id]',
    invoke: () => onboardCompetitor(request('POST', '?dryRun=true'), params({ id: student })),
    active: 200, ended: 404,
  },
  {
    route: 'GET /game-platform/dashboard', invoke: () => readGameDashboard(request('GET'), {}), active: 200, ended: 200,
    verify: async (response, fixtures) => {
      const { data } = await response.json();
      expect(data.controller.coachId).toBe(expectedOwner(fixtures));
      expect(data.global.totalCompetitors).toBe(activeLink(fixtures) ? 1 : 0);
    },
  },
  {
    route: 'GET /game-platform/report-card/[competitorId]/pdf',
    invoke: () => downloadReportCard(request('GET'), params({ competitorId: student })),
    active: 200, ended: 403,
    verify: async (response, fixtures) => {
      expect(mocks.launch).toHaveBeenCalledTimes(activeLink(fixtures) ? 1 : 0);
      if (activeLink(fixtures)) {
        expect(await response.text()).toBe('fixture-report.pdf');
        expect(mocks.renderPdf).toHaveBeenCalledWith(expect.objectContaining({
          footerTemplate: expect.stringContaining('Coach: Delegated Coach • Delegated School'),
        }));
      } else {
        expect(mocks.renderPdf).not.toHaveBeenCalled();
      }
      expectDisplayLookup(fixtures);
    },
  },
  {
    route: 'GET /game-platform/report-card/[competitorId]',
    invoke: () => readReportCard(request('GET'), params({ competitorId: student })),
    active: 200, ended: 403,
  },
  {
    route: 'POST /game-platform/teams/[id]/sync',
    invoke: () => syncGameTeam(request('POST', '?dryRun=true'), params({ id: team })),
    active: 200, ended: 404,
  },
  {
    route: 'GET /releases/paged', invoke: () => listPagedReleases(request('GET'), {}), active: 200, ended: 200,
    verify: async (response, fixtures) => {
      expect((await response.json()).data.competitors.map((row: Row) => row.id)).toEqual(activeLink(fixtures) ? [student] : []);
    },
  },
  {
    route: 'DELETE /teams/[id]/members/[competitor_id]',
    invoke: (fixtures) => {
      fixtures.team_members.push({ id: 'fixture-member', team_id: team, competitor_id: student, position: 1 });
      return removeTeamMember(request('DELETE'), params({ id: team, competitor_id: student }));
    },
    active: 200, ended: 404,
    verify: (response, fixtures, client) => {
      expect(fixtures.team_members).toHaveLength(activeLink(fixtures) ? 0 : 1);
      verifyAudit(response, fixtures, client);
    },
  },
  {
    route: 'POST /teams/[id]/members/add',
    invoke: () => addTeamMember(request('POST', '', { competitor_id: student, position: 1 }), params({ id: team })),
    active: 200, ended: 404, verify: verifyAudit,
  },
  {
    route: 'GET /teams/[id]/members',
    invoke: (fixtures) => {
      fixtures.team_members.push({ id: 'fixture-member', team_id: team, competitor_id: student });
      return listTeamMembers(request('GET'), params({ id: team }));
    },
    active: 200, ended: 404,
    verify: async (response, fixtures) => {
      if (activeLink(fixtures)) expect((await response.json()).data.members[0].competitor_id).toBe(student);
    },
  },
  {
    route: 'DELETE /teams/[id]', invoke: () => deleteTeam(request('DELETE'), params({ id: team })), active: 200, ended: 404,
    verify: (response, fixtures, client) => {
      expect(fixtures.teams).toHaveLength(activeLink(fixtures) ? 0 : 1);
      verifyAudit(response, fixtures, client);
    },
  },
  {
    route: 'PUT /teams/[id]/update',
    invoke: () => updateTeam(request('PUT', '', { name: 'Updated Team' }), params({ id: team })),
    active: 200, ended: 500,
    verify: (_response, fixtures) => expect(fixtures.teams[0].name).toBe(activeLink(fixtures) ? 'Updated Team' : 'Roster Team'),
  },
  {
    route: 'POST /teams/[id]/upload-image',
    invoke: () => {
      const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
      const form = formWithFile('file', new File([png], 'fixture.png', { type: 'image/png' }));
      return uploadTeamImage(request('POST', '', form), params({ id: team }));
    },
    active: 200, ended: 403,
    verify: (_response, fixtures) => {
      if (activeLink(fixtures)) expect(fixtures.teams[0].image_url).toMatch(`_team_uploads/${head}/${team}/`);
      else expect(fixtures.teams[0].image_url).toBeNull();
    },
  },
  {
    route: 'DELETE /teams/[id]/upload-image',
    invoke: (fixtures) => {
      fixtures.teams[0].image_url = `_team_uploads/${head}/${team}/${agreement}.png`;
      return deleteTeamImage(request('DELETE'), params({ id: team }));
    },
    active: 200, ended: 403,
    verify: (_response, fixtures) => expect(fixtures.teams[0].image_url === null).toBe(activeLink(fixtures)),
  },
  {
    route: 'POST /teams/create',
    invoke: () => createTeam(request('POST', '', { name: 'New Team' }), {}),
    active: 200, ended: 200,
    verify: (response, fixtures, client) => {
      expect(fixtures.teams.find((row) => row.name === 'New Team')?.coach_id).toBe(expectedOwner(fixtures));
      verifyAudit(response, fixtures, client);
    },
  },
  {
    route: 'GET /teams', invoke: () => listTeams(request('GET'), {}), active: 200, ended: 200,
    verify: async (response, fixtures) => {
      expect((await response.json()).data.teams.map((row: Row) => row.id)).toEqual(activeLink(fixtures) ? [team] : []);
    },
  },
  {
    route: 'POST /zoho/cancel',
    invoke: (fixtures) => {
      fixtures.agreements[0].signers = [{ name: 'Fixture Guardian', email: 'guardian@example.test' }];
      return cancelAgreement(request('POST', '', { agreementId: agreement, reason: 'Fixture Guardian called' }), {});
    },
    active: 200, ended: 403,
    verify: (response, fixtures, client) => {
      expect(fixtures.agreements).toHaveLength(activeLink(fixtures) ? 0 : 1);
      verifyAudit(response, fixtures, client);
    },
  },
  {
    route: 'GET /zoho/download',
    invoke: () => downloadAgreement(request('GET', `?agreementId=${agreement}&file=signed`)),
    active: 200, ended: 403,
    verify: async (response, fixtures) => {
      if (activeLink(fixtures)) expect(await response.text()).toBe('fixture.pdf');
    },
  },
  {
    route: 'POST /zoho/send',
    invoke: () => sendAgreement(request('POST', '', { competitorId: student, mode: 'print' }), {}),
    active: 200, ended: 403,
    verify: async (response, fixtures) => {
      if (activeLink(fixtures)) expect((await response.json()).data.requestId).toBe('fixture-request');
    },
  },
  {
    route: 'POST /zoho/upload-manual',
    invoke: (fixtures) => {
      fixtures.agreements[0].status = 'completed';
      const form = formWithFile('file', new File(['fixture.pdf'], 'fixture.pdf', { type: 'application/pdf' }));
      form.set('agreementId', agreement);
      return uploadManualAgreement(request('POST', '', form), {});
    },
    active: 400, ended: 403,
    verify: async (response, fixtures) => {
      expect((await response.json()).error.code).toBe(activeLink(fixtures) ? 'already_completed' : 'coach_mismatch');
    },
  },
];

function activeLink(fixtures: Fixtures) { return fixtures.coach_assistants[0].status === 'active'; }
function expectedOwner(fixtures: Fixtures) { return activeLink(fixtures) ? head : actor; }

function expectedDisplay(fixtures: Fixtures) {
  return activeLink(fixtures)
    ? { id: head, name: 'Delegated Coach', school: 'Delegated School' }
    : { id: actor, name: 'Assistant', school: null };
}

function expectDisplayLookup(fixtures: Fixtures) {
  if (activeLink(fixtures)) expect(mocks.readOwnerDisplay).toHaveBeenCalledExactlyOnceWith(head);
  else expect(mocks.readOwnerDisplay).not.toHaveBeenCalled();
}

function verifyAudit(_response: Response, fixtures: Fixtures, _client: ReturnType<typeof testClient>) {
  if (!activeLink(fixtures)) return;
  expect(fixtures.activity_logs[0]).toMatchObject({
    user_id: actor,
    metadata: { roster_owner_id: head },
  });
  // The database receives JSON with undefined fields omitted.
  const emittedMetadata = JSON.parse(JSON.stringify(fixtures.activity_logs[0].metadata));
  for (const key of ['competitor_name', 'team_name', 'agreement_snapshot', 'reason', 'import_meta']) {
    expect(emittedMetadata).not.toHaveProperty(key);
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })));
  vi.stubEnv('ZOHO_SIGN_BASE_URL', 'https://zoho.fixture.test');
  mocks.coachContext.mockReturnValue(undefined);
  mocks.zohoToken.mockResolvedValue('fixture-token');
  mocks.readOwnerDisplay.mockResolvedValue({
    first_name: 'Delegated', last_name: 'Coach', full_name: 'Delegated Coach', school_name: 'Delegated School',
  });
  mocks.renderPdf.mockResolvedValue(new TextEncoder().encode('fixture-report.pdf'));
  mocks.launch.mockResolvedValue({
    close: async () => {},
    newPage: async () => ({
      goto: async () => {},
      waitForSelector: async () => {},
      emulateMedia: async () => {},
      evaluate: async () => ({ competitorName: 'Roster Student', headerText: 'Fixture School' }),
      pdf: mocks.renderPdf,
    }),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe.each(routeCases)('$route', ({ invoke, active, ended, verify, sessionRoster }) => {
  it.each(['active', 'ended'] as const)('enforces roster assignment when the link is %s', async (status) => {
    const fixtures = rosterFixtures(status);
    const client = testClient(fixtures, sessionRoster);
    mocks.server.mockReturnValue(client);

    const response = await invoke(fixtures);
    expect(response.status, await response.clone().text()).toBe(status === 'active' ? active : ended);
    await verify?.(response, fixtures, client);
  });
});

describe('admin and coach route contracts', () => {
  it('keeps the selected release summary scoped to the query override', async () => {
    const fixtures = rosterFixtures('active');
    fixtures.profiles[0].role = 'admin';
    fixtures.release_eligible_competitors.push({ id: 'other-student', coach_id: 'other-coach' });
    mocks.coachContext.mockReturnValue({ value: 'other-coach' });
    mocks.server.mockReturnValue(testClient(fixtures));

    const response = await listPagedReleases(request('GET', `?coach_id=${head}`), {});

    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({
      isAdmin: true,
      coachContext: head,
      competitors: [{ id: student }],
      summary: { total: 1 },
    });
  });

  it('preserves unscoped admin reads when no coach is selected', async () => {
    const fixtures = rosterFixtures('active');
    fixtures.profiles[0].role = 'admin';
    fixtures.teams.push({ id: 'unscoped-team', coach_id: 'other-coach' });
    mocks.server.mockReturnValue(testClient(fixtures));

    const response = await listTeams(request('GET'), {});

    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({
      isAdmin: true,
      teams: [{ id: team }, { id: 'unscoped-team' }],
    });
  });

  it('keeps the selected-coach requirement for admin edits', async () => {
    const fixtures = rosterFixtures('active');
    fixtures.profiles[0].role = 'admin';
    mocks.server.mockReturnValue(testClient(fixtures));

    const response = await createCompetitor(request('POST', '', newCompetitor), {});

    expect(response.status).toBe(403);
    expect((await response.json()).error).toEqual({ code: 'FORBIDDEN', message: 'Select a coach context to edit' });
    expect(fixtures.competitors).toHaveLength(1);
  });

  it('ignores admin context cookies and query overrides for ended assistants', async () => {
    const fixtures = rosterFixtures('ended');
    mocks.coachContext.mockReturnValue({ value: head });
    mocks.server.mockReturnValue(testClient(fixtures));

    const response = await listPagedReleases(request('GET', `?coach_id=${head}`), {});

    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({
      isAdmin: false,
      coachContext: null,
      competitors: [],
      summary: { total: 0 },
    });
  });
});

describe('agreement cancellation roster checks', () => {
  it.each([
    { status: 'completed', provider: 'zoho' },
    { status: 'print_ready', provider: 'other-provider' },
  ])('denies ended assistants before revealing agreement state ($status / $provider)', async ({ status, provider }) => {
    const fixtures = rosterFixtures('ended');
    Object.assign(fixtures.agreements[0], { status, provider });
    mocks.server.mockReturnValue(testClient(fixtures));

    const response = await cancelAgreement(request('POST', '', { agreementId: agreement }), {});

    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe('coach_mismatch');
    expect(mocks.zohoToken).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(fixtures.agreements).toHaveLength(1);
  });

  it.each([
    { status: 'completed', provider: 'zoho', http: 409, code: 'agreement_terminal' },
    { status: 'print_ready', provider: 'other-provider', http: 400, code: 'unsupported_provider' },
  ])('preserves the agreement state response for an authorized roster ($code)', async ({ status, provider, http, code }) => {
    const fixtures = rosterFixtures('active');
    Object.assign(fixtures.agreements[0], { status, provider });
    mocks.server.mockReturnValue(testClient(fixtures));

    const response = await cancelAgreement(request('POST', '', { agreementId: agreement }), {});

    expect(response.status).toBe(http);
    expect((await response.json()).error.code).toBe(code);
    expect(mocks.zohoToken).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['coach', 'admin'])('retains the prior cancellation audit fields for a %s', async (role) => {
    const fixtures = rosterFixtures('ended');
    fixtures.profiles[0].role = role;
    if (role === 'admin') mocks.coachContext.mockReturnValue({ value: head });
    else fixtures.competitors[0].coach_id = actor;
    mocks.server.mockReturnValue(testClient(fixtures));

    const response = await cancelAgreement(request('POST', '', { agreementId: agreement, reason: 'Legacy audit reason' }), {});

    expect(response.status).toBe(200);
    expect(fixtures.activity_logs[0]).toMatchObject({
      user_id: actor,
      metadata: {
        competitor_name: 'Roster Student',
        reason: 'Legacy audit reason',
        agreement_snapshot: { id: agreement },
      },
    });
  });
});
