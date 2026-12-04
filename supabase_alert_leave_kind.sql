-- ════════════════════════════════════════════════════════════════════════
--  An alert settled as leave says WHICH leave
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--  It creates no table, so no row-security guard is needed with it.
--
--  RUN supabase_attendance_corrections.sql FIRST.
--  DEPLOY ORDER: this file, then the apps.
--
--  WHY
--  An absence the office turned into medical leave still wore a pill
--  reading "Absent" on every list, with the leave buried in a sentence
--  under it: Settled: Marked as leave . No deduction . "Marked as
--  Medical leave." The pill is the only part of that card anybody reads
--  at a glance, and it was still saying the thing that is no longer
--  true.
--
--  THE SENTENCE WAS NOT A SAFE PLACE TO READ IT FROM EITHER. The label
--  is interpolated into a remark, so a screen wanting the kind of leave
--  would have to parse English out of a free-text field that an office
--  can overwrite -- and would read "Medical" out of "Marked as Medical
--  leave." only until somebody worded it differently.
--
--  So the alert carries the leave type itself. A nullable column with a
--  foreign key: nothing reads it unless the alert was settled that way,
--  and PostgREST can embed the label straight off the relationship,
--  which is what both apps now do rather than keeping their own map.
--
--  BACKFILLED from the leave the office actually granted, so the alerts
--  already settled this way get their pill too rather than being the
--  one week nobody can explain.
-- ════════════════════════════════════════════════════════════════════════

begin;

set local search_path = public, extensions;


alter table alerts
  add column if not exists leave_type_id uuid references leave_types(id);

comment on column alerts.leave_type_id is
  'Set where an alert was settled by marking its session as leave. The '
  'kind is read from here, never parsed out of the remark: the remark is '
  'free text an office can reword, and a pill that depends on the wording '
  'of a sentence is a pill that goes blank the first time somebody '
  'rewrites it.';


-- ─── The function records it ────────────────────────────────────────────
-- SAME THREE ARGUMENTS, SAME ORDER. The phone and the portal both call
-- this by name, and an installed build is still out there.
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

  -- A SESSION SOMEBODY ACTUALLY WORKED IS NOT LEAVE. The same rule
  -- decide_leave() applies, and what makes a half day safe: the morning
  -- they taught cannot be swept into the afternoon's MC.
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

  -- A leave record per day, with the day's FRACTION on it. Not one
  -- record spanning the range: a gap in the middle would be recorded as
  -- leave nobody took. The fraction is the share of that day's rostered
  -- hours the marked sessions account for -- the same arithmetic the
  -- attendance report uses to work out a day's credit.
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

  update shifts set status = 'on_leave', updated_at = now()
   where id = any(p_shift_ids);
  get diagnostics v_n = row_count;

  -- Resolved, not deleted, and now carrying WHICH leave. The log still
  -- shows that nobody tapped in and that an alert was raised, which is
  -- the thing worth remembering.
  update alerts
     set status            = 'resolved',
         resolution_action = 'marked_as_leave',
         leave_type_id     = p_leave_type_id,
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
                            'leave_type_id', p_leave_type_id,
                            'days', v_days, 'dates', to_jsonb(v_dates));
end $$;


-- ─── And the undo clears it ─────────────────────────────────────────────
create or replace function undo_session_leave(p_shift_ids uuid[])
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_n integer := 0; v_c integer := 0;
begin
  if not attendance_is_admin() then
    raise exception 'Only an admin, the centre owner or a sysadmin may undo this.';
  end if;

  -- Back to scheduled, not to absent. The scan marks it absent again at
  -- the end of its day and raises a fresh alert, which is the honest
  -- state: nobody tapped in and nothing explains it any more.
  update shifts set status = 'scheduled', updated_at = now()
   where id = any(p_shift_ids) and status = 'on_leave';
  get diagnostics v_n = row_count;

  -- The pill has to go back with it, or a session that is no longer on
  -- leave goes on saying which leave it was.
  update alerts set leave_type_id = null
   where shift_id = any(p_shift_ids) and resolution_action = 'marked_as_leave';

  update leave_requests r
     set status = 'cancelled', cancelled_at = now(), updated_at = now(),
         decision_note = coalesce(r.decision_note, '') || ' Undone by the office.'
   where r.source = 'office_correction'
     and r.status = 'approved'
     and exists (select 1 from shifts s
                  where s.id = any(p_shift_ids)
                    and s.crew_id = r.crew_id
                    and s.shift_date between r.start_date and r.end_date)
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


-- ─── The ones already settled this way ──────────────────────────────────
-- Matched to the leave the office actually granted for that person on
-- that day, not parsed out of the remark.
update alerts a
   set leave_type_id = r.leave_type_id
  from shifts s, leave_requests r
 where a.shift_id = s.id
   and a.resolution_action = 'marked_as_leave'
   and a.leave_type_id is null
   and r.crew_id = s.crew_id
   and r.status = 'approved'
   and s.shift_date between r.start_date and r.end_date;

notify pgrst, 'reload schema';

commit;


-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, BECAUSE THE EDITOR SHOWS THE LAST STATEMENT ONLY
-- ════════════════════════════════════════════════════════════════════════
select part, item, detail from (
  select 1 as ord, 'installed' as part, 'an alert can name its leave' as item,
         case when exists (select 1 from information_schema.columns
                            where table_schema='public' and table_name='alerts'
                              and column_name='leave_type_id')
              then 'yes -- read from the column, never parsed out of the remark'
              else 'MISSING' end as detail
  union all
  select 2, 'backfilled', 'alerts already settled as leave',
         (select count(*)::text || ' of '
              || (select count(*)::text from alerts
                   where resolution_action = 'marked_as_leave')
              || ' now name the kind'
            from alerts where resolution_action = 'marked_as_leave'
              and leave_type_id is not null)
  union all
  select 3, 'which kinds', 'on the alerts settled as leave',
         coalesce((select string_agg(distinct t.label, '  ·  ')
                     from alerts a join leave_types t on t.id = a.leave_type_id),
                  'none yet')
  union all
  select 4, 'next', 'deploy the apps',
         'The pill on a settled absence reads the leave instead of "Absent", '
      || 'on the phone and in the portal. Netlify builds main; no other SQL.'
) t order by ord;
