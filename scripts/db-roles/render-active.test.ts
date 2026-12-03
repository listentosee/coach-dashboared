import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { checkActiveGrantArtifacts, parseActiveGrantManifest, renderActiveGrantsSql } from './render-active'

const raw: unknown = JSON.parse(readFileSync('deploy/db-roles/coach-role-grants.json', 'utf8'))

describe('B3a queue and worker grants renderer', () => {
  it('renders byte-stable exact column policies and the reviewed routine signatures', () => {
    const contract = parseActiveGrantManifest(raw)
    const { sql, sha256 } = renderActiveGrantsSql(raw)
    const reordered = {
      ...contract,
      activeObjectGrants: [...contract.activeObjectGrants].reverse(),
      legacyPolicyRoleNarrowing: [...contract.legacyPolicyRoleNarrowing].reverse(),
    }
    expect(renderActiveGrantsSql(reordered)).toEqual({ sql, sha256 })
    expect(sha256).toBe(createHash('sha256').update(sql.split('\n').slice(2).join('\n')).digest('hex'))
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.job_worker_claim(integer) TO coach_app;')
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.job_worker_fail(uuid, integer, text, integer) TO coach_app;')
    expect(sql).toContain('GRANT SELECT (id) ON TABLE public.job_worker_runs TO coach_admin;')
    expect(sql).toMatch(/FOR INSERT TO coach_app WITH CHECK \(source = 'vercel_cron_secret'\)/)
    expect(sql).toMatch(/FOR UPDATE TO coach_admin USING \(source = 'admin_manual'\) WITH CHECK \(source = 'admin_manual'\)/)
    expect(sql).toContain('ALTER POLICY job_queue_settings_admin ON public.job_queue_settings TO authenticated;')
    expect(sql).toContain('ALTER POLICY job_worker_runs_service_role_full ON public.job_worker_runs TO service_role;')
    expect(sql).not.toMatch(/GRANT (ALL|DELETE)|GRANT EXECUTE ON FUNCTION public\.job_queue_/)
  })

  it('keeps default leases, the pause gate, and guarded settlement in fixed wrappers', () => {
    const { sql } = renderActiveGrantsSql(raw)
    expect(sql).toContain("public.job_queue_claim(p_limit, interval '30 minutes')")
    expect(sql).toMatch(/FROM public\.job_queue_settings WHERE id = 1 FOR SHARE/)
    expect(sql).toMatch(/WHERE id = p_job_id AND status = 'running' AND attempts = p_attempts\s+FOR UPDATE/)
    expect(sql).toContain("status = 'succeeded' AND is_recurring = false")
    expect(sql).not.toContain('CREATE OR REPLACE FUNCTION public.job_queue_mark_failed')
  })

  it('rejects unreviewed routine signatures and malformed column grants', () => {
    const contract = parseActiveGrantManifest(raw)
    for (const invalid of [
      { ...contract, activeObjectGrants: [...contract.activeObjectGrants, contract.activeObjectGrants[0]] },
      { ...contract, activeObjectGrants: contract.activeObjectGrants.map((row) => row.object === 'job_worker_claim'
        ? { ...row, arguments: ['integer', 'interval'] }
        : row) },
      { ...contract, activeObjectGrants: contract.activeObjectGrants.map((row) => row.object === 'job_queue_settings'
        ? { ...row, columns: ['id,updated_at'] }
        : row) },
    ]) expect(() => renderActiveGrantsSql(invalid)).toThrow()
  })

  it('checks the versioned generated artifact and migration independently', () => {
    const { sql } = renderActiveGrantsSql(raw)
    expect(checkActiveGrantArtifacts(raw, sql, sql)).toEqual([])
    expect(checkActiveGrantArtifacts(raw, sql + ' ', sql)).toHaveLength(1)
    expect(checkActiveGrantArtifacts(raw, sql, sql + ' ')).toHaveLength(1)
  })
})

