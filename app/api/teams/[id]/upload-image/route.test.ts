import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DELETE, POST } from './route';

const mocked = vi.hoisted(() => ({
  createServerClient: vi.fn(), cookies: vi.fn(), getUser: vi.fn(), from: vi.fn(),
  bucket: vi.fn(), upload: vi.fn(), remove: vi.fn(), readTeam: vi.fn(),
  update: vi.fn(), writeTeam: vi.fn(), loggerError: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({ createServerClient: mocked.createServerClient }));
vi.mock('next/headers', () => ({ cookies: mocked.cookies }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: mocked.loggerError } }));

const coach = '10000000-0000-4000-8000-000000000001';
const otherCoach = '10000000-0000-4000-8000-000000000002';
const team = '10000000-0000-4000-8000-000000000003';
const admin = '10000000-0000-4000-8000-000000000004';
const published = '_team_published/' + coach + '/' + team + '.png';
const legacy = coach + '/fixture-legacy.png';
const context = { params: Promise.resolve({ id: team }) };
const updateQuery = {
  eq: vi.fn(), is: vi.fn(), select: vi.fn(), maybeSingle: mocked.writeTeam,
};
const coachTeam = { id: team, coach_id: coach, image_url: published };
const pngHeader = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]);

function request(file = new File([pngHeader], 'ignored-filename.png', { type: 'image/png' })) {
  const body = new FormData();
  body.append('file', file);
  return new NextRequest('http://localhost', { method: 'POST', body });
}

const removeImage = () => DELETE(new NextRequest('http://localhost', { method: 'DELETE' }), context);

