import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'

// Unified directory: admins + coaches (minimal fields), excludes current user
export const GET = apiHandler(async (req: NextRequest) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError('NOT_AUTHENTICATED')

    // Admin only (directory can reveal emails)
    const { data: me } = await supabase.from('profiles').select('role').eq('id', user.id).single()
    if (me?.role !== 'admin') throw new AuthError('INSUFFICIENT_ROLE')

    const { data, error } = await supabase.rpc('list_users_minimal')
    if (error) return apiError('INVALID_REQUEST', "Unable to load the directory", 400)
    const filtered = (data || []).filter((u: any) => u.id !== user.id)
    return NextResponse.json(success({ users: filtered }))
  } catch (e) {
    if (e instanceof ApiException) throw e;
    logger.error('List directory error')
    return apiError('INTERNAL_ERROR', "Internal server error", 500)
  }
});
