// Admission: Public recovery uses the CAPTCHA token verified by Supabase Auth before granting any reset.
import { rejectPublicRateLimit } from '@/lib/api/public-rate-limit';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException } from '@/lib/errors';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createServerClient } from '@/lib/supabase/server';
import { isGameHandleDomainEmail } from '@/lib/identity/sign-in-name';

const recoverySchema = z.object({
  email: z.string().trim().email().max(254).toLowerCase(),
  captchaToken: z.string().trim().min(1).max(2048),
});

export const POST = apiHandler(async (request: NextRequest) => {
  const limited = rejectPublicRateLimit(request, 'forgot-password');
  if (limited) return limited;

  const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const body = contentType === 'application/json' ? await request.json().catch(() => null) : null;
  const { email, captchaToken } = recoverySchema.parse(body);
  const accepted = NextResponse.json(success({ ok: true }), { status: 202 });
  if (isGameHandleDomainEmail(email)) return accepted;
  const { origin } = new URL(request.url);
  const redirect = new URL('/auth/callback', origin);
  redirect.searchParams.set('next', '/auth/set-password');
  try {
    const { auth } = createServerClient();
    const { error } = await auth.resetPasswordForEmail(email, { redirectTo: redirect.href, captchaToken });
    if (error?.code === 'captcha_failed') {
      return apiError("FORBIDDEN", "Verification failed. Please try again.", 403);
    }
  } catch (caught) {
    if (caught instanceof ApiException) throw caught;
    // The caller receives the same response whether Auth accepts or rejects the request.
  }
  return accepted;
});
