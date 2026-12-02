import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from './route'

const signJWT = vi.hoisted(() => vi.fn())
vi.mock('@vercel/kms', () => ({ signJWT }))

const productionUrl = 'https://ejoplrkrqvddiklwsfoj.supabase.co'
const projectId = 'prj_9HfdEd9tIgsVn9DmlOd2LZ4CEpsf'
const issuerIds = {
  coach_app: 'cee292e6-a611-4282-8b6d-04ae1c3f71f3',
  coach_admin: '4f54d39d-a664-4401-9440-cb3ccfb7e5c3',
} as const
const subjects = {
  coach_app: 'e5b33835-4f37-46e6-96f2-397fe15c92b9',
  coach_admin: '5dbdf99b-90f8-457e-bbc6-a02bee8700de',
} as const
const issuerUrl = (id: string) => `https://kms.vercel.com/${id}`
const rpcUrl = `${productionUrl}/rest/v1/rpc/phase2_a1_workload_identity`
const fixtureBearer = Buffer.alloc(32, 42).toString('base64url')
const fixturePublishableKey = 'sb_publishable_synthetic_a1'
const fixtureTime = 1760000000
type Role = keyof typeof issuerIds
type KeyPair = Awaited<ReturnType<typeof generateKeyPair>>
const keys = new Map<Role, { keyPair: KeyPair; jwk: Awaited<ReturnType<typeof exportJWK>>; kid: string }>()

const checked = {
  roleMatches: true,
  uidMatches: true,
  ownSentinelVisible: true,
  otherSentinelHidden: true,
  humanSentinelHidden: true,
}
const roleEvidence = {
  signed: true,
  jwtVerified: true,
  lifetimeSeconds: 300,
  rpcStatus: 200,
  rpcChecksValid: true,
  ...checked,
}

const fetchMock = vi.fn<typeof fetch>()
const rpcResponse = vi.fn<() => Response>()

function request({ authorization = `Bearer ${fixtureBearer}`, query = '', body, headers }: {
  authorization?: string
  query?: string
  body?: string
  headers?: Record<string, string>
} = {}) {
  return new Request(`https://dashboard.example.invalid/api/internal/phase2/scoped-role-probe${query}`, {
    method: 'POST',
    headers: { ...headers, ...(authorization ? { authorization } : {}) },
    body,
  })
}

async function signedFixture(
  role: Role,
  overrides: Partial<JWTPayload> = {},
  { headerKid = keys.get(role)!.kid, signingRole = role, returnedKeyId = keys.get(role)!.kid }: {
    headerKid?: string | null
    signingRole?: Role
    returnedKeyId?: string
  } = {},
) {
  const claims = {
    iss: issuerUrl(issuerIds[role]),
    aud: 'authenticated',
    sub: subjects[role],
    role,
    iat: fixtureTime - 1,
    nbf: fixtureTime - 1,
    exp: fixtureTime + 299,
    ...overrides,
  }
  const token = await new SignJWT(claims)
    .setProtectedHeader({ alg: 'ES256', ...(headerKid === null ? {} : { kid: headerKid }) })
    .sign(keys.get(signingRole)!.keyPair.privateKey)
  return { token, algorithm: 'ES256', keyId: returnedKeyId }
}

function mockSignedApp(result: Promise<Awaited<ReturnType<typeof signedFixture>>>) {
  signJWT.mockImplementation(({ issuerId }: { issuerId: string }) =>
    issuerId === issuerIds.coach_app ? result : signedFixture('coach_admin'),
  )
}

function rpcCalls() {
  return fetchMock.mock.calls.filter(([url]) => String(url) === rpcUrl)
}

