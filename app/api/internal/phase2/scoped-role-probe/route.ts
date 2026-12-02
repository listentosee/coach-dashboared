import {
  callRpc, discardBody, objectHasBooleanFields, probeBearerIsValid, productionPublishableKey,
  productionUrl, readProbeJson, reply, signProductionRole, verifySignedRole, workloadChecks, type Role,
} from '../a1/probe'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 15

async function probeRole(role: Role, publishableKey: string, expectedKeyId: string | null) {
  const result = {
    signed: false, jwtVerified: false, lifetimeSeconds: 0, rpcStatus: 0, rpcChecksValid: false,
    roleMatches: false, uidMatches: false, ownSentinelVisible: false,
    otherSentinelHidden: false, humanSentinelHidden: false,
    ...(expectedKeyId === null ? {} : { expectedSigningKeyMatches: false }),
  }
  try {
    const signed = await signProductionRole(role)
    if (typeof signed.token !== 'string' || !signed.token || signed.token.length > 8_192) return result
    result.signed = true

    const verified = await verifySignedRole(role, signed)
    if (!verified) return result
    result.jwtVerified = true
    result.lifetimeSeconds = verified.lifetimeSeconds
    if (expectedKeyId !== null) {
      result.expectedSigningKeyMatches = signed.keyId === expectedKeyId
      if (!result.expectedSigningKeyMatches) return result
    }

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

  const expectedAppKey = request.headers.get('x-phase2-app-expected-kid')
  const expectedAdminKey = request.headers.get('x-phase2-admin-expected-kid')
  if (expectedAppKey !== null || expectedAdminKey !== null) {
    const keyIdFormat = /^[a-zA-Z0-9_.-]{1,128}$/
    if (!keyIdFormat.test(expectedAppKey ?? '') || !keyIdFormat.test(expectedAdminKey ?? '')) {
      return reply({ ok: false }, 400)
    }
  }

  const [app, admin] = await Promise.all([
    probeRole('coach_app', publishableKey, expectedAppKey),
    probeRole('coach_admin', publishableKey, expectedAdminKey),
  ])
  const ok = [app, admin].every((result) =>
    result.jwtVerified && result.rpcChecksValid && workloadChecks.every((key) => result[key]),
  )
  return reply({ ok, coach_app: app, coach_admin: admin }, ok ? 200 : 502)
}
