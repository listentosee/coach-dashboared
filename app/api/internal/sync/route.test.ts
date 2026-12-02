import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialUnavailableError } from '@/lib/secrets';
import { ScopedIdentityUnavailableError } from '@/lib/supabase/scoped-token';
import { GET, POST } from './route';

const mocks = vi.hoisted(() => ({
  readCredential: vi.fn(), createScoped: vi.fn(), createServerClient: vi.fn(), serviceClient: vi.fn(), competitors: vi.fn(), teams: vi.fn(),
}));
vi.mock('@/lib/secrets', () => ({
  readCredential: mocks.readCredential,
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.createScoped }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: mocks.createServerClient,
  getServiceRoleSupabaseClient: mocks.serviceClient,
}));
vi.mock('@/lib/integrations/game-platform/service', () => ({
  syncAllCompetitorGameStats: mocks.competitors,
  syncAllTeamsWithGamePlatform: mocks.teams,
}));

const service = {};
const workload = { rpc: vi.fn() };
const fixtureSecret = 'fixture-internal-secret';

function request(method: 'GET' | 'POST', headers: HeadersInit = {}) {
  return new NextRequest('https://dashboard.invalid/api/internal/sync?dryRun=true&coachId=fixture-coach', {
    method,
    headers,
    body: method === 'POST' ? JSON.stringify({ dryRun: true, coachId: 'fixture-coach' }) : undefined,
  });
}

describe('internal game-platform sync gate', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.readCredential.mockResolvedValue(fixtureSecret);
    mocks.serviceClient.mockReturnValue(service);
    mocks.createScoped.mockResolvedValue(workload);
    mocks.createServerClient.mockReturnValue({
      auth: { getUser: async () => ({ data: { user: { id: 'fixture-admin' } } }) },
      from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { role: 'admin' } }) }) }) }),
    });
    mocks.competitors.mockResolvedValue({ count: 2 });
    mocks.teams.mockResolvedValue({ count: 1 });
  });

  afterEach(() => vi.unstubAllEnvs());

  it.each(['GET', 'POST'] as const)('fails closed on %s when the internal verifier is unavailable', async (method) => {
    vi.stubEnv('INTERNAL_SYNC_SECRET', fixtureSecret);
    mocks.readCredential.mockRejectedValueOnce(new CredentialUnavailableError());
    const handler = method === 'GET' ? GET : POST;

    const response = await handler(request(method, { authorization: 'Bearer ' + fixtureSecret }));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'Service temporarily unavailable' });
    expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('internalSync', 'coach_ingress');
    expect(mocks.createScoped).not.toHaveBeenCalled();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
    expect(mocks.competitors).not.toHaveBeenCalled();
    expect(mocks.teams).not.toHaveBeenCalled();
  });

  it('refuses an admin session or a bare Authorization value without the internal header', async () => {
    for (const headers of [new Headers(), new Headers({ authorization: fixtureSecret })]) {
      expect((await POST(request('POST', headers))).status).toBe(401);
    }
    expect(mocks.readCredential).not.toHaveBeenCalled();
    expect(mocks.createServerClient).not.toHaveBeenCalled();
    expect(mocks.createScoped).not.toHaveBeenCalled();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
    expect(mocks.competitors).not.toHaveBeenCalled();
  });

  it('verifies a wrong internal proof without minting the business workload', async () => {
    const response = await POST(request('POST', { 'x-internal-sync-secret': 'fixture-wrong-secret' }));

    expect(response.status).toBe(401);
    expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('internalSync', 'coach_ingress');
    expect(mocks.createScoped).not.toHaveBeenCalled();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
    expect(mocks.competitors).not.toHaveBeenCalled();
  });

  it('returns a fixed 503 when workload identity is unavailable after successful verification', async () => {
    mocks.createScoped.mockRejectedValueOnce(new ScopedIdentityUnavailableError());

    const response = await GET(request('GET', { authorization: 'Bearer ' + fixtureSecret }));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'Service temporarily unavailable' });
    expect(mocks.readCredential).toHaveBeenCalledBefore(mocks.createScoped);
    expect(mocks.serviceClient).not.toHaveBeenCalled();
    expect(mocks.competitors).not.toHaveBeenCalled();
    expect(mocks.teams).not.toHaveBeenCalled();
  });

  it('does not run the team sync when the scoped competitor workload is denied', async () => {
    mocks.competitors.mockRejectedValueOnce(Object.assign(new Error('private database detail'), { code: '42501' }));

    const response = await POST(request('POST', { 'x-internal-sync-secret': fixtureSecret }));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Internal server error' });
    expect(mocks.competitors.mock.calls[0]?.[0].workload).toBe(workload);
    expect(mocks.teams).not.toHaveBeenCalled();
  });

  it.each([
    { method: 'POST', header: new Headers({ 'x-internal-sync-secret': fixtureSecret }) },
    { method: 'GET', header: new Headers({ authorization: 'Bearer ' + fixtureSecret }) },
  ] as const)('runs $method with the trusted internal secret', async ({ method, header }) => {
    const handler = method === 'GET' ? GET : POST;
    const response = await handler(request(method, header));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      dryRun: true,
      summary: { competitors: { count: 2 }, teams: { count: 1 } },
    });
    expect(mocks.createServerClient).not.toHaveBeenCalled();
    expect(mocks.readCredential).toHaveBeenCalledBefore(mocks.createScoped);
    expect(mocks.createScoped).toHaveBeenCalledExactlyOnceWith('coach_app');
    expect(mocks.serviceClient).toHaveBeenCalledOnce();
    const options = expect.objectContaining({ supabase: service, dryRun: true, coachId: 'fixture-coach' });
    expect(mocks.competitors).toHaveBeenCalledExactlyOnceWith(options);
    expect(mocks.competitors.mock.calls[0]?.[0].workload).toBe(workload);
    expect(mocks.teams.mock.calls[0]?.[0]).not.toHaveProperty('workload');
    expect(mocks.teams).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      supabase: service,
      dryRun: true,
      coachId: 'fixture-coach',
      allowCoachProvisioning: true,
    }));
  });
});
