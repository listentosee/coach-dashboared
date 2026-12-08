import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as resetPassword } from '@/app/api/admin/reset-coach-password/route';
import { POST as cancelAgreement } from '@/app/api/zoho/cancel/route';
import { POST as sendAgreement } from '@/app/api/zoho/send/route';
import { POST as uploadAgreement } from '@/app/api/zoho/upload-manual/route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  readProfile: vi.fn(),
  getBusinessClient: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: vi.fn(() => ({ get: () => undefined })) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    auth: { getUser: mocks.getUser },
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        single: mocks.readProfile,
        maybeSingle: table === 'profiles' ? mocks.readProfile : async () => ({ data: null, error: null }),
      };
      return query;
    },
  }),
  getServiceRoleSupabaseClient: mocks.getBusinessClient,
}));
vi.mock('@/lib/supabase/auth-admin', () => ({
  getUserById: vi.fn(),
  updateUserById: vi.fn(),
}));

const routes = [
  { name: '/api/admin/reset-coach-password', run: resetPassword, body: 'json', role: 'admin' },
  { name: '/api/zoho/cancel', run: cancelAgreement, body: 'json', role: 'coach' },
  { name: '/api/zoho/send', run: sendAgreement, body: 'json', role: 'coach' },
  { name: '/api/zoho/upload-manual', run: uploadAgreement, body: 'formData', role: 'coach' },
] as const;

describe.each(routes)('$name admission and validation', ({ name, run, body, role }) => {
  function invalidRequest() {
    return new NextRequest('https://dashboard.invalid' + name, {
      method: 'POST',
      body: body === 'formData' ? new FormData() : JSON.stringify({}),
    });
  }

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.readProfile.mockResolvedValue({ data: { role } });
  });

  it('returns 401 without reading the body when signed out', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });
    const request = invalidRequest();
    const readBody = vi.spyOn(request, body);

    const response = await run(request, {});

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      data: null,
      error: { code: 'NOT_AUTHENTICATED', message: 'Authentication required' },
    });
    expect(readBody).not.toHaveBeenCalled();
    expect(mocks.readProfile).not.toHaveBeenCalled();
    expect(mocks.getBusinessClient).not.toHaveBeenCalled();
  });

  it('returns 422 for an invalid body after verifying the session', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-user' } } });
    const request = invalidRequest();
    const readBody = vi.spyOn(request, body);

    const response = await run(request, {});

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      data: null,
      error: { code: 'VALIDATION_ERROR', details: expect.arrayContaining([expect.any(String)]) },
    });
    expect(mocks.getUser).toHaveBeenCalledBefore(readBody);
    expect(mocks.getBusinessClient).not.toHaveBeenCalled();
  });
});
