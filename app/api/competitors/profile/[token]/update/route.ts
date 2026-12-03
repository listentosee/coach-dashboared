import { CredentialUnavailableError } from '@/lib/secrets';
import { NextRequest, NextResponse } from 'next/server';
import { readCompetitorProfileForUpdate, saveCompetitorProfileFromLink } from '@/lib/competitors/profile-update-token';
import { z } from 'zod';
import { logger } from '@/lib/logging/safe-logger';
import { normalizeEmail } from '@/lib/validation/email-uniqueness';
import { checkEmailDeliverability } from '@/lib/validation/email-deliverability';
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
    .int()
    .min(0, 'Years competing must be between 0 and 20 years')
    .max(20, 'Years competing must be between 0 and 20 years')
);

const requiredProfileText = z.string().min(1).max(128).regex(/\S/);

const ProfileUpdateSchema = z.object({
  first_name: z.string().min(2, 'First name must be at least 2 characters'),
  last_name: z.string().min(2, 'Last name must be at least 2 characters'),
  grade: requiredProfileText,
  gender: requiredProfileText,
  race: requiredProfileText,
  ethnicity: requiredProfileText,
  years_competing: yearsCompetingSchema,
  level_of_technology: requiredProfileText,
  email_personal: z.string().max(254).email('Valid email is required').optional(),
  parent_name: z.string().max(200).optional(),
  parent_email: z.string().max(254).email('Valid email is required').optional(),
  competition_type: z.enum(['trove', 'gymnasium', 'mayors_cup']),
});

const headers = { 'Cache-Control': 'no-store' };
const linkNotFound = { error: 'Profile not found or token expired' };
const genericFailure = { error: 'Internal server error' };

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
      return NextResponse.json({ error: 'Verification failed. Please try again.' }, { status: 403, headers });
    }

    const { token } = await context.params;
    const profile = await readCompetitorProfileForUpdate(token);
    if (!profile) return NextResponse.json(linkNotFound, { status: 404, headers });

    const values = ProfileUpdateSchema.parse(body);
    const parentEmail = normalizeEmail(values.parent_email);
    let parentVerified = false;
    if (parentEmail && parentEmail !== normalizeEmail(profile.parent_email)) {
      const result = await checkEmailDeliverability(parentEmail);
      if (!result.isValid) {
        return NextResponse.json({
          error: 'parent_email_invalid',
          field: 'parent_email',
          message: result.reason || 'This email address appears to be undeliverable.',
        }, { status: 422, headers });
      }
      parentVerified = result.wasChecked;
    }

    const outcome = await saveCompetitorProfileFromLink(token, {
      grade: values.grade,
      gender: values.gender,
      race: values.race,
      ethnicity: values.ethnicity,
      years_competing: values.years_competing,
      level_of_technology: values.level_of_technology,
      email_personal: values.email_personal || null,
      parent_name: values.parent_name || null,
      parent_email: parentEmail,
    }, profile.parent_email, parentVerified);

    switch (outcome) {
      case 'updated':
        return NextResponse.json({ message: 'Profile updated successfully' }, { headers });
      case 'link_invalid':
        return NextResponse.json(linkNotFound, { status: 404, headers });
      case 'email_conflict':
        return NextResponse.json({ error: 'Email already in use', field: 'email_personal' }, { status: 409, headers });
      case 'profile_changed':
        return NextResponse.json(genericFailure, { status: 500, headers });
    }
  } catch (error) {
    if (error instanceof CredentialUnavailableError) {
      return NextResponse.json({ error: 'Profile verification is temporarily unavailable.' }, { status: 503, headers });
    }
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: 'Invalid profile details' }, { status: 400, headers });
    }
    logger.error('Profile update failed');
    return NextResponse.json(genericFailure, { status: 500, headers });
  }
}
