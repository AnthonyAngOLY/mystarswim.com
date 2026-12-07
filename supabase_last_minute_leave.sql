-- ════════════════════════════════════════════════════════════════════════
--  Last-minute leave: what it costs, and what it draws on
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run. It
--  replaces one function and creates no table, so supabase_rls_guard.sql
--  is not needed with it.
--
--  ON A FRESH DATABASE RUN supabase_attendance_corrections.sql AND THEN
--  supabase_alert_leave_kind.sql BEFORE THIS ONE.
--
--  AND THIS FILE IS BUILT ON THE SECOND OF THOSE, NOT THE FIRST.
--  supabase_attendance_corrections.sql created this function;
--  supabase_alert_leave_kind.sql then re-created it to record WHICH
--  leave an alert was settled as. The later body is the live one, and
--  starting from the earlier one would have quietly taken that column
--  back out — the pill on every settled absence would have gone blank,
--  with nothing anywhere to say why. A migration that re-creates
--  something is the thing to read, not the one that first created it.
--
--  WHAT WAS ALREADY RIGHT, AND IS CARRIED OVER UNCHANGED
--  mark_sessions_as_leave already refuses a session somebody checked in
--  to, already writes a leave record PER DAY carrying that day's fraction
--  of the rostered hours — which is what makes half a day of MC a number
--  rather than a word — already stamps alerts.leave_type_id so the kind
--  is read off a column rather than parsed out of a sentence, and already
--  closes the alerts the absence raised rather than deleting them. None
--  of that changes.
--
--  WHAT WAS MISSING, AND IS THE WHOLE OF THIS FILE
--
--  1. ANNUAL LEAVE WAS NOT COUNTED AGAINST ANYTHING. The office could
--     settle a Tuesday absence as annual leave on a person with no annual
--     leave left, and nothing anywhere said so. The leave record went in,
--     the balance went negative, and the first anyone knew was a payroll
--     run or a year-end reconciliation.
--
--     Now: where the office has entered an entitlement for that person,
--     that leave type and that year, the days this marking ADDS are
--     measured against it, and a marking that would overdraw is REFUSED.
--     The message says the figures and names the alternative, which is
--     unpaid leave. The reviewer picks again — on Anthony's instruction,
--     in those words.
--
--     WHERE NO ENTITLEMENT HAS BEEN ENTERED, NOTHING IS REFUSED. An
--     office that has not set entitlements up has not said what the
--     allowance is, and inventing one to refuse against would stop the
--     day being recorded at all. The refusal bites on what somebody
--     actually typed, and on nothing else.
--
--     It measures AFTER the leave records are written, which is why the
--     refusal rolls everything back. Checking first and writing second
--     means working the arithmetic twice and having it disagree with
--     itself the day somebody changes how a fraction is reckoned.
--
--  2. UNPAID LEAVE DID NOT SAY HOW MUCH PAY CAME OFF. It is the one kind
--     of leave that is a pay decision, and the dialog had no way to make
--     it: the session went to 'on_leave' and the deduction field stayed
--     as it was, so an unpaid day quietly paid in full.
--
--     Now: p_pay_treatment. A leave type that is NOT paid must say 'full'
--     or 'half'; a paid one must not say anything, because a deduction
--     against medical leave is a contradiction rather than an option.
--     The value lands on the sessions and on their alerts, where
--     attendance_pay_factor already reads it — 'full' pays nothing for
--     those hours, 'half' pays half of them.
--
--     HALF OF WHAT. Of the sessions being marked, not of the calendar
--     day. A person with a two-hour morning and a three-hour evening who
--     takes the whole day unpaid at half pay is docked half of five
--     hours. If only the evening is ticked, it is half of three. That
--     falls out of the factor being per session, and it is the only
--     reading that survives somebody ticking a subset.
--
--  THE SIGNATURE: ADDED, WITH A DEFAULT, AND THE OLD ONE DROPPED
--  An installed phone runs whatever build it last cached. p_pay_treatment
--  is appended and defaults to null, so a call that passes three
--  arguments still resolves — and the three-argument version is DROPPED
--  rather than left beside it, because a create-or-replace at a different
--  argument count makes an overload, not a replacement, and the old body
--  would go on answering three-argument calls with none of the above.
-- ════════════════════════════════════════════════════════════════════════

begin;

set local search_path = public, extensions;


-- The old arity goes, so that there is one body and not two. Anything
-- calling it with three arguments lands on the new one through the
-- default, which is the point of appending rather than inserting.
drop function if exists mark_sessions_as_leave(uuid[], uuid, text);

