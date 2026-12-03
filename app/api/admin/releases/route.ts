import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'
import { cookies } from 'next/headers'
import { calculateCompetitorStatus } from '@/lib/utils/competitor-status'

export const GET = apiHandler(async (_req: NextRequest) => {
  try {
    const cookieStore = await cookies()
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError('NOT_AUTHENTICATED')

    const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).single()
    const isAdmin = profile?.role === 'admin'
    const coachContext = isAdmin ? (cookieStore.get('admin_coach_id')?.value || null) : null

    // Competitors: admins optionally scoped by context; coaches scoped to self
    let compQuery = supabase.from('competitors').select('*').order('first_name', { ascending: true })
    if (!isAdmin) compQuery = compQuery.eq('coach_id', user.id)
    else if (coachContext) compQuery = compQuery.eq('coach_id', coachContext)
    const { data: competitors, error: cErr } = await compQuery
    if (cErr) return apiError('INVALID_REQUEST', "Unable to load the competitors", 400)

    // Agreements list (unscoped; clients join with competitor_id)
    const { data: agreements, error: aErr } = await supabase.from('agreements').select('*').order('created_at', { ascending: false })
    if (aErr) return apiError('INVALID_REQUEST', "Unable to load the agreements", 400)

    // Compute derived statuses for consistency in UI filtering
    const withComputedStatus = (competitors || []).map((c: any) => ({ ...c, status: calculateCompetitorStatus(c) }))
    return NextResponse.json(success({ competitors: withComputedStatus, agreements: agreements || [], isAdmin }))
  } catch (e) {
    if (e instanceof ApiException) throw e;
    logger.error('Admin releases read error')
    return apiError('INTERNAL_ERROR', "Internal server error", 500)
  }
});
