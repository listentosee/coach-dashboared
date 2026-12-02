import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  sign: vi.fn(),
  verify: vi.fn(),
  getSession: vi.fn(),
  getUser: vi.fn(),
  client: vi.fn(),
  storage: vi.fn(),
  changes: vi.fn(),
  broadcast: vi.fn(),
}))
vi.mock('@vercel/kms', () => ({ signJWT: mocks.sign }))
vi.mock('jose', () => ({
  createRemoteJWKSet: () => vi.fn(),
  jwtVerify: mocks.verify,
}))
vi.mock('@supabase/ssr', () => ({
  createServerClient: () => ({ auth: { getUser: mocks.getUser, getSession: mocks.getSession } }),
}))
vi.mock('../product-probe', () => ({
  createBoundProductClient: mocks.client,
  runStorageProbe: mocks.storage,
  runPostgresChangesProbe: mocks.changes,
  runPrivateBroadcastProbe: mocks.broadcast,
}))

import { GET, HEAD, POST } from './route'

const subject = '8f71b867-4fad-44a8-b223-faf58f60a113'
const key = 'sb_publishable_a3_fixture'
const runtimeBindings = {
  VERCEL: '1', VERCEL_ENV: 'production', VERCEL_TARGET_ENV: 'production', VERCEL_GIT_COMMIT_REF: 'main',
  VERCEL_PROJECT_ID: 'prj_9HfdEd9tIgsVn9DmlOd2LZ4CEpsf', VERCEL_DEPLOYMENT_ID: 'dpl_localMock',
  NEXT_PUBLIC_DB_SUPABASE_URL: 'https://ejoplrkrqvddiklwsfoj.supabase.co',
  NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY: key, PHASE2_HUMAN_PROBES_ARMED: '1',
  PHASE2_A3_HUMAN_SUBJECT: subject,
}

function get(probe = 'storage', query = '', headers?: HeadersInit) {
  const request = new NextRequest('https://fixture.invalid/api/internal/phase2/a3/product-policy-probe/' + probe + query, { headers })
  return GET(request, { params: Promise.resolve({ probe }) })
}