describe('B3b dashboard projection renderer', () => {
  it('projects each version without changing the historical migration bytes', () => {
    const version = '20261202175000'
    const { sql, sha256 } = renderActiveGrantsSql(raw, version)
    expect(sha256).toBe(createHash('sha256').update(sql.split('\n').slice(2).join('\n')).digest('hex'))
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.game_dashboard_private_rows(uuid, uuid, uuid[], text[]) TO coach_admin, coach_app;',
    )
    expect(sql).not.toMatch(/GRANT (SELECT|INSERT|UPDATE|DELETE|ALL)|job_worker_claim/)
    expect(sql).toContain("SET search_path = ''")
    expect(renderActiveGrantsSql(raw).sql).toBe(readFileSync(
      'supabase/migrations/20261202174000_scope_job_worker_operations.sql', 'utf8',
    ))
  })

  it('requires the same exact dashboard signature for both admitted roles', () => {
    const contract = parseActiveGrantManifest(raw)
    const rows = contract.activeObjectGrants.filter((grant) => grant.migrationVersion === '20261202175000')
    expect(rows).toHaveLength(2)
    expect(rows.map((row) => row.role).sort()).toEqual(['coach_admin', 'coach_app'])
    expect(() => parseActiveGrantManifest({
      ...contract,
      activeObjectGrants: contract.activeObjectGrants.filter((grant) => grant !== rows[0]),
    })).toThrow()
    expect(() => parseActiveGrantManifest({
      ...contract,
      activeObjectGrants: contract.activeObjectGrants.map((grant) => grant === rows[0]
        ? { ...grant, arguments: ['uuid', 'uuid', 'text[]', 'uuid[]'] }
        : grant),
    })).toThrow()
  })
})

describe('B3c scoped enqueue renderer', () => {
  const version = '20261202180000'

  it('renders only the four exact enqueue RPCs and preserves both installed artifact versions', () => {
    const { sql } = renderActiveGrantsSql(raw, version)
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.job_enqueue_roster(uuid, uuid, uuid, uuid[], boolean) TO coach_admin, coach_app;')
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.job_enqueue_admin(uuid, text, uuid, boolean, integer, boolean, uuid) TO coach_admin;')
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.job_enqueue_alert(uuid, uuid) TO coach_app;')
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.job_enqueue_child(uuid, integer, uuid) TO coach_app;')
    expect(sql).not.toMatch(/GRANT (INSERT|SELECT|UPDATE|DELETE|ALL)|CREATE OR REPLACE FUNCTION public\.job_queue_enqueue/)
    for (const [oldVersion, filename] of [
      ['20261202174000', 'scope_job_worker_operations'],
      ['20261202175000', 'scope_game_dashboard_private_rows'],
    ] as const) {
      expect(renderActiveGrantsSql(raw, oldVersion).sql).toBe(readFileSync(
        'supabase/migrations/' + oldVersion + '_' + filename + '.sql', 'utf8',
      ))
    }
  })

  it('rejects mismatched enqueue role, signature, and incomplete grants', () => {
    const manifest = parseActiveGrantManifest(raw)
    const roster = manifest.activeObjectGrants.find((row) => row.migrationVersion === version && row.object === 'job_enqueue_roster')!
    const alert = manifest.activeObjectGrants.find((row) => row.migrationVersion === version && row.object === 'job_enqueue_alert')!
    for (const grants of [
      manifest.activeObjectGrants.filter((row) => row !== roster),
      manifest.activeObjectGrants.map((row) => row === roster ? { ...row, arguments: ['uuid'] } : row),
      manifest.activeObjectGrants.map((row) => row === alert ? { ...row, role: 'coach_admin' } : row),
    ]) expect(() => parseActiveGrantManifest({ ...manifest, activeObjectGrants: grants })).toThrow()
  })
})

