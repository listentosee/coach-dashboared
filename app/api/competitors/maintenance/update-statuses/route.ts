import { resolveActingRoster } from '@/lib/coaches/acting-roster';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { updateAllCompetitorStatuses } from '@/lib/utils/competitor-status';
import { logger } from '@/lib/logging/safe-logger';

export const POST = apiHandler(async () => {
  try {
    const supabase = createServerClient();

    // Verify authentication
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      throw new AuthError('NOT_AUTHENTICATED');
    }

    const roster = await resolveActingRoster(supabase, user.id, null);
    if (!roster.ok) return apiError('FORBIDDEN', 'Access denied', 403);

    // Update all competitor statuses
    const result = await updateAllCompetitorStatuses(supabase);

    // Log detailed errors if any occurred
    if (result.errors > 0) {
      logger.error('Bulk status update errors:');
    }

    // Log the maintenance activity
    await supabase
      .from('activity_logs')
      .insert({
        user_id: user.id,
        action: 'bulk_status_update',
        entity_type: 'competitors',
        metadata: { 
          updated: result.updated,
          errors: result.errors,
          total: result.total,
          errorDetails: result.errorDetails,
          coach_id: roster.ownerId,
          ...(user.id !== roster.ownerId && { roster_owner_id: roster.ownerId })
        }
      });

    return NextResponse.json(success({
      message: 'Status update completed',
      result
    }));

  } catch (error) {
    if (error instanceof ApiException) throw error;
    logger.error('Could not update competitor statuses');
    return apiError('INTERNAL_ERROR', "Internal server error", 500);
  }
});
