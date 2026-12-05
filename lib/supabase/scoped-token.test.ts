import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { issuers } from '@/deploy/db-roles/vault-readers.json'

const signJWT = vi.hoisted(() => vi.fn())
vi.mock('@vercel/kms', () => ({ signJWT }))
vi.mock('server-only', () => ({}))

const issuerIds = {
  coach_app: 'cee292e6-a611-4282-8b6d-04ae1c3f71f3',
  coach_admin: '4f54d39d-a664-4401-9440-cb3ccfb7e5c3',
  coach_ingress: 'c053a77e-5841-462f-bf1d-35c63d440b3e',
  coach_student: issuers.coach_student.id,
}
const subjects = {
  coach_app: 'e5b33835-4f37-46e6-96f2-397fe15c92b9',
  coach_admin: '5dbdf99b-90f8-457e-bbc6-a02bee8700de',
  coach_ingress: 'bd6b2755-98b8-42e3-aba8-ada6f16ac234',
  coach_student: issuers.coach_student.subject,
}
type Role = keyof typeof issuerIds
const fixtureUrl = 'https://ejoplrkrqvddiklwsfoj.supabase.co'
const publishableKey = 'sb_publishable_fixture'
const issuerUrl = (role: Role) => `https://kms.vercel.com/${issuerIds[role]}`
const fetchFixture = vi.fn<typeof fetch>()
let keys: Awaited<ReturnType<typeof generateKeyPair>>
let jwk: Awaited<ReturnType<typeof exportJWK>>

async function signed(role: Role, overrides: JWTPayload = {}, headerKey = 'fixture-key') {
  const now = Math.floor(Date.now() / 1_000)
  const token = await new SignJWT({
    iss: issuerUrl(role), aud: 'authenticated', sub: subjects[role], role,
    iat: now, exp: now + 300, ...overrides,
  }).setProtectedHeader({ alg: 'ES256', kid: headerKey }).sign(keys.privateKey)
  return { token, keyId: 'fixture-key', algorithm: 'ES256' }
}

beforeAll(async () => {
  keys = await generateKeyPair('ES256')
  jwk = { ...await exportJWK(keys.publicKey), kid: 'fixture-key', alg: 'ES256' }
})

