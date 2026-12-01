import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { normalizeEmail } from '@/lib/validation/email-uniqueness';

const lifetimeSeconds = 60 * 60;
const purposeFormat = /^(\d{1,12})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;

function sign(key: string, email: string, origin: string, expires: string, nonce: string): string {
  return createHmac('sha256', key)
    .update(JSON.stringify(['coach-dashboard-password-recovery-v1', email, origin, expires, nonce]))
    .digest('base64url');
}

export function issueRecoveryPurpose(email: string, origin: string): string | null {
  const key = process.env.AUTH_RECOVERY_SIGNING_KEY;
  const account = normalizeEmail(email);
  if (!account || !key || key.length < 32) return null;

  const expires = String(Math.floor(Date.now() / 1000) + lifetimeSeconds);
  const nonce = randomBytes(16).toString('base64url');
  return `${expires}.${nonce}.${sign(key, account, origin, expires, nonce)}`;
}

export function verifyRecoveryPurpose(purpose: string | null, email: string | undefined, origin: string): boolean {
  const key = process.env.AUTH_RECOVERY_SIGNING_KEY;
  const account = normalizeEmail(email);
  const parts = purpose?.match(purposeFormat);
  if (!account || !key || key.length < 32 || !parts) return false;

  const [, expires, nonce, signature] = parts;
  if (Number(expires) <= Math.floor(Date.now() / 1000)) return false;

  const expected = sign(key, account, origin, expires, nonce);
  return timingSafeEqual(Buffer.from(expected, 'ascii'), Buffer.from(signature, 'ascii'));
}
