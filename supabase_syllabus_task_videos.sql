-- ════════════════════════════════════════════════════════════════════════
--  A video against a task: what "good" looks like, where the task is
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--  It creates no table -- it adds one column to an existing one -- so no
--  row-security guard is needed with it. grading_tasks already has row
--  security from supabase_grading_programs.sql and a new column inherits
--  it.
--
--  DEPLOY ORDER: this file FIRST, then the apps. The apps read a key that
--  does not exist until this runs, and a missing key draws nothing --
--  so the wrong order is invisible rather than broken, which is the
--  worse failure. Run this, then deploy.
--
--  WHY
--  A criterion on a syllabus is one line of text: "Front glide 3 metres".
--  Two coaches reading that line mark two different things, and a new
--  instructor has nothing to measure against but whoever trained them.
--  A short clip settles it. The office attaches one per task, and every
--  screen that lists the task shows a pointer to it -- the coaches' pad,
--  the office panel and the parent app -- because a reference nobody can
--  reach from where they are standing is a reference nobody uses.
--
--  WHAT THIS ADDS
--  grading_tasks.video_url, and one key -- `video` -- at the END of each
--  task object that grading_ladder() returns. At the end on purpose: an
--  installed phone reads these rows by key and ignores one it does not
--  know, but only because nothing before it moved.
--
--  ONE FUNCTION. grading_ladder() is where the task list is built, and
--  student_grading(), coach_student_grading() and my_child_grading() all
--  read the ladder from it. So the coaches' pad, the office panel and
--  the parent app all get the link from this one change, and none of
--  them can disagree about which video belongs to which task.
--
--  WHAT GOES IN THE COLUMN
--  Any http or https URL -- YouTube, Vimeo, a Drive link, a file on the
--  site. The check constraint below refuses anything else, because a
--  bare "youtube.com/..." pasted without its scheme becomes a relative
--  link and lands the person on a 404 inside our own app. That is a
--  broken reference that looks like a working one.
--
--  The database does not try to decide whether a link is a video or
--  whether anybody may watch it. An unlisted YouTube link is a link.
-- ════════════════════════════════════════════════════════════════════════


-- ─── Is what this file builds on actually here? ─────────────────────────
do $$
begin
  if not exists (select 1 from information_schema.tables
                  where table_schema = 'public' and table_name = 'grading_tasks') then
    raise exception 'grading_tasks does not exist. Run supabase_grading_programs.sql first, then this file again.';
  end if;
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'grading_ladder') then
    raise exception 'grading_ladder() does not exist. Run supabase_syllabus_switch.sql first, then this file again.';
  end if;
end $$;


-- ─── The column ─────────────────────────────────────────────────────────
alter table grading_tasks add column if not exists video_url text;

-- Guarded rather than plain, so a re-run does not fail on a constraint
-- that is already there. `not valid` is deliberately NOT used: the
-- column is new and empty, so there is nothing old to forgive.
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'grading_tasks_video_url_http') then
    alter table grading_tasks
      add constraint grading_tasks_video_url_http
      check (video_url is null or video_url ~* '^https?://');
  end if;
end $$;

comment on column grading_tasks.video_url is
  'A clip showing this criterion being performed, for a coach or an '
  'examiner to measure against. Any http(s) URL. Shown as a pointer '
  'everywhere the task is listed.';


