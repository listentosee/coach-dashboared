import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CredentialUnavailableError } from '@/lib/secrets';
import { handleCoachAlertDigest } from './coachAlertDigest';

const mocks = vi.hoisted(() => ({ readCredential: vi.fn() }));
vi.mock('@/lib/secrets', () => ({
  readCredential: mocks.readCredential,
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));

const fetchMock = vi.fn();
const logger = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() };
const run = () => handleCoachAlertDigest(
  { payload: { dryRun: true } } as Parameters<typeof handleCoachAlertDigest>[0],
  { logger, supabase: {} as Parameters<typeof handleCoachAlertDigest>[1]['supabase'] },
);

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('INTERNAL_JOBS_BASE_URL', 'https://dashboard.invalid');
  vi.stubEnv('INTERNAL_AUTOMATION_SECRET', 'fixture-stale-env-only');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('returns a classified retryable failure without sending any credential if Vault is unavailable', async () => {
  mocks.readCredential.mockRejectedValueOnce(new CredentialUnavailableError());
  expect(await run()).toEqual({ status: 'failed', error: 'Service temporarily unavailable', retryInMs: 60_000 });
  expect(fetchMock).not.toHaveBeenCalled();
});

it('uses the shared automation reader with the app role before sending the internal request', async () => {
  const token = 'fixture-vault-automation-only';
  mocks.readCredential.mockResolvedValueOnce(token);
  fetchMock.mockResolvedValueOnce(Response.json({ data: { ok: true }, error: null }));
  expect(await run()).toEqual({ status: 'succeeded', output: { ok: true } });
  expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('internalAutomation', 'coach_app');
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    'https://dashboard.invalid/api/internal/notifications/unread',
    expect.objectContaining({
      headers: expect.objectContaining({ 'x-internal-automation-secret': token }),
      body: JSON.stringify({ dryRun: true, coachId: null, force: false, roles: ['coach'] }),
    }),
  );
});

it('retries fixedly when the receiver cannot acquire its verifier', async () => {
  mocks.readCredential.mockResolvedValueOnce('fixture-vault-automation-only');
  fetchMock.mockResolvedValueOnce(new Response('fixture internal diagnostic', { status: 503 }));
  expect(await run()).toEqual({ status: 'failed', error: 'Service temporarily unavailable', retryInMs: 60_000 });
  expect(logger.error).not.toHaveBeenCalled();
});
