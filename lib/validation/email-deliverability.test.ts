import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialUnavailableError } from '@/lib/secrets';
import { checkEmailDeliverability } from './email-deliverability';

const mocks = vi.hoisted(() => ({
  readCredential: vi.fn(), get: vi.fn(), suppressTracing: vi.fn(), withScope: vi.fn(), setClient: vi.fn(),
}));

vi.mock('@/lib/secrets', () => ({
  readCredential: mocks.readCredential,
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));
vi.mock('node:https', () => ({ get: mocks.get }));
vi.mock('@sentry/nextjs', () => ({ withScope: mocks.withScope, suppressTracing: mocks.suppressTracing }));

const email = 'fixture@example.invalid';

beforeEach(() => {
  vi.resetAllMocks();
  mocks.readCredential.mockResolvedValue('fixture-abstract-key');
  mocks.withScope.mockImplementation((callback) => callback({ setClient: mocks.setClient }));
  mocks.suppressTracing.mockImplementation((callback) => callback());
});

function mockResponse(statusCode: number, body: string) {
  mocks.get.mockImplementationOnce((_options, accept) => {
    accept(Object.assign(Readable.from([body]), { statusCode }));
    return { once: vi.fn() };
  });
}

describe('profile-link email deliverability', () => {
  it('keeps a Vault outage distinct from a skipped provider check', async () => {
    mocks.readCredential.mockRejectedValueOnce(new CredentialUnavailableError());

    await expect(checkEmailDeliverability(email)).rejects.toBeInstanceOf(CredentialUnavailableError);
    expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('abstractEmail', 'coach_app');
    expect(mocks.get).not.toHaveBeenCalled();
  });

  it('does not follow a redirection and excludes the provider request from tracing and breadcrumbs', async () => {
    mockResponse(302, 'fixture-provider-detail');

    await expect(checkEmailDeliverability(email)).resolves.toMatchObject({
      isValid: true, wasChecked: false, deliverability: 'ERROR',
    });
    expect(mocks.get).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      hostname: 'emailreputation.abstractapi.com',
      path: '/v1/?api_key=fixture-abstract-key&email=fixture%40example.invalid',
    }), expect.any(Function));
    expect(mocks.setClient).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(mocks.setClient).toHaveBeenCalledBefore(mocks.get);
    expect(mocks.suppressTracing).toHaveBeenCalledBefore(mocks.get);
  });

  it('keeps a conclusive provider result after replacing the transport', async () => {
    mockResponse(200, JSON.stringify({
      email_deliverability: { status: 'undeliverable', is_mx_valid: false },
    }));

    await expect(checkEmailDeliverability(email)).resolves.toMatchObject({
      isValid: false, wasChecked: true, deliverability: 'undeliverable',
    });
  });
});
