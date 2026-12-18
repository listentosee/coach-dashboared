import { NextRequest } from 'next/server';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SignedXml } from 'xml-crypto';
import { SKILLBIT_ACS_URL, SKILLBIT_RELAY_STATE } from '@/lib/integrations/game-platform/saml/constants';
import { makeSamlFixtureKeys } from '@/lib/integrations/game-platform/saml/fixtures/signing-keys';
import { CredentialUnavailableError } from '@/lib/secrets/errors';
import { captureMessage } from '@sentry/nextjs';
import { GET } from './route';

vi.mock('@sentry/nextjs', () => ({ captureMessage: vi.fn() }));

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), resolveWorkloadRole: vi.fn(), createScopedServerClient: vi.fn(), getWorkload: vi.fn(), from: vi.fn(),
  eq: vi.fn(), select: vi.fn(), maybeSingle: vi.fn(), insert: vi.fn(), ensureGameHandle: vi.fn(),
  readApproval: vi.fn(), readCredential: vi.fn(), logError: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth: { getUser: mocks.getUser } }),
  getServiceRoleSupabaseClient: mocks.getWorkload,
}));
vi.mock('@/lib/supabase/workload-role', () => ({ resolveWorkloadRole: mocks.resolveWorkloadRole }));
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.createScopedServerClient }));
vi.mock('@/lib/supabase/scoped-token', () => ({
  ScopedIdentityUnavailableError: class ScopedIdentityUnavailableError extends Error {},
}));
vi.mock('@/lib/identity/game-handle', () => ({ ensureGameHandle: mocks.ensureGameHandle }));
vi.mock('@/lib/secrets', () => ({ readCredential: mocks.readCredential, CredentialUnavailableError }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: mocks.logError } }));

const userId = '00000000-0000-4000-8000-000000000001';
const competitorId = '00000000-0000-4000-8000-000000000002';
const handle = 'cg-ab2cd3';
const firstName = 'Fixture & Student';
const competitor = { id: competitorId, game_handle: handle, first_name: firstName, status: 'profile', is_active: true };
const user = { id: userId, app_metadata: { account_type: 'student' } };
const request = new NextRequest('https://coach.test/api/game-platform/saml/launch?RelayState=https%3A%2F%2Fexample.invalid');
let keys: ReturnType<typeof makeSamlFixtureKeys>;

beforeAll(() => { keys = makeSamlFixtureKeys(); });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user }, error: null });
  mocks.resolveWorkloadRole.mockResolvedValue('coach_student');
  mocks.getWorkload.mockReturnValue({ from: mocks.from });
  mocks.readApproval.mockResolvedValue({ data: { is_approved: true }, error: null });
  mocks.from.mockImplementation((table: string) => ({
    select: (projection: string) => {
      if (projection === 'coach_id') return {
        eq: () => ({ maybeSingle: async () => ({ data: { coach_id: 'fixture-coach' } }) }),
      };
      if (table === 'profiles' && projection === 'is_approved') return {
        eq: () => ({ maybeSingle: mocks.readApproval }),
      };
      return mocks.select(projection);
    },
    insert: mocks.insert,
  }));
  mocks.select.mockReturnValue({ eq: mocks.eq });
  mocks.eq.mockReturnValue({ maybeSingle: mocks.maybeSingle });
  mocks.maybeSingle.mockResolvedValue({ data: competitor, error: null });
  mocks.insert.mockResolvedValue({ error: null });
  mocks.readCredential.mockImplementation((operation: string) => operation === 'gamePlatformSamlKey'
    ? keys.privateKeyPem : keys.certificatePem);
});

it('returns 401 before opening a database or Vault client if signed out', async () => {
  mocks.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
  const response = await GET(request, {});
  expect(response.status).toBe(401);
  expect(response.headers.get('content-type')).toContain('text/html');
  const html = await response.text();
  expect(html).toContain('Sign in to enter the game.');
  expect(html).toContain('href="/auth/login"');
  expect(captureMessage).not.toHaveBeenCalled();
  expect(mocks.createScopedServerClient).not.toHaveBeenCalled();
  expect(mocks.getWorkload).not.toHaveBeenCalled();
  expect(mocks.readCredential).not.toHaveBeenCalled();
});

