import { rejectPublicRateLimit } from '@/lib/api/public-rate-limit';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException } from '@/lib/errors';
import { CredentialUnavailableError } from '@/lib/secrets';
import { NextRequest, NextResponse } from 'next/server';
import { createScopedServerClient } from '@/lib/supabase/scoped-server';
import { findActiveProfileUpdateToken } from '@/lib/competitors/profile-update-token';
import { z } from 'zod';
import { calculateCompetitorStatus } from '@/lib/utils/competitor-status';
import { logger } from '@/lib/logging/safe-logger';
import { assertEmailsUnique, EmailConflictError } from '@/lib/validation/email-uniqueness';
import { issueActivationToken, provisionStudentAccount } from '@/lib/students/account';
import { checkEmailDeliverability, type EmailDeliverabilityResult } from '@/lib/validation/email-deliverability';
import { requestHostnames, verifyTurnstile } from '@/lib/auth/turnstile';
import { TURNSTILE_ACTIONS } from '@/lib/auth/turnstile-actions';

const yearsCompetingSchema = z.preprocess(
  (value) => {
    if (value === null || value === undefined) {
      return undefined;
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) {
        return undefined;
      }
      const parsed = Number(trimmed);
      return Number.isNaN(parsed) ? trimmed : parsed;
    }
    return value;
  },
  z
    .number({ required_error: 'Years competing is required' })
    .min(0, 'Years competing must be between 0 and 20 years')
    .max(20, 'Years competing must be between 0 and 20 years')
);

const ProfileUpdateSchema = z.object({
  first_name: z.string().min(2, 'First name must be at least 2 characters'),
  last_name: z.string().min(2, 'Last name must be at least 2 characters'),
  grade: z.string().min(1, 'Grade is required'),
  gender: z.string().min(1, 'Gender is required'),
  race: z.string().min(1, 'Race is required'),
  ethnicity: z.string().min(1, 'Ethnicity is required'),
  years_competing: yearsCompetingSchema,
  level_of_technology: z.string().min(1, 'Level of technology is required'),
  email_personal: z.string().email('Valid email is required').optional(),
  parent_name: z.string().optional(),
  parent_email: z.string().email('Valid email is required').optional(),
  competition_type: z.enum(['trove', 'gymnasium', 'mayors_cup']),
});

export const PUT = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ token: string }> }
) => {
  const limited = rejectPublicRateLimit(request, 'profile-update');
  if (limited) return limited;

  try {
    const body = await request.json().catch(() => null);
    const captchaToken = body?.captchaToken;
    if (typeof captchaToken !== 'string' || !captchaToken
      || !await verifyTurnstile(captchaToken, {
        hostnames: requestHostnames(request), action: TURNSTILE_ACTIONS.profileUpdate,
      })) {
      return apiError("FORBIDDEN", "Verification failed. Please try again.", 403);
    }

    const { token } = await context.params;
    const supabase = await createScopedServerClient('coach_app');
    const competitorId = await findActiveProfileUpdateToken(token, supabase);
    if (!competitorId) {
      return apiError("NOT_FOUND", "Profile not found or token expired", 404);
    }

    const validatedData = ProfileUpdateSchema.parse(body);
    const { data: existingCompetitor, error: fetchError } = await supabase
      .from('competitors')
      .select('parent_email')
      .eq('id', competitorId)
      .eq('profile_update_token', token)
      .gt('profile_update_token_expires', new Date().toISOString())
      .maybeSingle();
    if (fetchError) throw fetchError;
    if (!existingCompetitor) {
      return apiError("NOT_FOUND", "Profile not found or token expired", 404);
    }

    try {
      await assertEmailsUnique({
        supabase,
        emails: [validatedData.email_personal],
        ignoreCompetitorIds: [competitorId],
      });
    } catch (error) {
      if (error instanceof EmailConflictError) {
        throw new ApiException('EMAIL_CONFLICT', 'Email already in use', 409, { field: 'email_personal' });
      }
      throw error;
    }

    const existingParentEmail = existingCompetitor.parent_email
      ? String(existingCompetitor.parent_email).trim().toLowerCase()
      : null
    const incomingParentEmail = validatedData.parent_email
      ? String(validatedData.parent_email).trim().toLowerCase()
      : null
    const parentEmailChanged = existingParentEmail !== incomingParentEmail

    // Validate parent email deliverability when it changes
    let deliverabilityResult: EmailDeliverabilityResult | null = null;
    if (parentEmailChanged && incomingParentEmail) {
      deliverabilityResult = await checkEmailDeliverability(incomingParentEmail);
      if (!deliverabilityResult.isValid) {
        throw new ApiException('PARENT_EMAIL_INVALID', 'This email address appears to be undeliverable.', 422, { field: 'parent_email' });
      }
    }

    // Update competitor profile
    const { data: competitor, error: updateError } = await supabase
      .from('competitors')
      .update({
        grade: validatedData.grade,
        gender: validatedData.gender,
        race: validatedData.race,
        ethnicity: validatedData.ethnicity,
        years_competing: validatedData.years_competing,
        level_of_technology: validatedData.level_of_technology,
        email_personal: validatedData.email_personal || null,
        parent_name: validatedData.parent_name || null,
        parent_email: incomingParentEmail,
        ...(parentEmailChanged
          ? {
              parent_email_is_valid: deliverabilityResult?.wasChecked ? true : null,
              parent_email_validated_at: deliverabilityResult?.wasChecked ? new Date().toISOString() : null,
              parent_email_invalid_reason: null,
            }
          : {}),
        // Immediately invalidate the magic link after successful update
        profile_update_token: null,
        profile_update_token_expires: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', competitorId)
      .eq('profile_update_token', token)
      .gt('profile_update_token_expires', new Date().toISOString())
      .select()
      .maybeSingle();

    if (updateError) throw updateError;
    if (!competitor) {
      return apiError("NOT_FOUND", "Profile not found or token expired", 404);
    }

    // Calculate and update status
    const newStatus = calculateCompetitorStatus(competitor);
    const { error: statusError } = await supabase
      .from('competitors')
      .update({ status: newStatus })
      .eq('id', competitorId);

    let activation: { token: string; handle: string } | undefined;
    if (statusError) {
      logger.error('Profile status update failed');
    } else if (newStatus !== 'pending') {
      try {
        const { handle } = await provisionStudentAccount(supabase, competitorId);
        activation = { token: await issueActivationToken(supabase, competitorId), handle };
      } catch {
        logger.error('Student account provisioning failed');
      }
    }

    const { auth_user_id: _authUserId, game_handle: _gameHandle, ...profile } = competitor;
    return NextResponse.json(success({
      competitor: profile,
      message: 'Profile updated successfully',
      ...(activation && { activation }),
    }), { headers: { 'Cache-Control': 'no-store' } });

  } catch (error) {
    if (error instanceof ApiException) throw error;
    if (error instanceof CredentialUnavailableError) {
      return apiError("CREDENTIAL_UNAVAILABLE", "Profile verification is temporarily unavailable.", 503);
    }
    if (error instanceof z.ZodError) throw error;
    
    logger.error('Profile update failed');
    return apiError("INTERNAL_ERROR", "Internal server error", 500);
  }
});
