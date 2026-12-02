import 'server-only'

import manifest from '@/deploy/db-roles/vault-readers.json'
import { createScopedServerClient } from '@/lib/supabase/scoped-server'
import type { ScopedDatabaseRole } from '@/lib/supabase/scoped-token'
import { CredentialUnavailableError } from './errors'

export { CredentialUnavailableError } from './errors'

export type CredentialOperation = keyof typeof manifest.readers

async function lookupCredential(rpc: string, role: ScopedDatabaseRole, signal: AbortSignal) {
  const client = await createScopedServerClient(role)
  signal.throwIfAborted()
  const { data, error } = await client.schema(manifest.schema).rpc(rpc).abortSignal(signal)
  if (error || typeof data !== 'string' || !data.trim()) throw new CredentialUnavailableError()
  return data
}

async function boundedLookup(rpc: string, role: ScopedDatabaseRole): Promise<string> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      lookupCredential(rpc, role, controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(new CredentialUnavailableError())
        }, 5_000)
      }),
    ])
  } catch {
    throw new CredentialUnavailableError()
  } finally {
    clearTimeout(timer)
  }
}

export function createCredentialReader() {
  const pending = new Map<string, Promise<string>>()

  return async (operation: CredentialOperation, role: ScopedDatabaseRole): Promise<string> => {
    if (!Object.hasOwn(manifest.readers, operation)) throw new CredentialUnavailableError()
    const reader = manifest.readers[operation]
    if (!reader.roles.includes(role)) throw new CredentialUnavailableError()

    const key = `${role}:${operation}`
    let result = pending.get(key)
    if (!result) {
      result = boundedLookup(reader.rpc, role).finally(() => pending.delete(key))
      pending.set(key, result)
    }
    return result
  }
}

export function readCredential(operation: CredentialOperation, role: ScopedDatabaseRole): Promise<string> {
  return createCredentialReader()(operation, role)
}
