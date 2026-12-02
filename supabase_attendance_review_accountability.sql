-- ════════════════════════════════════════════════════════════════════════
--  A review no longer needs a note — so it records who made it, by name
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--
--  RUN IT BEFORE, OR AS SOON AS, THE APP DEPLOY LANDS. The two halves go
--  together and the second is what makes the first safe:
--
--    §1  stops the database requiring a note on a hand-entered time
--    §2  records WHO settled every alert, by their login name
--
--  If §1 runs and §2 does not, decisions become anonymous and
--  unexplained at the same time, which is the one combination nobody
--  wants. The file does both or neither.
--
--  IF THE APP DEPLOYS FIRST AND THIS HAS NOT RUN, nothing is broken
--  except one case: entering a time by hand with the note left blank is
--  refused by the database. The app says so in plain words and the admin
--  can type anything to get past it. Everything else works as before.
--
--  WHY §1
--  punches_admin_needs_remark has required a note on every admin-entered
--  punch since the module was written, and the review dialog required one
--  for an undeducted absence as well. Anthony's instruction is that
--  somebody trusted enough to settle an alert is trusted enough to settle
--  it without writing a sentence: "a review with no remarks must NOT BE
--  GATED. It will accept as is if that was the decision."
--
--  WHY §2, AND WHY IT IS NOT OPTIONAL
--  The note was doing a job beyond explaining: it meant a decision had a
--  human attached to it. Take it away and "no deduction" becomes a thing
--  that simply happened. So every settled alert now carries the name of
--  the person who settled it.
--
--  DERIVED FROM auth.uid(), NEVER FROM THE CLIENT. A name the browser
--  sends is a name the browser can choose, and the whole point of this
--  column is that it cannot be. The trigger looks the caller up itself.
--
--  audit_log already kept actor uuid on every alert update. A uuid is not
--  something an office can read, so it gains actor_name by the same
--  means.
--
--  It creates no table, so supabase_rls_guard.sql is not needed with it.
-- ════════════════════════════════════════════════════════════════════════


-- ─── 1. A hand-entered punch no longer has to carry a note ──────────────
-- Dropped, not relaxed: there is no half of this worth keeping. The
-- column stays, source='admin' still marks the punch as entered rather
-- than tapped, and the audit row still records who entered it.
alter table punches drop constraint if exists punches_admin_needs_remark;

comment on column punches.remark is
  'Why this punch was entered by hand. Optional since the review gate was '
  'removed -- somebody trusted to settle an alert is trusted to settle it '
  'without writing a sentence. Who entered it is in audit_log and, for '
  'the alert it settled, in alerts.resolved_by_name.';


-- ─── 2. Who decided, by the name they signed in with ────────────────────
alter table alerts add column if not exists resolved_by_name text;
alter table audit_log add column if not exists actor_name text;

comment on column alerts.resolved_by_name is
  'The login name of whoever settled this alert, filled by a trigger from '
  'auth.uid(). Never taken from the client: a name the browser sends is a '
  'name the browser can choose.';

-- One lookup, used by both triggers below.
--
-- TWO POPULATIONS, only partly overlapping -- the same split
-- attendance_is_admin() has to deal with. An office login lives in
-- app_users and may have no worker row; a coach who supervises has a
-- worker row and may have no scheduler login. Try both, prefer the one
-- that reads like a person.
--
-- The worker table is named crew on some installs and admin_employees on
-- others, and the name column is full_name on some and name on others, so
-- this resolves them the way get_my_profile() does rather than assuming.
create or replace function attendance_actor_name()
returns text
language plpgsql stable security definer set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_tbl text;
  v_col text;
  v_out text;
begin
  if v_uid is null then
    return null;             -- service_role, or a direct SQL session
  end if;

  if to_regclass('public.app_users') is not null then
    begin
      select coalesce(nullif(btrim(u.display_name), ''), u.username)
        into v_out
        from app_users u
       where u.auth_user_id = v_uid
       limit 1;
    exception when undefined_column then
      v_out := null;         -- an older app_users without auth_user_id
    end;
    if coalesce(v_out, '') <> '' then return v_out; end if;
  end if;

  select c.relname into v_tbl
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relname in ('crew', 'admin_employees')
   order by case c.relname when 'crew' then 1 else 2 end
   limit 1;
  if v_tbl is null then return null; end if;

  select a.attname into v_col
    from pg_attribute a
   where a.attrelid = ('public.' || v_tbl)::regclass
     and a.attname in ('full_name', 'name')
     and a.attnum > 0 and not a.attisdropped
   order by case a.attname when 'full_name' then 1 else 2 end
   limit 1;
  if v_col is null then return null; end if;

  execute format('select %I from public.%I where auth_user_id = $1 limit 1', v_col, v_tbl)
    into v_out using v_uid;
  return nullif(btrim(coalesce(v_out, '')), '');
