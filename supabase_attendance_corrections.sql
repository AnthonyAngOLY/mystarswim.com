-- ════════════════════════════════════════════════════════════════════════
--  Two things that go wrong after the fact, and a way to put each right
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--  It creates no table, so no row-security guard is needed with it.
--
--  DEPLOY ORDER: this file FIRST, then the admin bundle. The screen calls
--  these functions by name; without them the buttons error rather than
--  doing something wrong, which is the right way round.
--
--  ════════════════════════════════════════════════════════════════════
--  ONE: A MEDICAL LEAVE NOBODY KNEW ABOUT UNTIL AFTER THE SESSION
--  ════════════════════════════════════════════════════════════════════
--  A coach wakes up ill. They do not tap in -- they are not there to tap
--  -- and either they could not get word to the office or the word came
--  and nobody took the session off the roster. The scan does its job and
--  marks them absent, which on this platform is the worst thing a day
--  can be: nothing is credited and the day is not worked.
--
--  Today the only way back is to settle the absence alert with "no
--  deduction". That pays the person, which is right, but it records the
--  day as an unexplained absence somebody waved through. The MC is
--  nowhere: not against their entitlement, not on their leave record,
--  and not on any report anybody could use to see that this coach has
--  had four days of MC this quarter.
--
--  THE ROSTERING SEAT IS NOT THE ONE THAT FIXES IT, DELIBERATELY. A
--  scheduler can make the absence disappear by editing the roster, and
--  then there is no MC, no entitlement drawn and no record. So this is
--  gated on attendance_is_admin() -- sysadmin, centre owner,
--  administrator -- which is the same gate that settles an alert, and
--  which excludes schedulers by name and always has.
--
--  AND IT IS PER SESSION, NOT PER DAY. Half a day of MC is ordinary:
--  period pain, a minor injury, a clinic appointment that ran long. A
--  coach may work the morning and go home at noon. Marking the whole day
--  would take away a morning they actually worked. So the unit is the
--  SESSION, and the day's arithmetic follows from it -- two sessions,
--  one marked, is half a day worked and half a day of MC.
--
--  ════════════════════════════════════════════════════════════════════
--  TWO: A SESSION THAT WAS ROSTERED WRONG
--  ════════════════════════════════════════════════════════════════════
--  Someone is rostered 1pm to 3pm and actually works 1pm to 5pm. They
--  tap in fine. At 5pm the tap-out window closed an hour after the
--  roster said the session ended, so the phone refuses them, and the
--  scan raises "no check-out".
--
--  What we did about it was accept the alert and type "rostered wrong"
--  in the note. That settles the ALERT and fixes nothing: hours are
--  credited from the ROSTER, so the session is still two hours long and
--  the coach is still short two hours' pay. The explanation sits in a
--  field nobody computes from.
--
--  So: correct the roster, record that you did, and let the hours follow.
--  correct_shift_times() moves the session's times, writes the before
--  and after to audit_log with a reason that is NOT optional, re-reads
--  any punches against the corrected window, and closes the alerts the
--  wrong roster raised. One action, and the pay comes out right because
--  the roster is now right.
--
--  A published roster changing quietly would be its own problem, which
--  is why the reason is required and the old times are kept.
-- ════════════════════════════════════════════════════════════════════════

begin;

set local search_path = public, extensions;


-- ─── Where a leave record came from ─────────────────────────────────────
-- A request the office raised on somebody's behalf is not the same thing
-- as one the worker applied for, and the undo below must only ever touch
-- its own.
alter table leave_requests
  add column if not exists source text not null default 'worker';
alter table leave_requests drop constraint if exists leave_requests_source_valid;
alter table leave_requests add constraint leave_requests_source_valid
  check (source in ('worker','office_correction'));

comment on column leave_requests.source is
  'worker = they applied. office_correction = an admin marked sessions as '
  'leave after the fact, usually a last-minute MC nobody could file. The '
  'undo only cancels its own.';


-- ─── 1. Mark sessions as leave, after the fact ──────────────────────────
-- Returns what it did, so the screen can say so rather than guess.
create or replace function mark_sessions_as_leave(
  p_shift_ids     uuid[],
  p_leave_type_id uuid,
  p_note          text default null
)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_crew    uuid;
  v_n       integer := 0;
  v_dates   date[];
  v_d       date;
  v_days    numeric := 0;
  v_frac    numeric;
  v_req     uuid;
  v_type    text;
  v_worked  integer;
