import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), isAdmin: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn(), order: vi.fn(),
  createServerClient: vi.fn(), getServiceClient: vi.fn(), loggerError: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({ createServerClient: mocks.createServerClient }));
vi.mock('@/lib/utils/admin-check', () => ({ isUserAdmin: mocks.isAdmin }));
vi.mock('@/lib/jobs/supabase', () => ({ getServiceRoleSupabaseClient: mocks.getServiceClient }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: mocks.loggerError } }));

const session = { auth: { getUser: mocks.getUser }, from: mocks.from };
const submittedAt = '2026-01-01T00:00:00Z';
const coach = { full_name: 'Fixture Coach', email: 'coach@fixtures.invalid', school_name: 'Fixture School' };
const results = { questions: [{ id: 'q1', name: 'Feedback', value: 'One, two' }] };

function request(type: string) {
  return new NextRequest('https://dashboard.invalid/api/admin/certificates/submissions/export?type=' + type);
}

describe('admin certificate survey CSV', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-admin' } }, error: null });
    mocks.isAdmin.mockResolvedValue(true);
    mocks.createServerClient.mockReturnValue(session);
    mocks.getServiceClient.mockReturnValue({ from: mocks.from });
    mocks.from.mockReturnValue({ select: mocks.select });
    mocks.select.mockReturnValue({ eq: mocks.eq });
    mocks.eq.mockReturnValue({ order: mocks.order });
  });

  it.each([401, 403, 400])('refuses unauthorized or invalid export requests with %i before querying', async (status) => {
    if (status === 401) mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    if (status === 403) {
      mocks.getUser.mockResolvedValue({ data: { user: { id: 'other-coach' } }, error: null });
      mocks.isAdmin.mockResolvedValue(false);
    }

    expect((await GET(request(status === 400 ? 'all' : 'coach'))).status).toBe(status);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.getServiceClient).not.toHaveBeenCalled();
  });

  it.each([
    { type: 'coach', row: { profiles: coach }, cells: 'Fixture Coach,coach@fixtures.invalid,,Fixture School' },
    {
      type: 'competitor',
      row: { competitors: {
        first_name: 'Fixture',
        last_name: 'Competitor',
        email_personal: null,
        email_school: 'competitor@fixtures.invalid',
        coach,
      } },
      cells: 'Fixture Competitor,competitor@fixtures.invalid,Fixture Coach,Fixture School',
    },
  ])('exports the existing $type CSV columns with the verified session', async ({ type, row, cells }) => {
    mocks.order.mockResolvedValue({ data: [{ ...row, submitted_at: submittedAt, results_jsonb: results }], error: null });

    const response = await GET(request(type));

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('submitted_at,respondent,email,coach,school,Feedback\n' +
      submittedAt + ',' + cells + ',"One, two"');
    expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(response.headers.get('content-disposition')).toContain('survey-' + type + '-responses-');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(mocks.isAdmin).toHaveBeenCalledExactlyOnceWith(session, 'fixture-admin');
    expect(mocks.getServiceClient).not.toHaveBeenCalled();
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith('survey_results');
    expect(mocks.select).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('profiles!competitors_coach_id_fkey'));
    expect(mocks.eq).toHaveBeenCalledExactlyOnceWith('type', type);
    expect(mocks.order).toHaveBeenCalledExactlyOnceWith('submitted_at', { ascending: true });
  });

  it('returns a generic export failure without logging upstream text', async () => {
    mocks.order.mockResolvedValue({ data: null, error: { message: 'private fixture detail', code: '42501' } });

    const response = await GET(request('coach'));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Failed to export survey submissions' });
    expect(mocks.loggerError).toHaveBeenCalledOnce();
    expect(JSON.stringify(mocks.loggerError.mock.calls)).not.toContain('private fixture detail');
  });
});
