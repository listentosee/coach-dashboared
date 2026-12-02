import { VercelKmsError } from '@vercel/kms'
import { AuthApiError, AuthSessionMissingError } from '@supabase/supabase-js'
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as kmsDenial } from './kms-denial/route'
import { POST as previewTrust } from './preview-trust/route'
import { GET as humanSession } from './human-ownership/route'
import { POST as humanWorkloads } from './workload-human-visibility/route'

const { signJWT, createServerClient, getUser, rpc, abortSignal } = vi.hoisted(() => ({
  signJWT: vi.fn(), createServerClient: vi.fn(), getUser: vi.fn(), rpc: vi.fn(), abortSignal: vi.fn(),
}))
vi.mock('@vercel/kms', async (original) => ({ ...await original<typeof import('@vercel/kms')>(), signJWT }))
vi.mock('@/lib/supabase/server', () => ({ createServerClient }))

const production = 'https://ejoplrkrqvddiklwsfoj.supabase.co'
const ref = 'abcdefghijklmnopqrst'
const preview = `https://${ref}.supabase.co`
const productionKey = 'sb_publishable_fixture_production'
const previewKey = 'sb_publishable_fixture_preview'
const bearer = Buffer.alloc(32, 42).toString('base64url')
const owner = '00000000-0000-4000-8000-000000000051'
const opposite = '00000000-0000-4000-8000-000000000052'
const sha = 'e'.repeat(40)
const identities = [
  ['cee292e6-a611-4282-8b6d-04ae1c3f71f3', 'coach_app', 'e5b33835-4f37-46e6-96f2-397fe15c92b9'],
  ['4f54d39d-a664-4401-9440-cb3ccfb7e5c3', 'coach_admin', '5dbdf99b-90f8-457e-bbc6-a02bee8700de'],
] as const
const productionEvidence = {
  roleMatches: true, uidMatches: true, ownSentinelVisible: true,
  otherSentinelHidden: true, humanSentinelHidden: true,
}
const fetchMock = vi.fn<typeof fetch>()
const previewControl = vi.fn<() => Response>()
const previewJwt = vi.fn<() => Response>()
const productionResponse = vi.fn<() => Response>()
let keyPair: Awaited<ReturnType<typeof generateKeyPair>>
let jwk: Awaited<ReturnType<typeof exportJWK>>

function request(method = 'POST', query = '', authorized = true) {
  return new Request(`https://dashboard.example.invalid/${query}`, {
    method,
    headers: {
      'x-vercel-oidc-token': 'synthetic-runtime-marker',
      ...(authorized ? { authorization: `Bearer ${bearer}` } : {}),
    },
  })
}

function previewEnvironment() {
  vi.stubEnv('VERCEL_ENV', 'preview')
  vi.stubEnv('VERCEL_TARGET_ENV', 'preview')
  vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'phase2-a1-issuer-denial')
  vi.stubEnv('NEXT_PUBLIC_DB_SUPABASE_URL', undefined)
  vi.stubEnv('NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY', undefined)
  vi.stubEnv('PHASE2_A1_PROBE_SECRET', undefined)
}

async function signed(issuerId: string, claims: Partial<JWTPayload> = {}) {
  const identity = identities.find(([id]) => id === issuerId)
  if (!identity) throw new Error('Unplanned synthetic issuer')
  const [, role, sub] = identity
  const now = Math.floor(Date.now() / 1_000)
  const token = await new SignJWT({
    iss: `https://kms.vercel.com/${issuerId}`, aud: 'authenticated', sub, role,
    iat: now, nbf: now, exp: now + 300, ...claims,
  }).setProtectedHeader({ alg: 'ES256', kid: 'fixture-key' }).sign(keyPair.privateKey)
  return { token, keyId: 'fixture-key', algorithm: 'ES256' }
}

function isPreviewRpc(call: Parameters<typeof fetch>) {
  return String(call[0]) === `${preview}/rest/v1/rpc/phase2_a1_preview_no_rows`
}

beforeAll(async () => {
  keyPair = await generateKeyPair('ES256')
  jwk = { ...await exportJWK(keyPair.publicKey), kid: 'fixture-key', alg: 'ES256' }
})

