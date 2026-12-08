import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST, DELETE } from './route';

const mock = vi.hoisted(() => ({
  session: vi.fn(), workload: vi.fn(),
  getUser: vi.fn(), authCandidate: vi.fn(), sendEmail: vi.fn(), mondayUpdate: vi.fn(),
  credential: vi.fn(), warning: vi.fn(), rpc: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: mock.session,
  getServiceRoleSupabaseClient: mock.workload,
}));
vi.mock('@/lib/supabase/auth-admin', () => ({ getUserById: mock.authCandidate }));
vi.mock('@/lib/integrations/sendgrid/send-email-alert', () => ({ sendEmailAlert: mock.sendEmail }));
vi.mock('@/lib/integrations/monday', () => ({
  MondayClient: class { updateCoachStatus = mock.mondayUpdate; },
}));
vi.mock('@/lib/secrets', () => ({ readCredential: mock.credential }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { warn: mock.warning, error: vi.fn() } }));

const head = 'fixture-head';
const target = 'fixture-target';
const email = 'assistant@example.test';
const callerEmail = 'head@example.test';
const link = 'fixture-link';
const alreadyAssigned = 'You already have an assistant coach. Remove them before adding another.';
const invalidAssignee = 'That person cannot be added as an assistant coach.';
const confirmedAt = '2026-12-07T00:00:00.000Z';

type Row = Record<string, unknown>;
type DbResult = { data: Row | null; error: { code: string; message?: string } | null };
let role: string;
let disabledAt: string | null;
let actingAsAssistant: boolean;
let current: Row | null;
let candidate: Row | null;
let candidateEmail: string;
let auditRows: Row[];

function query(read: (values: Row) => DbResult) {
  const values: Row = {};
  const builder = {
    select: () => builder,
    eq: (key: string, value: string) => { values[key] = value; return builder; },
    in: (key: string, value: string[]) => { values[key] = value; return builder; },
    filter: (key: string, operator: string, pattern: string) => {
      expect(key).toBe('email');
      expect(operator).toBe('imatch');
      values.emailPattern = pattern;
      return builder;
    },
    limit: () => builder,
    maybeSingle: async () => read(values),
    single: async () => read(values),
  };
  return builder;
}
const ok = (data: Row | null) => ({ data, error: null });
const request = (method: string, body?: unknown) => new NextRequest('https://different-request.example/api/coaches/assistant', {
  method,
  body: body === undefined ? undefined : JSON.stringify(body),
});
const designate = (body: unknown = { email }) => POST(request('POST', body), {});
const read = () => GET(request('GET'), {});
const remove = () => DELETE(request('DELETE'), {});

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://coach.cyber-guild.org');
  role = 'coach';
  disabledAt = null;
  actingAsAssistant = false;
  current = null;
  candidate = null;
  candidateEmail = email;
  auditRows = [];
  mock.getUser.mockResolvedValue({ data: { user: { id: head, email: callerEmail, email_confirmed_at: confirmedAt } }, error: null });
  mock.authCandidate.mockResolvedValue({
    data: { user: { id: target, email: '  Assistant@Example.Test  ', email_confirmed_at: confirmedAt } },
    error: null,
  });
  mock.sendEmail.mockResolvedValue(new Response(null, { status: 202 }));
  mock.credential.mockResolvedValue('fixture-token');
  mock.mondayUpdate.mockResolvedValue(undefined);

  mock.session.mockReturnValue({
    auth: { getUser: mock.getUser },
    from: (table: string) => query((filters) => {
      if (table === 'profiles' && filters.id === head) {
        return ok({
          id: head, role, disabled_at: disabledAt,
          first_name: 'Roster', last_name: 'Owner', full_name: 'Roster Owner', school_name: 'Fixture School',
        });
      }
      if (table === 'coach_assistants' && filters.assistant_id === head) {
        expect(filters.status).toEqual(['invited', 'active']);
        return ok(actingAsAssistant ? { id: 'fixture-incoming' } : null);
      }
      if (table === 'coach_assistants' && filters.head_coach_id === head) {
        expect(filters.status).toEqual(['invited', 'active']);
        return ok(current);
      }
      throw new Error('Unexpected session fixture query');
    }),
  });
  mock.workload.mockReturnValue({
    from: (table: string) => query((filters) => {
      if (table === 'profiles' && typeof filters.email === 'string') {
        return ok(filters.email === candidateEmail ? candidate : null);
      }
      if (table === 'profiles' && typeof filters.emailPattern === 'string') {
        const pattern = filters.emailPattern.replaceAll('[[:space:]]', '\\s');
        return ok(new RegExp(pattern, 'i').test(candidateEmail) ? candidate : null);
      }
      if (table === 'profiles' && filters.id === target) {
        return ok({ first_name: 'Verified', last_name: 'Assistant', full_name: 'Verified Assistant' });
      }
      throw new Error('Unexpected workload fixture query');
    }),
    rpc: mock.rpc,
  });
  mock.rpc.mockImplementation(async (procedure, args) => {
    if (procedure === 'designate_assistant') {
      const status = args.p_verified_profile_id ? 'active' : 'invited';
      current = { id: link, status, assistant_id: args.p_verified_profile_id, invited_email: args.p_email };
      auditRows.push({ action: 'coach_assistant_designated', user_id: head });
      if (status === 'active') auditRows.push({ action: 'coach_assistant_activated', user_id: target });
      return ok({ link_id: link, status });
    }
    if (procedure === 'end_assistant') {
      current = null;
      auditRows.push({ action: 'coach_assistant_ended', user_id: head });
      return ok({ link_id: link });
    }
    throw new Error('Unexpected fixture action');
  });
});

