// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ConfirmPage, { dynamic, metadata } from './page'

const mocks = vi.hoisted(() => ({
  headers: vi.fn(),
  redirect: vi.fn(),
  log: vi.fn(),
  createServerClient: vi.fn(),
  getServiceRoleSupabaseClient: vi.fn(),
  verifyOtp: vi.fn(),
}))

vi.mock('next/headers', () => ({ headers: mocks.headers }))
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }))
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { info: mocks.log } }))
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: mocks.createServerClient,
  getServiceRoleSupabaseClient: mocks.getServiceRoleSupabaseClient,
}))
vi.mock('@supabase/ssr', () => ({ createServerClient: mocks.createServerClient }))

const loginError = '/auth/login?error=auth_callback_failed'

beforeEach(() => {
  vi.resetAllMocks()
  mocks.headers.mockResolvedValue(new Headers({
    'x-vercel-ip-country': 'US',
    'x-vercel-ip-country-region': 'CA',
  }))
  mocks.redirect.mockImplementation(() => { throw new Error('Redirect fixture') })
  mocks.createServerClient.mockReturnValue({ auth: { verifyOtp: mocks.verifyOtp } })
})

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
})

describe('/auth/confirm page', () => {
  it('presents a valid link without calling Supabase or sending the link hash to the logger', async () => {
    vi.stubEnv('NEXT_PUBLIC_TURNSTILE_SITE_KEY', '')
    const token = 'synthetic-email-token'
    const next = '/auth/set-password?new=1'
    const page = await ConfirmPage({ searchParams: Promise.resolve({ type: 'email', token_hash: token, next }) })
    render(page)

    expect(screen.getByRole('heading', { name: 'Confirm your email' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Confirm email' })).toBeTruthy()
    expect(mocks.log).toHaveBeenCalledExactlyOnceWith('auth_confirm', {
      type: 'email', outcome: 'presented', country: 'US', region: 'CA',
    })
    expect(mocks.createServerClient).not.toHaveBeenCalled()
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled()
    expect(mocks.verifyOtp).not.toHaveBeenCalled()
    expect(mocks.redirect).not.toHaveBeenCalled()
  })

  it('uses the recovery wording and presents the retry instruction when requested', async () => {
    vi.stubEnv('NEXT_PUBLIC_TURNSTILE_SITE_KEY', '')
    const page = await ConfirmPage({
      searchParams: Promise.resolve({ type: 'recovery', token_hash: 'synthetic-recovery-token', retry: '1' }),
    })
    render(page)

    expect(screen.getByRole('heading', { name: 'Reset your password' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe('Verification failed. Try again.')
    expect(mocks.log).toHaveBeenCalledExactlyOnceWith('auth_confirm', {
      type: 'recovery', outcome: 'presented', country: 'US', region: 'CA',
    })
  })

  it.each([
    [{ type: 'recovery' }, 'recovery'],
    [{ type: 'arbitrary', token_hash: 'synthetic-email-token' }, 'unknown'],
    [{ type: 'email', token_hash: ['first-fixture-token', 'second-fixture-token'] }, 'email'],
  ] satisfies [Record<string, string | string[]>, string][])('redirects a malformed link to the login error', async (searchParams, type) => {
    await expect(ConfirmPage({ searchParams: Promise.resolve(searchParams) })).rejects.toThrow('Redirect fixture')

    expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith(loginError)
    expect(mocks.log).toHaveBeenCalledExactlyOnceWith('auth_confirm', {
      type, outcome: 'malformed', country: 'US', region: 'CA',
    })
    expect(mocks.createServerClient).not.toHaveBeenCalled()
    expect(mocks.verifyOtp).not.toHaveBeenCalled()
  })

  it('opts out of prerendering, referrers, and indexing', () => {
    expect(dynamic).toBe('force-dynamic')
    expect(metadata).toMatchObject({
      referrer: 'no-referrer',
      robots: { index: false, follow: false },
    })
  })
})
