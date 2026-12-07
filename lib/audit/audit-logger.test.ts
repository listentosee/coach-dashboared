import type { SupabaseClient } from '@supabase/supabase-js';
import { expect, it, vi } from 'vitest';
import { AuditLogger } from './audit-logger';

function auditFixture() {
  const insert = vi.fn().mockResolvedValue({ error: null });
  const from = vi.fn().mockReturnValue({ insert });
  return { supabase: { from } as unknown as SupabaseClient, insert, from };
}

const actor = 'fixture-actor';
const head = 'fixture-head';

it.each([false, true])('records disclosure metadata with roster ownership supplied: %s', async (delegated) => {
  const { supabase, from, insert } = auditFixture();

  await AuditLogger.logDisclosure(supabase, {
    competitorId: 'fixture-competitor',
    disclosedTo: 'Zoho',
    purpose: 'Fixture consent',
    userId: actor,
    ...(delegated ? { rosterOwnerId: head } : {}),
  });

  expect(from).toHaveBeenCalledExactlyOnceWith('activity_logs');
  expect(insert).toHaveBeenCalledTimes(1);
  const record = insert.mock.calls[0][0];
  expect(record).toMatchObject({
    user_id: actor,
    entity_id: 'fixture-competitor',
    metadata: { disclosed_to: 'Zoho', purpose: 'Fixture consent' },
  });
  if (delegated) expect(record.metadata.roster_owner_id).toBe(head);
  else expect(record.metadata).not.toHaveProperty('roster_owner_id');
});

it.each([false, true])('records bulk import metadata with roster ownership supplied: %s', async (delegated) => {
  const { supabase, from, insert } = auditFixture();

  await AuditLogger.logBulkImport(supabase, {
    userId: actor, coachId: head,
    stats: { inserted: 2, updated: 1, skipped: 0, errors: 0 },
    ...(delegated ? { rosterOwnerId: head } : {}),
  });

  expect(from).toHaveBeenCalledExactlyOnceWith('activity_logs');
  expect(insert).toHaveBeenCalledTimes(1);
  const record = insert.mock.calls[0][0];
  expect(record).toMatchObject({
    user_id: actor,
    action: 'competitor_bulk_imported',
    metadata: { coach_id: head, total_processed: 3 },
  });
  if (delegated) expect(record.metadata.roster_owner_id).toBe(head);
  else expect(record.metadata).not.toHaveProperty('roster_owner_id');
});
