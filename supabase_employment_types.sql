-- ════════════════════════════════════════════════════════════════════════
--  Employment type becomes a list the office owns
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--
--  IT CREATES A TABLE, so run supabase_rls_guard.sql after it. That is
--  the second half of the job, not optional.
--
--  DEPLOY ORDER: this file FIRST, then the apps. The apps read a table
--  that does not exist until it runs; they fall back to the old
--  hard-coded six, so the wrong order is invisible rather than broken,
--  which is the worse failure.
--
--  WHY
--  "Full-time / Part-time / Contract / Intern / Other" was a literal
--  list in two places in the bundle. Adding one meant a code change,
--  which meant asking for one.
--
--  TWO OF THEM ARE NOT LABELS.
--  'Full-time' and 'Full-time (probation)' are values the system
--  REASONS ABOUT:
--
--    set_probation()     writes 'Full-time (probation)' onto the crew row
--    confirm_probation() writes 'Full-time' back
--    the HR screen lists who is on probation by comparing to that exact
--    string
--
--  So a list that let somebody rename 'Full-time (probation)' to
--  'Probation' would leave set_probation writing a value the screen no
--  longer recognises -- and nothing would say so. Everyone on probation
--  would simply stop appearing on the probation list, which reads as
--  "nobody is on probation" and is a sentence this system is entitled
--  to say.
--
--  Hence is_system. Those two rows can be neither renamed, hidden nor
--  deleted. Everything else is the office's to manage, and new ones can
--  be added freely -- which is the whole point of the file.
--
--  NOTHING MOVES. The seeds are exactly the strings the bundle offered
--  and the data already holds, and any OTHER value already sitting on a
--  crew row is seeded too, so nobody's record falls off the list on the
--  day this runs.
-- ════════════════════════════════════════════════════════════════════════


do $$
begin
  if not exists (select 1 from information_schema.tables
                  where table_schema = 'public' and table_name = 'admin_employees') then
    raise exception 'There is no admin_employees table. Run supabase_hr_phase1_migration.sql first.';
  end if;
end $$;


