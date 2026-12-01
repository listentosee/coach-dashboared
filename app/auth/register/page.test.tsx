// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import RegisterPage from './page'

const signInWithOtp = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase/client', () => ({ supabase: { auth: { signInWithOtp } } }))

const email = 'fixture-coach@example.invalid'
const fee = 'K-12 public school in Inland Empire (fee waived)'
const organization = 'CA Education Institution (In IE Region)'
const fetchMock = vi.fn()

function fillRegistration(shipping = 'Organization Address', experience = true) {
  fireEvent.change(screen.getByLabelText(/first name/i), { target: { value: 'Fixture' } })
  fireEvent.change(screen.getByLabelText(/last name/i), { target: { value: 'Coach' } })
  fireEvent.change(screen.getByLabelText(/coach email/i), { target: { value: email } })
  fireEvent.click(screen.getByLabelText(organization))
  fireEvent.click(within(screen.getByRole('group', { name: /ship coins/i })).getByLabelText(shipping))
  fireEvent.click(screen.getByLabelText('No'))
  if (experience) fireEvent.click(screen.getByLabelText('Cyber Coach'))
  fireEvent.change(screen.getByLabelText(/registration fee option/i), { target: { value: fee } })
}

async function submit() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send verification link' }))
  })
}

describe('coach registration form', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockResolvedValue(Response.json({ ok: true }))
    signInWithOtp.mockResolvedValue({ error: null })
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('sends the verification link with identity and registration fields only', async () => {
    render(<RegisterPage />)
    fillRegistration()

    await submit()

    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock.mock.calls[0][0]).toBe('/api/validation/email')
    expect(signInWithOtp).toHaveBeenCalledExactlyOnceWith({
      email,
      options: {
        shouldCreateUser: true,
        emailRedirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent('/auth/set-password?new=1')}`,
        data: {
          first_name: 'Fixture',
          last_name: 'Coach',
          mobile_number: '',
          organization_type: organization,
          live_scan_completed: false,
          mandated_reporter_completed: false,
          registration_meta: {
            experience: ['Cyber Coach'],
            participated_before: false,
            fee_option: fee,
            shipping_address_choice: 'Organization Address',
            comments: '',
            all_students_over_18: false,
          },
        },
      },
    })
    expect(screen.getByText('Check your email')).toBeTruthy()
  })

  it('requires and includes an alternate address only for Other shipping', async () => {
    render(<RegisterPage />)
    fillRegistration('Other')
    expect(screen.getByLabelText('Address')).toBeTruthy()

    await submit()
    expect(signInWithOtp).not.toHaveBeenCalled()
    expect(screen.getByText('Enter an address.')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Address'), { target: { value: 'Fixture address' } })
    fireEvent.change(screen.getByLabelText('City'), { target: { value: 'Fixture city' } })
    fireEvent.change(screen.getByLabelText('State/Province'), { target: { value: 'CA' } })
    fireEvent.change(screen.getByLabelText('ZIP/Postal code'), { target: { value: '00001' } })

    await submit()
    expect(signInWithOtp.mock.calls[0][0].options.data.registration_meta.alternate_address).toEqual({
      address: 'Fixture address', city: 'Fixture city', state: 'CA', zip: '00001',
    })
  })

  it('requires at least one experience option', async () => {
    render(<RegisterPage />)
    fillRegistration('Organization Address', false)

    await submit()

    expect(signInWithOtp).not.toHaveBeenCalled()
    expect(screen.getByText('Select at least one experience option.')).toBeTruthy()
  })
})
