import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  isAdmin: vi.fn(),
  from: vi.fn(),
  insert: vi.fn(),
  serviceFrom: vi.fn(),
  serviceInsert: vi.fn(),
  createServerClient: vi.fn(),
  getServiceClient: vi.fn(),
  resolveEligibleCompetitors: vi.fn(),
  uploadCertificatePdf: vi.fn(),
  upsertCertificateRecord: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({ createServerClient: mocks.createServerClient }));
vi.mock('@/lib/utils/admin-check', () => ({ isUserAdmin: mocks.isAdmin }));
vi.mock('@/lib/jobs/supabase', () => ({ getServiceRoleSupabaseClient: mocks.getServiceClient }));
vi.mock('@/lib/certificates/generate', () => ({
  resolveEligibleCompetitors: mocks.resolveEligibleCompetitors,
  uploadCertificatePdf: mocks.uploadCertificatePdf,
  upsertCertificateRecord: mocks.upsertCertificateRecord,
}));

const adminId = '00000000-0000-4000-8000-000000000001';
const competitor = {
  id: '00000000-0000-4000-8000-000000000002',
  first_name: 'Fixture',
  last_name: 'Competitor',
  game_platform_id: 'fixture-student',
};
const record = { id: '00000000-0000-4000-8000-000000000003' };
const uploaded = {
  studentId: competitor.game_platform_id,
  certificateYear: 2026,
  storagePath: 'fixtures/certificate.pdf',
  fullName: 'Fixture Competitor',
};
const session = { auth: { getUser: mocks.getUser }, from: mocks.from };

function request(dryRun = false) {
  return new NextRequest('https://dashboard.invalid/api/admin/certificates/generate', {
    method: 'POST',
    body: JSON.stringify({ competitorIds: [competitor.id], certificateYear: 2026, dryRun }),
  });
}

describe('certificate generation audit', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getUser.mockResolvedValue({ data: { user: { id: adminId } }, error: null });
    mocks.createServerClient.mockReturnValue(session);
    mocks.isAdmin.mockResolvedValue(true);
    mocks.from.mockReturnValue({ insert: mocks.insert });
    mocks.insert.mockResolvedValue({ error: null });
    mocks.serviceFrom.mockReturnValue({ insert: mocks.serviceInsert });
    mocks.serviceInsert.mockResolvedValue({ error: null });
    mocks.getServiceClient.mockReturnValue({ from: mocks.serviceFrom });
    mocks.resolveEligibleCompetitors.mockResolvedValue([competitor]);
    mocks.uploadCertificatePdf.mockResolvedValue(uploaded);
    mocks.upsertCertificateRecord.mockResolvedValue(record);
  });

  it.each([401, 403])('refuses an unauthenticated or coach request with %i before generation', async (status) => {
    if (status === 401) mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    else {
      mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-coach' } }, error: null });
      mocks.isAdmin.mockResolvedValue(false);
    }

    expect((await POST(request(), {})).status).toBe(status);
    expect(mocks.resolveEligibleCompetitors).not.toHaveBeenCalled();
    expect(mocks.uploadCertificatePdf).not.toHaveBeenCalled();
    expect(mocks.upsertCertificateRecord).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.getServiceClient).not.toHaveBeenCalled();
  });

  it('keeps the dry run free of certificate or audit writes', async () => {
    const response = await POST(request(true), {});

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: {
      ok: true,
      dryRun: true,
      count: 1,
      competitors: [{ id: competitor.id, name: 'Fixture Competitor', studentId: uploaded.studentId }],
    }, error: null });
    expect(mocks.uploadCertificatePdf).not.toHaveBeenCalled();
    expect(mocks.upsertCertificateRecord).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it('uses the verified actor and session for the live audit insert', async () => {
    const response = await POST(request(), {});

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: {
      ok: true,
      generated: 1,
      results: [{
        competitorId: competitor.id,
        competitorName: uploaded.fullName,
        certificateId: record.id,
        storagePath: uploaded.storagePath,
      }],
    }, error: null });
    expect(mocks.isAdmin).toHaveBeenCalledExactlyOnceWith(session, adminId);
    expect(mocks.uploadCertificatePdf).toHaveBeenCalledExactlyOnceWith({ competitor, certificateYear: 2026 });
    expect(mocks.upsertCertificateRecord).toHaveBeenCalledExactlyOnceWith({
      competitorId: competitor.id,
      studentId: uploaded.studentId,
      certificateYear: 2026,
      storagePath: uploaded.storagePath,
    });
    expect(mocks.getServiceClient).not.toHaveBeenCalled();
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith('activity_logs');
    expect(mocks.insert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      user_id: adminId,
      action: 'certificate_generated',
      entity_type: 'competitor_certificate',
      entity_id: record.id,
      metadata: {
        competitor_id: competitor.id,
        certificate_year: 2026,
        storage_path: uploaded.storagePath,
      },
      created_at: expect.any(String),
    }));
  });
});
