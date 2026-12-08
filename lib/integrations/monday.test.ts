import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { feeOptions, type RegistrationMetaV2 } from '@/lib/validation/coach-registration'
import { MondayClient } from './monday'
import { MONDAY_COACH_COLUMNS, type MondayCoachRecord } from './monday/coach-columns'
import { MondayError, mondayFailureDetail, mondayFailureReason } from './monday/errors'

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }))
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { warn } }))
vi.mock('./monday/board-mapper', () => {
  throw new Error('Coach upsert should use the fixed board columns')
})

const boardId = '9846525471'
const profile: MondayCoachRecord & { meta: RegistrationMetaV2 } = {
  email: 'fixture@example.invalid',
  fullName: 'Fixture Coach',
  firstName: 'Fixture',
  lastName: 'Coach',
  mobileNumber: '+12025550169',
  liveScanCompleted: false,
  mandatedReporterCompleted: false,
  meta: {
    version: 2,
    school: { name: 'Fixture School', street: '123 Example Avenue', city: 'Fixture City', state: 'CA', zip: '00001', district: 'Fixture District' },
    shipping_address_choice: 'Organization Address',
    participated_before: false,
    experience: ['Cyber Coach'],
    all_students_over_18: false,
    fee_option: feeOptions[0],
    comments: '',
  },
}
const fetchMock = vi.fn()

function response(data: unknown) {
  return Response.json({ data })
}

function exactPage(items: { id: string }[], cursor: string | null = null) {
  return response({ items_page_by_column_values: { items, cursor } })
}

function textPage(items: { id: string; column_values: { text: string }[] }[], cursor: string | null = null) {
  return response({ boards: [{ items_page: { items, cursor } }] })
}

function requestAt(index: number) {
  const [url, options] = fetchMock.mock.calls[index]
  expect(url).toBe('https://api.monday.com/v2')
  expect(options).toMatchObject({ method: 'POST', redirect: 'error', cache: 'no-store' })
  const headers = new Headers(options.headers)
  expect(headers.get('Authorization')).toBe('fixture-token')
  expect(headers.get('API-Version')).toBe('2026-10')
  return { headers, ...JSON.parse(options.body) }
}

