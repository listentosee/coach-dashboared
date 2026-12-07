import { ADMIN_COACH_COOKIE, resolveActingRoster } from '@/lib/coaches/acting-roster';
import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { cookies } from 'next/headers';
import { logger } from '@/lib/logging/safe-logger';

const competitorParamSchema = z.object({ id: z.string().uuid() });

export const POST = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) => {
  try {
    const cookieStore = await cookies();
    const supabase = createServerClient();

    // Authenticate user with Supabase Auth server
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      throw new AuthError('NOT_AUTHENTICATED');
    }

    // Determine admin context
    const roster = await resolveActingRoster(supabase, user.id, cookieStore.get(ADMIN_COACH_COOKIE)?.value || null)
    const { id } = competitorParamSchema.parse(await context.params)
    if (!roster.ok) {
      if (roster.reason === 'admin_needs_context') {
        return apiError('FORBIDDEN', 'Select a coach context to edit', 403)
      }
      return apiError('FORBIDDEN', 'Coach access required', 403)
    }
    const actingCoachId = roster.actor === 'admin' ? roster.ownerId : null

    // Verify the competitor belongs to the correct coach
    const q = supabase
      .from('competitors')
      .select('id')
      .eq('id', id)
      .eq('coach_id', roster.ownerId)
    const { data: competitor, error: fetchError } = await q.single();

    if (fetchError || !competitor) {
      return apiError('NOT_FOUND', "Competitor not found or access denied", 404);
    }

    const { data: generatedLink, error: linkError } = await supabase
      .rpc('regenerate_competitor_profile_link', {
        p_competitor_id: competitor.id,
        p_acting_coach_id: actingCoachId,
      })
      .maybeSingle();

    const link = generatedLink as {
      profile_update_token: string;
      profile_update_token_expires: string;
    } | null;

    if (linkError) {
      logger.error('Could not regenerate the profile link');
      return apiError('INVALID_REQUEST', "Failed to regenerate token", 400);
    }

    if (!link) {
      return apiError('COACH_NOT_APPROVED', 'Available after your registration is approved.', 403);
    }

    // Log the activity
    await supabase
      .from('activity_logs')
      .insert({
        user_id: user.id,
        action: 'profile_link_regenerated',
        entity_type: 'competitor',
        entity_id: competitor.id,
        metadata: { 
          coach_id: roster.ownerId,
          acting_coach_id: actingCoachId ?? undefined,
          ...(user.id !== roster.ownerId && { roster_owner_id: roster.ownerId })
        }
      });

    // Generate the new profile update URL using current request origin (production-safe)
    const forwardedProto = request.headers.get('x-forwarded-proto') || 'https'
    const host = request.headers.get('host')
    const originFromRequest = host ? `${forwardedProto}://${host}` : undefined
    const baseUrl = originFromRequest || process.env.NEXT_PUBLIC_APP_URL || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : 'http://localhost:3000')
    const profileUpdateUrl = `${baseUrl}/update-profile/${link.profile_update_token}`;

    return NextResponse.json(success({
      message: 'Profile update link regenerated successfully',
      profileUpdateUrl,
      expiresAt: link.profile_update_token_expires
    }));

  } catch (error) {
    if (error instanceof ApiException || error instanceof z.ZodError) throw error;
    logger.error('Error regenerating profile link:');
    return apiError('INTERNAL_ERROR', "Internal server error", 500);
  }
});
