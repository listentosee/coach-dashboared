import { NextRequest, NextResponse } from 'next/server';
import { getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { findActiveProfileUpdateToken } from '@/lib/competitors/profile-update-token';
import { logger } from '@/lib/logging/safe-logger';

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ token: string }> }
) {
  try {
    const { token } = await context.params;
    const competitorId = await findActiveProfileUpdateToken(token);
    if (!competitorId) {
      return NextResponse.json({ error: 'Profile not found or token expired' }, { status: 404 });
    }

    const supabase = getServiceRoleSupabaseClient();
    const { data: competitor, error } = await supabase
      .from('competitors')
      .select('*')
      .eq('id', competitorId)
      .eq('profile_update_token', token)
      .gt('profile_update_token_expires', new Date().toISOString())
      .maybeSingle();
    if (error) throw error;
    if (!competitor) {
      return NextResponse.json({ error: 'Profile not found or token expired' }, { status: 404 });
    }

    return NextResponse.json({
      profile: competitor
    });

  } catch {
    logger.error('Profile lookup failed');
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
