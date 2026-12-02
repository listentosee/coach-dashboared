import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialUnavailableError } from '@/lib/secrets';
import { generateForTeam } from './generate';

const mocks = vi.hoisted(() => ({ generateImage: vi.fn(), readCredential: vi.fn() }));
vi.mock('@/lib/integrations/gemini/image', () => ({ generateImage: mocks.generateImage }));

vi.mock('@/lib/secrets', () => ({
  readCredential: mocks.readCredential,
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));

const teamId = 'fixture-other-owner-team';
const newId = 'fixture-new-candidate';
const priorId = 'fixture-prior-candidate';
const priorPath = '_candidates/' + priorId + '.png';
const path = '_candidates/' + newId + '.jpg';
const bytes = Buffer.from([1, 2, 3]);
const image = { bytes, mimeType: 'image/jpeg', modelUsed: 'fixture-model' };

function fixtureClient(prior: { id: string; candidate_path: string | null } | null = null) {
  const team = {
    id: teamId, name: 'Fixture Team', coach_id: 'fixture-other-coach',
    profiles: { school_name: 'Fixture School', full_name: 'Fixture Coach' },
  };
  const members = [
    { competitor_id: 'fixture-active', competitors: {
      first_name: 'FixtureMember', grade: '10', gender: null, race: null, ethnicity: null,
      level_of_technology: 'beginner', game_platform_id: 'fixture-platform-account', is_active: true,
    } },
    { competitor_id: 'fixture-inactive', competitors: {
      first_name: 'FixtureExcluded', game_platform_id: 'fixture-inactive-account', is_active: false,
    } },
  ];
  const teamEq = vi.fn().mockReturnValue({
    single: vi.fn().mockResolvedValue({ data: team, error: null }),
  });
  const selectTeam = vi.fn().mockReturnValue({ eq: teamEq });
  const rosterEq = vi.fn().mockResolvedValue({ data: members, error: null });
  const selectRoster = vi.fn().mockReturnValue({ eq: rosterEq });
  const priorEq = vi.fn().mockReturnValue({
    maybeSingle: vi.fn().mockResolvedValue({ data: prior, error: null }),
  });
  const selectPrior = vi.fn().mockReturnValue({ eq: priorEq });
  const selectInserted = vi.fn().mockReturnValue({
    single: vi.fn().mockResolvedValue({ data: { id: newId }, error: null }),
  });
  const insert = vi.fn().mockReturnValue({ select: selectInserted });
  const updateEq = vi.fn().mockResolvedValue({ error: null });
  const update = vi.fn().mockReturnValue({ eq: updateEq });
  const remove = vi.fn().mockResolvedValue({ error: null });
  const upload = vi.fn().mockResolvedValue({ error: null });
  const bucket = vi.fn().mockReturnValue({ remove, upload });
  const from = vi.fn((relation: string) => {
    if (relation === 'teams') return { select: selectTeam };
    if (relation === 'team_members') return { select: selectRoster };
    if (relation === 'team_image_candidates') return { select: selectPrior, insert, update };
    throw new Error('Unexpected relation');
  });
  const client = { from, storage: { from: bucket } } as unknown as SupabaseClient;
  return {
    client, from, selectTeam, teamEq, selectRoster, rosterEq, selectPrior, priorEq,
    insert, selectInserted, update, updateEq, bucket, remove, upload,
  };
}

describe('generateForTeam with an injected client', () => {
  beforeEach(() => {
    mocks.readCredential.mockReset().mockResolvedValue('fixture-image-key');
    mocks.generateImage.mockReset();
    mocks.generateImage.mockResolvedValue(image);
  });

  it('preserves the candidate and stored image if the scoped credential is unavailable', async () => {
    const db = fixtureClient({ id: priorId, candidate_path: priorPath });
    mocks.readCredential.mockRejectedValue(new CredentialUnavailableError());

    await expect(generateForTeam({ teamId, supersedesCandidateId: priorId }, db.client, 'coach_admin'))
      .rejects.toBeInstanceOf(CredentialUnavailableError);
    expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('googleImage', 'coach_admin');
    expect(db.update).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.remove).not.toHaveBeenCalled();
    expect(mocks.generateImage).not.toHaveBeenCalled();
  });

  it('reads coach and competitor embeds and stages output using the injected client', async () => {
    const db = fixtureClient();
    const referenceLogo = { mimeType: 'image/png', data: 'AQID' };
    const result = await generateForTeam({
      teamId, regenInstructions: 'Fixture palette request', referenceLogo,
    }, db.client, 'coach_admin');

    expect(db.from.mock.calls).toEqual([
      ['teams'], ['team_members'], ['team_image_candidates'], ['team_image_candidates'],
    ]);
    expect(db.selectTeam).toHaveBeenCalledWith(expect.stringContaining(
      'profiles!teams_coach_id_fkey ( school_name, full_name )',
    ));
    expect(db.teamEq).toHaveBeenCalledExactlyOnceWith('id', teamId);
    expect(db.selectRoster).toHaveBeenCalledWith(expect.stringContaining(
      'competitors:competitors ( first_name, grade, gender, race, ethnicity, level_of_technology, game_platform_id, is_active )',
    ));
    expect(db.rosterEq).toHaveBeenCalledExactlyOnceWith('team_id', teamId);
    const [{ prompt }] = mocks.generateImage.mock.calls[0];
    expect(prompt).toContain('Fixture School');
    expect(prompt).toContain('FixtureMember');
    expect(prompt).not.toContain('FixtureExcluded');
    expect(prompt).toContain('Fixture palette request');
    expect(mocks.generateImage).toHaveBeenCalledExactlyOnceWith({ prompt, references: [referenceLogo] }, 'fixture-image-key');
    expect(db.insert).toHaveBeenCalledExactlyOnceWith({
      team_id: teamId, prompt_used: prompt, regen_instructions: 'Fixture palette request', status: 'pending',
    });
    expect(db.selectInserted).toHaveBeenCalledExactlyOnceWith('id');
    expect(db.bucket).toHaveBeenCalledExactlyOnceWith('team-images');
    expect(db.upload).toHaveBeenCalledExactlyOnceWith(path, bytes, {
      contentType: 'image/jpeg', upsert: true,
    });
    expect(db.remove).not.toHaveBeenCalled();
    expect(db.update).toHaveBeenCalledExactlyOnceWith({ candidate_path: path });
    expect(db.updateEq).toHaveBeenCalledExactlyOnceWith('id', newId);
    expect(result).toEqual({
      candidateId: newId, teamId, path, style: expect.any(String), palette: expect.any(String),
    });
  });

  it('removes only the superseded staged object using the injected client', async () => {
    const db = fixtureClient({ id: priorId, candidate_path: priorPath });

    await generateForTeam({ teamId, supersedesCandidateId: priorId }, db.client, 'coach_admin');

    expect(db.selectPrior).toHaveBeenCalledExactlyOnceWith('id, candidate_path');
    expect(db.priorEq).toHaveBeenCalledExactlyOnceWith('id', priorId);
    expect(db.update.mock.calls).toEqual([
      [{ status: 'superseded', reviewed_at: expect.any(String) }],
      [{ candidate_path: path }],
    ]);
    expect(db.updateEq.mock.calls).toEqual([['id', priorId], ['id', newId]]);
    expect(db.insert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      team_id: teamId, status: 'pending',
    }));
    expect(db.bucket.mock.calls).toEqual([['team-images'], ['team-images']]);
    expect(db.remove).toHaveBeenCalledExactlyOnceWith([priorPath]);
    expect(db.upload).toHaveBeenCalledExactlyOnceWith(path, bytes, {
      contentType: 'image/jpeg', upsert: true,
    });
  });

  it('reuses a placeholder without removing an object or inserting a second candidate', async () => {
    const db = fixtureClient({ id: priorId, candidate_path: null });

    const result = await generateForTeam({ teamId, supersedesCandidateId: priorId }, db.client, 'coach_admin');

    expect(result.candidateId).toBe(priorId);
    expect(result.path).toBe('_candidates/' + priorId + '.jpg');
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.remove).not.toHaveBeenCalled();
    expect(db.update.mock.calls).toEqual([
      [expect.objectContaining({ status: 'pending', error_message: null })],
      [{ candidate_path: result.path }],
    ]);
    expect(db.updateEq.mock.calls).toEqual([['id', priorId], ['id', priorId]]);
  });
});
