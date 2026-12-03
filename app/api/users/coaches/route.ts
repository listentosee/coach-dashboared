import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'

// Lists coaches (id, name, email) for recipient selection
export const GET = apiHandler(async (req: NextRequest) => {
  try {
    const supabase = createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError('NOT_AUTHENTICATED')

    const { data: me } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single()
    if (me?.role !== 'admin') throw new AuthError('INSUFFICIENT_ROLE')

    const { data, error } = await supabase.rpc('list_coaches_minimal')
    if (error) return apiError('INVALID_REQUEST', "Unable to load the directory", 400)

    // Fetch competitor counts grouped by coach
    const { data: countRows } = await supabase
      .from('competitors')
      .select('coach_id')

    const countMap: Record<string, number> = {}
    for (const row of countRows ?? []) {
      if (row.coach_id) {
        countMap[row.coach_id] = (countMap[row.coach_id] || 0) + 1
      }
    }

    // Combine name, attach count, sort by first_name A-Z
    const coaches = (data || [])
      .map((c: { id: string; first_name: string | null; last_name: string | null; email: string | null }) => ({
        id: c.id,
        name: [c.first_name, c.last_name].filter(Boolean).join(' ') || c.email || c.id,
        email: c.email,
        competitor_count: countMap[c.id] || 0,
        _sort: (c.first_name || '').toLowerCase(),
      }))
      .sort((a: { _sort: string }, b: { _sort: string }) => a._sort.localeCompare(b._sort))
      .map(({ _sort, ...rest }: { _sort: string; id: string; name: string; email: string | null; competitor_count: number }) => rest)

    return NextResponse.json(success({ coaches }))
  } catch (e) {
    if (e instanceof ApiException) throw e;
    logger.error('List coaches error')
    return apiError('INTERNAL_ERROR', "Internal server error", 500)
  }
});
