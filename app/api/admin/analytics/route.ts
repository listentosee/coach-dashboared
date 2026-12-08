import { excludeDisabledCoaches } from '@/lib/coaches/disabled'
import { countRosterCoaches, loadOpenAssistantIds } from '@/lib/coaches/roster-coach-count'
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

export const GET = apiHandler(async (req: NextRequest) => {
  try {
    const url = new URL(req.url)
    const coachId = url.searchParams.get('coach_id') || undefined
    const supabase = createServerClient()

    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError('NOT_AUTHENTICATED')

    // Ensure admin
    const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).single()
    if (profile?.role !== 'admin') throw new AuthError('INSUFFICIENT_ROLE')

    const workload = getServiceRoleSupabaseClient()
    const openAssistantIds = await loadOpenAssistantIds(workload)

    // Coaches list
    const { data: coaches } = await excludeDisabledCoaches(
      supabase
        .from('profiles')
        .select('id, full_name, email')
        .eq('role', 'coach'),
    ).order('full_name')

    // Helper to count competitors by optional filters
    const countCompetitors = async (filters: Record<string, any>) => {
      let q = supabase.from('competitors').select('id', { count: 'exact', head: true })
      for (const [k, v] of Object.entries(filters)) q = (q as any).eq(k, v)
      const { count } = await q
      return count || 0
    }

    const coachFilter = coachId ? { coach_id: coachId } : {}

    // Totals
    const [coachCount, competitorTotal, { count: teamCount }] = await Promise.all([
      countRosterCoaches(workload, openAssistantIds),
      (async () => countCompetitors(coachFilter))(),
      (async () => {
        let t = supabase.from('teams').select('id', { count: 'exact', head: true })
        if (coachId) t = t.eq('coach_id', coachId)
        const { count } = await t
        return { count: count || 0 }
      })()
    ])

    // Status breakdown
    const statuses = ['pending', 'profile', 'in_the_game_not_compliant', 'complete', 'compliance'] as const
    const statusCounts: Record<string, number> = {}
    for (const s of statuses) {
      statusCounts[s] = await countCompetitors({ ...coachFilter, status: s })
    }

    // Releases
    // Complete: dates present
    let compQ = supabase.from('competitors').select('id', { count: 'exact', head: true })
      .or('participation_agreement_date.not.is.null,media_release_date.not.is.null')
    if (coachId) compQ = compQ.eq('coach_id', coachId)
    const { count: completeRelease } = await compQ

    // Sent: agreements exist but not completed; optionally filter by coach via competitor_ids
    let competitorIds: string[] | undefined = undefined
    if (coachId) {
      const { data: idRows } = await supabase.from('competitors').select('id').eq('coach_id', coachId)
      competitorIds = (idRows || []).map(r => r.id)
    }
    let aQ = supabase.from('agreements').select('competitor_id, manual_completed_at, zoho_completed')
    if (competitorIds && competitorIds.length > 0) aQ = aQ.in('competitor_id', competitorIds)
    const { data: aRows } = await aQ
    const sentIds = new Set((aRows || []).filter(a => !a.manual_completed_at && !(a as any).zoho_completed).map(a => a.competitor_id))
    let sentCount = 0
    if (sentIds.size > 0) {
      let sc = supabase.from('competitors').select('id', { count: 'exact', head: true }).in('id', Array.from(sentIds))
      if (coachId) sc = sc.eq('coach_id', coachId)
      const { count } = await sc
      sentCount = count || 0
    }
    const notStarted = (competitorTotal || 0) - (completeRelease || 0) - (sentCount || 0)

    return NextResponse.json(success({
      coaches: (coaches || []).filter(coach => !openAssistantIds.has(coach.id)),
      totals: {
        coachCount: (coachCount || 0),
        competitorCount: competitorTotal || 0,
        teamCount: teamCount || 0,
      },
      statusCounts,
      releases: {
        notStarted: notStarted < 0 ? 0 : notStarted,
        sent: sentCount,
        complete: completeRelease || 0,
      }
    }))
  } catch (e) {
    if (e instanceof ApiException) throw e;
    logger.error('admin analytics error')
    return apiError('INTERNAL_ERROR', "Internal server error", 500)
  }
});
