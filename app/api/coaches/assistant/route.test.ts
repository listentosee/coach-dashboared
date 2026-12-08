import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST, DELETE } from './route';
import { retiredEmail } from '@/lib/coaches/retire-assistant';

const mock = vi.hoisted(() => ({
  session: vi.fn(), workload: vi.fn(),
  getUser: vi.fn(), getAuthUser: vi.fn(), updateAuthUser: vi.fn(), sendEmail: vi.fn(), warning: vi.fn(), rpc: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: mock.session,
  getServiceRoleSupabaseClient: mock.workload,
}));
vi.mock('@/lib/supabase/auth-admin', () => ({ getUserById: mock.getAuthUser, updateUserById: mock.updateAuthUser }));
vi.mock('@/lib/integrations/sendgrid/send-email-alert', () => ({ sendEmailAlert: mock.sendEmail }));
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
let releasedEmail: string | null | undefined;
let auditRows: Row[];

function query(read: (values: Row) => DbResult) {
  const values: Row = {};
  const builder = {
    select: () => builder,
    eq: (key: string, value: string) => { values[key] = value; return builder; },
    in: (key: string, value: string[]) => { values[key] = value; return builder; },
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
  releasedEmail = null;
  auditRows = [];
  mock.getUser.mockResolvedValue({ data: { user: { id: head, email: callerEmail, email_confirmed_at: confirmedAt } }, error: null });
  mock.getAuthUser.mockResolvedValue({
    data: { user: { id: target, email, email_confirmed_at: confirmedAt } },
    error: null,
  });
  mock.sendEmail.mockResolvedValue(new Response(null, { status: 202 }));
  mock.updateAuthUser.mockResolvedValue({ error: null });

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
      if (table === 'profiles' && filters.id === target) {
        if (releasedEmail === undefined) return { data: null, error: { code: 'fixture_read_failed' } };
        return ok({ first_name: 'Verified', last_name: 'Assistant', full_name: 'Verified Assistant', released_email: releasedEmail });
      }
      throw new Error('Unexpected workload fixture query');
    }),
    rpc: mock.rpc,
  });
  mock.rpc.mockImplementation(async (procedure, args) => {
    if (procedure === 'designate_assistant') {
      current = { id: link, status: 'invited', assistant_id: null, invited_email: args.p_email };
      auditRows.push({ action: 'coach_assistant_designated', user_id: head });
      return ok({ link_id: link, status: 'invited' });
    }
    if (procedure === 'end_assistant') {
      const retiredAssistantId = current?.status === 'active' ? current.assistant_id : null;
      current = null;
      auditRows.push({ action: 'coach_assistant_ended', user_id: head });
      return ok({ link_id: link, retired_assistant_id: retiredAssistantId });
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

  it.each([confirmedAt, null])('rejects the caller’s own Auth email before opening the workload (confirmed at %s)', async (emailConfirmedAt) => {
    mock.getUser.mockResolvedValueOnce({
      data: { user: { id: head, email: callerEmail, email_confirmed_at: emailConfirmedAt } }, error: null,
    });
    const response = await designate({ email: ' Head@Example.Test ' });

    expect(response.status).toBe(409);
    expect((await response.json()).error.message).toBe(invalidAssignee);
    expect(mock.workload).not.toHaveBeenCalled();
    expect(mock.getAuthUser).not.toHaveBeenCalled();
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
    expect(mock.getAuthUser).not.toHaveBeenCalled();
  });
});

describe('assistant designation', () => {
  it.each(['  Assistant@Example.Test  ', 'assistant@example.test'])(
    'invites every address and never passes a profile ID', async (submitted) => {
      const response = await designate({ email: submitted });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ data: { status: 'invited' }, error: null });
      expect(mock.getAuthUser).not.toHaveBeenCalled();
      expect(mock.rpc).toHaveBeenCalledExactlyOnceWith('designate_assistant', {
        p_actor: head, p_email: email,
      });
      expect(mock.sendEmail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        to: email,
        html: expect.stringContaining('https://coach.cyber-guild.org/auth/register/assistant#email=assistant%40example.test'),
        text: expect.stringContaining('Roster Owner at Fixture School'),
      }));
      expect(mock.rpc).toHaveBeenCalledBefore(mock.sendEmail);
    },
  );

  it.each([
    { rpcMessage: alreadyAssigned, publicMessage: alreadyAssigned },
    { rpcMessage: invalidAssignee, publicMessage: invalidAssignee },
    { rpcMessage: 'private fixture database detail', publicMessage: invalidAssignee },
  ])('maps SQL precondition failures to fixed conflict copy', async ({ rpcMessage, publicMessage }) => {
    mock.rpc.mockResolvedValueOnce({ data: null, error: { code: '23514', message: rpcMessage } });

    const response = await designate();

    expect(response.status).toBe(409);
    expect((await response.json()).error.message).toBe(publicMessage);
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

});

