// Tooltip text for the Work Based Learning Hours report. Generic definitions only.
// Numbers come from the estimation defaults (game-platform-integration.md §23).
import { DEFAULT_WBL_PARAMS as P } from '@/lib/integrations/game-platform/work-based-learning-hours';

const hours = (minutes: number) => String(minutes / 60);

export const WBL_HINTS = {
  page: 'Estimated time on the game platform, from challenge solves and Flash CTF events.',
  totalHours: 'ODL hours plus Flash CTF hours.',
  odlHours: `On-Demand Learning: solves grouped into sessions; a gap over ${P.gapMinutes} minutes starts a new one, and a lone solve counts ${P.orphanMinutes} minutes.`,
  ctfHours: `Full event time for each Flash CTF with a solve: ${hours(P.ctfRegularMinutes)} hours, or ${hours(P.ctfMayorsMinutes)} hours for the Mayors Cyber Cup.`,
  avgHours: 'Total hours divided by students listed.',
  students: 'Your students in this division, including those with no activity.',
  activity: 'Challenge type for ODL; event name for Flash CTF.',
  sessions: 'ODL: work sessions. Flash CTF: events entered.',
} as const;
