-- The SkillBit SAML launch runs as coach_student and refuses a competitor whose
-- coach has deactivated them (competitors.is_active = false). Let the student
-- workload read that one column; its other competitor columns are unchanged.
GRANT SELECT (is_active) ON TABLE public.competitors TO coach_student;
