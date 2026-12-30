-- ════════════════════════════════════════════════════════════════════════
--  Whose stock it is, and what kind of thing it is
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--
--  IT CREATES NO TABLE, so supabase_rls_guard.sql is not part of this
--  job. products already has row security on, with a read policy and a
--  write policy, and adding columns does not change either.
--
--  RUN IT BEFORE THE SCHEDULER BUILD THAT GOES WITH IT. The product
--  editor writes all three columns. Without them PostgREST refuses the
--  whole PATCH, so saving a product fails with a schema error and
--  nothing is kept -- which reads as the Save button being broken.
--
--
--  WHY A TYPE
--  Some of what is on the shelf is Star Swim's own stock. The rest is
--  SwimRev's, sold on their behalf for a margin. Those are different
--  things commercially -- one is a sale, the other is a commission --
--  and until now the catalogue could not tell them apart at all. A
--  SwimRev cap and a Star Swim cap sat side by side as the same kind of
--  row, and the only way to know which was which was to recognise the
--  SKU.
--
--  Two values and no more, because a third would be a different
--  arrangement and would want its own thinking. 'own' is the default, so
--  every one of the fourteen products already on the shelf keeps the
--  meaning it has today rather than being quietly reclassified by a
--  migration.
--
--  THE CONSIGNOR IS PART OF THE TYPE, not a loose note beside it. A row
--  that says "consignment" and does not say whose is a row nobody can
--  reconcile at the end of the month, and a row that says "own" and
--  carries a supplier name is a contradiction somebody will believe. The
--  check refuses both. It lives here and not in the screen, because a
--  rule that exists only in JavaScript is one a stray call skips.
--
--  WHY A CATEGORY
--  Fourteen products fit on one screen. Forty will not, and the range is
--  meant to grow. Category is free text on purpose: the office types
--  what it needs and the list grows from what is there, with no second
--  screen to maintain and no list of empty categories to tidy. The
--  editor offers what has already been used and matches case-insensitively
--  on save, so "fins", "Fins" and "FINS" land on one category rather than
--  three. If it ever earns a table of its own, what is typed here is
--  exactly what would seed it.
-- ════════════════════════════════════════════════════════════════════════


-- ─── 1. The columns ─────────────────────────────────────────────────────
alter table products
  add column if not exists supply_type text not null default 'own',
  add column if not exists consignor   text,
  add column if not exists category    text;

comment on column products.supply_type is
  '''own'' = Star Swim''s own stock. ''consignment'' = somebody else''s, sold '
  'on their behalf for a margin; consignor says whose.';
comment on column products.category is
  'Free text, normalised by the editor so one spelling wins. Empty means uncategorised.';


-- ─── 2. The two values, and nothing else ────────────────────────────────
alter table products drop constraint if exists products_supply_type_known;
alter table products add constraint products_supply_type_known
  check (supply_type in ('own','consignment'));


-- ─── 3. A consignment says whose, and own stock does not ────────────────
--  Dropped and re-added rather than created once, so re-running the file
--  cannot fail on a constraint that is already there.
alter table products drop constraint if exists products_consignor_matches_type;
alter table products add constraint products_consignor_matches_type
  check (
    (supply_type = 'consignment' and consignor is not null and btrim(consignor) <> '')
    or
    (supply_type = 'own' and consignor is null)
  );


-- ─── 4. Confirm ─────────────────────────────────────────────────────────
--  ONE statement: the SQL editor shows the last one only, so a block that
--  ends in three selects reports one of them and the other two are simply
--  not there.
select part, detail from (
  select 1 as n, 'columns' as part,
         string_agg(column_name, ', ' order by column_name) as detail
    from information_schema.columns
   where table_schema = 'public' and table_name = 'products'
     and column_name in ('supply_type','consignor','category')
  union all
  select 2, 'whose stock, by count',
         coalesce((select string_agg(x.t, '  ·  ' order by x.t) from (
            select case when supply_type = 'consignment'
                        then 'consignment (' || coalesce(consignor,'?') || '): '
                        else 'Star Swim''s own: ' end
                   || count(*)::text as t
              from products group by supply_type, consignor) x), 'no products')
  union all
  select 3, 'categories in use',
         coalesce((select string_agg(c.category || ' (' || c.n || ')', '  ·  '
                                     order by c.category)
                     from (select category, count(*)::text as n from products
                            where category is not null and btrim(category) <> ''
                            group by category) c),
                  'none yet — every product is uncategorised')
) q order by n;
