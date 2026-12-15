// @vitest-environment happy-dom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ChallengesTable from './challenges-table';

vi.mock('@/lib/supabase/client', () => ({ supabase: { from: vi.fn() } }));
vi.mock('@/components/dashboard/hint-tooltip', () => ({
  HintTooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

beforeEach(() => { vi.stubGlobal('React', React); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('names a challenge that has no title', () => {
  const challenge = (id: string, title: string | null) =>
    ({ id, title, solvedAt: '2026-12-01T10:00:00Z', category: 'Web Exploitation', source: 'ODL', points: 25, nistRoles: [] });
  render(<ChallengesTable challenges={[challenge('1', null), challenge('2', '  '), challenge('3', 'Fixture challenge')]} />);
  expect(screen.getAllByText('Unknown Challenge')).toHaveLength(2);
  expect(screen.getByText('Fixture challenge')).toBeTruthy();
});
