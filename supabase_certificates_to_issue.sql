-- ════════════════════════════════════════════════════════════════════════
--  Every certificate that is owed, not just the stage ones
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--  It creates no table, so no row security guard is needed with it.
--
--  DEPLOY ORDER: this file FIRST, then the apps. The office panel calls
--  a function that does not exist until this runs, and a panel that
--  cannot load reads as "nobody is owed anything" -- which is a normal
--  thing for it to say and therefore the worst way for it to break.
--
--  WHAT WAS MISSING
--  certificates_pending() listed stages where grading_milestones
--  .certificate is true. It has never listed the three NAMED awards --
--  Self Rescue, Novice Swimmer, Competent Swimmer -- which live in
--  award_name with their own award_claimed_at beside the certificate's.
--
--  So the office's "who is owed a certificate" list was silently missing
--  the three pieces of paper a family actually frames. The coaches' pad
--  shows them, because it reads the ladder rather than this function;
--  the office screen reads this function and showed six of them where
--  there were nine. Nothing anywhere said a number was short.
--
--  certificates_pending() IS KEPT, AND NOW DELEGATES.
--  It is a published contract: an open browser tab runs whatever build
--  it last loaded, and a returns-table cannot gain a column without
--  being dropped and re-created. So the old name keeps its exact shape
--  and becomes a view onto the new function, filtered to the stage
--  certificates. One query decides who is owed what; the old caller
--  gets the subset it has always got.
-- ════════════════════════════════════════════════════════════════════════


-- ─── Is what this file builds on actually here? ─────────────────────────
do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'grading_milestones'
                    and column_name = 'award_name') then
    raise exception 'grading_milestones has no award_name, so there are no named awards to list. Run supabase_grading_awards.sql first.';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'student_milestones'
                    and column_name = 'award_claimed_at') then
    raise exception 'student_milestones has no award_claimed_at. Run supabase_grading_awards.sql first.';
  end if;
end $$;


-- ─── Everything that is owed ────────────────────────────────────────────
-- THE ONE PLACE THAT ANSWERS IT.
--
-- `kind` is 'certificate' or 'award' and is the value claim_certificate()
-- takes for p_kind, passed straight through rather than worked out again
-- in the screen. A screen that decides which kind a row is, from the
-- row's wording, is a screen that marks the wrong piece of paper the
-- first time a stage is renamed.
--
-- One stage can produce TWO rows: Level 3 carries both its own stage
-- certificate and the Self Rescue award, and they are two separate
-- pieces of paper that reach a family on two different days. The office
-- needs to know which of them actually went home, so they are counted
-- and marked separately.
create or replace function certificates_to_issue()
returns table (
  student_id   uuid,
  student_name text,
  account_name text,
  program_name text,
  milestone_id uuid,
  level_no     integer,
  milestone    text,
  achieved_at  timestamptz,
  claimed_at   timestamptz,
  claimed_by   text,
  kind         text,
  title        text,
  icon_path    text
)
language sql stable security definer set search_path = public as $$
  -- The stage certificate.
  select s.id, s.name::text,
         coalesce(pa.display_name, '—')::text,
         g.name::text, m.id, m.level_no, m.name::text,
         sm.achieved_at, sm.certificate_claimed_at, sm.certificate_claimed_by,
         'certificate'::text,
         m.name::text,
         m.icon_path::text
    from student_milestones sm
    join grading_milestones m on m.id = sm.milestone_id
    join grading_programs g on g.id = m.program_id
    join students s on s.id = sm.student_id
    left join parent_accounts pa on pa.id = s.account_id
   where can_write_office()
     and m.certificate
     and sm.revoked_at is null
     -- An archived swimmer is not standing at the counter. Their
     -- certificate is not lost -- the office can still see the milestone
     -- on their record -- but a list of who to hand one to should be a
     -- list of people who will be here.
     and s.is_active is not false

  union all

  -- The named award. Same stage, different piece of paper.
  select s.id, s.name::text,
         coalesce(pa.display_name, '—')::text,
         g.name::text, m.id, m.level_no, m.name::text,
         sm.achieved_at, sm.award_claimed_at, sm.award_claimed_by,
         'award'::text,
         m.award_name::text,
         m.award_icon_path::text
    from student_milestones sm
    join grading_milestones m on m.id = sm.milestone_id
    join grading_programs g on g.id = m.program_id
    join students s on s.id = sm.student_id
    left join parent_accounts pa on pa.id = s.account_id
   where can_write_office()
     and m.award_name is not null
     and sm.revoked_at is null
     and s.is_active is not false

  -- Outstanding first, oldest first within that. The one earned in March
  -- is the one somebody has been waiting for.
  order by 9 nulls first, 8;
