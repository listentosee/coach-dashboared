import { randomUUID } from 'node:crypto'
import { createServerClient } from '@supabase/ssr'
import { signJWT } from '@vercel/kms'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import type { NextRequest } from 'next/server'
import {
  createBoundProductClient, runPostgresChangesProbe, runPrivateBroadcastProbe, runStorageProbe,
} from '../product-probe'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 90

const projectId = 'prj_9HfdEd9tIgsVn9DmlOd2LZ4CEpsf'
const origin = 'https://ejoplrkrqvddiklwsfoj.supabase.co'
const shortTtl = 30
const longTtl = 120
const subjectPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const probes = {
  storage: 'storage',
  'changes-baseline': 'baseline-a3',
  'changes-post-a4': 'post-a4-a3',
  broadcast: 'broadcast',
} as const
type Evidence = Record<string, boolean>
const actors = ['app', 'admin', 'human', 'anonymous'] as const
const issuers = {
  coach_app: { id: 'cee292e6-a611-4282-8b6d-04ae1c3f71f3', subject: 'e5b33835-4f37-46e6-96f2-397fe15c92b9' },
  coach_admin: { id: '4f54d39d-a664-4401-9440-cb3ccfb7e5c3', subject: '5dbdf99b-90f8-457e-bbc6-a02bee8700de' },
} as const

const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }

function deploymentSettings() {
  const env = process.env
  const key = env.NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY ?? ''
  const human = env.PHASE2_A3_HUMAN_SUBJECT ?? ''
  if (env.VERCEL !== '1' || env.VERCEL_ENV !== 'production' || env.VERCEL_TARGET_ENV !== 'production'
    || env.VERCEL_GIT_COMMIT_REF !== 'main' || env.VERCEL_PROJECT_ID !== projectId
    || !/^dpl_[A-Za-z0-9]+$/.test(env.VERCEL_DEPLOYMENT_ID ?? '')
    || env.NEXT_PUBLIC_DB_SUPABASE_URL !== origin
    || env.PHASE2_HUMAN_PROBES_ARMED !== '1'
    || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(key) || !subjectPattern.test(human)
    || human === '00000000-0000-0000-0000-000000000000'
    || human === issuers.coach_app.subject || human === issuers.coach_admin.subject) return null
  return { key, human }
}

function reply(body: Evidence, status: number) {
  return Response.json(body, { status, headers })
}

async function withDeadline<T>(work: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('A3 deadline')), 5_000)
    })])
  } finally {
    clearTimeout(timer)
  }
}

async function mint(role: keyof typeof issuers, ttl = longTtl) {
  const issuer = issuers[role]
  const issuerUrl = 'https://kms.vercel.com/' + issuer.id
  const { token, keyId, algorithm } = await withDeadline(signJWT({ issuerId: issuer.id, claims: {}, ttl }))
  if (typeof token !== 'string' || token.length === 0 || token.length > 8192
    || algorithm !== 'ES256' || typeof keyId !== 'string' || !keyId) throw new Error('A3 invalid workload token')

  const jwks = createRemoteJWKSet(new URL(issuerUrl + '/jwks.json'), { timeoutDuration: 3_000 })
  const { payload } = await jwtVerify(token, (header, jws) => {
    if (header.kid !== keyId) throw new Error('A3 wrong verified key')
    return jwks(header, jws)
  }, {
    algorithms: ['ES256'], audience: 'authenticated', issuer: issuerUrl, subject: issuer.subject, requiredClaims: ['exp'],
  })
  const issued = payload.iat ?? payload.nbf
  const expires = payload.exp
  const now = Math.floor(Date.now() / 1_000)
  if (payload.role !== role || payload.aud !== 'authenticated'
    || typeof issued !== 'number' || typeof expires !== 'number'
    || !Number.isSafeInteger(issued) || !Number.isSafeInteger(expires)
    || issued > now || expires <= now || expires <= issued || expires - issued > ttl) {
    throw new Error('A3 invalid workload claims')
  }
  return { token, expiresAt: expires * 1000 }
}

async function verifiedHuman(request: NextRequest, key: string, expected: string) {
  const sessionClient = createServerClient(origin, key, {
    cookies: { getAll: () => request.cookies.getAll(), setAll: () => {} },
    global: { fetch: (input, init) => fetch(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(5_000) }) },
  })
  // eslint-disable-next-line no-restricted-syntax -- Read the cookie token for getUser(token); only the verified user admits the probe.
  const { data: { session } } = await withDeadline(sessionClient.auth.getSession())
  if (!session?.access_token) return null
  const { data: { user }, error } = await withDeadline(sessionClient.auth.getUser(session.access_token))
  if (error || !user || user.id !== expected || user.role !== 'authenticated'
    || user.app_metadata?.phase2_probe_fixture !== true) return null
  return session.access_token
}

