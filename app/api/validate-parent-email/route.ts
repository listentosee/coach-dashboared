import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { ApiException } from '@/lib/errors';
import { assertStudentCoachApproved } from '@/lib/students/coach-approval';
import { apiHandler } from '@/lib/api/handler';
import { rejectPublicRateLimit } from '@/lib/api/public-rate-limit';
import { error as apiError, success } from '@/lib/api/response';
import { createScopedServerClient } from '@/lib/supabase/scoped-server';
import { findActiveProfileUpdateToken } from '@/lib/competitors/profile-update-token';
import { CredentialUnavailableError } from '@/lib/secrets';
import { checkEmailDeliverability } from '@/lib/validation/email-deliverability';

// Admission capability: active profile update link, checked before email verification.
const requestSchema = z.object({
  profileToken: z.string().optional(),
  email: z.unknown(),
});
const emailSchema = z.string().trim().toLowerCase().regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/);

export const POST = apiHandler(async (request: NextRequest) => {
  const limited = rejectPublicRateLimit(request, 'validate-parent-email');
  if (limited) return limited;

  const body = requestSchema.parse(await request.json().catch(() => null));
  let activeProfileLink = false;
  try {
    if (body.profileToken) {
      const supabase = await createScopedServerClient('coach_app');
      const competitorId = await findActiveProfileUpdateToken(body.profileToken, supabase);
      if (competitorId) {
        await assertStudentCoachApproved(supabase, 'parent_email_check', competitorId);
        activeProfileLink = true;
      }
    }
  } catch (error) {
    if (error instanceof ApiException) throw error;
    apiError('INTERNAL_ERROR', 'Unable to verify profile link.', 500);
  }
  if (!activeProfileLink) {
    apiError('NOT_AUTHENTICATED', 'Invalid profile link.', 401);
  }

  const email = emailSchema.parse(body.email);
  try {
    const result = await checkEmailDeliverability(email);
    if (!result.isValid) {
      return NextResponse.json(success({
        valid: false,
        message: 'This email address appears to be undeliverable.',
      }));
    }
  } catch (error) {
    if (error instanceof CredentialUnavailableError) {
      apiError('CREDENTIAL_UNAVAILABLE', 'Email verification is temporarily unavailable.', 503);
    }
    // Let callers proceed if the deliverability service fails unexpectedly.
  }

  return NextResponse.json(success({ valid: true }));
});
