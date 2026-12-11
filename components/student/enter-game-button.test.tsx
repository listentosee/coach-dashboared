// @vitest-environment happy-dom
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { EnterGameButton } from './enter-game-button';

it('opens the SAML launch in a new tab without a handle back to the dashboard', () => {
  document.body.innerHTML = renderToStaticMarkup(<EnterGameButton />);
  const link = document.querySelector('a');
  expect(link?.getAttribute('href')).toBe('/api/game-platform/saml/launch');
  expect(link?.getAttribute('target')).toBe('_blank');
  expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
  expect(link?.getAttribute('aria-label')).toBe('Enter the game (opens in a new tab)');
  expect(link?.textContent?.trim()).toBe('Enter the game');
});
