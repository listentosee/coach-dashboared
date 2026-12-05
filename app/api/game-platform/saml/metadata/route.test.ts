import { X509Certificate } from 'node:crypto';
import { NextRequest } from 'next/server';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SAML_IDP_ENTITY_ID } from '@/lib/integrations/game-platform/saml/constants';
import { makeSamlFixtureKeys } from '@/lib/integrations/game-platform/saml/fixtures/signing-keys';
import { CredentialUnavailableError } from '@/lib/secrets/errors';
import { GET } from './route';

const mocks = vi.hoisted(() => ({ getUser: vi.fn(), isUserAdmin: vi.fn(), readCredential: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ auth: { getUser: mocks.getUser } }) }));
vi.mock('@/lib/utils/admin-check', () => ({ isUserAdmin: mocks.isUserAdmin }));
vi.mock('@/lib/secrets', () => ({ readCredential: mocks.readCredential, CredentialUnavailableError }));

const request = new NextRequest('https://untrusted.test/api/game-platform/saml/metadata');
let certificatePem: string;
beforeAll(() => { certificatePem = makeSamlFixtureKeys().certificatePem; });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-admin', app_metadata: {} } }, error: null });
  mocks.isUserAdmin.mockResolvedValue(true);
  mocks.readCredential.mockResolvedValue(certificatePem);
});

it('returns 403 for signed-out users and non-admin sessions before Vault access', async () => {
  mocks.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
  expect((await GET(request, {})).status).toBe(403);
  mocks.isUserAdmin.mockResolvedValueOnce(false);
  expect((await GET(request, {})).status).toBe(403);
  expect(mocks.readCredential).not.toHaveBeenCalled();
});

it('returns only the public certificate with the canonical IdP entity and both launch bindings', async () => {
  const response = await GET(request, {});
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('application/samlmetadata+xml');
  expect(response.headers.get('cache-control')).toBe('no-store');
  const xml = await response.text();
  expect(xml).toContain(`entityID="${SAML_IDP_ENTITY_ID}"`);
  expect(xml).toContain(`<ds:X509Certificate>${new X509Certificate(certificatePem).raw.toString('base64')}</ds:X509Certificate>`);
  const location = 'Location="https://coach.cyber-guild.org/api/game-platform/saml/launch"';
  expect(xml).toContain(`Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" ${location}`);
  expect(xml).toContain(`Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" ${location}`);
  expect(xml).not.toContain('untrusted.test');
  expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('gamePlatformSamlCertificate', 'coach_admin');
});

it('returns 503 for a missing or unusable certificate', async () => {
  mocks.readCredential.mockRejectedValueOnce(new CredentialUnavailableError());
  expect((await GET(request, {})).status).toBe(503);
  mocks.readCredential.mockResolvedValueOnce('invalid synthetic certificate');
  const invalid = await GET(request, {});
  expect(invalid.status).toBe(503);
  expect(await invalid.text()).not.toContain('invalid synthetic certificate');
});