begin
  if not attendance_is_admin() then
    raise exception 'Only an admin, the centre owner or a sysadmin may mark a '
      'session as leave. A scheduler editing the roster instead would make the '
      'absence disappear without any leave being recorded.';
  end if;
  if p_shift_ids is null or array_length(p_shift_ids, 1) is null then
    raise exception 'No sessions given.';
  end if;

  select label into v_type from leave_types where id = p_leave_type_id;
  if v_type is null then raise exception 'No such leave type.'; end if;

  -- ONE PERSON AT A TIME. A single call covering two coaches would write
  -- one leave record against whichever happened to be first.
  select count(distinct crew_id) into v_n from shifts where id = any(p_shift_ids);
  if v_n <> 1 then
    raise exception 'Those sessions belong to % different people. Mark one '
      'person''s sessions at a time.', v_n;
  end if;
  select crew_id into v_crew from shifts where id = any(p_shift_ids) limit 1;

  -- A SESSION SOMEBODY ACTUALLY WORKED IS NOT LEAVE. This is the same
  -- rule decide_leave() applies, and it is what makes a half day safe:
  -- the morning they taught cannot be swept into the afternoon's MC.
  select count(*) into v_worked
    from shifts s
   where s.id = any(p_shift_ids)
     and exists (select 1 from punches p where p.shift_id = s.id and p.accepted);
  if v_worked > 0 then
    raise exception '% of those sessions have a check-in against them. A session '
      'that was worked cannot be marked as leave; correct its times instead, or '
      'leave it as worked and mark only the ones that were missed.', v_worked;
  end if;

  if exists (select 1 from shifts where id = any(p_shift_ids) and is_void) then
    raise exception 'One of those sessions is void.';
  end if;

  select array_agg(distinct shift_date order by shift_date) into v_dates
    from shifts where id = any(p_shift_ids);

  -- ─ A leave record per day, with the day's FRACTION on it ─────────────
  -- Not one record spanning the range: a gap in the middle would be
  -- recorded as leave nobody took. And the fraction is what makes "half
  -- a day of MC" a number rather than a word -- it is the share of that
  -- day's rostered hours the marked sessions account for, which is
  -- exactly how the attendance report works out a day's credit.
  foreach v_d in array v_dates loop
    select case when sum(extract(epoch from (end_time - start_time))) = 0 then 0
             else round(
               sum(extract(epoch from (end_time - start_time)))
                 filter (where id = any(p_shift_ids))
               / sum(extract(epoch from (end_time - start_time))), 1)
           end
      into v_frac
      from shifts
     where crew_id = v_crew and shift_date = v_d and not is_void;

    v_days := v_days + coalesce(v_frac, 0);

    select id into v_req from leave_requests
     where crew_id = v_crew and leave_type_id = p_leave_type_id
       and status = 'approved' and v_d between start_date and end_date
     limit 1;

    if v_req is null then
      insert into leave_requests
        (crew_id, leave_type_id, start_date, end_date, days, reason,
         status, source, decided_at, decision_note)
      values (v_crew, p_leave_type_id, v_d, v_d, coalesce(v_frac, 1),
              nullif(btrim(coalesce(p_note, '')), ''),
              'approved', 'office_correction', now(),
              'Marked by the office after the session. ' ||
              coalesce(nullif(btrim(coalesce(p_note, '')), ''), ''));
    end if;
  end loop;

  -- ─ The sessions themselves ───────────────────────────────────────────
  update shifts set status = 'on_leave', updated_at = now()
   where id = any(p_shift_ids);
  get diagnostics v_n = row_count;

  -- ─ And the alerts the absence raised ─────────────────────────────────
  -- Resolved, not deleted. The log still shows that nobody tapped in and
  -- that an alert was raised, which is the thing worth remembering.
  update alerts
     set status            = 'resolved',
         resolution_action = 'marked_as_leave',
         pay_treatment     = coalesce(pay_treatment, 'none'),
         remark            = coalesce(remark, 'Marked as ' || v_type || '.'),
         resolved_at       = now()
   where shift_id = any(p_shift_ids) and status = 'open';

  insert into audit_log (table_name, record_id, action, after_json, actor, actor_name)
  select 'shifts', s.id::text, 'marked_as_leave',
         jsonb_build_object('leave_type', v_type, 'note', p_note,
                            'shift_date', s.shift_date,
                            'start_time', s.start_time, 'end_time', s.end_time),
         auth.uid(), attendance_actor_name()
    from shifts s where s.id = any(p_shift_ids);

  return jsonb_build_object('ok', true, 'sessions', v_n, 'leave_type', v_type,
                            'days', v_days, 'dates', to_jsonb(v_dates));
end $$;


