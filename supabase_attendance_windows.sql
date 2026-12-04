-- ════════════════════════════════════════════════════════════════════════
--  The windows a coach actually works to
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--  It creates no table, so no row-security guard is needed with it.
--
--  RUN THIS BEFORE DEPLOYING THE punch FUNCTION AND THE PHONE BUILD.
--  Both ask for checkout_window_min by name. A phone that asks a database
--  without the column gets nothing back and falls to its built-in 60, so
--  nothing breaks either way -- but the office would be looking at a
--  setting the database does not yet have, which is worse than waiting.
--
--  THREE CHANGES, AND ONE OF THEM IS A BUG FIX
--
--  1. Lateness gets 10 minutes of grace instead of 5.
--
--  2. A coach has 24 hours to give or correct a reason, not 2 minutes.
--     The lock that makes this safe already exists and is not new here:
--     set_my_alert_reason has refused anything but an OPEN alert since
--     Phase 3b. Once the office has reviewed and settled it, it is shut.
--     What is new is that a reason can now be REWRITTEN across a day, so
--     every save is written to audit_log -- at two minutes a rewrite was
--     a typo fix, at twenty-four hours it is a changed story, and a
--     changed story that leaves no trace is not evidence.
--
--  3. checkout_window_min is split out of no_checkout_alert_min.
--
--  WHY 3 IS NOT COSMETIC
--  no_checkout_alert_min was doing three jobs: how long a check-OUT is
--  accepted, how long a check-IN is accepted after a session has ENDED,
--  and when the scan raises no_checkout. Anthony asked for an hour on the
--  first. Taking all three to an hour would mean a coach could check IN
--  up to an hour after the session finished -- and the scan marks a
--  session absent within five minutes of its end, so that check-in lands
--  on a session already recorded as a no-show, flips it to 'late', and
--  leaves the absence alert standing open against a session the app now
--  says was worked. The two records disagree and nothing reconciles them.
--
--  That hole is already there at thirty minutes. It is the punch function
--  that closes it, by refusing a check-in on a session marked absent --
--  but the split is what stops this change making the hole twice as wide,
--  and it is what lets the tap window and the alert move separately. The
--  office still hears about a missing check-out at the half hour; the
--  coach still has the full hour to tap.
--
--  WHAT IS NOT CHANGED, DELIBERATELY
--  Pay. attended_hours comes from the SCHEDULE -- end_time minus
--  start_time -- and nothing in this database totals punch timestamps
--  into hours. A later tap has never cost or paid anybody a minute, and
--  the comment in the punch function claiming it banked hours was wrong.
--  What a punch time does drive is late_min, early_min and the alerts,
--  which is why the windows are worth getting right.
--
--  RE-RUNNING THIS FILE WILL NOT UNDO LATER TUNING. Each setting moves
--  only if it still holds the value this file is replacing, so an office
--  that later sets grace to 7 keeps 7.
-- ════════════════════════════════════════════════════════════════════════

begin;

set local search_path = public, extensions;


-- ─── 1. How long a tap is accepted, as its own setting ──────────────────
alter table attendance_settings
  add column if not exists checkout_window_min integer not null default 60;

comment on column attendance_settings.checkout_window_min is
  'Minutes after a session ends that the phone still accepts a tap. '
  'Separate from no_checkout_alert_min, which is when the office is told. '
  'The tap window may be the longer of the two: a coach who is still at '
  'the pool can put it right themselves while the office already knows to '
  'look.';

comment on column attendance_settings.no_checkout_alert_min is
  'Minutes after a session ends before the scan raises no_checkout. This '
  'no longer governs how long a tap is accepted -- see '
  'checkout_window_min.';


-- ─── 2. The values Anthony asked for ────────────────────────────────────
-- Matched on the value being replaced, so a re-run cannot walk over a
-- later decision.
update attendance_settings set grace_min = 10 where id and grace_min = 5;
update attendance_settings set reason_edit_window_min = 1440
 where id and reason_edit_window_min = 2;


-- ─── 3. A reason that can be rewritten leaves a trail ───────────────────
-- SAME THREE ARGUMENTS, IN THE SAME ORDER. An installed phone calls this
-- by name and an old build is still out there; p_code keeps its default.
create or replace function set_my_alert_reason(
  p_alert_id uuid,
  p_reason   text,
  p_code     text default null
)
returns timestamptz
language plpgsql security definer set search_path = public
as $$
declare
  v_me     uuid := attendance_my_crew_id();
  v_row    alerts%rowtype;
  v_window integer;
  v_code   text := nullif(btrim(coalesce(p_code, '')), '');
  v_text   text := nullif(btrim(coalesce(p_reason, '')), '');
  v_at     timestamptz;
  v_left   text;
