import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readCredential } from '@/lib/secrets'
import { GET } from './route'

vi.mock('@/lib/secrets', () => ({ readCredential: vi.fn() }))

const fetchMock = vi.fn()
const lookup = (query: string, ip?: string) => GET(request(query, ip), {})
const fixture = {
  id: '12345',
  name: 'Fixture High School',
  street: '1 Fixture Road',
  city: 'Fixture City',
  zip: '00001',
  district: 'Fixture District',
}

function request(query: string, ip = '192.0.2.11') {
  return new NextRequest('https://example.invalid/api/public/schools?' + query, {
    headers: { 'x-vercel-forwarded-for': ip },
  })
}

function mondayResult(items: unknown[]) {
  return Response.json({ data: { boards: [{ items_page: { items } }] } })
}

describe('public school lookup', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal('fetch', fetchMock)
    vi.mocked(readCredential).mockResolvedValue('fixture-credential')
    fetchMock.mockImplementation(async () => mondayResult([]))
  })

  afterEach(() => vi.unstubAllGlobals())

  it.each(['', 'ab', 'x'.repeat(61)])('rejects a q of %j before credential or provider access', async q => {
    const response = await lookup(new URLSearchParams({ q }).toString())
    expect(response.status).toBe(422)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toMatchObject({ data: null, error: { code: 'VALIDATION_ERROR' } })
    expect(readCredential).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('uses the fixed California board query and returns only the six allowed fields', async () => {
    fetchMock.mockResolvedValueOnce(mondayResult([{
      id: fixture.id,
      name: fixture.name,
      email: 'fixture-admin@example.invalid',
      column_values: [
        { id: 'text_mktktyqh', text: fixture.street },
        { id: 'text_mktkzxa3', text: fixture.city },
        { id: 'text_mktky2z3', text: fixture.zip },
        { id: 'text_mktk9w1y', text: fixture.district },
        { id: 'fixture_private_admin', text: 'Fixture Administrator' },
      ],
    }]))
    const q = 'Fixture "High"'
    const query = new URLSearchParams({ q: '  ' + q + '  ', board: '1', state: 'NV', limit: '500', fields: 'email' })
    const response = await lookup(query.toString())
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ data: [fixture], error: null })
    expect(readCredential).toHaveBeenCalledExactlyOnceWith('mondayApi', 'coach_app')
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, options] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.monday.com/v2')
    expect(options).toMatchObject({
      method: 'POST', cache: 'no-store', redirect: 'error',
      headers: { Authorization: 'fixture-credential', 'API-Version': '2026-10' },
    })
    const payload = JSON.parse(options.body)
    expect(payload.query.replace(/\s+/g, ' ')).toContain('boards(ids: [9769607880]) { items_page(limit: 10, query_params: $filter)')
    expect(payload.query.match(/column_values\(ids: \[([^\]]+)\]\)/)?.[1].match(/"[^"]+"/g)).toEqual([
      '"text_mktktyqh"', '"text_mktkzxa3"', '"text_mktky2z3"', '"text_mktk9w1y"',
    ])
    expect(payload.query).not.toContain(q)
    expect(payload.variables).toEqual({
      filter: {
        operator: 'and',
        rules: [
          { column_id: 'name', operator: 'contains_text', compare_value: [q] },
          { column_id: 'text_mktk3n0d', operator: 'any_of', compare_value: ['CA'] },
        ],
      },
    })
  })

  it('enforces the existing public limit before a credential or provider call', async () => {
    for (let call = 0; call < 10; call++) {
      const response = await lookup('q=Fixture', '192.0.2.12')
      expect(response.status).toBe(200)
    }
    const limited = await lookup('q=Fixture', '192.0.2.12')
    expect(limited.status).toBe(429)
    expect(limited.headers.get('cache-control')).toBe('no-store')
    expect(await limited.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } })
    expect(fetchMock).toHaveBeenCalledTimes(10)
    expect(readCredential).toHaveBeenCalledTimes(10)
    expect((await lookup('q=Fixture', '192.0.2.13')).status).toBe(200)
  })

  it('maps a Monday error to a fixed code and message without provider detail', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({
      errors: [{ message: 'fixture-admin@example.invalid', extensions: { code: 'provider_detail' } }],
    }))
    const response = await lookup('q=Fixture', '192.0.2.14')
    expect(response.status).toBe(502)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({
      data: null,
      error: { code: 'SCHOOL_LOOKUP_FAILED', message: 'School lookup is unavailable.' },
    })
  })
})
