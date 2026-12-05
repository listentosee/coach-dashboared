import { createHash } from 'node:crypto'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CredentialUnavailableError } from '@/lib/secrets';
import { POST } from './route'

const mocks = vi.hoisted(() => ({
  readCredential: vi.fn(),
  createServerClient: vi.fn(),
  getServiceRoleSupabaseClient: vi.fn(),
  getUser: vi.fn(),
  readProfile: vi.fn(),
  rpc: vi.fn(),
  insertActivity: vi.fn(),
  fromWorkload: vi.fn(),
  select: vi.fn(),
  not: vi.fn(),
  order: vi.fn(),
  gt: vi.fn(),
  limit: vi.fn(),
  updateUserById: vi.fn(),
}))

vi.mock('@/lib/secrets', () => ({
  readCredential: mocks.readCredential,
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: mocks.createServerClient,
  getServiceRoleSupabaseClient: mocks.getServiceRoleSupabaseClient,
}))

vi.mock('@/lib/supabase/auth-admin', () => ({ updateUserById: mocks.updateUserById }))

const adminId = 'test-admin'
const archiveKey = 'synthetic-archive-key'
const seasonLabel = '2026-test-season'
const body = { seasonLabel, archiveKey }
const dryRunSummary = { season_label: seasonLabel, dry_run: true, counts: { competitors: 2 } }
const runSummary = { ...dryRunSummary, dry_run: false, snapshot_id: 'test-snapshot' }
const authIds = [
  '00000000-0000-4000-8000-000000000011',
  '00000000-0000-4000-8000-000000000012',
]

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
    mocks.getServiceRoleSupabaseClient.mockReturnValue({
      rpc: mocks.rpc,
      from: mocks.fromWorkload,
    })
    mocks.getUser.mockResolvedValue({ data: { user: { id: adminId } }, error: null })
    mocks.readProfile.mockResolvedValue({ data: { role: 'admin' }, error: null })
    mocks.rpc.mockResolvedValue({ data: dryRunSummary, error: null })
    mocks.insertActivity.mockResolvedValue({ error: null })
    mocks.fromWorkload.mockImplementation((table) => table === 'competitors'
      ? { select: mocks.select } : { insert: mocks.insertActivity })
    mocks.select.mockReturnValue({ not: mocks.not })
    mocks.not.mockReturnValue({ order: mocks.order })
    mocks.order.mockReturnValue({ limit: mocks.limit, gt: mocks.gt })
    mocks.gt.mockReturnValue({ limit: mocks.limit })
    mocks.limit.mockResolvedValue({ data: [], error: null })
    mocks.updateUserById.mockResolvedValue({ data: { user: null }, error: null })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('returns 401 without an authenticated user', async () => {
    mocks.getUser.mockResolvedValueOnce({ data: { user: null }, error: null })

    const response = await POST(makeRequest(body), {})

    expect(response.status).toBe(401)
    expect(mocks.readProfile).not.toHaveBeenCalled()
    expect(mocks.readCredential).not.toHaveBeenCalled()
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it('returns 403 for an authenticated non-admin', async () => {
    mocks.readProfile.mockResolvedValueOnce({ data: { role: 'coach' }, error: null })

    const response = await POST(makeRequest(body), {})

    expect(response.status).toBe(403)
    expect(mocks.readCredential).not.toHaveBeenCalled()
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it('returns a fixed 503 when the archive hash is unavailable', async () => {
    vi.stubEnv('ARCHIVE_EXECUTION_KEY_HASH', createHash('sha256').update(archiveKey).digest('hex'))
    mocks.readCredential.mockRejectedValueOnce(new CredentialUnavailableError())

    const response = await POST(makeRequest(body), {})

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Service temporarily unavailable" } })
    expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('archiveExecutionHash', 'coach_admin')
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it('returns 401 when the archive key is incorrect', async () => {
    const response = await POST(makeRequest({ ...body, archiveKey: 'incorrect' }), {})

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Invalid archive key" } })
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it.each([undefined, '', '   '])('returns 422 for a missing or blank season label (%j)', async (label) => {
    const response = await POST(makeRequest({ ...body, seasonLabel: label }), {})

    expect(response.status).toBe(422)
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it('returns 422 for a non-boolean dryRun value', async () => {
    const response = await POST(makeRequest({ ...body, dryRun: 'false' }), {})

    expect(response.status).toBe(422)
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it('returns the dry-run summary and records the admin action when dryRun is omitted', async () => {
    const response = await POST(makeRequest(body), {})

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: dryRunSummary, error: null })
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('run_season_archive', {
      p_season_label: seasonLabel,
      p_dry_run: true,
    })
    expect(mocks.insertActivity).toHaveBeenCalledExactlyOnceWith({
      user_id: adminId,
      action: 'student_archive_run',
      entity_type: 'student_archive',
      metadata: { seasonLabel, dryRun: true },
    })
    expect(mocks.fromWorkload).not.toHaveBeenCalledWith('competitors')
    expect(mocks.updateUserById).not.toHaveBeenCalled()
  })

  it('collects linked account UUIDs, archives first and then bans every account', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: runSummary, error: null })
    mocks.limit.mockResolvedValueOnce({
      data: authIds.map((id) => ({ auth_user_id: id, first_name: 'FixturePrivate' })), error: null,
    })

    const response = await POST(makeRequest({ ...body, dryRun: false }), {})

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: { ...runSummary, bannedStudentAccounts: 2, banFailures: 0 }, error: null })
    expect(mocks.select).toHaveBeenCalledExactlyOnceWith('auth_user_id')
    expect(mocks.not).toHaveBeenCalledExactlyOnceWith('auth_user_id', 'is', null)
    expect(mocks.limit).toHaveBeenCalledBefore(mocks.rpc)
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('run_season_archive', {
      p_season_label: seasonLabel, p_dry_run: false,
    })
    expect(mocks.rpc).toHaveBeenCalledBefore(mocks.updateUserById)
    expect(mocks.updateUserById.mock.calls).toEqual(authIds.map((id) => [id, { ban_duration: '876000h' }]))
    expect(mocks.updateUserById).toHaveBeenCalledBefore(mocks.insertActivity)
    expect(mocks.insertActivity).toHaveBeenCalledWith(expect.objectContaining({
      metadata: { seasonLabel, dryRun: false, bannedStudentAccounts: 2, banFailures: 0 },
    }))
  })

  it('continues after Auth failures and returns failed UUIDs with no names or provider details', async () => {
    const failedId = '00000000-0000-4000-8000-000000000013'
    mocks.limit.mockResolvedValueOnce({ data: [...authIds, failedId].map((auth_user_id) => ({ auth_user_id })), error: null })
    mocks.rpc.mockResolvedValueOnce({ data: runSummary, error: null })
    mocks.updateUserById.mockResolvedValueOnce({ error: { message: 'Fixture Student name' } })
    mocks.updateUserById.mockRejectedValueOnce(new Error('Fixture private provider message'))

    const response = await POST(makeRequest({ ...body, dryRun: false }), {})
    const responseBody = await response.text()

    expect(response.status).toBe(200)
    expect(JSON.parse(responseBody)).toEqual({ data: {
      ...runSummary, bannedStudentAccounts: 1, banFailures: 2, failedAuthUserIds: authIds,
    }, error: null })
    expect(responseBody).not.toContain('Fixture')
    expect(mocks.updateUserById).toHaveBeenCalledTimes(3)
    expect(mocks.insertActivity).toHaveBeenCalledWith(expect.objectContaining({
      metadata: { seasonLabel, dryRun: false, bannedStudentAccounts: 1, banFailures: 2 },
    }))
  })

  it('stops before the irreversible RPC when the pending ban list cannot be read', async () => {
    mocks.limit.mockResolvedValueOnce({ data: null, error: { message: 'Fixture private detail' } })

    const response = await POST(makeRequest({ ...body, dryRun: false }), {})

    expect(response.status).toBe(500)
    expect(await response.text()).not.toContain('Fixture')
    expect(mocks.rpc).not.toHaveBeenCalled()
    expect(mocks.updateUserById).not.toHaveBeenCalled()
  })

  it('keeps every linked account when the season exceeds one database page', async () => {
    const page = Array.from({ length: 500 }, (_, index) => ({
      auth_user_id: '00000000-0000-4000-8000-' + String(1000 + index).padStart(12, '0'),
    }))
    mocks.limit.mockResolvedValueOnce({ data: page, error: null })
    const finalId = '00000000-0000-4000-8000-000000002000'
    mocks.limit.mockResolvedValueOnce({ data: [{ auth_user_id: finalId }], error: null })
    mocks.rpc.mockResolvedValueOnce({ data: runSummary, error: null })

    const response = await POST(makeRequest({ ...body, dryRun: false }), {})

    expect(response.status).toBe(200)
    expect(mocks.gt).toHaveBeenCalledExactlyOnceWith('auth_user_id', page.at(-1)?.auth_user_id)
    expect(mocks.updateUserById).toHaveBeenCalledTimes(501)
    expect(mocks.updateUserById).toHaveBeenLastCalledWith(finalId, { ban_duration: '876000h' })
  })

  it('does not ban anyone when the non-dry-run archive fails', async () => {
    mocks.limit.mockResolvedValueOnce({ data: [{ auth_user_id: authIds[0] }], error: null })
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'fixture queue not paused' } })

    const response = await POST(makeRequest({ ...body, dryRun: false }), {})

    expect(response.status).toBe(500)
    expect(mocks.updateUserById).not.toHaveBeenCalled()
    expect(mocks.insertActivity).not.toHaveBeenCalled()
  })

  it('sanitizes an RPC failure and skips the success audit row', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'synthetic private detail' } })

    const response = await POST(makeRequest(body), {})

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Failed to run season archive" } })
    expect(mocks.insertActivity).not.toHaveBeenCalled()
  })

  it('reports an audit failure separately after a successful RPC', async () => {
    mocks.insertActivity.mockResolvedValueOnce({ error: { message: 'synthetic private detail' } })

    const response = await POST(makeRequest(body), {})

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Archive request completed, but its audit record could not be written" } })
  })
})
