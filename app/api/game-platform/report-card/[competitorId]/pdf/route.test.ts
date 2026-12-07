import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  from: vi.fn(),
  competitor: vi.fn(),
  profile: vi.fn(),
  serviceClient: vi.fn(),
  launch: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth: { getUser: mocks.getUser }, from: mocks.from }),
  getServiceRoleSupabaseClient: mocks.serviceClient,
}));
vi.mock('playwright-core', () => ({ chromium: { launch: mocks.launch } }));
vi.mock('@sparticuz/chromium', () => ({
  default: { executablePath: async () => '/unused/mock-browser', args: [] },
}));

function download() {
  return GET(new NextRequest('https://dashboard.example.invalid/api/game-platform/report-card/fixture/pdf'), {
    params: Promise.resolve({ competitorId: 'fixture' }),
  });
}

describe('report-card PDF authorization', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('VERCEL_ENV', 'production');
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'actor' } }, error: null });
    mocks.competitor.mockResolvedValue({ data: { coach_id: 'actor', team_members: [] }, error: null });
    mocks.profile.mockResolvedValue({ data: { role: 'coach' }, error: null });
    mocks.from.mockImplementation((table: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        single: mocks.profile,
        maybeSingle: table === 'competitors'
          ? mocks.competitor
          : table === 'profiles' ? mocks.profile : async () => ({ data: null, error: null }),
      };
      return query;
    });
    mocks.serviceClient.mockReturnValue({ from: mocks.from });
    mocks.launch.mockResolvedValue({
      close: vi.fn(),
      newPage: async () => ({
        goto: vi.fn(),
        waitForSelector: vi.fn().mockResolvedValue(undefined),
        emulateMedia: vi.fn(),
        evaluate: vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce({
          competitorName: 'Fixture', headerText: 'Fixture',
        }),
        pdf: vi.fn().mockResolvedValue(Buffer.from('synthetic pdf')),
      }),
    });
  });

  afterEach(() => vi.unstubAllEnvs());

  it('requires a verified session before any lookup or browser launch', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });

    expect((await download()).status).toBe(401);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.launch).not.toHaveBeenCalled();
  });

  it('rejects a competitor owned by a different coach before launching the browser', async () => {
    mocks.competitor.mockResolvedValue({ data: { coach_id: 'other' }, error: null });

    expect((await download()).status).toBe(403);
    expect(mocks.launch).not.toHaveBeenCalled();
  });

  it('rejects a row hidden from the coach by RLS', async () => {
    mocks.competitor.mockResolvedValue({ data: null, error: null });

    expect((await download()).status).toBe(403);
    expect(mocks.launch).not.toHaveBeenCalled();
  });

  it('renders for the owning coach through the session client', async () => {
    expect((await download()).status).toBe(200);
    expect(mocks.launch).toHaveBeenCalledOnce();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('renders for an admin even when another coach owns the competitor', async () => {
    mocks.profile.mockResolvedValue({ data: { role: 'admin' }, error: null });
    mocks.competitor.mockResolvedValue({ data: { coach_id: 'other', team_members: [] }, error: null });

    expect((await download()).status).toBe(200);
    expect(mocks.launch).toHaveBeenCalledOnce();
  });
});
