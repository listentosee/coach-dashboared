import { AuthApiError, AuthSessionMissingError } from '@supabase/supabase-js'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from './route'

const { createServerClient, logError } = vi.hoisted(() => ({ createServerClient: vi.fn(), logError: vi.fn() }))
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: logError } }))
vi.mock('@/lib/supabase/server', () => ({ createServerClient }))

const legacyKey = 'fixture-uploader/fixture file.png'

function request(path: string) {
  return new NextRequest(`http://localhost/api/messaging/file?path=${encodeURIComponent(path)}`)
}

describe('GET /api/messaging/file', () => {
  const getUser = vi.fn()
  const from = vi.fn()
  const download = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    getUser.mockResolvedValue({ data: { user: { id: 'fixture-viewer' } }, error: null })
    download.mockResolvedValue({ data: new Blob(['fixture'], { type: 'image/png' }), error: null })
    from.mockReturnValue({ download })
    createServerClient.mockReturnValue({ auth: { getUser }, storage: { from } })
  })

  it.each([null, new AuthSessionMissingError()])('quietly refuses anonymous downloads before accessing Storage (%s)', async (error) => {
    getUser.mockResolvedValue({ data: { user: null }, error })

    const response = await GET(request(legacyKey), {})

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ data: null, error: { code: 'NOT_AUTHENTICATED', message: "Authentication required" } })
    expect(logError).not.toHaveBeenCalled()
    expect(download).not.toHaveBeenCalled()
  })

  it('logs an unexpected authentication error with only safe diagnostics', async () => {
    const error = new AuthApiError('Synthetic private auth error', 503, 'fixture-private-code')
    getUser.mockResolvedValue({ data: { user: null }, error })

    const response = await GET(request(legacyKey), {})

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ data: null, error: { code: 'NOT_AUTHENTICATED', message: "Authentication required" } })
    expect(logError).toHaveBeenCalledExactlyOnceWith('Messaging file authentication failed', { errorName: 'AuthApiError' })
    expect(download).not.toHaveBeenCalled()
  })

  it('uses the verified session and exact compatible legacy key', async () => {
    const response = await GET(request(legacyKey), {})

    expect(response.status).toBe(200)
    expect(from).toHaveBeenCalledExactlyOnceWith('messages')
    expect(download).toHaveBeenCalledExactlyOnceWith(legacyKey)
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(response.headers.get('content-disposition')).toBe(
      `inline; filename="fixture file.png"; filename*=UTF-8''fixture%20file.png`,
    )
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.text()).toBe('fixture')
  })

  it('serves active media types as downloads', async () => {
    download.mockResolvedValue({ data: new Blob(['fixture'], { type: 'image/svg+xml' }), error: null })

    const response = await GET(request('fixture-uploader/fixture.svg'), {})

    expect(response.headers.get('content-type')).toBe('application/octet-stream')
    expect(response.headers.get('content-disposition')).toMatch(/^attachment;/)
  })

  it('obscures an unrelated member’s denial as a missing attachment', async () => {
    download.mockResolvedValue({ data: null, error: { name: 'fixture-private-name', code: '42501', details: legacyKey, message: 'Synthetic private error' } })

    const response = await GET(request(legacyKey), {})

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Not found" } })
    expect(logError).toHaveBeenCalledExactlyOnceWith('Messaging file storage read failed', { errorName: 'Error', errorCode: '42501' })
  })

  it('rejects ambiguous path input before a Storage read', async () => {
    const url = new URL(request(legacyKey).url)
    url.searchParams.append('path', 'fixture-other/other.png')

    expect((await GET(new NextRequest(url), {})).status).toBe(400)
    expect(download).not.toHaveBeenCalled()
  })
})
