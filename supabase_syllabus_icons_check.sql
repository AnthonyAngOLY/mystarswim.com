-- ════════════════════════════════════════════════════════════════════════
--  Which stage roundels will actually load, and which will not
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. It READS ONLY. It
--  creates nothing, changes nothing and may be run at any time.
--
--  WHY
--  THE COLUMNS ARE icon_path AND award_icon_path. The apps read them
--  under the JSON keys "icon" and "award_icon", and the first version
--  of this file was written from those keys -- so it installed, ran and
--  raised "column m.icon does not exist" on the one statement it has.
--  Named here because it is the fault this whole suite exists for and
--  it got as far as a file about icons.
--
--  A stage roundel that will not load used to draw a torn-page glyph
--  with its alt text beside it, which on a coach's phone read as the
--  word "Stage" and looked like a fault in the syllabus. The apps now
--  fall back to the lettered pill, so a missing file is quiet -- which
--  is right on the poolside and useless for working out why.
--
--  This is the other half: it says, for every stage in every syllabus,
--  where its artwork is meant to come from and whether that place
--  exists.
--
--  THE TWO PLACES ARTWORK CAN LIVE, and the rule the apps apply:
--
--    a value starting with "/"  -- a file shipped with the website, at
--                                 that path. /badges/ss-a-water-
--                                 discovery.png is one.
--    anything else              -- a key in the Storage bucket
--                                 "grading-icons", which is where an
--                                 icon uploaded in Settings goes.
--
--  So "ss-a-water-discovery.png" WITHOUT the leading slash is not the
--  same thing as "/badges/ss-a-water-discovery.png". The first is
--  looked for in the bucket, which is almost certainly not where it is,
--  and the file loads for nobody. That one missing character is the
--  commonest cause of this and it is invisible in the admin screen.
--
--  WHAT THIS FILE CANNOT DO
--  It cannot see the website's files or reach into Storage; nothing
--  running inside Postgres can. So for a site path it compares against
--  the list of files that WERE in the repository when this file was
--  written, which is the list below. A file added to /badges/ since
--  then will be reported as unknown and is not necessarily wrong --
--  check the repository before moving it.
-- ════════════════════════════════════════════════════════════════════════


-- ─── What is pointed where ──────────────────────────────────────────────
-- One statement. The Supabase editor shows the result of the last
-- statement only.
--
-- Read the "verdict" column. Anything that does not say "fine" is a
-- roundel nobody is seeing.
with shipped(f) as (values
    ('mas-1-starfish.png'),
    ('mas-2-sea-turtle.png'),
    ('mas-3-guppy.png'),
    ('mas-4-octopus.png'),
    ('mas-5-frog.png'),
    ('mas-6-swordfish.png'),
    ('mas-7-dolphin.png'),
    ('mas-badges-mark.png'),
    ('ms-competent-swimmer.png'),
    ('ms-novice-swimmer.png'),
    ('ms-self-rescue.png'),
    ('ss-1-water-acclimation.png'),
    ('ss-2-water-movement.png'),
    ('ss-3-water-stamina.png'),
    ('ss-4-stroke-introduction.png'),
    ('ss-5-stroke-development.png'),
    ('ss-6-stroke-mechanics.png'),
    ('ss-a-water-discovery.png'),
    ('ss-b-water-explorer.png'),
    ('star-swim-mark.png')
),
-- Both kinds of artwork a stage can carry: the roundel beside its name,
-- and the badge on a named award like Self Rescue. They are read by the
-- same rule and go wrong the same way, so they are checked together.
art as (
  select p.name as syllabus, m.level_no, coalesce(m.label, m.level_no::text) as stage,
         m.name as stage_name, 'roundel' as kind, m.icon_path as value
    from grading_milestones m join grading_programs p on p.id = m.program_id
  union all
  select p.name, m.level_no, coalesce(m.label, m.level_no::text), m.name,
         'award badge', m.award_icon_path
    from grading_milestones m join grading_programs p on p.id = m.program_id
   where m.award_icon_path is not null
)
select a.syllabus, a.stage, a.stage_name, a.kind,
       coalesce(a.value, '—') as value,
       case
         when a.value is null or btrim(a.value) = ''
           then 'fine — no artwork, so the lettered pill is drawn'
         when a.value like '/badges/%' and exists (
                select 1 from shipped s where '/badges/' || s.f = a.value)
           then 'fine — a file the website ships'
         when a.value like '/badges/%'
           then 'NOT IN /badges/ as of this file. Check the repository; if it '
             || 'is genuinely there this line is out of date, and if it is not, '
             || 'the name is wrong.'
         when a.value like '/%'
           then 'a website path outside /badges/. Open ' || a.value
             || ' in a browser: if it 404s, nobody sees this roundel.'
         when a.value like '%/%'
           then 'a Storage key with a slash in it. Allowed, but check the '
             || 'bucket really has that folder.'
         else 'looked for in the Storage bucket "grading-icons", NOT on the '
           || 'website. If this file is one of the ones shipped with the site, '
           || 'it needs a leading /badges/ — that one missing character is the '
           || 'commonest cause of a roundel nobody can see.'
       end as verdict
  from art a
 order by a.syllabus, a.level_no, a.kind;
