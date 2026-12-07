// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REGISTRATION_SEASON } from '@/lib/constants/registration-season'
import { feeOptions, paymentChoiceOptions } from '@/lib/validation/coach-registration'
import RegisterPage from './page'

const reset = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase/client', () => ({ supabase: { auth: { signInWithOtp: vi.fn() } } }))
vi.mock('@/components/auth/turnstile-widget', () => ({
  TurnstileWidget: React.forwardRef(function MockWidget({
    onSuccess, onExpire, onError,
  }: { onSuccess: (token: string) => void; onExpire: () => void; onError: () => void }, ref) {
    React.useImperativeHandle(ref, () => ({ reset }))
    return <>
      <button type="button" onClick={() => onSuccess('fixture-captcha')}>Solve verification</button>
      <button type="button" onClick={onExpire}>Expire verification</button>
      <button type="button" onClick={onError}>Fail verification</button>
    </>
  }),
}))

const email = 'fixture-coach@example.invalid'
const fee = 'K-12 public school in Inland Empire (fee waived)'
const organization = 'CA Education Institution (In IE Region)'
const schoolName = 'Fixture School'
const fetchMock = vi.fn()
const school = {
  name: schoolName,
  street: 'Fixture street',
  city: 'Fixture city',
  state: 'CA',
  zip: '00001',
  district: 'Fixture district',
}

