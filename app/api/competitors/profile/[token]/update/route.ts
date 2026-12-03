import { CredentialUnavailableError } from '@/lib/secrets';
import { NextRequest, NextResponse } from 'next/server';
import { getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { findActiveProfileUpdateToken } from '@/lib/competitors/profile-update-token';
import { z } from 'zod';
import { calculateCompetitorStatus } from '@/lib/utils/competitor-status';
import { logger } from '@/lib/logging/safe-logger';
import { assertEmailsUnique, EmailConflictError } from '@/lib/validation/email-uniqueness';
import { maybeAutoOnboardCompetitor } from '@/lib/integrations/game-platform/auto-onboard';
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

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ token: string }> }
) {
  try {
    const body = await request.json().catch(() => null);
    const captchaToken = body?.captchaToken;
    if (typeof captchaToken !== 'string' || !captchaToken
      || !await verifyTurnstile(captchaToken, {
        hostnames: requestHostnames(request), action: TURNSTILE_ACTIONS.profileUpdate,
      })) {
      return NextResponse.json({ error: 'Verification failed. Please try again.' }, { status: 403 });
    }

    const { token } = await context.params;
    const competitorId = await findActiveProfileUpdateToken(token);
    if (!competitorId) {
      return NextResponse.json({ error: 'Profile not found or token expired' }, { status: 404 });
    }

    const validatedData = ProfileUpdateSchema.parse(body);
    const supabase = getServiceRoleSupabaseClient();
    const { data: existingCompetitor, error: fetchError } = await supabase
      .from('competitors')
      .select('parent_email')
      .eq('id', competitorId)
      .eq('profile_update_token', token)
      .gt('profile_update_token_expires', new Date().toISOString())
      .maybeSingle();
    if (fetchError) throw fetchError;
    if (!existingCompetitor) {
      return NextResponse.json({ error: 'Profile not found or token expired' }, { status: 404 });
    }

    try {
      await assertEmailsUnique({
        supabase,
        emails: [validatedData.email_personal],
        ignoreCompetitorIds: [competitorId],
      });
    } catch (error) {
      if (error instanceof EmailConflictError) {
        return NextResponse.json({
          error: 'Email already in use',
          field: 'email_personal',
        }, { status: 409 });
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
        return NextResponse.json({
          error: 'parent_email_invalid',
          field: 'parent_email',
          message: deliverabilityResult.reason || 'This email address appears to be undeliverable.',
        }, { status: 422 });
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
      return NextResponse.json({ error: 'Profile not found or token expired' }, { status: 404 });
    }

    // Calculate and update status
    const previousStatus = competitor.status;
    const newStatus = calculateCompetitorStatus(competitor);
    const { error: statusError } = await supabase
      .from('competitors')
      .update({ status: newStatus })
      .eq('id', competitorId);

    if (statusError) {
      logger.error('Profile status update failed');
      // Don't fail the entire request, just log the error
    } else {
      await maybeAutoOnboardCompetitor({
        supabase,
        competitorId: competitorId,
        previousStatus,
        nextStatus: newStatus,
        userId: null,
        logger,
      });
    }

    return NextResponse.json({
      competitor,
      message: 'Profile updated successfully'
    });

  } catch (error) {
    if (error instanceof CredentialUnavailableError) {
      return NextResponse.json({ error: 'Profile verification is temporarily unavailable.' }, { status: 503 });
    }
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: 'Invalid profile details' }, { status: 400 });
    }
    
    logger.error('Profile update failed');
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