begin
  if v_me is null then
    raise exception 'Your login is not linked to a worker record.';
  end if;

  if v_code is not null and v_code not in
     ('sick','family','transport','venue','forgot','other') then
    raise exception 'Unknown reason.';
  end if;

  -- A category on its own is enough, except "other", which says nothing by
  -- itself. With no category at all there must be words.
  if v_code is null and v_text is null then
    raise exception 'Enter a reason.';
  end if;
  if v_code = 'other' and v_text is null then
    raise exception 'Tell us what happened.';
  end if;

  select * into v_row from alerts where id = p_alert_id and crew_id = v_me;
  if not found then
    raise exception 'That alert is not yours.';
  end if;

  -- THE LOCK. Settled is settled, whoever settled it and however long is
  -- notionally left on the clock. This is what makes a 24-hour window
  -- safe: the office never reads one thing and finds another.
  if v_row.status <> 'open' then
    raise exception 'Your admin has already reviewed this.';
  end if;

  select reason_edit_window_min into v_window from attendance_settings;
  v_window := coalesce(v_window, 1440);

  -- "The 1440 minutes to change your reason have passed" is not a
  -- sentence anybody should read on a phone.
  v_left := case
              when v_window % 1440 = 0 and v_window >= 1440
                then (v_window / 1440)::text || ' day'
                     || case when v_window >= 2880 then 's' else '' end
              when v_window % 60 = 0 and v_window >= 60
                then (v_window / 60)::text || ' hour'
                     || case when v_window >= 120 then 's' else '' end
              else v_window::text || ' minutes'
            end;

  if v_row.worker_reason_at is not null
     and v_row.worker_reason_at <= now() - make_interval(mins => v_window) then
    raise exception 'The % you had to change your reason has passed.', v_left;
  end if;

  update alerts
     set worker_reason      = v_text,
         worker_reason_code = v_code,
         -- Anchored to the first save: revising does not buy more time.
         worker_reason_at   = coalesce(worker_reason_at, now())
   where id = p_alert_id
  returning worker_reason_at into v_at;

  -- EVERY SAVE, not just the first. Over twenty-four hours the reason on
  -- the alert is only the latest one; this is where the earlier ones are.
  insert into audit_log (table_name, record_id, action, before_json, after_json,
                         actor, actor_name)
  values ('alerts', p_alert_id::text,
          case when v_row.worker_reason_at is null then 'reason_given'
               else 'reason_changed' end,
          jsonb_build_object('worker_reason',      v_row.worker_reason,
                             'worker_reason_code', v_row.worker_reason_code),
          jsonb_build_object('worker_reason',      v_text,
                             'worker_reason_code', v_code),
          auth.uid(), attendance_actor_name());

  return v_at;
end $$;

-- Phase 3b revoked this from public and granted it to authenticated. The
-- grant does not survive a replace in every Postgres, so it is restated.
-- NOT "revoke all from public" on its own: that also takes EXECUTE from
-- service_role, which is the role the Edge Functions run as.
revoke all on function set_my_alert_reason(uuid, text, text) from public;
grant execute on function set_my_alert_reason(uuid, text, text) to authenticated;

commit;


-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, BECAUSE THE EDITOR SHOWS THE LAST STATEMENT ONLY
-- ════════════════════════════════════════════════════════════════════════
select part, item, detail from (
  select 1 as ord, 'setting' as part, 'check-in opens' as item,
         checkin_window_min || ' min before the session' as detail
    from attendance_settings where id
  union all
  select 2, 'setting', 'late after', grace_min || ' min of grace'
    from attendance_settings where id
  union all
  select 3, 'setting', 'office told of no check-in',
         no_checkin_alert_min || ' min after the start'
    from attendance_settings where id
  union all
  select 4, 'setting', 'tap still accepted',
         checkout_window_min || ' min after the end'
    from attendance_settings where id
  union all
  select 5, 'setting', 'office told of no check-out',
         no_checkout_alert_min || ' min after the end'
    from attendance_settings where id
  union all
  select 6, 'setting', 'reason may be changed for',
         case when reason_edit_window_min >= 1440
              then (reason_edit_window_min / 1440) || ' day(s)'
              else reason_edit_window_min || ' min' end
    from attendance_settings where id
  union all
  select 7, 'lock', 'a reviewed alert is shut',
         case when exists (select 1 from pg_proc
                            where proname = 'set_my_alert_reason'
                              and prosrc like '%already reviewed%')
              then 'yes' else 'NO -- the window is not safe' end
  union all
  select 8, 'trail', 'every reason save is logged',
         case when exists (select 1 from pg_proc
                            where proname = 'set_my_alert_reason'
                              and prosrc like '%reason_changed%')
              then 'yes' else 'NO' end
  union all
  select 9, 'next', 'deploy, in this order',
         'punch function, then the phone build. Both read checkout_window_min.'
) t order by ord;