describe('MondayClient.upsertCoach', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubEnv('MONDAY_BOARD_ID', boardId)
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('looks up by the normalized email text column and updates an existing item', async () => {
    fetchMock.mockResolvedValueOnce(exactPage([{ id: '301' }]))
      .mockResolvedValueOnce(response({ change_multiple_column_values: { id: '301' } }))

    await expect(new MondayClient('fixture-token').upsertCoach({ ...profile, email: '  FIXTURE@example.invalid  ' })).resolves.toBe('301')

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const lookup = requestAt(0)
    expect(lookup.query).toContain('items_page_by_column_values')
    expect(lookup.query).not.toMatch(/EmailValue|column_values\s*\{/)
    expect(lookup.variables).toEqual({
      boardId,
      columns: [{ column_id: 'text_mkttf3pv', column_values: [profile.email] }],
    })
    const update = requestAt(1)
    expect(update.query).toContain('change_multiple_column_values')
    expect(update.query).not.toContain('create_labels_if_missing')
    expect(update.variables.itemId).toBe('301')
    expect(JSON.parse(update.variables.columnValues)).toMatchObject({ text_mkttf3pv: profile.email })
  })

  it('creates an item named with the full name when neither lookup matches', async () => {
    fetchMock.mockResolvedValueOnce(exactPage([]))
      .mockResolvedValueOnce(textPage([{ id: 'partial', column_values: [{ text: 'xfixture@example.invalid' }] }]))
      .mockResolvedValueOnce(response({ create_item: { id: '200' } }))

    await expect(new MondayClient('fixture-token').upsertCoach(profile)).resolves.toBe('200')

    expect(fetchMock).toHaveBeenCalledTimes(3)
    const create = requestAt(2)
    expect(create.query).toContain('create_item')
    expect(create.query).not.toContain('create_labels_if_missing')
    expect(create.headers.get('Idempotency-Key')).toMatch(/^[a-f0-9]{64}$/)
    expect(create.variables).toMatchObject({ boardId, itemName: profile.fullName })
    expect(JSON.parse(create.variables.columnValues)).toMatchObject({
      text_mkttf3pv: profile.email,
      text_mkttvm6j: profile.meta.school?.name,
      phone: { phone: profile.mobileNumber, countryShortName: 'US' },
    })
  })

  it('omits every clear value when creating a new coach', async () => {
    fetchMock.mockResolvedValueOnce(exactPage([]))
      .mockResolvedValueOnce(textPage([]))
      .mockResolvedValueOnce(response({ create_item: { id: 'new' } }))

    await expect(new MondayClient('fixture-token').upsertCoach({ ...profile, mobileNumber: '' })).resolves.toBe('new')

    const values = JSON.parse(requestAt(2).variables.columnValues)
    expect(Object.values(values)).not.toContain(null)
    expect(values).not.toHaveProperty('phone')
    expect(values).not.toHaveProperty('dropdown_mktvb7nm')
    expect(values).not.toHaveProperty('text_mktza4ca')
  })

  it('clears school-only fields and blank phone and dropdown values when updating the Other branch', async () => {
    fetchMock.mockResolvedValueOnce(exactPage([{ id: 'returning' }]))
      .mockResolvedValueOnce(response({ change_multiple_column_values: { id: 'returning' } }))
    const returning: MondayCoachRecord = {
      ...profile,
      mobileNumber: '',
      meta: {
        ...profile.meta,
        school: undefined,
        organization: { name: 'Fixture Organization', street: '456 Example Avenue', city: 'Fixture City', zip: '00002' },
      },
    }

    await expect(new MondayClient('fixture-token').upsertCoach(returning)).resolves.toBe('returning')

    const values = JSON.parse(requestAt(1).variables.columnValues)
    expect(Object.keys(values).sort()).toEqual(Object.values(MONDAY_COACH_COLUMNS).sort())
    expect(values).toMatchObject({
      text_mkttvm6j: null,
      text_mkttdfpj: null,
      text_mktvd29t: null,
      phone: null,
      dropdown_mktvb7nm: null,
      text_mkttf3pv: profile.email,
      text: 'Fixture Organization',
      text_mkttdvrk: '00002',
    })
  })

  it('clears old scholarship and payment fields when updating to a waived fee', async () => {
    fetchMock.mockResolvedValueOnce(response({ change_multiple_column_values: { id: 'returning' } }))

    await expect(new MondayClient('fixture-token').upsertCoach({
      ...profile, mondayCoachId: 'returning',
    })).resolves.toBe('returning')

    expect(JSON.parse(requestAt(0).variables.columnValues)).toMatchObject({
      text_mktza4ca: null,
      text_mktz10ba: null,
      text_mktzk7y2: null,
      text_mktzz749: null,
      text_mktzba06: feeOptions[0],
      dropdown_mkwhth7p: { labels: ['Submitted'] },
    })
  })

  it('updates a whitespace-padded stored email without selecting a substring lookalike', async () => {
    fetchMock.mockResolvedValueOnce(exactPage([]))
      .mockResolvedValueOnce(textPage([
        { id: 'substring', column_values: [{ text: 'xfixture@example.invalid' }] },
        { id: 'padded', column_values: [{ text: '  Fixture@Example.INVALID ' }] },
      ]))
      .mockResolvedValueOnce(response({ change_multiple_column_values: { id: 'padded' } }))

    await expect(new MondayClient('fixture-token').upsertCoach(profile)).resolves.toBe('padded')

    expect(fetchMock).toHaveBeenCalledTimes(3)
    const fallback = requestAt(1)
    expect(fallback.query).toContain('... on TextValue')
    expect(fallback.query).toContain('column_values(ids: ["text_mkttf3pv"])')
    expect(fallback.variables).toEqual({
      boardId,
      filter: { rules: [{ column_id: 'text_mkttf3pv', compare_value: [profile.email], operator: 'contains_text' }] },
    })
    expect(requestAt(2).variables.itemId).toBe('padded')
  })

  it('updates the first exact match and warns with only the count, including subsequent pages', async () => {
    fetchMock.mockResolvedValueOnce(exactPage([{ id: 'first' }], 'cursor'))
      .mockResolvedValueOnce(response({ next_items_page: { items: [{ id: 'second' }], cursor: null } }))
      .mockResolvedValueOnce(response({ change_multiple_column_values: { id: 'first' } }))

    await expect(new MondayClient('fixture-token').upsertCoach(profile)).resolves.toBe('first')

    expect(requestAt(1).variables).toEqual({ cursor: 'cursor' })
    expect(requestAt(2).variables.itemId).toBe('first')
    expect(warn).toHaveBeenCalledExactlyOnceWith('Multiple Monday coach items matched registration', { count: 2 })
  })

  it('updates the first fallback match and warns with only the count', async () => {
    fetchMock.mockResolvedValueOnce(exactPage([]))
      .mockResolvedValueOnce(textPage([
        { id: 'first', column_values: [{ text: ' FIXTURE@EXAMPLE.INVALID' }] },
        { id: 'second', column_values: [{ text: 'fixture@example.invalid ' }] },
      ]))
      .mockResolvedValueOnce(response({ change_multiple_column_values: { id: 'first' } }))

    await expect(new MondayClient('fixture-token').upsertCoach(profile)).resolves.toBe('first')
    expect(requestAt(2).variables.itemId).toBe('first')
    expect(warn).toHaveBeenCalledExactlyOnceWith('Multiple Monday coach items matched registration', { count: 2 })
  })

  it('updates a server-supplied item directly', async () => {
    fetchMock.mockResolvedValueOnce(response({ change_multiple_column_values: { id: '400' } }))

    await expect(new MondayClient('fixture-token').upsertCoach({ ...profile, mondayCoachId: '400' })).resolves.toBe('400')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(requestAt(0).variables.itemId).toBe('400')
  })

  it('passes assistant registration options into the Monday column payload', async () => {
    fetchMock.mockResolvedValueOnce(response({ change_multiple_column_values: { id: '400' } }))

    await expect(new MondayClient('fixture-token').upsertCoach({ ...profile, mondayCoachId: '400' }, { assistant: true }))
      .resolves.toBe('400')

    expect(JSON.parse(requestAt(0).variables.columnValues)).toMatchObject({
      status5: { label: 'Ast. Coach' },
      dropdown_mkwhth7p: { labels: ['Submitted'] },
      text_mktzba06: null,
    })
  })

  it('updates only the Status column through the trusted stored item ID', async () => {
    fetchMock.mockResolvedValueOnce(response({ change_multiple_column_values: { id: '400' } }))

    await expect(new MondayClient('fixture-token').updateCoachStatus({
      itemId: '400', email: profile.email, status: 'Ast. Coach',
    })).resolves.toBeUndefined()

    expect(fetchMock).toHaveBeenCalledOnce()
    expect(requestAt(0).variables).toEqual({
      boardId, itemId: '400', columnValues: JSON.stringify({ status5: { label: 'Ast. Coach' } }),
    })
  })

  it('uses a normalized verified email when no item ID is stored and writes only Completed', async () => {
    fetchMock.mockResolvedValueOnce(exactPage([{ id: '401' }]))
      .mockResolvedValueOnce(response({ change_multiple_column_values: { id: '401' } }))

    await expect(new MondayClient('fixture-token').updateCoachStatus({
      email: '  FIXTURE@EXAMPLE.INVALID ', status: 'Completed',
    })).resolves.toBeUndefined()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(requestAt(0).variables).toEqual({
      boardId, columns: [{ column_id: MONDAY_COACH_COLUMNS.email, column_values: [profile.email] }],
    })
    expect(requestAt(1).variables).toEqual({
      boardId, itemId: '401', columnValues: JSON.stringify({ status5: { label: 'Completed' } }),
    })
  })

  it('reports one fixed failure without creating an item when no verified email lookup matches', async () => {
    fetchMock.mockResolvedValueOnce(exactPage([]))
      .mockResolvedValueOnce(textPage([]))

    await expect(new MondayClient('fixture-token').updateCoachStatus({
      email: profile.email, status: 'Ast. Coach',
    })).rejects.toMatchObject({ reason: 'no_item_returned', message: 'Monday coach item not found' })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(requestAt(1).query).not.toContain('mutation')
  })

  it('throws on an HTTP failure without proceeding to a mutation', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }))

    const failure = new MondayClient('fixture-token').upsertCoach(profile)
    await expect(failure).rejects.toThrow('Monday API returned HTTP 503')
    await expect(failure).rejects.toMatchObject({ reason: 'http_503' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('throws a sanitized error for GraphQL errors returned on HTTP 200', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ errors: [{ message: 'fixture internal detail' }] }))

    const failure = new MondayClient('fixture-token').upsertCoach(profile)
    await expect(failure).rejects.toThrow('Monday GraphQL request failed')
    await expect(failure).rejects.toMatchObject({ reason: 'graphql_error' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it.each([
    [{ errors: [{ message: profile.email, extensions: { code: 'UserUnauthorizedException' } }] }, 'graphql_UserUnauthorizedException'],
    [{ errors: [{ message: 'fixture', extensions: { code: profile.email } }] }, 'graphql_error'],
    [{ errors: [{ message: 'fixture', extensions: { code: 404 } }] }, 'graphql_error'],
    [{ data: null }, 'graphql_error'],
  ])('carries only an identifier-shaped provider code as the reason', async (body, reason) => {
    fetchMock.mockResolvedValueOnce(Response.json(body))

    const error = await new MondayClient('fixture-token').upsertCoach(profile).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(MondayError)
    expect(mondayFailureReason(error)).toBe(reason)
    expect(mondayFailureReason(error)).not.toContain(profile.email)
  })

  it('names a non-JSON reply, missing email and missing configuration', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>', { status: 200 }))
    await expect(new MondayClient('fixture-token').upsertCoach(profile)).rejects.toMatchObject({ reason: 'invalid_response' })

    await expect(new MondayClient('fixture-token').upsertCoach({ ...profile, email: ' ' }))
      .rejects.toMatchObject({ reason: 'missing_email_column' })

    expect(() => new MondayClient('')).toThrow(expect.objectContaining({ reason: 'missing_config' }))
    for (const configuredBoard of ['', '100']) {
      vi.stubEnv('MONDAY_BOARD_ID', configuredBoard)
      expect(() => new MondayClient('fixture-token')).toThrow(expect.objectContaining({ reason: 'missing_config' }))
    }
  })

  it('reports the operation and the rejected column by identifier, with no submitted value', async () => {
    fetchMock.mockResolvedValueOnce(exactPage([]))
      .mockResolvedValueOnce(textPage([]))
      .mockResolvedValueOnce(Response.json({
        errors: [{
          message: 'invalid value ' + profile.mobileNumber + ' for ' + profile.email,
          extensions: {
            code: 'ColumnValueException',
            error_data: {
              column_id: 'phone_mk1',
              column_type: 'phone',
              column_validation_error_code: 'invalidPhone',
              column_value: profile.mobileNumber,
              column_name: profile.email,
            },
          },
        }],
      }))

    const error = await new MondayClient('fixture-token').upsertCoach(profile).catch((caught: unknown) => caught)
    expect(mondayFailureReason(error)).toBe('graphql_ColumnValueException')
    expect(mondayFailureDetail(error)).toEqual({
      operation: 'CreateCoach', columnId: 'phone_mk1', columnType: 'phone', validationCode: 'invalidPhone',
    })
    const surfaced = JSON.stringify([String(error), mondayFailureReason(error), mondayFailureDetail(error)])
    expect(surfaced).not.toContain(profile.mobileNumber)
    expect(surfaced).not.toContain(profile.email)
  })

  it('drops identifier fields that are not identifier-shaped', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({
      errors: [{ extensions: { code: 'ColumnValueException', error_data: { column_id: profile.email, column_type: 7 } } }],
    }))

    const error = await new MondayClient('fixture-token').upsertCoach(profile).catch((caught: unknown) => caught)
    expect(mondayFailureDetail(error)).toEqual({ operation: 'FindCoachByEmail' })
  })

  it('names the operation on an HTTP failure and gives no detail for foreign errors', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }))

    const error = await new MondayClient('fixture-token').upsertCoach(profile).catch((caught: unknown) => caught)
    expect(mondayFailureDetail(error)).toEqual({ operation: 'FindCoachByEmail' })
    expect(mondayFailureDetail(new Error(profile.email))).toEqual({})
  })
})

describe('mondayFailureReason', () => {
  it('maps thrown values to fixed codes without reading their text', () => {
    expect(mondayFailureReason(new MondayError(profile.email, 'http_429'))).toBe('http_429')
    expect(mondayFailureReason(new TypeError('fetch failed'))).toBe('network_error')
    expect(mondayFailureReason(new TypeError(profile.email))).toBe('type_error')
    expect(mondayFailureReason(new DOMException(profile.email, 'TimeoutError'))).toBe('error_TimeoutError')
    expect(mondayFailureReason(new Error(profile.email))).toBe('unknown')
    expect(mondayFailureReason(profile.email)).toBe('unknown')
  })
})
