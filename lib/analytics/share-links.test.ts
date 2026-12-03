import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createAnalyticsShareLink, redeemAnalyticsShareLink } from './share-links'

const mocks = vi.hoisted(() => ({
  createScopedServerClient: vi.fn(),
  legacy: vi.fn(),
  rpc: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.createScopedServerClient }))
vi.mock('@/lib/jobs/supabase', () => ({ getServiceRoleSupabaseClient: mocks.legacy }))

const actor = 'b3a00000-0000-4000-8000-000000000081'
const id = 'b3a00000-0000-4000-8000-000000000082'
const token = 'f'.repeat(48)
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

beforeEach(() => {
  vi.resetAllMocks()
  mocks.createScopedServerClient.mockResolvedValue({ rpc: mocks.rpc })
  mocks.legacy.mockImplementation(() => { throw new Error('Unexpected legacy service client') })
})

describe('analytics share-link scope', () => {
  it('creates an admin-owned row with the existing token format and limit options', async () => {
    mocks.rpc.mockResolvedValueOnce({
      data: {
        id, report_type: 'analytics_donor', expires_at: '2026-01-01T00:00:00Z',
        max_uses: 10, use_count: 0, last_used_at: null, revoked_at: null, created_by: actor,
        created_at: '2025-12-30T00:00:00Z',
      },
      error: null,
    })
    const { link, url } = await createAnalyticsShareLink({ createdBy: actor, expiresInDays: 2, maxUses: 10 })
    const issuedToken = new URL(url).pathname.split('/').at(-1)!
    expect(issuedToken).toMatch(/^[a-f0-9]{48}$/)
    expect(mocks.createScopedServerClient).toHaveBeenCalledExactlyOnceWith('coach_admin')
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('admin_create_analytics_share_link', {
      p_actor: actor, p_token_digest: digest(issuedToken), p_expires_in_days: 2, p_max_uses: 10,
    })
    expect(link.id).toBe(id)
    expect(link.created_by).toBe(actor)
    expect(link).not.toHaveProperty('token')
    expect(JSON.stringify(link)).not.toContain(issuedToken)
    expect(mocks.legacy).not.toHaveBeenCalled()
  })

  it('redeems an existing token through one fixed coach_app operation', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: { report_type: 'analytics_donor', outcome: 'valid' }, error: null })
    expect(await redeemAnalyticsShareLink(token)).toBe('valid')
    expect(mocks.createScopedServerClient).toHaveBeenCalledExactlyOnceWith('coach_app')
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('analytics_share_link_redeem', { p_token_digest: digest(token) })
  })

  it('rejects malformed tokens before minting a scoped credential', async () => {
    expect(await redeemAnalyticsShareLink('not-an-issued-link')).toBe('missing')
    expect(mocks.createScopedServerClient).not.toHaveBeenCalled()
  })

  it.each(['missing', 'revoked', 'expired', 'exhausted'])('keeps the %s redemption outcome', async (result) => {
    mocks.rpc.mockResolvedValueOnce({ data: { report_type: result === 'missing' ? null : 'analytics_donor', outcome: result }, error: null })
    expect(await redeemAnalyticsShareLink(token)).toBe(result)
  })

  it('uses the existing UI defaults for omitted limits', async () => {
    mocks.rpc.mockResolvedValueOnce({
      data: { id, report_type: 'analytics_donor', expires_at: '2026-01-30T00:00:00Z',
        max_uses: 25, use_count: 0, last_used_at: null, revoked_at: null, created_by: actor,
        created_at: '2025-12-31T00:00:00Z' },
      error: null,
    })
    await createAnalyticsShareLink({ createdBy: actor })
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('admin_create_analytics_share_link', expect.objectContaining({
      p_expires_in_days: 30, p_max_uses: 25,
    }))
  })

  it('fails closed on denied and malformed database responses', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: 'valid', error: { message: 'private details' } })
    await expect(redeemAnalyticsShareLink(token)).rejects.toThrow('Failed to redeem analytics share link')
    mocks.rpc.mockResolvedValueOnce({ data: { ok: true }, error: null })
    await expect(redeemAnalyticsShareLink(token)).rejects.toThrow('Failed to redeem analytics share link')
  })
})