it('returns 403 for a pending profile and 409 for a completed profile without a handle', async () => {
  mocks.maybeSingle.mockResolvedValueOnce({ data: { ...competitor, status: 'pending' }, error: null });
  const pending = await GET(request, {});
  expect(pending.status).toBe(403);
  expect(pending.headers.get('content-type')).toContain('text/html');
  const pendingHtml = await pending.text();
  expect(pendingHtml).toContain('Finish your profile first.');
  expect(pendingHtml).toContain('href="/student"');
  mocks.maybeSingle.mockResolvedValueOnce({ data: { ...competitor, game_handle: null }, error: null });
  const notReady = await GET(request, {});
  expect(notReady.status).toBe(409);
  expect(await notReady.text()).toContain('Your game account is not ready yet.');
  expect(mocks.readCredential).not.toHaveBeenCalled();
  expect(vi.mocked(captureMessage).mock.calls).toEqual([
    ['SkillBit launch refused', { level: 'warning', tags: { reason: 'profile_pending', role: 'coach_student' } }],
    ['SkillBit launch refused', { level: 'warning', tags: { reason: 'account_not_ready', role: 'coach_student' } }],
  ]);
});

it('refuses a deactivated competitor before reading signing keys', async () => {
  mocks.maybeSingle.mockResolvedValueOnce({ data: { ...competitor, is_active: false }, error: null });
  const response = await GET(request, {});
  expect(response.status).toBe(403);
  expect(await response.text()).toContain('Game access is turned off for your account. Ask your coach.');
  expect(mocks.select).toHaveBeenCalledExactlyOnceWith('id, game_handle, first_name, status, is_active');
  expect(mocks.readCredential).not.toHaveBeenCalled();
  expect(mocks.insert).not.toHaveBeenCalled();
  expect(captureMessage).toHaveBeenCalledExactlyOnceWith('SkillBit launch refused', {
    level: 'warning', tags: { reason: 'inactive', role: 'coach_student' },
  });
});

it('fails closed when the resolved workload role disagrees with verified student identity', async () => {
  mocks.resolveWorkloadRole.mockResolvedValueOnce('coach_app');
  const response = await GET(request, {});
  expect(response.status).toBe(403);
  expect(await response.text()).toContain('Could not verify your game account.');
  expect(captureMessage).toHaveBeenCalledExactlyOnceWith('SkillBit launch refused', {
    level: 'warning', tags: { reason: 'role_mismatch', role: 'coach_app' },
  });
  expect(mocks.getWorkload).not.toHaveBeenCalled();
  expect(mocks.createScopedServerClient).not.toHaveBeenCalled();
});

it('returns a generic 503 when Vault cannot provide a credential', async () => {
  mocks.readCredential.mockRejectedValueOnce(new CredentialUnavailableError());
  const result = await GET(request, {});
  expect(result.status).toBe(503);
  const html = await result.text();
  expect(html).toContain('Game sign-in is temporarily unavailable.');
  expect(html).not.toContain(handle);
  expect(mocks.insert).not.toHaveBeenCalled();
  expect(captureMessage).toHaveBeenCalledExactlyOnceWith('SkillBit launch refused', {
    level: 'error', tags: { reason: 'credential_unavailable', role: 'coach_student' },
  });
});

it('keeps signing errors and credential contents out of the response and audit', async () => {
  mocks.readCredential.mockResolvedValueOnce('unusable synthetic credential');
  const response = await GET(request, {});

  expect(response.status).toBe(500);
  const html = await response.text();
  expect(html).toContain('Could not start game sign-in.');
  expect(html).not.toContain('unusable');
  expect(mocks.logError).toHaveBeenCalledExactlyOnceWith('SkillBit launch failed', { errorName: 'Error' });
  expect(mocks.insert).not.toHaveBeenCalled();
  expect(captureMessage).toHaveBeenCalledExactlyOnceWith('SkillBit launch refused', {
    level: 'error', tags: { reason: 'internal_error', role: 'coach_student' },
  });
});

