// @vitest-environment happy-dom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CoachRecipientPicker } from './coach-recipient-picker';

afterEach(cleanup);

const coaches = [
  { id: 'head', name: 'Alex Head', email: 'alex@example.invalid', headCoachName: null },
  { id: 'assistant', name: 'Blair Helper', email: 'blair@example.invalid', headCoachName: 'Alex Head' },
];

function renderPicker(initial: string[] | null = null, options: typeof coaches | null = coaches) {
  const onChange = vi.fn();
  function Harness() {
    const [value, setValue] = React.useState(initial);
    return <CoachRecipientPicker coaches={options} value={value} onChange={(next) => { onChange(next); setValue(next); }} />;
  }
  render(<Harness />);
  return onChange;
}

it('selects all enabled coaches by default and lists nobody', () => {
  renderPicker();
  expect((screen.getByRole('radio', { name: 'All enabled coaches' }) as HTMLInputElement).checked).toBe(true);
  expect(screen.queryByRole('checkbox')).toBeNull();
});

it('reports an empty pick, then the ticked coaches, then null for all', () => {
  const onChange = renderPicker();
  fireEvent.click(screen.getByRole('radio', { name: 'Pick coaches' }));
  expect(onChange).toHaveBeenLastCalledWith([]);
  fireEvent.click(screen.getByRole('checkbox', { name: /Blair Helper/ }));
  expect(onChange).toHaveBeenLastCalledWith(['assistant']);
  fireEvent.click(screen.getByRole('checkbox', { name: /Blair Helper/ }));
  expect(onChange).toHaveBeenLastCalledWith([]);
  fireEvent.click(screen.getByRole('radio', { name: 'All enabled coaches' }));
  expect(onChange).toHaveBeenLastCalledWith(null);
});

it('labels an assistant with the head coach', () => {
  renderPicker([]);
  expect(screen.getByRole('checkbox', { name: /Blair Helper.*Assistant to Alex Head/ })).toBeTruthy();
  expect(screen.getByRole('checkbox', { name: /^Alex Head/ })).toBeTruthy();
});

it('filters by name and keeps coaches ticked while they are filtered out', () => {
  const onChange = renderPicker(['head']);
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search coaches' }), { target: { value: 'blair' } });
  expect(screen.getAllByRole('checkbox')).toHaveLength(1);
  fireEvent.click(screen.getByRole('checkbox', { name: /Blair Helper/ }));
  expect(onChange).toHaveBeenLastCalledWith(['head', 'assistant']);
  expect(screen.getByText('2 selected')).toBeTruthy();
});

it('says the list is unavailable instead of showing no coaches', () => {
  renderPicker([], null);
  expect(screen.getByRole('alert').textContent).toMatch(/could not be loaded/);
});