beforeEach(() => {
  vi.resetModules()
  signJWT.mockReset()
  fetchFixture.mockReset()
  fetchFixture.mockImplementation(async (input) => {
    const url = new URL(String(input))
    if (Object.keys(issuerIds).some((role) => url.href === `${issuerUrl(role as Role)}/jwks.json`)) {
      return Response.json({ keys: [jwk] })
    }
    if (url.origin === fixtureUrl && url.pathname === '/rest/v1/competitors') {
      return Response.json([])
    }
    throw new Error('Unexpected fixture request')
  })
  vi.stubGlobal('fetch', fetchFixture)
  vi.stubEnv('VERCEL_ENV', 'production')
  vi.stubEnv('NEXT_PUBLIC_DB_SUPABASE_URL', fixtureUrl)
  vi.stubEnv('NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY', publishableKey)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('scoped workload identity', () => {
  it.each(['preview', 'development', ''])('rejects %j before signing or fetching', async (env) => {
    vi.stubEnv('VERCEL_ENV', env)
    const { getScopedRoleToken, ScopedIdentityUnavailableError } = await import('./scoped-token')
    await expect(getScopedRoleToken('coach_app')).rejects.toBeInstanceOf(ScopedIdentityUnavailableError)
    expect(signJWT).not.toHaveBeenCalled()
    expect(fetchFixture).not.toHaveBeenCalled()
  })

  it.each(['service_role', 'constructor'])('rejects an unsupported role %j, including inherited properties', async (role) => {
    const { getScopedRoleToken, ScopedIdentityUnavailableError } = await import('./scoped-token')
    await expect(getScopedRoleToken(role as Role)).rejects.toBeInstanceOf(ScopedIdentityUnavailableError)
    expect(signJWT).not.toHaveBeenCalled()
  })

  it.each([
    ['issuer', { iss: 'https://wrong.example' }],
    ['subject', { sub: subjects.coach_admin }],
    ['role', { role: 'coach_admin' }],
    ['audience', { aud: 'wrong-audience' }],
    ['audience array', { aud: ['authenticated', 'unexpected'] }],
    ['missing time claims', { iat: undefined }],
    ['future start', { iat: 4_000_000_000 }],
    ['expired', { exp: 1 }],
    ['more than 300 seconds', { iat: 1 }],
  ])('rejects an otherwise signed JWT with invalid %s', async (_, claims) => {
    signJWT.mockResolvedValue(await signed('coach_app', claims))
    const { getScopedRoleToken, ScopedIdentityUnavailableError } = await import('./scoped-token')
    await expect(getScopedRoleToken('coach_app')).rejects.toBeInstanceOf(ScopedIdentityUnavailableError)
  })

  it('accepts a valid nbf when iat is absent', async () => {
    const token = await signed('coach_app', { iat: undefined, nbf: Math.floor(Date.now() / 1_000) })
    signJWT.mockResolvedValue(token)
    const { getScopedRoleToken } = await import('./scoped-token')
    await expect(getScopedRoleToken('coach_app')).resolves.toBe(token.token)
  })

  it('rejects malformed tokens, unexpected signing metadata, and a mismatched JWT key', async () => {
    const token = await signed('coach_app')
    const wrongAlgorithm = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256', kid: 'fixture-key' })
      .sign(new Uint8Array(32))
    signJWT.mockResolvedValueOnce({ ...token, token: 'invalid' })
      .mockResolvedValueOnce({ ...token, algorithm: 'RS256' })
      .mockResolvedValueOnce(await signed('coach_app', {}, 'other-key'))
      .mockResolvedValueOnce({ ...token, token: wrongAlgorithm })
    const { getScopedRoleToken, ScopedIdentityUnavailableError } = await import('./scoped-token')
    for (let attempt = 0; attempt < 4; attempt++) {
      await expect(getScopedRoleToken('coach_app')).rejects.toBeInstanceOf(ScopedIdentityUnavailableError)
    }
    expect(fetchFixture).not.toHaveBeenCalled()
  })

  it('coalesces concurrent mints by role and caches separately', async () => {
    const app = await signed('coach_app')
    const admin = await signed('coach_admin')
    signJWT.mockImplementation(async ({ issuerId }) => issuerId === issuerIds.coach_app ? app : admin)
    const { getScopedRoleToken } = await import('./scoped-token')
    await expect(Promise.all([
      getScopedRoleToken('coach_app'), getScopedRoleToken('coach_admin'),
      getScopedRoleToken('coach_app'), getScopedRoleToken('coach_admin'),
    ])).resolves.toEqual([app.token, admin.token, app.token, admin.token])
    expect(signJWT.mock.calls).toEqual([
      [{ issuerId: issuerIds.coach_app, claims: {}, ttl: 300 }],
      [{ issuerId: issuerIds.coach_admin, claims: {}, ttl: 300 }],
    ])
    await expect(getScopedRoleToken('coach_admin')).resolves.toBe(admin.token)
    await expect(getScopedRoleToken('coach_app')).resolves.toBe(app.token)
    expect(signJWT).toHaveBeenCalledTimes(2)
  })

  it('uses the separate ingress issuer and rejects an application workload token there', async () => {
    const ingress = await signed('coach_ingress')
    signJWT.mockResolvedValueOnce(await signed('coach_app')).mockResolvedValueOnce(ingress)
    const { getScopedRoleToken, ScopedIdentityUnavailableError } = await import('./scoped-token')

    await expect(getScopedRoleToken('coach_ingress')).rejects.toBeInstanceOf(ScopedIdentityUnavailableError)
    await expect(getScopedRoleToken('coach_ingress')).resolves.toBe(ingress.token)
    expect(signJWT).toHaveBeenCalledTimes(2)
    expect(signJWT).toHaveBeenLastCalledWith({ issuerId: issuerIds.coach_ingress, claims: {}, ttl: 300 })
  })

  it('accepts only the pinned student issuer and subject for the student workload token', async () => {
    const student = await signed('coach_student')
    const app = await signed('coach_app')
    signJWT.mockResolvedValueOnce(app)
      .mockResolvedValueOnce(await signed('coach_student', { sub: subjects.coach_app }))
      .mockResolvedValueOnce(student)
    const { getScopedRoleToken, ScopedIdentityUnavailableError } = await import('./scoped-token')

    await expect(getScopedRoleToken('coach_student')).rejects.toBeInstanceOf(ScopedIdentityUnavailableError)
    await expect(getScopedRoleToken('coach_student')).rejects.toBeInstanceOf(ScopedIdentityUnavailableError)
    await expect(getScopedRoleToken('coach_student')).resolves.toBe(student.token)
    expect(signJWT).toHaveBeenCalledTimes(3)
    expect(signJWT).toHaveBeenLastCalledWith({ issuerId: issuerIds.coach_student, claims: {}, ttl: 300 })
  })

  it('refreshes in the final minute, rejects a failed refresh, and retries on the next call', async () => {
    const token = await signed('coach_app')
    signJWT.mockResolvedValueOnce(token).mockRejectedValueOnce(new Error('private signer detail'))
    const { getScopedRoleToken, ScopedIdentityUnavailableError } = await import('./scoped-token')
    await expect(getScopedRoleToken('coach_app')).resolves.toBe(token.token)
    vi.useFakeTimers()
    vi.setSystemTime(Date.now() + 241_000)
    const retry = await signed('coach_app')
    signJWT.mockResolvedValueOnce(retry)
    await expect(getScopedRoleToken('coach_app')).rejects.toBeInstanceOf(ScopedIdentityUnavailableError)
    await expect(getScopedRoleToken('coach_app')).resolves.toBe(retry.token)
    expect(signJWT).toHaveBeenCalledTimes(3)
  })

  it('bounds a stuck signer and redacts signer failures', async () => {
    vi.useFakeTimers()
    signJWT.mockImplementationOnce(() => new Promise(() => {})).mockRejectedValueOnce(new Error('private signer detail'))
    const { getScopedRoleToken, ScopedIdentityUnavailableError } = await import('./scoped-token')
    const failure = expect(getScopedRoleToken('coach_app')).rejects.toBeInstanceOf(ScopedIdentityUnavailableError)
    await vi.advanceTimersByTimeAsync(4_000)
    await failure
    await expect(getScopedRoleToken('coach_app')).rejects.toThrow('Scoped database identity unavailable')
    expect(fetchFixture).not.toHaveBeenCalled()
  })
})

describe('scoped Supabase client', () => {
  it('sends the verified scoped bearer and publishable API key without cookies', async () => {
    const app = await signed('coach_app')
    signJWT.mockResolvedValue(app)
    const { createScopedServerClient } = await import('./scoped-server')
    const database = await createScopedServerClient('coach_app')
    await expect(database.from('competitors').select('id')).resolves.toMatchObject({ data: [], error: null })
    const request = fetchFixture.mock.calls.find(([input]) => String(input).startsWith(fixtureUrl))
    const headers = new Headers(request?.[1]?.headers)
    expect(headers.get('authorization')).toBe(`Bearer ${app.token}`)
    expect(headers.get('apikey')).toBe(publishableKey)
    expect(headers.has('cookie')).toBe(false)
    expect(request?.[1]).toMatchObject({ cache: 'no-store', redirect: 'error' })
  })

  it('fails before any database request when the identity is unavailable', async () => {
    signJWT.mockRejectedValue(new Error('synthetic refusal'))
    const { ScopedIdentityUnavailableError } = await import('./scoped-token')
    const { createScopedServerClient } = await import('./scoped-server')
    await expect(createScopedServerClient('coach_app')).rejects.toBeInstanceOf(ScopedIdentityUnavailableError)
    expect(fetchFixture).not.toHaveBeenCalled()
  })

  it.each([
    ['NEXT_PUBLIC_DB_SUPABASE_URL', 'https://different.supabase.co'],
    ['NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY', ''],
    ['NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY', 'sb_secret_fixture'],
  ])('rejects a mismatched database configuration %s', async (name, value) => {
    vi.stubEnv(name, value)
    const { ScopedIdentityUnavailableError } = await import('./scoped-token')
    const { createScopedServerClient } = await import('./scoped-server')
    await expect(createScopedServerClient('coach_app')).rejects.toBeInstanceOf(ScopedIdentityUnavailableError)
    expect(signJWT).not.toHaveBeenCalled()
    expect(fetchFixture).not.toHaveBeenCalled()
  })
})
