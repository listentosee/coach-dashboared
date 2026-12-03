import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from './route'

const mocks = vi.hoisted(() => ({
  createServerClient: vi.fn(),
  getServiceRoleSupabaseClient: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => mocks)

const fixtureRole = {
  element_identifier: 'DD-WRL-003',
  title: 'Secure Software Development',
  text: 'Builds software with security controls.',
}

const request = () => new NextRequest('https://dashboard.invalid/api/admin/nice-framework/seed', {
  method: 'POST',
})

describe('POST /api/admin/nice-framework/seed', () => {
  const upsert = vi.fn()
  const fetch = vi.fn()
  const getUser = vi.fn()
  const getProfile = vi.fn()

  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal('fetch', fetch)
    getUser.mockResolvedValue({ data: { user: { id: 'fixture-admin' } }, error: null })
    getProfile.mockResolvedValue({ data: { role: 'admin' }, error: null })
    mocks.createServerClient.mockReturnValue({
      auth: { getUser },
      from: () => ({ select: () => ({ eq: () => ({ single: getProfile }) }) }),
    })
    upsert.mockResolvedValue({ error: null })
    mocks.getServiceRoleSupabaseClient.mockReturnValue({ from: () => ({ upsert }) })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('wraps the successful count and writes only work roles', async () => {
    fetch.mockResolvedValue(Response.json({
      elements: [fixtureRole, { element_identifier: 'T0123', title: 'Unrelated task' }],
    }))
    const response = await POST(request(), {})
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ data: { success: true, count: 1 }, error: null })
    expect(upsert).toHaveBeenCalledExactlyOnceWith([{
      work_role_id: fixtureRole.element_identifier,
      title: fixtureRole.title,
      description: fixtureRole.text,
      category: 'DD',
    }], { onConflict: 'work_role_id' })
  })

  it('rejects an oversized batch before any write', async () => {
    fetch.mockResolvedValue(Response.json({
      elements: Array.from({ length: 257 }, (_, n) => ({
        ...fixtureRole,
        element_identifier: 'DD-WRL-' + (n + 1000),
      })),
    }))
    const response = await POST(request(), {})
    expect(response.status).toBe(422)
    expect(await response.json()).toEqual({
      data: null,
      error: { code: 'VALIDATION_ERROR', message: 'Invalid request data', details: ['too_big'] },
    })
    expect(upsert).not.toHaveBeenCalled()
  })

  it('reports only the issue code for oversized description text', async () => {
    const sourceText = 'source-only fixture description '.repeat(70)
    fetch.mockResolvedValue(Response.json({ elements: [{ ...fixtureRole, text: sourceText }] }))
    const response = await POST(request(), {})
    expect(response.status).toBe(422)
    expect(await response.json()).toEqual({
      data: null,
      error: { code: 'VALIDATION_ERROR', message: 'Invalid request data', details: ['too_big'] },
    })
    expect(upsert).not.toHaveBeenCalled()
  })
})
