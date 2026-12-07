// @vitest-environment happy-dom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { ApprovalBanner } from './approval-banner';

afterEach(cleanup);

it('tells an unapproved coach when student links unlock', () => {
  render(<ApprovalBanner isApproved={false} />);
  expect(screen.getByRole('status').textContent).toBe(
    'Your registration is being reviewed. You can add students now. Profile and account links unlock when your registration is approved.',
  );
});

it('renders nothing for an approved coach', () => {
  const { container } = render(<ApprovalBanner isApproved />);
  expect(container.childElementCount).toBe(0);
});