afterEach(() => vi.unstubAllEnvs());

describe('assistant designation admission', () => {
  it.each([read, designate, remove])('requires the verified coach session', async (invoke) => {
    mock.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });

    const response = await invoke();

    expect(response.status).toBe(401);
    expect(mock.workload).not.toHaveBeenCalled();
  });

  it.each(['admin', 'assistant', 'disabled'])('rejects a %s before reading or mutating privileged data', async (actor) => {
    if (actor === 'admin') role = 'admin';
    if (actor === 'disabled') disabledAt = confirmedAt;
    if (actor === 'assistant') actingAsAssistant = true;

    for (const response of [await read(), await designate(), await remove()]) {
      expect(response.status).toBe(403);
    }
    expect(mock.workload).not.toHaveBeenCalled();
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it('rejects an invalid email before opening the workload', async () => {
    expect((await designate({ email: 'invalid-email' })).status).toBe(400);
    expect(mock.workload).not.toHaveBeenCalled();
  });

  it.each([confirmedAt, null])('rejects the caller’s own Auth email before candidate lookup (confirmed at %s)', async (emailConfirmedAt) => {
    mock.getUser.mockResolvedValueOnce({
      data: { user: { id: head, email: callerEmail, email_confirmed_at: emailConfirmedAt } }, error: null,
    });
    const response = await designate({ email: ' Head@Example.Test ' });

    expect(response.status).toBe(409);
    expect((await response.json()).error.message).toBe(invalidAssignee);
    expect(mock.workload).not.toHaveBeenCalled();
    expect(mock.authCandidate).not.toHaveBeenCalled();
  });
});

describe('current assistant', () => {
  it('returns null when the head coach has no open link', async () => {
    const response = await read();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { assistant: null }, error: null });
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(mock.workload).not.toHaveBeenCalled();
  });

  it('returns only the pending invitation address', async () => {
    current = { id: link, status: 'invited', invited_email: email, head_coach_id: head };

    expect(await (await read()).json()).toEqual({
      data: { assistant: { status: 'invited', email } }, error: null,
    });
    expect(mock.workload).not.toHaveBeenCalled();
  });

  it('returns only the active link’s assistant display name', async () => {
    current = { id: link, status: 'active', assistant_id: target, invited_email: email };

    expect(await (await read()).json()).toEqual({
      data: { assistant: { status: 'active', name: 'Verified Assistant' } }, error: null,
    });
    expect(mock.authCandidate).not.toHaveBeenCalled();
  });
});

