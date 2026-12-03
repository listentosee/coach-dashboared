import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'

// Minimal directory for messaging only: id + display name (+ role)
// Access policy:
// - Requires authenticated user
// - Must be invoked from messaging UI (Referer contains /dashboard/messages or /dashboard/messages-v2)
export const GET = apiHandler(async (req: NextRequest) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError("NOT_AUTHENTICATED")

    // Guard: only allow when coming from the messaging UI
    const referer = (req.headers.get('referer') || '').toLowerCase()
    const clientHdr = (req.headers.get('x-messaging-client') || '').toString()
    const allowed = clientHdr === '1' || referer.includes('/dashboard/messages') || referer.includes('/dashboard/messages-v2')
    if (!allowed) throw new AuthError("INSUFFICIENT_ROLE")

    // Use RPC that is designed to expose minimal safe fields under RLS
    const { data, error } = await supabase.rpc('list_users_minimal')
    if (error) return apiError("INVALID_REQUEST", "Could not complete the messaging request", 400)

    const users = (data || [])
      .filter((u: any) => u.id !== user.id)
      .map((u: any) => ({ id: u.id, name: u.full_name || `${u.first_name ?? ''} ${u.last_name ?? ''}`.trim() || u.email || 'Unknown', role: u.role }))

    return NextResponse.json(success({ users }))
  } catch (e) {
    if (e instanceof ApiException) throw e;
    logger.error('Messaging users directory error')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