function changeField(label: string | RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

function fillSchool() {
  changeField(/school name/i, `  ${schoolName}  `)
  changeField(/school street address/i, school.street)
  changeField(/school city/i, school.city)
  changeField(/school state/i, school.state)
  changeField(/school zip/i, school.zip)
  changeField(/district/i, school.district)
}

function selectOrganizationType(value: string) {
  const group = screen.getByRole('group', { name: /organization type/i })
  fireEvent.click(within(group).getByLabelText(value))
}

function fillRegistration(shipping = 'Organization Address', experience = true, selectSchool = true, screening = true) {
  fireEvent.change(screen.getByLabelText(/first name/i), { target: { value: 'Fixture' } })
  fireEvent.change(screen.getByLabelText(/last name/i), { target: { value: 'Coach' } })
  fireEvent.change(screen.getByLabelText(/coach email/i), { target: { value: email } })
  if (selectSchool) {
    selectOrganizationType(organization)
    fillSchool()
  }
  fireEvent.click(within(screen.getByRole('group', { name: /ship coins/i })).getByLabelText(shipping))
  fireEvent.click(screen.getByLabelText('No'))
  if (experience) fireEvent.click(screen.getByLabelText('Cyber Coach'))
  fireEvent.change(screen.getByLabelText(/registration fee option/i), { target: { value: fee } })
  if (screening) {
    fireEvent.click(screen.getByLabelText(/completed a Live Scan/i))
    fireEvent.click(screen.getByLabelText(/Mandated Reporter training/i))
  }
}

function submitButton() {
  return screen.getByRole<HTMLButtonElement>('button', { name: 'Send verification link' })
}

function solveVerification() {
  fireEvent.click(screen.getByRole('button', { name: 'Solve verification' }))
}

async function submit() {
  await act(async () => {
    fireEvent.click(submitButton())
  })
}

describe('coach registration form', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockResolvedValue(Response.json({ ok: true }))
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('disables submission until solved and after expiry or widget error', async () => {
    render(<RegisterPage />)
    fillRegistration()

    expect(submitButton().disabled).toBe(true)
    solveVerification()
    expect(submitButton().disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Expire verification' }))
    expect(submitButton().disabled).toBe(true)
    solveVerification()
    fireEvent.click(screen.getByRole('button', { name: 'Fail verification' }))
    expect(submitButton().disabled).toBe(true)
    await submit()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('posts the v2 body and one token and shows the existing success screen', async () => {
    render(<RegisterPage />)
    fillRegistration()
    solveVerification()

    await submit()

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: expect.any(String),
    })
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      firstName: 'Fixture',
      lastName: 'Coach',
      email,
      mobileNumber: '',
      school: { ...school, region: '' },
      organizationType: organization,
      shipping: 'Organization Address',
      alternateAddress: '',
      participated: 'No',
      participationYears: [],
      experience: ['Cyber Coach'],
      feeOption: fee,
      comments: '',
      allStudentsOver18: false,
      liveScanCompleted: true,
      mandatedReporterCompleted: true,
      captchaToken: 'fixture-captcha',
    })
    expect(screen.getByText('Check your email')).toBeTruthy()
    expect(reset).toHaveBeenCalledOnce()
  })

  it.each([false, true])('fills school details, keeps fields editable, and clears the ID on a name edit (%s)', async editName => {
    const found = {
      id: '12345', name: 'Fixture Academy', street: 'New Fixture Street', city: 'New Fixture City',
      zip: '00002', district: 'New Fixture District',
    }
    fetchMock.mockImplementation(async url => url === '/api/public/schools?q=Fix'
      ? Response.json({ data: [found], error: null })
      : Response.json({ data: { ok: true }, error: null }))
    render(<RegisterPage />)
    fillRegistration()
    changeField(/school name/i, 'Fi')
    expect(fetchMock).not.toHaveBeenCalled()
    changeField(/school name/i, 'Fix')
    expect(fetchMock).not.toHaveBeenCalled()
    const option = await screen.findByRole('option', { name: /fixture academy/i })
    if (editName) {
      fireEvent.click(option)
    } else {
      const input = screen.getByRole('combobox', { name: /school name/i })
      fireEvent.keyDown(input, { key: 'ArrowDown' })
      fireEvent.keyDown(input, { key: 'Enter' })
    }
    expect(screen.getByLabelText<HTMLInputElement>(/school name/i).value).toBe(found.name)
    expect(screen.getByLabelText<HTMLInputElement>(/school street address/i).value).toBe(found.street)
    expect(screen.getByLabelText<HTMLInputElement>(/school city/i).value).toBe(found.city)
    expect(screen.getByLabelText<HTMLInputElement>(/school zip/i).value).toBe(found.zip)
    expect(screen.getByLabelText<HTMLInputElement>(/district/i).value).toBe(found.district)
    expect(screen.getByLabelText<HTMLInputElement>(/school state/i).value).toBe('CA')
    changeField(/school street address/i, 'Edited Fixture Street')
    if (editName) changeField(/school name/i, 'Manual Fixture Name')
    solveVerification()
    await submit()
    const post = fetchMock.mock.calls.find(([url]) => url === '/api/auth/register')
    expect(JSON.parse(post![1].body).school).toEqual({
      name: editName ? 'Manual Fixture Name' : found.name,
      street: 'Edited Fixture Street',
      city: found.city,
      zip: found.zip,
      district: found.district,
      state: 'CA',
      region: '',
      ...(!editName && { monday_school_id: found.id }),
    })
  })

  it.each(['', '   '])('refuses a school name of %j before sending the form', async value => {
    render(<RegisterPage />)
    fillRegistration()
    fireEvent.change(screen.getByLabelText(/school name/i), { target: { value } })
    solveVerification()

    await submit()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toBe('Enter a name.')
  })

  it('clears and resets a failed attempt without losing the registration data', async () => {
    fetchMock.mockResolvedValue(Response.json({ error: 'fixture server detail' }, { status: 403 }))
    render(<RegisterPage />)
    fillRegistration()
    solveVerification()

    await submit()

    expect(screen.getByText(/verification failed/i)).toBeTruthy()
    expect(submitButton().disabled).toBe(true)
    expect(screen.getByLabelText<HTMLInputElement>(/coach email/i).value).toBe(email)
    expect(reset).toHaveBeenCalledOnce()
  })

  it('does not reuse the token on concurrent form submissions', async () => {
    let finish!: (value: Response) => void
    fetchMock.mockReturnValue(new Promise<Response>((resolve) => { finish = resolve }))
    render(<RegisterPage />)
    fillRegistration()
    solveVerification()
    const form = submitButton().form!

    await act(async () => {
      fireEvent.submit(form)
      fireEvent.submit(form)
    })

    expect(fetchMock).toHaveBeenCalledOnce()
    await act(async () => finish(Response.json({ ok: true })))
  })

  it('requires and includes an alternate address only for Other shipping', async () => {
    render(<RegisterPage />)
    fillRegistration('Other')
    solveVerification()

    await submit()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.getByText('Enter the alternate mailing address.')).toBeTruthy()

    changeField(/alternate address for mailing/i, 'Fixture address')

    await submit()
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).alternateAddress).toBe('Fixture address')
  })

  it('requires at least one experience option', async () => {
    render(<RegisterPage />)
    fillRegistration('Organization Address', false)
    solveVerification()

    await submit()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.getByText('Select at least one experience option.')).toBeTruthy()
  })

  it('blocks submission until Live Scan and Mandated Reporter are confirmed for minors', async () => {
    render(<RegisterPage />)
    fillRegistration('Organization Address', true, true, false)
    solveVerification()
    await submit()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.getByText(/confirm your Live Scan/i)).toBeTruthy()
    expect(screen.getByText(/confirm your Mandated Reporter training/i)).toBeTruthy()
  })

  it('shows the year-round greeting and no season dates', () => {
    render(<RegisterPage />)
    expect(screen.getByText('Welcome, coach!').tagName).toBe('STRONG')
    expect(screen.getByText(/practice for competitions throughout the year\./)).toBeTruthy()
    expect(screen.queryByText(/registration deadline/i)).toBeNull()
    expect(screen.queryByText(/\b20\d\d\b/)).toBeNull()
  })

  it('shows school fields for CA Education and organization fields for Other', () => {
    render(<RegisterPage />)
    expect(screen.queryByLabelText(/school name/i)).toBeNull()
    expect(screen.queryByLabelText(/organization mailing street address/i)).toBeNull()

    selectOrganizationType(organization)
    expect(screen.getByLabelText(/school name/i)).toBeTruthy()
    expect(screen.getByLabelText(/district/i)).toBeTruthy()
    expect(screen.getByLabelText('Region')).toBeTruthy()
    expect(screen.queryByLabelText(/organization mailing street address/i)).toBeNull()

    selectOrganizationType('Other')
    expect(screen.queryByLabelText(/school name/i)).toBeNull()
    expect(screen.getByLabelText(/^organization \*/i)).toBeTruthy()
    expect(screen.getByLabelText(/organization mailing street address/i)).toBeTruthy()
    expect(screen.getByLabelText(/organization city/i)).toBeTruthy()
    expect(screen.getByLabelText(/organization zip/i)).toBeTruthy()
  })

  it('drops the first branch answers after switching organization type', async () => {
    render(<RegisterPage />)
    fillRegistration('Organization Address', true, false)
    selectOrganizationType('Other')
    changeField(/^organization \*/i, 'Fixture organization')
    changeField(/organization mailing street address/i, 'Fixture organization street')
    changeField(/organization city/i, 'Fixture organization city')
    changeField(/organization zip/i, '00002')

    selectOrganizationType(organization)
    fillSchool()
    solveVerification()
    await submit()

    expect(fetchMock).toHaveBeenCalledOnce()
    const posted = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(posted.school).toEqual({ ...school, region: '' })
    expect(posted).not.toHaveProperty('organization')
  })

  it('shows participation years only after Yes and clears them on No', () => {
    render(<RegisterPage />)
    expect(screen.queryByText('Participation Years')).toBeNull()
    fireEvent.click(screen.getByLabelText('Yes'))
    const option = screen.getByLabelText<HTMLInputElement>('2025')
    fireEvent.click(option)
    expect(option.checked).toBe(true)
    fireEvent.click(screen.getByLabelText('No'))
    expect(screen.queryByLabelText('2025')).toBeNull()
    fireEvent.click(screen.getByLabelText('Yes'))
    expect(screen.getByLabelText<HTMLInputElement>('2025').checked).toBe(false)
  })

  it('shows the full Live Scan and Mandated Reporter language only while over-18 is unchecked', () => {
    render(<RegisterPage />)
    const scan = 'I have completed a Live Scan for the organization I coach for.'
    const training = 'I have completed Mandated Reporter training within the past 2 years.'
    expect(screen.getByLabelText(scan)).toBeTruthy()
    expect(screen.getByLabelText(training)).toBeTruthy()
    const adult = screen.getByLabelText('All Students are Over 18 Years Old')
    fireEvent.click(adult)
    expect(screen.queryByLabelText(scan)).toBeNull()
    expect(screen.queryByLabelText(training)).toBeNull()
    fireEvent.click(adult)
    expect(screen.getByLabelText(scan)).toBeTruthy()
    expect(screen.getByLabelText(training)).toBeTruthy()
  })

  it('posts the Other branch and drops scholarship answers when payment is chosen', async () => {
    render(<RegisterPage />)
    fillRegistration('Organization Address', true, false)
    selectOrganizationType('Other')
    changeField(/^organization \*/i, 'Fixture organization')
    changeField(/organization mailing street address/i, 'Fixture organization street')
    changeField(/organization city/i, 'Fixture organization city')
    changeField(/organization zip/i, '00002')
    changeField(/registration fee option/i, feeOptions[1])
    changeField(/payment choice/i, paymentChoiceOptions[0])
    changeField(/scholarship amount/i, '$500 for 1 Coach')
    changeField(/reason for needing a scholarship/i, 'Fixture scholarship reason')
    changeField(/other funding sources sought/i, 'Fixture funding sources')
    changeField(/payment choice/i, paymentChoiceOptions[1])

    solveVerification()
    await submit()

    expect(fetchMock).toHaveBeenCalledOnce()
    const posted = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(posted).toMatchObject({
      organizationType: 'Other',
      organization: {
        name: 'Fixture organization',
        street: 'Fixture organization street',
        city: 'Fixture organization city',
        zip: '00002',
      },
      feeOption: feeOptions[1],
      paymentChoice: paymentChoiceOptions[1],
    })
    expect(posted).not.toHaveProperty('school')
    expect(posted).not.toHaveProperty('scholarship')
  })

  it('shows payment and scholarship fields only for their fee paths', () => {
    render(<RegisterPage />)
    changeField(/registration fee option/i, feeOptions[0])
    expect(screen.queryByLabelText(/payment choice/i)).toBeNull()

    changeField(/registration fee option/i, feeOptions[1])
    changeField(/payment choice/i, paymentChoiceOptions[0])
    expect(screen.getByLabelText(/scholarship amount/i)).toBeTruthy()
    expect(screen.getByLabelText(/reason for needing a scholarship/i)).toBeTruthy()
    expect(screen.getByLabelText(/other funding sources sought/i)).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Registration Payment Site' })).toBeNull()

    changeField(/payment choice/i, paymentChoiceOptions[1])
    expect(screen.queryByLabelText(/scholarship amount/i)).toBeNull()
    const paymentLink = screen.getByRole('link', { name: 'Registration Payment Site' })
    expect(paymentLink.getAttribute('href')).toBe(REGISTRATION_SEASON.paymentUrl)
    expect(paymentLink.getAttribute('target')).toBe('_blank')
    expect(paymentLink.getAttribute('rel')).toBe('noopener noreferrer')

    changeField(/registration fee option/i, feeOptions[0])
    expect(screen.queryByLabelText(/payment choice/i)).toBeNull()
    expect(screen.queryByRole('link', { name: 'Registration Payment Site' })).toBeNull()
  })
})
