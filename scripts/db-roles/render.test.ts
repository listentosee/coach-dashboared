import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { checkedArtifacts, renderSql } from './render'

const currentManifest = JSON.parse(readFileSync('deploy/db-roles/coach-role-grants.json', 'utf8'))
const { legacyPolicyRoleNarrowing: _policyOverlay, centralWorkloadAccess: _centralOverlay,
  retainedColumnGrants: _columnOverlay, ...manifest } = { ...currentManifest, activeObjectGrants: [] }

describe('scoped database role renderer', () => {
  it('renders the same SQL and fingerprint for the same role contract', () => {
    const { sql, sha256 } = renderSql(manifest)
    expect(renderSql({ ...manifest, roles: [...manifest.roles].reverse() })).toEqual({ sql, sha256 })
    expect(sha256).toBe(createHash('sha256').update(sql.split('\n').slice(2).join('\n')).digest('hex'))
    expect(sql).toContain("FOREACH workload IN ARRAY ARRAY['coach_admin', 'coach_app']")
    expect(sql).toContain('CREATE ROLE %I NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS')
    expect(sql).toContain('GRANT %I TO authenticator WITH ADMIN FALSE, INHERIT FALSE, SET TRUE')
    expect(sql).not.toMatch(/GRANT (USAGE|SELECT|EXECUTE)|ALTER DEFAULT PRIVILEGES/)
  })

  it('only assigns memberships on creation and checks existing roles for an exact rerun', () => {
    const { sql } = renderSql(manifest)
    expect(sql).toMatch(/IF workload_id IS NULL THEN[\s\S]+CREATE ROLE[\s\S]+GRANT[\s\S]+CONTINUE;/)
    for (const requirement of [
      'rolconnlimit = -1 AND rolvaliduntil IS NULL',
      'pg_db_role_setting WHERE setrole = workload_id',
      'member = gateway_id AND grantor = executor_id',
      'member = executor_id AND grantor = bootstrap_grantor',
      'Existing scoped role has an object dependency',
    ]) expect(sql).toContain(requirement)
  })

  it.each([
    { roles: ['coach_admin', 'coach_admin'] },
    { roles: ['coach_admin', 'coach_app;'] },
    { gatewayRole: 'authenticated' },
    { roleSetupMigration: '../../unrelated' },
    { activeObjectGrants: [{ role: 'coach_app', object: 'public.competitors' }] },
    { namedVaultReaders: ['provider.secret'] },
    { unexpected: 'ignored contract' },
  ])('rejects permission and manifest changes outside P2.1 (%#)', (overrides) => {
    expect(() => renderSql({ ...manifest, ...overrides })).toThrow()
  })

  it('reports both stale generated SQL and a mismatched migration without writing them', () => {
    const { sql } = renderSql(manifest)
    expect(checkedArtifacts(manifest, sql, sql)).toEqual([])
    expect(checkedArtifacts(manifest, sql + ' ', sql.replace('SET TRUE', 'SET FALSE'))).toEqual([
      'deploy/db-roles/coach_roles.sql differs from the role manifest',
      'supabase/migrations/20261202170000_prepare_scoped_database_roles.sql differs from the role manifest',
    ])
  })
})
