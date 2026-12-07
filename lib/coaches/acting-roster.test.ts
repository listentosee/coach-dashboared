import { expect, it, vi } from 'vitest';
import type { AnySupabaseClient } from '@/lib/integrations/game-platform/repository';
import { resolveActingRoster } from './acting-roster';

const userId = 'fixture-actor';
const headId = 'fixture-head';
const selected = 'fixture-selected';
const unavailable = new Error('Fixture query unavailable');

function fixture(profile: unknown, link: unknown = null, errors: { profile?: Error; link?: Error } = {}) {
  const profileLookup = vi.fn().mockResolvedValue({ data: profile, error: errors.profile ?? null });
  const linkLookup = vi.fn().mockResolvedValue({ data: link, error: errors.link ?? null });
  const profileQuery = {
    eq: vi.fn(() => profileQuery),
    maybeSingle: profileLookup,
  };
  const linkQuery = {
    eq: vi.fn(() => linkQuery),
    maybeSingle: linkLookup,
  };
  const from = vi.fn((table: string) => {
    if (table === 'profiles') return { select: () => profileQuery };
    if (table === 'coach_assistants') return { select: () => linkQuery };
    throw new Error('Unexpected relation');
  });
  return { supabase: { from } as unknown as AnySupabaseClient, from, profileLookup, linkLookup, profileQuery, linkQuery };
}

it('uses an admin’s selected coach and avoids the assistant query', async () => {
  const client = fixture({ role: 'admin' });

  await expect(resolveActingRoster(client.supabase, userId, selected)).resolves.toEqual({
    ok: true, ownerId: selected, actor: 'admin',
  });
  expect(client.from).toHaveBeenCalledExactlyOnceWith('profiles');
  expect(client.profileQuery.eq).toHaveBeenCalledExactlyOnceWith('id', userId);
});

it('lets a route handle an admin without a selected coach', async () => {
  const client = fixture({ role: 'admin' });

  await expect(resolveActingRoster(client.supabase, userId, null)).resolves.toEqual({
    ok: false, reason: 'admin_needs_context',
  });
});

it('resolves only the active assistant link and ignores any admin cookie', async () => {
  const client = fixture({ role: 'coach', disabled_at: null }, { head_coach_id: headId });

  await expect(resolveActingRoster(client.supabase, userId, selected)).resolves.toEqual({
    ok: true, ownerId: headId, actor: 'assistant',
  });
  expect(client.linkQuery.eq.mock.calls).toEqual([['assistant_id', userId], ['status', 'active']]);
});

it('uses the coach’s own roster when no active link matches, even if a cookie exists', async () => {
  const client = fixture({ role: 'coach', disabled_at: null });

  await expect(resolveActingRoster(client.supabase, userId, selected)).resolves.toEqual({
    ok: true, ownerId: userId, actor: 'coach',
  });
});

it('uses the coach’s own roster if the active-link query fails or throws', async () => {
  const client = fixture({ role: 'coach', disabled_at: null }, { head_coach_id: headId }, { link: unavailable });
  const ownRoster = { ok: true, ownerId: userId, actor: 'coach' };

  await expect(resolveActingRoster(client.supabase, userId, null)).resolves.toEqual(ownRoster);
  client.linkLookup.mockRejectedValueOnce(unavailable);
  await expect(resolveActingRoster(client.supabase, userId, null)).resolves.toEqual(ownRoster);
});

it('uses the disabled coach’s own roster without following any assistant link', async () => {
  const client = fixture({ role: 'coach', disabled_at: '2026-12-07T00:00:00Z' }, { head_coach_id: headId });

  await expect(resolveActingRoster(client.supabase, userId, null)).resolves.toEqual({
    ok: true, ownerId: userId, actor: 'coach',
  });
  expect(client.linkLookup).not.toHaveBeenCalled();
});

it('denies a failed, missing, or non-coach profile lookup', async () => {
  const unavailableClient = fixture({ role: 'admin' }, null, { profile: unavailable });
  const invalid = { ok: false, reason: 'not_a_coach' };
  await expect(resolveActingRoster(unavailableClient.supabase, userId, selected)).resolves.toEqual(invalid);
  unavailableClient.profileLookup.mockRejectedValueOnce(unavailable);
  await expect(resolveActingRoster(unavailableClient.supabase, userId, selected)).resolves.toEqual(invalid);
  await expect(resolveActingRoster(fixture(null).supabase, userId, selected)).resolves.toEqual(invalid);
  await expect(resolveActingRoster(fixture({ role: 'student' }).supabase, userId, selected)).resolves.toEqual(invalid);
});
