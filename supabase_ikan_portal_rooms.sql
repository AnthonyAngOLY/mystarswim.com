-- ════════════════════════════════════════════════════════════════════════
--  Ikan Do It! — the portal's six rooms, and what the database owes them
-- ════════════════════════════════════════════════════════════════════════
--  ⚠ THE **IKAN** PROJECT'S SQL EDITOR, not the academy one.
--
--  Run the whole file. Safe to re-run. It creates no table -- every one
--  of these already existed -- so there is nothing for
--  supabase_rls_guard.sql to pick up afterwards.
--
--  THE PORTAL IS SIX ROOMS NOW: My entry · Swimmers · Payment · Events ·
--  Announcements · Messages. Five of them were already fully served by
--  this schema. This file adds the three columns the other two need.
--
--  WHAT IS ADDED, AND WHY
--
--  ikan_announcements.kind — info, highlight or alert. The office
--    writes announcements in the portal and some of them are "the pool
--    opens at 7:30" while others are "Saturday's session is cancelled".
--    A parent scanning a list needs to see which is which before
--    reading a word of it. Three is the whole set on purpose: a palette
--    with eleven colours in it is one where nothing stands out.
--
--  ikan_announcements.pinned — the one that stays at the top however
--    many come after it. Parking, or the change of start time.
--
--  ikan_entries.result_ms and .stroke — the 50 m time, if a timing
--    system is ever set up, and what they swam. Milliseconds because
--    a time is arithmetic, not a string: 1:02.45 typed as text cannot
--    be sorted, compared or totalled, and somebody will want to.
--
--  WHAT IS DELIBERATELY NOT ADDED
--
--  Nothing to hold a heat, a lane or a running order: ikan_entries
--  already has heat_no, lane, result and program_item_id, and
--  ikan_program_items already has order_no. They have simply never been
--  filled in.
--
--  AND NOTHING NEW ABOUT WHO MAY SEE WHAT. The two policies that matter
--  here were already right, and they are the reason the portal can show
--  these rooms before there is anything in them:
--
--    ikan_announcements_read  ... using (published_at is not null)
--    ikan_program_read        ... using (locked_at is not null)
--
--  A draft announcement and an unlocked programme are invisible to a
--  parent — not greyed out in their browser, invisible. So "do not
--  promise what we do not have" is enforced in the database and not in
--  a screen, which is the only place it survives a stray call.
-- ════════════════════════════════════════════════════════════════════════

-- ─── 1. An announcement has a weight ────────────────────────────────────
alter table ikan_announcements
  add column if not exists kind text not null default 'info';

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'ikan_announcements_kind_ck') then
    alter table ikan_announcements
      add constraint ikan_announcements_kind_ck
      check (kind in ('info', 'highlight', 'alert'));
  end if;
end $$;

alter table ikan_announcements
  add column if not exists pinned boolean not null default false;
alter table ikan_announcements
  add column if not exists updated_at timestamptz not null default now();

comment on column ikan_announcements.kind is
  'info, highlight or alert. How loudly the portal draws it. Three and '
  'no more: a palette with eleven colours in it is one where nothing '
  'stands out.';
comment on column ikan_announcements.pinned is
  'Stays at the top however many come after it. Parking, or a change of '
  'start time.';

create index if not exists ikan_announcements_live
  on ikan_announcements (pinned desc, published_at desc)
  where published_at is not null;


-- ─── 2. A swim has a time and a stroke ──────────────────────────────────
--  Only the 50 m is timed, and only if a timing system is set up at all.
--  Null is the normal state and the portal says nothing when it is null
--  -- it does not print a dash, a zero or "pending", because each of
--  those reads as a promise that a number is coming.
alter table ikan_entries
  add column if not exists result_ms integer;
alter table ikan_entries
  add column if not exists stroke text;

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'ikan_entries_result_ms_ck') then
    alter table ikan_entries
      add constraint ikan_entries_result_ms_ck
      check (result_ms is null or result_ms > 0);
  end if;
end $$;

comment on column ikan_entries.result_ms is
  'Swim time in MILLISECONDS. A time is arithmetic, not a string: '
  '1:02.45 kept as text cannot be sorted, compared or totalled, and '
  'somebody will want to.';
comment on column ikan_entries.stroke is
  'What they actually swam. Free text on purpose -- a novice meet is '
  'where a child swims something nobody has a word for yet, and a check '
  'constraint would refuse it at the poolside with the queue waiting.';


-- ─── Confirm ────────────────────────────────────────────────────────────
--  ONE statement: the SQL editor shows the last one only.
select 1 as part, 'announcements' as what,
       (select count(*)::text from ikan_announcements) || ' written, '
       || (select count(*)::text from ikan_announcements where published_at is not null)
       || ' published' as reads
union all
select 2, 'how loud they may be',
       (select string_agg(c, ', ' order by c)
          from unnest(array['info','highlight','alert']) c)
union all
select 3, 'the programme',
       case when exists (select 1 from ikan_program_items where locked_at is not null)
            then (select count(*)::text || ' items locked and visible to parents'
                    from ikan_program_items where locked_at is not null)
            else 'nothing locked yet — the Events room says so rather than guessing'
       end
union all
select 4, 'times',
       (select count(*)::text from ikan_entries where result_ms is not null)
       || ' of ' || (select count(*)::text from ikan_entries)
       || ' entries have a time'
union all
select 5, 'what a parent may read',
       'announcements: published only · programme: locked only — both enforced by RLS'
order by part;
