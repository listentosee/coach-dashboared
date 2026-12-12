BEGIN;

SET LOCAL lock_timeout = '5s';

-- One row per student per dashboard post, written when the post's heading
-- is on screen. Rows hold internal IDs only, and the app reads them back as totals.
-- Like student_activations, rows leave with the student (season archive).
CREATE TABLE public.competitor_announcement_views (
  campaign_id uuid NOT NULL REFERENCES public.competitor_announcement_campaigns(id) ON DELETE CASCADE,
  competitor_id uuid NOT NULL REFERENCES public.competitors(id) ON DELETE CASCADE,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (campaign_id, competitor_id)
);

CREATE INDEX competitor_announcement_views_competitor_id_idx
  ON public.competitor_announcement_views (competitor_id);

ALTER TABLE public.competitor_announcement_views ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.competitor_announcement_views FROM PUBLIC, anon, authenticated, service_role;

-- ON CONFLICT DO NOTHING reads the key columns, so the student workload needs SELECT on them.
GRANT INSERT (campaign_id, competitor_id), SELECT (campaign_id, competitor_id)
  ON TABLE public.competitor_announcement_views TO coach_student;
GRANT SELECT (campaign_id, competitor_id)
  ON TABLE public.competitor_announcement_views TO coach_admin;

CREATE POLICY central_student_select_competitor_announcement_views
  ON public.competitor_announcement_views FOR SELECT TO coach_student USING (true);
CREATE POLICY central_admin_select_competitor_announcement_views
  ON public.competitor_announcement_views FOR SELECT TO coach_admin USING (true);

-- A view counts only for a published dashboard post addressed to that student.
CREATE POLICY central_student_insert_competitor_announcement_views
  ON public.competitor_announcement_views FOR INSERT TO coach_student
  WITH CHECK (EXISTS (
    SELECT 1
    FROM public.competitor_announcement_campaigns AS campaign
    JOIN public.competitors AS student ON student.id = competitor_announcement_views.competitor_id
    WHERE campaign.id = competitor_announcement_views.campaign_id
      AND campaign.post_to_dashboard
      AND campaign.published_at IS NOT NULL
      AND (campaign.audience_coach_id IS NULL OR campaign.audience_coach_id = student.coach_id)
  ));

-- Totals only. The audience is every active student who can open the post today,
-- plus any who already saw it, so the seen count never exceeds the total.
CREATE FUNCTION public.get_dashboard_announcement_stats(p_campaign_ids uuid[])
RETURNS TABLE (campaign_id uuid, total_students bigint, total_seen bigint)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT campaign.id, count(audience.seen), count(*) FILTER (WHERE audience.seen)
  FROM public.competitor_announcement_campaigns AS campaign
  LEFT JOIN LATERAL (
    SELECT viewed.competitor_id IS NOT NULL AS seen
    FROM public.competitors AS student
    LEFT JOIN public.profiles AS coach ON coach.id = student.coach_id
    LEFT JOIN public.competitor_announcement_views AS viewed
      ON viewed.campaign_id = campaign.id AND viewed.competitor_id = student.id
    WHERE viewed.competitor_id IS NOT NULL
      OR (
        student.is_active
        AND student.auth_user_id IS NOT NULL
        AND student.status IS DISTINCT FROM 'pending'
        AND coach.is_approved
        AND (campaign.audience_coach_id IS NULL OR campaign.audience_coach_id = student.coach_id)
      )
  ) AS audience ON true
  WHERE campaign.id = ANY (p_campaign_ids)
    AND campaign.post_to_dashboard
    AND campaign.published_at IS NOT NULL
  GROUP BY campaign.id;
$function$;

REVOKE ALL ON FUNCTION public.get_dashboard_announcement_stats(uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_dashboard_announcement_stats(uuid[]) TO coach_admin;

COMMIT;
