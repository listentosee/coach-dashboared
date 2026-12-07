import { ADMIN_COACH_COOKIE, resolveActingRoster } from '@/lib/coaches/acting-roster';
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

    const roster = await resolveActingRoster(supabase, user.id, cookieStore.get(ADMIN_COACH_COOKIE)?.value || null)
    if (!roster.ok && roster.reason === 'not_a_coach') throw new AuthError('INSUFFICIENT_ROLE')
    const isAdmin = !roster.ok || roster.actor === 'admin'

    // Competitors: admins optionally scoped by context; coaches scoped to self
    let compQuery = supabase.from('competitors').select('*').order('first_name', { ascending: true })
    if (roster.ok) compQuery = compQuery.eq('coach_id', roster.ownerId)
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
