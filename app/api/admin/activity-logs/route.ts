import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

export const GET = apiHandler(async (req: NextRequest): Promise<NextResponse> => {
  try {
    const supabase = createServerClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) throw new AuthError('NOT_AUTHENTICATED')

    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single()
    if (profileError || profile?.role !== 'admin') {
      throw new AuthError('INSUFFICIENT_ROLE')
    }

    const url = new URL(req.url)
    const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10))
    const perPage = Math.min(200, Math.max(1, parseInt(url.searchParams.get('perPage') || '50', 10)))
    const action = url.searchParams.get('action') || ''
    const dateFrom = url.searchParams.get('dateFrom') || ''
    const dateTo = url.searchParams.get('dateTo') || ''
    const entityType = url.searchParams.get('entityType') || ''

    const from = (page - 1) * perPage
    const to = from + perPage - 1

    let query = supabase
      .from('activity_logs')
      .select(
        'id, user_id, action, entity_type, entity_id, metadata, ip_address, created_at, profiles!activity_logs_user_id_fkey(email)',
        { count: 'exact' },
      )
      .order('created_at', { ascending: false })

    if (action) {
      const actions = action.split(',').map(a => a.trim()).filter(Boolean)
      if (actions.length === 1) {
        query = query.eq('action', actions[0])
      } else if (actions.length > 1) {
        query = query.in('action', actions)
      }
    }

    if (dateFrom) {
      query = query.gte('created_at', dateFrom)
    }
    if (dateTo) {
      // Add end of day to include the full date
      query = query.lte('created_at', dateTo + 'T23:59:59.999Z')
    }
    if (entityType) {
      query = query.eq('entity_type', entityType)
    }

    query = query.range(from, to)

    const { data, count, error } = await query

    if (error) {
      return apiError('INTERNAL_ERROR', "Internal server error", 500)
    }

    const logs = (data || []).map((row: any) => ({
      id: row.id,
      user_id: row.user_id,
      action: row.action,
      entity_type: row.entity_type,
      entity_id: row.entity_id,
      metadata: row.metadata,
      ip_address: row.ip_address,
      created_at: row.created_at,
      user_email: row.profiles?.email || null,
    }))

    return NextResponse.json(success({
      logs,
      total: count ?? 0,
      page,
      perPage,
    }))
  } catch (caught) {
    if (caught instanceof ApiException) throw caught;
    return apiError('INTERNAL_ERROR', "Internal server error", 500)
  }
});
