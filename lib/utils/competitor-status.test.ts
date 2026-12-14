import { describe, expect, it } from 'vitest';
import { calculateCompetitorStatus, COMPETITOR_ACTION_HINTS, COMPETITOR_STATUS_HINTS } from './competitor-status';

const readyProfile = {
  grade: '12',
  gender: 'fixture',
  race: 'fixture',
  ethnicity: 'fixture',
  level_of_technology: 'fixture',
  years_competing: 0,
};
const adultProfile = {
  ...readyProfile,
  is_18_or_over: true,
  email_school: 'fixture-student@example.invalid',
};
const minorProfile = {
  ...readyProfile,
  is_18_or_over: false,
  parent_name: 'Fixture Guardian',
  parent_email: 'fixture-guardian@example.invalid',
};
const platformId = 'fixture-platform-user';
const releaseDate = '2000-01-01T00:00:00.000Z';

describe('calculateCompetitorStatus', () => {
  it.each([
    ['an adult profile with zero years of prior participation', adultProfile, 'profile'],
    ['a minor profile without a school email', minorProfile, 'profile'],
    ['a missing core field', { ...adultProfile, ethnicity: null }, 'pending'],
    ['an adult profile without a school email', { ...adultProfile, email_school: null }, 'pending'],
    ['a minor profile without guardian contact', { ...minorProfile, parent_email: null }, 'pending'],
    ['a linked adult awaiting release', { ...adultProfile, game_platform_id: platformId }, 'in_the_game_not_compliant'],
    ['an adult with only a minor release', { ...adultProfile, game_platform_id: platformId, media_release_date: releaseDate }, 'in_the_game_not_compliant'],
    ['a minor with only an adult release', { ...minorProfile, game_platform_id: platformId, participation_agreement_date: releaseDate }, 'in_the_game_not_compliant'],
    ['a linked adult with an adult release', { ...adultProfile, game_platform_id: platformId, participation_agreement_date: releaseDate }, 'complete'],
    ['a linked minor with a minor release', { ...minorProfile, game_platform_id: platformId, media_release_date: releaseDate }, 'complete'],
    ['a signed adult without a platform link', { ...adultProfile, participation_agreement_date: releaseDate }, 'profile'],
  ])('derives the existing result for %s', (_label, competitor, expected) => {
    expect(calculateCompetitorStatus(competitor)).toBe(expected);
  });
});

it('describes game registration as the student entering the game', () => {
  const profile = 'Profile complete. They join the game platform when they first enter the game.';
  expect(COMPETITOR_STATUS_HINTS.profile).toBe(profile);
  expect(COMPETITOR_STATUS_HINTS.compliance).toBe(profile);
  expect(COMPETITOR_ACTION_HINTS.gameRegistered).toBe('On the game platform. They have entered the game.');
  expect(COMPETITOR_ACTION_HINTS.gameWaiting)
    .toBe('Not on the game platform yet. They join when they first enter the game from their student dashboard.');
});
