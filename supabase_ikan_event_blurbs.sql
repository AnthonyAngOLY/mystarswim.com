-- ════════════════════════════════════════════════════════════════════════
--  The three events, described the way the pool is actually laid out
-- ════════════════════════════════════════════════════════════════════════
--  ⚠ THIS BELONGS TO THE **IKAN** SUPABASE PROJECT, not the academy one.
--  Every name in it starts ikan_. Run it in the Ikan Do It! project's SQL
--  editor. Safe to re-run.
--
--  WHY
--  Two faults, and the second one was on a poster.
--
--  THE 50 M IS NOT A TWO-LAP SWIM. It is swum in the 50 m pool, which makes
--  it one lap and no turn. The meet does not run on a single pool, and the
--  copy had been written as though it did — so a two-lap 50 went out on
--  the website, the infopack, the A4 poster and a Facebook card before
--  anybody caught it. For a novice meet the turn is the frightening part
--  of a 50, so saying there is one when there is not is not a detail.
--
--  THE BLURBS NEVER GOT THE WORDING CHANGE. The pages were changed from
--  "length" to "lap" on Anthony's instruction; these rows were not,
--  because the seed is the only thing that writes them and nobody runs a
--  seed again. So the public page said "lap" and the portal — which
--  renders ikan_events.blurb — said "length", about the same swim.
--
--  WHY A FILE OF ITS OWN. supabase_ikan_schema.sql seeds these rows with
--  `on conflict (code) do update`, so re-running the whole schema would
--  also fix them. Re-running a whole schema against a live meet database
--  three weeks before entries open is a much larger act than correcting
--  three sentences, and this is the smaller one. The seed is corrected
--  too, so a fresh install starts right.
--
--  It creates no table, so supabase_rls_guard.sql is not part of this job.
-- ════════════════════════════════════════════════════════════════════════

update ikan_events set blurb =
  'One lap, kicking, holding the kickboard handed out at the start. Any kick. No fins.'
 where code = 'kick';

update ikan_events set blurb =
  'One lap unassisted. Any stroke at all. No board and no equipment.'
 where code = 'swim';

update ikan_events set blurb =
  'One lap of the 50 m pool, from the block or the deck. One recognisable stroke, '
  'without stopping, and no turn.'
 where code = 'doit';


-- ─── Confirm ────────────────────────────────────────────────────────────
--  ONE statement: the SQL editor shows the last one only.
select label, distance_m, blurb,
       case
         when blurb ilike '%two lap%' or blurb ilike '%two length%'
              or blurb ilike '% lengths%'
           then 'WRONG — still describes more than one lap'
         when blurb is null or btrim(blurb) = '' then 'MISSING'
         else 'ok'
       end as state
  from ikan_events
 order by sort_order;
