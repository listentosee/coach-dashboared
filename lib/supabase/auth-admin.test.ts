import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CredentialUnavailableError } from '@/lib/secrets/errors'
import * as authAdmin from './auth-admin'

const { readCredential, fetchRequest } = vi.hoisted(() => ({
  readCredential: vi.fn(),
  fetchRequest: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/secrets', () => ({ readCredential }))

const url = 'https://auth.example.invalid'
const key = 'sb_secret_synthetic_unit_test'
const user = { id: '1bc2c4ab-d1f4-49c7-8a25-041253f8d012' }
const usersPath = `${url}/auth/v1/admin/users`

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('NEXT_PUBLIC_DB_SUPABASE_URL', url)
  vi.stubGlobal('fetch', fetchRequest)
  readCredential.mockResolvedValue(key)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('Auth Admin boundary', () => {
  it('exports only the five reviewed operations', () => {
    expect(Object.keys(authAdmin).sort()).toEqual([
      'createUser', 'deleteUser', 'getUserById', 'listUsers', 'updateUserById',
    ])
  })

  it('uses the named Vault operation for each Auth SDK request', async () => {
    fetchRequest.mockResolvedValueOnce(Response.json({ users: [user], aud: 'authenticated' }))
    for (let call = 0; call < 4; call++) fetchRequest.mockResolvedValueOnce(Response.json(user))
    // auth-js reads the user before the DELETE, which the Auth server answers with an empty object.
    fetchRequest.mockResolvedValueOnce(Response.json({}))

    const attributes = { app_metadata: { coach_registration_pending: false } }
    await expect(authAdmin.listUsers({ page: 2, perPage: 4 })).resolves.toMatchObject({
      data: { users: [user] }, error: null,
    })
    await expect(authAdmin.createUser(attributes)).resolves.toEqual({ data: { user }, error: null })
    await expect(authAdmin.getUserById(user.id)).resolves.toEqual({ data: { user }, error: null })
    await expect(authAdmin.updateUserById(user.id, attributes)).resolves.toEqual({ data: { user }, error: null })
    await expect(authAdmin.deleteUser(user.id, true)).resolves.toEqual({ data: { user }, error: null })

    expect(readCredential.mock.calls).toEqual(Array.from({ length: 5 }, () => ['authAdminKey', 'coach_auth']))
    expect(fetchRequest.mock.calls.map(([request, init]) => [String(request), init.method, init.body])).toEqual([
      [`${usersPath}?page=2&per_page=4`, 'GET', undefined],
      [usersPath, 'POST', JSON.stringify(attributes)],
      [`${usersPath}/${user.id}`, 'GET', undefined],
      [`${usersPath}/${user.id}`, 'PUT', JSON.stringify(attributes)],
      [`${usersPath}/${user.id}`, 'GET', undefined],
      [`${usersPath}/${user.id}`, 'DELETE', JSON.stringify({ should_soft_delete: true })],
    ])
    for (const [, init] of fetchRequest.mock.calls) {
      expect(init).toMatchObject({ cache: 'no-store', redirect: 'error' })
      const headers = new Headers(init.headers)
      expect(headers.get('apikey')).toBe(key)
      expect(headers.get('authorization')).toBe(`Bearer ${key}`)
    }
  })

  it('does not send a request for a user target outside the named Auth endpoint', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      // auth-js rejects an id that is not a UUID before any request; the fetch boundary stays as the second check.
      await expect(authAdmin.getUserById('fixture/unexpected')).rejects.toThrow()
      expect(fetchRequest).not.toHaveBeenCalled()
    } finally {
      errorLog.mockRestore()
    }
  })

  it('fails with the existing generic error path before sending a request when the credential is unavailable', async () => {
    readCredential.mockRejectedValueOnce(new CredentialUnavailableError())
    const result = authAdmin.getUserById(user.id)
    await expect(result).rejects.toThrow(/^Auth Admin unavailable$/)
    await expect(result).rejects.not.toBeInstanceOf(CredentialUnavailableError)
    expect(fetchRequest).not.toHaveBeenCalled()
  })
})
