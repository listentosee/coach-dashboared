import {
  callRpc, discardBody, isPublishableKey, objectHasBooleanFields, probeBearerIsValid, productionRef,
  readProbeJson, reply, productionPublishableKey, retiredStagingRef, productionUrl, verifyProductionRole, workloadChecks, type Role,
} from '../probe'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 20

const previewRpc = 'phase2_a1_preview_no_rows'
const emptyEvidence = {
  jwtVerified: false, productionControlPassed: false, productionStatus: 0, previewStatus: 0, previewJwtRejected: false,
}

function previewTarget() {
  const env = process.env
  const ref = env.PHASE2_A1_PREVIEW_TARGET_REF ?? ''
  const url = env.PHASE2_A1_PREVIEW_TARGET_URL
  const key = env.PHASE2_A1_PREVIEW_TARGET_PUBLISHABLE_KEY
  if (!/^[a-z0-9]{20}$/.test(ref) || ref === retiredStagingRef || ref === productionRef
    || url !== `https://${ref}.supabase.co` || !isPublishableKey(key)) return null
  return { url, key }
}

async function checkPreviewControl(target: { url: string; key: string }) {
  let previewControlStatus = 0
  try {
    const response = await callRpc(target.url, target.key, previewRpc)
    previewControlStatus = response.status
    if (response.status === 200) {
      const result = await readProbeJson(response)
      return { previewControlStatus, previewNoRows: Array.isArray(result) && result.length === 0 }
    }
    discardBody(response)
  } catch {
    // A routing or transport failure is inconclusive.
  }
  return { previewControlStatus, previewNoRows: false }
}

function hasJwtRejectionCode(value: unknown) {
  if (value === null || typeof value !== 'object' || !('code' in value)) return false
  return value.code === 'PGRST301' || value.code === 'PGRST303'
}

async function probeRole(role: Role, key: string, target: { url: string; key: string }) {
  const evidence = { ...emptyEvidence }
  try {
    const token = await verifyProductionRole(role)
    if (!token) return evidence
    evidence.jwtVerified = true

    const production = await callRpc(productionUrl, key, 'phase2_a1_workload_identity', token)
    evidence.productionStatus = production.status
    if (production.status !== 200) {
      discardBody(production)
      return evidence
    }
    const control = await readProbeJson(production)
    if (!objectHasBooleanFields(control, workloadChecks) || !workloadChecks.every((name) => control[name])) return evidence
    evidence.productionControlPassed = true

    const preview = await callRpc(target.url, target.key, previewRpc, token)
    evidence.previewStatus = preview.status
    if (preview.status === 401) evidence.previewJwtRejected = hasJwtRejectionCode(await readProbeJson(preview))
    else discardBody(preview)
  } catch {
    // Preserve only the evidence that completed before the failure.
  }
  return evidence
}

export async function POST(request: Request) {
  const key = productionPublishableKey()
  const target = previewTarget()
  if (!key || !target || target.key === key) return reply({ ok: false }, 404)
  if (!probeBearerIsValid(request)) return reply({ ok: false }, 401)
  if (new URL(request.url).search) return reply({ ok: false }, 400)

  const routing = await checkPreviewControl(target)
  if (!routing.previewNoRows) return reply({ ok: false, ...routing }, 502)
  const [app, admin] = await Promise.all([probeRole('coach_app', key, target), probeRole('coach_admin', key, target)])
  const ok = app.previewJwtRejected && admin.previewJwtRejected
  return reply({ ok, ...routing, coach_app: app, coach_admin: admin }, ok ? 200 : 502)
}
