// Admission: activating a student account requires Turnstile and a single-use access token.
import { assertStudentCoachApproved } from '@/lib/students/coach-approval';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { rejectPublicRateLimit } from '@/lib/api/public-rate-limit';
import { error as apiError, success } from '@/lib/api/response';
import { requestHostnames, verifyTurnstile } from '@/lib/auth/turnstile';
import { TURNSTILE_ACTIONS } from '@/lib/auth/turnstile-actions';
import { ApiException } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { CredentialUnavailableError } from '@/lib/secrets/errors';
import { redeemActivationToken } from '@/lib/students/account';
import { updateUserById } from '@/lib/supabase/auth-admin';
import { createScopedServerClient } from '@/lib/supabase/scoped-server';
import { ScopedIdentityUnavailableError } from '@/lib/supabase/scoped-token';

const activationSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  password: z.string().min(12),
  captchaToken: z.string().trim().min(1).max(2048),
});

function expiredLink() {
  return apiError('INVALID_REQUEST', 'This link has expired or was already used. Ask your coach for a new link.', 410);
}

function unavailable() {
  return apiError('CREDENTIAL_UNAVAILABLE', 'Student activation is temporarily unavailable.', 503);
}

export const POST = apiHandler(async (request: NextRequest) => {
  const limited = rejectPublicRateLimit(request, 'student-activate');
  if (limited) return limited;

  const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const parsed = activationSchema.safeParse(contentType === 'application/json' ? await request.json().catch(() => null) : null);
  if (!parsed.success) {
    return apiError('INVALID_REQUEST', 'Enter a password of at least 12 characters and complete verification.', 400);
  }

  const { token, password, captchaToken } = parsed.data;
  try {
    if (!await verifyTurnstile(captchaToken, {
      hostnames: requestHostnames(request), action: TURNSTILE_ACTIONS.studentActivate,
    })) return apiError('FORBIDDEN', 'Verification failed. Please try again.', 403);

    const supabase = await createScopedServerClient('coach_app');
    const activation = await redeemActivationToken(supabase, token);
    if (!activation) return expiredLink();

    await assertStudentCoachApproved(supabase, 'activate', activation.competitorId);

    const { data: competitor, error: profileError } = await supabase.from('competitors')
      .select('game_handle')
      .eq('id', activation.competitorId)
      .eq('auth_user_id', activation.authUserId)
      .neq('status', 'pending')
      .maybeSingle();
    if (profileError) {
      logger.error('Student activation eligibility lookup failed');
      return apiError('INTERNAL_ERROR', 'Could not complete student activation.', 500);
    }
    if (!competitor?.game_handle) return expiredLink();

    const updated = await updateUserById(activation.authUserId, { password }).catch(() => null);
    if (!updated || (updated.error && (updated.error.status ?? 500) >= 500)) return unavailable();
    if (updated.error) return apiError('INVALID_REQUEST', 'Could not set your password.', 400);

    try {
      const audit = await supabase.from('activity_logs').insert({ action: 'student_account_activated' });
      if (audit.error) logger.error('Student activation audit write failed');
    } catch {
      logger.error('Student activation audit write failed');
    }

    return NextResponse.json(success({ handle: competitor.game_handle }), {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    if (error instanceof ApiException) throw error;
    if (error instanceof CredentialUnavailableError || error instanceof ScopedIdentityUnavailableError) return unavailable();
    logger.error('Student activation failed');
    return apiError('INTERNAL_ERROR', 'Could not complete student activation.', 500);
  }
});
