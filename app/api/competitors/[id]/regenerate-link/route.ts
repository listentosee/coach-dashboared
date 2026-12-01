import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { cookies } from 'next/headers';
import { logger } from '@/lib/logging/safe-logger';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const cookieStore = await cookies();
    const supabase = createServerClient();

    // Authenticate user with Supabase Auth server
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Determine admin context
    const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).single()
    const isAdmin = profile?.role === 'admin'
    const actingCoachId = isAdmin ? (cookieStore.get('admin_coach_id')?.value || null) : null
    const { id } = await context.params
    if (isAdmin && !actingCoachId) {
      return NextResponse.json({ error: 'Select a coach context to edit' }, { status: 403 })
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
      return NextResponse.json({ error: 'Competitor not found or access denied' }, { status: 404 });
    }

    const { data: generatedLink, error: linkError } = await supabase
      .rpc('regenerate_competitor_profile_link', {
        p_competitor_id: competitor.id,
        p_acting_coach_id: actingCoachId,
      })
      .single();

    const link = generatedLink as {
      profile_update_token: string;
      profile_update_token_expires: string;
    } | null;

    if (linkError || !link) {
      logger.error('Could not regenerate the profile link');
      return NextResponse.json({ error: 'Failed to regenerate token' }, { status: 400 });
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

    return NextResponse.json({
      message: 'Profile update link regenerated successfully',
      profileUpdateUrl,
      expiresAt: link.profile_update_token_expires
    });

  } catch (error) {
    logger.error('Error regenerating profile link:', { error: error instanceof Error ? error.message : String(error) });
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