describe('assistant removal', () => {
  it('retires the assistant before ending the signed-in head coach’s active link', async () => {
    current = { id: link, assistant_id: target, status: 'active' };

    const response = await remove();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { ended: true }, error: null });
    expect(mock.updateAuthUser).toHaveBeenCalledExactlyOnceWith(target, { email: retiredEmail(target), ban_duration: '876000h' });
    expect(mock.updateAuthUser).toHaveBeenCalledBefore(mock.rpc);
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith('end_assistant', {
      p_actor: head, p_link_id: link, p_reason: 'head_coach',
    });
  });

  it('reports a conflict when there is no open assistant link', async () => {
    expect((await remove()).status).toBe(409);
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it('restores sign-in and reports the same conflict when the link ends during removal', async () => {
    current = { id: link, status: 'active', assistant_id: target };
    mock.rpc.mockResolvedValueOnce({ data: null, error: { code: '23514', message: 'private fixture detail' }, status: 409 });

    const response = await remove();
    expect(response.status).toBe(409);
    expect((await response.json()).error.message).toBe('There is no open assistant link.');
    expect(mock.updateAuthUser).toHaveBeenCalledTimes(2);
    expect(mock.updateAuthUser).toHaveBeenLastCalledWith(target, { email, ban_duration: 'none' });
  });

  it.each([
    { state: 'retired', releasedEmail: email, status: 409, message: 'There is no open assistant link.' },
    { state: 'unknown', releasedEmail: undefined, status: 500, message: 'Could not update coach sign-in.' },
  ])('keeps Auth retired after a known refusal when the profile is $state', async (fixture) => {
    current = { id: link, status: 'active', assistant_id: target };
    releasedEmail = fixture.releasedEmail;
    mock.rpc.mockResolvedValueOnce({ data: null, error: { code: '23514' }, status: 409 });

    const response = await remove();

    expect(response.status).toBe(fixture.status);
    expect((await response.json()).error.message).toBe(fixture.message);
    expect(mock.updateAuthUser).toHaveBeenCalledExactlyOnceWith(
      target, { email: retiredEmail(target), ban_duration: '876000h' },
    );
  });

  it('ends an invitation with no Auth call', async () => {
    current = { id: link, status: 'invited', assistant_id: null };
    expect((await remove()).status).toBe(200);
    expect(mock.getAuthUser).not.toHaveBeenCalled();
    expect(mock.updateAuthUser).not.toHaveBeenCalled();
  });

  it.each([true, false])('reconciles a lost response when the profile retirement is %s', async (retired) => {
    current = { id: link, status: 'active', assistant_id: target };
    releasedEmail = retired ? email : null;
    mock.rpc.mockRejectedValueOnce(new Error('private transport error'));
    const response = await remove();
    expect(response.status).toBe(retired ? 200 : 500);
    expect(mock.updateAuthUser).toHaveBeenCalledTimes(retired ? 1 : 2);
    if (!retired) expect(mock.updateAuthUser).toHaveBeenLastCalledWith(target, { email, ban_duration: 'none' });
  });

  it('retires in Auth when an invitation was accepted during removal', async () => {
    current = { id: link, status: 'invited', assistant_id: null };
    mock.rpc.mockResolvedValueOnce(ok({ link_id: link, retired_assistant_id: target }));
    expect((await remove()).status).toBe(200);
    expect(mock.updateAuthUser).toHaveBeenCalledExactlyOnceWith(target, { email: retiredEmail(target), ban_duration: '876000h' });
    expect(mock.rpc).toHaveBeenCalledBefore(mock.updateAuthUser);
  });

  it('does not change Auth when the workload client cannot be constructed', async () => {
    current = { id: link, status: 'active', assistant_id: target };
    mock.workload.mockImplementationOnce(() => { throw new Error('fixture workload configuration error'); });
    expect((await remove()).status).toBe(500);
    expect(mock.updateAuthUser).not.toHaveBeenCalled();
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it('returns a sign-in error and makes no database call when Auth is unavailable', async () => {
    current = { id: link, status: 'active', assistant_id: target };
    mock.getAuthUser.mockResolvedValueOnce({ data: { user: null }, error: {} });
    const response = await remove();
    expect(response.status).toBe(500);
    expect((await response.json()).error.message).toBe('Could not update coach sign-in.');
    expect(mock.rpc).not.toHaveBeenCalled();
  });
});
