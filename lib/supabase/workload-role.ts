import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { cookies } from 'next/headers'

type WorkloadRole = 'coach_app' | 'coach_admin' | 'coach_student'
type RoleSessionClient = {
  auth: Pick<SupabaseClient['auth'], 'getUser'>
  from: SupabaseClient['from']
}

const cacheLifetimeMs = 60_000
const cacheLimit = 256
const cachedRoles = new Map<string, { role: WorkloadRole; expiresAt: number }>()

export async function resolveWorkloadRole(
  url: string, createSessionClient: () => RoleSessionClient,
): Promise<WorkloadRole> {
  try {
    // @supabase/ssr stores the project session in the SDK's default auth
    // cookie, either whole or split into numbered chunks.
    const cookieName = `sb-${new URL(url).hostname.split('.')[0]}-auth-token`
    const store = await cookies()
    const sessionCookies = store.getAll().filter(({ name, value }) =>
      Boolean(value) && (name === cookieName
        || (name.startsWith(cookieName + '.') && /^\d+$/.test(name.slice(cookieName.length + 1))))
    ).sort((a, b) => a.name.localeCompare(b.name))
    if (sessionCookies.length === 0) return 'coach_app'

    const key = createHash('sha256').update(JSON.stringify(sessionCookies.map(({ name, value }) => [name, value]))).digest('hex')
    const now = Date.now()
    const cached = cachedRoles.get(key)
    if (cached && cached.expiresAt > now) return cached.role
    cachedRoles.delete(key)

    const supabase = createSessionClient()
    const verified = await supabase.auth.getUser()
    if (verified.error || !verified.data.user) return 'coach_app'
    let role: WorkloadRole
    if (verified.data.user.app_metadata?.account_type === 'student') {
      role = 'coach_student'
    } else {
      const profile = await supabase.from('profiles').select('role').eq('id', verified.data.user.id).maybeSingle()
      if (profile.error || !profile.data) return 'coach_app'
      role = profile.data.role === 'admin' ? 'coach_admin' : 'coach_app'
    }
    if (cachedRoles.size >= cacheLimit) {
      const oldest = cachedRoles.keys().next()
      if (!oldest.done) cachedRoles.delete(oldest.value)
    }
    cachedRoles.set(key, { role, expiresAt: now + cacheLifetimeMs })
    return role
  } catch {
    return 'coach_app'
  }
}
