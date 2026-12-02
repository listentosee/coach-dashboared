import {
  callRpc, discardBody, humanOwnershipChecks, humanOwnershipRpc, humanSubjects, objectHasBooleanFields,
  probeBearerIsValid, productionPublishableKey, productionUrl, readProbeJson, reply,
  verifyProductionRole, type Role,
} from '../probe'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 15

const emptyChecks = { rpcStatus: 0, roleMatches: false, uidMatches: false, ownedSentinelVisible: false }

async function workload(role: Role, key: string) {
  const checks = { ...emptyChecks, jwtVerified: false }
  try {
    const token = await verifyProductionRole(role)
    if (!token) return checks
    checks.jwtVerified = true
    const response = await callRpc(productionUrl, key, humanOwnershipRpc, token)
    checks.rpcStatus = response.status
    if (response.status !== 200) {
      discardBody(response)
      return checks
    }
    const evidence = await readProbeJson(response)
    if (objectHasBooleanFields(evidence, humanOwnershipChecks)) {
      for (const field of humanOwnershipChecks) checks[field] = evidence[field]
    }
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
