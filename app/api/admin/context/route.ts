import { z, ZodError } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'
import { cookies } from 'next/headers'

const COOKIE_NAME = 'admin_coach_id'

const cookieOptions = {
  httpOnly: true, sameSite: 'lax', path: '/', secure: process.env.NODE_ENV === 'production',
} as const

async function assertAdmin(supabase: ReturnType<typeof createServerClient>) {
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new AuthError('NOT_AUTHENTICATED')
  const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).single()
  if (profile?.role !== 'admin') throw new AuthError('INSUFFICIENT_ROLE')
}

export const GET = apiHandler(async (_req: NextRequest) => {
  try {
    const cookieStore = await cookies()
    const supabase = createServerClient()
    await assertAdmin(supabase)

    const coachId = cookieStore.get(COOKIE_NAME)?.value || null

    let coachName: string | undefined
    if (coachId) {
      const { data: coach } = await supabase
        .from('profiles')
        .select('first_name,last_name,email,role,disabled_at')
        .eq('id', coachId)
        .single()
      if (coach?.role === 'coach' && coach.disabled_at !== null) {
        const res = NextResponse.json(success({ coach_id: null, coach_name: null }))
        res.cookies.set(COOKIE_NAME, '', { ...cookieOptions, maxAge: 0 })
        return res
      }
      if (coach) {
        const name = `${coach.first_name || ''} ${coach.last_name || ''}`.trim()
        coachName = name || coach.email || undefined
      }
    }

    return NextResponse.json(success({ coach_id: coachId, coach_name: coachName ?? null }))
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
    await assertAdmin(supabase)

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
