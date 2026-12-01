# Task 2 scope question

Live metadata confirms `public.survey_results.type` permits both `competitor` and `coach`, and the table links directly to coach profiles. A live aggregate found 92 competitor responses and 13 coach responses. Task 2 describes the table as student surveys and the design excludes coach data, but an unfiltered copy and delete would sweep coach responses. I will scope the survey count, copy, and delete to `type = 'competitor'`, including competitor surveys whose FK has already been cleared, and assert that a synthetic coach survey survives. Please flag any different decision while I build the rest of the task.

Live aggregate checks found zero rows linked to coach profiles in the challenge-solves and flash-CTF events tables. The assignment explicitly calls for a full reset of both tables after copying competitor-linked history.
