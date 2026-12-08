import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), role: vi.fn(), agreement: vi.fn(), download: vi.fn(), serviceClient: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    auth: { getUser: mocks.getUser },
    from: (table: string) => {
      const scope = {
        select: () => scope,
        eq: () => scope,
        single: mocks.role,
        maybeSingle: table === 'profiles' ? mocks.role : async () => ({ data: null, error: null }),
      };
      return scope;
    },
  }),
  getServiceRoleSupabaseClient: mocks.serviceClient,
}));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: vi.fn() } }));

const agreementId = '00000000-0000-4000-8000-000000000001';
const agreement = {
  signed_pdf_path: 'signed/fixture.pdf',
  manual_uploaded_path: 'manual/fixture.pdf',
  competitors: { coach_id: 'actor' },
};

function download(file = 'signed') {
  const url = new URL('https://dashboard.example.invalid/api/zoho/download');
  url.searchParams.set('agreementId', agreementId);
  url.searchParams.set('file', file);
  return GET(new NextRequest(url));
}

describe('signed agreement PDF download', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'actor' } }, error: null });
    mocks.role.mockResolvedValue({ data: { role: 'coach' }, error: null });
    mocks.agreement.mockResolvedValue({ data: agreement, error: null });
    mocks.download.mockResolvedValue({ data: new Blob(['synthetic pdf']), error: null });
    mocks.serviceClient.mockReturnValue({
      from: () => ({
        select: () => ({
          eq: (column: string, value: string) => ({
            maybeSingle: () => mocks.agreement(column, value),
          }),
        }),
      }),
      storage: { from: () => ({ download: mocks.download }) },
    });
  });

  it('requires a verified session before requesting privileged access', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });

    expect((await download()).status).toBe(401);
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('denies a coach who does not own the agreement before reading storage', async () => {
    mocks.agreement.mockResolvedValue({
      data: { ...agreement, competitors: { coach_id: 'other' } }, error: null,
    });

    expect((await download()).status).toBe(403);
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it('returns 404 for an unknown agreement', async () => {
    mocks.agreement.mockResolvedValue({ data: null, error: null });

    expect((await download()).status).toBe(404);
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it('returns 404 when the chosen file is not stored', async () => {
    mocks.agreement.mockResolvedValue({
      data: { ...agreement, manual_uploaded_path: null }, error: null,
    });

    expect((await download('manual')).status).toBe(404);
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it('downloads the signed path from the owned agreement and uses a generic filename', async () => {
    const response = await download();

    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="document.pdf"');
    expect(mocks.agreement).toHaveBeenCalledExactlyOnceWith('id', agreementId);
    expect(mocks.download).toHaveBeenCalledExactlyOnceWith(agreement.signed_pdf_path);
  });

  it('lets an admin select the stored manual file on another coach’s agreement', async () => {
    mocks.role.mockResolvedValue({ data: { role: 'admin' }, error: null });
    mocks.agreement.mockResolvedValue({
      data: { ...agreement, competitors: { coach_id: 'other' } }, error: null,
    });

    expect((await download('manual')).status).toBe(200);
    expect(mocks.download).toHaveBeenCalledExactlyOnceWith(agreement.manual_uploaded_path);
  });

  it('rejects the retired path request before opening a privileged client', async () => {
    const url = new URL('https://dashboard.example.invalid/api/zoho/download');
    url.searchParams.set('path', agreement.signed_pdf_path);

    expect((await GET(new NextRequest(url))).status).toBe(400);
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });
});