create or replace function mark_sessions_as_leave(
  p_shift_ids     uuid[],
  p_leave_type_id uuid,
  p_note          text default null,
  -- 'full' or 'half' for a leave type that is not paid; null or 'none'
  -- for one that is. Appended and defaulted: an old build calls with
  -- three arguments and still works, so long as it is not marking
  -- unpaid leave -- which it has no way to ask for anyway.
  p_pay_treatment text default null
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
  v_code    text;
  v_paid    boolean;
  v_worked  integer;
  v_pay     text;
  v_years   integer[] := '{}';
  v_y       integer;
  v_allowed numeric;
  v_before  numeric;
  v_used    numeric;
  v_left    numeric;
begin
  if not attendance_is_admin() then
    raise exception 'Only an admin, the centre owner or a sysadmin may mark a '
      'session as leave. A scheduler editing the roster instead would make the '
      'absence disappear without any leave being recorded.';
  end if;
  if p_shift_ids is null or array_length(p_shift_ids, 1) is null then
    raise exception 'No sessions given.';
  end if;

  select label, code, coalesce(is_paid, true)
    into v_type, v_code, v_paid
    from leave_types where id = p_leave_type_id;
  if v_type is null then raise exception 'No such leave type.'; end if;

  -- ─ What comes off the pay ────────────────────────────────────────────
  -- Asked before anything is written, because it is the one thing here
  -- the reviewer must decide rather than the database work out.
  v_pay := nullif(btrim(lower(coalesce(p_pay_treatment, ''))), '');
  if v_pay is not null and v_pay not in ('full', 'half', 'none') then
    raise exception 'A deduction is "full", "half" or "none", not "%".', v_pay;
  end if;

  if v_paid then
    -- A deduction against paid leave is a contradiction, not an option.
    -- Refused rather than ignored: silently dropping it would pay the
    -- person in full while the reviewer believed they had docked them.
    if v_pay is not null and v_pay <> 'none' then
      raise exception '% is paid leave, so there is no deduction to make. Mark it '
        'as unpaid leave if the day is not to be paid.', v_type;
    end if;
    v_pay := 'none';
  else
    if v_pay is null or v_pay = 'none' then
      raise exception '% is unpaid leave, so it has to say how much pay comes off: '
        'the full day, or half of it.', v_type;
    end if;
  end if;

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
      -- Only the years this call actually ADDED to are measured below. A
      -- day already covered by an approved request adds nothing, so a
      -- balance that was already short is not this marking's doing and
      -- refusing it would block recording a day for a fault somewhere
      -- else entirely.
      v_years := v_years || extract(year from v_d)::integer;
    end if;
  end loop;

  -- ─ Does the person have the leave to spend ───────────────────────────
  -- WHERE THE OFFICE HAS SAID SO, AND NOWHERE ELSE. An entitlement row
  -- for this person, this leave type and this year is somebody typing an
  -- allowance in. Without one there is no allowance to measure against,
  -- and a number invented here to refuse with would stop a real day being
  -- recorded on the strength of a guess.
  --
  -- The sums are read straight from the tables rather than through
  -- v_leave_balances, which is a security_invoker view: inside a security
  -- definer function it would be read with the owner's privileges and
  -- quietly see past row security, which is not a thing to rely on for an
  -- answer that decides somebody's pay.
  foreach v_y in array coalesce(v_years, '{}'::integer[]) loop
    if exists (select 1 from leave_entitlements
                where crew_id = v_crew and leave_type_id = p_leave_type_id
                  and year = v_y) then

      v_allowed := leave_days_allowed(v_crew, p_leave_type_id, v_y);
      select coalesce(days_taken_before, 0) into v_before
        from leave_entitlements
       where crew_id = v_crew and leave_type_id = p_leave_type_id and year = v_y;
      -- Everything approved for that year, the rows written moments ago
      -- included. Measuring the state this call LEAVES BEHIND, rather
      -- than predicting it, means the arithmetic is worked once; the
      -- raise below undoes the writes along with everything else.
      select coalesce(sum(days), 0) into v_used
        from leave_requests
       where crew_id = v_crew and leave_type_id = p_leave_type_id
         and status = 'approved'
         and extract(year from start_date)::integer = v_y;

      v_left := v_allowed - v_before - v_used;

      if v_left < 0 then
        raise exception
          '% has no % left for %. The allowance is % day(s); marking this would '
          'put % day(s) against it, which is % over. NOTHING HAS BEEN MARKED. '
          'Mark it as unpaid leave instead, or have the allowance adjusted under '
          'Crew first.',
          coalesce((select full_name from admin_employees where id = v_crew),
                   'That person'),
          v_type, v_y,
          trim(to_char(v_allowed, 'FM999990.0')),
          trim(to_char(v_before + v_used, 'FM999990.0')),
          trim(to_char(-v_left, 'FM999990.0'));
      end if;
    end if;
  end loop;

  -- ─ The sessions themselves ───────────────────────────────────────────
  -- pay_treatment is written, not left alone: it is 'none' for paid
  -- leave and the reviewer's choice for unpaid, and a session that was
  -- carrying last week's deduction must not keep it now that the day has
  -- an explanation.
  update shifts
     set status        = 'on_leave',
         pay_treatment = v_pay,
         updated_at    = now()
   where id = any(p_shift_ids);
  get diagnostics v_n = row_count;

  -- ─ And the alerts the absence raised ─────────────────────────────────
  -- Resolved, not deleted. The log still shows that nobody tapped in and
  -- that an alert was raised, which is the thing worth remembering.
  update alerts
     set status            = 'resolved',
         resolution_action = 'marked_as_leave',
         -- supabase_alert_leave_kind.sql's, carried over verbatim: the
         -- pill reads the kind from here, never out of the remark.
         leave_type_id     = p_leave_type_id,
         pay_treatment     = v_pay,
         remark            = coalesce(remark, 'Marked as ' || v_type
                               || case when v_pay = 'full' then ', full day unpaid'
                                       when v_pay = 'half' then ', half day unpaid'
                                       else '' end || '.'),
         resolved_at       = now()
   where shift_id = any(p_shift_ids) and status = 'open';

  insert into audit_log (table_name, record_id, action, after_json, actor, actor_name)
  select 'shifts', s.id::text, 'marked_as_leave',
         jsonb_build_object('leave_type', v_type, 'note', p_note,
                            'pay_treatment', v_pay,
                            'shift_date', s.shift_date,
                            'start_time', s.start_time, 'end_time', s.end_time),
         auth.uid(), attendance_actor_name()
    from shifts s where s.id = any(p_shift_ids);

  return jsonb_build_object('ok', true, 'sessions', v_n, 'leave_type', v_type,
                            'leave_type_id', p_leave_type_id,
                            'code', v_code, 'paid', v_paid,
                            'pay_treatment', v_pay,
                            'days', v_days, 'dates', to_jsonb(v_dates));
end $$;

comment on function mark_sessions_as_leave(uuid[], uuid, text, text) is
  'Marks missed sessions as leave: a leave record per day carrying that '
  'day''s fraction of the rostered hours, the sessions set to on_leave, '
  'and their alerts closed. Refuses a session somebody checked in to. '
  'Refuses a marking that would overdraw an entitlement the office has '
  'entered. Unpaid leave must say whether the full day or half of it '
  'comes off the pay; paid leave must not say anything.';

-- REVOKE FROM PUBLIC TAKES IT FROM service_role TOO, which security
-- definer does not put back: that decides whose privileges the body runs
-- with, not who may call it.
revoke all on function mark_sessions_as_leave(uuid[], uuid, text, text) from public, anon;
grant execute on function mark_sessions_as_leave(uuid[], uuid, text, text)
  to authenticated, service_role;

notify pgrst, 'reload schema';

commit;


-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, BECAUSE THE EDITOR SHOWS THE LAST STATEMENT ONLY
-- ════════════════════════════════════════════════════════════════════════
select part, item, detail from (

  select 1 as ord, '' as sortkey, 'installed' as part, 'the new signature' as item,
         case when to_regprocedure(
                'public.mark_sessions_as_leave(uuid[],uuid,text,text)') is not null
              then 'yes' else 'MISSING' end as detail

  union all
  select 2, '', 'installed', 'the old three-argument one',
         case when to_regprocedure(
                'public.mark_sessions_as_leave(uuid[],uuid,text)') is null
              then 'gone, which is right: a phone calling with three arguments '
                || 'lands on the new one through its default, and there is one '
                || 'body rather than two'
              else 'STILL THERE. Two bodies now answer, and the old one knows '
                || 'nothing of entitlements or unpaid pay. Drop it.' end

  union all
  select 3, '', 'what it now refuses', 'overdrawing an entitlement',
         'Only where an entitlement row exists for that person, that leave type '
      || 'and that year. The office has entered '
      || (select count(*)::text from leave_entitlements
           where year = extract(year from current_date)::integer)
      || ' for ' || extract(year from current_date)::text
      || '. Where none is entered nothing is refused, because there is no '
      || 'allowance to measure against.'

  union all
  select 4, '', 'what it now requires', 'unpaid leave says how much',
         'These leave types are unpaid and will ask: '
      || coalesce((select string_agg(label, ', ' order by sort_order, label)
                     from leave_types
                    where coalesce(is_paid, true) = false
                      and coalesce(is_active, true)), 'none set up')
      || '.   Paid, and so never deducted: '
      || coalesce((select string_agg(label, ', ' order by sort_order, label)
                     from leave_types
                    where coalesce(is_paid, true)
                      and coalesce(is_active, true)), 'none set up')

  union all
  select 5, '', 'next', 'Where the reviewer does this',
         'Attendance → Alerts → open an alert → "This was leave…". The sessions '
      || 'for the rest of that day come up ticked; untick what they did work. '
      || 'Unpaid leave adds a full-day / half-day choice, and annual leave shows '
      || 'what is left before it is spent.'

) t order by ord, sortkey;
