import { resolveActingRoster } from '@/lib/coaches/acting-roster';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { z } from 'zod';
import { logger } from '@/lib/logging/safe-logger';

const DuplicateCheckSchema = z.object({
  first_name: z.string().min(1),
  last_name: z.string().min(1),
});

export const POST = apiHandler(async (request: NextRequest) => {
  try {
    const supabase = createServerClient();

    // Verify authentication
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      throw new AuthError('NOT_AUTHENTICATED');
    }

    // Parse and validate request body
    const body = await request.json();
    const { first_name, last_name } = DuplicateCheckSchema.parse(body);

    const roster = await resolveActingRoster(supabase, user.id, null);
    if (!roster.ok && roster.reason === 'not_a_coach') throw new AuthError('INSUFFICIENT_ROLE');
    const coachId = roster.ok ? roster.ownerId : user.id;

    // Check for competitors with similar names (same coach)
    const { data: duplicates, error } = await supabase
      .from('competitors')
      .select('id, first_name, last_name, email_school, grade, status')
      .eq('coach_id', coachId)
      .or(`first_name.ilike.${first_name},last_name.ilike.${last_name}`)
      .limit(5);

    if (error) {
      logger.error('Database error:');
      return apiError('INVALID_REQUEST', "Failed to check duplicates", 400);
    }

    // Filter for exact or very similar matches
    const exactMatches = duplicates?.filter(comp => 
      comp.first_name.toLowerCase() === first_name.toLowerCase() && 
      comp.last_name.toLowerCase() === last_name.toLowerCase()
    ) || [];

    const similarMatches = duplicates?.filter(comp => 
      (comp.first_name.toLowerCase().includes(first_name.toLowerCase()) || 
       first_name.toLowerCase().includes(comp.first_name.toLowerCase())) &&
      (comp.last_name.toLowerCase().includes(last_name.toLowerCase()) || 
       last_name.toLowerCase().includes(comp.last_name.toLowerCase())) &&
      !(comp.first_name.toLowerCase() === first_name.toLowerCase() && 
        comp.last_name.toLowerCase() === last_name.toLowerCase())
    ) || [];

    return NextResponse.json(success({
      duplicates: [...exactMatches, ...similarMatches],
      exactMatches: exactMatches.length,
      similarMatches: similarMatches.length
    }));

  } catch (error) {
    if (error instanceof ApiException) throw error;
    if (error instanceof z.ZodError) {
      throw error;
    }
    
    logger.error('Error checking duplicates:');
    return apiError('INTERNAL_ERROR', "Internal server error", 500);
  }
});
