-- ════════════════════════════════════════════════════════════════════════
--  The wrong-pool correction, rehearsed on the live database
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor, after
--  supabase_roster_location_correction.sql has been run.
--
--  WHAT IT IS FOR
--  The suite already proves this logic against a Postgres built from the
--  migrations. What it cannot prove is that it behaves the same against
--  THIS database -- the real columns, the real constraints, the real
--  triggers, the deployed function body rather than the file. So this
--  builds one complete wrong-pool case here, drives it end to end, and
--  reports what happened at each step.
--
--  WHAT IT CREATES, AND WHAT BECOMES OF IT
--  Three pools named '(rehearsal) ...', two sessions dated 8 February
--  2027, two taps and an alert. Every one of them is deleted again before
--  the file finishes, including the audit_log rows the correction writes.
--  This is the same exception the test-data purge script claims, for the
--  same reason: it is removing only rows it created itself, seconds
--  earlier, under names nothing else uses. It touches NO real session,
--  NO real pool and NO real attendance record.
--
--  If it stops half way the work is rolled back by the handler, so there
--  is nothing to tidy by hand. Run it again as often as you like.
--
--  THE ADMIN GATE
--  correct_shift_times() refuses anyone who is not an attendance admin,
--  and in the SQL editor there is no signed-in user at all -- auth.uid()
--  is null. So the block sets an ssb_role claim on its own transaction,
--  which is the arm of attendance_is_admin() that reads the token rather
--  than the one that looks up an employee row. Nobody real is
--  impersonated: auth.uid() stays null, the audit row records no actor,
--  and the setting dies with the transaction.
--
--  WHAT IT DOES NOT COVER
--  The coach's half. A tap with a reason attached is an HTTPS call to the
--  punch Edge Function carrying that coach's token, and SQL cannot make
--  it. What this file does instead is write the refused tap EXACTLY as
--  that function writes one -- accepted false, inside_fence false, the
--  coordinates where the coach actually stood -- and prove that
--  correcting the pool rescues it. Testing the reason buttons themselves
--  needs a phone.
-- ════════════════════════════════════════════════════════════════════════

create temp table if not exists rehearsal_report (
  ord integer, part text, item text, detail text);
truncate rehearsal_report;

do $$
declare
  -- Unmistakable, and nothing else in the database is called this.
  TAG      constant text := '(rehearsal) ';
  THEDAY   constant date := date '2027-02-08';
  v_step   text := 'starting';
  v_crew   uuid;
  v_cat    uuid;
  v_wrong  uuid;
  v_right  uuid;
  v_shut   uuid;
  v_sh     uuid;
  v_sh2    uuid;
  v_pin    uuid;
  v_far    uuid;
  v_out    jsonb;
  v_acc    boolean;
  v_ins    boolean;
  v_dist   numeric;
  v_loc    uuid;
  v_status text;
  v_alert  text;
  v_msg    text;
  v_ok     boolean;
  n        integer := 0;
