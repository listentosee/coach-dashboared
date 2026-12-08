import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCredentialReader, CredentialUnavailableError, readCredential } from './index'

const setup = vi.hoisted(() => ({
  createScopedServerClient: vi.fn(),
  rpc: vi.fn(),
  abortSignal: vi.fn(),
}))
import { ScopedIdentityUnavailableError } from '@/lib/supabase/scoped-token'
vi.mock('server-only', () => ({}))
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: setup.createScopedServerClient }))

beforeEach(() => {
  vi.resetAllMocks()
  setup.createScopedServerClient.mockResolvedValue({ rpc: setup.rpc })
  setup.rpc.mockReturnValue({ abortSignal: setup.abortSignal })
})
afterEach(() => vi.useRealTimers())

describe('fixed Vault reader', () => {
  it('uses the single RPC with the approved name and role', async () => {
    setup.abortSignal.mockResolvedValue({ data: 'synthetic', error: null })
    await expect(readCredential('turnstileVerify', 'coach_ingress')).resolves.toBe('synthetic')
    expect(setup.createScopedServerClient).toHaveBeenCalledWith('coach_ingress')
    expect(setup.rpc).toHaveBeenCalledWith('get_coach_secret', { p_name: 'TURNSTILE_SECRET_KEY' })
    expect(setup.abortSignal).toHaveBeenCalledWith(expect.any(AbortSignal))
  })

  it('refuses an invalid role or unknown operation before requesting identity', async () => {
    await expect(readCredential('turnstileVerify', 'coach_app')).rejects.toBeInstanceOf(CredentialUnavailableError)
    await expect(readCredential('constructor' as 'turnstileVerify', 'coach_ingress')).rejects.toBeInstanceOf(CredentialUnavailableError)
    expect(setup.createScopedServerClient).not.toHaveBeenCalled()
  })

  it.each([null, '', '   ', { secret: 'synthetic' }])('refuses missing or invalid value %j', async (data) => {
    setup.abortSignal.mockResolvedValue({ data, error: null })
    await expect(readCredential('turnstileVerify', 'coach_ingress')).rejects.toBeInstanceOf(CredentialUnavailableError)
  })

  it('redacts scoped identity and database failures', async () => {
    setup.createScopedServerClient.mockRejectedValueOnce(new Error('synthetic signer detail'))
    setup.abortSignal.mockResolvedValueOnce({ data: null, error: { message: 'synthetic database detail' } })
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(readCredential('turnstileVerify', 'coach_ingress')).rejects.toThrow(/^Credential unavailable$/)
    }
  })

  it('coalesces only identical in-flight reads in one operation and fetches fresh on the next invocation', async () => {
    setup.abortSignal.mockResolvedValue({ data: 'synthetic', error: null })
    const lookup = createCredentialReader()
    await Promise.all([
      lookup('sendgridMail', 'coach_app'),
      lookup('sendgridMail', 'coach_app'),
      lookup('sendgridMail', 'coach_admin'),
      readCredential('sendgridMail', 'coach_app'),
    ])
    expect(setup.rpc).toHaveBeenCalledTimes(3)
    await lookup('sendgridMail', 'coach_app')
    expect(setup.rpc).toHaveBeenCalledTimes(4)
  })

  it('reports a fixed failure stage without provider detail', async () => {
    await expect(readCredential('sendgridMail', 'coach_ingress')).rejects.toMatchObject({ stage: 'manifest' })
    setup.createScopedServerClient.mockRejectedValueOnce(new ScopedIdentityUnavailableError())
    await expect(readCredential('sendgridMail', 'coach_app')).rejects.toMatchObject({
      stage: 'identity', message: 'Credential unavailable',
    })
    setup.createScopedServerClient.mockRejectedValueOnce(new Error('synthetic signer detail'))
    await expect(readCredential('sendgridMail', 'coach_app')).rejects.toMatchObject({
      stage: 'unknown', message: 'Credential unavailable',
    })
    setup.abortSignal.mockResolvedValueOnce({ data: null, error: { message: 'synthetic database detail' } })
    await expect(readCredential('sendgridMail', 'coach_app')).rejects.toMatchObject({ stage: 'lookup' })
    setup.abortSignal.mockResolvedValueOnce({ data: ' ', error: null })
    await expect(readCredential('sendgridMail', 'coach_app')).rejects.toMatchObject({ stage: 'empty' })
  })

  it('clears failures so a retry reads again', async () => {
    setup.abortSignal
      .mockResolvedValueOnce({ data: null, error: { message: 'synthetic unavailable' } })
      .mockResolvedValueOnce({ data: 'synthetic', error: null })
    const lookup = createCredentialReader()
    await expect(lookup('turnstileVerify', 'coach_ingress')).rejects.toBeInstanceOf(CredentialUnavailableError)
    await expect(lookup('turnstileVerify', 'coach_ingress')).resolves.toBe('synthetic')
  })

  it('uses a total deadline and never calls Vault after a late identity', async () => {
    vi.useFakeTimers()
    let complete!: (client: { rpc: typeof setup.rpc }) => void
    setup.createScopedServerClient.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve }))
    const rejection = expect(readCredential('turnstileVerify', 'coach_ingress')).rejects.toBeInstanceOf(CredentialUnavailableError)
    await vi.advanceTimersByTimeAsync(5_000)
    await rejection
    complete({ rpc: setup.rpc })
    await Promise.resolve()
    expect(setup.rpc).not.toHaveBeenCalled()
  })

  it('aborts an in-flight database request by the same deadline', async () => {
    vi.useFakeTimers()
    setup.abortSignal.mockImplementationOnce(() => new Promise(() => {}))
    const rejection = expect(readCredential('turnstileVerify', 'coach_ingress')).rejects.toBeInstanceOf(CredentialUnavailableError)
    await vi.advanceTimersByTimeAsync(5_000)
    await rejection
    expect(setup.abortSignal.mock.calls[0]?.[0].aborted).toBe(true)
  })
})
