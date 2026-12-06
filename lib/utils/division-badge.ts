// Short division badge shown beside a competitor's name (one-line roster rows).
// College splits by program track: traditional = CC, adult_ed = ROP.
export type DivisionBadge = { code: string; hint: string; className: string };

const BADGES: Record<string, DivisionBadge> = {
  middle_school: { code: 'MS', hint: 'Middle School', className: 'bg-violet-600 text-white' },
  high_school: { code: 'HS', hint: 'High School', className: 'bg-sky-600 text-white' },
  college_traditional: { code: 'CC', hint: 'College (traditional)', className: 'bg-amber-600 text-white' },
  college_adult_ed: { code: 'ROP', hint: 'Adult Ed / Continuing Ed', className: 'bg-orange-600 text-white' },
};

// Releases shows every college competitor as CC: the track does not matter there.
const COLLEGE_ANY_TRACK: DivisionBadge = { code: 'CC', hint: 'College', className: 'bg-amber-600 text-white' };

export function getDivisionBadge(
  division?: string | null,
  programTrack?: string | null,
  options: { ignoreCollegeTrack?: boolean } = {},
): DivisionBadge | null {
  if (!division) return null;
  if (division === 'college') {
    if (options.ignoreCollegeTrack) return COLLEGE_ANY_TRACK;
    return programTrack === 'adult_ed' ? BADGES.college_adult_ed : BADGES.college_traditional;
  }
  return BADGES[division] ?? null;
}
