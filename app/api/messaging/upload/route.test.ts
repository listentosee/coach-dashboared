import { AuthApiError, AuthSessionMissingError } from '@supabase/supabase-js'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from './route'

const { createServerClient, logError } = vi.hoisted(() => ({ createServerClient: vi.fn(), logError: vi.fn() }))
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: logError } }))
vi.mock('@/lib/supabase/server', () => ({ createServerClient }))

const key = 'fixture-uploader/attachments/00000000-0000-4000-8000-000000000001/fixture.png'

function request(file: File | string = new File(['fixture'], 'fixture.png', { type: 'image/png' })) {
  const body = new FormData()
  body.append('file', file)
  return new NextRequest('http://localhost/api/messaging/upload', { method: 'POST', body })
}

describe('POST /api/messaging/upload', () => {
  const getUser = vi.fn()
  const rpc = vi.fn()
  const from = vi.fn()
  const upload = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    getUser.mockResolvedValue({ data: { user: { id: 'fixture-uploader' } }, error: null })
    rpc.mockResolvedValue({ data: key, error: null })
    upload.mockResolvedValue({ error: null })
    from.mockReturnValue({ upload })
    createServerClient.mockReturnValue({ auth: { getUser }, rpc, storage: { from } })
  })

  it.each([null, new AuthSessionMissingError()])('quietly refuses anonymous uploads before reserving or writing a key (%s)', async (error) => {
    getUser.mockResolvedValue({ data: { user: null }, error })

    const response = await POST(request(), {})

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ data: null, error: { code: 'NOT_AUTHENTICATED', message: "Authentication required" } })
    expect(logError).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()
  })

  it('logs an unexpected authentication error with only safe diagnostics', async () => {
    const error = new AuthApiError('Synthetic private auth error', 503, 'fixture-private-code')
    getUser.mockResolvedValue({ data: { user: null }, error })

    const response = await POST(request(), {})

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ data: null, error: { code: 'NOT_AUTHENTICATED', message: "Authentication required" } })
    expect(logError).toHaveBeenCalledExactlyOnceWith('Messaging upload authentication failed', { errorName: 'AuthApiError' })
    expect(rpc).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()
  })

  it('requires a file before reserving a key', async () => {
    expect((await POST(request('not a file'), {})).status).toBe(422)
    expect(rpc).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()
  })

  it('uploads only to a fresh server-reserved key without upsert', async () => {
    const response = await POST(request(), {})

    expect(response.status).toBe(200)
    expect(rpc).toHaveBeenCalledExactlyOnceWith('reserve_message_attachment', { p_file_name: 'fixture.png' })
    expect(from).toHaveBeenCalledExactlyOnceWith('messages')
    expect(upload).toHaveBeenCalledExactlyOnceWith(
      key,
      expect.any(File),
      expect.objectContaining({ contentType: 'image/png', upsert: false }),
    )
    expect(await response.json()).toEqual({ data: { path: key, name: 'fixture.png', contentType: 'image/png' }, error: null })
  })

  it('does not upload when the verified session cannot reserve a key', async () => {
    rpc.mockResolvedValue({ data: null, error: { name: 'PostgrestError', code: 'PGRST116', message: 'Synthetic private error' } })

    const response = await POST(request(), {})

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Upload failed" } })
    expect(upload).not.toHaveBeenCalled()
    expect(logError).toHaveBeenCalledExactlyOnceWith('Messaging upload reservation failed', { errorName: 'PostgrestError', errorCode: 'PGRST116' })
  })

  it('returns a fixed failure when Storage rejects the upload', async () => {
    upload.mockResolvedValue({ error: { name: 'StorageApiError', code: 'fixture-private-code', status: 403, message: 'Synthetic private error' } })

    const response = await POST(request(), {})

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Upload failed" } })
    expect(logError).toHaveBeenCalledExactlyOnceWith('Messaging upload storage write failed', { errorName: 'StorageApiError' })
  })
})