end $$;

comment on function attendance_actor_name() is
  'The signed-in person''s own name, for a log an office can read. Looks '
  'in app_users first, then the worker table, because the two populations '
  'only partly overlap.';

-- Stamped as the row is written, so nothing can settle an alert without
-- leaving a name -- including a stray call that never goes near the app.
create or replace function attendance_stamp_resolver()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if new.status = 'resolved'
     and (tg_op = 'INSERT' or old.status is distinct from 'resolved') then
    -- OVERWRITTEN, NOT FILLED IN. The first version of this coalesced
    -- onto whatever the caller had supplied, which quietly handed the
    -- choice of name straight back to the browser -- the one thing the
    -- column exists to prevent. The suite caught it by settling an alert
    -- with a name attached and finding the name kept.
    --
    -- auth.uid() is null for service_role and for a direct SQL session,
    -- and the name is null with it. A blank is the truth there: nobody
    -- signed in did this.
    new.resolved_by      := auth.uid();
    new.resolved_by_name := attendance_actor_name();
    new.resolved_at      := coalesce(new.resolved_at, now());
  end if;
  return new;
end $$;

drop trigger if exists alerts_stamp_resolver on alerts;
create trigger alerts_stamp_resolver before insert or update on alerts
  for each row execute function attendance_stamp_resolver();

-- And the same name on every audited row, beside the uuid that was
-- already there.
create or replace function attendance_audit()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into audit_log (table_name, record_id, action, before_json, after_json,
                         actor, actor_name)
  values (
    tg_table_name,
    coalesce((to_jsonb(new)->>'id'), (to_jsonb(old)->>'id')),
    tg_op,
    case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) end,
    case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) end,
    auth.uid(),
    attendance_actor_name()
  );
  return coalesce(new, old);
end $$;

-- Backfill what can honestly be backfilled: the uuid of whoever last
-- updated an already-settled alert, read off the audit trail. The NAME is
-- left null where it was never recorded -- inventing one would be worse
-- than admitting the log did not keep it.
update alerts a
   set resolved_by = l.actor
  from (
    select record_id, actor,
           row_number() over (partition by record_id order by at desc) as rn
      from audit_log
     where table_name = 'alerts' and action = 'UPDATE' and actor is not null
  ) l
 where l.record_id = a.id::text and l.rn = 1
   and a.status = 'resolved' and a.resolved_by is null;


-- ─── 3. Confirm ─────────────────────────────────────────────────────────
-- ONE statement. The Supabase SQL editor shows the result of the last
-- statement only.
select z.k as "#", z.thing, z.detail
  from (
  select 1 k, 'the note gate' as thing,
         case when exists (select 1 from pg_constraint
                            where conname = 'punches_admin_needs_remark')
              then 'STILL THERE -- read the errors above'
              else 'gone. A hand-entered time saves with the note left '
                || 'blank, on the portal and on the phone alike.' end as detail
  union all
  select 2, 'who settled it, from now on',
         case when exists (select 1 from pg_trigger
                            where tgname = 'alerts_stamp_resolver')
              then 'recorded on every alert as it is settled, by name, '
                || 'derived from the login -- not from anything the '
                || 'browser sends'
              else 'MISSING -- read the errors above' end
  union all
  select 3, 'already settled, before today',
         (select count(*)::text from alerts
           where status = 'resolved' and resolved_by is not null)
      || ' of ' || (select count(*)::text from alerts where status = 'resolved')
      || ' now carry the uuid of whoever settled them, read back off the '
      || 'audit trail. The NAME is blank on those on purpose: it was '
      || 'never recorded, and inventing one would be worse than saying so.'
  union all
  select 4, 'what you will see',
         'The Outcome column on the portal, and the settled card on the '
      || 'phone, both end with the name of whoever decided.'
  union all
  select 5, 'next',
         'Nothing. The app deploy carries the rest.'
  ) z
 order by z.k;