-- ─── The ladder, with the link on each task ─────────────────────────────
-- Re-created whole, as every change to a function in this project is.
-- The ONLY difference from supabase_syllabus_switch.sql is `'video',
-- t.video_url` at the end of the task object.
create or replace function grading_ladder(p_student uuid, p_program uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce((
    select jsonb_agg(ms order by (ms->>'level_no')::int)
      from (
        select jsonb_build_object(
          'id', m.id, 'level_no', m.level_no, 'label', m.label, 'name', m.name,
          'formal_name', m.formal_name,
          'band', m.band,
          'description', m.description, 'icon', m.icon_path,
          'colour', m.colour,
          'certificate', m.certificate,
          'award', m.award_name,
          'award_icon', m.award_icon_path,
          'award_claimed_at', sm.award_claimed_at,
          'award_claimed_by', sm.award_claimed_by,
          'achieved_at', sm.achieved_at,
          'activated', (sm.id is not null and sm.revoked_at is null),
          'certificate_claimed_at', sm.certificate_claimed_at,
          'certificate_claimed_by', sm.certificate_claimed_by,
          'total', (select count(*) from grading_tasks t
                     where t.milestone_id = m.id and t.is_active),
          'done',  (select count(*) from grading_tasks t
                      join student_task_marks k on k.task_id = t.id
                                               and k.student_id = p_student
                                               and k.removed_at is null
                     where t.milestone_id = m.id and t.is_active),
          'tasks', coalesce((
            select jsonb_agg(jsonb_build_object(
                     'id', t.id, 'name', t.name, 'description', t.description,
                     'done', (k.id is not null),
                     'marked_at', k.marked_at,
                     'marked_by', k.marked_by_name,
                     -- NEW, and last. A build that has never heard of it
                     -- ignores it; every key before it is where it was.
                     'video', t.video_url)
                   -- Printed order, always. The parent app greys what is
                   -- not done rather than sinking it to the bottom, so a
                   -- line keeps its place in the list from the first
                   -- lesson to the last and a parent can follow along
                   -- with the book open beside them.
                   order by t.sort_order, t.name)
              from grading_tasks t
              left join student_task_marks k
                     on k.task_id = t.id and k.student_id = p_student
                    and k.removed_at is null
             where t.milestone_id = m.id and t.is_active), '[]'::jsonb)
        ) as ms
        from grading_milestones m
        left join student_milestones sm
               on sm.milestone_id = m.id and sm.student_id = p_student
       where m.program_id = p_program and m.is_active
      ) z), '[]'::jsonb);
$$;

-- Restated, not assumed. `create or replace` keeps the grants a function
-- already had, but this file is the one somebody will copy the next time
-- the ladder changes, and a copy that drops them is how anon ends up
-- able to read any child's ticks by guessing a uuid.
revoke all on function grading_ladder(uuid, uuid) from public, anon, authenticated;
grant execute on function grading_ladder(uuid, uuid) to service_role;


notify pgrst, 'reload schema';


-- ─── What is now in place ───────────────────────────────────────────────
-- One statement. The Supabase editor shows the result of the last
-- statement only.
select z.k as "#", z.thing, z.detail
  from (
  select 1 k, 'the column is there' as thing,
         coalesce((select 'yes — ' || data_type from information_schema.columns
                    where table_schema='public' and table_name='grading_tasks'
                      and column_name='video_url'),
                  'NO. Nothing above took; do not stop here') as detail
  union all
  select 2, 'a link that is not a link is refused',
         case when exists (select 1 from pg_constraint
                            where conname = 'grading_tasks_video_url_http')
              then 'yes — anything without http:// or https:// is rejected, '
                || 'because a bare youtube.com/... becomes a link into our own app'
              else 'NO constraint. A pasted address with no scheme will be accepted '
                || 'and will 404 for whoever taps it.' end
  union all
  select 3, 'the ladder hands the link out',
         case when exists (select 1 from pg_proc p
                            join pg_namespace n on n.oid = p.pronamespace
                           where n.nspname='public' and p.proname='grading_ladder'
                             and p.prosrc like '%t.video_url%')
              then 'yes — the coaches'' pad, the office panel and the parent app '
                || 'all read the ladder from this one function'
              else 'NO. The old version is still installed.' end
  union all
  select 4, 'and still not callable from a browser',
         case when has_function_privilege('anon', 'public.grading_ladder(uuid,uuid)', 'execute')
              then 'anon CAN call it — that is every child''s ticks to anyone with '
                || 'the anon key. Tell Claude.'
              else 'correct — service_role only; the functions that wrap it do the '
                || '"is this yours" check' end
  union all
  select 5, 'tasks with a video so far',
         (select count(*)::text from grading_tasks where video_url is not null)
      || ' of ' || (select count(*)::text from grading_tasks where is_active)
      || ' active tasks'
  union all
  select 6, 'next',
         'Deploy the apps AFTER this, not before. Then attach videos in '
      || 'Accounts → Syllabus → a stage → the task.'
  ) z
 order by z.k;
