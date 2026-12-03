-- ════════════════════════════════════════════════════════════════════════
--  Which scheduler modules the office actually uses
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--
--  IT CREATES A TABLE, SO supabase_rls_guard.sql IS THE SECOND HALF OF
--  THIS JOB. The anon key is printed in every page we serve; a table
--  created without row security is readable and writable by anyone who
--  views source. Run the guard after this and read its last query.
--
--  WHY
--  Programme and Explore are built and nobody uses them. A screen in the
--  navigation that nobody opens is not neutral: it is a thing every new
--  coach asks about, a tab somebody lands on by accident mid-lesson, and
--  one more place a bug can hide where nobody will see it. Anthony wants
--  them gone from the bar without being deleted, because "we are not
--  using this yet" is a different statement from "this does not exist".
--
--  So: a list of module keys the office has switched off. Anything NOT
--  in the list is on. Modules added later are therefore visible by
--  default, which is the right way round -- a new screen nobody can find
--  is a worse failure than one nobody wanted.
--
--  ONE SETTING FOR THE WHOLE COMPANY, not per branch and not per person.
--  It answers "do we use this", which is an operating decision, not a
--  preference. Per-branch is a bigger idea and would want its own file.
--
--  SCHEDULE AND SETTINGS CANNOT BE HIDDEN, AND THE DATABASE IS WHERE
--  THAT IS ENFORCED. Schedule is the app. Settings is the only way back
--  to this screen -- hide it and the switch that hid it is unreachable,
--  on every browser, for everybody, with no way out but SQL. A check
--  constraint refuses both, so a stray call, a hand-written PATCH or a
--  future screen that forgets cannot do it either. A confirmation that
--  lives only in JavaScript is one a stray call skips.
-- ════════════════════════════════════════════════════════════════════════


-- ─── 1. The list ────────────────────────────────────────────────────────
create table if not exists module_settings (
  id              boolean primary key default true,
  hidden          text[]      not null default '{}',
  updated_at      timestamptz not null default now(),
  updated_by      uuid,
  updated_by_name text,
  constraint module_settings_singleton check (id),
  -- The two that cannot go. See the header: hiding Settings takes the
  -- switch with it.
  constraint module_settings_keeps_the_way_back
    check (not (hidden && array['schedule','settings']))
);

comment on table module_settings is
  'One row. Which scheduler modules the office has switched off. A key '
  'absent from hidden is ON, so a module added later shows up without a '
  'migration -- a new screen nobody can find is a worse failure than one '
  'nobody wanted.';
comment on column module_settings.hidden is
  'View keys the navigation leaves out: programme, accounts, shop, '
  'messages, enroll. schedule and settings are refused by a check '
  'constraint.';

insert into module_settings (id) values (true) on conflict (id) do nothing;


-- ─── 2. Who may change it ───────────────────────────────────────────────
-- The same two roles the Settings screen itself is gated on
-- (canUseSettings in app.js: sysadmin or centre owner). Written as its
-- own function so the rule has one home rather than being spelled out in
-- each policy below.
create or replace function can_set_modules()
returns boolean
language plpgsql stable security definer set search_path = public
as $$
declare v_role text;
begin
  begin
    v_role := auth.jwt() -> 'app_metadata' ->> 'ssb_role';
  exception when others then
    v_role := null;          -- service_role, or a direct SQL session
  end;
  return coalesce(v_role, '') in ('sysadmin', 'center_owner');
end $$;

comment on function can_set_modules() is
  'May this seat switch a module off? sysadmin and centre owner only -- '
  'the same two roles canUseSettings() allows into the Settings screen.';


-- ─── 3. Row security ────────────────────────────────────────────────────
-- EVERY SIGNED-IN SEAT READS THIS. It is how the navigation knows what to
-- draw, so a coach who cannot read it gets an empty bar. There is nothing
-- sensitive in a list of screen names.
--
-- Writing is the narrow half, and it is narrow because this decides what
-- the whole office can reach.
alter table module_settings enable row level security;

drop policy if exists module_settings_read on module_settings;
create policy module_settings_read on module_settings
  for select to authenticated using (true);

drop policy if exists module_settings_write on module_settings;
create policy module_settings_write on module_settings
  for update to authenticated
  using (can_set_modules()) with check (can_set_modules());

-- No insert and no delete policy, deliberately: there is one row, seeded
-- above, and it is meant to stay one row.

-- Deliberately NOT revoked from authenticated: every seat has to read it.
-- The policies above are what constrain the rows; these only open the
-- door. anon gets nothing -- it is not signed in and draws no navigation.
grant select, update on module_settings to authenticated;
revoke all on function can_set_modules() from public, anon;
grant execute on function can_set_modules() to authenticated, service_role;


-- ─── 4. Who turned it off ───────────────────────────────────────────────
-- Stamped as the row is written, from auth.uid(), never from the client,
-- for the same reason alerts.resolved_by_name is: a name the browser
-- sends is a name the browser can choose. Six months from now "why can
-- nobody find Accounts" wants an answer.
create or replace function stamp_module_settings()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  new.updated_at      := now();
  new.updated_by      := auth.uid();
  new.updated_by_name := case
    when to_regprocedure('public.attendance_actor_name()') is not null
    then attendance_actor_name()
    else null
  end;
  return new;
end $$;

drop trigger if exists module_settings_stamp on module_settings;
create trigger module_settings_stamp before update on module_settings
  for each row execute function stamp_module_settings();


-- ─── 5. Confirm ─────────────────────────────────────────────────────────
-- ONE statement. The Supabase SQL editor shows the result of the last
-- statement only, so a file that ends in three selects reports one of
-- them and silently drops the other two.
select z.k as "#", z.thing, z.detail
  from (
  select 1 k, 'switched off right now' as thing,
         case when (select cardinality(hidden) from module_settings) = 0
              then 'nothing yet. Every module is on, which is how this '
                || 'file leaves it -- the switching off is done on the '
                || 'Settings screen, not here.'
              else (select array_to_string(hidden, ', ') from module_settings)
         end as detail
  union all
  select 2, 'cannot be switched off',
         'schedule and settings, refused by a check constraint rather '
      || 'than by the screen. Hiding Settings would take the switch with '
      || 'it, on every browser, for everybody.'
  union all
  select 3, 'who may change it',
         case when to_regprocedure('public.can_set_modules()') is null
              then 'MISSING -- read the errors above'
              else 'sysadmin and centre owner, the same two roles the '
                || 'Settings screen is gated on' end
  union all
  select 4, 'row security',
         case when exists (select 1 from pg_class c
                            where c.relname = 'module_settings' and c.relrowsecurity)
              then 'on, with read for every signed-in seat and write for '
                || 'those two roles'
              else 'OFF -- run supabase_rls_guard.sql now' end
  union all
  select 5, 'next',
         '1. Run supabase_rls_guard.sql -- this file created a table. '
      || '2. Settings -> Modules, and switch off what you do not use.'
  ) z
 order by z.k;
