import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AdminAnalyticsPage from './page'

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  from: vi.fn(),
  sessionRpc: vi.fn(),
  scopedClient: vi.fn(),
  scopedRpc: vi.fn(),
  legacyFactory: vi.fn(),
  chart: vi.fn(),
}))
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth: { getUser: mocks.getUser }, from: mocks.from, rpc: mocks.sessionRpc }),
}))
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.scopedClient }))
vi.mock('@/lib/jobs/supabase', () => ({ getServiceRoleSupabaseClient: mocks.legacyFactory }))
vi.mock('@/components/dashboard/admin/demographic-charts', () => ({ DemographicCharts: () => null }))
vi.mock('@/components/dashboard/admin/coach-summary-table', () => ({ CoachSummaryTable: () => null }))
vi.mock('@/components/dashboard/admin/team-summary-table', () => ({ TeamSummaryTable: () => null }))
vi.mock('@/components/dashboard/admin/school-distribution-map', () => ({ SchoolDistributionMap: () => null }))
vi.mock('@/components/dashboard/admin/analytics-share-panel', () => ({ AnalyticsSharePanel: () => null }))
vi.mock('@/components/dashboard/admin/challenge-activity-chart', () => ({ ChallengeActivityChart: mocks.chart }))

const adminId = '00000000-0000-4000-8000-000000000101'
const coachId = '00000000-0000-4000-8000-000000000102'
const competitorId = '00000000-0000-4000-8000-000000000103'
const otherCompetitorId = '00000000-0000-4000-8000-000000000104'
const solve = {
  synced_user_id: competitorId,
  challenge_category: 'crypto',
  challenge_points: 10,
  solved_at: '2026-01-03T17:00:00Z',
  source: 'odl',
}

type Read = { table: string; columns: string; filters: unknown[][] }
function setup({ role = 'admin', populated = false } = {}) {
  const reads: Read[] = []
  mocks.from.mockImplementation((table: string) => ({
    select: (columns: string) => {
      const filters: unknown[][] = []
      reads.push({ table, columns, filters })
      const rows = () => {
        if (!populated) return []
        if (table === 'competitors' && columns.includes('team_members(team_id, teams(id, division))')) {
          const first = { id: competitorId, division: 'high_school', game_platform_id: competitorId, team_members: [] }
          const second = { id: otherCompetitorId, division: 'middle_school', game_platform_id: otherCompetitorId, team_members: [] }
          return filters.some(([verb, key, value]) => verb === 'eq' && key === 'coach_id' && value === coachId)
            ? [first] : [first, second]
        }
        if (table === 'game_platform_challenge_solves') return [solve]
        if (table === 'game_platform_flash_ctf_events') {
          return [{ synced_user_id: competitorId, event_id: 'fixture-event', started_at: '2026-01-03T18:00:00Z' }]
        }
        return []
      }
      const reply = () => ({ data: rows(), count: rows().length, error: null })
      const query = {
        eq: (...args: unknown[]) => { filters.push(['eq', ...args]); return query },
        in: (...args: unknown[]) => { filters.push(['in', ...args]); return query },
        or: (...args: unknown[]) => { filters.push(['or', ...args]); return query },
        order: (...args: unknown[]) => { filters.push(['order', ...args]); return query },
        range: (...args: unknown[]) => { filters.push(['range', ...args]); return Promise.resolve(reply()) },
        single: () => Promise.resolve({ data: { role }, error: null }),
        then: (resolve: (value: ReturnType<typeof reply>) => unknown) => Promise.resolve(reply()).then(resolve),
      }
      return query
    },
  }))
  return reads
}

async function render(filter?: string) {
  const searchParams = filter === undefined ? undefined : Promise.resolve({ coach_id: filter })
  return renderToStaticMarkup(await AdminAnalyticsPage({ searchParams }))
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('React', React)
  mocks.getUser.mockResolvedValue({ data: { user: { id: adminId } }, error: null })
  mocks.legacyFactory.mockImplementation(() => { throw new Error('Unexpected legacy service credential') })
  mocks.scopedClient.mockResolvedValue({ rpc: mocks.scopedRpc })
  mocks.scopedRpc.mockImplementation(async (_routine, { p_competitor_ids }) => ({
    data: {
      lastSyncAt: null,
      flashEvents: [],
      stats: p_competitor_ids.map((id: string) => ({
        competitor_id: id,
        challenges_completed: id === competitorId ? 47 : 19,
        monthly_ctf_challenges: 3,
        last_activity: null,
      })),
    },
    error: null,
  }))
  mocks.sessionRpc.mockResolvedValue({ data: [{ month: '2025-11-01', source: 'odl', solves: 37 }], error: null })
  mocks.chart.mockReturnValue(null)
})
afterEach(() => vi.unstubAllGlobals())