describe('owned team image route', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocked.cookies.mockResolvedValue({ get: () => undefined });
    mocked.getUser.mockResolvedValue({ data: { user: { id: coach } }, error: null });
    mocked.readTeam.mockResolvedValue({ data: coachTeam, error: null });
    mocked.createServerClient.mockReturnValue({
      auth: { getUser: mocked.getUser },
      from: mocked.from,
      storage: { from: mocked.bucket },
    });
    mocked.from.mockImplementation((relation) => {
      if (relation === 'profiles' || relation === 'coach_assistants') {
        const scope = {
          select: () => scope,
          eq: () => scope,
          maybeSingle: async () => ({ data: relation === 'profiles' ? { role: 'coach' } : null, error: null }),
        };
        return scope;
      }
      if (relation === 'teams') {
        return { select: () => ({ eq: () => ({ single: mocked.readTeam }) }), update: mocked.update };
      }
      throw new Error('unexpected relation');
    });
    updateQuery.eq.mockReturnValue(updateQuery);
    updateQuery.is.mockReturnValue(updateQuery);
    updateQuery.select.mockReturnValue(updateQuery);
    mocked.update.mockReturnValue(updateQuery);
    mocked.writeTeam.mockResolvedValue({ data: { id: team }, error: null });
    mocked.bucket.mockReturnValue({ upload: mocked.upload, remove: mocked.remove });
    mocked.upload.mockResolvedValue({ error: null });
    mocked.remove.mockResolvedValue({ error: null });
  });

  it('uses an immutable team-bound key and links it before removing a replaced object', async () => {
    const response = await POST(request(), context);

    expect(response.status).toBe(200);
    const { data: { success, image_url: key } } = await response.json();
    expect(success).toBe(true);
    expect(key).toMatch(new RegExp('^_team_uploads/' + coach + '/' + team + '/[0-9a-f-]{36}\\.png$'));
    expect(mocked.upload).toHaveBeenCalledExactlyOnceWith(key, expect.any(File), {
      contentType: 'image/png', upsert: false, cacheControl: '3600',
    });
    expect(mocked.update).toHaveBeenCalledExactlyOnceWith({ image_url: key });
    expect(updateQuery.eq.mock.calls).toEqual([['id', team], ['coach_id', coach], ['image_url', published]]);
    expect(mocked.remove).toHaveBeenCalledExactlyOnceWith([published]);
    expect(mocked.writeTeam.mock.invocationCallOrder[0]).toBeLessThan(mocked.remove.mock.invocationCallOrder[0]);
  });

  it('preserves the old image when a concurrent replacement wins the pointer update', async () => {
    mocked.writeTeam.mockResolvedValue({ data: null, error: null });

    const response = await POST(request(), context);

    expect(response.status).toBe(409);
    const [[newKey]] = mocked.upload.mock.calls;
    expect(mocked.remove).toHaveBeenCalledExactlyOnceWith([newKey]);
    expect(newKey).not.toBe(published);
  });

  it('preserves the old image when linking the new object fails', async () => {
    mocked.writeTeam.mockResolvedValue({ data: null, error: { code: '42501', message: 'fixture detail' } });

    const response = await POST(request(), context);

    expect(response.status).toBe(500);
    const [[newKey]] = mocked.upload.mock.calls;
    expect(mocked.remove).toHaveBeenCalledExactlyOnceWith([newKey]);
    expect(newKey).not.toBe(published);
  });

  it('rejects declared images with incompatible bytes before using Storage', async () => {
    const response = await POST(request(new File(['not a synthetic PNG'], 'fixture.png', { type: 'image/png' })), context);

    expect(response.status).toBe(400);
    expect(mocked.bucket).not.toHaveBeenCalled();
    expect(mocked.update).not.toHaveBeenCalled();
  });

  it('rejects a returned team owned by another coach before touching Storage', async () => {
    mocked.readTeam.mockResolvedValue({ data: { ...coachTeam, coach_id: otherCoach }, error: null });

    const upload = await POST(request(), context);
    const removal = await removeImage();

    expect(upload.status).toBe(403);
    expect(removal.status).toBe(403);
    expect(mocked.bucket).not.toHaveBeenCalled();
    expect(mocked.update).not.toHaveBeenCalled();
  });

  it('unlinks a legacy reference without requesting physical deletion of a potentially shared object', async () => {
    mocked.readTeam.mockResolvedValue({ data: { ...coachTeam, image_url: legacy }, error: null });

    const response = await removeImage();

    expect(response.status).toBe(200);
    expect(mocked.update).toHaveBeenCalledExactlyOnceWith({ image_url: null });
    expect(updateQuery.eq).toHaveBeenCalledWith('image_url', legacy);
    expect(mocked.remove).not.toHaveBeenCalled();
  });

  it('removes an uploaded image under the former coach path after the team transferred', async () => {
    const historicalUpload = `_team_uploads/${otherCoach}/${team}/${admin}.png`;
    mocked.readTeam.mockResolvedValue({ data: { ...coachTeam, image_url: historicalUpload }, error: null });

    const response = await removeImage();

    expect(response.status).toBe(200);
    expect(updateQuery.eq).toHaveBeenCalledWith('image_url', historicalUpload);
    expect(mocked.remove).toHaveBeenCalledExactlyOnceWith([historicalUpload]);
    expect(mocked.writeTeam.mock.invocationCallOrder[0]).toBeLessThan(mocked.remove.mock.invocationCallOrder[0]);
  });

  it('does not remove an uploaded image that names a different team', async () => {
    const foreignUpload = `_team_uploads/${otherCoach}/${admin}/${team}.png`;
    mocked.readTeam.mockResolvedValue({ data: { ...coachTeam, image_url: foreignUpload }, error: null });

    const response = await removeImage();

    expect(response.status).toBe(200);
    expect(updateQuery.eq).toHaveBeenCalledWith('image_url', foreignUpload);
    expect(mocked.remove).not.toHaveBeenCalled();
  });

  it('preserves an image when a stale removal no longer matches its pointer', async () => {
    mocked.writeTeam.mockResolvedValue({ data: null, error: null });

    const response = await removeImage();

    expect(response.status).toBe(409);
    expect(mocked.remove).not.toHaveBeenCalled();
  });

  it('requires the verified admin acting context to match the target coach', async () => {
    mocked.getUser.mockResolvedValue({ data: { user: { id: admin } }, error: null });
    mocked.cookies.mockResolvedValue({ get: () => ({ value: otherCoach }) });
    mocked.from.mockReturnValueOnce({ select: () => ({ eq: () => ({
      maybeSingle: async () => ({ data: { role: 'admin' }, error: null }),
    }) }) });

    const response = await POST(request(), context);

    expect(response.status).toBe(403);
    expect(mocked.bucket).not.toHaveBeenCalled();
  });
});
