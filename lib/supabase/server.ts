// lib/supabase/server.ts
// Server-side Supabase wrappers — replaces @supabase/auth-helpers-nextjs
// (createServerComponentClient + createRouteHandlerClient) with thin factories
// over @supabase/ssr.
//
// Async-cookie callbacks: Next 15 made cookies() async; the wrapper itself
// stays sync so consumer call shape is `const supabase = createServerClient()`
// with no await.
import { createServerClient as createSSRServerClient } from '@supabase/ssr'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { cookies } from 'next/headers'
import { resolveWorkloadRole } from './workload-role'

/**
 * Session-context Supabase client for Server Components and Route Handlers.
 * Replaces createServerComponentClient and createRouteHandlerClient from
 * @supabase/auth-helpers-nextjs.
 *
 * NEXT_PUBLIC_* env vars are read as literal expressions so Next.js can
 * inline them at build time. Modern publishable key preferred; legacy anon
 * key as fallback while the 2026-05-XX rotation transition is open.
 */
export function createServerClient() {
  return createSSRServerClient(
    process.env.NEXT_PUBLIC_DB_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_DB_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: async () => {
          const store = await cookies()
          return store.getAll()
        },
        setAll: async (toSet) => {
          try {
            const store = await cookies()
            toSet.forEach(({ name, value, options }) => store.set(name, value, options))
          } catch {
            // Server Components cannot mutate cookies; middleware handles refresh.
          }
        },
      },
    },
  )
}

type AnySupabaseClient = SupabaseClient<any, any, any>

let cachedWorkloadClient: AnySupabaseClient | null = null

/**
 * Request-aware server workload client. The historical name remains for
 * existing callers. Each request resolves its own role inside accessToken.
 */
export function getServiceRoleSupabaseClient(): AnySupabaseClient {
  if (cachedWorkloadClient) return cachedWorkloadClient

  const url = process.env.NEXT_PUBLIC_DB_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY
  if (!url || !key || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) {
    throw new Error('Missing Supabase workload client configuration')
  }

  cachedWorkloadClient = createClient(url, key, {
    accessToken: async () => {
      const { getScopedRoleToken } = await import('./scoped-token')
      const role = await resolveWorkloadRole(url, createServerClient)
      return getScopedRoleToken(role)
    },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (input, init) => fetch(input, { ...init, cache: 'no-store', redirect: 'error' }) },
  })

  return cachedWorkloadClient
}