describe('B3d dashboard stats correction', () => {
  it('changes only the versioned dashboard routine body and preserves historical artifact bytes', () => {
    const prior = renderActiveGrantsSql(raw, '20261202175000').sql
    const correction = renderActiveGrantsSql(raw, '20261202181000').sql
    const definition = (sql: string) => sql.match(/CREATE OR REPLACE FUNCTION public\.game_dashboard_private_rows[\s\S]*?\$dashboard\$;/)?.[0]
    expect(definition(prior)).toBeDefined()
    expect(definition(correction)).toBe(definition(prior)!
      .replace("'stats', CASE WHEN caller_role = 'coach_admin' THEN COALESCE((", "'stats', COALESCE((")
      .replace("), '[]'::jsonb) ELSE '[]'::jsonb END,", "), '[]'::jsonb),"))
    expect(correction).not.toMatch(/^\s*(REVOKE|GRANT|ALTER TABLE|CREATE SCHEMA|COMMENT ON)\b/m)
    expect(correction).toContain('to_regprocedure')
    expect(correction).toContain('aclexplode')
    expect(correction).toContain('B3b scoped dashboard projection')
    for (const [version, name] of [
      ['20261202174000', 'scope_job_worker_operations'],
      ['20261202175000', 'scope_game_dashboard_private_rows'],
      ['20261202180000', 'scope_job_enqueue'],
    ] as const) {
      expect(renderActiveGrantsSql(raw, version).sql).toBe(readFileSync(
        'supabase/migrations/' + version + '_' + name + '.sql', 'utf8',
      ))
    }
  })
})

describe('B3e scoped game stats sync renderer', () => {
  const version = '20261202182000'

  it('renders only the exact workload RPC grants and preserves historical SQL', () => {
    const { sql } = renderActiveGrantsSql(raw, version)
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.game_stats_begin(uuid, boolean, boolean) TO coach_app;')
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.game_stats_finish(uuid, uuid, boolean, integer, integer) TO coach_app;')
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.game_stats_flash_plan(uuid, uuid, text[], uuid[]) TO coach_app;')
    expect(sql).not.toMatch(/^\s*(GRANT (SELECT|UPDATE|INSERT|ALL|DELETE)|ALTER TABLE|CREATE TABLE)\b/m)
    expect(sql).toContain('pg_catalog.sha256')
    expect(sql).toContain("WHEN p_completed THEN NULL ELSE 'Game Platform sync failed' END")
    for (const [previous, name] of [
      ['20261202174000', 'scope_job_worker_operations'],
      ['20261202175000', 'scope_game_dashboard_private_rows'],
      ['20261202180000', 'scope_job_enqueue'],
      ['20261202181000', 'scope_game_dashboard_coach_stats'],
    ] as const) {
      expect(renderActiveGrantsSql(raw, previous).sql).toBe(readFileSync(
        'supabase/migrations/' + previous + '_' + name + '.sql', 'utf8',
      ))
    }
  })

  it('refuses incomplete, differently typed or cross-role sync capabilities', () => {
    const contract = parseActiveGrantManifest(raw)
    const row = contract.activeObjectGrants.find((grant) => grant.migrationVersion === version)!
    for (const activeObjectGrants of [
      contract.activeObjectGrants.filter((grant) => grant !== row),
      contract.activeObjectGrants.map((grant) => grant === row ? { ...grant, role: 'coach_admin' } : grant),
      contract.activeObjectGrants.map((grant) => grant === row ? { ...grant, arguments: ['uuid'] } : grant),
    ]) expect(() => parseActiveGrantManifest({ ...contract, activeObjectGrants })).toThrow()
  })
})

describe('B3f scoped admin announcement drafts and history renderer', () => {
  const version = '20261202185000'

  it('renders only the three fixed admin RPC grants and preserves previous SQL', () => {
    const { sql, sha256 } = renderActiveGrantsSql(raw, version)
    expect(sql.match(/^GRANT .*$/gm)).toEqual([
      'GRANT EXECUTE ON FUNCTION public.announcement_admin_save_draft(uuid, uuid, text, text, text) TO coach_admin;',
      'GRANT EXECUTE ON FUNCTION public.announcement_admin_delete_draft(uuid, uuid) TO coach_admin;',
      'GRANT EXECUTE ON FUNCTION public.announcement_admin_history_stats(uuid, uuid[]) TO coach_admin;',
    ])
    expect(sql).not.toMatch(/^\s*(ALTER TABLE|CREATE TABLE)\b/m)
    const contract = parseActiveGrantManifest(raw)
    expect(renderActiveGrantsSql({
      ...contract,
      activeObjectGrants: [...contract.activeObjectGrants].reverse(),
    }, version)).toEqual({ sql, sha256 })
    for (const [previous, name] of [
      ['20261202174000', 'scope_job_worker_operations'],
      ['20261202175000', 'scope_game_dashboard_private_rows'],
      ['20261202180000', 'scope_job_enqueue'],
      ['20261202181000', 'scope_game_dashboard_coach_stats'],
      ['20261202182000', 'scope_game_stats_sync_runs'],
    ] as const) {
      expect(renderActiveGrantsSql(raw, previous).sql).toBe(readFileSync(
        'supabase/migrations/' + previous + '_' + name + '.sql', 'utf8',
      ))
    }
  })

  it('rejects incomplete, duplicated, broadened or differently typed grants', () => {
    const contract = parseActiveGrantManifest(raw)
    const row = contract.activeObjectGrants.find((grant) => grant.migrationVersion === version)!
    for (const activeObjectGrants of [
      contract.activeObjectGrants.filter((grant) => grant !== row),
      [...contract.activeObjectGrants, row],
      contract.activeObjectGrants.map((grant) => grant === row ? { ...grant, role: 'coach_app' } : grant),
      contract.activeObjectGrants.map((grant) => grant === row ? { ...grant, arguments: ['uuid'] } : grant),
    ]) expect(() => parseActiveGrantManifest({ ...contract, activeObjectGrants })).toThrow()
  })
})

