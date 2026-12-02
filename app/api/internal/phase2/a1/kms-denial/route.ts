import { VercelKmsError } from '@vercel/kms'
import { isProbeDeployment, reply, signProductionRole, type Role } from '../probe'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 10

async function attempt(role: Role) {
  try {
    const result = await signProductionRole(role)
    return { signed: Boolean(result.token), kmsStatus: 0, vendorForbidden: false }
  } catch (error) {
    const kmsStatus = error instanceof VercelKmsError && Number.isInteger(error.status) ? error.status : 0
    return { signed: false, kmsStatus, vendorForbidden: kmsStatus === 403 }
  }
}

export async function POST(request: Request) {
  const env = process.env
  const expectedSha = env.PHASE2_A1_DENIAL_EXPECTED_GIT_SHA ?? ''
  if (
    !isProbeDeployment('preview', 'phase2-a1-issuer-denial')
    || !/^[a-f0-9]{40}$/.test(expectedSha)
    || env.VERCEL_GIT_COMMIT_SHA !== expectedSha
    || Object.hasOwn(env, 'VERCEL_OIDC_TOKEN')
    || Object.hasOwn(env, 'VERCEL_OIDC_TOKEN_FILE')
    || Object.hasOwn(env, 'PHASE2_A1_PROBE_SECRET')
    || Object.hasOwn(env, 'DB_SUPABASE_SECRET_KEY')
    || Object.hasOwn(env, 'DB_SUPABASE_SERVICE_ROLE_KEY')
    || Object.hasOwn(env, 'DB_SUPABASE_JWT_SECRET')
    || !request.headers.has('x-vercel-oidc-token')
  ) return reply({ ok: false }, 404)
  if (new URL(request.url).search) return reply({ ok: false }, 400)

  // Deploy this temporary context behind Vercel Authentication with owner access.
  const [app, admin] = await Promise.all([attempt('coach_app'), attempt('coach_admin')])
  const operatorReviewRequired = app.vendorForbidden && admin.vendorForbidden
  const status = app.signed || admin.signed ? 409 : operatorReviewRequired ? 202 : 502
  return reply({ ok: false, operatorReviewRequired, coach_app: app, coach_admin: admin }, status)
}
