// @vitest-environment happy-dom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AnnouncementsPanel } from './announcements-panel';

type Callback = (entries: { isIntersecting: boolean }[]) => void;
const observers: { callback: Callback; options?: IntersectionObserverInit; target?: Element; disconnect: () => void }[] = [];
const request = vi.fn();

beforeEach(() => {
  observers.length = 0;
  request.mockReset().mockResolvedValue(new Response());
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('IntersectionObserver', class {
    record: (typeof observers)[number];
    constructor(callback: Callback, options?: IntersectionObserverInit) {
      this.record = { callback, options, disconnect: vi.fn() };
      observers.push(this.record);
    }
    observe(target: Element) { this.record.target = target; }
    disconnect() { this.record.disconnect(); }
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const items = ['one', 'two'].map((id) => ({
  id, subject: `Post ${id}`, body_markdown: 'Body', published_at: '2026-12-11T23:34:58Z',
}));

it('reports only the post that comes on screen, once', () => {
  render(<AnnouncementsPanel items={items} />);
  expect(observers).toHaveLength(2);
  expect(observers[0].options).toEqual({ threshold: 0.9 });
  expect(observers[1].target?.contains(screen.getByText('Post two'))).toBe(true);

  observers.forEach(({ callback }) => callback([{ isIntersecting: false }]));
  expect(request).not.toHaveBeenCalled();

  observers[1].callback([{ isIntersecting: true }]);
  expect(request).toHaveBeenCalledExactlyOnceWith('/api/student/announcements/seen', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ announcementId: 'two' }),
  }));
  expect(observers[1].disconnect).toHaveBeenCalled();
  expect(observers[0].disconnect).not.toHaveBeenCalled();
});

it('keeps the panel usable when the report fails', async () => {
  request.mockRejectedValue(new Error('offline'));
  render(<AnnouncementsPanel items={items} />);
  observers[0].callback([{ isIntersecting: true }]);
  await Promise.resolve();
  expect(screen.getByText('Post one')).toBeTruthy();
});