beforeEach(() => {
  for (const [name, value] of Object.entries(runtimeBindings)) vi.stubEnv(name, value)
  mocks.getSession.mockResolvedValue({ data: { session: { access_token: 'synthetic-human-session' } } })
  mocks.getUser.mockResolvedValue({ data: { user: {
    id: subject, role: 'authenticated', app_metadata: { phase2_probe_fixture: true },
  } } })
  mocks.sign.mockImplementation(async ({ issuerId }) => ({
    token: issuerId.startsWith('cee') ? 'synthetic-app-token' : 'synthetic-admin-token',
    algorithm: 'ES256', keyId: 'fake-key',
  }))
  mocks.verify.mockImplementation(async (token) => ({
    payload: {
      role: token === 'synthetic-app-token' ? 'coach_app' : 'coach_admin',
      iat: Math.floor(Date.now() / 1_000),
      exp: Math.floor(Date.now() / 1_000) + 30,
      aud: 'authenticated',
    },
  }))
  mocks.client.mockReturnValue({})
  mocks.storage.mockResolvedValue({
    ok: true, humanIncluded: true,
    allows: [{ upload: true }, { upload: true }, { upload: true }],
    denials: [{ foreignUnchanged: true }, { foreignUnchanged: true }, { foreignUnchanged: true }, { uploadDenied: true }],
    removals: [true, true, true],
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetAllMocks()
})

describe('armed production A3 human product probes', () => {
  it.each([
    ['VERCEL_TARGET_ENV', 'preview'],
    ['VERCEL_GIT_COMMIT_REF', 'other'],
    ['VERCEL_PROJECT_ID', 'wrong'],
    ['NEXT_PUBLIC_DB_SUPABASE_URL', 'https://unrelated.invalid'],
    ['PHASE2_HUMAN_PROBES_ARMED', undefined],
    ['PHASE2_A3_HUMAN_SUBJECT', '8f71b867-4fad-44a8-b223-faf58f60a113,1597b450-ec52-496f-a39b-1b3945eec64e'],
  ])('rejects %s outside the exact armed production scope', async (name, value) => {
    vi.stubEnv(name, value)
    expect((await get()).status).toBe(404)
    expect(mocks.getSession).not.toHaveBeenCalled()
    expect(mocks.sign).not.toHaveBeenCalled()
  })

  it('rejects duplicate/unknown caller choices, bodies, cross-site navigation, and non-GET methods', async () => {
    for (const response of [
      await get('storage', '?suite=storage'), await get('unknown'), await get('storage', '', { 'content-length': '1' }),
      await get('storage', '', { 'sec-fetch-site': 'cross-site' }), POST(), HEAD(),
    ]) {
      expect(response.status).toBe(404)
      expect(await response.json()).toEqual({ ok: false })
    }
    expect(mocks.getSession).not.toHaveBeenCalled()
    expect(mocks.sign).not.toHaveBeenCalled()
  })

  it.each([
    { id: subject, role: 'authenticated', app_metadata: {} },
    { id: subject, role: 'authenticated', app_metadata: { phase2_probe_fixture: 'true' } },
    { id: '417a6095-1b59-46ac-b138-075542ba0a98', role: 'authenticated', app_metadata: { phase2_probe_fixture: true } },
    { id: subject, role: 'service_role', app_metadata: { phase2_probe_fixture: true } },
    null,
  ])('does not mint for an unverified or unmarked human', async (user) => {
    mocks.getUser.mockResolvedValue({ data: { user } })
    expect((await get()).status).toBe(404)
    expect(mocks.sign).not.toHaveBeenCalled()
  })

  it('uses the verified human session and bounded workload tokens without an operator bearer', async () => {
    const response = await get('storage', '', { 'sec-fetch-site': 'none' })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const evidence: Record<string, boolean> = await response.json()
    expect(evidence).toMatchObject({ ok: true, humanIncluded: true, human_allow_upload: true, anonymous_deny_uploadDenied: true })
    expect(Object.values(evidence).every((value) => typeof value === 'boolean')).toBe(true)
    expect(mocks.getUser).toHaveBeenCalledWith('synthetic-human-session')
    expect(mocks.sign).toHaveBeenCalledTimes(2)
    for (const [configuration] of mocks.sign.mock.calls) expect(configuration).toMatchObject({ claims: {}, ttl: 120 })
    expect(mocks.client.mock.calls.every(([origin, apiKey]) => origin === 'https://ejoplrkrqvddiklwsfoj.supabase.co' && apiKey === key)).toBe(true)
  })

  it('returns boolean-only failure when the marked Broadcast subscriber is rejected', async () => {
    mocks.broadcast.mockResolvedValue({ ok: false, admitted: false })
    const response = await get('broadcast')
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({ ok: false, admitted: false })
    expect(mocks.storage).not.toHaveBeenCalled()
  })

  it.each([['changes-baseline', 'baseline-a3'], ['changes-post-a4', 'post-a4-a3']])(
    'streams browser-readable readiness before completing %s',
    async (path, run) => {
      let finish: () => void = () => {}
      mocks.changes.mockImplementation(async (_clients, incomingRun, ready) => {
        expect(incomingRun).toBe(run)
        ready()
        return new Promise((resolve) => {
          finish = () => resolve({ ok: true, ready: true, humanIncluded: true, observations: [{ first: true }] })
        })
      })
      const response = await get(path)
      expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8')
      expect(response.headers.get('cache-control')).toContain('no-store')
      const reader = response.body!.getReader()
      const decoder = new TextDecoder()
      expect(JSON.parse(decoder.decode((await reader.read()).value))).toEqual({ readyToEmit: true })
      finish()
      expect(JSON.parse(decoder.decode((await reader.read()).value)))
        .toEqual({ ok: true, ready: true, humanIncluded: true, complete: true, app_changes_first: true })
      expect((await reader.read()).done).toBe(true)
    },
  )
})