-- ─── The table ──────────────────────────────────────────────────────────
create table if not exists employment_types (
  id         uuid primary key default gen_random_uuid(),
  name       text not null unique,
  -- A value the system reasons about rather than merely displays.
  -- Renaming or removing one of these breaks a function that writes it.
  is_system  boolean not null default false,
  is_active  boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

comment on table employment_types is
  'What a crew member is employed as. The office adds and retires these, '
  'except the is_system rows, which set_probation() and '
  'confirm_probation() write by name.';
comment on column employment_types.is_system is
  'True where a function or a screen compares against this exact string. '
  'Not editable from the admin screen, and the guards below refuse it in '
  'the database as well.';


-- ─── Seeds: what the bundle offered, and what the data already holds ────
insert into employment_types (name, is_system, sort_order) values
  ('Full-time',             true,  1),
  ('Full-time (probation)', true,  2),
  ('Part-time',             false, 3),
  ('Contract',              false, 4),
  ('Intern',                false, 5),
  ('Other',                 false, 6)
on conflict (name) do nothing;

-- Anything already on a crew row that is not in that list. Somebody has
-- typed or imported it at some point, and a list that drops it would
-- quietly change their record the next time the form was saved.
do $$
declare v_n integer;
begin
  insert into employment_types (name, is_system, sort_order)
  select distinct btrim(e.employment_type), false,
         100 + dense_rank() over (order by btrim(e.employment_type))
    from admin_employees e
   where nullif(btrim(coalesce(e.employment_type, '')), '') is not null
  on conflict (name) do nothing;
  get diagnostics v_n = row_count;
  if v_n > 0 then
    raise notice 'Seeded % employment type(s) found on crew rows but not in the list.', v_n;
  end if;
end $$;

-- The two the system writes stay marked as such even if an earlier run
-- created them as ordinary rows.
update employment_types set is_system = true
 where name in ('Full-time', 'Full-time (probation)') and not is_system;


-- ─── The guards, in the database rather than only in the screen ─────────
-- A screen can be skipped: a stray PATCH, an import, next year's screen.
-- The rule that 'Full-time (probation)' must keep its name belongs where
-- the name is.
create or replace function employment_types_protect()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.is_system then
      raise exception 'Employment type "%" cannot be deleted: set_probation() and '
        'confirm_probation() write it by name, and the HR screen lists who is on '
        'probation by comparing to it.', old.name;
    end if;
    return old;
  end if;

  if old.is_system then
    if new.name <> old.name then
      raise exception 'Employment type "%" cannot be renamed: set_probation() and '
        'confirm_probation() write that exact string onto the crew row. Rename it '
        'and everyone on probation stops appearing on the probation list, which '
        'reads as nobody being on probation.', old.name;
    end if;
    if new.is_active is distinct from old.is_active and not new.is_active then
      raise exception 'Employment type "%" cannot be hidden: the system puts crew '
        'onto it, so it has to stay choosable.', old.name;
    end if;
    -- Letting is_system be cleared would be a way round all of the above.
    if not new.is_system then
      raise exception 'Employment type "%" is one the system writes by name; it '
        'cannot be turned into an ordinary one.', old.name;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists employment_types_protect_trg on employment_types;
create trigger employment_types_protect_trg
  before update or delete on employment_types
  for each row execute function employment_types_protect();


-- ─── Row security ───────────────────────────────────────────────────────
-- Read by any signed-in seat, because the crew form is drawn from it.
-- Written by the office only. Matches shift_categories, which is the
-- same kind of list.
alter table employment_types enable row level security;

drop policy if exists employment_types_read on employment_types;
create policy employment_types_read on employment_types for select
  using (auth.uid() is not null);

drop policy if exists employment_types_write on employment_types;
create policy employment_types_write on employment_types for all
  using (can_write_office()) with check (can_write_office());

grant select on employment_types to authenticated;
grant insert, update, delete on employment_types to authenticated;


notify pgrst, 'reload schema';


-- ─── What is now in place ───────────────────────────────────────────────
-- One statement. Counted from the table, not through a gated function:
-- the SQL editor carries no JWT.
select z.k as "#", z.thing, z.detail
  from (
  select 1 k, 'the list the crew form will offer' as thing,
         coalesce((select string_agg(name || case when is_system then ' (system)' else '' end,
                                     '  ·  ' order by sort_order, name)
                     from employment_types where is_active), 'NONE — seeding failed') as detail
  union all
  select 2, 'protected, because a function writes them by name',
         (select count(*)::text from employment_types where is_system)
      || ' of them. set_probation() writes "Full-time (probation)" and '
      || 'confirm_probation() writes "Full-time"; renaming either would stop '
      || 'everyone on probation appearing on the probation list, and nothing '
      || 'would say so.'
  union all
  select 3, 'and the database refuses it, not just the screen',
         case when exists (select 1 from pg_trigger
                            where tgname = 'employment_types_protect_trg')
              then 'the guard is installed — a stray PATCH or an import is refused too'
              else 'NOT INSTALLED — tell Claude' end
  union all
  select 4, 'crew whose current type is not on the list',
         (select count(*)::text from admin_employees e
           where nullif(btrim(coalesce(e.employment_type, '')), '') is not null
             and not exists (select 1 from employment_types t
                              where t.name = btrim(e.employment_type)))
      || ' — this must be 0. Any value already on a crew row was seeded, so '
      || 'nobody''s record changes the next time their form is saved.'
  union all
  select 5, 'next',
         'Run supabase_rls_guard.sql, then deploy the apps. Employment type is '
      || 'then managed from the crew form''s own Manage link, the same way the '
      || 'roster manages its categories.'
  ) z
 order by z.k;
