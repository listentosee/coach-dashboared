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
}))

vi.mock('@/lib/secrets', () => ({
  readCredential: mocks.readCredential,
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: mocks.createServerClient,
  getServiceRoleSupabaseClient: mocks.getServiceRoleSupabaseClient,
}))

const adminId = 'test-admin'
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
    mocks.getServiceRoleSupabaseClient.mockReturnValue({
      rpc: mocks.rpc,
      from: () => ({ insert: mocks.insertActivity }),
    })
    mocks.getUser.mockResolvedValue({ data: { user: { id: adminId } }, error: null })
    mocks.readProfile.mockResolvedValue({ data: { role: 'admin' }, error: null })
    mocks.rpc.mockResolvedValue({ data: dryRunSummary, error: null })
    mocks.insertActivity.mockResolvedValue({ error: null })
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
  })

  it('forwards an explicit false and records it in the audit row', async () => {
    const summary = { ...dryRunSummary, dry_run: false, snapshot_id: 'test-snapshot' }
    mocks.rpc.mockResolvedValueOnce({ data: summary, error: null })

    const response = await POST(makeRequest({ ...body, dryRun: false }), {})

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: summary, error: null })
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('run_season_archive', {
      p_season_label: seasonLabel,
      p_dry_run: false,
    })
    expect(mocks.insertActivity).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { seasonLabel, dryRun: false } }),
    )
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