it('signs the verified student subject and confines the form to SkillBit', async () => {
  const result = await GET(request, {});
  expect(result.status).toBe(200);
  expect(result.headers.get('content-type')).toContain('text/html');
  expect(result.headers.get('cache-control')).toBe('no-store');
  expect(result.headers.get('content-security-policy')).toContain("form-action https://app.metactf.com");

  const html = await result.text();
  expect(html).toContain(`action="${SKILLBIT_ACS_URL}"`);
  expect(html).toContain(`name="RelayState" value="${SKILLBIT_RELAY_STATE}"`);
  expect(html).toContain('<noscript>');
  expect(html).not.toContain(handle);
  expect(html).not.toContain('Fixture');
  expect(html).not.toContain('example.invalid');
  expect(html).not.toContain('PRIVATE KEY');
  const encoded = html.match(/name="SAMLResponse" value="([A-Za-z0-9+/=]+)"/)?.[1];
  expect(encoded).toBeTruthy();
  const xml = Buffer.from(encoded!, 'base64').toString('utf8');
  const signature = xml.match(/<Signature(?:\s[^>]*)?>[\s\S]*?<\/Signature>/)?.[0];
  const verifier = new SignedXml({ publicCert: keys.certificatePem, getCertFromKeyInfo: () => null });
  verifier.loadSignature(signature!);
  expect(verifier.checkSignature(xml)).toBe(true);
  const nonce = html.match(/<script nonce="([^"]+)"/)?.[1];
  expect(nonce).toBeTruthy();
  expect(result.headers.get('content-security-policy')).toContain(`script-src 'nonce-${nonce}'`);
  expect(xml).toContain('Fixture &amp; Student');
  expect(xml).toContain(handle);
  expect(xml).toContain(competitorId);
  expect(xml).not.toContain(userId);

  expect(mocks.getWorkload).toHaveBeenCalledTimes(1);
  expect(mocks.createScopedServerClient).not.toHaveBeenCalled();
  expect(mocks.eq).toHaveBeenCalledExactlyOnceWith('auth_user_id', userId);
  expect(mocks.readCredential.mock.calls).toEqual([
    ['gamePlatformSamlKey', 'coach_student'], ['gamePlatformSamlCertificate', 'coach_student'],
  ]);
  expect(mocks.insert.mock.calls).toEqual([
    [{
      action: 'game_platform_saml_launch',
      entity_type: 'competitor',
      entity_id: competitorId,
      metadata: { role: 'coach_student' },
    }],
    [expect.objectContaining({
      user_id: null,
      action: 'data_disclosed_game_platform',
      entity_type: 'competitor',
      entity_id: competitorId,
      metadata: expect.objectContaining({
        disclosed_to: 'SkillBit game platform (MetaCTF)',
        purpose: "Single sign-on to the SkillBit game platform, and membership in the program's SkillBit organization",
        data_fields: ['first_name', 'game_handle', 'game_handle_email', 'competitor_id'],
      }),
    })],
  ]);
  expect(captureMessage).not.toHaveBeenCalled();
});

it.each([['coach', 'coach_app'], ['admin', 'coach_admin']])(
  'assigns the %s handle with the approved registry writer and reads credentials with %s',
  async (role, workload) => {
    mocks.getUser.mockResolvedValueOnce({ data: { user: { id: userId, app_metadata: {} } }, error: null });
    mocks.resolveWorkloadRole.mockResolvedValueOnce(workload);
    mocks.maybeSingle.mockResolvedValueOnce({ data: { id: userId, first_name: 'Fixture', game_handle: null, role }, error: null });
    mocks.ensureGameHandle.mockResolvedValueOnce(handle);
    expect((await GET(request, {})).status).toBe(200);
    expect(mocks.readApproval).not.toHaveBeenCalled();
    expect(mocks.resolveWorkloadRole).toHaveBeenCalledBefore(mocks.getWorkload);
    expect(mocks.getWorkload).toHaveBeenCalledTimes(1);
    expect(mocks.createScopedServerClient).not.toHaveBeenCalled();
    expect(mocks.ensureGameHandle).toHaveBeenCalledExactlyOnceWith({ from: mocks.from }, { kind: 'coach', id: userId });
    expect(mocks.readCredential.mock.calls).toEqual([
      ['gamePlatformSamlKey', workload], ['gamePlatformSamlCertificate', workload],
    ]);
    expect(mocks.insert).toHaveBeenCalledExactlyOnceWith({
      action: 'game_platform_saml_launch',
      user_id: userId,
      entity_type: 'coach_profile',
      entity_id: userId,
      metadata: { role: workload },
    });
  },
);