describe('B3g School Geo write grant', () => {
  const version = '20261202190000'

  it('renders exactly the school geography RPC grant and rejects a broader contract', () => {
    const { sql } = renderActiveGrantsSql(raw, version)
    expect(sql.match(/^GRANT .*$/gm)).toEqual([
      'GRANT EXECUTE ON FUNCTION public.admin_set_coach_school_geo(uuid, uuid, jsonb) TO coach_admin;',
    ])
    const contract = parseActiveGrantManifest(raw)
    const grant = contract.activeObjectGrants.find((row) => row.migrationVersion === version)!
    for (const activeObjectGrants of [
      contract.activeObjectGrants.filter((row) => row !== grant),
      [...contract.activeObjectGrants, grant],
      contract.activeObjectGrants.map((row) => row === grant ? { ...row, role: 'coach_app' } : row),
      contract.activeObjectGrants.map((row) => row === grant ? { ...row, arguments: ['uuid', 'jsonb'] } : row),
    ]) expect(() => parseActiveGrantManifest({ ...contract, activeObjectGrants })).toThrow()
  })
})

describe('B3h NICE Framework seed grant', () => {
  const version = '20261202191000'

  it('renders exactly the reference upsert capability and rejects broader grants', () => {
    const { sql } = renderActiveGrantsSql(raw, version)
    expect(sql.match(/^GRANT .*$/gm)).toEqual([
      'GRANT EXECUTE ON FUNCTION public.admin_seed_nice_work_roles(uuid, jsonb) TO coach_admin;',
    ])
    expect(sql).toContain('ON CONFLICT (work_role_id) DO UPDATE')
    const contract = parseActiveGrantManifest(raw)
    const row = contract.activeObjectGrants.find((grant) => grant.migrationVersion === version)!
    for (const activeObjectGrants of [
      contract.activeObjectGrants.filter((grant) => grant !== row),
      [...contract.activeObjectGrants, row],
      contract.activeObjectGrants.map((grant) => grant === row ? { ...grant, role: 'coach_app' } : grant),
      contract.activeObjectGrants.map((grant) => grant === row ? { ...grant, arguments: ['uuid'] } : grant),
    ]) expect(() => parseActiveGrantManifest({ ...contract, activeObjectGrants })).toThrow()
  })
})

