import { ADMIN_COACH_COOKIE, resolveActingRoster } from '@/lib/coaches/acting-roster';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { cookies } from 'next/headers';
import { z } from 'zod';
import { logger } from '@/lib/logging/safe-logger';
import { assertEmailsUnique, EmailConflictError, emailConflictIndexes } from '@/lib/validation/email-uniqueness';
import { enqueueJob } from '@/lib/jobs/queue';
import { deriveDivisionFromGrade } from '@/lib/utils/competitor-division';
export const dynamic = 'force-dynamic';

const UpdateCompetitorSchema = z.object({
  email_personal: z.string().email('Invalid email').optional().or(z.literal('')).or(z.null()),
  // School email required
  email_school: z.string({ required_error: 'School email is required' }).email('Invalid email'),
  first_name: z.string().min(2, 'First name must be at least 2 characters'),
  last_name: z.string().min(2, 'Last name must be at least 2 characters'),
  is_18_or_over: z.coerce.boolean().optional(),
  grade: z.string().optional().or(z.null()),
  division: z.enum(['middle_school','high_school','college'], { required_error: 'Division is required' }),
  program_track: z.enum(['traditional','adult_ed']).optional().or(z.literal('')).or(z.null()),
});

export const PUT = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) => {
  try {
    const cookieStore = await cookies();
    const supabase = createServerClient();

    // Verify authentication (validated)
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      throw new AuthError('NOT_AUTHENTICATED');
    }

    // Parse and validate request body
    const body = await request.json();
    const validatedData = UpdateCompetitorSchema.parse(body);

    // Determine admin context
    const roster = await resolveActingRoster(supabase, user.id, cookieStore.get(ADMIN_COACH_COOKIE)?.value || null)
    const { id } = await context.params
    if (!roster.ok) {
      if (roster.reason === 'admin_needs_context') {
        return apiError('FORBIDDEN', 'Select a coach context to edit', 403)
      }
      return apiError('FORBIDDEN', 'Coach access required', 403)
    }
    const actingCoachId = roster.actor === 'admin' ? roster.ownerId : null
    const verifyQuery = supabase
      .from('competitors')
      .select('id, coach_id, division, program_track, grade, is_18_or_over, status')
      .eq('id', id)
      .eq('coach_id', roster.ownerId);
    const { data: existingCompetitor, error: checkError } = await verifyQuery.single();

    if (checkError || !existingCompetitor) {
      return apiError('NOT_FOUND', "Competitor not found or access denied", 404);
    }

    try {
      await assertEmailsUnique({
        supabase,
        emails: [validatedData.email_school, validatedData.email_personal],
        ignoreCompetitorIds: [existingCompetitor.id],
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

    // Build update payload and only include division if provided
    const updatePayload: any = {
      email_personal: validatedData.email_personal || null,
      email_school: validatedData.email_school,
      first_name: validatedData.first_name,
      last_name: validatedData.last_name,
      // if not provided, leave unchanged
      updated_at: new Date().toISOString(),
    }
    const effectiveIsAdult = typeof validatedData.is_18_or_over !== 'undefined'
      ? validatedData.is_18_or_over
      : (existingCompetitor as any)?.is_18_or_over
    const effectiveGrade = typeof validatedData.grade !== 'undefined'
      ? validatedData.grade
      : (existingCompetitor as any)?.grade
    const derivedDivision = deriveDivisionFromGrade(effectiveGrade, effectiveIsAdult === true)
    const selectedDivision = validatedData.division || (existingCompetitor as any)?.division || derivedDivision
    if (!selectedDivision) {
      return apiError('INVALID_REQUEST', "Division is required", 400)
    }
    if (typeof validatedData.is_18_or_over !== 'undefined') {
      updatePayload.is_18_or_over = validatedData.is_18_or_over as boolean
    }
    if (typeof validatedData.grade !== 'undefined') {
      updatePayload.grade = validatedData.grade || null
    } else if (!effectiveGrade && selectedDivision === 'college') {
      updatePayload.grade = 'college'
    }
    updatePayload.division = selectedDivision

    let programTrackUpdate: string | null | undefined = undefined
    const existingProgramTrack = (existingCompetitor as any)?.program_track || null

    if (typeof validatedData.program_track !== 'undefined') {
      const incoming = (validatedData.program_track || '').trim().toLowerCase()
      if (!incoming) {
        programTrackUpdate = null
      } else if (incoming === 'adult_ed') {
        programTrackUpdate = 'adult_ed'
      } else {
        programTrackUpdate = 'traditional'
      }
    }

    if (selectedDivision === 'college') {
      if (typeof programTrackUpdate === 'undefined' || programTrackUpdate === null) {
        programTrackUpdate = existingProgramTrack ?? 'traditional'
      }
    } else {
      programTrackUpdate = null
    }

    if (typeof programTrackUpdate !== 'undefined') {
      updatePayload.program_track = programTrackUpdate
    }

    // Update competitor record (no returning row to avoid any RLS return friction)
    const { error: upErr } = await supabase
      .from('competitors')
      .update(updatePayload)
      .eq('id', id)
      .eq('coach_id', existingCompetitor.coach_id);

    if (upErr) {
      logger.error('Competitor update failed');
      return apiError('INVALID_REQUEST', "Failed to update competitor", 400);
    }

    // Read the derived status after the ordinary fields are written.
    const { data: competitor, error: fetchErr } = await supabase
      .from('competitors')
      .select('*')
      .eq('id', id)
      .eq('coach_id', existingCompetitor.coach_id)
      .maybeSingle();

    if (fetchErr || !competitor) {
      logger.error('Competitor fetch after update failed');
      return apiError('INVALID_REQUEST', "Updated competitor not found", 400);
    }

    if (existingCompetitor.status !== 'profile' && competitor.status === 'profile' && !competitor.game_platform_id) {
      try {
        await enqueueJob({
          taskType: 'game_platform_onboard_competitors',
          payload: {
            competitorIds: [competitor.id],
            coachId: competitor.coach_id,
            initiatedByUserId: user.id,
            onlyActive: false,
            source: 'manual',
          },
        });
      } catch {
        logger.error('Could not queue competitor onboarding after profile update');
      }
    }

    // Log activity
    await supabase
      .from('activity_logs')
      .insert({
        user_id: user.id,
        action: 'competitor_updated',
        entity_type: 'competitor',
        entity_id: competitor.id,
        metadata: { 
          ...(roster.actor !== 'assistant' && {
            competitor_name: `${competitor.first_name} ${competitor.last_name}`,
          }),
          coach_id: competitor.coach_id,
          acting_coach_id: actingCoachId ?? undefined,
          ...(user.id !== roster.ownerId && { roster_owner_id: roster.ownerId })
        }
      });

    return NextResponse.json(success({
      competitor,
      message: 'Competitor updated successfully'
    }));

  } catch (error) {
    if (error instanceof ApiException) throw error;
    if (error instanceof z.ZodError) {
      throw error;
    }

    logger.error('Error updating competitor');
    return apiError('INTERNAL_ERROR', "Internal server error", 500);
  }
});
