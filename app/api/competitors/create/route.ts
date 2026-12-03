import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { cookies } from 'next/headers';
import { z } from 'zod';
import { logger } from '@/lib/logging/safe-logger';
import { assertEmailsUnique, EmailConflictError, emailConflictIndexes } from '@/lib/validation/email-uniqueness';
import { deriveDivisionFromGrade } from '@/lib/utils/competitor-division';

const CompetitorSchema = z.object({
  first_name: z.string().min(1),
  last_name: z.string().min(1),
  // Some UIs post undefined/null; coerce to boolean when present
  is_18_or_over: z.coerce.boolean().optional(),
  grade: z.string().optional().or(z.null()),
  email_personal: z.string().email().optional().or(z.literal('')).or(z.null()),
  // School email required for all participants
  email_school: z.string({ required_error: 'School email is required' }).email('Invalid school email'),
  division: z.enum(['middle_school','high_school','college'], { required_error: 'Division is required' }),
  program_track: z.enum(['traditional','adult_ed']).optional().or(z.literal('')).or(z.null()),
});

export const POST = apiHandler(async (request: NextRequest) => {
  try {
    const cookieStore = await cookies()
    const supabase = createServerClient();

    // Verify authentication (server-validated)
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      throw new AuthError('NOT_AUTHENTICATED');
    }

    // Determine acting context
    const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).single()
    const isAdmin = profile?.role === 'admin'
    const actingCoachId = isAdmin ? (cookieStore.get('admin_coach_id')?.value || null) : null
    if (isAdmin && !actingCoachId) {
      return apiError('FORBIDDEN', "Select a coach context to edit", 403)
    }

    // Parse and validate request body
    const body = await request.json();
    const validatedData = CompetitorSchema.parse(body);

    logger.info('Competitor validation successful');

    try {
      await assertEmailsUnique({
        supabase,
        emails: [validatedData.email_school, validatedData.email_personal],
      });
    } catch (error) {
      if (error instanceof EmailConflictError) {
        const conflictIndexes = emailConflictIndexes(
          [validatedData.email_school, validatedData.email_personal],
          error.details.conflicts,
        );
        throw new ApiException('EMAIL_CONFLICT', 'Email already in use', 409, { conflictIndexes });
      }
      throw error;
    }

    // Create competitor record
    const isAdult = typeof validatedData.is_18_or_over === 'boolean' ? validatedData.is_18_or_over : null;
    const derivedDivision = deriveDivisionFromGrade(validatedData.grade, isAdult === true);
    const division = validatedData.division || derivedDivision;
    if (!division) {
      return apiError('INVALID_REQUEST', "Division is required", 400);
    }
    let programTrack: string | null = null;
    if (division === 'college') {
      const incoming = (validatedData.program_track || '').trim().toLowerCase();
      programTrack = incoming === 'adult_ed' ? 'adult_ed' : 'traditional';
    }
    const baseGrade = validatedData.grade || null;
    const resolvedGrade = !baseGrade && division === 'college' ? 'college' : baseGrade;

    const insertData = {
      coach_id: isAdmin ? (actingCoachId as string) : user.id,
      first_name: validatedData.first_name,
      last_name: validatedData.last_name,
      is_18_or_over: typeof validatedData.is_18_or_over === 'boolean' ? validatedData.is_18_or_over : null,
      grade: resolvedGrade,
      email_personal: validatedData.email_personal || null,
      email_school: validatedData.email_school,
      division,
      program_track: programTrack,
    };

    logger.info('Creating competitor record');

    const { data: competitor, error } = await supabase
      .from('competitors')
      .insert(insertData)
      .select()
      .single();

    if (error) {
      logger.error('Failed to create competitor');
      return apiError('INVALID_REQUEST', "Failed to create competitor", 400);
    }

    logger.info('Competitor created successfully');

    // Generate profile update link using current request origin (production-safe)
    const forwardedProto = request.headers.get('x-forwarded-proto') || 'https'
    const host = request.headers.get('host')
    const originFromRequest = host ? `${forwardedProto}://${host}` : undefined
    const baseUrl = originFromRequest || process.env.NEXT_PUBLIC_APP_URL || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : 'http://localhost:3000')
    const profileUpdateUrl = `${baseUrl}/update-profile/${competitor.profile_update_token}`;

    // Log activity
    await supabase
      .from('activity_logs')
      .insert({
        user_id: user.id,
        action: 'competitor_created',
        entity_type: 'competitor',
        entity_id: competitor.id,
        metadata: { 
          competitor_name: `${competitor.first_name} ${competitor.last_name}`,
          coach_id: insertData.coach_id,
          acting_coach_id: isAdmin ? actingCoachId : undefined
        }
      });

    return NextResponse.json(success({
      competitor,
      profileUpdateUrl
    }), { status: 201 });

  } catch (error) {
    if (error instanceof ApiException) throw error;
    if (error instanceof z.ZodError) {
      throw error;
    }

    logger.error('Error creating competitor');
    return apiError('INTERNAL_ERROR', "Internal server error", 500);
  }
});