describe('B3i season archive grant', () => {
  const version = '20261202192000'

  it('renders one admin archive wrapper and preserves the old function', () => {
    const { sql } = renderActiveGrantsSql(raw, version)
    expect(sql.match(/^GRANT .*$/gm)).toEqual([
      'GRANT EXECUTE ON FUNCTION public.admin_run_season_archive(uuid, text, boolean) TO coach_admin;',
    ])
    expect(sql).toContain('p_dry_run boolean DEFAULT true')
    expect(sql).toContain('public.run_season_archive(p_season_label, dry_run)')
    expect(sql).not.toMatch(/(ALTER FUNCTION|CREATE OR REPLACE FUNCTION|REVOKE ALL ON FUNCTION) public\.run_season_archive\(/)
    const contract = parseActiveGrantManifest(raw)
    const row = contract.activeObjectGrants.find((grant) => grant.migrationVersion === version)!
    for (const activeObjectGrants of [
      contract.activeObjectGrants.filter((grant) => grant !== row),
      [...contract.activeObjectGrants, row],
      contract.activeObjectGrants.map((grant) => grant === row ? { ...grant, role: 'coach_app' } : grant),
      contract.activeObjectGrants.map((grant) => grant === row ? { ...grant, arguments: ['text', 'boolean'] } : grant),
    ]) expect(() => parseActiveGrantManifest({ ...contract, activeObjectGrants })).toThrow()
  })
})

describe('B3j message read status grant', () => {
  const version = '20261202193000'

  it('renders exactly the fixed admin projection grant and rejects a broader contract', () => {
    const { sql } = renderActiveGrantsSql(raw, version)
    expect(sql.match(/^GRANT .*$/gm)).toEqual([
      'GRANT EXECUTE ON FUNCTION public.admin_message_read_status(uuid, uuid) TO coach_admin;',
    ])
    expect(sql).toContain('WHERE receipt.message_id = p_message')
    expect(sql).toContain('ORDER BY receipt.read_at DESC')
    const contract = parseActiveGrantManifest(raw)
    const row = contract.activeObjectGrants.find((grant) => grant.migrationVersion === version)!
    for (const activeObjectGrants of [
      contract.activeObjectGrants.filter((grant) => grant !== row),
      [...contract.activeObjectGrants, row],
      contract.activeObjectGrants.map((grant) => grant === row ? { ...grant, role: 'coach_app' } : grant),
      contract.activeObjectGrants.map((grant) => grant === row ? { ...grant, arguments: ['uuid'] } : grant),
    ]) expect(() => parseActiveGrantManifest({ ...contract, activeObjectGrants })).toThrow()
  })
})

describe('B3k analytics share-link grants', () => {
  const version = '20261202194000'

  it('pins creation to coach_admin and redemption to coach_app', () => {
    const { sql } = renderActiveGrantsSql(raw, version)
    expect(sql.match(/^GRANT .*$/gm)).toEqual([
      'GRANT EXECUTE ON FUNCTION public.admin_create_analytics_share_link(uuid, text, integer, integer) TO coach_admin;',
      'GRANT EXECUTE ON FUNCTION public.analytics_share_link_redeem(text) TO coach_app;',
    ])
    expect(sql).toContain('FOR UPDATE')
    const contract = parseActiveGrantManifest(raw)
    const row = contract.activeObjectGrants.find((grant) => grant.migrationVersion === version)!
    for (const activeObjectGrants of [
      contract.activeObjectGrants.filter((grant) => grant !== row),
      [...contract.activeObjectGrants, row],
      contract.activeObjectGrants.map((grant) => grant === row ? { ...grant, arguments: ['text'] } : grant),
    ]) expect(() => parseActiveGrantManifest({ ...contract, activeObjectGrants })).toThrow()
  })
})

describe('B3l email conflict index grant', () => {
  const version = '20261202195000'

  it('renders exactly one scoped email-position check and rejects a broader contract', () => {
    const { sql } = renderActiveGrantsSql(raw, version)
    expect(sql.match(/^GRANT .*$/gm)).toEqual([
      'GRANT EXECUTE ON FUNCTION public.email_conflict_indexes(uuid, text[], uuid[], uuid[]) TO coach_app;',
    ])
    expect(sql).toContain('RETURNS integer[]')
    expect(sql).toContain('WITH ORDINALITY')
    const contract = parseActiveGrantManifest(raw)
    const row = contract.activeObjectGrants.find((grant) => grant.migrationVersion === version)!
    for (const activeObjectGrants of [
      contract.activeObjectGrants.filter((grant) => grant !== row),
      [...contract.activeObjectGrants, row],
      contract.activeObjectGrants.map((grant) => grant === row ? { ...grant, role: 'coach_admin' } : grant),
    ]) expect(() => parseActiveGrantManifest({ ...contract, activeObjectGrants })).toThrow()
  })
})

describe('B3m message admin alert grant', () => {
  const version = '20261202200000'

  it('renders only the boolean message alert queue capability and rejects a broader grant', () => {
    const { sql } = renderActiveGrantsSql(raw, version)
    expect(sql.match(/^GRANT .*$/gm)).toEqual([
      'GRANT EXECUTE ON FUNCTION public.message_queue_admin_alerts(uuid, uuid) TO coach_app;',
    ])
    expect(sql).toContain('RETURNS boolean')
    expect(sql).toContain('ON CONFLICT (recipient_id, message_id) DO NOTHING')
    const contract = parseActiveGrantManifest(raw)
    const row = contract.activeObjectGrants.find((grant) => grant.migrationVersion === version)!
    for (const activeObjectGrants of [
      contract.activeObjectGrants.filter((grant) => grant !== row),
      [...contract.activeObjectGrants, row],
      contract.activeObjectGrants.map((grant) => grant === row ? { ...grant, role: 'coach_admin' } : grant),
    ]) expect(() => parseActiveGrantManifest({ ...contract, activeObjectGrants })).toThrow()
  })
})

describe('B3o profile link validation grant', () => {
  const version = '20261202201000'

  it('renders only the scalar app lookup and rejects a broader grant', () => {
    const { sql } = renderActiveGrantsSql(raw, version)
    expect(sql.match(/^GRANT .*$/gm)).toEqual([
      'GRANT EXECUTE ON FUNCTION public.active_competitor_profile_id(text) TO coach_app;',
    ])
    expect(sql).toContain('RETURNS uuid')
    expect(sql).toContain('profile_update_token_expires > pg_catalog.statement_timestamp()')
    const contract = parseActiveGrantManifest(raw)
    const row = contract.activeObjectGrants.find((grant) => grant.migrationVersion === version)!
    for (const activeObjectGrants of [
      contract.activeObjectGrants.filter((grant) => grant !== row),
      [...contract.activeObjectGrants, row],
      contract.activeObjectGrants.map((grant) => grant === row ? { ...grant, role: 'coach_admin' } : grant),
    ]) expect(() => parseActiveGrantManifest({ ...contract, activeObjectGrants })).toThrow()
  })
})

describe('B3p profile form projection grant', () => {
  const version = '20261202202000'

  it('renders only the fixed app profile form projection and rejects a broader grant', () => {
    const { sql } = renderActiveGrantsSql(raw, version)
    expect(sql.match(/^GRANT .*$/gm)).toEqual([
      'GRANT EXECUTE ON FUNCTION public.read_competitor_profile_for_update(text) TO coach_app;',
    ])
    expect(sql).toContain('RETURNS jsonb')
    expect(sql).toContain('profile_update_token_expires > pg_catalog.statement_timestamp()')
    expect(sql).not.toContain('to_jsonb(competitor)')
    const contract = parseActiveGrantManifest(raw)
    const row = contract.activeObjectGrants.find((grant) => grant.migrationVersion === version)!
    for (const activeObjectGrants of [
      contract.activeObjectGrants.filter((grant) => grant !== row),
      [...contract.activeObjectGrants, row],
      contract.activeObjectGrants.map((grant) => grant === row ? { ...grant, role: 'coach_admin' } : grant),
    ]) expect(() => parseActiveGrantManifest({ ...contract, activeObjectGrants })).toThrow()
  })
})

describe('B3q profile link save grant', () => {
  const version = '20261202203000'

  it('renders one scoped save routine and rejects a broader grant', () => {
    const { sql } = renderActiveGrantsSql(raw, version)
    expect(sql.match(/^GRANT .*$/gm)).toEqual([
      'GRANT EXECUTE ON FUNCTION public.save_competitor_profile_from_link(text, jsonb, text, boolean) TO coach_app;',
    ])
    expect(sql).toContain('FOR UPDATE')
    expect(sql).toContain('public.derive_competitor_status(competitor)')
    expect(sql).toContain('public.job_queue_enqueue(')
    const contract = parseActiveGrantManifest(raw)
    const row = contract.activeObjectGrants.find((grant) => grant.migrationVersion === version)!
    for (const activeObjectGrants of [
      contract.activeObjectGrants.filter((grant) => grant !== row),
      [...contract.activeObjectGrants, row],
      contract.activeObjectGrants.map((grant) => grant === row ? { ...grant, role: 'coach_admin' } : grant),
    ]) expect(() => parseActiveGrantManifest({ ...contract, activeObjectGrants })).toThrow()
  })
})

describe('B3r participation reservation grants', () => {
  const version = '20261202204000'

  it('renders only the three scoped reservation routines and rejects a broader grant', () => {
    const { sql } = renderActiveGrantsSql(raw, version)
    expect(sql.match(/^GRANT .*$/gm)).toEqual([
      'GRANT EXECUTE ON FUNCTION public.reserve_competitor_participation(text, text, text) TO coach_app;',
      'GRANT EXECUTE ON FUNCTION public.complete_competitor_participation(text, text) TO coach_app;',
      'GRANT EXECUTE ON FUNCTION public.release_competitor_participation(text) TO coach_app;',
    ])
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS participation_security.pending_sends')
    expect(sql).toContain('extensions.digest(handle, ')
    expect(sql).toContain('REVOKE ALL ON TABLE participation_security.pending_sends')
    const contract = parseActiveGrantManifest(raw)
    const row = contract.activeObjectGrants.find((grant) => grant.migrationVersion === version)!
    for (const activeObjectGrants of [
      contract.activeObjectGrants.filter((grant) => grant !== row),
      [...contract.activeObjectGrants, row],
      contract.activeObjectGrants.map((grant) => grant === row ? { ...grant, role: 'coach_admin' } : grant),
    ]) expect(() => parseActiveGrantManifest({ ...contract, activeObjectGrants })).toThrow()
  })
})

describe('B3s claimed profile onboarding grants', () => {
  const version = '20261202205000'

  it('renders only the claimed-job reads and writes for coach_app', () => {
    const { sql } = renderActiveGrantsSql(raw, version)
    expect(sql.match(/^GRANT .*$/gm)).toEqual([
      'GRANT EXECUTE ON FUNCTION public.read_profile_onboarding_job(uuid, integer) TO coach_app;',
      'GRANT EXECUTE ON FUNCTION public.record_profile_onboarding_coach(uuid, integer, integer, text, text) TO coach_app;',
      'GRANT EXECUTE ON FUNCTION public.complete_profile_onboarding_job(uuid, integer, integer, text, text, text, text) TO coach_app;',
      'GRANT EXECUTE ON FUNCTION public.record_profile_onboarding_failure(uuid, integer, text) TO coach_app;',
    ])
    expect(sql).toContain("job.attempts = p_attempt")
    expect(sql).toContain("job.payload->>'source' = 'profile_update'")
    expect(sql).toContain("NULL, 'data_disclosed_game_platform', 'competitor'")
    const contract = parseActiveGrantManifest(raw)
    const row = contract.activeObjectGrants.find((grant) => grant.migrationVersion === version)!
    for (const activeObjectGrants of [
      contract.activeObjectGrants.filter((grant) => grant !== row),
      [...contract.activeObjectGrants, row],
      contract.activeObjectGrants.map((grant) => grant === row ? { ...grant, role: 'coach_admin' } : grant),
    ]) expect(() => parseActiveGrantManifest({ ...contract, activeObjectGrants })).toThrow()
  })
})

describe('B3t SendGrid ingress grant', () => {
  const version = '20261202210000'

  it('grants one column-checked event routine to coach_ingress only', () => {
    const { sql } = renderActiveGrantsSql(raw, version)
    expect(sql.match(/^GRANT .*$/gm)).toEqual([
      'GRANT EXECUTE ON FUNCTION public.record_sendgrid_email_events(jsonb) TO coach_ingress;',
    ])
    expect(sql).toContain("('agreements', 'competitor_id', 'uuid'::regtype)")
    expect(sql).toContain("('competitors', 'parent_email_invalid_reason', 'text'::regtype)")
    expect(sql).toContain('pg_catalog.cardinality(recipient_ids) IS DISTINCT FROM 1')
    expect(sql).toContain('GET DIAGNOSTICS changed = ROW_COUNT')
    const contract = parseActiveGrantManifest(raw)
    const row = contract.activeObjectGrants.find((grant) => grant.migrationVersion === version)!
    for (const activeObjectGrants of [
      contract.activeObjectGrants.filter((grant) => grant !== row),
      [...contract.activeObjectGrants, row],
      contract.activeObjectGrants.map((grant) => grant === row ? { ...grant, role: 'coach_app' } : grant),
    ]) expect(() => parseActiveGrantManifest({ ...contract, activeObjectGrants })).toThrow()
  })
})

describe('B3u Zoho completion grants', () => {
  const version = '20261202211000'

  it('pins exact ingress and worker routines, upload-only Storage and both admitted worker sources', () => {
    const { sql } = renderActiveGrantsSql(raw, version)
    expect(sql.match(/^GRANT .*$/gm)).toEqual([
      'GRANT EXECUTE ON FUNCTION public.admit_zoho_webhook_event(text, text) TO coach_ingress;',
      'GRANT EXECUTE ON FUNCTION public.begin_zoho_agreement_completion(uuid, integer) TO coach_app;',
      'GRANT EXECUTE ON FUNCTION public.complete_zoho_agreement_job(uuid, integer) TO coach_app;',
      'GRANT EXECUTE ON FUNCTION zoho_webhook_security.can_insert_signed_pdf(text) TO coach_app;',
      'GRANT USAGE ON SCHEMA storage TO coach_app;',
      'GRANT INSERT ON TABLE storage.objects TO coach_app;',
    ])
    expect(sql).toContain("WITH CHECK (bucket_id = 'signatures' AND zoho_webhook_security.can_insert_signed_pdf(name));")
    expect(sql.match(/job\.payload->>'source' IN \('profile_update', 'agreement_completed'\)/g)).toHaveLength(4)
    expect(sql).toContain("job.status = 'running' AND job.task_type = 'zoho_complete_agreement'")
    const ensureBucket = "INSERT INTO storage.buckets (id, name, public)\nVALUES ('signatures', 'signatures', false)\nON CONFLICT (id) DO NOTHING;"
    expect(sql).toContain(ensureBucket)
    expect(sql.indexOf(ensureBucket)).toBeLessThan(sql.indexOf('Zoho signatures bucket must be private'))
    expect(sql).toContain("('storage', 'objects', 'name', 'text'::regtype)")
    expect(sql).toContain("('public', 'agreements', 'signed_pdf_path', 'text'::regtype)")
    const contract = parseActiveGrantManifest(raw)
    const rows = contract.activeObjectGrants.filter((grant) => grant.migrationVersion === version)
    expect(rows).toHaveLength(4)
    for (const row of rows) {
      expect(() => parseActiveGrantManifest({
        ...contract,
        activeObjectGrants: contract.activeObjectGrants.filter((grant) => grant !== row),
      })).toThrow()
    }
  })
})

describe('B3v Fillout survey grants', () => {
  const version = '20261202212000'

  it('pins the exact admission and worker signatures without grants on the private state', () => {
    const { sql } = renderActiveGrantsSql(raw, version)
    expect(sql.match(/^GRANT .+$/gm)?.sort()).toEqual([
      'GRANT EXECUTE ON FUNCTION public.begin_fillout_survey_enrichment(uuid, integer) TO coach_app;',
      'GRANT EXECUTE ON FUNCTION public.complete_fillout_survey_enrichment(uuid, integer, text, text, jsonb, text) TO coach_app;',
      'GRANT EXECUTE ON FUNCTION public.record_fillout_surveys(jsonb) TO coach_ingress;',
    ])
    expect(sql).toContain('ALTER TABLE fillout_survey_security.pending_enrichment ENABLE ROW LEVEL SECURITY;')
    expect(sql).toContain('INSERT INTO public.activity_logs')
    expect(sql).toContain("job.status = 'running' AND job.task_type = 'fillout_enrich_survey'")
  })

  it('rejects widening the ingress grant to the worker role or omitting it', () => {
    const manifest = parseActiveGrantManifest(raw)
    const swapped = manifest.activeObjectGrants.map(row => row.object === 'record_fillout_surveys'
      ? { ...row, role: 'coach_app' } : row)
    expect(() => renderActiveGrantsSql({ ...manifest, activeObjectGrants: swapped }, version)).toThrow()
    const missing = manifest.activeObjectGrants.filter(row => row.object !== 'record_fillout_surveys')
    expect(() => renderActiveGrantsSql({ ...manifest, activeObjectGrants: missing }, version)).toThrow()
  })
})