-- ─── 2. Undo it ─────────────────────────────────────────────────────────
-- Somebody will mark the wrong session. VOID, DO NOT DELETE: the leave
-- record is cancelled rather than removed, and only ever one the office
-- raised itself.
create or replace function undo_session_leave(p_shift_ids uuid[])
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_n integer := 0; v_c integer := 0;
begin
  if not attendance_is_admin() then
    raise exception 'Only an admin, the centre owner or a sysadmin may undo this.';
  end if;

  -- Back to scheduled, not to absent. The scan will mark it absent again
  -- at the end of its day and raise a fresh alert, which is the honest
  -- state: nobody tapped in and nothing explains it any more.
  update shifts set status = 'scheduled', updated_at = now()
   where id = any(p_shift_ids) and status = 'on_leave';
  get diagnostics v_n = row_count;

  update leave_requests r
     set status = 'cancelled', cancelled_at = now(), updated_at = now(),
         decision_note = coalesce(r.decision_note, '') || ' Undone by the office.'
   where r.source = 'office_correction'
     and r.status = 'approved'
     and exists (select 1 from shifts s
                  where s.id = any(p_shift_ids)
                    and s.crew_id = r.crew_id
                    and s.shift_date between r.start_date and r.end_date)
     -- Only where nothing else still rests on it.
     and not exists (select 1 from shifts s2
                      where s2.crew_id = r.crew_id
                        and s2.status = 'on_leave'
                        and not s2.is_void
                        and s2.shift_date between r.start_date and r.end_date
                        and not (s2.id = any(p_shift_ids)));
  get diagnostics v_c = row_count;

  insert into audit_log (table_name, record_id, action, after_json, actor, actor_name)
  select 'shifts', s.id::text, 'leave_undone', jsonb_build_object('status','scheduled'),
         auth.uid(), attendance_actor_name()
    from shifts s where s.id = any(p_shift_ids);

  return jsonb_build_object('ok', true, 'sessions', v_n, 'leave_cancelled', v_c);
end $$;


-- ─── 3. Correct a session that was rostered wrong ───────────────────────
-- The times move, the punches are re-read against them, the alerts the
-- wrong roster raised are closed, and the before-and-after is kept.
create or replace function correct_shift_times(
  p_shift_id uuid,
  p_start    time,
  p_end      time,
  p_reason   text,
  -- Optional, and the reason this is one action rather than two: the
  -- coach could not tap out because the window had shut against the
  -- wrong end time. Correcting the roster without recording the tap
  -- leaves the session looking unfinished for ever.
  p_in_at    time default null,
  p_out_at   time default null
)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_s      shifts%rowtype;
  v_grace  integer;
  v_in     timestamptz;
  v_out    timestamptz;
  v_tz     text;
  v_late   integer := 0;
  v_early  integer := 0;
  v_status text;
  v_me     uuid := auth.uid();
