import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { checkAnonLockoutArtifacts, renderAnonLockoutSql } from './render-anon-lockout'

const catalog = {
  ledger_head: '20261202180000',
  catalog: {
    default_acl: [],
    relation_acl: [],
    column_acl: [],
    routine_acl: ['PUBLIC', 'anon', 'authenticated', 'service_role'].map((grantee) => ({
      routine: 'fixture_routine',
      arguments: 'p_limit integer',
      owner: 'postgres',
      definer: false,
      kind: 'f',
      has_explicit_acl: true,
      grantor: 'postgres',
      grantee,
      privilege: 'EXECUTE',
      grantable: false,
    })),
    policies: [{ tablename: 'fixture_table', policyname: "policy 'with punctuation'", permissive: 'PERMISSIVE', roles: ['public'], cmd: 'SELECT' }],
  },
}
const policyTargets = [{
  table: 'fixture_table',
  name: "policy 'with punctuation'",
  command: 'SELECT',
  permissive: 'PERMISSIVE',
  oldRoles: ['public'],
  newRoles: ['authenticated'],
  using: '(auth.uid() IS NOT NULL)',
  withCheck: null,
  reason: 'Verified callers only',
}]

describe('B3x anon lockout renderer', () => {
  it('pins the reviewed PUBLIC routine identity and role-only policy change', () => {
    const { sql, sha256 } = renderAnonLockoutSql(catalog, policyTargets)
    expect(sha256).toBe(createHash('sha256').update(sql.split('\n').slice(2).join('\n')).digest('hex'))
    expect(sql).toContain("('fixture_routine', 'p_limit integer', 'f', false)")
    expect(sql).toContain("'policy ''with punctuation'''")
    expect(sql).toContain('pg_get_function_identity_arguments')
    expect(sql).toContain('pg_get_expr')
    expect(sql).toContain('ALTER POLICY %I ON public.%I TO %s')
    expect(sql).toContain('REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM anon')
    expect(sql).toContain('REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM anon')
    expect(sql).toContain('REVOKE EXECUTE ON ALL ROUTINES IN SCHEMA public FROM anon')
    expect(sql).toContain('GRANT EXECUTE ON ROUTINE %s TO coach_admin, coach_app, coach_ingress')
    expect(sql).toMatch(/^DROP EXTENSION IF EXISTS pg_graphql;$/m)
    expect(sql).not.toMatch(/DROP EXTENSION[^;]*CASCADE/)
    expect(sql.match(/^ALTER VIEW public\.[a-z_]+ SET \(security_invoker = true\);$/gm)).toHaveLength(5)
    expect(sql).not.toMatch(/GRANT (SELECT|ALL|INSERT|UPDATE|DELETE) /)
    expect(sql).not.toMatch(/ON (SCHEMA|ALL TABLES IN SCHEMA) (storage|net|auth|realtime|graphql|extensions)\b/)
  })

  it('refuses unavailable direct legacy execute, an unlisted policy, and forbidden policy roles', () => {
    expect(() => renderAnonLockoutSql({
      ...catalog,
      catalog: { ...catalog.catalog, routine_acl: catalog.catalog.routine_acl.filter((row) => row.grantee !== 'authenticated') },
    }, policyTargets)).toThrow()
    expect(() => renderAnonLockoutSql(catalog, [])).toThrow()
    expect(() => renderAnonLockoutSql(catalog, [{ ...policyTargets[0], newRoles: ['PUBLIC'] }])).toThrow()
  })

  it('checks both versioned output paths independently', () => {
    const { sql } = renderAnonLockoutSql(catalog, policyTargets)
    expect(checkAnonLockoutArtifacts(catalog, policyTargets, sql, sql)).toEqual([])
    expect(checkAnonLockoutArtifacts(catalog, policyTargets, sql + ' ', sql)).toHaveLength(1)
    expect(checkAnonLockoutArtifacts(catalog, policyTargets, sql, sql + ' ')).toHaveLength(1)
  })
})
