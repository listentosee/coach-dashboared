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
    const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).single()
    const isAdmin = profile?.role === 'admin'
    const actingCoachId = isAdmin ? (cookieStore.get('admin_coach_id')?.value || null) : null
    const { id } = competitorParamSchema.parse(await context.params)
    if (isAdmin && !actingCoachId) {
      return apiError('FORBIDDEN', "Select a coach context to edit", 403)
    }

    // Verify the competitor belongs to the correct coach
    let q = supabase
      .from('competitors')
      .select('id')
      .eq('id', id)
    if (isAdmin) q = q.eq('coach_id', actingCoachId as string)
    else q = q.eq('coach_id', user.id)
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
          coach_id: isAdmin ? actingCoachId : user.id,
          acting_coach_id: isAdmin ? actingCoachId : undefined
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