function recordActorChecks(result: Evidence, group: string, checks: ReadonlyArray<Evidence>) {
  checks.forEach((observations, index) => {
    const actor = actors[index]
    for (const [name, value] of Object.entries(observations)) result[actor + '_' + group + '_' + name] = value
  })
}

function streamedChanges(clients: Parameters<typeof runPostgresChangesProbe>[0], run: string) {
  const encoder = new TextEncoder()
  let cancelled = false
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: Evidence, showImmediately = false) => {
        if (cancelled) return
        // Keep readiness visible in a top-level browser navigation before the
        // bounded observation window ends.
        const padding = showImmediately ? ' '.repeat(2048) : ''
        controller.enqueue(encoder.encode(JSON.stringify(event) + padding + '\n'))
      }
      void runPostgresChangesProbe(clients, run, () => send({ readyToEmit: true }, true))
        .then(({ ok, ready, humanIncluded, observations }) => {
          const result: Evidence = { ok, ready, humanIncluded, complete: true }
          recordActorChecks(result, 'changes', observations)
          send(result)
        })
        .catch(() => send({ ok: false, complete: true }))
        .finally(() => { if (!cancelled) controller.close() })
    },
    cancel() { cancelled = true },
  })
  return new Response(stream, {
    headers: { ...headers, 'Cache-Control': 'no-store, no-transform', 'Content-Type': 'text/plain; charset=utf-8' },
  })
}

const unavailable = () => reply({ ok: false }, 404)
export const HEAD = unavailable
export const POST = unavailable
export const PUT = unavailable
export const PATCH = unavailable
export const DELETE = unavailable
export const OPTIONS = unavailable

export async function GET(request: NextRequest, { params }: { params: Promise<{ probe: string }> }) {
  const configuration = deploymentSettings()
  const site = request.headers.get('sec-fetch-site')
  if (!configuration || request.method !== 'GET' || request.url.includes('?') || request.body !== null
    || (site && site !== 'none' && site !== 'same-origin')
    || request.headers.has('transfer-encoding')
    || (request.headers.get('content-length') ?? '0') !== '0') return unavailable()

  const { probe } = await params
  if (!Object.hasOwn(probes, probe)) return unavailable()
  const suite = probes[probe as keyof typeof probes]
  const { key, human } = configuration
  const session = await verifiedHuman(request, key, human).catch(() => null)
  if (!session) return unavailable()

  try {
    const [app, admin] = await Promise.all([mint('coach_app'), mint('coach_admin')])
    const clients = {
      app: createBoundProductClient(origin, key, async () => app.token),
      admin: createBoundProductClient(origin, key, async () => admin.token),
      human: createBoundProductClient(origin, key, async () => session),
    }
    if (suite === 'baseline-a3' || suite === 'post-a4-a3') return streamedChanges(clients, suite)
    const anonymous = createBoundProductClient(origin, key)
    const run = 'a3-' + randomUUID().slice(0, 8)
    if (suite === 'storage') {
      const { ok, humanIncluded, allows, denials, removals } = await runStorageProbe(clients, anonymous, origin, run)
      const result: Evidence = { ok, humanIncluded }
      recordActorChecks(result, 'allow', allows)
      recordActorChecks(result, 'deny', denials)
      removals.forEach((removed, index) => { result[actors[index] + '_removed'] = removed })
      return reply(result, ok ? 200 : 502)
    }

    const short = await mint('coach_app', shortTtl)
    let subscriberToken = short.token
    const subscriber = createBoundProductClient(origin, key, async () => subscriberToken)
    const unrefreshed = createBoundProductClient(origin, key, async () => short.token)
    const result = await runPrivateBroadcastProbe(subscriber, clients.app, unrefreshed, clients.admin, anonymous, async (kind) => {
      subscriberToken = (await mint(kind === 'own' ? 'coach_app' : 'coach_admin')).token
      await subscriber.realtime.setAuth(subscriberToken)
    }, run, short.expiresAt)
    if (!result.admitted) return reply({ ok: false, admitted: false }, 502)
    return reply(result, result.ok ? 200 : 502)
  } catch {
    return reply({ ok: false }, 502)
  }
}
