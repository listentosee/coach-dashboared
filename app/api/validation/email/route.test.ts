import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  legacy: vi.fn(),
  scoped: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth: { getUser: mocks.getUser } }),
  getServiceRoleSupabaseClient: mocks.legacy,
}));
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.scoped }));

const email = 'fixture@example.invalid';
const actor = '6affea17-3fde-4973-bb3d-de4bf4cdce73';
const other = '00000000-0000-4000-8000-000000000002';
const competitor = '00000000-0000-4000-8000-000000000003';

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: actor } }, error: null });
  mocks.scoped.mockResolvedValue({ rpc: mocks.rpc });
  mocks.rpc.mockResolvedValue({ data: [], error: null });
  mocks.legacy.mockImplementation(() => { throw new Error('Unexpected legacy service client'); });
});

function checkEmails(body: object = { emails: [email] }) {
  return POST(new NextRequest('https://dashboard.example.invalid/api/validation/email', {
    method: 'POST',
    body: JSON.stringify(body),
  }));
}

describe('authenticated email precheck', () => {
  it.each([
    { data: { user: null }, error: null },
    { data: { user: { id: actor } }, error: { message: 'invalid session' } },
  ])('requires a verified session even with the retired public purpose', async (auth) => {
    mocks.getUser.mockResolvedValueOnce(auth);
    const response = await checkEmails({ emails: [email], purpose: 'coach_registration' });
    expect(response.status).toBe(401);
    expect(mocks.scoped).not.toHaveBeenCalled();
  });

  it('normalizes submitted email positions and sends only the verified actor and requested filters', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: [0], error: null });
    const response = await checkEmails({
      emails: ['  ', ' Fixture@example.invalid '],
      ignoreProfileIds: [actor, other],
      ignoreCompetitorIds: [competitor, other],
      actor: other,
      coachScopeId: other,
      role: 'coach_admin',
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'Email already in use', conflictIndexes: [1] });
    expect(mocks.scoped).toHaveBeenCalledExactlyOnceWith('coach_app');
    expect(mocks.getUser.mock.invocationCallOrder[0]).toBeLessThan(mocks.scoped.mock.invocationCallOrder[0]);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('email_conflict_indexes', {
      p_actor: actor,
      p_emails: [email],
      p_ignore_profile_ids: [actor, other],
      p_ignore_competitor_ids: [competitor, other],
    });
    expect(mocks.legacy).not.toHaveBeenCalled();
  });

  it('preserves both positions for repeated address inputs', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: [0, 1], error: null });
    const response = await checkEmails({ emails: [email, email.toUpperCase()] });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'Email already in use', conflictIndexes: [0, 1] });
  });

  it('returns a successful empty result and defaults both filters', async () => {
    const response = await checkEmails();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('email_conflict_indexes', {
      p_actor: actor, p_emails: [email], p_ignore_profile_ids: [], p_ignore_competitor_ids: [],
    });
  });

  it('does not query the database for email conflicts if every submitted string normalizes to blank', async () => {
    const response = await checkEmails({ emails: ['  ', '\t'] });
    expect(response.status).toBe(200);
    expect(mocks.scoped).not.toHaveBeenCalled();
  });

  it.each([
    { emails: [email], ignoreProfileIds: ['invalid'] },
    { emails: [email, email, email] },
    { emails: ['a'.repeat(255)] },
    { emails: [email], ignoreCompetitorIds: [actor, other, competitor] },
  ])('refuses malformed or oversized input before minting', async (body) => {
    expect((await checkEmails(body)).status).toBe(400);
    expect(mocks.scoped).not.toHaveBeenCalled();
  });

  it.each([
    { data: [3], error: null },
    { data: [0, 0], error: null },
    { data: { conflicts: [{ email, recordId: other }] }, error: null },
    { data: [], error: { message: 'private database error' } },
  ])('fails closed on a denied or invalid database receipt', async (reply) => {
    mocks.rpc.mockResolvedValueOnce(reply);
    const response = await checkEmails();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Failed to validate email uniqueness' });
  });
});
