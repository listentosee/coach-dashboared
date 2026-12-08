import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  from: vi.fn(),
  cookie: vi.fn(),
  readRosterOwnerDisplay: vi.fn(),
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: mocks.cookie }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth: { getUser: mocks.getUser }, from: mocks.from }),
}));
vi.mock('@/lib/coaches/roster-owner-display', () => ({
  readRosterOwnerDisplay: mocks.readRosterOwnerDisplay,
}));

const assistant = '11111111-0000-4000-8000-000000000001';
const head = '11111111-0000-4000-8000-000000000002';
const admin = '11111111-0000-4000-8000-000000000003';

const headProfile = {
  first_name: 'Riley',
  last_name: 'Fixture',
  full_name: 'Riley Fixture',
  school_name: 'Fixture School',
  is_approved: true,
  role: 'coach',
  disabled_at: null,
  email: 'private@example.invalid',
};

function sessionUser(id: string, role: string, linkHead: string | null = null) {
  mocks.getUser.mockResolvedValue({ data: { user: { id } } });
  mocks.from.mockImplementation((table: string) => {
    let fields = '';
    let rowId = '';
    const builder = {
      select: vi.fn((projection: string) => {
        fields = projection;
        return builder;
      }),
      eq: vi.fn((column: string, value: string) => {
        if (column === 'id') rowId = value;
        return builder;
      }),
      maybeSingle: vi.fn(async () => {
        if (table === 'coach_assistants') {
          expect(builder.eq).toHaveBeenCalledWith('assistant_id', id);
          expect(builder.eq).toHaveBeenCalledWith('status', 'active');
          return { data: linkHead ? { head_coach_id: linkHead } : null };
        }
        expect(table).toBe('profiles');
        if (fields === 'role, disabled_at') return { data: { role, disabled_at: null } };
        expect(rowId).toBe(head);
        return { data: headProfile };
      }),
    };
    return builder;
  });
}

function call() {
  return GET(new NextRequest('https://dashboard.example.invalid/api/coaches/acting-roster?ownerId=ignored'), {});
}

describe('GET /api/coaches/acting-roster', () => {
  beforeEach(() => vi.resetAllMocks());

  it('returns 401 before reading any profiles or assistant links when signed out', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });
    expect((await call()).status).toBe(401);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.readRosterOwnerDisplay).not.toHaveBeenCalled();
  });

  it('rejects a verified non-coach', async () => {
    sessionUser(assistant, 'competitor');
    expect((await call()).status).toBe(403);
    expect(mocks.readRosterOwnerDisplay).not.toHaveBeenCalled();
  });

  it.each([true, false])('returns the linked head coach and approval (%s) to the assistant', async (approved) => {
    sessionUser(assistant, 'coach', head);
    mocks.cookie.mockReturnValue({ value: admin });
    mocks.readRosterOwnerDisplay.mockResolvedValue({ ...headProfile, is_approved: approved });

    const response = await call();

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect((await response.json()).data).toEqual({
      ownerId: head,
      actor: 'assistant',
      ownerName: 'Riley Fixture',
      school: 'Fixture School',
      ownerApproved: approved,
    });
    expect(mocks.readRosterOwnerDisplay).toHaveBeenCalledExactlyOnceWith(head, { includeApproval: true });
  });

  it('returns the head coach’s own roster using the signed-in client', async () => {
    sessionUser(head, 'coach');

    const response = await call();

    expect((await response.json()).data).toEqual({
      ownerId: head,
      actor: 'coach',
      ownerName: 'Riley Fixture',
      school: 'Fixture School',
      ownerApproved: true,
    });
    expect(mocks.readRosterOwnerDisplay).not.toHaveBeenCalled();
  });

  it('returns no owner to an admin using All coaches mode', async () => {
    sessionUser(admin, 'admin');

    expect((await (await call()).json()).data).toEqual({
      ownerId: null, actor: 'admin', ownerName: null, school: null, ownerApproved: false,
    });
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith('profiles');
    expect(mocks.readRosterOwnerDisplay).not.toHaveBeenCalled();
  });

  it('returns the selected coach to a verified admin', async () => {
    sessionUser(admin, 'admin');
    mocks.cookie.mockReturnValue({ value: head });

    expect((await (await call()).json()).data).toMatchObject({
      ownerId: head, actor: 'admin', ownerName: 'Riley Fixture', ownerApproved: true,
    });
    expect(mocks.readRosterOwnerDisplay).not.toHaveBeenCalled();
  });
});
