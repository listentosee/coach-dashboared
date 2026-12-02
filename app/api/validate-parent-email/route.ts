import { CredentialUnavailableError } from '@/lib/secrets';
import { NextRequest, NextResponse } from 'next/server';
import { findActiveProfileUpdateToken } from '@/lib/competitors/profile-update-token';
import { checkEmailDeliverability } from '@/lib/validation/email-deliverability';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  const profileToken = typeof body?.profileToken === 'string' ? body.profileToken : '';
  try {
    if (!profileToken || !(await findActiveProfileUpdateToken(profileToken))) {
      return NextResponse.json({ valid: false, message: 'Invalid profile link.' }, { status: 401 });
    }
  } catch {
    return NextResponse.json({ valid: false, message: 'Unable to verify profile link.' }, { status: 500 });
  }

  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!email || !EMAIL_RE.test(email)) {
    return NextResponse.json(
      { valid: false, message: 'Please enter a valid email address.' },
      { status: 400 },
    );
  }

  try {
    const result = await checkEmailDeliverability(email);

    if (!result.isValid) {
      return NextResponse.json({
        valid: false,
        message: result.reason || 'This email address appears to be undeliverable.',
      });
    }

    return NextResponse.json({ valid: true });
  } catch (error) {
    if (error instanceof CredentialUnavailableError) {
      return NextResponse.json({ valid: false, message: 'Email verification is temporarily unavailable.' }, { status: 503 });
    }
    // Graceful degradation — don't block the form if this endpoint errors
    return NextResponse.json({ valid: true });
  }
}
