import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkVaultArtifacts, renderVaultRenames, renderVaultSql, writeVaultArtifacts } from './render-vault'

const draft = JSON.parse(readFileSync('deploy/db-roles/vault-readers.json', 'utf8'))
const manifest = structuredClone(draft)
manifest.issuers.coach_ingress.id = '22222222-2222-4222-8222-222222222222'

describe('B2 Vault reader renderer', () => {
  it('renders deterministic fixed capabilities from the reviewed manifest', () => {
    const { sql, sha256 } = renderVaultSql(manifest)
    expect(renderVaultSql({ ...manifest, readers: Object.fromEntries(Object.entries(manifest.readers).reverse()) }))
      .toEqual({ sql, sha256 })
    expect(sha256).toBe(createHash('sha256').update(sql.split('\n').slice(2).join('\n')).digest('hex'))
    expect(sql).toContain('GRANT coach_ingress TO authenticator WITH ADMIN FALSE, INHERIT FALSE, SET TRUE')
    expect(sql).toContain('CREATE OR REPLACE FUNCTION coach_vault_private.read_zoho_refresh_token()')
    expect(sql).toContain('CREATE OR REPLACE FUNCTION coach_secrets.read_zoho_refresh_token()')
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION coach_secrets.read_zoho_refresh_token() TO coach_app;')
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION coach_secrets.read_cron_verifier() TO coach_ingress;')
    expect(sql).toContain('SET search_path = \'\'')
    expect(sql).not.toMatch(/GRANT .* ON .*vault[.]decrypted_secrets/i)
  })

  it('validates effective gateway identity before a fixed-name lookup', () => {
    const { sql } = renderVaultSql(manifest)
    expect(sql).toContain("session_user IS DISTINCT FROM 'authenticator'")
    expect(sql).toContain("pg_catalog.current_setting('role', true)")
    expect(sql).toContain("pg_catalog.current_setting('request.jwt.claims', true)")
    expect(sql).toMatch(/PERFORM coach_vault_private[.]assert_reader_identity.*;\n[\s\S]*SELECT decrypted_secret INTO STRICT value/)
    expect(sql).toContain('FROM vault.decrypted_secrets')
    expect(sql).toContain("WHERE name = 'ZOHO_REFRESH_TOKEN';")
  })

  it('uses the exact environment name for providers and one manifest-defined Auth Admin name', () => {
    const mismatch = structuredClone(manifest)
    mismatch.readers.zohoRefreshToken.secretName = 'OTHER_ZOHO_REFRESH_TOKEN'
    expect(() => renderVaultSql(mismatch)).toThrow(/environment variable/)

    const renamed = structuredClone(manifest)
    renamed.readers.authAdminKey.secretName = 'DB_SUPABASE_AUTH_ADMIN_FIXTURE'
    expect(renderVaultSql(renamed, 'auth-admin').sql).toContain("WHERE name = 'DB_SUPABASE_AUTH_ADMIN_FIXTURE';")
  })

  it('generates only the 21 private replacements with the reviewed names', () => {
    const { sql } = renderVaultRenames(manifest)
    expect(sql.match(/^CREATE OR REPLACE FUNCTION .*$/gm)).toHaveLength(21)
    expect(sql).not.toMatch(/^CREATE OR REPLACE FUNCTION coach_secrets[.]/m)
    expect(sql).not.toMatch(/^(?:GRANT|REVOKE|ALTER ROLE|CREATE ROLE) /m)
    expect(sql).toContain(`WHERE name = '${manifest.readers.authAdminKey.secretName}';`)
    expect(sql).toContain("WHERE name = 'ZOHO_REFRESH_TOKEN';")
    expect(sql).toContain('Vault reader source or ACL has changed outside the approved name replacement')
  })

  it('refuses an unconfigured ingress issuer and aliased issuer identities', () => {
    const unresolved = structuredClone(manifest)
    unresolved.issuers.coach_ingress.id = null
    expect(() => renderVaultSql(unresolved)).toThrow()
    unresolved.issuers.coach_ingress.id = unresolved.issuers.coach_app.id
    expect(() => renderVaultSql(unresolved)).toThrow()
  })

  it.each([
    { rpc: 'read_bad(); grant execute' },
    { secretName: "name' with a quote" },
    { roles: ['anon'] },
    { roles: ['coach_app', 'coach_app'] },
  ])('rejects invalid reader configuration %#', overrides => {
    expect(() => renderVaultSql({
      ...manifest,
      readers: { ...manifest.readers, zohoRefreshToken: { ...manifest.readers.zohoRefreshToken, ...overrides } },
    })).toThrow()
  })

  it('creates the migration once and leaves artifacts intact on a conflicting regeneration', () => {
    const directory = mkdtempSync(join(tmpdir(), 'coach-b2-vault-render-'))
    const generated = join(directory, 'generated.sql')
    const migration = join(directory, 'migration.sql')
    const { sql } = renderVaultSql(manifest)
    try {
      writeVaultArtifacts(sql, generated, migration)
      expect(readFileSync(migration, 'utf8')).toBe(sql)
      expect(readFileSync(generated, 'utf8')).toBe(sql)

      writeFileSync(generated, 'stale generated SQL')
      writeVaultArtifacts(sql, generated, migration)
      expect(readFileSync(generated, 'utf8')).toBe(sql)

      expect(() => writeVaultArtifacts(sql + ' ', generated, migration)).toThrow('Refusing to overwrite')
      expect(readFileSync(migration, 'utf8')).toBe(sql)
      expect(readFileSync(generated, 'utf8')).toBe(sql)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('flags stale generated and timestamped SQL independently', () => {
    const { sql } = renderVaultSql(manifest)
    const rename = renderVaultRenames(manifest).sql
    expect(checkVaultArtifacts(manifest, sql, rename)).toEqual([])
    expect(checkVaultArtifacts(manifest, sql + ' ', rename)).toHaveLength(1)
    expect(checkVaultArtifacts(manifest, sql, rename + ' ')).toHaveLength(1)
  })
})