beforeAll(async () => {
  for (const role of Object.keys(issuerIds) as Role[]) {
    const keyPair = await generateKeyPair('ES256')
    const kid = `fixture-${role}-kid`
    const jwk = { ...await exportJWK(keyPair.publicKey), kid, alg: 'ES256', use: 'sig' }
    keys.set(role, { keyPair, jwk, kid })
  }
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(fixtureTime * 1000)
  vi.resetAllMocks()
  vi.stubEnv('VERCEL', '1')
  vi.stubEnv('VERCEL_ENV', 'production')
  vi.stubEnv('VERCEL_TARGET_ENV', 'production')
  vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'main')
  vi.stubEnv('VERCEL_PROJECT_ID', projectId)
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_syntheticA1')
  vi.stubEnv('NEXT_PUBLIC_DB_SUPABASE_URL', productionUrl)
  vi.stubEnv('NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY', fixturePublishableKey)
  vi.stubEnv('PHASE2_A1_PROBE_SECRET', fixtureBearer)
  signJWT.mockImplementation(({ issuerId }: { issuerId: string }) => {
    const role = (Object.keys(issuerIds) as Role[]).find((item) => issuerIds[item] === issuerId)
    if (!role) throw new Error('Unexpected signing issuer')
    return signedFixture(role)
  })
  rpcResponse.mockImplementation(() => Response.json(checked))
  fetchMock.mockImplementation(async (url) => {
    const target = String(url)
    if (target === rpcUrl) return rpcResponse()
    const role = (Object.keys(issuerIds) as Role[]).find((item) => `${issuerUrl(issuerIds[item])}/jwks.json` === target)
    if (!role) throw new Error('Unexpected synthetic fetch target')
    return Response.json({ keys: [keys.get(role)!.jwk] })
  })
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('production workload identity evidence route', () => {
  it.each([
    ['VERCEL', undefined],
    ['VERCEL_ENV', 'preview'],
    ['VERCEL_ENV', 'development'],
    ['VERCEL_TARGET_ENV', 'synthetic-custom-environment'],
    ['VERCEL_TARGET_ENV', undefined],
    ['VERCEL_GIT_COMMIT_REF', 'ordinary-preview'],
    ['VERCEL_PROJECT_ID', 'prj_fixtureUnrelated'],
    ['VERCEL_DEPLOYMENT_ID', undefined],
    ['NEXT_PUBLIC_DB_SUPABASE_URL', 'https://other-project.example.invalid'],
    ['NEXT_PUBLIC_DB_SUPABASE_URL', 'http://ejoplrkrqvddiklwsfoj.supabase.co'],
    ['NEXT_PUBLIC_DB_SUPABASE_URL', `${productionUrl}/`],
    ['NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY', 'synthetic-legacy-or-secret'],
  ])('disables the route before signing or fetching when %s is %s', async (name, value) => {
    vi.stubEnv(name, value)
    const response = await POST(request())

    expect(response.status).toBe(404)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ ok: false })
    expect(signJWT).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(['', 'Bearer invalid', `Bearer ${Buffer.alloc(32, 21).toString('base64url')}`])(
    'refuses omitted or wrong bearer without any dependency calls',
    async (authorization) => {
      const response = await POST(request({ authorization }))

      expect(response.status).toBe(401)
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(await response.json()).toEqual({ ok: false })
      expect(signJWT).not.toHaveBeenCalled()
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it.each([undefined, 'fixture-short'])('refuses a weak or unset configured probe secret', async (secret) => {
    vi.stubEnv('PHASE2_A1_PROBE_SECRET', secret)
    const response = await POST(request({ authorization: 'Bearer fixture-short' }))

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ ok: false })
    expect(signJWT).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('requires the prefixed production database settings even if the earlier settings exist', async () => {
    vi.stubEnv('NEXT_PUBLIC_DB_SUPABASE_URL', undefined)
    vi.stubEnv('NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY', undefined)
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', productionUrl)
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', fixturePublishableKey)

    const response = await POST(request())

    expect(response.status).toBe(404)
    expect(signJWT).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses query parameters even when the bearer is valid', async () => {
    const response = await POST(request({ query: '?unused=fixture' }))

    expect(response.status).toBe(400)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ ok: false })
    expect(signJWT).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('uses only the fixed identities, verifies both signatures, and returns scalar evidence', async () => {
    const response = await POST(request({ body: JSON.stringify({ role: 'fixture-ignored', issuerId: 'fixture-ignored' }) }))

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ ok: true, coach_app: roleEvidence, coach_admin: roleEvidence })
    expect(signJWT).toHaveBeenCalledTimes(2)
    expect(rpcCalls()).toHaveLength(2)
    for (const role of Object.keys(issuerIds) as Role[]) {
      expect(signJWT).toHaveBeenCalledWith({ issuerId: issuerIds[role], claims: {}, ttl: 300 })
      expect(fetchMock).toHaveBeenCalledWith(`${issuerUrl(issuerIds[role])}/jwks.json`, expect.objectContaining({
        method: 'GET',
        redirect: 'manual',
      }))
    }

    for (const [, options] of rpcCalls()) {
      expect(options).toMatchObject({ method: 'POST', redirect: 'error', body: '{}', cache: 'no-store' })
      expect(options?.signal).toBeInstanceOf(AbortSignal)
      expect(new Headers(options?.headers).get('apikey')).toBe(fixturePublishableKey)
      expect(new Headers(options?.headers).get('content-type')).toBe('application/json')
    }
    const results = await Promise.all(signJWT.mock.results.map(({ value }) => value)) as Awaited<ReturnType<typeof signedFixture>>[]
    const authorizations = rpcCalls().map(([, options]) => new Headers(options?.headers).get('authorization'))
    expect(new Set(authorizations)).toEqual(new Set(results.map(({ token }) => `Bearer ${token}`)))
  })

  it('confirms both expected public key IDs after signature verification', async () => {
    const response = await POST(request({ headers: {
      'x-phase2-app-expected-kid': keys.get('coach_app')!.kid,
      'x-phase2-admin-expected-kid': keys.get('coach_admin')!.kid,
    } }))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      ok: true,
      coach_app: { ...roleEvidence, expectedSigningKeyMatches: true },
      coach_admin: { ...roleEvidence, expectedSigningKeyMatches: true },
    })
    expect(rpcCalls()).toHaveLength(2)
  })

  it.each(['coach_app', 'coach_admin'] as const)('skips the fixture read for an unexpected %s key', async (mismatch) => {
    const sibling = mismatch === 'coach_app' ? 'coach_admin' : 'coach_app'
    const response = await POST(request({ headers: {
      'x-phase2-app-expected-kid': mismatch === 'coach_app' ? 'fixture-previous-key' : keys.get('coach_app')!.kid,
      'x-phase2-admin-expected-kid': mismatch === 'coach_admin' ? 'fixture-previous-key' : keys.get('coach_admin')!.kid,
    } }))

    expect(response.status).toBe(502)
    expect(await response.json()).toMatchObject({
      ok: false,
      [mismatch]: { jwtVerified: true, expectedSigningKeyMatches: false, rpcStatus: 0, rpcChecksValid: false },
      [sibling]: { ...roleEvidence, expectedSigningKeyMatches: true },
    })
    expect(rpcCalls()).toHaveLength(1)
  })

  it('does not count an expected SDK key as matched when the signature is invalid', async () => {
    mockSignedApp(signedFixture('coach_app', {}, { signingRole: 'coach_admin' }))
    const response = await POST(request({ headers: {
      'x-phase2-app-expected-kid': keys.get('coach_app')!.kid,
      'x-phase2-admin-expected-kid': keys.get('coach_admin')!.kid,
    } }))

    expect(response.status).toBe(502)
    expect(await response.json()).toMatchObject({
      ok: false,
      coach_app: { jwtVerified: false, expectedSigningKeyMatches: false, rpcStatus: 0 },
      coach_admin: { ...roleEvidence, expectedSigningKeyMatches: true },
    })
    expect(rpcCalls()).toHaveLength(1)
  })

  it.each([
    [undefined, 'fixture-admin-key'],
    ['fixture-app-key', undefined],
    ['', 'fixture-admin-key'],
    ['fixture app key', 'fixture-admin-key'],
    ['fixture-app-key', 'x'.repeat(129)],
  ])('rejects incomplete or malformed key expectations before signing (%#)', async (appKey, adminKey) => {
    const headers: Record<string, string> = {}
    if (appKey !== undefined) headers['x-phase2-app-expected-kid'] = appKey
    if (adminKey !== undefined) headers['x-phase2-admin-expected-kid'] = adminKey

    const response = await POST(request({ headers }))

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ ok: false })
    expect(signJWT).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    ['wrong issuer', { iss: 'https://fixture.example.invalid' }],
    ['wrong subject', { sub: subjects.coach_admin }],
    ['wrong role', { role: 'coach_admin' }],
    ['wrong audience', { aud: 'other' }],
    ['extra audience', { aud: ['authenticated', 'other'] }],
    ['expired at the current instant', { exp: fixtureTime }],
    ['not valid yet', { nbf: fixtureTime + 1 }],
    ['issued in the future', { iat: fixtureTime + 1 }],
    ['elapsed time over 300 seconds', { exp: fixtureTime + 300 }],
    ['zero lifetime', { iat: fixtureTime + 1, exp: fixtureTime + 1 }],
    ['missing elapsed-time start', { iat: undefined, nbf: undefined }],
    ['missing expiration', { exp: undefined }],
  ] satisfies Array<[string, Partial<JWTPayload>]>)('keeps a signed token with %s from the Data API', async (_case, overrides) => {
    mockSignedApp(signedFixture('coach_app', overrides))

    const response = await POST(request())

    expect(response.status).toBe(502)
    expect(await response.json()).toMatchObject({
      ok: false,
      coach_app: { signed: true, jwtVerified: false, lifetimeSeconds: 0, rpcStatus: 0 },
      coach_admin: roleEvidence,
    })
    expect(rpcCalls()).toHaveLength(1)
  })

  it.each([
    ['missing protected kid', { headerKid: null }],
    ['SDK key id mismatch', { returnedKeyId: 'fixture-unrelated-key' }],
    ['signature by the other issuer key', { signingRole: 'coach_admin' }],
  ] as const)('keeps a token with %s from the Data API', async (_case, options) => {
    mockSignedApp(signedFixture('coach_app', {}, options))

    const response = await POST(request())

    expect(response.status).toBe(502)
    expect(await response.json()).toMatchObject({
      ok: false,
      coach_app: { jwtVerified: false, rpcStatus: 0 },
    })
    expect(rpcCalls()).toHaveLength(1)
  })

  it('uses nbf for lifetime only if iat is absent', async () => {
    mockSignedApp(signedFixture('coach_app', { iat: undefined, nbf: fixtureTime, exp: fixtureTime + 150 }))

    const response = await POST(request())

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true, coach_app: { ...roleEvidence, lifetimeSeconds: 150 } })
  })

  it.each([
    ['a false sentinel check', () => Response.json({ ...checked, humanSentinelHidden: false }), 200, true],
    ['extra fields', () => Response.json({ ...checked, extra: 'fixture-private-data' }), 200, false],
    ['a string instead of a boolean', () => Response.json({ ...checked, uidMatches: 'true' }), 200, false],
    ['a row-set wrapper', () => Response.json([checked]), 200, false],
    ['an oversized body', () => new Response(' '.repeat(1_025) + JSON.stringify(checked)), 200, false],
    ['an unexpected status', () => Response.json(checked, { status: 201 }), 201, false],
    ['an HTTP redirect', () => new Response(null, { status: 307, headers: { location: 'https://fixture-other.example.invalid' } }), 307, false],
    ['an upstream SQL error body', () => Response.json({ error: 'fixture-private-data' }, { status: 403 }), 403, false],
  ] as const)('fails closed and keeps fixed evidence for %s', async (_case, result, status, valid) => {
    rpcResponse.mockImplementation(result)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const response = await POST(request())
    const output = await response.text()

    expect(response.status).toBe(502)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(JSON.parse(output)).toMatchObject({
      ok: false,
      coach_app: { jwtVerified: true, rpcStatus: status, rpcChecksValid: valid, humanSentinelHidden: false },
      coach_admin: { jwtVerified: true, rpcStatus: status, rpcChecksValid: valid, humanSentinelHidden: false },
    })
    expect(output).not.toContain('fixture-private-data')
    expect(log).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  it('fails verification when the pinned JWKS endpoint redirects', async () => {
    fetchMock.mockResolvedValue(new Response(null, {
      status: 307,
      headers: { location: 'https://fixture-other.example.invalid' },
    }))

    const response = await POST(request())

    expect(response.status).toBe(502)
    expect(await response.json()).toMatchObject({
      ok: false,
      coach_app: { signed: true, jwtVerified: false, rpcStatus: 0 },
      coach_admin: { signed: true, jwtVerified: false, rpcStatus: 0 },
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(rpcCalls()).toHaveLength(0)
  })

  it('stops awaiting slow KMS calls and never sends a late result', async () => {
    vi.useRealTimers()
    vi.useFakeTimers()
    vi.setSystemTime(fixtureTime * 1_000)
    const lateFixture = await signedFixture('coach_app')
    let resolveLate: (value: typeof lateFixture) => void = () => {}
    const late = new Promise<typeof lateFixture>((resolve) => { resolveLate = resolve })
    signJWT.mockImplementation(() => late)

    const pending = POST(request())
    await vi.advanceTimersByTimeAsync(4_000)
    const response = await pending
    resolveLate(lateFixture)
    await vi.advanceTimersByTimeAsync(1)

    expect(response.status).toBe(502)
    expect(await response.json()).toMatchObject({
      ok: false,
      coach_app: { signed: false, jwtVerified: false, rpcStatus: 0 },
      coach_admin: { signed: false, jwtVerified: false, rpcStatus: 0 },
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sanitizes a failed KMS call and makes no JWKS or RPC request for it', async () => {
    signJWT.mockRejectedValue(new Error('fixture-private-sdk-error'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const response = await POST(request())
    const output = await response.text()

    expect(response.status).toBe(502)
    expect(JSON.parse(output)).toMatchObject({
      ok: false,
      coach_app: { signed: false, jwtVerified: false, rpcStatus: 0 },
      coach_admin: { signed: false, jwtVerified: false, rpcStatus: 0 },
    })
    expect(output).not.toContain('fixture-private-sdk-error')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })
})