it('sends the handle as first name when a coach profile has none', async () => {
  mocks.getUser.mockResolvedValueOnce({ data: { user: { id: userId, app_metadata: {} } }, error: null });
  mocks.resolveWorkloadRole.mockResolvedValueOnce('coach_app');
  mocks.maybeSingle.mockResolvedValueOnce({ data: { id: userId, first_name: '  ', game_handle: handle, role: 'coach' }, error: null });
  const html = await (await GET(request, {})).text();
  const encoded = html.match(/name="SAMLResponse" value="([A-Za-z0-9+/=]+)"/)?.[1];
  const xml = Buffer.from(encoded!, 'base64').toString('utf8');
  expect(xml).toContain(`<saml:Attribute Name="firstName"><saml:AttributeValue>${handle}</saml:AttributeValue>`);
});

it('refuses an administrator whose resolved session role falls back to the coach role', async () => {
  mocks.getUser.mockResolvedValueOnce({ data: { user: { id: userId, app_metadata: {} } }, error: null });
  mocks.resolveWorkloadRole.mockResolvedValueOnce('coach_app');
  mocks.maybeSingle.mockResolvedValueOnce({
    data: { id: userId, first_name: 'Fixture', game_handle: null, role: 'admin' }, error: null,
  });

  expect((await GET(request, {})).status).toBe(403);
  expect(mocks.ensureGameHandle).not.toHaveBeenCalled();
  expect(mocks.readCredential).not.toHaveBeenCalled();
});

it.each([['pending', { status: 'pending' }], ['deactivated', { is_active: false }]])(
  'checks coach approval before refusing a %s competitor',
  async (_label, overrides) => {
    mocks.maybeSingle.mockResolvedValueOnce({ data: { ...competitor, ...overrides }, error: null });
    mocks.readApproval.mockResolvedValueOnce({ data: { is_approved: false } });
    const response = await GET(request, {});
    expect(response.status).toBe(401);
    expect(mocks.insert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: 'student_access_blocked' }));
    expect(captureMessage).toHaveBeenCalledExactlyOnceWith('Student access blocked', {
      level: 'warning', tags: { surface: 'saml_launch' },
    });
  },
);

it('returns 401 and audits before reading signing keys for a student of an unapproved coach', async () => {
  mocks.readApproval.mockResolvedValueOnce({ data: { is_approved: false, email: 'coach@example.invalid' } });

  const response = await GET(request, {});
  expect(response.status).toBe(401);
  expect(response.headers.get('content-type')).toContain('text/html');
  expect(await response.text()).toContain('Game access is not available for your account.');
  expect(mocks.readCredential).not.toHaveBeenCalled();
  expect(mocks.insert).toHaveBeenCalledExactlyOnceWith({
    action: 'student_access_blocked',
    entity_type: 'competitor',
    entity_id: competitorId,
    metadata: { surface: 'saml_launch' },
  });
  expect(captureMessage).toHaveBeenCalledExactlyOnceWith('Student access blocked', {
    level: 'warning', tags: { surface: 'saml_launch' },
  });
});

it.each([
  ['an error', () => mocks.insert.mockResolvedValueOnce({ error: { message: 'fixture failure' } })],
  ['a throw', () => mocks.insert.mockRejectedValueOnce(new Error('fixture failure'))],
])('still opens the game but alerts when the launch record returns %s', async (_label, fail) => {
  fail();
  expect((await GET(request, {})).status).toBe(200);
  expect(captureMessage).toHaveBeenCalledExactlyOnceWith('SkillBit launch record not written', {
    level: 'error', tags: { role: 'coach_student' },
  });
  expect(JSON.stringify(vi.mocked(captureMessage).mock.calls)).not.toContain(handle);
});
