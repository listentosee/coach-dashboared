import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

type Redirect = {
  source: string;
  destination: string;
  permanent?: boolean;
  has?: Array<{ type: string; value: string }>;
};

const config = JSON.parse(readFileSync(join(__dirname, '../../vercel.json'), 'utf8')) as { redirects?: Redirect[] };
const redirects = config.redirects ?? [];

// The production deployment's aliases other than the custom domain (`vercel inspect`, 2026-12-08).
const productionAliases = [
  'coach-dashboared.vercel.app',
  'coach-dashboared-listentosees-projects.vercel.app',
  'coach-dashboared-git-main-listentosees-projects.vercel.app',
];

// Vercel matches a `has` host value as a regular expression against the whole host.
const hostMatches = (redirect: Redirect, host: string) =>
  (redirect.has ?? []).every((condition) => condition.type === 'host' && new RegExp(`^${condition.value}$`).test(host));
const pathMatches = (redirect: Redirect, path: string) => new RegExp(`^${redirect.source}$`).test(path);
const redirectFor = (host: string, path: string) =>
  redirects.find((redirect) => hostMatches(redirect, host) && pathMatches(redirect, path));

describe('vercel.json host redirects', () => {
  it.each(productionAliases)('sends pages on %s to the custom domain, keeping the path', (host) => {
    const redirect = redirectFor(host, '/auth/login');

    expect(redirect?.destination).toBe('https://coach.cyber-guild.org/$1');
    expect(redirect?.permanent).toBe(true);
  });

  it.each(productionAliases)('redirects the root path on %s', (host) => {
    expect(redirectFor(host, '/')).toBeDefined();
  });

  it.each(productionAliases)('leaves API routes on %s alone', (host) => {
    expect(redirectFor(host, '/api/sendgrid/events')).toBeUndefined();
    expect(redirectFor(host, '/api/jobs/run')).toBeUndefined();
  });

  it('does not touch the custom domain', () => {
    expect(redirectFor('coach.cyber-guild.org', '/auth/login')).toBeUndefined();
  });

  it.each([
    'coach-dashboared-7eh7mpn9b-listentosees-projects.vercel.app',
    'coach-dashboared-git-fix-some-branch-listentosees-projects.vercel.app',
  ])('does not touch the preview or deployment host %s', (host) => {
    expect(redirectFor(host, '/auth/login')).toBeUndefined();
  });

  it('every redirect is limited to one host', () => {
    for (const redirect of redirects) {
      expect(redirect.has).toHaveLength(1);
      expect(redirect.has?.[0].type).toBe('host');
    }
  });
});
