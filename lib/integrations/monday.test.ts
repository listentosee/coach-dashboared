import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MondayClient } from './monday'
import { MondayError, mondayFailureDetail, mondayFailureReason } from './monday/errors'

const getColumnIds = vi.hoisted(() => vi.fn())

vi.mock('./monday/board-mapper', () => ({
  MondayBoardMapper: { getInstance: () => ({ getColumnIds }) },
}))

const profile = {
  email: 'fixture@example.invalid',
  fullName: 'Fixture Coach',
  firstName: 'Fixture',
  lastName: 'Coach',
  schoolName: 'Fixture School',
  mobileNumber: '+12025550169',
  division: 'High School',
  region: 'West',
}
const columns = new Map([
  ['Email', 'email'],
  ['First Name', 'first_name'],
  ['Last Name', 'last_name'],
  ['School Name', 'school'],
  ['Organization', 'organization'],
  ['Phone', 'phone'],
  ['Division', 'division'],
  ['Region', 'region'],
])
const fetchMock = vi.fn()

function response(data: unknown) {
  return Response.json({ data })
}

function emailPage(items: Array<{ id: string; column_values: Array<{ email: string }> }>, cursor: string | null = null) {
  return response({ boards: [{ items_page: { items, cursor } }] })
}

function requestAt(index: number) {
  const [url, options] = fetchMock.mock.calls[index]
  expect(url).toBe('https://api.monday.com/v2')
  expect(options.method).toBe('POST')
  const headers = new Headers(options.headers)
  expect(headers.get('Authorization')).toBe('fixture-token')
  expect(headers.get('API-Version')).toBe('2024-01')
  return { headers, ...JSON.parse(options.body) }
}

describe('MondayClient.upsertCoach', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubEnv('MONDAY_API_TOKEN', 'fixture-token')
    vi.stubEnv('MONDAY_BOARD_ID', '100')
    vi.stubGlobal('fetch', fetchMock)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    getColumnIds.mockResolvedValue(columns)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('creates a new item with structured identity columns when no email matches', async () => {
    fetchMock
      .mockResolvedValueOnce(emailPage([]))
      .mockResolvedValueOnce(response({ create_item: { id: '200' } }))

    await expect(new MondayClient().upsertCoach(profile)).resolves.toBe('200')

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const lookup = requestAt(0)
    expect(lookup.query).toContain('items_page')
    expect(lookup.variables).toMatchObject({
      boardId: '100',
      filter: { rules: [{ column_id: 'email', operator: 'contains_text', compare_value: [profile.email] }] },
    })
    const create = requestAt(1)
    expect(create.query).toContain('create_item')
    expect(create.headers.get('Idempotency-Key')).toMatch(/^[a-f0-9]{64}$/)
    expect(create.variables).toMatchObject({ boardId: '100', itemName: profile.fullName })
    expect(JSON.parse(create.variables.columnValues)).toEqual({
      email: { email: profile.email, text: profile.email },
      first_name: profile.firstName,
      last_name: profile.lastName,
      school: profile.schoolName,
      phone: { phone: profile.mobileNumber, countryShortName: 'US' },
      division: profile.division,
      region: profile.region,
    })
  })

  it('updates the exact email match regardless of status and rejects a partial match', async () => {
    fetchMock.mockResolvedValueOnce(emailPage([
      { id: '300', column_values: [{ email: 'other-fixture@example.invalid' }] },
      { id: '301', column_values: [{ email: 'FIXTURE@example.invalid' }] },
    ])).mockResolvedValueOnce(response({ change_multiple_column_values: { id: '301' } }))

    await expect(new MondayClient().upsertCoach(profile)).resolves.toBe('301')

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(requestAt(0).query).not.toMatch(/status/i)
    const update = requestAt(1)
    expect(update.query).toContain('change_multiple_column_values')
    expect(update.query).not.toContain('create_item')
    expect(update.variables.itemId).toBe('301')
  })

  it('updates a server-supplied item directly and falls back to the Organization column', async () => {
    getColumnIds.mockResolvedValueOnce(new Map([...columns].filter(([name]) => name !== 'School Name')))
    fetchMock.mockResolvedValueOnce(response({ change_multiple_column_values: { id: '400' } }))

    await expect(new MondayClient().upsertCoach({ ...profile, mondayCoachId: '400' })).resolves.toBe('400')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const update = requestAt(0)
    expect(update.query).toContain('change_multiple_column_values')
    expect(update.variables.itemId).toBe('400')
    expect(JSON.parse(update.variables.columnValues)).toMatchObject({ organization: profile.schoolName })
  })

  it('checks subsequent lookup pages before creating a duplicate', async () => {
    fetchMock
      .mockResolvedValueOnce(emailPage([], 'fixture-cursor'))
      .mockResolvedValueOnce(response({
        next_items_page: { items: [{ id: '500', column_values: [{ email: profile.email }] }], cursor: null },
      }))
      .mockResolvedValueOnce(response({ change_multiple_column_values: { id: '500' } }))

    await expect(new MondayClient().upsertCoach(profile)).resolves.toBe('500')

    expect(requestAt(1).query).toContain('next_items_page')
    expect(requestAt(1).variables.cursor).toBe('fixture-cursor')
    expect(requestAt(2).query).toContain('change_multiple_column_values')
  })

  it('throws on an HTTP failure without proceeding to a mutation', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }))

    const failure = new MondayClient().upsertCoach(profile)
    await expect(failure).rejects.toThrow('Monday API returned HTTP 503')
    await expect(failure).rejects.toMatchObject({ reason: 'http_503' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('throws a sanitized error for GraphQL errors returned on HTTP 200', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ errors: [{ message: 'fixture internal detail' }] }))

    const failure = new MondayClient().upsertCoach(profile)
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

    const error = await new MondayClient().upsertCoach(profile).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(MondayError)
    expect(mondayFailureReason(error)).toBe(reason)
    expect(mondayFailureReason(error)).not.toContain(profile.email)
  })

  it('names a non-JSON reply, a missing Email column and missing configuration', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>', { status: 200 }))
    await expect(new MondayClient().upsertCoach(profile)).rejects.toMatchObject({ reason: 'invalid_response' })

    getColumnIds.mockResolvedValueOnce(new Map())
    await expect(new MondayClient().upsertCoach(profile)).rejects.toMatchObject({ reason: 'missing_email_column' })

    vi.stubEnv('MONDAY_API_TOKEN', '')
    expect(() => new MondayClient()).toThrow(expect.objectContaining({ reason: 'missing_config' }))
  })
})

