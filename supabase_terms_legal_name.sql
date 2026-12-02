-- ════════════════════════════════════════════════════════════════════════
--  The Terms name the company exactly: STAR SWIM SDN. BHD.
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--
--  RUN IT AFTER supabase_terms_module.sql, AND AFTER ANY RE-RUN OF IT.
--
--  WHY IT IS A SEPARATE FILE
--  supabase_terms_module.sql seeds the default Terms with
--
--      insert into terms_defaults (id, body) values (true, $terms$ ... $terms$)
--      on conflict (id) do nothing;
--
--  and the "do nothing" is deliberate and right: the office edits this
--  document in the admin screen, and a migration that re-ran must not
--  overwrite what they wrote. The cost is that correcting a word in the
--  seeded text reaches nobody -- the row is already there, so the insert
--  is skipped, and the database copy is the one parents actually sign.
--
--  So this file does not re-seed anything. It corrects THE NAME, IN
--  PLACE, in whatever the row currently says, and leaves every other
--  word of it alone.
--
--  WHAT IS WRONG
--  The Terms are a legally binding contract and they named the company
--  "Star Swim Sdn Bhd". SSM holds STAR SWIM SDN. BHD. -- with the full
--  stops -- and an exact-match registry lookup fails without them. It
--  has failed on exactly that before: a Twilio profile was rejected
--  twice, once for the registration number and once for the name.
--
--  WHERE THE TEXT LIVES
--  Three places, all of them editable by the office, all of them part of
--  the document a parent signs:
--
--    terms_defaults.body                   the base document
--    branches.terms_content                a branch that replaces it
--    scheduler_lesson_types.terms_content  a programme's extra clauses
--
--  terms_for() glues them together, so a name left wrong in any one of
--  them is wrong on a signed agreement.
--
--  WHAT IT CHANGES
--  Three spellings, to the one the certificate prints:
--
--    Star Swim Sdn Bhd     ->  STAR SWIM SDN. BHD.
--    STAR SWIM SDN BHD     ->  STAR SWIM SDN. BHD.
--    Star Swim Sdn. Bhd.   ->  STAR SWIM SDN. BHD.
--
--  Nothing else is touched, and re-running finds nothing left to do:
--  none of the three needles occurs inside the replacement.
--
--  It creates no table, so supabase_rls_guard.sql is not needed with it.
--
--  The browser bundles were corrected in the same change, so after this
--  runs the two copies agree again. Which is the whole reason this table
--  exists: the comment on it records that the Terms used to live in two
--  browser bundles, drifted apart, and left parents signing a document
--  the office was not reading.
-- ════════════════════════════════════════════════════════════════════════


-- ─── 1. Correct it wherever the office keeps it ─────────────────────────
-- One function rather than three near-identical update statements, so
-- the list of spellings cannot be fixed in two places and missed in the
-- third.
create or replace function ss_legal_name(p_text text)
returns text
language sql immutable as $$
  select replace(replace(replace(coalesce(p_text, ''),
           'Star Swim Sdn Bhd',   'STAR SWIM SDN. BHD.'),
           'STAR SWIM SDN BHD',   'STAR SWIM SDN. BHD.'),
           'Star Swim Sdn. Bhd.', 'STAR SWIM SDN. BHD.');
$$;

comment on function ss_legal_name(text) is
  'Rewrites any near-miss spelling of the company name to the exact one '
  'SSM holds: STAR SWIM SDN. BHD., with the full stops. Idempotent -- '
  'none of the spellings it looks for occurs inside the answer.';

update terms_defaults
   set body = ss_legal_name(body)
 where body <> ss_legal_name(body);

update branches
   set terms_content = ss_legal_name(terms_content)
 where terms_content is not null
   and terms_content <> ss_legal_name(terms_content);

update scheduler_lesson_types
   set terms_content = ss_legal_name(terms_content)
 where terms_content is not null
   and terms_content <> ss_legal_name(terms_content);


-- ─── 2. Confirm ─────────────────────────────────────────────────────────
-- ONE statement. The Supabase SQL editor shows the result of the last
-- statement only.
select z.k as "#", z.thing, z.detail
  from (
  select 1 k, 'still spelled wrong anywhere' as thing,
         (select (count(*) filter (where body <> ss_legal_name(body)))::text
            from terms_defaults)
      || ' in the base document, '
      || (select (count(*) filter (where terms_content <> ss_legal_name(terms_content)))::text
            from branches where terms_content is not null)
      || ' branch, '
      || (select (count(*) filter (where terms_content <> ss_legal_name(terms_content)))::text
            from scheduler_lesson_types where terms_content is not null)
      || ' programme. Every one of these should read 0.' as detail
  union all
  select 2, 'documents now naming it exactly',
         (select (count(*) filter (where body like '%STAR SWIM SDN. BHD.%'))::text
            from terms_defaults)
      || ' of ' || (select count(*)::text from terms_defaults)
      || ' base, '
      || (select (count(*) filter (where terms_content like '%STAR SWIM SDN. BHD.%'))::text
            from branches where terms_content is not null)
      || ' of ' || (select count(*)::text from branches where terms_content is not null)
      || ' branch, '
      || (select (count(*) filter (where terms_content like '%STAR SWIM SDN. BHD.%'))::text
            from scheduler_lesson_types where terms_content is not null)
      || ' of ' || (select count(*)::text from scheduler_lesson_types where terms_content is not null)
      || ' programme. A branch or programme that never named the company '
      || 'at all reads 0 here, and that is correct, not a miss.'
  union all
  select 3, 'why not just re-run the terms file',
         'It seeds with "on conflict (id) do nothing", which protects '
      || 'what the office has written since. Re-running it would have '
      || 'changed nothing at all.'
  union all
  select 4, 'next',
         'Nothing. The browser bundles were corrected in the same change, '
      || 'so the signed copy and the shown copy agree again.'
  ) z
 order by z.k;