$$;

revoke all on function certificates_to_issue() from public, anon;
grant execute on function certificates_to_issue() to authenticated, service_role;

comment on function certificates_to_issue() is
  'Every certificate a live swimmer has earned and may still be owed -- '
  'the stage certificate and the named award as separate rows, because '
  'they are separate pieces of paper. `kind` is what claim_certificate() '
  'takes as p_kind.';


-- ─── The old name, same shape, now one query behind ─────────────────────
-- Not dropped and not widened. A returns-table cannot gain a column in
-- place, and a browser tab left open since yesterday is still calling
-- this. It keeps exactly the ten columns it has always returned and the
-- subset of rows it has always returned.
create or replace function certificates_pending()
returns table (
  student_id   uuid,
  student_name text,
  account_name text,
  program_name text,
  milestone_id uuid,
  level_no     integer,
  milestone    text,
  achieved_at  timestamptz,
  claimed_at   timestamptz,
  claimed_by   text
)
language sql stable security definer set search_path = public as $$
  select c.student_id, c.student_name, c.account_name, c.program_name,
         c.milestone_id, c.level_no, c.milestone,
         c.achieved_at, c.claimed_at, c.claimed_by
    from certificates_to_issue() c
   where c.kind = 'certificate'
   order by (c.claimed_at is not null), c.achieved_at;
$$;

revoke all on function certificates_pending() from public, anon;
grant execute on function certificates_pending() to authenticated;


notify pgrst, 'reload schema';


-- ─── What is now in place ───────────────────────────────────────────────
-- One statement. The Supabase editor shows the result of the last
-- statement only.
--
-- Row 2 is the number that was missing from the office screen. If it is
-- not 0, those families have been owed a framed certificate that the
-- "who is owed one" list has never mentioned.
select z.k as "#", z.thing, z.detail
  from (
  select 1 k, 'stage certificates still to issue' as thing,
         (select count(*)::text from certificates_to_issue()
           where kind = 'certificate' and claimed_at is null)
      || ' of ' || (select count(*)::text from certificates_to_issue()
                     where kind = 'certificate')
      || ' earned' as detail
  union all
  select 2, 'NAMED awards still to issue — never listed until now',
         (select count(*)::text from certificates_to_issue()
           where kind = 'award' and claimed_at is null)
      || ' of ' || (select count(*)::text from certificates_to_issue()
                     where kind = 'award')
      || ' earned. These are Self Rescue, Novice Swimmer and Competent '
      || 'Swimmer — the ones a family frames.'
  union all
  select 3, 'who is waiting longest',
         coalesce((select c.student_name || ' — ' || c.title
                        || ' (' || to_char(c.achieved_at, 'DD Mon YYYY') || ')'
                     from certificates_to_issue() c
                    where c.claimed_at is null
                    order by c.achieved_at
                    limit 1), 'nobody is owed anything')
  union all
  select 4, 'the old name still answers, and still the same way',
         (select count(*)::text from certificates_pending())
      || ' row(s), which must equal the '
      || (select count(*)::text from certificates_to_issue() where kind = 'certificate')
      || ' stage certificate(s) above. A browser tab left open since '
      || 'yesterday is still calling it.'
  union all
  select 5, 'next',
         'Deploy the apps AFTER this. The office list then shows both '
      || 'kinds and says "to issue" / "issued"; the parent app says '
      || '"ready to collect".'
  ) z
 order by z.k;