describe('assistant designation', () => {
  it.each([
    { reason: 'no profile', profile: false, pending: false, authEmail: email, confirmed: true, lookupFails: false },
    { reason: 'mismatched Auth email', profile: true, pending: false, authEmail: 'unrelated@example.test', confirmed: true, lookupFails: false },
    { reason: 'unconfirmed Auth email', profile: true, pending: false, authEmail: email, confirmed: false, lookupFails: false },
    { reason: 'Auth lookup failure', profile: true, pending: false, authEmail: email, confirmed: true, lookupFails: true },
    { reason: 'verified still-pending profile', profile: true, pending: true, authEmail: email, confirmed: true, lookupFails: false },
  ])('sends the same invitation when there is $reason', async ({ profile, pending, authEmail, confirmed, lookupFails }) => {
    if (profile) candidate = { id: target, coach_registration_pending: pending, monday_coach_id: '125' };
    if (lookupFails) mock.authCandidate.mockRejectedValueOnce(new Error('fixture directory error'));
    else mock.authCandidate.mockResolvedValueOnce({
      data: { user: { id: target, email: authEmail, email_confirmed_at: confirmed ? confirmedAt : null } },
      error: null,
    });

    const response = await designate({ email: '  Assistant@Example.Test  ' });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { status: 'invited' }, error: null });
    expect(mock.authCandidate).toHaveBeenCalledTimes(profile ? 1 : 0);
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith('designate_assistant', {
      p_actor: head, p_email: email, p_verified_profile_id: null,
    });
    expect(mock.mondayUpdate).not.toHaveBeenCalled();
    expect(mock.sendEmail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      to: email,
      html: expect.stringContaining('https://coach.cyber-guild.org/auth/register/assistant#email=assistant%40example.test'),
      text: expect.stringContaining('Roster Owner at Fixture School'),
    }));
    expect(mock.rpc).toHaveBeenCalledBefore(mock.sendEmail);
  });

  it('activates a confirmed registered candidate and updates the matched Monday coach once', async () => {
    candidate = { id: target, coach_registration_pending: false, monday_coach_id: '125' };

    const response = await designate({ email: ' Assistant@Example.Test ' });

    expect(await response.json()).toEqual({ data: { status: 'active' }, error: null });
    expect(mock.authCandidate).toHaveBeenCalledExactlyOnceWith(target);
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith('designate_assistant', {
      p_actor: head, p_email: email, p_verified_profile_id: target,
    });
    expect(mock.mondayUpdate).toHaveBeenCalledExactlyOnceWith({ itemId: '125', email, status: 'Ast. Coach' });
    expect(mock.rpc).toHaveBeenCalledBefore(mock.mondayUpdate);
    expect(mock.sendEmail).not.toHaveBeenCalled();
  });

  it('recognizes a legacy mixed-case padded profile only when its confirmed Auth address matches exactly', async () => {
    const submitted = 'as_sist+tag@example.test';
    candidateEmail = '  As_Sist+Tag@Example.Test  ';
    candidate = { id: target, coach_registration_pending: false, monday_coach_id: '125' };
    mock.authCandidate.mockResolvedValueOnce({
      data: { user: { id: target, email: 'AS_SIST+TAG@EXAMPLE.TEST', email_confirmed_at: confirmedAt } }, error: null,
    });

    const response = await designate({ email: submitted });

    expect(await response.json()).toEqual({ data: { status: 'active' }, error: null });
    expect(mock.authCandidate).toHaveBeenCalledExactlyOnceWith(target);
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith('designate_assistant', {
      p_actor: head, p_email: submitted, p_verified_profile_id: target,
    });
  });

  it('treats punctuation in an invitation address literally when searching legacy profiles', async () => {
    candidateEmail = '  AsXSist+Tag@Example.Test  ';
    candidate = { id: target, coach_registration_pending: false, monday_coach_id: '125' };

    const response = await designate({ email: 'as_sist+tag@example.test' });

    expect(await response.json()).toEqual({ data: { status: 'invited' }, error: null });
    expect(mock.authCandidate).not.toHaveBeenCalled();
    expect(mock.mondayUpdate).not.toHaveBeenCalled();
  });

  it.each([
    { rpcMessage: alreadyAssigned, publicMessage: alreadyAssigned },
    { rpcMessage: 'private fixture database detail', publicMessage: invalidAssignee },
  ])('maps SQL precondition failures to fixed conflict copy', async ({ rpcMessage, publicMessage }) => {
    mock.rpc.mockResolvedValueOnce({ data: null, error: { code: '23514', message: rpcMessage } });

    const response = await designate();

    expect(response.status).toBe(409);
    expect((await response.json()).error.message).toBe(publicMessage);
    expect(mock.mondayUpdate).not.toHaveBeenCalled();
    expect(mock.sendEmail).not.toHaveBeenCalled();
  });

  it('keeps the committed invite and audit after email delivery fails', async () => {
    mock.sendEmail.mockRejectedValueOnce(new Error(`provider detail ${email}`));
    const response = await designate();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: { status: 'invited', notice: 'invitation_email_failed' }, error: null,
    });
    expect(current).toMatchObject({ status: 'invited' });
    expect(auditRows).toEqual([{ action: 'coach_assistant_designated', user_id: head }]);
    expect(mock.rpc).toHaveBeenCalledOnce();
    expect(mock.sendEmail).toHaveBeenCalledOnce();
    expect(mock.warning).toHaveBeenCalledExactlyOnceWith(
      'Assistant coach invitation email failed', { reason: 'thrown_Error' },
    );
    expect(JSON.stringify(mock.warning.mock.calls)).not.toContain(email);
  });

  it.each([
    { header: 'credential_identity', status: 500, reason: 'credential_identity' },
    { header: 'sendgrid_403', status: 403, reason: 'sendgrid_403' },
    { header: null, status: 400, reason: 'status_400' },
    { header: `leak ${email}`, status: 500, reason: 'unknown' },
  ])('logs only the fixed reason code $reason when the invitation is not sent', async ({ header, status, reason }) => {
    mock.sendEmail.mockResolvedValueOnce(Response.json({ error: `detail ${email}` }, {
      status, headers: header ? { 'x-email-failure-reason': header } : undefined,
    }));
    const response = await designate();

    expect(await response.json()).toEqual({
      data: { status: 'invited', notice: 'invitation_email_failed' }, error: null,
    });
    expect(mock.warning).toHaveBeenCalledExactlyOnceWith('Assistant coach invitation email failed', { reason });
    expect(JSON.stringify(mock.warning.mock.calls)).not.toContain(email);
  });

  it('keeps a committed active designation and audit after Monday fails', async () => {
    candidate = { id: target, coach_registration_pending: false, monday_coach_id: null };
    mock.mondayUpdate.mockRejectedValueOnce(new Error(`provider detail ${email}`));
    const response = await designate();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: { status: 'active', notice: 'monday_update_failed' }, error: null,
    });
    expect(current).toMatchObject({ status: 'active' });
    expect(auditRows).toEqual([
      { action: 'coach_assistant_designated', user_id: head },
      { action: 'coach_assistant_activated', user_id: target },
    ]);
    expect(mock.mondayUpdate).toHaveBeenCalledExactlyOnceWith({ itemId: null, email, status: 'Ast. Coach' });
    expect(mock.rpc).toHaveBeenCalledOnce();
    expect(mock.warning).toHaveBeenCalledOnce();
    expect(JSON.stringify(mock.warning.mock.calls)).not.toContain(email);
  });
});

describe('assistant removal', () => {
  it('ends the signed-in head coach’s current link through the atomic action', async () => {
    current = { id: link, assistant_id: target, status: 'active' };

    const response = await remove();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { ended: true }, error: null });
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith('end_assistant', {
      p_actor: head, p_link_id: link, p_reason: 'head_coach',
    });
  });

  it('reports a conflict when there is no open assistant link', async () => {
    expect((await remove()).status).toBe(409);
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it('reports the same conflict when the link ends during the removal request', async () => {
    current = { id: link, status: 'active', assistant_id: target };
    mock.rpc.mockResolvedValueOnce({ data: null, error: { code: '23514', message: 'private fixture detail' } });

    const response = await remove();
    expect(response.status).toBe(409);
    expect((await response.json()).error.message).toBe('There is no open assistant link.');
  });
});
