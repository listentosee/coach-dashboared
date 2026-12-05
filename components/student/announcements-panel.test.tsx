// @vitest-environment happy-dom
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { AnnouncementsPanel } from './announcements-panel';

it('renders Markdown formatting and treats embedded HTML as text', () => {
  const html = renderToStaticMarkup(<AnnouncementsPanel items={[{
    id: 'fixture', subject: 'Fixture update', published_at: '2026-12-05T19:30:00Z',
    body_markdown: '**Important**\nNext line\n\n<script>fixtureAlert()</script>',
  }]} />);
  const doc = new DOMParser().parseFromString(html, 'text/html');

  expect(doc.querySelector('h3')?.textContent).toBe('Fixture update');
  expect(doc.querySelector('strong')?.textContent).toBe('Important');
  expect(doc.querySelector('br')).toBeTruthy();
  expect(doc.querySelector('script')).toBeNull();
  expect(doc.body.textContent).toContain('<script>fixtureAlert()</script>');
  expect(doc.querySelector('.overflow-y-auto')).toBeTruthy();
});
