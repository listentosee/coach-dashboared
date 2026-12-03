import { createHash } from 'node:crypto'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CredentialUnavailableError } from '@/lib/secrets';
import { POST } from './route'

const mocks = vi.hoisted(() => ({
  readCredential: vi.fn(),
  createServerClient: vi.fn(),
  getServiceRoleSupabaseClient: vi.fn(),
  createScopedServerClient: vi.fn(),
  getUser: vi.fn(),
  readProfile: vi.fn(),
  rpc: vi.fn(),
}))

vi.mock('@/lib/secrets', () => ({
  readCredential: mocks.readCredential,
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: mocks.createServerClient,
  getServiceRoleSupabaseClient: mocks.getServiceRoleSupabaseClient,
}))

vi.mock('@/lib/supabase/scoped-server', () => ({
  createScopedServerClient: mocks.createScopedServerClient,
}))

const adminId = '4fc53ee3-44b4-4726-9b22-e1a6013e23e1'
const archiveKey = 'synthetic-archive-key'
const seasonLabel = '2026-test-season'
const body = { seasonLabel, archiveKey }
const dryRunSummary = { season_label: seasonLabel, dry_run: true, counts: { competitors: 2 } }

function makeRequest(payload: unknown) {
  return new NextRequest('http://localhost/api/admin/archive/run-season', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

describe('POST /api/admin/archive/run-season', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.readCredential.mockResolvedValue(createHash('sha256').update(archiveKey).digest('hex'))
    mocks.createServerClient.mockReturnValue({
      auth: { getUser: mocks.getUser },
      from: () => ({ select: () => ({ eq: () => ({ single: mocks.readProfile }) }) }),
    })
    mocks.createScopedServerClient.mockResolvedValue({ rpc: mocks.rpc })
    mocks.getServiceRoleSupabaseClient.mockImplementation(() => { throw new Error('Unexpected legacy service client') })
    mocks.getUser.mockResolvedValue({ data: { user: { id: adminId } }, error: null })
    mocks.readProfile.mockResolvedValue({ data: { role: 'admin' }, error: null })
    mocks.rpc.mockResolvedValue({ data: dryRunSummary, error: null })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('returns 401 without an authenticated user', async () => {
    mocks.getUser.mockResolvedValueOnce({ data: { user: null }, error: null })

    const response = await POST(makeRequest(body))

    expect(response.status).toBe(401)
    expect(mocks.readProfile).not.toHaveBeenCalled()
    expect(mocks.readCredential).not.toHaveBeenCalled()
    expect(mocks.createScopedServerClient).not.toHaveBeenCalled()
  })

  it('returns 403 for an authenticated non-admin', async () => {
    mocks.readProfile.mockResolvedValueOnce({ data: { role: 'coach' }, error: null })

    const response = await POST(makeRequest(body))

    expect(response.status).toBe(403)
    expect(mocks.readCredential).not.toHaveBeenCalled()
    expect(mocks.createScopedServerClient).not.toHaveBeenCalled()
  })

  it('returns a fixed 503 when the archive hash is unavailable', async () => {
    vi.stubEnv('ARCHIVE_EXECUTION_KEY_HASH', createHash('sha256').update(archiveKey).digest('hex'))
    mocks.readCredential.mockRejectedValueOnce(new CredentialUnavailableError())

    const response = await POST(makeRequest(body))

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'Service temporarily unavailable' })
    expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('archiveExecutionHash', 'coach_admin')
    expect(mocks.createScopedServerClient).not.toHaveBeenCalled()
  })

  it('returns 401 when the archive key is incorrect', async () => {
    const response = await POST(makeRequest({ ...body, archiveKey: 'incorrect' }))

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: 'Invalid archive key' })
    expect(mocks.createScopedServerClient).not.toHaveBeenCalled()
  })

  it.each([undefined, '', '   '])('returns 400 for a missing or blank season label (%j)', async (label) => {
    const response = await POST(makeRequest({ ...body, seasonLabel: label }))

    expect(response.status).toBe(400)
    expect(mocks.createScopedServerClient).not.toHaveBeenCalled()
  })

  it('returns 400 for a non-boolean dryRun value', async () => {
    const response = await POST(makeRequest({ ...body, dryRun: 'false' }))

    expect(response.status).toBe(400)
    expect(mocks.createScopedServerClient).not.toHaveBeenCalled()
  })

  it('calls the fixed scoped routine with dry-run mode when the flag is omitted', async () => {
    const response = await POST(makeRequest(body))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(dryRunSummary)
    expect(mocks.createScopedServerClient).toHaveBeenCalledExactlyOnceWith('coach_admin')
    expect(mocks.readCredential.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.createScopedServerClient.mock.invocationCallOrder[0],
    )
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('admin_run_season_archive', {
      p_actor: adminId, p_season_label: seasonLabel, p_dry_run: true,
    })
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it('forwards an explicit false with the admitted actor and no key material', async () => {
    const summary = { ...dryRunSummary, dry_run: false, snapshot_id: 'c055e81d-edfc-4853-9333-448235562a1f' }
    mocks.rpc.mockResolvedValueOnce({ data: summary, error: null })

    const response = await POST(makeRequest({ ...body, dryRun: false }))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(summary)
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('admin_run_season_archive', {
      p_actor: adminId, p_season_label: seasonLabel, p_dry_run: false,
    })
  })

  it('returns a fixed error on a database failure', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'synthetic private detail' } })

    const response = await POST(makeRequest(body))

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'Failed to run season archive' })
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it.each([
    null,
    { ...dryRunSummary, season_label: 'other' },
    { ...dryRunSummary, dry_run: false },
    { ...dryRunSummary, counts: { competitors: '2' } },
  ])('returns a fixed error on a malformed archive receipt', async (data) => {
    mocks.rpc.mockResolvedValueOnce({ data, error: null })
    const response = await POST(makeRequest(body))
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'Failed to run season archive' })
  })
})
