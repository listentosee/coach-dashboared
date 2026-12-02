import { timingSafeEqual } from 'node:crypto'
import { signJWT } from '@vercel/kms'
import { createRemoteJWKSet, jwtVerify } from 'jose'

export const retiredStagingRef = 'hwgfajpdicynvxqpbszk'
export const productionRef = 'ejoplrkrqvddiklwsfoj'
export const productionUrl = `https://${productionRef}.supabase.co`
export const rpcTimeoutMs = 3_000
export const issuers = {
  coach_app: { id: 'cee292e6-a611-4282-8b6d-04ae1c3f71f3', subject: 'e5b33835-4f37-46e6-96f2-397fe15c92b9' },
  coach_admin: { id: '4f54d39d-a664-4401-9440-cb3ccfb7e5c3', subject: '5dbdf99b-90f8-457e-bbc6-a02bee8700de' },
} as const

export type Role = keyof typeof issuers
export const workloadChecks = ['roleMatches', 'uidMatches', 'ownSentinelVisible', 'otherSentinelHidden', 'humanSentinelHidden'] as const
type RpcName = 'phase2_a1_preview_no_rows' | 'phase2_a1_human_ownership' | 'phase2_a1_workload_identity'

export function isProbeDeployment(target: 'production' | 'preview', branch: 'main' | 'phase2-a1-issuer-denial') {
  const env = process.env
  return env.VERCEL === '1'
    && env.VERCEL_ENV === target
    && env.VERCEL_TARGET_ENV === target
    && env.VERCEL_GIT_COMMIT_REF === branch
    && env.VERCEL_PROJECT_ID === 'prj_9HfdEd9tIgsVn9DmlOd2LZ4CEpsf'
    && /^dpl_[A-Za-z0-9]+$/.test(env.VERCEL_DEPLOYMENT_ID ?? '')
}

export function isPublishableKey(key: string | undefined): key is string {
  return /^sb_publishable_[A-Za-z0-9_-]+$/.test(key ?? '')
}

export function productionPublishableKey() {
  const env = process.env
  const key = env.NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY
  return isProbeDeployment('production', 'main') && env.NEXT_PUBLIC_DB_SUPABASE_URL === productionUrl && isPublishableKey(key)
    ? key : null
}

export const humanOwnershipRpc = 'phase2_a1_human_ownership'
export const humanOwnershipChecks = ['roleMatches', 'uidMatches', 'ownedSentinelVisible'] as const

export function humanSubjects() {
  const { PHASE2_A1_HUMAN_OWNER_ID: owner, PHASE2_A1_HUMAN_OPPOSITE_ID: opposite } = process.env
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
  const reserved = new Set([
    issuers.coach_app.subject, issuers.coach_admin.subject,
    '8f71b867-4fad-44a8-b223-faf58f60a113', '00000000-0000-0000-0000-000000000000',
    '74b32e89-13ca-4b8e-9bc4-b2642739e742',
  ])
  if (!owner || !opposite || owner === opposite || !uuid.test(owner) || !uuid.test(opposite)
    || reserved.has(owner) || reserved.has(opposite)) return null
  return { owner, opposite }
}

export function probeBearerIsValid(request: Request) {
  const expected = process.env.PHASE2_A1_PROBE_SECRET ?? ''
  if (!/^[A-Za-z0-9_-]{43}$/.test(expected)
    || Buffer.from(expected, 'base64url').toString('base64url') !== expected) return false
  const presented = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(request.headers.get('authorization') ?? '')?.[1]
  return presented !== undefined && timingSafeEqual(Buffer.from(presented), Buffer.from(expected))
}

export function reply(body: object, status: number) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

export async function withDeadline<T>(operation: PromiseLike<T>, timeoutMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Probe deadline exceeded')), timeoutMs)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

export function signProductionRole(role: Role) {
  return withDeadline(signJWT({ issuerId: issuers[role].id, claims: {}, ttl: 300 }), 4_000)
}

export async function verifySignedRole(role: Role, signed: Awaited<ReturnType<typeof signProductionRole>>) {
  const issuer = issuers[role]
  const { token, keyId, algorithm } = signed
  if (typeof token !== 'string' || !token || token.length > 8_192
    || algorithm !== 'ES256' || typeof keyId !== 'string' || !keyId) return null

  const issuerUrl = `https://kms.vercel.com/${issuer.id}`
  const jwks = createRemoteJWKSet(new URL(`${issuerUrl}/jwks.json`), { timeoutDuration: 2_000 })
  const { payload } = await jwtVerify(token, (header, jws) => {
    if (header.kid !== keyId) throw new Error('Signing key mismatch')
    return jwks(header, jws)
  }, {
    algorithms: ['ES256'],
    audience: 'authenticated',
    issuer: issuerUrl,
    subject: issuer.subject,
    requiredClaims: ['exp'],
  })
  const start = payload.iat ?? payload.nbf
  const exp = payload.exp
  if (payload.role !== role || payload.aud !== 'authenticated'
    || typeof start !== 'number' || !Number.isSafeInteger(start) || start > Math.floor(Date.now() / 1_000)
    || typeof exp !== 'number' || !Number.isSafeInteger(exp)) return null
  const lifetime = exp - start
  return lifetime > 0 && lifetime <= 300 ? { token, lifetimeSeconds: lifetime } : null
}

export async function verifyProductionRole(role: Role) {
  const signed = await signProductionRole(role)
  return (await verifySignedRole(role, signed))?.token ?? null
}

export function callRpc(url: string, key: string, rpc: RpcName, token?: string) {
  const headers = new Headers({ apikey: key, 'content-type': 'application/json' })
  if (token) headers.set('authorization', `Bearer ${token}`)
  return fetch(`${url}/rest/v1/rpc/${rpc}`, {
    method: 'POST', body: '{}', headers, cache: 'no-store', redirect: 'error',
    signal: AbortSignal.timeout(rpcTimeoutMs),
  })
}

export function objectHasBooleanFields<const K extends string>(value: unknown, keys: readonly K[]): value is Record<K, boolean> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const fields = value as Record<string, unknown>
  return Object.keys(fields).length === keys.length
    && keys.every((key) => Object.hasOwn(fields, key) && typeof fields[key] === 'boolean')
}

export async function readProbeJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) return null
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let text = ''
  let length = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      length += chunk.value.byteLength
      if (length > 1_024) return null
      text += decoder.decode(chunk.value, { stream: true })
    }
    return JSON.parse(text + decoder.decode())
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export function discardBody(response: Response) {
  void response.body?.cancel().catch(() => {})
}
