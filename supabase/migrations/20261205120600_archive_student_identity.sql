BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE student_archive.competitors
  ADD COLUMN game_handle text,
  ADD COLUMN auth_user_id uuid;

-- Replacing the existing routine retains the active grants and owner.
CREATE OR REPLACE FUNCTION public.run_season_archive(
  p_season_label text,
  p_dry_run boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, student_archive
AS $$
DECLARE
  v_snapshot_id uuid;
  v_source_counts jsonb;
  v_archive_counts jsonb := '{}'::jsonb;
  v_inserted bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('run_season_archive'));

  IF (SELECT processing_enabled FROM public.job_queue_settings LIMIT 1) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'job queue must be paused before archiving';
  END IF;

  IF EXISTS (SELECT 1 FROM student_archive.snapshots WHERE season_label = p_season_label) THEN
    RAISE EXCEPTION 'season has already been archived';
  END IF;

  v_source_counts := jsonb_build_object(
    'competitors', (SELECT count(*) FROM public.competitors),
    'agreements', (SELECT count(*) FROM public.agreements),
    'teams', (SELECT count(*) FROM public.teams),
    'team_members', (SELECT count(*) FROM public.team_members),
    'game_platform_profiles', (
      SELECT count(*) FROM public.game_platform_profiles WHERE competitor_id IS NOT NULL
    ),
    'game_platform_stats', (SELECT count(*) FROM public.game_platform_stats),
    'game_platform_challenge_solves', (
      SELECT count(*) FROM public.game_platform_challenge_solves AS src
      WHERE src.synced_user_id IN (
        SELECT profile.synced_user_id
        FROM public.game_platform_profiles AS profile
        WHERE profile.competitor_id IS NOT NULL
          AND profile.synced_user_id IS NOT NULL
      )
    ),
    'game_platform_flash_ctf_events', (
      SELECT count(*) FROM public.game_platform_flash_ctf_events AS src
      WHERE src.synced_user_id IN (
        SELECT profile.synced_user_id
        FROM public.game_platform_profiles AS profile
        WHERE profile.competitor_id IS NOT NULL
          AND profile.synced_user_id IS NOT NULL
      )
    ),
    'competitor_certificates', (SELECT count(*) FROM public.competitor_certificates),
    'survey_results', (SELECT count(*) FROM public.survey_results WHERE type = 'competitor'),
    'competitor_announcement_recipients', (SELECT count(*) FROM public.competitor_announcement_recipients)
  );

  -- Only an explicit false enables the destructive sweep.
  IF p_dry_run IS DISTINCT FROM false THEN
    RETURN jsonb_build_object('dry_run', true, 'season_label', p_season_label, 'counts', v_source_counts);
  END IF;

  INSERT INTO student_archive.snapshots (season_label, status, archived_by)
  VALUES (p_season_label, 'in_progress', auth.uid())
  RETURNING snapshot_id INTO v_snapshot_id;

  INSERT INTO student_archive.competitors (
    id, coach_id, email_personal, email_school, first_name, last_name, is_18_or_over, grade,
    parent_name, parent_email, gender, race, ethnicity, level_of_technology, years_competing,
    media_release_date, participation_agreement_date, adobe_sign_document_id, profile_update_token,
    profile_update_token_expires, game_platform_id, game_platform_synced_at, created_at,
    updated_at, is_active, status, division, game_platform_sync_error, syned_school_id,
    syned_region_id, syned_coach_user_id, program_track, parent_email_is_valid,
    parent_email_validated_at, parent_email_invalid_reason, game_platform_onboarding_email,
    game_handle, auth_user_id, coach_name, coach_email, snapshot_id, season_label
  )
  SELECT
    src.id, src.coach_id, src.email_personal, src.email_school, src.first_name, src.last_name,
    src.is_18_or_over, src.grade, src.parent_name, src.parent_email, src.gender, src.race,
    src.ethnicity, src.level_of_technology, src.years_competing, src.media_release_date,
    src.participation_agreement_date, src.adobe_sign_document_id, src.profile_update_token,
    src.profile_update_token_expires, src.game_platform_id, src.game_platform_synced_at,
    src.created_at, src.updated_at, src.is_active, src.status, src.division,
    src.game_platform_sync_error, src.syned_school_id, src.syned_region_id,
    src.syned_coach_user_id, src.program_track, src.parent_email_is_valid,
    src.parent_email_validated_at, src.parent_email_invalid_reason,
    src.game_platform_onboarding_email, src.game_handle, src.auth_user_id, coach.full_name, coach.email, v_snapshot_id,
    p_season_label
  FROM public.competitors AS src
  LEFT JOIN public.profiles AS coach ON coach.id = src.coach_id;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  v_archive_counts := v_archive_counts || jsonb_build_object('competitors', v_inserted);

  INSERT INTO student_archive.agreements (
    id, competitor_id, provider, request_id, status, signers, signed_pdf_path, metadata,
    created_at, updated_at, template_kind, zoho_completed, completion_source,
    manual_completion_reason, manual_uploaded_path, manual_completed_at, zoho_request_status,
    recipient_email_verification_sent_at, recipient_email_verification_status,
    recipient_email_verification_error, snapshot_id, season_label
  )
  SELECT
    src.id, src.competitor_id, src.provider, src.request_id, src.status, src.signers,
    src.signed_pdf_path, src.metadata, src.created_at, src.updated_at, src.template_kind,
    src.zoho_completed, src.completion_source, src.manual_completion_reason,
    src.manual_uploaded_path, src.manual_completed_at, src.zoho_request_status,
    src.recipient_email_verification_sent_at, src.recipient_email_verification_status,
    src.recipient_email_verification_error, v_snapshot_id, p_season_label
  FROM public.agreements AS src;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  v_archive_counts := v_archive_counts || jsonb_build_object('agreements', v_inserted);

  INSERT INTO student_archive.teams (
    id, coach_id, name, description, division, status, created_at, updated_at, image_url,
    game_platform_id, game_platform_synced_at, game_platform_sync_error, affiliation,
    syned_coach_user_id, coach_game_platform_id, snapshot_id, season_label
  )
  SELECT
    src.id, src.coach_id, src.name, src.description, src.division, src.status, src.created_at,
    src.updated_at, src.image_url, src.game_platform_id, src.game_platform_synced_at,
    src.game_platform_sync_error, src.affiliation, src.syned_coach_user_id,
    src.coach_game_platform_id, v_snapshot_id, p_season_label
  FROM public.teams AS src;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  v_archive_counts := v_archive_counts || jsonb_build_object('teams', v_inserted);

  INSERT INTO student_archive.team_members (
    id, team_id, competitor_id, joined_at, position, game_platform_synced_at,
    game_platform_sync_error, team_name, snapshot_id, season_label
  )
  SELECT
    src.id, src.team_id, src.competitor_id, src.joined_at, src.position,
    src.game_platform_synced_at, src.game_platform_sync_error, team.name, v_snapshot_id,
    p_season_label
  FROM public.team_members AS src
  LEFT JOIN public.teams AS team ON team.id = src.team_id;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  v_archive_counts := v_archive_counts || jsonb_build_object('team_members', v_inserted);

  INSERT INTO student_archive.game_platform_profiles (
    id, coach_id, competitor_id, metactf_role, synced_user_id, metactf_user_id, metactf_username,
    status, last_synced_at, sync_error, created_at, updated_at, snapshot_id, season_label
  )
  SELECT
    src.id, src.coach_id, src.competitor_id, src.metactf_role, src.synced_user_id,
    src.metactf_user_id, src.metactf_username, src.status, src.last_synced_at, src.sync_error,
    src.created_at, src.updated_at, v_snapshot_id, p_season_label
  FROM public.game_platform_profiles AS src
  WHERE src.competitor_id IS NOT NULL;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  v_archive_counts := v_archive_counts || jsonb_build_object('game_platform_profiles', v_inserted);

  INSERT INTO student_archive.game_platform_stats (
    id, competitor_id, challenges_completed, monthly_ctf_challenges, total_score, last_activity,
    synced_at, created_at, updated_at, snapshot_id, season_label
  )
  SELECT
    src.id, src.competitor_id, src.challenges_completed, src.monthly_ctf_challenges,
    src.total_score, src.last_activity, src.synced_at, src.created_at, src.updated_at,
    v_snapshot_id, p_season_label
  FROM public.game_platform_stats AS src;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  v_archive_counts := v_archive_counts || jsonb_build_object('game_platform_stats', v_inserted);

  INSERT INTO student_archive.game_platform_challenge_solves (
    id, synced_user_id, metactf_user_id, synced_team_id, challenge_solve_id, challenge_id,
    challenge_title, challenge_category, challenge_points, solved_at, source, raw_payload,
    created_at, snapshot_id, season_label
  )
  SELECT
    src.id, src.synced_user_id, src.metactf_user_id, src.synced_team_id, src.challenge_solve_id,
    src.challenge_id, src.challenge_title, src.challenge_category, src.challenge_points,
    src.solved_at, src.source, src.raw_payload, src.created_at, v_snapshot_id, p_season_label
  FROM public.game_platform_challenge_solves AS src
  WHERE src.synced_user_id IN (
    SELECT profile.synced_user_id
    FROM public.game_platform_profiles AS profile
    WHERE profile.competitor_id IS NOT NULL
      AND profile.synced_user_id IS NOT NULL
  );
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  v_archive_counts := v_archive_counts || jsonb_build_object('game_platform_challenge_solves', v_inserted);

  INSERT INTO student_archive.game_platform_flash_ctf_events (
    id, synced_user_id, metactf_user_id, event_id, flash_ctf_name, challenges_solved,
    points_earned, rank, started_at, ended_at, raw_payload, created_at, max_points_possible,
    snapshot_id, season_label
  )
  SELECT
    src.id, src.synced_user_id, src.metactf_user_id, src.event_id, src.flash_ctf_name,
    src.challenges_solved, src.points_earned, src.rank, src.started_at, src.ended_at,
    src.raw_payload, src.created_at, src.max_points_possible, v_snapshot_id, p_season_label
  FROM public.game_platform_flash_ctf_events AS src
  WHERE src.synced_user_id IN (
    SELECT profile.synced_user_id
    FROM public.game_platform_profiles AS profile
    WHERE profile.competitor_id IS NOT NULL
      AND profile.synced_user_id IS NOT NULL
  );
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  v_archive_counts := v_archive_counts || jsonb_build_object('game_platform_flash_ctf_events', v_inserted);

  INSERT INTO student_archive.competitor_certificates (
    id, competitor_id, student_id, certificate_year, storage_path, claim_token, emailed_at,
    opened_at, clicked_at, survey_completed_at, downloaded_at, download_count,
    fillout_submission_id, created_at, updated_at, snapshot_id, season_label
  )
  SELECT
    src.id, src.competitor_id, src.student_id, src.certificate_year, src.storage_path,
    src.claim_token, src.emailed_at, src.opened_at, src.clicked_at, src.survey_completed_at,
    src.downloaded_at, src.download_count, src.fillout_submission_id, src.created_at,
    src.updated_at, v_snapshot_id, p_season_label
  FROM public.competitor_certificates AS src;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  v_archive_counts := v_archive_counts || jsonb_build_object('competitor_certificates', v_inserted);

  INSERT INTO student_archive.survey_results (
    id, type, competitor_id, coach_profile_id, competitor_certificate_id, fillout_submission_id,
    fillout_form_id, submitted_at, results_jsonb, created_at, snapshot_id, season_label
  )
  SELECT
    src.id, src.type, src.competitor_id, src.coach_profile_id, src.competitor_certificate_id,
    src.fillout_submission_id, src.fillout_form_id, src.submitted_at, src.results_jsonb,
    src.created_at, v_snapshot_id, p_season_label
  FROM public.survey_results AS src
  WHERE src.type = 'competitor';
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  v_archive_counts := v_archive_counts || jsonb_build_object('survey_results', v_inserted);

  INSERT INTO student_archive.competitor_announcement_recipients (
    id, campaign_id, competitor_id, email, status, skip_reason, error, created_at, updated_at,
    opened_at, clicked_at, snapshot_id, season_label
  )
  SELECT
    src.id, src.campaign_id, src.competitor_id, src.email, src.status, src.skip_reason, src.error,
    src.created_at, src.updated_at, src.opened_at, src.clicked_at, v_snapshot_id, p_season_label
  FROM public.competitor_announcement_recipients AS src;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  v_archive_counts := v_archive_counts || jsonb_build_object('competitor_announcement_recipients', v_inserted);

  IF v_archive_counts IS DISTINCT FROM v_source_counts THEN
    RAISE EXCEPTION 'archive row counts do not match source row counts';
  END IF;

  -- Clear explicit children before the parent rows that would block or orphan them.
  DELETE FROM public.survey_results WHERE type = 'competitor';
  DELETE FROM public.competitor_certificates;
  DELETE FROM public.competitor_announcement_recipients;
  DELETE FROM public.competitors;
  DELETE FROM public.teams;

  -- Reset soft-linked history and operational tables, including orphan rows.
  DELETE FROM public.game_platform_challenge_solves;
  DELETE FROM public.game_platform_flash_ctf_events;
  DELETE FROM public.game_platform_sync_state;
  DELETE FROM public.game_platform_stats_raw_data_backup;

  UPDATE student_archive.snapshots
  SET status = 'complete', counts = v_source_counts
  WHERE snapshot_id = v_snapshot_id;

  RETURN jsonb_build_object(
    'snapshot_id', v_snapshot_id,
    'dry_run', false,
    'season_label', p_season_label,
    'counts', v_source_counts
  );
END
$$;

COMMIT;
