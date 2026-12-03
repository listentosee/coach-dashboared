import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  isAdmin: vi.fn(),
  from: vi.fn(),
  select: vi.fn(),
  order: vi.fn(),
  limit: vi.fn(),
  eq: vi.fn(),
  createServerClient: vi.fn(),
  getServiceClient: vi.fn(),
  loggerError: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({ createServerClient: mocks.createServerClient }));
vi.mock('@/lib/utils/admin-check', () => ({ isUserAdmin: mocks.isAdmin }));
vi.mock('@/lib/jobs/supabase', () => ({ getServiceRoleSupabaseClient: mocks.getServiceClient }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: mocks.loggerError } }));

const session = { auth: { getUser: mocks.getUser }, from: mocks.from };
const submittedAt = '2026-01-01T00:00:00Z';
const submissionFixture = {
  fillout_form_id: 'fixture-form',
  fillout_submission_id: 'fixture-submission',
  submitted_at: submittedAt,
  results_jsonb: { questions: [{ id: 'q1', name: 'Feedback', type: 'text', value: 'Fixture answer' }] },
};
const competitorSurvey = {
  ...submissionFixture,
  id: 'competitor-survey',
  type: 'competitor',
  competitor_id: 'fixture-competitor',
  coach_profile_id: null,
  competitors: {
    first_name: 'Fixture',
    last_name: 'Competitor',
    coach: { full_name: 'Fixture Competitor Coach', school_name: 'Fixture School A' },
  },
  profiles: null,
};
const coachSurvey = {
  ...submissionFixture,
  id: 'coach-survey',
  type: 'coach',
  competitor_id: null,
  coach_profile_id: 'fixture-coach',
  competitors: null,
  profiles: { full_name: 'Fixture Coach', email: 'coach@fixtures.invalid', school_name: 'Fixture School B' },
};

function request(query = '') {
  return new NextRequest('https://dashboard.invalid/api/admin/certificates/submissions' + query);
}

describe('admin certificate survey list', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-admin' } }, error: null });
    mocks.isAdmin.mockResolvedValue(true);
    mocks.createServerClient.mockReturnValue(session);
    mocks.getServiceClient.mockReturnValue({ from: mocks.from });
    mocks.from.mockReturnValue({ select: mocks.select });
    mocks.select.mockReturnValue({ order: mocks.order });
    mocks.order.mockReturnValue({ limit: mocks.limit });
    const result = { data: [competitorSurvey, coachSurvey], error: null };
    mocks.limit.mockReturnValue(Object.assign(Promise.resolve(result), { eq: mocks.eq }));
    mocks.eq.mockResolvedValue(result);
  });

  it.each([401, 403])('refuses an unauthenticated or coach request with %i before querying', async (status) => {
    if (status === 401) mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    else {
      mocks.getUser.mockResolvedValue({ data: { user: { id: 'other-coach' } }, error: null });
      mocks.isAdmin.mockResolvedValue(false);
    }

    expect((await GET(request('?type=competitor'), {})).status).toBe(status);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.getServiceClient).not.toHaveBeenCalled();
  });

  it('returns the populated nested coach and direct school fields with the verified session', async () => {
    const response = await GET(request(), {});

    expect(response.status).toBe(200);
    expect((await response.json()).data.submissions).toEqual([
      expect.objectContaining({
        respondent_name: 'Fixture Competitor',
        respondent_email: null,
        coach_name: 'Fixture Competitor Coach',
        school_name: 'Fixture School A',
        answers: [{ id: 'q1', question: 'Feedback', type: 'text', answer: 'Fixture answer' }],
      }),
      expect.objectContaining({
        respondent_name: 'Fixture Coach',
        respondent_email: 'coach@fixtures.invalid',
        coach_name: null,
        school_name: 'Fixture School B',
      }),
    ]);
    expect(mocks.isAdmin).toHaveBeenCalledExactlyOnceWith(session, 'fixture-admin');
    expect(mocks.getServiceClient).not.toHaveBeenCalled();
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith('survey_results');
    expect(mocks.select).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('profiles!competitors_coach_id_fkey'));
    expect(mocks.order).toHaveBeenCalledExactlyOnceWith('submitted_at', { ascending: false });
    expect(mocks.limit).toHaveBeenCalledExactlyOnceWith(500);
    expect(mocks.eq).not.toHaveBeenCalled();
  });

  it('preserves the type filter and returns a generic read failure', async () => {
    mocks.eq.mockResolvedValue({ data: null, error: { message: 'private fixture detail', code: '42501' } });

    const response = await GET(request('?type=coach'), {});

    expect(mocks.eq).toHaveBeenCalledExactlyOnceWith('type', 'coach');
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Failed to list survey submissions" } });
    expect(mocks.loggerError).toHaveBeenCalledOnce();
    expect(JSON.stringify(mocks.loggerError.mock.calls)).not.toContain('private fixture detail');
  });
});
