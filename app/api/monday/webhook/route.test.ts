import { NextRequest, NextResponse } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from './route'

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  readCredential: vi.fn(),
  rateLimit: vi.fn(),
  warn: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/supabase/server', () => ({
  getServiceRoleSupabaseClient: () => ({ from: mocks.from }),
}))
vi.mock('@/lib/secrets', () => ({ readCredential: mocks.readCredential }))
vi.mock('@/lib/api/public-rate-limit', () => ({ rejectPublicRateLimit: mocks.rateLimit }))
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { warn: mocks.warn } }))

const boardId = '9846525471'
const pulseId = '12345'
const event = { boardId: Number(boardId), pulseId: Number(pulseId), value: { label: { text: 'Completed' } } }
const profile = { id: 'coach-fixture', email: 'profile@example.invalid', last_name: 'Fixture', disabled_at: null }
const ignored = { result: 'ignored' }
const fetchMock = vi.fn()
const profileQuery = { select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn(), update: vi.fn() }
const approvalQuery = { eq: vi.fn(), is: vi.fn(), select: vi.fn(), maybeSingle: vi.fn() }
const receiptQuery = { select: vi.fn(), eq: vi.fn(), limit: vi.fn(), insert: vi.fn() }

function request(body: unknown = { event }, key = '?key=fixture-key') {
  return new NextRequest('https://example.invalid/api/monday/webhook' + key, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

function mondayItem(statusText: string, itemBoardId = boardId) {
  return Response.json({ data: { items: [{ board: { id: itemBoardId }, column_values: [{ text: statusText }] }] } })
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('fetch', fetchMock)
  vi.stubEnv('MONDAY_BOARD_ID', boardId)
  vi.stubEnv('SENDGRID_FROM_EMAIL', 'sender@example.invalid')
  mocks.readCredential.mockImplementation(async (operation: string) =>
    operation === 'mondayWebhookVerify' ? 'fixture-key' : 'fixture-provider-token',
  )
  mocks.rateLimit.mockReturnValue(null)
  mocks.from.mockImplementation(table => table === 'profiles' ? profileQuery : receiptQuery)
  profileQuery.select.mockReturnThis()
  profileQuery.eq.mockReturnThis()
  profileQuery.maybeSingle.mockResolvedValue({ data: profile, error: null })
  profileQuery.update.mockReturnValue(approvalQuery)
  approvalQuery.eq.mockReturnThis()
  approvalQuery.is.mockReturnThis()
  approvalQuery.select.mockReturnThis()
  approvalQuery.maybeSingle.mockResolvedValue({ data: { id: profile.id }, error: null })
  receiptQuery.select.mockReturnThis()
  receiptQuery.eq.mockReturnThis()
  receiptQuery.limit.mockResolvedValue({ data: [], error: null })
  receiptQuery.insert.mockResolvedValue({ error: null })
  fetchMock.mockImplementation(async (url: string) => url === 'https://api.monday.com/v2'
    ? mondayItem('Completed')
    : new Response(null, { status: 202 }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('Monday coach welcome webhook', () => {
  it.each(['', '?key=another-key', '?key=not-the-same-length'])('rejects a missing or wrong key before reading the body (%s)', async key => {
    const req = request({ event }, key)
    const json = vi.spyOn(req, 'json')
    expect((await POST(req)).status).toBe(401)
    expect(json).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rate limits before reading credentials or the body', async () => {
    const req = request()
    const json = vi.spyOn(req, 'json')
    mocks.rateLimit.mockReturnValue(NextResponse.json({}, { status: 429 }))
    expect((await POST(req)).status).toBe(429)
    expect(mocks.rateLimit).toHaveBeenCalledWith(req, 'monday-webhook', { maxRequests: 120, windowMs: 60000 })
    expect(mocks.readCredential).not.toHaveBeenCalled()
    expect(json).not.toHaveBeenCalled()
  })

  it('returns 503 for an unavailable verifier', async () => {
    mocks.readCredential.mockRejectedValueOnce(new Error('fixture provider detail'))
    expect((await POST(request())).status).toBe(503)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('echoes the challenge without touching the board or database', async () => {
    const response = await POST(request({ challenge: 'fixture-challenge' }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ challenge: 'fixture-challenge' })
    expect(mocks.readCredential).toHaveBeenCalledWith('mondayWebhookVerify', 'coach_ingress')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(mocks.from).not.toHaveBeenCalled()
  })

  it.each([{ event: {} }, { event: { boardId, pulseId: '123x' } }])('ignores malformed event IDs', async payload => {
    const response = await POST(request(payload))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(ignored)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    ['ignores the event label when the live Status is different', 'Scholarship Approval', boardId],
    ['ignores a Completed item on the wrong board', 'Completed', '123'],
  ])('%s', async (_label, status, responseBoardId) => {
    fetchMock.mockResolvedValueOnce(mondayItem(status, responseBoardId))
    const response = await POST(request())
    expect(await response.json()).toEqual(ignored)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(mocks.from).not.toHaveBeenCalled()
  })

  it('retries a failed Monday lookup without querying recipients', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }))
    expect((await POST(request())).status).toBe(502)
    expect(mocks.from).not.toHaveBeenCalled()
  })

  it('requires a finalized v2 coach before checking receipts', async () => {
    profileQuery.maybeSingle.mockResolvedValueOnce({ data: null, error: null })
    const response = await POST(request())
    expect(await response.json()).toEqual(ignored)
    expect(profileQuery.eq.mock.calls).toEqual([
      ['monday_coach_id', pulseId], ['role', 'coach'],
      ['coach_registration_pending', false], ['registration_meta->>version', '2'],
    ])
    expect(receiptQuery.select).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('approves a repeat Completed without sending if a persisted receipt exists', async () => {
    receiptQuery.limit.mockResolvedValueOnce({ data: [{ id: 1 }], error: null })
    expect(await (await POST(request())).json()).toEqual(ignored)
    expect(profileQuery.update).toHaveBeenCalledExactlyOnceWith({ is_approved: true })
    expect(approvalQuery.maybeSingle).toHaveBeenCalledBefore(receiptQuery.select)
    expect(receiptQuery.eq.mock.calls).toEqual([
      ['user_id', profile.id], ['action', 'coach_registration_email_sent'], ['metadata->>kind', 'welcome'],
    ])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(receiptQuery.insert).not.toHaveBeenCalled()
  })

  it('sends to the profile email and records the welcome after provider acceptance', async () => {
    const response = await POST(request({ event: { boardId, pulseId } }))
    expect(response.status).toBe(200)
    expect(mocks.readCredential).toHaveBeenCalledWith('mondayApi', 'coach_app')
    const [mondayCall, mailCall] = fetchMock.mock.calls
    const monday = JSON.parse(mondayCall[1].body)
    expect(monday.variables).toEqual({ itemId: pulseId })
    expect(monday.query).toContain('board { id }')
    expect(monday.query).toContain('"status5"')
    expect(profileQuery.update).toHaveBeenCalledExactlyOnceWith({ is_approved: true })
    expect(approvalQuery.eq).toHaveBeenCalledExactlyOnceWith('id', profile.id)
    expect(approvalQuery.is).toHaveBeenCalledExactlyOnceWith('disabled_at', null)
    expect(approvalQuery.maybeSingle.mock.invocationCallOrder[0]).toBeLessThan(fetchMock.mock.invocationCallOrder[1])
    expect(mailCall[0]).toBe('https://api.sendgrid.com/v3/mail/send')
    expect(JSON.parse(mailCall[1].body)).toMatchObject({
      subject: 'Ready, Set, Go Coaches!!!',
      personalizations: [{ to: [{ email: profile.email }] }],
    })
    expect(receiptQuery.insert).toHaveBeenCalledWith({
      user_id: profile.id, action: 'coach_registration_email_sent',
      entity_type: 'coach', entity_id: profile.id, metadata: { kind: 'welcome' },
    })
    expect(fetchMock.mock.invocationCallOrder[1]).toBeLessThan(receiptQuery.insert.mock.invocationCallOrder[0])
  })

  it('returns 502 and sends nothing if the approval write fails', async () => {
    approvalQuery.maybeSingle.mockResolvedValueOnce({ data: null, error: new Error(profile.email) })

    expect((await POST(request())).status).toBe(502)
    expect(receiptQuery.select).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(mocks.warn.mock.calls).toEqual([
      ['Monday welcome webhook', { reason: 'approval_write_failed' }],
    ])
  })

  it('ignores a disabled coach before writing approval or checking the receipt', async () => {
    profileQuery.maybeSingle.mockResolvedValueOnce({ data: { ...profile, disabled_at: '2026-12-06T00:00:00Z' }, error: null })

    const response = await POST(request())
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(ignored)
    expect(profileQuery.update).not.toHaveBeenCalled()
    expect(receiptQuery.select).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('ignores a coach disabled between the lookup and the approval write', async () => {
    approvalQuery.maybeSingle.mockResolvedValueOnce({ data: null, error: null })

    const response = await POST(request())
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(ignored)
    expect(approvalQuery.is).toHaveBeenCalledExactlyOnceWith('disabled_at', null)
    expect(receiptQuery.select).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('returns 502 without a receipt when the send fails and logs no provider text', async () => {
    fetchMock.mockResolvedValueOnce(mondayItem('Completed'))
    fetchMock.mockResolvedValueOnce(new Response('Provider rejected profile@example.invalid (Fixture)', { status: 400 }))
    expect((await POST(request())).status).toBe(502)
    expect(receiptQuery.insert).not.toHaveBeenCalled()
    expect(mocks.warn.mock.calls).toEqual([
      ['Monday welcome webhook', { reason: 'welcome_send_failed' }],
    ])
  })

  it('acknowledges a successful send even if the receipt fails and logs no PII', async () => {
    receiptQuery.insert.mockResolvedValueOnce({ error: new Error(profile.email) })
    expect((await POST(request())).status).toBe(200)
    expect(mocks.warn.mock.calls).toEqual([
      ['Monday welcome webhook', { reason: 'welcome_receipt_write_failed' }],
    ])
  })
})
