import { createServerClient } from '@/lib/supabase/server'
import {
  humanOwnershipChecks, humanOwnershipRpc, humanSubjects, objectHasBooleanFields,
  productionPublishableKey, productionUrl, reply, rpcTimeoutMs, withDeadline,
} from '../probe'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 15

export async function GET(request: Request) {
  const key = productionPublishableKey()
  const subjects = humanSubjects()
  // Match the exact runtime settings and the literal settings used by the SSR wrapper.
  if (process.env.PHASE2_HUMAN_PROBES_ARMED !== '1' || !key || !subjects
    || process.env.NEXT_PUBLIC_DB_SUPABASE_URL !== productionUrl
    || process.env.NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY !== key
    || request.method !== 'GET' || request.url.includes('?') || request.body !== null
    || request.headers.has('transfer-encoding') || (request.headers.get('content-length') ?? '0') !== '0') {
    return reply({ ok: false }, 404)
  }

  let verifiedHuman = false
  try {
    const client = createServerClient()
    const { data: { user }, error: authError } = await withDeadline(client.auth.getUser(), rpcTimeoutMs)
    if (authError || !user) return reply({ ok: false }, 404)

    const slot = user.id === subjects.owner ? 'owner' : user.id === subjects.opposite ? 'opposite' : null
    if (!slot || user.app_metadata?.phase2_probe_fixture !== true) {
      return reply({ ok: false }, 404)
    }
    verifiedHuman = true

    const { data, error, status } = await client.rpc(humanOwnershipRpc).abortSignal(AbortSignal.timeout(rpcTimeoutMs))
    if (error || status !== 200 || !objectHasBooleanFields(data, humanOwnershipChecks)) {
      return reply({ ok: false }, 502)
    }
    const { roleMatches, uidMatches, ownedSentinelVisible } = data
    const ownerControl = slot === 'owner'
    const ok = roleMatches && uidMatches && ownedSentinelVisible === ownerControl
    return reply({ ok, verifiedHuman, ownerControl, roleMatches, uidMatches, ownedSentinelVisible }, ok ? 200 : 502)
  } catch {
    return reply({ ok: false }, verifiedHuman ? 502 : 404)
  }
}
