import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { CredentialUnavailableError } from '@/lib/secrets';
import { POST } from './route';

const mocks = vi.hoisted(() => ({ readCredential: vi.fn() }));
vi.mock('@/lib/secrets', () => ({
  readCredential: mocks.readCredential,
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));

const hash = 'a'.repeat(64);
const request = (value: unknown) => new NextRequest('https://dashboard.invalid/api/admin/verify-access', {
  method: 'POST', body: JSON.stringify({ hash: value }),
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.readCredential.mockResolvedValue(hash);
});

it.each([
  { value: undefined, status: 400 },
  { value: 'malformed', status: 401 },
  { value: 5, status: 401 },
])('rejects missing or malformed access proof before Vault ($value)', async ({ value, status }) => {
  expect((await POST(request(value))).status).toBe(status);
  expect(mocks.readCredential).not.toHaveBeenCalled();
});

it('returns the authorization result without the stored hash', async () => {
  const response = await POST(request(hash));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ authorized: true });
  expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('adminCreationHash', 'coach_ingress');
});

it('returns a fixed 503 on verifier unavailability', async () => {
  mocks.readCredential.mockRejectedValueOnce(new CredentialUnavailableError());
  const response = await POST(request(hash));
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: 'Service temporarily unavailable' });
});