begin
  -- ─ Is the migration even in? ──────────────────────────────────────────
  if to_regprocedure('public.correct_shift_times(uuid, time, time, text, time, time, uuid)')
     is null then
    insert into rehearsal_report values (1, '0 - READ THIS FIRST',
      'THE MIGRATION IS NOT IN',
      'correct_shift_times() does not take a pool, so there is nothing to '
      'rehearse. Run supabase_roster_location_correction.sql first.');
    return;
  end if;

  -- ─ Something to hang a session on ─────────────────────────────────────
  -- Any employee at all. The session is deleted again either way, so
  -- whether they are currently employed does not come into it -- and
  -- admin_employees does not carry the same columns on every install,
  -- which is exactly the sort of thing this file exists to find out.
  select id into v_crew from admin_employees limit 1;
  select id into v_cat from shift_categories limit 1;
  if v_crew is null or v_cat is null then
    insert into rehearsal_report values (1, '0 - READ THIS FIRST',
      'NOTHING TO BUILD A SESSION FROM',
      'There is no employee or no shift category on this database, so a '
      'session cannot be created to rehearse against.');
    return;
  end if;

  -- The admin arm of the gate. Local to this transaction.
  perform set_config('request.jwt.claims',
                     '{"app_metadata":{"ssb_role":"sysadmin"}}', true);

  begin
    -- ── Build the case ────────────────────────────────────────────────
    -- Two pools 2 km apart. The roster says one; the class is at the
    -- other, and that is where the coach is standing.
    v_step := 'creating the two pools';
    insert into locations (name, lat, lng, radius_m, is_active)
      values (TAG || 'Wrong Pool', 4.6000, 101.1000, 150, true) returning id into v_wrong;
    insert into locations (name, lat, lng, radius_m, is_active)
      values (TAG || 'Right Pool', 4.6180, 101.1000, 150, true) returning id into v_right;

    v_step := 'creating the session at the wrong pool';
    insert into shifts (crew_id, shift_date, start_time, end_time,
                        location_id, category_id, status)
      values (v_crew, THEDAY, '09:00', '11:00', v_wrong, v_cat, 'geofence_flag')
      returning id into v_sh;

    -- The tap the wrong fence refused. Written exactly as the Edge
    -- Function writes one: the coach's real coordinates, measured
    -- against the pool the roster named, and therefore rejected.
    v_step := 'recording the tap the wrong fence refused';
    insert into punches (shift_id, crew_id, type, source, accepted, inside_fence,
                         lat, lng, distance_m, punched_at)
      values (v_sh, v_crew, 'in', 'worker', false, false,
              4.6180, 101.1000, 2000,
              (THEDAY + time '09:00') at time zone 'Asia/Kuala_Lumpur')
      returning id into v_pin;
    insert into alerts (shift_id, crew_id, type) values (v_sh, v_crew, 'geofence');

    insert into rehearsal_report values (10, '1 - before', 'The session',
      'Rostered 09:00-11:00 at ' || TAG || 'Wrong Pool, flagged for the wrong place.');
    insert into rehearsal_report values (11, '1 - before', 'The coach''s tap',
      'Refused: 2000 m from the pool the roster named, though they were standing '
      'on the deck of the one the class is at. An alert is open.');

    -- ── A pool that is not a pool ─────────────────────────────────────
    v_step := 'checking that an unknown pool is refused';
    v_ok := false;
    begin
      perform correct_shift_times(v_sh, '09:00', '11:00', 'Rehearsal',
                                  null, null,
                                  '00000000-0000-0000-0000-000000000000'::uuid);
    exception when others then
      v_ok := sqlerrm like '%No such pool%';
      v_msg := sqlerrm;
    end;
    insert into rehearsal_report values (20, '2 - what it refuses',
      case when v_ok then 'A pool that does not exist' else 'FAILED - unknown pool' end,
      case when v_ok then 'Refused, as it should be.'
           else 'It did NOT refuse an id that is not a pool. It said: '
                || coalesce(v_msg, 'nothing at all') end);

    -- ── A pool the centre has switched off ────────────────────────────
    v_step := 'checking that a retired pool is refused';
    insert into locations (name, lat, lng, radius_m, is_active)
      values (TAG || 'Closed Pool', 4.6000, 101.1000, 150, false) returning id into v_shut;
    v_ok := false;
    begin
      perform correct_shift_times(v_sh, '09:00', '11:00', 'Rehearsal',
                                  null, null, v_shut);
    exception when others then
      v_ok := sqlerrm like '%switched off%';
      v_msg := sqlerrm;
    end;
    insert into rehearsal_report values (21, '2 - what it refuses',
      case when v_ok then 'A pool that has been retired' else 'FAILED - retired pool' end,
      case when v_ok then 'Refused: a session cannot be rostered to a pool the centre is not using.'
           else 'It did NOT refuse a retired pool. It said: '
                || coalesce(v_msg, 'nothing at all') end);

    -- ── A correction with no reason ───────────────────────────────────
    v_step := 'checking that a correction with no reason is refused';
    v_ok := false;
    begin
      perform correct_shift_times(v_sh, '09:00', '11:00', '   ', null, null, v_right);
    exception when others then
      v_ok := sqlerrm like '%Say why%';
    end;
    insert into rehearsal_report values (22, '2 - what it refuses',
      case when v_ok then 'A correction with no reason' else 'FAILED - no reason' end,
      case when v_ok then 'Refused. A published roster that changes with no reason '
                          'recorded is worse than the wrong details were.'
           else 'It accepted a correction with no reason given.' end);

    -- ── THE CORRECTION ITSELF ─────────────────────────────────────────
    v_step := 'moving the session to the right pool';
    v_out := correct_shift_times(v_sh, '09:00', '11:00',
      'Rostered at the wrong pool; the class is at ' || TAG || 'Right Pool',
      null, null, v_right)::jsonb;

    select location_id, status into v_loc, v_status from shifts where id = v_sh;
    select accepted, inside_fence, distance_m into v_acc, v_ins, v_dist
      from punches where id = v_pin;
    select status into v_alert from alerts where shift_id = v_sh;

    insert into rehearsal_report values (30, '3 - the correction',
      case when (v_out->>'location_moved')::boolean then 'The session moved'
           else 'FAILED - the session did not move' end,
      'It reported location_moved = ' || coalesce(v_out->>'location_moved','null')
      || ', and the session is now on '
      || coalesce((select name from locations where id = v_loc), 'nothing'));

    insert into rehearsal_report values (31, '3 - the correction',
      case when v_ins is true and v_dist <= 5 then 'The tap was measured again'
           else 'FAILED - the tap was not re-measured' end,
      'Re-measured to ' || coalesce(v_dist::text, 'null') || ' m from the right pool '
      || '(it was 2000 m from the wrong one), inside_fence = '
      || coalesce(v_ins::text, 'null')
      || '. Under 5 m is the coach standing on the deck.');

    insert into rehearsal_report values (32, '3 - the correction',
      case when v_acc is true then 'The tap was accepted'
           else 'FAILED - the tap is still refused' end,
      case when v_acc is true then
        'A tap refused only by the WRONG fence was always a good tap. The office '
        'does not have to hand-enter a time the coach already gave. It reported '
        'punches_accepted = ' || coalesce(v_out->>'punches_accepted','null')
      else 'The tap is still refused after the pool was corrected, so somebody must '
           'still enter the time by hand.' end);

    insert into rehearsal_report values (33, '3 - the correction',
      case when v_alert = 'resolved' then 'The alert closed with it'
           else 'FAILED - the alert is still open' end,
      'The geofence alert the wrong pool raised is now ' || coalesce(v_alert, 'missing')
      || ', and the session reads ' || coalesce(v_status, 'null')
      || ' rather than geofence_flag.');

    -- ── AND THE FENCE IS STILL A FENCE ────────────────────────────────
    -- Moving a pool must not be a way to wave through a tap made
    -- somewhere else entirely. This one is 40 km away.
    v_step := 'checking that a tap made far away is still refused';
    insert into shifts (crew_id, shift_date, start_time, end_time,
                        location_id, category_id, status)
      values (v_crew, THEDAY, '14:00', '16:00', v_wrong, v_cat, 'geofence_flag')
      returning id into v_sh2;
    insert into punches (shift_id, crew_id, type, source, accepted, inside_fence,
                         lat, lng, distance_m, punched_at)
      values (v_sh2, v_crew, 'in', 'worker', false, false,
              4.9000, 101.4000, 9000, now())
      returning id into v_far;
    perform correct_shift_times(v_sh2, '14:00', '16:00',
      'Rehearsal: moved, but the tap was nowhere near', null, null, v_right);
    select accepted, inside_fence into v_acc, v_ins from punches where id = v_far;
    insert into rehearsal_report values (40, '4 - the fence still holds',
      case when v_acc is not true and v_ins is not true
           then 'A tap made 40 km away stays refused'
           else 'FAILED - moving the pool waved through a distant tap' end,
      case when v_acc is not true and v_ins is not true
           then 'Correcting a pool rescues a tap that was always good. It does not '
                'rescue one made somewhere else, which is what keeps the fence worth '
                'having.'
           else 'A tap made 40 km from either pool was accepted by moving the pool.' end);

    -- ── AND A TIMES-ONLY CORRECTION LEAVES THE POOL ALONE ─────────────
    v_step := 'checking that a times-only correction moves nothing';
    perform correct_shift_times(v_sh2, '14:00', '17:00', 'End time wrong');
    select location_id into v_loc from shifts where id = v_sh2;
    insert into rehearsal_report values (41, '4 - the fence still holds',
      case when v_loc = v_right then 'A times-only correction moved no pool'
           else 'FAILED - a correction that named no pool moved one' end,
      'Called with six arguments, as an older phone still calls it. The session '
      'kept the pool it was on.');

    v_step := 'done';
  exception when others then
    -- The whole case is rolled back to the start of this block, so there
    -- is nothing left behind to tidy. What survives is this row.
    insert into rehearsal_report values (1, '0 - READ THIS FIRST',
      'IT STOPPED PART WAY',
      'While ' || v_step || ', the database said: ' || sqlerrm
      || '. Nothing was left behind -- the whole rehearsal was rolled back.');
  end;

  -- ─ Take it all away again ─────────────────────────────────────────────
  delete from audit_log where table_name = 'shifts' and record_id in
    (select id::text from shifts where location_id in (v_wrong, v_right, v_shut));
  delete from alerts  where shift_id in
    (select id from shifts where location_id in (v_wrong, v_right, v_shut));
  delete from punches where shift_id in
    (select id from shifts where location_id in (v_wrong, v_right, v_shut));
  delete from shifts   where location_id in (v_wrong, v_right, v_shut);
  delete from locations where name like TAG || '%';

  select count(*) into n from locations where name like TAG || '%';
  insert into rehearsal_report values (90, '5 - and afterwards',
    case when n = 0 then 'Everything it built is gone'
         else 'FAILED - ' || n || ' rehearsal pool(s) left behind' end,
    'Three pools, two sessions, two taps, an alert and the audit rows the '
    'correction wrote. No real session, pool or attendance record was touched.');
end $$;

-- One statement, because the editor shows the last one only.
select part, item, detail from rehearsal_report order by ord, part, item;
