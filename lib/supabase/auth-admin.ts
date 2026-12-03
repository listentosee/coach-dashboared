import 'server-only'

import { GoTrueAdminApi } from '@supabase/supabase-js'
import { readCredential } from '@/lib/secrets'

const usersPath = /^\/auth\/v1\/admin\/users(?:\/[a-zA-Z0-9_-]+)?$/

async function createAuthAdminClient() {
  const url = process.env.NEXT_PUBLIC_DB_SUPABASE_URL
  if (!url) throw new Error('Auth Admin unavailable')

  // Preserve the callers' existing catch paths for a client unavailable at runtime.
  const key = await readCredential('authAdminKey', 'coach_auth').catch(() => {
    throw new Error('Auth Admin unavailable')
  })
  const authUrl = new URL('/auth/v1', url)
  return new GoTrueAdminApi({
    url: authUrl.href,
    headers: { apikey: key, Authorization: `Bearer ${key}` },
    fetch: (input, init) => {
      const target = new URL(String(input))
      if (target.origin !== authUrl.origin || !usersPath.test(target.pathname)) {
        throw new Error('Invalid Auth Admin endpoint')
      }
      return fetch(target, { ...init, cache: 'no-store', redirect: 'error' })
    },
  })
}

export async function listUsers(...args: Parameters<GoTrueAdminApi['listUsers']>) {
  const admin = await createAuthAdminClient()
  return admin.listUsers(...args)
}

export async function createUser(...args: Parameters<GoTrueAdminApi['createUser']>) {
  const admin = await createAuthAdminClient()
  return admin.createUser(...args)
}

export async function deleteUser(...args: Parameters<GoTrueAdminApi['deleteUser']>) {
  const admin = await createAuthAdminClient()
  return admin.deleteUser(...args)
}

export async function getUserById(...args: Parameters<GoTrueAdminApi['getUserById']>) {
  const admin = await createAuthAdminClient()
  return admin.getUserById(...args)
}

export async function updateUserById(...args: Parameters<GoTrueAdminApi['updateUserById']>) {
  const admin = await createAuthAdminClient()
  return admin.updateUserById(...args)
}
