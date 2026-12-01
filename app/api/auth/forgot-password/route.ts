import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createServerClient } from '@/lib/supabase/server';

const payload = z.object({ email: z.string().trim().email().max(254).toLowerCase() });

export async function POST(request: NextRequest) {
  const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const body = contentType === 'application/json' ? await request.json().catch(() => null) : null;
  const parsed = payload.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Enter a valid email address.' }, { status: 400 });
  }

  const accepted = NextResponse.json({ ok: true }, { status: 202 });
  const { email } = parsed.data;
  const { origin } = new URL(request.url);
  const redirect = new URL('/auth/callback', origin);
  redirect.searchParams.set('next', '/auth/set-password');
  try {
    const { auth } = createServerClient();
    await auth.resetPasswordForEmail(email, { redirectTo: redirect.href });
  } catch {
    // The caller receives the same response whether Auth accepts or rejects the request.
  }
  return accepted;
}
