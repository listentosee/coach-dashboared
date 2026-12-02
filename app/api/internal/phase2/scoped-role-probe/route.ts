import {
  callRpc, discardBody, objectHasBooleanFields, probeBearerIsValid, productionPublishableKey,
  productionUrl, readProbeJson, reply, signProductionRole, verifySignedRole, workloadChecks, type Role,
} from '../a1/probe'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 15

async function probeRole(role: Role, publishableKey: string) {
  const result = {
    signed: false, jwtVerified: false, lifetimeSeconds: 0, rpcStatus: 0, rpcChecksValid: false,
    roleMatches: false, uidMatches: false, ownSentinelVisible: false,
    otherSentinelHidden: false, humanSentinelHidden: false,
  }
  try {
    const signed = await signProductionRole(role)
    if (typeof signed.token !== 'string' || !signed.token || signed.token.length > 8_192) return result
    result.signed = true

    const verified = await verifySignedRole(role, signed)
    if (!verified) return result
    result.jwtVerified = true
    result.lifetimeSeconds = verified.lifetimeSeconds

    const response = await callRpc(productionUrl, publishableKey, 'phase2_a1_workload_identity', verified.token)
    result.rpcStatus = response.status
    if (response.status !== 200) {
      discardBody(response)
      return result
    }
    const checks = await readProbeJson(response)
    if (objectHasBooleanFields(checks, workloadChecks)) Object.assign(result, checks, { rpcChecksValid: true })
  } catch {
    // Upstream failures can contain private diagnostics. Return fixed evidence only.
  }
  return result
}

export async function POST(request: Request) {
  const publishableKey = productionPublishableKey()
  if (!publishableKey) return reply({ ok: false }, 404)
  if (!probeBearerIsValid(request)) return reply({ ok: false }, 401)
  if (new URL(request.url).search) return reply({ ok: false }, 400)

  const [app, admin] = await Promise.all([
    probeRole('coach_app', publishableKey),
    probeRole('coach_admin', publishableKey),
  ])
  const ok = [app, admin].every((result) =>
    result.jwtVerified && result.rpcChecksValid && workloadChecks.every((key) => result[key]),
  )
  return reply({ ok, coach_app: app, coach_admin: admin }, ok ? 200 : 502)
}
