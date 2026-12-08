import { z, ZodError } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { excludeDisabledCoaches } from '@/lib/coaches/disabled';
import { loadOpenAssistantIds, OPEN_ASSISTANT_STATUSES } from '@/lib/coaches/roster-coach-count';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server'
import { cookies } from 'next/headers'

const COOKIE_NAME = 'admin_coach_id'

const cookieOptions = {
  httpOnly: true, sameSite: 'lax', path: '/', secure: process.env.NODE_ENV === 'production',
} as const

async function listEligibleCoaches(workload: ReturnType<typeof getServiceRoleSupabaseClient>, openAssistantIds: ReadonlySet<string>) {
  const [coachRows, competitorCounts] = await Promise.all([
    excludeDisabledCoaches(workload.from('profiles').select('id, first_name, last_name, email').eq('role', 'coach')),
    workload.from('coach_competitor_counts').select('coach_id, competitor_count'),
  ])
  if (coachRows.error) throw coachRows.error
  if (competitorCounts.error) throw competitorCounts.error
  const countByCoach = new Map((competitorCounts.data || []).map(row => [row.coach_id, Number(row.competitor_count) || 0]))
  return (coachRows.data || [])
    .filter(coach => !openAssistantIds.has(coach.id))
    .sort((a, b) => (a.first_name || '').toLowerCase().localeCompare((b.first_name || '').toLowerCase()))
    .map(coach => ({
      id: coach.id,
      name: [coach.first_name, coach.last_name].filter(Boolean).join(' ') || coach.email || coach.id,
      email: coach.email,
      competitor_count: countByCoach.get(coach.id) || 0,
    }))
}

export const GET = apiHandler(async (req: NextRequest) => {
  try {
    const cookieStore = await cookies()
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError('NOT_AUTHENTICATED')
    const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).single()
    if (profile?.role !== 'admin') throw new AuthError('INSUFFICIENT_ROLE')

    let openAssistantIds = new Set<string>()
    let options: { eligible_coaches?: Awaited<ReturnType<typeof listEligibleCoaches>> } = {}
    if (req.nextUrl.searchParams.get('include') === 'eligible_coaches') {
      const workload = getServiceRoleSupabaseClient()
      openAssistantIds = await loadOpenAssistantIds(workload)
      options = { eligible_coaches: await listEligibleCoaches(workload, openAssistantIds) }
    }

    const coachId = cookieStore.get(COOKIE_NAME)?.value || null
    let coachName: string | undefined
    if (coachId) {
      const { data: coach } = await supabase
        .from('profiles')
        .select('first_name,last_name,email,role,disabled_at')
        .eq('id', coachId)
        .single()
      if (openAssistantIds.has(coachId) || (coach?.role === 'coach' && coach.disabled_at !== null)) {
        const res = NextResponse.json(success({
          coach_id: null,
          coach_name: null,
          ...options,
          ...(options.eligible_coaches && { context_cleared: true }),
        }))
        res.cookies.set(COOKIE_NAME, '', { ...cookieOptions, maxAge: 0 })
        return res
      }
      if (coach) {
        const name = `${coach.first_name || ''} ${coach.last_name || ''}`.trim()
        coachName = name || coach.email || undefined
      }
    }

    return NextResponse.json(success({ coach_id: coachId, coach_name: coachName ?? null, ...options }))
  } catch (e) {
    if (e instanceof ApiException || e instanceof ZodError) throw e;
    logger.error('Admin context GET error')
    return apiError('INTERNAL_ERROR', "Internal server error", 500)
  }
});

const contextSchema = z.object({ coach_id: z.union([z.string().uuid(), z.literal('')]).nullish() });

export const POST = apiHandler(async (req: NextRequest) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError('NOT_AUTHENTICATED')
    const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).single()
    if (profile?.role !== 'admin') throw new AuthError('INSUFFICIENT_ROLE')

    const body = contextSchema.parse(await req.json().catch(() => ({})))
    const coachId = body.coach_id ?? null

    const res = NextResponse.json(success({ ok: true, coach_id: coachId }))

    if (coachId) {
      // Validate coach exists
      const { data: coach } = await supabase
        .from('profiles')
        .select('id, first_name, last_name, email, role, disabled_at')
        .eq('id', coachId)
        .single()
      if (!coach
        || (coach.role !== 'coach' && coach.role !== 'admin' && coach.role !== 'gm')
        || (coach.role === 'coach' && coach.disabled_at !== null)) {
        return apiError('NOT_FOUND', "Coach not found", 404)
      }
      if (coach.role === 'coach') {
        const workload = getServiceRoleSupabaseClient()
        const { data: assistant, error } = await workload.from('coach_assistants')
          .select('assistant_id')
          .eq('assistant_id', coachId)
          .in('status', OPEN_ASSISTANT_STATUSES)
          .maybeSingle()
        if (error) throw error
        if (assistant) return apiError('NOT_FOUND', "Coach not found", 404)
      }
      res.cookies.set(COOKIE_NAME, coachId, cookieOptions)
    } else {
      res.cookies.set(COOKIE_NAME, '', { ...cookieOptions, maxAge: 0 })
    }

    return res
  } catch (e) {
    if (e instanceof ApiException || e instanceof ZodError) throw e;
    logger.error('Admin context POST error')
    return apiError('INTERNAL_ERROR', "Internal server error", 500)
  }
});
