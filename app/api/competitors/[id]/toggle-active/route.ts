import { ADMIN_COACH_COOKIE, resolveActingRoster } from '@/lib/coaches/acting-roster';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { cookies } from 'next/headers';
import { z } from 'zod';
import { logger } from '@/lib/logging/safe-logger';

const ToggleActiveSchema = z.object({
  is_active: z.boolean(),
});

export const PUT = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) => {
  try {
    const cookieStore = await cookies();
    const supabase = createServerClient();

    // Verify authentication (validated with Auth server)
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      throw new AuthError('NOT_AUTHENTICATED');
    }

    // Determine admin context
    const roster = await resolveActingRoster(supabase, user.id, cookieStore.get(ADMIN_COACH_COOKIE)?.value || null)
    if (!roster.ok) {
      if (roster.reason === 'admin_needs_context') {
        return apiError('FORBIDDEN', 'Select a coach context to edit', 403)
      }
      return apiError('FORBIDDEN', 'Coach access required', 403)
    }

    // Parse and validate request body
    const body = await request.json();
    const validatedData = ToggleActiveSchema.parse(body);

    // Verify the competitor belongs to the correct coach
    const { id } = await context.params

    const verify = supabase
      .from('competitors')
      .select('id, coach_id')
      .eq('id', id)
      .eq('coach_id', roster.ownerId)
    const { data: existingCompetitor, error: checkError } = await verify.single();

    if (checkError || !existingCompetitor) {
      return apiError('NOT_FOUND', "Competitor not found or access denied", 404);
    }

    // Update competitor active status
    const { data: competitor, error } = await supabase
      .from('competitors')
      .update({
        is_active: validatedData.is_active,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .select()
      .single();

    if (error) {
      logger.error('Database error:');
      return apiError('INVALID_REQUEST', "Failed to update competitor status", 400);
    }

    return NextResponse.json(success({
      competitor,
      message: `Competitor ${validatedData.is_active ? 'enabled' : 'disabled'} successfully`
    }));

  } catch (error) {
    if (error instanceof ApiException) throw error;
    if (error instanceof z.ZodError) {
      throw error;
    }
    
    logger.error('Error updating competitor status:');
    return apiError('INTERNAL_ERROR', "Internal server error", 500);
  }
});