describe('Admin analytics page', () => {
  it('stops a signed-out request before reading a profile or opening a privileged client', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null })
    expect(await render()).toContain('Unauthorized')
    expect(mocks.from).not.toHaveBeenCalled()
    expect(mocks.legacyFactory).not.toHaveBeenCalled()
    expect(mocks.scopedClient).not.toHaveBeenCalled()
  })

  it('stops a signed-in coach after the current role check', async () => {
    const reads = setup({ role: 'coach' })
    expect(await render()).toContain('Unauthorized')
    expect(reads).toEqual([{ table: 'profiles', columns: 'role', filters: [['eq', 'id', adminId]] }])
    expect(mocks.legacyFactory).not.toHaveBeenCalled()
    expect(mocks.scopedClient).not.toHaveBeenCalled()
  })

  it('renders the season-empty page with the session and uses no workload token', async () => {
    const reads = setup()
    const markup = await render()
    expect(markup).toContain('Operations Analytics')
    expect(markup).toContain('No linked game platform competitors found for the current scope.')
    expect(reads).toContainEqual({ table: 'coach_competitor_counts', columns: 'coach_id, competitor_count', filters: [] })
    expect(mocks.sessionRpc).toHaveBeenCalledExactlyOnceWith('get_analytics_challenge_activity_monthly')
    expect(mocks.legacyFactory).not.toHaveBeenCalled()
    expect(mocks.scopedClient).not.toHaveBeenCalled()
  })

  it('falls back to the session-visible solve rows if the scoped receipt crosses the coach filter', async () => {
    setup({ populated: true })
    mocks.scopedRpc.mockResolvedValueOnce({
      data: { stats: [
        { competitor_id: competitorId, challenges_completed: 47 },
        { competitor_id: otherCompetitorId, challenges_completed: 19 },
      ] },
      error: null,
    })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const markup = await render(coachId)
      expect(markup).toContain('Operations Analytics')
      expect(markup).toContain('>1<')
      expect(markup).not.toContain('>47<')
      expect(markup).not.toContain('>19<')
      expect(log).toHaveBeenCalledExactlyOnceWith('Admin analytics Game Platform stats unavailable')
    } finally {
      log.mockRestore()
    }
  })

  it.each([
    [undefined, [competitorId, otherCompetitorId]],
    [coachId, [competitorId]],
  ])('uses the session-selected roster and fixed activity fields with filter %s', async (filter, ids) => {
    const reads = setup({ populated: true })
    const markup = await render(filter)
    expect(markup).toContain('Operations Analytics')
    expect(markup).toContain('>47<')
    expect(markup.includes('>19<')).toBe(filter === undefined)
    expect(reads).toContainEqual({
      table: 'game_platform_challenge_solves',
      columns: 'synced_user_id, challenge_category, challenge_points, solved_at, source',
      filters: [['in', 'synced_user_id', ids], ['range', 0, 999]],
    })
    expect(reads).toContainEqual({
      table: 'game_platform_flash_ctf_events',
      columns: 'synced_user_id, event_id, started_at',
      filters: [['in', 'synced_user_id', ids], ['range', 0, 999]],
    })
    expect(reads.some(({ table }) => table === 'game_platform_stats')).toBe(false)
    expect(mocks.scopedClient).toHaveBeenCalledExactlyOnceWith('coach_admin')
    expect(mocks.scopedRpc).toHaveBeenCalledExactlyOnceWith('game_dashboard_private_rows', {
      p_actor: adminId, p_coach_context: null, p_competitor_ids: ids, p_synced_ids: [],
    })
    expect(mocks.sessionRpc).toHaveBeenCalledExactlyOnceWith('get_analytics_challenge_activity_monthly')
    expect(mocks.chart.mock.calls[0][0].data).toContainEqual(expect.objectContaining({ nonCtf: 37, ctf: 0 }))
    expect(mocks.legacyFactory).not.toHaveBeenCalled()
  })
})