describe('Monday column errors', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubEnv('MONDAY_API_TOKEN', 'fixture-token')
    vi.stubEnv('MONDAY_BOARD_ID', '100')
    vi.stubGlobal('fetch', fetchMock)
    getColumnIds.mockResolvedValue(columns)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('reports the operation and the rejected column by identifier, never by value', async () => {
    fetchMock
      .mockResolvedValueOnce(emailPage([]))
      .mockResolvedValueOnce(Response.json({
        errors: [{
          message: `invalid value ${profile.mobileNumber} for ${profile.email}`,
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

    const error = await new MondayClient().upsertCoach(profile).catch((caught: unknown) => caught)
    expect(mondayFailureReason(error)).toBe('graphql_ColumnValueException')
    expect(mondayFailureDetail(error)).toEqual({
      operation: 'CreateCoach', columnId: 'phone_mk1', columnType: 'phone', validationCode: 'invalidPhone',
    })
    const logged = JSON.stringify([mondayFailureReason(error), mondayFailureDetail(error)])
    expect(logged).not.toContain(profile.mobileNumber)
    expect(logged).not.toContain(profile.email)
  })

  it('drops identifier fields that are not identifier-shaped', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({
      errors: [{ extensions: { code: 'ColumnValueException', error_data: { column_id: profile.email, column_type: 7 } } }],
    }))

    const error = await new MondayClient().upsertCoach(profile).catch((caught: unknown) => caught)
    expect(mondayFailureDetail(error)).toEqual({ operation: 'FindCoachByEmail' })
  })

  it('names the operation on an HTTP failure and gives nothing for foreign errors', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }))

    const error = await new MondayClient().upsertCoach(profile).catch((caught: unknown) => caught)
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
