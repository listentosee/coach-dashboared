import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'
import { isUserAdmin } from '@/lib/utils/admin-check'
import { verifiedSyncedUserId, type GamePlatformProfileRecord } from '@/lib/integrations/game-platform/repository'

// Admin-only, server-paginated competitors listing with latest agreement info
export const GET = apiHandler(async (req: NextRequest) => {
  try {
    const supabase = createServerClient()

    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError('NOT_AUTHENTICATED')

    const isAdmin = await isUserAdmin(supabase, user.id)
    if (!isAdmin) throw new AuthError('INSUFFICIENT_ROLE')

    const url = new URL(req.url)
    const offset = Math.max(parseInt(url.searchParams.get('offset') || '0', 10), 0)
    const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '40', 10), 1), 200)
    const coachId = url.searchParams.get('coach_id')

    // Base total count
    let totalQuery = supabase.from('competitors').select('id', { count: 'exact', head: true })
    let dataQuery = supabase
      .from('competitors')
      .select(`
        id, first_name, last_name, email_personal, email_school,
        is_18_or_over, grade, division, program_track, parent_name, parent_email,
        gender, race, ethnicity, level_of_technology, years_competing,
        status, game_handle, auth_user_id, media_release_date, participation_agreement_date,
        game_platform_id, game_platform_onboarding_email, game_platform_synced_at,
        profile_update_token, profile_update_token_expires,
        created_at, is_active, coach_id
      `)
      .order('last_name', { ascending: true })
      .range(offset, offset + limit - 1)

    if (coachId) {
      totalQuery = totalQuery.eq('coach_id', coachId)
      dataQuery = dataQuery.eq('coach_id', coachId)
    }

    const { count: total, error: countErr } = await totalQuery
    if (countErr) return apiError('INVALID_REQUEST', "Failed to count competitors", 400)

    const { data: rows, error: rowsErr } = await dataQuery
    if (rowsErr) return apiError('INVALID_REQUEST', "Failed to load competitors", 400)

    const ids = (rows || []).map(r => r.id)
    let latestAgreements: any[] = []
    let profileMappings: GamePlatformProfileRecord[] = []
    let syncStates: Array<{ synced_user_id: string; last_login_at: string | null }> = []
    const mappingByCompetitorId = new Map<string, GamePlatformProfileRecord>()
    if (ids.length) {
      const { data: aggs } = await supabase
        .from('agreements')
        .select('competitor_id, status, metadata, created_at')
        .in('competitor_id', ids)
        .order('created_at', { ascending: false })
      latestAgreements = aggs || []

      const { data: mappingData, error: mappingError } = await supabase
        .from('game_platform_profiles')
        .select('*')
        .in('competitor_id', ids)

      if (mappingError) {
        logger.error('Failed to fetch competitor MetaCTF mappings')
      } else {
        profileMappings = mappingData || []
      }

      for (const mapping of profileMappings) {
        if (mapping.competitor_id) {
          mappingByCompetitorId.set(mapping.competitor_id, mapping)
        }
      }

      const syncedIds = (rows || [])
        .map((c: any) => {
          const mapping = mappingByCompetitorId.get(c.id)
          return verifiedSyncedUserId(c, mapping)
        })
        .filter((value): value is string => Boolean(value))

      const uniqueSyncedIds = Array.from(new Set(syncedIds))
      if (uniqueSyncedIds.length) {
        const { data: syncStateData, error: syncStateError } = await supabase
          .from('game_platform_sync_state')
          .select('synced_user_id, last_login_at')
          .in('synced_user_id', uniqueSyncedIds)

        if (syncStateError) {
          logger.error('Failed to fetch game platform sync state')
        } else {
          syncStates = syncStateData || []
        }
      }
    }

    const syncStateByUserId = new Map<string, { last_login_at: string | null }>()
    for (const state of syncStates) {
      if (state?.synced_user_id) {
        syncStateByUserId.set(state.synced_user_id, { last_login_at: state.last_login_at ?? null })
      }
    }

    const mapped = (rows || []).map(({ auth_user_id, ...c }: any) => {
      const mapping = mappingByCompetitorId.get(c.id) ?? null
      const syncedUserId = verifiedSyncedUserId(c, mapping)
      const syncState = syncedUserId ? syncStateByUserId.get(syncedUserId) : null
      const latest = latestAgreements.find(a => a.competitor_id === c.id) || null
      return {
        ...c,
        student_sign_in: auth_user_id ? 'ready' : c.status !== 'pending' ? 'pending' : null,
        program_track: c.program_track || null,
        parent_name: c.parent_name || null,
        game_platform_id: syncedUserId,
        game_platform_synced_at: c.game_platform_synced_at ?? mapping?.last_synced_at ?? null,
        game_platform_sync_error: c.game_platform_sync_error ?? mapping?.sync_error ?? null,
        game_platform_status: mapping?.status ?? null,
        game_platform_last_login_at: syncState?.last_login_at ?? null,
        status: c.status,
        agreement_status: latest?.status || null,
        agreement_mode: latest?.metadata?.mode || null,
      }
    })

    return NextResponse.json(success({ rows: mapped, total: total || 0, offset, limit }))
  } catch (e) {
    if (e instanceof ApiException) throw e;
    logger.error('Admin paged competitors error')
    return apiError('INTERNAL_ERROR', "Internal server error", 500)
  }
});
