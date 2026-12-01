import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { issueRecoveryPurpose, verifyRecoveryPurpose } from './recovery-purpose';

const email = 'fixture@example.invalid';
const origin = 'https://coach.test';
const now = new Date('2026-12-01T15:00:00Z');

describe('signed recovery purpose', () => {
  beforeEach(() => {
    vi.stubEnv('AUTH_RECOVERY_SIGNING_KEY', 'synthetic-recovery-test-key-0123456789abcdef');
    vi.useFakeTimers({ now });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('binds the value to the normalized account email and app origin', () => {
    const purpose = issueRecoveryPurpose(' FIXTURE@example.invalid ', origin);

    expect(verifyRecoveryPurpose(purpose, email, origin)).toBe(true);
    expect(verifyRecoveryPurpose(purpose, 'other@example.invalid', origin)).toBe(false);
    expect(verifyRecoveryPurpose(purpose, email, 'https://preview.coach.test')).toBe(false);
    expect(issueRecoveryPurpose(email, origin)).not.toBe(purpose);
  });

  it('rejects missing, modified, and expired purposes', () => {
    const purpose = issueRecoveryPurpose(email, origin)!;
    const last = purpose.at(-1);
    const changed = `${purpose.slice(0, -1)}${last === 'A' ? 'B' : 'A'}`;

    expect(verifyRecoveryPurpose(null, email, origin)).toBe(false);
    expect(verifyRecoveryPurpose(changed, email, origin)).toBe(false);

    vi.setSystemTime(new Date(now.getTime() + 60 * 60 * 1000));
    expect(verifyRecoveryPurpose(purpose, email, origin)).toBe(false);
  });

  it('fails closed when a signing key is unavailable', () => {
    const purpose = issueRecoveryPurpose(email, origin);
    vi.stubEnv('AUTH_RECOVERY_SIGNING_KEY', '');

    expect(issueRecoveryPurpose(email, origin)).toBeNull();
    expect(verifyRecoveryPurpose(purpose, email, origin)).toBe(false);
  });
});
