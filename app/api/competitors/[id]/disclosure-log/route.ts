import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
/**
 * Parent Disclosure Report Endpoint
 *
 * FERPA 34 CFR § 99.32 requires schools to maintain a record of each disclosure
 * of personally identifiable information and make those records available to parents.
 *
 * This endpoint provides parents with access to all third-party disclosures
 * of their child's education records.
 */

import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { cookies } from 'next/headers';
import { AuditLogger } from '@/lib/audit/audit-logger';

export const GET = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) => {
  try {
    const cookieStore = await cookies();
    const supabase = createServerClient();
    const { id } = await context.params;

    // Verify authentication
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      throw new AuthError('NOT_AUTHENTICATED');
    }

    // Get competitor to verify ownership
    const { data: competitor, error: competitorError } = await supabase
      .from('competitors')
      .select('coach_id, first_name, last_name')
      .eq('id', id)
      .single();

    if (competitorError || !competitor) {
      return apiError('NOT_FOUND', "Competitor not found", 404);
    }

    // Check if user is the coach for this competitor (or admin)
    const { data: profile } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single();

    const isAdmin = profile?.role === 'admin';
    const actingCoachId = isAdmin ? cookieStore.get('admin_coach_id')?.value : null;

    if (!isAdmin && competitor.coach_id !== user.id) {
      return apiError('FORBIDDEN', "Access denied", 403);
    }

    if (isAdmin && actingCoachId && competitor.coach_id !== actingCoachId) {
      return apiError('FORBIDDEN', "Access denied", 403);
    }

    // Retrieve all disclosure logs for this competitor
    const disclosureLogs = await AuditLogger.getDisclosures(supabase, id);

    // Also get other relevant audit logs (views, updates, etc.)
    const otherLogs = await AuditLogger.getCompetitorLogs(supabase, {
      competitorId: id,
      actions: ['competitor_viewed', 'competitor_updated', 'competitor_created'],
      limit: 50
    });

    return NextResponse.json(success({
      competitor: {
        id: competitor.id,
        name: `${competitor.first_name} ${competitor.last_name}`
      },
      disclosures: disclosureLogs,
      activity: otherLogs,
      total_disclosures: disclosureLogs.length
    }));

  } catch (error) {
    if (error instanceof ApiException) throw error;
    return apiError('INTERNAL_ERROR', "Internal server error", 500);
  }
});
