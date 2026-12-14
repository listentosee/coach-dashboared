import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkVaultArtifacts, historicalVaultManifest as manifest, historicalVaultReaderSource, renderVaultSql, vaultAllowlistPairs, vaultReaderSource, writeVaultArtifacts } from './render-vault'

const liveManifest = JSON.parse(readFileSync('deploy/db-roles/vault-readers.json', 'utf8'))

describe('Vault allowlist retirement renderer', () => {
  it('renders an exact and repeatable two-pair retirement from the reviewed manifest', () => {
    const { sql, sha256 } = renderVaultSql(manifest)
    expect(renderVaultSql({ ...manifest, readers: Object.fromEntries(Object.entries(manifest.readers).reverse()) }))
      .toEqual({ sql, sha256 })
    expect(sha256).toBe(createHash('sha256').update(sql.split('\n').slice(2).join('\n')).digest('hex'))
    const pairs = vaultAllowlistPairs(manifest)
    expect(pairs).toHaveLength(22)
    expect(new Set(pairs.map(([, name]) => name)).size).toBe(19)
    expect(pairs.filter(([role]) => role === 'coach_auth')).toEqual([['coach_auth', 'DB_SUPABASE_AUTH_ADMIN_KEY']])
    expect(pairs.map(([, name]) => name)).not.toContain('CRON_SECRET')
    expect(pairs.map(([, name]) => name)).not.toContain('INTERNAL_SYNC_SECRET')
    expect(sql).toContain("WHERE db_role = 'coach_ingress' AND secret_name IN ('CRON_SECRET', 'INTERNAL_SYNC_SECRET')")
    expect(sql).not.toMatch(/(?:CREATE|ALTER|DROP) FUNCTION|\b(?:INSERT INTO|UPDATE|DELETE FROM) vault\./)
  })

  it('ties the live student issuer to the forward guard and next Vault reader', () => {
    const { id, subject } = liveManifest.issuers.coach_student
    expect(vaultReaderSource(liveManifest)).toContain("('coach_student', 'https://kms.vercel.com/" + id + "', '" + subject + "')")
    expect(() => vaultReaderSource({ ...liveManifest, migrationVersion: manifest.migrationVersion })).toThrow()
    const invalid = structuredClone(liveManifest)
    invalid.issuers.coach_student.subject = '11111111-1111-4111-8111-111111111111'
    expect(() => vaultReaderSource(invalid)).toThrow(/differs from the shipped reader/)
  })

  it('admits the SAML, Monday and Flash CTF names to their approved roles only', () => {
    const pairs = vaultAllowlistPairs(liveManifest);
    expect(pairs).toHaveLength(30);
    expect(pairs.filter(([, name]) => name === 'MONDAY_WEBHOOK_SECRET')).toEqual([
      ['coach_ingress', 'MONDAY_WEBHOOK_SECRET'],
    ]);
    expect(pairs.filter(([, name]) => name === 'GAME_PLATFORM_CTF_API_TOKEN')).toEqual([
      ['coach_app', 'GAME_PLATFORM_CTF_API_TOKEN'],
    ]);
    expect(pairs.filter(([role]) => role === 'coach_student')).toEqual([
      ['coach_student', 'GAME_PLATFORM_SAML_CERTIFICATE'], ['coach_student', 'GAME_PLATFORM_SAML_PRIVATE_KEY'],
    ]);
    const expandedStudent = structuredClone(liveManifest);
    expandedStudent.readers.gamePlatformSso.roles.push('coach_student');
    expect(() => vaultReaderSource(expandedStudent)).toThrow(/approved SAML, Monday and Flash CTF readers/);
    const expandedIngress = structuredClone(liveManifest);
    expandedIngress.readers.gamePlatformSamlKey.roles.push('coach_ingress');
    expect(() => vaultReaderSource(expandedIngress)).toThrow(/approved SAML, Monday and Flash CTF readers/);
    const expandedMonday = structuredClone(liveManifest);
    expandedMonday.readers.mondayWebhookVerify.roles.push('coach_app');
    expect(() => vaultReaderSource(expandedMonday)).toThrow(/approved SAML, Monday and Flash CTF readers/);
    const expandedFlash = structuredClone(liveManifest);
    expandedFlash.readers.gamePlatformCtfApi.roles.push('coach_student');
    expect(() => vaultReaderSource(expandedFlash)).toThrow(/approved SAML, Monday and Flash CTF readers/);
  });

  it('rejects unrelated substitutions with the same number of roles and names', () => {
    const candidate = structuredClone(manifest)
    candidate.readers.zohoRefreshToken.roles = ['coach_admin']
    expect(() => renderVaultSql(candidate)).toThrow(/beyond the two approved removals/)
  })

  it('pins the existing issuer even when the proposed issuer is unique', () => {
    const candidate = structuredClone(manifest)
    candidate.issuers.coach_ingress.id = '11111111-1111-4111-8111-111111111111'
    expect(() => renderVaultSql(candidate)).toThrow(/differs from the shipped reader/)
  })

  it('puts the shipped gateway identity check ahead of the allowlist and Vault lookup', () => {
    const source = historicalVaultReaderSource(manifest)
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