beforeEach(() => {
  vi.resetAllMocks()
  for (const [key, value] of Object.entries({
    VERCEL: '1', VERCEL_ENV: 'production', VERCEL_TARGET_ENV: 'production', VERCEL_GIT_COMMIT_REF: 'main',
    VERCEL_PROJECT_ID: 'prj_9HfdEd9tIgsVn9DmlOd2LZ4CEpsf', VERCEL_DEPLOYMENT_ID: 'dpl_fixture',
    VERCEL_GIT_COMMIT_SHA: sha, PHASE2_A1_DENIAL_EXPECTED_GIT_SHA: sha,
    NEXT_PUBLIC_DB_SUPABASE_URL: production, NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY: productionKey,
    PHASE2_A1_PROBE_SECRET: bearer, PHASE2_A1_PREVIEW_TARGET_REF: ref,
    PHASE2_A1_PREVIEW_TARGET_URL: preview, PHASE2_A1_PREVIEW_TARGET_PUBLISHABLE_KEY: previewKey,
    PHASE2_A1_HUMAN_OWNER_ID: owner, PHASE2_A1_HUMAN_OPPOSITE_ID: opposite, PHASE2_HUMAN_PROBES_ARMED: '1',
  })) vi.stubEnv(key, value)
  vi.stubEnv('VERCEL_OIDC_TOKEN', undefined)
  vi.stubEnv('VERCEL_OIDC_TOKEN_FILE', undefined)
  createServerClient.mockReturnValue({ auth: { getUser }, rpc })
  getUser.mockResolvedValue({ data: { user: { id: owner, app_metadata: { phase2_probe_fixture: true } } }, error: null })
  rpc.mockReturnValue({ abortSignal })
  abortSignal.mockResolvedValue({ data: { roleMatches: true, uidMatches: true, ownedSentinelVisible: true }, error: null, status: 200 })
  signJWT.mockImplementation(({ issuerId }) => signed(issuerId))
  previewControl.mockImplementation(() => Response.json([]))
  previewJwt.mockImplementation(() => Response.json({ code: 'PGRST301', message: 'fixture-private-detail' }, { status: 401 }))
  productionResponse.mockImplementation(() => Response.json(productionEvidence))
  fetchMock.mockImplementation(async (url, init) => {
    const target = String(url)
    if (target.endsWith('/jwks.json') && identities.some(([id]) => target === `https://kms.vercel.com/${id}/jwks.json`)) return Response.json({ keys: [jwk] })
    if (target === `${production}/rest/v1/rpc/phase2_a1_workload_identity`) return productionResponse()
    if (target === `${production}/rest/v1/rpc/phase2_a1_human_ownership`) return Response.json({ roleMatches: true, uidMatches: true, ownedSentinelVisible: false })
    if (isPreviewRpc([url, init])) return new Headers(init?.headers).has('authorization') ? previewJwt() : previewControl()
    throw new Error('Unexpected fixture network target')
  })
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('isolated KMS signing denial', () => {
  it.each([
    ['VERCEL_TARGET_ENV', 'unrelated-custom-environment'],
    ['VERCEL_TARGET_ENV', undefined],
    ['VERCEL_GIT_COMMIT_REF', 'another-branch'],
    ['VERCEL_GIT_COMMIT_SHA', 'f'.repeat(40)],
    ['VERCEL_PROJECT_ID', 'prj_unrelated'],
    ['VERCEL_DEPLOYMENT_ID', undefined],
    ['VERCEL_OIDC_TOKEN', 'synthetic-env-fallback'],
    ['VERCEL_OIDC_TOKEN_FILE', 'synthetic-file-fallback'],
    ['PHASE2_A1_PROBE_SECRET', bearer],
    ['DB_SUPABASE_SECRET_KEY', 'synthetic-not-an-actual-key'],
  ])('refuses %s before signing or network work', async (key, value) => {
    previewEnvironment()
    vi.stubEnv(key, value)
    expect((await kmsDenial(request())).status).toBe(404)
    expect(signJWT).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('requires a native request identity', async () => {
    previewEnvironment()
    expect((await kmsDenial(new Request('https://dashboard.example.invalid/', { method: 'POST' }))).status).toBe(404)
    expect(signJWT).not.toHaveBeenCalled()
  })

  it('labels a typed KMS 403 for manual interpretation without declaring grant denial', async () => {
    previewEnvironment()
    signJWT.mockRejectedValue(new VercelKmsError({ status: 403, code: 'fixture_unclassified', message: 'fixture-private-detail' }))
    const result = await kmsDenial(request())
    const evidence = { signed: false, kmsStatus: 403, vendorForbidden: true }
    expect(result.status).toBe(202)
    expect(result.headers.get('cache-control')).toBe('no-store')
    expect(await result.json()).toEqual({ ok: false, operatorReviewRequired: true, coach_app: evidence, coach_admin: evidence })
    for (const [issuerId] of identities) expect(signJWT).toHaveBeenCalledWith({ issuerId, claims: {}, ttl: 300 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([401, 404, 503])('does not classify KMS %s as a permission-denial candidate', async (status) => {
    previewEnvironment()
    signJWT.mockRejectedValue(new VercelKmsError({ status, code: 'fixture_unclassified', message: 'fixture-private-detail' }))
    const result = await kmsDenial(request())
    expect(result.status).toBe(502)
    expect(await result.json()).toMatchObject({ ok: false, operatorReviewRequired: false, coach_app: { kmsStatus: status, vendorForbidden: false } })
  })

  it('does not classify a spoofed error or network failure', async () => {
    previewEnvironment()
    signJWT.mockRejectedValue({ status: 403, message: 'fixture-private-detail' })
    const result = await kmsDenial(request())
    expect(result.status).toBe(502)
    expect(await result.json()).toMatchObject({ ok: false, operatorReviewRequired: false, coach_app: { kmsStatus: 0 } })
  })

  it('treats unexpected issuance as a failed control and never exposes or uses tokens', async () => {
    previewEnvironment()
    const result = await kmsDenial(request())
    expect(result.status).toBe(409)
    expect(await result.json()).toMatchObject({ ok: false, coach_app: { signed: true }, coach_admin: { signed: true } })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('fresh preview JWT rejection', () => {
  it.each([
    ['PHASE2_A1_PREVIEW_TARGET_URL', production],
    ['PHASE2_A1_PREVIEW_TARGET_REF', 'ejoplrkrqvddiklwsfoj'],
    ['PHASE2_A1_PREVIEW_TARGET_URL', 'https://recipient.example.invalid'],
    ['PHASE2_A1_PREVIEW_TARGET_URL', `${preview}/`],
    ['PHASE2_A1_PREVIEW_TARGET_PUBLISHABLE_KEY', 'synthetic-not-publishable'],
  ])('refuses invalid target configuration %s before signing or fetching', async (key, value) => {
    vi.stubEnv(key, value)
    expect((await previewTrust(request())).status).toBe(404)
    expect(signJWT).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(['ejoplrkrqvddiklwsfoj', 'hwgfajpdicynvxqpbszk'])(
    'refuses a canonical current or retired protected project as the purported preview',
    async (protectedRef) => {
      vi.stubEnv('PHASE2_A1_PREVIEW_TARGET_REF', protectedRef)
      vi.stubEnv('PHASE2_A1_PREVIEW_TARGET_URL', `https://${protectedRef}.supabase.co`)
      expect((await previewTrust(request())).status).toBe(404)
      expect(signJWT).not.toHaveBeenCalled()
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it('does not admit missing bearer or caller-selected target', async () => {
    expect((await previewTrust(request('POST', '', false))).status).toBe(401)
    expect((await previewTrust(request('POST', '?synthetic=1'))).status).toBe(400)
    expect(signJWT).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('proves the public no-row control first and then submits the same verified production JWT', async () => {
    const result = await previewTrust(request())
    expect(result.status).toBe(200)
    expect(await result.json()).toEqual({
      ok: true, previewControlStatus: 200, previewNoRows: true,
      coach_app: { jwtVerified: true, productionControlPassed: true, productionStatus: 200, previewStatus: 401, previewJwtRejected: true },
      coach_admin: { jwtVerified: true, productionControlPassed: true, productionStatus: 200, previewStatus: 401, previewJwtRejected: true },
    })
    const [controlUrl, controlOptions] = fetchMock.mock.calls[0]
    expect(isPreviewRpc([controlUrl, controlOptions])).toBe(true)
    expect(new Headers(controlOptions?.headers).get('apikey')).toBe(previewKey)
    expect(new Headers(controlOptions?.headers).has('authorization')).toBe(false)
    const productionAuth = fetchMock.mock.calls
      .filter(([url]) => String(url) === `${production}/rest/v1/rpc/phase2_a1_workload_identity`)
      .map(([, init]) => new Headers(init?.headers).get('authorization'))
    const previewAuth = fetchMock.mock.calls.slice(1).filter(isPreviewRpc)
      .map(([, init]) => new Headers(init?.headers).get('authorization'))
    expect(new Set(productionAuth)).toEqual(new Set(previewAuth))
    for (const [, init] of fetchMock.mock.calls.filter(isPreviewRpc)) {
      expect(init).toMatchObject({ method: 'POST', body: '{}', cache: 'no-store', redirect: 'error' })
      expect(init?.signal).toBeInstanceOf(AbortSignal)
    }
  })

  it.each([
    [401, { code: 'PGRST302' }],
    [401, { message: 'fixture non-JWT failure' }],
    [403, { code: 'PGRST301' }],
    [404, { code: 'PGRST202' }],
    [200, []],
  ])('rejects non-evidence from the fresh preview', async (status, body) => {
    previewJwt.mockImplementation(() => Response.json(body, { status }))
    const result = await previewTrust(request())
    expect(result.status).toBe(502)
    expect(await result.json()).toMatchObject({ ok: false, coach_app: { previewStatus: status, previewJwtRejected: false } })
  })

  it('recognizes the documented JWT claims rejection code', async () => {
    previewJwt.mockImplementation(() => Response.json({ code: 'PGRST303' }, { status: 401 }))
    const result = await previewTrust(request())
    expect(result.status).toBe(200)
    expect((await result.json()).ok).toBe(true)
  })

  it('never forwards a workload token if public-key/routing control is unsuccessful', async () => {
    previewControl.mockImplementation(() => Response.json({ wrong: true }))
    const result = await previewTrust(request())
    expect(result.status).toBe(502)
    expect(signJWT).not.toHaveBeenCalled()
    expect(previewJwt).not.toHaveBeenCalled()
  })

  it('never forwards a workload token if its production control or signature fails', async () => {
    productionResponse.mockImplementation(() => Response.json({ ...productionEvidence, ownSentinelVisible: false }))
    signJWT.mockImplementation(({ issuerId }) => signed(issuerId, issuerId === identities[0][0] ? { aud: 'synthetic-wrong' } : {}))
    const result = await previewTrust(request())
    expect(result.status).toBe(502)
    expect(await result.json()).toMatchObject({
      coach_app: { jwtVerified: false, previewStatus: 0 },
      coach_admin: { jwtVerified: true, productionControlPassed: false, previewStatus: 0 },
    })
    expect(previewJwt).not.toHaveBeenCalled()
  })
})

describe('verified human and workload ownership controls', () => {
  it.each([[owner, true], [opposite, false]] as const)(
    'allows the marked disposable cookie session by navigation without a bearer',
    async (id, visible) => {
      vi.stubEnv('PHASE2_A1_PROBE_SECRET', undefined)
      getUser.mockResolvedValue({ data: { user: { id, app_metadata: { phase2_probe_fixture: true } } }, error: null })
      abortSignal.mockResolvedValue({
        data: { roleMatches: true, uidMatches: true, ownedSentinelVisible: visible },
        error: null,
        status: 200,
      })

      const result = await humanSession(request('GET', '', false))

      expect(result.status).toBe(200)
      expect(result.headers.get('cache-control')).toBe('no-store')
      expect(await result.json()).toEqual({ ok: true, verifiedHuman: true, ownerControl: visible, roleMatches: true, uidMatches: true, ownedSentinelVisible: visible })
      expect(getUser).toHaveBeenCalledOnce()
      expect(rpc).toHaveBeenCalledExactlyOnceWith('phase2_a1_human_ownership')
      expect(abortSignal).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal))
      expect(signJWT).not.toHaveBeenCalled()
    },
  )

  it.each([
    null,
    { id: '00000000-0000-4000-8000-000000000053', app_metadata: { phase2_probe_fixture: true } },
    { id: owner, user_metadata: { phase2_probe_fixture: true } },
    { id: owner, app_metadata: { phase2_a1_fixture: true } },
    { id: owner, app_metadata: { phase2_probe_fixture: 'true' } },
  ])('refuses anonymous, unapproved or improperly marked sessions before the RPC', async (user) => {
    getUser.mockResolvedValue({ data: { user }, error: null })
    const result = await humanSession(request('GET', '', false))
    expect(result.status).toBe(404)
    expect(result.headers.get('cache-control')).toBe('no-store')
    expect(await result.json()).toEqual({ ok: false })
    expect(rpc).not.toHaveBeenCalled()
    expect(signJWT).not.toHaveBeenCalled()
  })

  it.each([
    new AuthSessionMissingError(),
    new AuthApiError('fixture-private-service-error', 503, 'fixture_error'),
  ])('keeps auth rejection details private', async (error) => {
    getUser.mockResolvedValue({ data: { user: null }, error })
    const result = await humanSession(request('GET', '', false))
    expect(result.status).toBe(404)
    expect(await result.json()).toEqual({ ok: false })
    expect(rpc).not.toHaveBeenCalled()
  })

  it.each([
    ['PHASE2_HUMAN_PROBES_ARMED', undefined],
    ['PHASE2_HUMAN_PROBES_ARMED', 'true'],
    ['PHASE2_A1_HUMAN_OWNER_ID', opposite],
    ['PHASE2_A1_HUMAN_OPPOSITE_ID', '74b32e89-13ca-4b8e-9bc4-b2642739e742'],
    ['VERCEL_ENV', 'preview'],
    ['VERCEL_GIT_COMMIT_REF', 'ordinary-branch'],
    ['VERCEL_PROJECT_ID', 'prj_unreviewed'],
    ['NEXT_PUBLIC_DB_SUPABASE_URL', 'https://unreviewed.example.invalid'],
  ])('refuses when the human probe gate is absent or wrong (%s=%s)', async (name, value) => {
    vi.stubEnv(name!, value)
    const result = await humanSession(request('GET', '', false))
    expect(result.status).toBe(404)
    expect(await result.json()).toEqual({ ok: false })
    expect(getUser).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
  })

  it('refuses HEAD, query strings and body headers before session lookup', async () => {
    const unexpectedBody = request('GET', '', false)
    unexpectedBody.headers.set('content-length', '1')
    for (const probe of [request('HEAD', '', false), request('GET', '?fixture=1', false), unexpectedBody]) {
      expect((await humanSession(probe)).status).toBe(404)
    }
    expect(getUser).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
  })

  it('refuses an RPC result containing extra fields without reflecting them', async () => {
    abortSignal.mockResolvedValue({
      data: { roleMatches: true, uidMatches: true, ownedSentinelVisible: true, extra: 'fixture-private-field' },
      error: null,
      status: 200,
    })
    const result = await humanSession(request('GET', '', false))
    expect(result.status).toBe(502)
    expect(await result.json()).toEqual({ ok: false })
  })

  it('fails an admitted owner result without positive ownership', async () => {
    abortSignal.mockResolvedValue({ data: { roleMatches: true, uidMatches: true, ownedSentinelVisible: false }, error: null, status: 200 })
    const result = await humanSession(request('GET', '', false))
    expect(result.status).toBe(502)
    expect(await result.json()).toMatchObject({ ok: false, verifiedHuman: true, ownerControl: true, ownedSentinelVisible: false })
  })

  it('requires a bearer for workloads and checks both scoped identities against the same fixture RPC', async () => {
    expect((await humanWorkloads(request('POST', '', false))).status).toBe(401)
    expect(signJWT).not.toHaveBeenCalled()
    const result = await humanWorkloads(request())
    expect(result.status).toBe(200)
    const workload = { jwtVerified: true, rpcStatus: 200, roleMatches: true, uidMatches: true, ownedSentinelVisible: false }
    expect(await result.json()).toEqual({ ok: true, coach_app: workload, coach_admin: workload })
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/rpc/phase2_a1_human_ownership'))).toHaveLength(2)
    expect(createServerClient).not.toHaveBeenCalled()
  })
})
