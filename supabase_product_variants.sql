-- ════════════════════════════════════════════════════════════════════════
--  A product, and the sizes and colours it comes in
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--
--  ⚠ IT CREATES A TABLE, so supabase_rls_guard.sql IS THE SECOND HALF OF
--  THIS JOB, not an optional extra. The anon key is printed in every page
--  we serve; a table created without row security is readable and
--  writable by anyone who views source. This file sets its own policies,
--  and the guard is what proves it.
--
--  RUN IT BEFORE THE SCHEDULER BUILD THAT GOES WITH IT, and after
--  supabase_product_type_and_category.sql.
--
--
--  WHY
--  "Active Swim Fins" is one product. The shelf holds it in six size and
--  colour combinations, and the catalogue had each of those as a separate
--  product — six cards, six photos, six descriptions, all saying the same
--  thing except for two numbers and a colour. Nine of the fourteen rows
--  in the catalogue were really two products.
--
--  VARIANTS ARE OPTIONAL, AND THAT IS THE WHOLE DESIGN. A product with no
--  variants behaves exactly as it does today: one card, one price, one
--  click to the cart. Goggles, a swim cap and a workshop place have
--  nothing to choose between, and making them carry an empty variant list
--  would be inventing work for the office. Only the things that genuinely
--  come in sizes get them.
--
--  PRICE AND PHOTO FALL BACK. A null price on a variant means the
--  product's price, and a null image means the product's photo. So the
--  ordinary case — six sizes, one price, one picture — is six short rows
--  rather than six copies of the same three fields. Where it differs it
--  says so: the purple 27-29 fins are RM35 and the teal ones RM58, which
--  is a real difference the shelf has today.
--
--  NOTHING ALREADY SOLD CAN BE DISTURBED BY THIS. An invoice line is
--  plain text — "Active Swim Fins 27-29 · SKU: SF2729-TFGB" — written at
--  the moment of the sale and never joined back to the catalogue. So
--  regrouping the catalogue cannot change a receipt, an invoice or a
--  figure in the revenue statement, which is why `on delete cascade`
--  below is safe: it takes the choices away with the product, not the
--  history of selling it.
--
--  This file creates the table and nothing else. It moves no existing
--  product into it: supabase_product_variants_backfill.sql does that, on
--  its own, so the regrouping can be read before it is run.
-- ════════════════════════════════════════════════════════════════════════


-- ─── 1. The table ───────────────────────────────────────────────────────
create table if not exists product_variants (
  id          uuid primary key default gen_random_uuid(),
  product_id  uuid not null references products(id) on delete cascade,
  -- What the person at the till is choosing between: "27-29 · Purple",
  -- "XL", "Left-handed". One field and not a size column plus a colour
  -- column, because the next product will vary by something neither of
  -- those names fits.
  label       text not null check (btrim(label) <> ''),
  sku         text,
  price       numeric,        -- null = the product's own price
  image_url   text,           -- null = the product's own photo
  sort_order  integer not null default 1,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now()
);

create index if not exists product_variants_product_idx
  on product_variants (product_id, sort_order);

comment on table product_variants is
  'The sizes and colours a product comes in. A product with no rows here has '
  'nothing to choose between and behaves as a single item.';
comment on column product_variants.price is
  'null means the product''s own price. Only set where this variant costs something else.';


-- ─── 2. Row security, mirroring products ────────────────────────────────
--  The same two policies products carries, for the same two reasons: the
--  shop screen reads it with a website login, and only the office writes.
alter table product_variants enable row level security;

drop policy if exists product_variants_read on product_variants;
create policy product_variants_read on product_variants
  for select to authenticated using (is_website_login());

drop policy if exists product_variants_write on product_variants;
create policy product_variants_write on product_variants
  for all to authenticated using (can_write_office()) with check (can_write_office());


-- ─── 3. Confirm ─────────────────────────────────────────────────────────
--  ONE statement: the SQL editor shows the last one only.
select part, detail from (
  select 1 as n, 'the table' as part,
         case when to_regclass('public.product_variants') is null then 'MISSING'
              else 'there, with ' || (select count(*)::text from product_variants)
                   || ' variant(s) on '
                   || (select count(distinct product_id)::text from product_variants)
                   || ' product(s)' end as detail
  union all
  select 2, 'row security',
         case when coalesce((select relrowsecurity from pg_class c
                               join pg_namespace ns on ns.oid = c.relnamespace
                              where c.relname = 'product_variants'
                                and ns.nspname = 'public'), false)
              then 'on, with ' || (select count(*)::text from pg_policy p
                                     join pg_class c on c.oid = p.polrelid
                                    where c.relname = 'product_variants') || ' policies'
              else 'OFF — the anon key in every page we serve can read and write this' end
  union all
  select 3, 'next',
         'run supabase_rls_guard.sql — it is the second half of this job — '
         || 'then supabase_product_variants_backfill.sql to group the fins'
) q order by n;