begin
  if not attendance_is_admin() then
    raise exception 'Only an admin, the centre owner or a sysadmin may correct a '
      'rostered session.';
  end if;
  if coalesce(btrim(coalesce(p_reason, '')), '') = '' then
    raise exception 'Say why the times are being corrected. A published roster '
      'that changes with no reason recorded is worse than the wrong times.';
  end if;

  select * into v_s from shifts where id = p_shift_id;
  if not found then raise exception 'No such session.'; end if;
  if v_s.is_void then raise exception 'That session is void.'; end if;
  if p_end <= p_start then raise exception 'The session has to end after it starts.'; end if;

  select timezone, grace_min into v_tz, v_grace from attendance_settings where id;
  v_tz := coalesce(v_tz, 'Asia/Kuala_Lumpur');
  v_grace := coalesce(v_grace, 10);

  insert into audit_log (table_name, record_id, action, before_json, after_json,
                         actor, actor_name)
  values ('shifts', p_shift_id::text, 'times_corrected',
          jsonb_build_object('start_time', v_s.start_time, 'end_time', v_s.end_time,
                             'status', v_s.status, 'late_min', v_s.late_min,
                             'early_min', v_s.early_min),
          jsonb_build_object('start_time', p_start, 'end_time', p_end,
                             'reason', btrim(p_reason)),
          v_me, attendance_actor_name());

  update shifts set start_time = p_start, end_time = p_end, updated_at = now()
   where id = p_shift_id;

  -- ─ Punches the admin is supplying ────────────────────────────────────
  if p_in_at is not null and not exists
      (select 1 from punches where shift_id = p_shift_id and type='in' and accepted) then
    insert into punches (shift_id, crew_id, type, source, accepted, inside_fence,
                         punched_at, created_by, remark)
    values (p_shift_id, v_s.crew_id, 'in', 'admin', true, true,
            ((v_s.shift_date + p_in_at) at time zone v_tz), v_me,
            'Entered with a roster correction: ' || btrim(p_reason));
  end if;
  if p_out_at is not null and not exists
      (select 1 from punches where shift_id = p_shift_id and type='out' and accepted) then
    insert into punches (shift_id, crew_id, type, source, accepted, inside_fence,
                         punched_at, created_by, remark)
    values (p_shift_id, v_s.crew_id, 'out', 'admin', true, true,
            ((v_s.shift_date + p_out_at) at time zone v_tz), v_me,
            'Entered with a roster correction: ' || btrim(p_reason));
  end if;

  -- ─ Re-read whatever punches there are against the NEW window ─────────
  select min(punched_at) filter (where type = 'in'),
         max(punched_at) filter (where type = 'out')
    into v_in, v_out
    from punches where shift_id = p_shift_id and accepted;

  if v_in is not null then
    v_late := greatest(0, ceil(extract(epoch from
      (v_in - ((v_s.shift_date + p_start) at time zone v_tz)
             - make_interval(mins => v_grace))) / 60)::integer);
  end if;
  if v_out is not null then
    v_early := greatest(0, ceil(extract(epoch from
      (((v_s.shift_date + p_end) at time zone v_tz)
         - make_interval(mins => v_grace) - v_out)) / 60)::integer);
  end if;

  v_status := case
    when v_s.status = 'on_leave'          then 'on_leave'
    when v_in is null                     then v_s.status
    when v_out is null                    then 'incomplete'
    when v_late > 0                       then 'late'
    when v_early > 0                      then 'early_leave'
    else 'on_time' end;

  update shifts set late_min = v_late, early_min = v_early,
                    status = v_status, updated_at = now()
   where id = p_shift_id;

  -- ─ Alerts the wrong roster raised ────────────────────────────────────
  -- Only the ones the correction actually answers. A late alert on a
  -- session that is still late after the correction stays open: the
  -- roster was wrong AND they were late, and closing both because one
  -- was fixed is how the second disappears.
  update alerts
     set status            = 'resolved',
         resolution_action = 'roster_corrected',
         pay_treatment     = coalesce(pay_treatment, 'none'),
         remark            = coalesce(remark, 'Roster corrected: ' || btrim(p_reason)),
         resolved_at       = now()
   where shift_id = p_shift_id
     and status = 'open'
     and ( (type = 'no_checkout' and v_out is not null)
        or (type = 'late'        and v_late  = 0)
        or (type = 'early_leave' and v_early = 0)
        or (type = 'no_checkin'  and v_in is not null)
        or (type = 'absent'      and v_in is not null) );

  return jsonb_build_object('ok', true, 'start_time', p_start, 'end_time', p_end,
                            'late_min', v_late, 'early_min', v_early,
                            'status', v_status);
end $$;


revoke all on function mark_sessions_as_leave(uuid[], uuid, text) from public, anon;
revoke all on function undo_session_leave(uuid[]) from public, anon;
revoke all on function correct_shift_times(uuid, time, time, text, time, time) from public, anon;
grant execute on function mark_sessions_as_leave(uuid[], uuid, text) to authenticated, service_role;
grant execute on function undo_session_leave(uuid[]) to authenticated, service_role;
grant execute on function correct_shift_times(uuid, time, time, text, time, time)
  to authenticated, service_role;

notify pgrst, 'reload schema';

commit;


-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, BECAUSE THE EDITOR SHOWS THE LAST STATEMENT ONLY
-- ════════════════════════════════════════════════════════════════════════
select part, item, detail from (
  select 1 as ord, 'installed' as part, 'mark an absence as leave' as item,
         case when to_regprocedure('public.mark_sessions_as_leave(uuid[],uuid,text)') is not null
              then 'yes -- per session, so half a day of MC is half a day'
              else 'MISSING' end as detail
  union all
  select 2, 'installed', 'undo it',
         case when to_regprocedure('public.undo_session_leave(uuid[])') is not null
              then 'yes -- the leave record is cancelled, never deleted' else 'MISSING' end
  union all
  select 3, 'installed', 'correct a mis-rostered session',
         case when to_regprocedure(
                'public.correct_shift_times(uuid,time,time,text,time,time)') is not null
              then 'yes -- times, punches and alerts in one action' else 'MISSING' end
  union all
  select 4, 'who may', 'the same seats that settle an alert',
         'attendance_is_admin(): sysadmin, centre owner, administrator. '
      || 'A scheduler cannot, by design -- editing the roster instead would '
      || 'make the absence vanish with no leave recorded.'
  union all
  select 5, 'leave types available to mark with',
         'what the office has set up',
         coalesce((select string_agg(label, '  ·  ' order by sort_order, label)
                     from leave_types where coalesce(is_active, true)), 'NONE')
  union all
  select 6, 'next', 'deploy the admin bundle',
         'The Alerts screen gains "Mark as leave" and "Correct the roster". '
      || 'Netlify builds main; nothing else to run.'
) t order by ord;
