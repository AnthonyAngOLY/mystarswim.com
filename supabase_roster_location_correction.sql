-- ════════════════════════════════════════════════════════════════════════
--  The roster can be wrong about WHERE, not only about when
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run. It
--  replaces one function and creates no table, so supabase_rls_guard.sql
--  is not needed with it.
--
--  ON A FRESH DATABASE RUN supabase_attendance_corrections.sql FIRST.
--  This file replaces the function that one creates.
--
--  WHY
--  "The roster was wrong" could move the times and nothing else. But the
--  roster is wrong about the POOL at least as often, and that failure
--  has a worse shape: the coach is standing at the right pool, taps, and
--  is told they are four kilometres from where they are supposed to be.
--  The tap is refused. There is nothing they can do, and nothing the
--  office can do afterwards except hand-enter a time that the coach
--  already supplied.
--
--  So the location moves too, and three things follow from it.
--
--  1. THE PUNCHES ARE RE-MEASURED AGAINST THE NEW POOL. The coordinates
--     are on the punch row already -- every tap records where it
--     happened, accepted or not. Correcting the pool therefore does not
--     need anybody's word for where the coach was: the distance is
--     recomputed from what the phone reported, against the pool they
--     should have been rostered to.
--
--  2. A TAP REFUSED BY THE WRONG FENCE IS ACCEPTED. If it lands inside
--     the corrected pool's radius it was always a good tap; it was
--     measured against the wrong point. Only a worker's own tap that was
--     refused for being outside is reconsidered -- an admin's entry is
--     left exactly as it was, and a tap that is still outside stays
--     refused and still needs a reason.
--
--  3. THE GEOFENCE ALERT IT RAISED IS CLOSED, because moving the pool is
--     the answer to it. The late and early alerts are untouched unless
--     the re-reading makes them untrue, which is the rule this function
--     already followed for the times: the roster was wrong AND they were
--     late is two facts, and fixing one must not close the other.
--
--  THE DISTANCE IS HAVERSINE, IN PLAIN SQL, not PostGIS. The Edge
--  Function measures the same way on a sphere of the same radius, so a
--  punch re-measured here gets the number it would have got at the
--  moment it was made. Reaching for ST_Distance would read ~0.5% shorter
--  and put the two measurements quietly out of step.
--
--  THE SIGNATURE: APPENDED, WITH A DEFAULT, AND THE OLD ONE DROPPED.
--  An installed phone calls this by name. p_location_id goes on the end
--  and defaults to null, so a six-argument call still resolves -- and
--  the six-argument version is DROPPED rather than left beside it,
--  because create-or-replace at a different argument count makes an
--  overload, not a replacement, and the old body would go on answering.
-- ════════════════════════════════════════════════════════════════════════

begin;

set local search_path = public, extensions;


drop function if exists correct_shift_times(uuid, time, time, text, time, time);

create or replace function correct_shift_times(
  p_shift_id uuid,
  p_start    time,
  p_end      time,
  p_reason   text,
  p_in_at    time default null,
  p_out_at   time default null,
  -- Where it should have been. Null leaves the pool alone, which is what
  -- every existing caller does by saying nothing.
  p_location_id uuid default null
)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_s        shifts%rowtype;
  v_grace    integer;
  v_in       timestamptz;
  v_out      timestamptz;
  v_tz       text;
  v_late     integer := 0;
  v_early    integer := 0;
  v_status   text;
  v_me       uuid := auth.uid();
  v_loc      locations%rowtype;
  v_moved    boolean := false;
  v_rescued  integer := 0;
