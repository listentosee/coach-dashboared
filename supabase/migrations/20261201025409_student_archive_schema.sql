CREATE SCHEMA IF NOT EXISTS student_archive;

REVOKE ALL ON SCHEMA student_archive FROM anon, authenticated;
GRANT USAGE ON SCHEMA student_archive TO service_role;

CREATE TABLE IF NOT EXISTS student_archive.snapshots (
  snapshot_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  season_label text UNIQUE NOT NULL,
  status text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'complete')),
  archived_at timestamptz NOT NULL DEFAULT now(),
  archived_by uuid,
  counts jsonb,
  notes text
);

-- Mirror production columns and types. Source defaults and constraints other
-- than nullability are omitted so each snapshot stores the captured values.

CREATE TABLE IF NOT EXISTS student_archive.competitors (
  id uuid NOT NULL,
  coach_id uuid NOT NULL,
  email_personal text,
  email_school text,
  first_name text NOT NULL,
  last_name text NOT NULL,
  is_18_or_over boolean,
  grade text,
  parent_name text,
  parent_email text,
  gender text,
  race text,
  ethnicity text,
  level_of_technology text,
  years_competing integer,
  media_release_date timestamptz,
  participation_agreement_date timestamptz,
  adobe_sign_document_id text,
  profile_update_token text,
  profile_update_token_expires timestamptz,
  game_platform_id text,
  game_platform_synced_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  is_active boolean,
  status text,
  division public.competitor_division,
  game_platform_sync_error text,
  syned_school_id text,
  syned_region_id text,
  syned_coach_user_id text,
  program_track text,
  parent_email_is_valid boolean,
  parent_email_validated_at timestamptz,
  parent_email_invalid_reason text,
  game_platform_onboarding_email text,
  coach_name text,
  coach_email text,
  snapshot_id uuid NOT NULL REFERENCES student_archive.snapshots (snapshot_id),
  season_label text NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (snapshot_id, id)
);

CREATE TABLE IF NOT EXISTS student_archive.agreements (
  id uuid NOT NULL,
  competitor_id uuid NOT NULL,
  provider text NOT NULL,
  request_id text NOT NULL,
  status text NOT NULL,
  signers jsonb,
  signed_pdf_path text,
  metadata jsonb,
  created_at timestamptz,
  updated_at timestamptz,
  template_kind text NOT NULL,
  zoho_completed boolean,
  completion_source public.completion_source,
  manual_completion_reason text,
  manual_uploaded_path text,
  manual_completed_at timestamptz,
  zoho_request_status text,
  recipient_email_verification_sent_at timestamptz,
  recipient_email_verification_status text,
  recipient_email_verification_error text,
  snapshot_id uuid NOT NULL REFERENCES student_archive.snapshots (snapshot_id),
  season_label text NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (snapshot_id, id)
);

CREATE TABLE IF NOT EXISTS student_archive.teams (
  id uuid NOT NULL,
  coach_id uuid NOT NULL,
  name text NOT NULL,
  description text,
  division text,
  status public.team_status,
  created_at timestamptz,
  updated_at timestamptz,
  image_url text,
  game_platform_id text,
  game_platform_synced_at timestamptz,
  game_platform_sync_error text,
  affiliation text,
  syned_coach_user_id text,
  coach_game_platform_id text,
  snapshot_id uuid NOT NULL REFERENCES student_archive.snapshots (snapshot_id),
  season_label text NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (snapshot_id, id)
);

CREATE TABLE IF NOT EXISTS student_archive.team_members (
  id uuid NOT NULL,
  team_id uuid NOT NULL,
  competitor_id uuid NOT NULL,
  joined_at timestamptz,
  position integer,
  game_platform_synced_at timestamptz,
  game_platform_sync_error text,
  team_name text,
  snapshot_id uuid NOT NULL REFERENCES student_archive.snapshots (snapshot_id),
  season_label text NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (snapshot_id, id)
);

