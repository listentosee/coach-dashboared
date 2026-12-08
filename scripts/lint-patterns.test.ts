import ts from 'typescript';
import { expect, it } from 'vitest';
import { ruleActingRoster } from './lint-patterns';

function check(text: string, file = 'app/api/example/route.ts') {
  return ruleActingRoster(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
}

it('flags a route with an inline admin coach cookie literal', () => {
  expect(check("const coachId = store.get('admin_coach_id')?.value;")).toMatchObject({ line: 1 });
});

it('allows the acting-roster module to own cookie resolution', () => {
  expect(check(`
    import { resolveActingRoster } from '@/lib/coaches/acting-roster';
    const coachId = store.get('admin_coach_id')?.value;
    resolveActingRoster(supabase, user.id, coachId);
  `)).toBeNull();
});

it('exempts the route that manages the admin context cookie', () => {
  expect(check("const cookie = 'admin_coach_id';", 'app/api/admin/context/route.ts')).toBeNull();
});

it('ignores comments and other cookie names', () => {
  expect(check("// The admin_coach_id cookie is handled by the context route\nstore.get('session');")).toBeNull();
});
