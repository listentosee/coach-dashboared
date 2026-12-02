import 'server-only'

import { createClient } from '@supabase/supabase-js'
import { getScopedRoleToken, ScopedIdentityUnavailableError, type ScopedDatabaseRole } from './scoped-token'

const productionSupabaseUrl = 'https://ejoplrkrqvddiklwsfoj.supabase.co'

export async function createScopedServerClient(role: ScopedDatabaseRole) {
  const url = process.env.NEXT_PUBLIC_DB_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY
  if (url !== productionSupabaseUrl || !key || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) {
    throw new ScopedIdentityUnavailableError()
  }

  await getScopedRoleToken(role)
  return createClient(url, key, {
    accessToken: () => getScopedRoleToken(role),
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (input, init) => fetch(input, { ...init, cache: 'no-store', redirect: 'error' }) },
  })
}
