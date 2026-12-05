import { beforeEach, describe, expect, it, vi } from 'vitest'

const { createServerClient, getServiceRoleSupabaseClient } = vi.hoisted(() => ({
  createServerClient: vi.fn(),
  getServiceRoleSupabaseClient: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createServerClient,
  getServiceRoleSupabaseClient,
}))

import { GET } from './route'

const documentId = 'fixture-document'
const storedPath = 'library/fixture/document.pdf'
const document = {
  id: documentId,
  description: 'Fixture document',
  file_path: storedPath,
  file_name: 'Fixture%20Document.pdf',
  content_type: 'application/pdf',
}
const bytes = Uint8Array.of(0x25, 0x50, 0x44, 0x46)

function callRoute() {
  const request = new Request(
    'http://localhost/api/coach-library/fixture-document/download?bucket=private-fixture&path=other.pdf',
  )
  return GET(request, { params: Promise.resolve({ id: documentId }) })
}

describe('GET /api/coach-library/[id]/download', () => {
  const getUser = vi.fn()
  const readDocument = vi.fn()
  const eq = vi.fn()
  const select = vi.fn()
  const from = vi.fn()
  const storageFrom = vi.fn()
  const download = vi.fn()

  beforeEach(() => {
    vi.resetAllMocks()
    getUser.mockResolvedValue({ data: { user: { id: 'fixture-coach-a' } }, error: null })
    readDocument.mockResolvedValue({ data: document, error: null })
    eq.mockReturnValue({ single: readDocument })
    select.mockReturnValue({ eq })
    from.mockReturnValue({ select })
    storageFrom.mockReturnValue({ download })
    download.mockResolvedValue({ data: new Blob([bytes]), error: null })
    createServerClient.mockReturnValue({
      auth: { getUser },
      from,
      storage: { from: storageFrom },
    })
    getServiceRoleSupabaseClient.mockImplementation(() => {
      throw new Error('Unexpected service-role client construction')
    })
  })

  it('rejects anonymous download', async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: null })

    const response = await callRoute()

    expect(response.status).toBe(401)
    expect(from).not.toHaveBeenCalled()
    expect(storageFrom).not.toHaveBeenCalled()
    expect(getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it.each(['fixture-coach-a', 'fixture-coach-b'])(
    'downloads linked library object with the verified session for %s',
    async (actor) => {
      getUser.mockResolvedValue({ data: { user: { id: actor } }, error: null })

      const response = await callRoute()

      expect(response.status).toBe(200)
      expect(getUser).toHaveBeenCalledOnce()
      expect(from).toHaveBeenCalledWith('coach_library_documents')
      expect(eq).toHaveBeenCalledWith('id', documentId)
      expect(storageFrom).toHaveBeenCalledExactlyOnceWith('coach-library')
      expect(download).toHaveBeenCalledExactlyOnceWith(storedPath)
      expect(getServiceRoleSupabaseClient).not.toHaveBeenCalled()
      expect(response.headers.get('content-type')).toBe('application/pdf')
      expect(response.headers.get('content-length')).toBe(String(bytes.byteLength))
      expect(response.headers.get('content-disposition')).toBe(
        `inline; filename="Fixture Document.pdf"; filename*=UTF-8''Fixture%20Document.pdf`,
      )
      expect(response.headers.get('cache-control')).toBe('private, max-age=60')
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes)
    },
  )

  it('returns no coach document or Storage bytes after the Data API refuses a student session', async () => {
    getUser.mockResolvedValue({
      data: { user: { id: 'fixture-student', app_metadata: { account_type: 'student' } } },
      error: null,
    })
    readDocument.mockResolvedValue({
      data: null,
      error: { code: 'CD403', details: 'student', message: 'Student accounts may not use the Data API' },
    })

    const response = await callRoute()

    expect(getUser).toHaveBeenCalledOnce()
    expect(from).toHaveBeenCalledExactlyOnceWith('coach_library_documents')
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'Document not found' })
    expect(storageFrom).not.toHaveBeenCalled()
    expect(getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it('rejects an unknown document before Storage', async () => {
    readDocument.mockResolvedValue({ data: null, error: { message: 'Synthetic missing row' } })

    const response = await callRoute()

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'Document not found' })
    expect(storageFrom).not.toHaveBeenCalled()
    expect(getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })

  it('returns a fixed 404 without exposing a Storage error', async () => {
    download.mockResolvedValue({ data: null, error: { message: 'Synthetic Storage detail' } })

    const response = await callRoute()

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'File unavailable' })
    expect(storageFrom).toHaveBeenCalledExactlyOnceWith('coach-library')
    expect(download).toHaveBeenCalledExactlyOnceWith(storedPath)
    expect(getServiceRoleSupabaseClient).not.toHaveBeenCalled()
  })
})
