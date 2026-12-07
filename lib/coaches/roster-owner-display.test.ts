import { beforeEach, expect, it, vi } from 'vitest';
import { readRosterOwnerDisplay } from './roster-owner-display';

const mocks = vi.hoisted(() => ({ factory: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn(), one: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ getServiceRoleSupabaseClient: mocks.factory }));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.factory.mockReturnValue({ from: mocks.from });
  mocks.from.mockReturnValue({ select: mocks.select });
  mocks.select.mockReturnValue({ eq: mocks.eq });
  mocks.eq.mockReturnValue({ maybeSingle: mocks.one });
});

it('uses the verified workload for only the resolved owner’s display fields', async () => {
  const profile = {
    first_name: 'Fixture', last_name: 'Head', full_name: 'Fixture Head', school_name: 'Fixture School',
  };
  mocks.one.mockResolvedValue({ data: profile, error: null });

  await expect(readRosterOwnerDisplay('fixture-owner')).resolves.toEqual(profile);
  expect(mocks.from).toHaveBeenCalledExactlyOnceWith('profiles');
  expect(mocks.select).toHaveBeenCalledExactlyOnceWith('first_name, last_name, full_name, school_name');
  expect(mocks.eq).toHaveBeenCalledExactlyOnceWith('id', 'fixture-owner');
});

it('allows the existing display fallback when the row cannot be loaded', async () => {
  mocks.one.mockResolvedValue({ data: null, error: new Error('Fixture failure') });
  await expect(readRosterOwnerDisplay('fixture-owner')).resolves.toBeNull();
});

it('can include only the additional owner approval field for the dashboard', async () => {
  mocks.one.mockResolvedValue({ data: { is_approved: true }, error: null });

  await expect(readRosterOwnerDisplay('fixture-owner', { includeApproval: true }))
    .resolves.toEqual({ is_approved: true });
  expect(mocks.select).toHaveBeenCalledExactlyOnceWith('first_name, last_name, full_name, school_name, is_approved');
  expect(mocks.eq).toHaveBeenCalledExactlyOnceWith('id', 'fixture-owner');
});
