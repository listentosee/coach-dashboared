import { expect, it } from 'vitest';
import { findUnfilteredCoachQueries } from './lint-disabled-coaches';

const file = 'app/api/example/route.ts';
const coachQuery = "supabase.from('profiles').select('id').eq('role', 'coach')";

it.each([
  coachQuery,
  'supabase.from("profiles").select("id") . eq ( "role" , "coach" )',
  "supabase.from('profiles').eq(\n  'role',\n  'coach',\n)",
])('flags a coach query without a filter decision', (source) => {
  const findings = findUnfilteredCoachQueries(file, source);

  expect(findings).toHaveLength(1);
  expect(findings[0]).toContain(file);
});

it('accepts an import from the disabled-coach module', () => {
  const source = `import { excludeDisabledCoaches } from '@/lib/coaches/disabled';
excludeDisabledCoaches(${coachQuery});`;

  expect(findUnfilteredCoachQueries(file, source)).toEqual([]);
});

it('accepts a documented inclusion', () => {
  const source = `// disabled-coaches: included — lists disabled coaches so an admin can enable them
${coachQuery}`;

  expect(findUnfilteredCoachQueries(file, source)).toEqual([]);
});

it('rejects an inclusion marker without a reason', () => {
  expect(findUnfilteredCoachQueries(file, `// disabled-coaches: included —    \n${coachQuery}`)).toHaveLength(1);
});

it('ignores comments and queries for different roles', () => {
  const source = `// ${coachQuery}
supabase.from('profiles').eq('role', 'admin');`;

  expect(findUnfilteredCoachQueries(file, source)).toEqual([]);
});

it('reports each unfiltered coach query in the file', () => {
  expect(findUnfilteredCoachQueries(file, `${coachQuery};\n${coachQuery};`)).toHaveLength(2);
});
