-- ════════════════════════════════════════════════════════════════════════
--  Ikan Do It! — 300 is a scarcity line, not a bolt on the door
-- ════════════════════════════════════════════════════════════════════════
--  ⚠ THE **IKAN** PROJECT'S SQL EDITOR, not the academy one.
--
--  Run the whole file. Safe to re-run. Creates no table, so there is
--  nothing for supabase_rls_guard.sql to pick up afterwards.
--
--  WHAT WAS WRONG
--  `ikan_capacity_guard()` refused the 301st swimmer outright, and
--  ikan_public_info() reported `registration_open` as false the moment
--  ikan_places_left() hit zero. So the number on the poster -- "limited
--  to 300 swimmers" -- was wired up as an actual limit.
--
--  That is not what it is for. It is a scarcity line, there to make a
--  parent enter this week rather than the week after. A meet that fills
--  to 304 because four siblings came in together is a meet with 304
--  swimmers, not a fault. Anthony decides when entries stop, and he
--  decides it by looking at the pool and the programme, not by watching
--  a counter cross a round number on its own.
--
--  WHAT IT IS NOW
--  `ikan_settings.registration_open` is the switch, and it is the ONLY
--  thing that closes sign-ups. It already existed, defaulted to true,
--  and was read by the portal -- it simply had the counter ANDed onto
--  it. The office toggles it from the desk; this file is what makes the
--  toggle mean something.
--
--  `capacity` stays, untouched, at 300. It is what the tiles count
--  against and what the page says. Nothing refuses anything because of
--  it any more.
--
--  THE GATE STAYS IN THE DATABASE, and that part has not changed. A
--  switch read only by JavaScript is a switch a stale tab has not heard
--  about -- somebody with the add-a-swimmer screen already open taps
--  Add ten minutes after entries close and it goes through. The trigger
--  is what actually refuses it.
--
--  An admin is exempt, as before: closing sign-ups closes the public
--  door, and pool-side entry on the morning IS the office adding a
--  swimmer after it is shut.
--
--  entries_close, the DATE, is left exactly as it was. It is a real
--  deadline that was set and published, and it closes the door on its
--  own without anybody being awake at midnight.
-- ════════════════════════════════════════════════════════════════════════

-- ─── 1. The gate: the switch, not the counter ───────────────────────────
create or replace function ikan_capacity_guard() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  open_now boolean;
  closes   date;
begin
  -- The office may always add a swimmer. Pool-side entry is a thing
  -- that happens, and it happens after the public door is shut.
  if ikan_is_admin() then return new; end if;

  select s.registration_open, s.entries_close
    into open_now, closes
    from ikan_settings s where s.id;

  if not coalesce(open_now, true) then
    raise exception
      'Entries for this meet are closed. The 300 places have been taken.'
      using errcode = 'check_violation';
  end if;

  if closes is not null and current_date > closes then
    raise exception
      'Entries for this meet closed on %.', to_char(closes, 'DD Mon YYYY')
      using errcode = 'check_violation';
  end if;

  return new;
end $$;

drop trigger if exists ikan_capacity_guard_t on ikan_swimmers;
create trigger ikan_capacity_guard_t before insert on ikan_swimmers
  for each row execute function ikan_capacity_guard();


-- ─── 2. What the public page is told ────────────────────────────────────
--  The same function as the schema's, with one term gone from
--  registration_open: `and ikan_places_left() > 0`. places_left is still
--  reported, because the page may well want to say how few are left --
--  it just no longer decides anything.
create or replace function ikan_public_info() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'series_code',       s.series_code,
    'meet_name',         s.meet_name,
    'meet_date',         s.meet_date,
    'report_time',       s.report_time,
    'venue_name',        s.venue_name,
    'venue_note',        s.venue_note,
    'entries_close',     s.entries_close,
    'entry_fee_cents',   s.entry_fee_cents,
    'age_as_of',         s.age_as_of,
    'capacity',          s.capacity,
    'places_left',       ikan_places_left(),
    'registration_open', s.registration_open
                         and (s.entries_close is null or current_date <= s.entries_close),
    'contact_phone',     s.contact_phone,
    'events', (select jsonb_agg(jsonb_build_object(
                        'id', e.id,
                        'code', e.code, 'label', e.label,
                        'distance_m', e.distance_m, 'blurb', e.blurb)
                      order by e.sort_order)
                 from ikan_events e where e.is_active),
    'age_groups', (select jsonb_agg(jsonb_build_object(
                        'label', g.label, 'min_age', g.min_age, 'max_age', g.max_age)
                      order by g.sort_order)
                     from ikan_age_groups g where g.is_active))
  from ikan_settings s where s.id;
$$;

grant execute on function ikan_public_info() to anon, authenticated, service_role;


-- ─── Confirm ────────────────────────────────────────────────────────────
--  ONE statement: the SQL editor shows the last one only.
select 1 as part, 'switch' as what,
       case when (select registration_open from ikan_settings where id)
            then 'sign-ups are OPEN' else 'sign-ups are CLOSED' end as reads
union all
select 2, 'the number on the poster',
       (select capacity::text from ikan_settings where id)
       || ' · entered so far: ' || ikan_entered_count()::text
       || ' · this refuses nobody'
union all
select 3, 'entries close',
       coalesce((select to_char(entries_close, 'DD Mon YYYY') from ikan_settings where id),
                'no date set')
union all
select 4, 'what the public page reads',
       (ikan_public_info()->>'registration_open')
       || ' (places_left ' || (ikan_public_info()->>'places_left') || ')'
order by part;
