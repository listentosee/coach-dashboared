import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkVaultArtifacts, renderVaultSql, vaultAllowlistPairs, vaultReaderSource, writeVaultArtifacts } from './render-vault'

const manifest = JSON.parse(readFileSync('deploy/db-roles/vault-readers.json', 'utf8'))

describe('single Vault reader renderer', () => {
  it('renders exactly 24 pairs, a single reader, and only the reviewed legacy drops', () => {
    const { sql, sha256 } = renderVaultSql(manifest)
    expect(renderVaultSql({ ...manifest, readers: Object.fromEntries(Object.entries(manifest.readers).reverse()) }))
      .toEqual({ sql, sha256 })
    expect(sha256).toBe(createHash('sha256').update(sql.split('\n').slice(2).join('\n')).digest('hex'))
    expect(vaultAllowlistPairs(manifest)).toHaveLength(24)
    expect(vaultAllowlistPairs(manifest).filter(([role]) => role === 'coach_auth'))
      .toEqual([['coach_auth', 'DB_SUPABASE_AUTH_ADMIN_KEY']])
    expect(sql.match(/^CREATE FUNCTION .*$/gm)).toEqual(['CREATE FUNCTION public.get_coach_secret(p_name text)'])
    expect(sql.match(/^DROP FUNCTION .* RESTRICT;$/gm)).toHaveLength(43)
    expect(sql).toContain('DROP SCHEMA coach_secrets RESTRICT;')
    expect(sql).toContain('DROP SCHEMA coach_vault_private RESTRICT;')
    expect(sql).not.toMatch(/\b(?:INSERT INTO|UPDATE|DELETE FROM) vault\./)
  })

  it('puts the shipped gateway identity check ahead of the allowlist and Vault lookup', () => {
    const source = vaultReaderSource(manifest)
    const historical = readFileSync('supabase/migrations/20261203145911_auth_admin_workload.sql', 'utf8')
    const originalGuard = historical.match(/^BEGIN\n  IF session_user[\s\S]+?(?=\nEND;\n\$identity\$;)/m)?.[0]
    expect(originalGuard).toBeTruthy()
    expect(source).toContain(originalGuard)
    expect(source.lastIndexOf('Vault reader denied')).toBeLessThan(source.indexOf('FROM public.coach_secret_allowlist'))
    expect(source.indexOf('FROM public.coach_secret_allowlist')).toBeLessThan(source.indexOf('FROM vault.decrypted_secrets'))
  })

  it.each([
    { rpc: 'read_old' },
    { secretName: "name' with a quote" },
    { secretName: 'OTHER_ZOHO_REFRESH_TOKEN' },
    { roles: ['coach_auth'] },
    { roles: ['anon'] },
    { roles: ['coach_app', 'coach_app'] },
  ])('rejects invalid reader configuration %#', overrides => {
    expect(() => renderVaultSql({
      ...manifest,
      readers: { ...manifest.readers, zohoRefreshToken: { ...manifest.readers.zohoRefreshToken, ...overrides } },
    })).toThrow()
  })

  it('rejects duplicate workload issuer identities', () => {
    const candidate = structuredClone(manifest)
    candidate.issuers.coach_ingress = candidate.issuers.coach_app
    expect(() => renderVaultSql(candidate)).toThrow(/Duplicate workload issuer/)
  })

  it('creates the migration once and leaves artifacts intact on a conflicting regeneration', () => {
    const directory = mkdtempSync(join(tmpdir(), 'coach-vault-render-'))
    const generated = join(directory, 'generated.sql')
    const migration = join(directory, 'migration.sql')
    const { sql } = renderVaultSql(manifest)
    try {
      writeVaultArtifacts(sql, generated, migration)
      writeFileSync(generated, 'stale generated SQL')
      writeVaultArtifacts(sql, generated, migration)
      expect(readFileSync(generated, 'utf8')).toBe(sql)
      expect(() => writeVaultArtifacts(sql + ' ', generated, migration)).toThrow('Refusing to overwrite')
      expect(readFileSync(generated, 'utf8')).toBe(sql)
      expect(readFileSync(migration, 'utf8')).toBe(sql)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('flags stale generated and timestamped SQL independently', () => {
    const { sql } = renderVaultSql(manifest)
    expect(checkVaultArtifacts(manifest, sql, sql)).toEqual([])
    expect(checkVaultArtifacts(manifest, sql + ' ', sql)).toHaveLength(1)
    expect(checkVaultArtifacts(manifest, sql, sql + ' ')).toHaveLength(1)
  })
})