CREATE TABLE IF NOT EXISTS student_archive.game_platform_profiles (
  id uuid NOT NULL,
  coach_id uuid,
  competitor_id uuid,
  metactf_role public.metactf_role NOT NULL,
  synced_user_id text,
  metactf_user_id integer,
  metactf_username text,
  status public.metactf_sync_status,
  last_synced_at timestamptz,
  sync_error text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  snapshot_id uuid NOT NULL REFERENCES student_archive.snapshots (snapshot_id),
  season_label text NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (snapshot_id, id)
);

CREATE TABLE IF NOT EXISTS student_archive.game_platform_stats (
  id uuid NOT NULL,
  competitor_id uuid NOT NULL,
  challenges_completed integer,
  monthly_ctf_challenges integer,
  total_score integer,
  last_activity timestamptz,
  synced_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  snapshot_id uuid NOT NULL REFERENCES student_archive.snapshots (snapshot_id),
  season_label text NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (snapshot_id, id)
);

CREATE TABLE IF NOT EXISTS student_archive.game_platform_challenge_solves (
  id bigint NOT NULL,
  synced_user_id text NOT NULL,
  metactf_user_id bigint,
  synced_team_id text,
  challenge_solve_id bigint NOT NULL,
  challenge_id bigint,
  challenge_title text,
  challenge_category text,
  challenge_points integer,
  solved_at timestamptz,
  source text NOT NULL,
  raw_payload jsonb,
  created_at timestamptz NOT NULL,
  snapshot_id uuid NOT NULL REFERENCES student_archive.snapshots (snapshot_id),
  season_label text NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (snapshot_id, id)
);

CREATE TABLE IF NOT EXISTS student_archive.game_platform_flash_ctf_events (
  id bigint NOT NULL,
  synced_user_id text NOT NULL,
  metactf_user_id bigint,
  event_id text NOT NULL,
  flash_ctf_name text,
  challenges_solved integer,
  points_earned integer,
  rank integer,
  started_at timestamptz,
  ended_at timestamptz,
  raw_payload jsonb,
  created_at timestamptz NOT NULL,
  max_points_possible integer,
  snapshot_id uuid NOT NULL REFERENCES student_archive.snapshots (snapshot_id),
  season_label text NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (snapshot_id, id)
);

CREATE TABLE IF NOT EXISTS student_archive.competitor_certificates (
  id uuid NOT NULL,
  competitor_id uuid NOT NULL,
  student_id text,
  certificate_year integer NOT NULL,
  storage_path text,
  claim_token text,
  emailed_at timestamptz,
  opened_at timestamptz,
  clicked_at timestamptz,
  survey_completed_at timestamptz,
  downloaded_at timestamptz,
  download_count integer NOT NULL,
  fillout_submission_id text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  snapshot_id uuid NOT NULL REFERENCES student_archive.snapshots (snapshot_id),
  season_label text NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (snapshot_id, id)
);

CREATE TABLE IF NOT EXISTS student_archive.survey_results (
  id uuid NOT NULL,
  type text NOT NULL,
  competitor_id uuid,
  coach_profile_id uuid,
  competitor_certificate_id uuid,
  fillout_submission_id text NOT NULL,
  fillout_form_id text,
  submitted_at timestamptz NOT NULL,
  results_jsonb jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  snapshot_id uuid NOT NULL REFERENCES student_archive.snapshots (snapshot_id),
  season_label text NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (snapshot_id, id)
);

CREATE TABLE IF NOT EXISTS student_archive.competitor_announcement_recipients (
  id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  competitor_id uuid NOT NULL,
  email text NOT NULL,
  status text NOT NULL,
  skip_reason text,
  error text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  opened_at timestamptz,
  clicked_at timestamptz,
  snapshot_id uuid NOT NULL REFERENCES student_archive.snapshots (snapshot_id),
  season_label text NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (snapshot_id, id)
);

REVOKE ALL ON ALL TABLES IN SCHEMA student_archive FROM anon, authenticated;
GRANT ALL ON ALL TABLES IN SCHEMA student_archive TO service_role;

ALTER DEFAULT PRIVILEGES IN SCHEMA student_archive
  REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA student_archive
  GRANT ALL ON TABLES TO service_role;
