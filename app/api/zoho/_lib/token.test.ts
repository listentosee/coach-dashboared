import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialUnavailableError } from '@/lib/secrets';
import { getZohoAccessToken } from './token';

const readCredential = vi.hoisted(() => vi.fn());
vi.mock('@/lib/secrets', () => ({
  readCredential,
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('ZOHO_ACCOUNTS_URL', 'https://accounts.example.invalid');
  readCredential.mockReset().mockImplementation(async (operation: string) => 'fixture-' + operation);
  fetchMock.mockReset().mockResolvedValue(Response.json({ access_token: 'fixture-access-token' }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Zoho OAuth admission', () => {
  it('reads all three named credentials for coach_app before one OAuth call', async () => {
    await expect(getZohoAccessToken()).resolves.toBe('fixture-access-token');
    expect(readCredential.mock.calls).toEqual([
      ['zohoClientId', 'coach_app'], ['zohoClientSecret', 'coach_app'], ['zohoRefreshToken', 'coach_app'],
    ]);
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('https://accounts.example.invalid/oauth/v2/token', expect.objectContaining({
      method: 'POST', redirect: 'error',
    }));
    expect(Object.fromEntries(new URLSearchParams(fetchMock.mock.calls[0][1].body))).toEqual({
      client_id: 'fixture-zohoClientId',
      client_secret: 'fixture-zohoClientSecret',
      refresh_token: 'fixture-zohoRefreshToken',
      grant_type: 'refresh_token',
    });
  });

  it('skips OAuth if any part of the credential set is unavailable', async () => {
    readCredential.mockRejectedValueOnce(new CredentialUnavailableError());

    await expect(getZohoAccessToken()).rejects.toBeInstanceOf(CredentialUnavailableError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('discards an upstream error response without disclosing its body', async () => {
    fetchMock.mockResolvedValueOnce(new Response('fixture-private-detail', { status: 403 }));

    await expect(getZohoAccessToken()).rejects.toThrow(/^Zoho OAuth request failed$/);
  });
});