begin
  if not attendance_is_admin() then
    raise exception 'Only an admin, the centre owner or a sysadmin may correct a '
      'rostered session.';
  end if;
  if coalesce(btrim(coalesce(p_reason, '')), '') = '' then
    raise exception 'Say why the session is being corrected. A published roster '
      'that changes with no reason recorded is worse than the wrong details.';
  end if;

  select * into v_s from shifts where id = p_shift_id;
  if not found then raise exception 'No such session.'; end if;
  if v_s.is_void then raise exception 'That session is void.'; end if;
  if p_end <= p_start then raise exception 'The session has to end after it starts.'; end if;

  -- ─ The pool, if one is being named ───────────────────────────────────
  if p_location_id is not null then
    select * into v_loc from locations where id = p_location_id;
    if not found then raise exception 'No such pool.'; end if;
    if coalesce(v_loc.is_active, true) is not true then
      raise exception 'That pool is switched off. Turn it back on, or pick '
        'another -- a session cannot be rostered to a pool the centre is not '
        'using.';
    end if;
    v_moved := p_location_id is distinct from v_s.location_id;
  end if;

  select timezone, grace_min into v_tz, v_grace from attendance_settings where id;
  v_tz := coalesce(v_tz, 'Asia/Kuala_Lumpur');
  v_grace := coalesce(v_grace, 10);

  insert into audit_log (table_name, record_id, action, before_json, after_json,
                         actor, actor_name)
  values ('shifts', p_shift_id::text, 'times_corrected',
          jsonb_build_object('start_time', v_s.start_time, 'end_time', v_s.end_time,
                             'status', v_s.status, 'late_min', v_s.late_min,
                             'early_min', v_s.early_min,
                             'location_id', v_s.location_id),
          jsonb_build_object('start_time', p_start, 'end_time', p_end,
                             'location_id', coalesce(p_location_id, v_s.location_id),
                             'location_moved', v_moved,
                             'reason', btrim(p_reason)),
          v_me, attendance_actor_name());

  update shifts
     set start_time  = p_start,
         end_time    = p_end,
         location_id = coalesce(p_location_id, location_id),
         updated_at  = now()
   where id = p_shift_id;

  -- ─ Re-measure every tap against the pool it should have been ─────────
  -- Only where the pool actually moved, and only where the phone
  -- reported coordinates: a hand-entered punch has none and is not a
  -- measurement of anything.
  if v_moved then
    update punches p
       set distance_m = round(d.metres::numeric, 1),
           inside_fence = d.metres <= coalesce(v_loc.radius_m, 300)
      from (
        select p2.id,
               2 * 6371008.8 * asin(sqrt(
                 power(sin(radians(v_loc.lat - p2.lat) / 2), 2)
                 + cos(radians(p2.lat)) * cos(radians(v_loc.lat))
                 * power(sin(radians(v_loc.lng - p2.lng) / 2), 2))) as metres
          from punches p2
         where p2.shift_id = p_shift_id
           and p2.lat is not null and p2.lng is not null
      ) d
     where p.id = d.id;

    -- A TAP REFUSED BY THE WRONG FENCE WAS ALWAYS A GOOD TAP. Accepted
    -- now that it has been measured against the right point. The worker's
    -- own taps only: an admin's entry carries no coordinates and was
    -- never refused for being in the wrong place.
    update punches
       set accepted = true,
           remark = coalesce(nullif(btrim(coalesce(remark, '')), '') || ' ', '')
                 || 'Accepted when the session was moved to ' || v_loc.name
                 || ': measured ' || round(distance_m) || ' m from it, inside the '
                 || coalesce(v_loc.radius_m, 300) || ' m fence.'
     where shift_id = p_shift_id
       and source = 'worker'
       and accepted is not true
       and inside_fence is true;
    get diagnostics v_rescued = row_count;
  end if;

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
  --
  -- A GEOFENCE ALERT IS ANSWERED BY MOVING THE POOL, and by nothing else
  -- here -- which is why it is conditioned on v_moved rather than closed
  -- alongside the times.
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
        or (type = 'absent'      and v_in is not null)
        or (type = 'geofence'    and v_moved) );

  return jsonb_build_object('ok', true, 'start_time', p_start, 'end_time', p_end,
                            'late_min', v_late, 'early_min', v_early,
                            'status', v_status,
                            'location_moved', v_moved,
                            'location_id', coalesce(p_location_id, v_s.location_id),
                            'punches_accepted', v_rescued);
end $$;

comment on function correct_shift_times(uuid, time, time, text, time, time, uuid) is
  'Corrects a session that was rostered wrong: the times, and now the '
  'pool. Moving the pool re-measures every tap that carries coordinates '
  'against it, accepts a worker tap that the wrong fence had refused, '
  'and closes the geofence alert. Times and pool keep the before and '
  'after in audit_log.';

revoke all on function correct_shift_times(uuid, time, time, text, time, time, uuid)
  from public, anon;
grant execute on function correct_shift_times(uuid, time, time, text, time, time, uuid)
  to authenticated, service_role;

notify pgrst, 'reload schema';

commit;


-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, BECAUSE THE EDITOR SHOWS THE LAST STATEMENT ONLY
-- ════════════════════════════════════════════════════════════════════════
select part, item, detail from (

  select 1 as ord, 'installed' as part, 'the new signature' as item,
         case when to_regprocedure(
                'public.correct_shift_times(uuid,time,time,text,time,time,uuid)') is not null
              then 'yes — the roster correction can move the pool'
              else 'MISSING' end as detail

  union all
  select 2, 'installed', 'the old six-argument one',
         case when to_regprocedure(
                'public.correct_shift_times(uuid,time,time,text,time,time)') is null
              then 'gone, which is right: a phone calling with six arguments lands '
                || 'on the new one through its default, and there is one body '
                || 'rather than two'
              else 'STILL THERE. Two bodies now answer, and the old one cannot '
                || 'move a pool. Drop it.' end

  union all
  select 3, 'what it now answers', 'sessions flagged for the wrong place',
         (select count(*)::text from shifts
           where status = 'geofence_flag' and not is_void)
      || ' session(s) are sitting on a geofence flag, and '
      || (select count(*)::text from punches
           where accepted is not true and inside_fence is not true
             and source = 'worker')
      || ' worker tap(s) were refused for being outside a fence. Where the pool '
      || 'on the roster was the wrong one, correcting it now accepts the tap.'

  union all
  select 4, 'next', 'the apps',
         'Netlify builds main. The review screen gains a pool to correct, and '
      || 'the coach''s app can tap through a wrong fence with a reason — both '
      || 'need the deploy, not this file.'

) t order by ord;
