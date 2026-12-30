-- ════════════════════════════════════════════════════════════════════════
--  The fins, grouped: nine cards become two products
-- ════════════════════════════════════════════════════════════════════════
--  Run AFTER supabase_product_variants.sql. Safe to re-run — the second
--  run finds nothing left to move and says so.
--
--  ⚠ THIS CHANGES THE CATALOGUE. Read this header before running it.
--
--  WHAT IT DOES, EXACTLY
--  Two groups, keyed on SKU because a SKU is stable and a name is not:
--
--    Active Swim Fins   SF2729-PURP  SF2729-TFGB  SF3032-YLOW
--                       SF3032-DBHP  SF3335-LBDB  SF3638
--    Elite Swim Fins    ESF3637-TCP  ESF3839-NGRN ESF4041-BBSB
--
--  For each group: the lowest-sorted member stays as the product and is
--  renamed to the base name; every member of the group — that one
--  included — becomes a variant carrying its own label, SKU, price and
--  photo; and the other product rows are removed.
--
--  THE LABEL IS WHAT THE SHELF ALREADY SAYS. "Active Swim Fins 27-29
--  (SALE)" becomes the variant "27-29 (SALE)". Nothing is invented and no
--  colour is guessed from a SKU suffix: PURP and TFGB are both 27-29 at
--  different prices, so the labels have to stay distinguishable, and the
--  words that distinguish them today are the ones already printed. Rename
--  them to say "27-29 · Purple" in the editor whenever you like.
--
--  NOTHING SOLD IS TOUCHED. An invoice line is plain text written at the
--  moment of the sale — "Active Swim Fins 27-29 · SKU: SF2729-TFGB" — and
--  never joined back to the catalogue. Every past receipt, invoice and
--  revenue figure reads exactly as it did before. That is also why
--  removing the absorbed rows is removing a shop-window card and not a
--  record: the record of selling them is on the invoices, where it
--  belongs, and the catalogue is only what is on the shelf now.
-- ════════════════════════════════════════════════════════════════════════

do $$
declare
  g         record;
  m         record;
  keeper    uuid;
  n         integer;
  groups    jsonb := jsonb_build_array(
    jsonb_build_object(
      'name',  'Active Swim Fins',
      'descr', 'Soft Swimming Fins',
      'price', 58,
      'skus',  jsonb_build_array('SF2729-PURP','SF2729-TFGB','SF3032-YLOW',
                                 'SF3032-DBHP','SF3335-LBDB','SF3638')),
    jsonb_build_object(
      'name',  'Elite Swim Fins',
      'descr', 'Elite Open Heel Swimming Fins',
      'price', 108,
      'skus',  jsonb_build_array('ESF3637-TCP','ESF3839-NGRN','ESF4041-BBSB'))
  );
begin
  for g in select * from jsonb_array_elements(groups) as t(j) loop

    -- Only products still standing on their own count as members. After a
    -- first run there are none, which is what makes this re-runnable.
    select count(*) into n
      from products p
     where p.sku in (select jsonb_array_elements_text(g.j->'skus'));
    if n = 0 then
      raise notice 'nothing left to group for %', g.j->>'name';
      continue;
    end if;

    select p.id into keeper
      from products p
     where p.sku in (select jsonb_array_elements_text(g.j->'skus'))
     order by p.sort_order nulls last, p.name
     limit 1;

    -- Every member becomes a variant, the keeper included. The label is
    -- the product's own name with the base stripped off the front; if
    -- that leaves nothing, the SKU stands in rather than an empty label,
    -- which the table refuses.
    for m in
      select p.id, p.name, p.sku, p.price, p.image_url, p.sort_order
        from products p
       where p.sku in (select jsonb_array_elements_text(g.j->'skus'))
       order by p.sort_order nulls last, p.name
    loop
      insert into product_variants (product_id, label, sku, price, image_url, sort_order)
      select keeper,
             coalesce(nullif(btrim(regexp_replace(m.name,
                        '^' || regexp_replace(g.j->>'name', '([.*+?^${}()|\[\]\\])', '\\\1', 'g'),
                        '', 'i')), ''), m.sku, m.name),
             m.sku,
             -- Only where it differs from what the product will carry.
             case when m.price is distinct from (g.j->>'price')::numeric
                  then m.price else null end,
             case when m.id = keeper then null else m.image_url end,
             coalesce(m.sort_order, 1)
       where not exists (select 1 from product_variants v
                          where v.product_id = keeper and v.sku is not distinct from m.sku);
    end loop;

    -- The keeper becomes the product the variants hang off.
    update products
       set name        = g.j->>'name',
           description = g.j->>'descr',
           price       = (g.j->>'price')::numeric,
           sku         = null          -- the SKU belongs to the variant now
     where id = keeper;

    -- And the rest are shop-window cards with nothing left to show.
    delete from products
     where sku in (select jsonb_array_elements_text(g.j->'skus'))
       and id <> keeper;

  end loop;
end $$;


-- ─── Confirm ────────────────────────────────────────────────────────────
--  ONE statement: the SQL editor shows the last one only. Every product,
--  with what it now comes in.
select p.sort_order,
       p.name,
       case when v.n = 0 then 'no choices — one item'
            else v.n::text || ' variant(s): ' || v.labels end as comes_in,
       coalesce('RM' || p.price::text, 'no price') as product_price
  from products p
  left join lateral (
    select count(*)::int as n,
           string_agg(x.label || coalesce(' RM' || x.price::text, ''), '  ·  '
                      order by x.sort_order, x.label) as labels
      from product_variants x where x.product_id = p.id
  ) v on true
 order by p.sort_order nulls last, p.name;
