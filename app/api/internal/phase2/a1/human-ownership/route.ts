import { isAuthSessionMissingError } from '@supabase/supabase-js'
import { createServerClient } from '@/lib/supabase/server'
import {
  callRpc, discardBody, issuers, objectHasBooleanFields, probeBearerIsValid, readProbeJson, reply,
  rpcTimeoutMs, productionPublishableKey, productionUrl, verifyProductionRole, withDeadline, type Role,
} from '../probe'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 15

const rpcName = 'phase2_a1_human_ownership'
const fields = ['roleMatches', 'uidMatches', 'ownedSentinelVisible'] as const
const emptyChecks = { rpcStatus: 0, roleMatches: false, uidMatches: false, ownedSentinelVisible: false }

function humanSubjects() {
  const { PHASE2_A1_HUMAN_OWNER_ID: owner, PHASE2_A1_HUMAN_OPPOSITE_ID: opposite } = process.env
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
  const reserved = new Set([
    issuers.coach_app.subject, issuers.coach_admin.subject,
    '8f71b867-4fad-44a8-b223-faf58f60a113', '00000000-0000-0000-0000-000000000000',
  ])
  if (!owner || !opposite || owner === opposite || !uuid.test(owner) || !uuid.test(opposite)
    || reserved.has(owner) || reserved.has(opposite)) return null
  return { owner, opposite }
}

export async function GET(request: Request) {
  const key = productionPublishableKey()
  const subjects = humanSubjects()
  // Validate both the runtime settings and the exact settings used by the SSR wrapper.
  if (!key || !subjects || process.env.NEXT_PUBLIC_DB_SUPABASE_URL !== productionUrl
    || process.env.NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY !== key) return reply({ ok: false }, 404)
  if (!probeBearerIsValid(request)) return reply({ ok: false }, 401)
  if (new URL(request.url).search) return reply({ ok: false }, 400)

  try {
    const client = createServerClient()
    const { data: { user }, error: authError } = await withDeadline(client.auth.getUser(), rpcTimeoutMs)
    if (authError && authError.status !== 401 && !isAuthSessionMissingError(authError)) return reply({ ok: false }, 502)
    if (authError || !user) return reply({ ok: false }, 401)
    const ownerControl = user.id === subjects.owner
    if (!ownerControl && user.id !== subjects.opposite) return reply({ ok: false }, 403)

    const { data, error, status } = await client.rpc(rpcName).abortSignal(AbortSignal.timeout(rpcTimeoutMs))
    const checks = !error && status === 200 && objectHasBooleanFields(data, fields) ? data : emptyChecks
    const ok = checks.roleMatches && checks.uidMatches && checks.ownedSentinelVisible === ownerControl
    return reply({ ...checks, ok, verifiedHuman: true, ownerControl, rpcStatus: status }, ok ? 200 : 502)
  } catch {
    return reply({ ok: false }, 502)
  }
}

async function workload(role: Role, key: string) {
  const checks = { ...emptyChecks, jwtVerified: false }
  try {
    const token = await verifyProductionRole(role)
    if (!token) return checks
    checks.jwtVerified = true
    const response = await callRpc(productionUrl, key, rpcName, token)
    checks.rpcStatus = response.status
    if (response.status !== 200) {
      discardBody(response)
      return checks
    }
    const evidence = await readProbeJson(response)
    if (objectHasBooleanFields(evidence, fields)) Object.assign(checks, evidence)
  } catch {
    // Preserve only completed boolean checks.
  }
  return checks
}

export async function POST(request: Request) {
  const key = productionPublishableKey()
  if (!key || !humanSubjects()) return reply({ ok: false }, 404)
  if (!probeBearerIsValid(request)) return reply({ ok: false }, 401)
  if (new URL(request.url).search) return reply({ ok: false }, 400)
  const [app, admin] = await Promise.all([workload('coach_app', key), workload('coach_admin', key)])
  const ok = [app, admin].every((checks) => checks.jwtVerified && checks.roleMatches
    && checks.uidMatches && !checks.ownedSentinelVisible)
  return reply({ ok, coach_app: app, coach_admin: admin }, ok ? 200 : 502)
}
