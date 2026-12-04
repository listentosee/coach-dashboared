import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'

// List members of a conversation with basic profile info (RLS enforced)
export const GET = apiHandler(async (
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError("NOT_AUTHENTICATED")

    const { id } = await context.params

    // Use RPC to include profile fields and enforce membership
    const { data, error } = await supabase
      .rpc('list_members_with_profile', { p_conversation_id: id })

    if (error) return apiError("INVALID_REQUEST", "Could not complete the messaging request", 400)

    const members = (data || []).map((r: any) => ({
      user_id: r.user_id,
      first_name: r.first_name,
      last_name: r.last_name,
      email: r.email,
      role: r.role,
      joined_at: r.joined_at,
    }))
    return NextResponse.json(success({ members }))
  } catch (e) {
    if (e instanceof ApiException) throw e;
    logger.error('List members error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
