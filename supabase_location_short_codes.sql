-- ════════════════════════════════════════════════════════════════════════
--  A short code for each pool, so the masterfile can print one
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run. It
--  adds ONE COLUMN to a table that already exists and creates nothing,
--  so supabase_rls_guard.sql is not needed with it — locations is
--  already locked.
--
--  WHY
--  The masterfile the office keeps by hand writes a venue as GT, KLABZ,
--  PATZ, SBIS, CENTRO. It has to: a month grid is one column pair per
--  instructor and there is no room for a pool whose name in the punch
--  records runs to a company name, a street and a postcode.
--
--  WHAT KEEPING THEM BY HAND COSTS
--  In the sheet as it stands, one venue is spelled five ways —
--  CENTRO, CENTRRO, "CENTRO " with a trailing space, CENTRO (PT), and
--  KLABZ turns up as KLAB, KLBZ and " KLABZ ". Each spelling is a
--  different venue to anything that counts them, and nobody can see it
--  by looking. Typing the code ONCE, here, against the location it
--  belongs to, ends that whole class of error: the grid prints what
--  this column says and nothing else.
--
--  WHAT IT DOES NOT CHANGE
--  Every other screen goes on showing the full name. The code is for
--  the grid and the grid only — a coach picking a pool from a list
--  should see where they are going, not an abbreviation.
--
--  NOTHING IS SEEDED. A guessed code is worse than none: it looks
--  deliberate, it will be wrong for at least one pool, and nobody will
--  know to check it. Until a location has a code the report prints its
--  full name, which is long but never wrong. The check block at the
--  foot names the ones still blank.
-- ════════════════════════════════════════════════════════════════════════

begin;

set local search_path = public, extensions;


-- ─── The column ─────────────────────────────────────────────────────────
alter table locations
  add column if not exists short_code text;

-- Up to eight characters, no spaces at either end, and not empty. Eight
-- because KLABZ is five and the longest in the book today is seven;
-- past that it stops being a code and the grid stops fitting.
alter table locations drop constraint if exists locations_short_code_shape;
alter table locations add constraint locations_short_code_shape
  check (short_code is null
         or (short_code = btrim(short_code)
             and length(short_code) between 1 and 8));

-- ONE CODE, ONE POOL. Without this the whole point is lost: two pools
-- sharing GT puts both their hours in one column and nobody can see
-- which. Only among locations still in use — a retired pool may keep
-- its code in its history without blocking the name being reused.
drop index if exists locations_short_code_key;
create unique index locations_short_code_key
  on locations (upper(short_code))
  where short_code is not null and is_active is not false;

comment on column locations.short_code is
  'What the masterfile grid prints for this pool: GT, KLABZ, PATZ. '
  'Every other screen shows the full name. Blank is fine — the grid '
  'falls back to the full name, which is long but never wrong.';

commit;


-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, BECAUSE THE EDITOR SHOWS THE LAST STATEMENT ONLY
-- ════════════════════════════════════════════════════════════════════════
select part, item, detail from (

  select 1 as ord, 'ready' as part, 'The column is in' as item,
         'locations.short_code exists, is unique among pools still in use, '
      || 'and is capped at eight characters.' as detail

  union all
  select 2, 'your pools', coalesce(l.short_code, '— no code yet —'),
         l.name
      || case when l.is_active is false then '  (retired)' else '' end
    from locations l

  union all
  select 3, 'next', 'Set the codes',
         case when (select count(*) from locations
                     where short_code is null and is_active is not false) = 0
              then 'Every pool in use already has one. Nothing to do.'
              else (select count(*)::text from locations
                     where short_code is null and is_active is not false)
                || ' pool(s) in use have no code. Set them in the admin app under '
                || 'Attendance → Locations → Edit. Until then the masterfile '
                || 'grid prints their full name, which is long but never wrong.'
         end

) t order by ord, item;
