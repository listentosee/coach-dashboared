import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createServerClient } from '@/lib/supabase/server';

const payload = z.object({ email: z.string().trim().email().max(254).toLowerCase() });
const challengeToken = z.string().trim().min(1).max(2048);

export async function POST(request: NextRequest) {
  const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const body = contentType === 'application/json' ? await request.json().catch(() => null) : null;
  const parsed = payload.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Enter a valid email address.' }, { status: 400 });
  }

  const accepted = NextResponse.json({ ok: true }, { status: 202 });
  const { email } = parsed.data;
  const captchaToken = challengeToken.safeParse(body?.captchaToken);
  if (!captchaToken.success) {
    return NextResponse.json({ error: 'Complete verification before requesting a reset.' }, { status: 400 });
  }
  const { origin } = new URL(request.url);
  const redirect = new URL('/auth/callback', origin);
  redirect.searchParams.set('next', '/auth/set-password');
  try {
    const { auth } = createServerClient();
    const { error } = await auth.resetPasswordForEmail(email, { redirectTo: redirect.href, captchaToken: captchaToken.data });
    if (error?.code === 'captcha_failed') {
      return NextResponse.json({ error: 'Verification failed. Please try again.' }, { status: 403 });
    }
  } catch {
    // The caller receives the same response whether Auth accepts or rejects the request.
  }
  return accepted;
}
