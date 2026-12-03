import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import manifest from '../../deploy/db-roles/vault-readers.json'
import { b6RetiredPolicies, b6Version, renderB6Sql, renderCompetitorGuard, renderDataApiGuardSource } from './render-b6'

describe('B6 Data API enforcement contract', () => {
  it('pins the issuer for every admitted workload and keeps the enforce response shape', () => {
    const source = renderDataApiGuardSource()
    for (const [role, { id }] of Object.entries(manifest.issuers)) {
      expect(source).toContain("WHEN '" + role + "' THEN 'https://kms.vercel.com/" + id + "'")
    }
    expect(source).toContain("v_claim_role = 'service_role' OR v_set_role = 'service_role'")
    expect(source).toContain("v_claim_role IS DISTINCT FROM v_set_role")
    expect(source).toContain("COALESCE(v_claims ->> 'iat', v_claims ->> 'nbf')::numeric > 300")
    expect(source).toContain("RAISE SQLSTATE 'PGRST'")
    for (const key of ['CD403', 'CD401', 'X-CD-Guard']) expect(source).toContain(key)
    expect(source).not.toMatch(/system_settings|guard_hits|EXCEPTION WHEN OTHERS/)
    const publicProbe = readFileSync('deploy/db-roles/anon-lockout-production-probe.sql', 'utf8')
    expect(publicProbe).toContain(createHash('sha256').update(source).digest('hex'))
    const other = structuredClone(manifest)
    other.issuers.coach_ingress.id = '11111111-1111-4111-8111-111111111111'
    expect(() => renderDataApiGuardSource(other)).toThrow(/differs from the shipped reader/)
  })

  it('renders the signed-off migration and only the given trust-list change', () => {
    const { sql, sha256 } = renderB6Sql()
    expect(sql).toBe(readFileSync('supabase/migrations/' + b6Version + '_data_api_service_role_enforcement.sql', 'utf8'))
    expect(sha256).toBe(createHash('sha256').update(sql.split('\n').slice(2).join('\n')).digest('hex'))
    expect(b6RetiredPolicies).toHaveLength(9)
    expect(sql.match(/^REVOKE ALL ON ALL (?:TABLES|SEQUENCES|ROUTINES) IN SCHEMA .+$/gm)).toEqual([
      'REVOKE ALL ON ALL TABLES IN SCHEMA public, student_archive, team_image_security FROM service_role;',
      'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public, student_archive, team_image_security FROM service_role;',
      'REVOKE ALL ON ALL ROUTINES IN SCHEMA public, student_archive, team_image_security FROM service_role;',
    ])
    const competitor = renderCompetitorGuard()
    expect(competitor.before.replace("'service_role', ", '')).toBe(competitor.source)
    expect(sql).not.toMatch(/^ALTER DEFAULT PRIVILEGES .*IN SCHEMA .*storage/m)
  })
})
