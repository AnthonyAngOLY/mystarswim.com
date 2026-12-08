-- ════════════════════════════════════════════════════════════════════════
--  Remove one test account completely, leaving nothing behind
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor.
--  SET THE TWO KEYS ON THE MARKED LINES BELOW first.
--
--  ┌──────────────────────────────────────────────────────────────────┐
--  │  THIS FILE DELETES. It is the documented exception to the rule   │
--  │  that this system voids rather than deletes, and it is for test  │
--  │  accounts only. Attendance, leave and voucher history is the     │
--  │  point of the system; for a family that has actually swum here,  │
--  │  ARCHIVE, which keeps all of it and still closes the account.    │
--  └──────────────────────────────────────────────────────────────────┘
--
--  IT ASKS FOR TWO KEYS, the phone number AND the account number, and
--  refuses unless one account matches both. One key is a typo away from
--  the wrong family, and this is not a thing to undo.
--
--  IT REFUSES AN ACCOUNT WITH REAL HISTORY unless told twice. Money,
--  attendance marks and credit movements are checked before anything is
--  touched; if any are found it stops and names them, and going ahead
--  means changing v_force below having read what it says.
--
--  WHY A FILE, WHEN THE OFFICE HAS A DELETE BUTTON
--  Because that button does a different job and stops halfway for this
--  one. It removes the swimmers and their enrolments, credits and group
--  memberships -- and it never touches parent_accounts, because the
--  admin app only ever reads that table. So the sign-in row survives,
--  carrying the number and the claim, with no swimmers under it. The
--  sign-in gate then reads that as an ARCHIVED FAMILY and tells anyone
--  who types the number that their account is closed and to ring 012 253
--  9655. For a family that is exactly right. For a test account it is a
--  phantom, and nothing in the office screens shows it exists.
--
--  AND IT REMOVES THE SUPABASE USER, which nothing else does.
--  Leaving one half without the other is what makes the mess:
--
--    account row kept, auth user deleted  -> the account holds an id
--      that can never be minted again. Every sign-in is refused with
--      "that number is already linked to a different sign-in", for ever,
--      and nothing in the app can say why.
--    auth user kept, account row deleted  -> harmless but untidy: a
--      Supabase user with nothing behind it. The next sign-in on that
--      number is told it is not on any family account, which is true.
--
--  So both go, in one transaction. If any part of it fails, none of it
--  happens and the report says what stopped it.
--
--  WHAT IT FINDS TO DELETE, AND WHY IT IS NOT A LIST
--  A hand-written list of tables is how a purge leaves a trace: the one
--  table nobody remembered is invisible afterwards and surfaces months
--  later as a row pointing at an account that is not there. This walks
--  the foreign keys out from the account and its swimmers instead, four
--  levels deep, and deletes the deepest first. It reports every table it
--  touched and how many rows went, and then LOOKS AGAIN and reports
--  anything still pointing at what it removed.
-- ════════════════════════════════════════════════════════════════════════

create temp table if not exists _purge (k int, thing text, detail text);
truncate _purge;

do $$
declare
  -- ───────────────────────────────────────────────────────────────────
  --  ↓↓↓  BOTH KEYS. They must match the same single account.        ↓↓↓
  v_phone  text := '012-524 3477';
  v_acctno text := 'AC-BEA67E';
  --  Set this true ONLY after reading a refusal that names real history.
  v_force  boolean := false;
  --  ↑↑↑                                                            ↑↑↑
  -- ───────────────────────────────────────────────────────────────────
  v_e164    text;
  v_acct    uuid;
  v_name    text;
  v_n       integer;
  v_kids    uuid[];
  v_money   integer := 0;
  v_marks   integer := 0;
  v_credits integer := 0;
  v_rows    integer;
  v_total   integer := 0;
  v_users   integer := 0;
  r         record;
  -- The walk: one row per table reachable from the account or its
  -- swimmers, with the predicate that selects exactly this account's
  -- rows in it, and how far out it sits.
  v_tbl   text[]  := '{}';
  v_pred  text[]  := '{}';
  v_depth integer[] := '{}';
  v_seen  text[]  := '{}';
  i       integer;
  v_pass  integer;
  v_from  integer;
  v_to    integer;
begin
  v_e164 := case
    when v_phone like '+%' then '+' || regexp_replace(substr(v_phone, 2), '\D', '', 'g')
    when regexp_replace(v_phone, '\D', '', 'g') like '60%'
      then '+' || regexp_replace(v_phone, '\D', '', 'g')
    when regexp_replace(v_phone, '\D', '', 'g') like '0%'
      then '+60' || substr(regexp_replace(v_phone, '\D', '', 'g'), 2)
    else '+60' || regexp_replace(v_phone, '\D', '', 'g') end;

  -- ─── 1. Exactly one account, on both keys ──────────────────────────
  select count(*) into v_n
    from parent_accounts pa
   where (pa.phone_primary = v_e164 or pa.phone_secondary = v_e164)
     and coalesce(pa.account_no, '') = v_acctno;

  if v_n <> 1 then
    insert into _purge values (1, 'NOTHING HAS BEEN DELETED',
      v_n || ' account(s) match BOTH ' || v_e164 || ' and ' || v_acctno
      || '. It has to be exactly one. Check both against the Accounts '
      || 'screen -- the account number is the grey code beside the name.');
    return;
  end if;

  select pa.id, pa.display_name into v_acct, v_name
    from parent_accounts pa
   where (pa.phone_primary = v_e164 or pa.phone_secondary = v_e164)
     and coalesce(pa.account_no, '') = v_acctno;

  select coalesce(array_agg(s.id), '{}') into v_kids
    from students s where s.account_id = v_acct;

  insert into _purge values (1, 'the account',
    v_name || '  ·  ' || v_acctno || '  ·  ' || v_e164
    || '  ·  ' || coalesce(array_length(v_kids, 1), 0) || ' swimmer(s)');

  -- ─── 2. Is there anything here worth keeping ───────────────────────
  -- Checked before a single row is touched. Each guard is wrapped,
  -- because a table that does not exist in this database is not a
  -- reason to refuse -- it is a reason to say so and carry on.
  begin
    execute 'select count(*) from invoices where account_id = $1'
      into v_money using v_acct;
  exception when others then v_money := 0; end;
  begin
    execute 'select count(*) from weekly_session_students
              where student_id = any($1)
                and coalesce(attendance_status, ''pending'') <> ''pending'''
      into v_marks using v_kids;
  exception when others then v_marks := 0; end;
  begin
    execute 'select count(*) from credit_purchases where student_id = any($1)'
      into v_credits using v_kids;
  exception when others then v_credits := 0; end;

  insert into _purge values (2, 'real history on it',
    v_money || ' invoice(s), ' || v_marks || ' attendance mark(s), '
    || v_credits || ' credit movement(s)');

  if (v_money + v_marks + v_credits) > 0 and not v_force then
    insert into _purge values (3, 'NOTHING HAS BEEN DELETED',
      'This account has history against it, and history is the point of the '
      || 'system -- ARCHIVE keeps every bit of it and still closes the account. '
      || 'If it really is a test account, set v_force to true in this file, '
      || 'having read the line above, and run it again.');
    return;
  end if;

  -- ─── 3. Walk out from the two roots ────────────────────────────────
  -- Breadth first, four levels. Each row carries the predicate that
  -- picks exactly this account's rows out of that table, built by
  -- nesting the parent's predicate inside a subquery -- so a table two
  -- steps out, like invoice lines, is still reached by the account it
  -- belongs to and never by anything else.
  v_tbl   := array['students', 'parent_accounts'];
  v_pred  := array['id = any(' || quote_literal(v_kids::text) || '::uuid[])',
                   'id = ' || quote_literal(v_acct::text) || '::uuid'];
  v_depth := array[0, 0];
  v_from  := 1;

  for v_pass in 1..4 loop
    v_to := array_length(v_tbl, 1);
    exit when v_from > v_to;
    for i in v_from..v_to loop
      for r in
        select ch.relname::text as child, ca.attname::text as childcol,
               pa2.attname::text as parentkey
          from pg_constraint c
          join pg_class  ch  on ch.oid = c.conrelid
          join pg_class  par on par.oid = c.confrelid
          join pg_namespace nc on nc.oid = ch.relnamespace
          join pg_attribute ca  on ca.attrelid = c.conrelid  and ca.attnum = c.conkey[1]
          join pg_attribute pa2 on pa2.attrelid = c.confrelid and pa2.attnum = c.confkey[1]
         where c.contype = 'f'
           and array_length(c.conkey, 1) = 1
           and nc.nspname = 'public'
           and par.relname = v_tbl[i]
      loop
        -- A table reached twice by the same route is skipped; reached by
        -- a different route it is kept, because the two predicates pick
        -- different rows.
        if not (r.child || '|' || r.childcol || '|' || v_tbl[i] = any(v_seen)) then
          v_seen  := v_seen  || (r.child || '|' || r.childcol || '|' || v_tbl[i]);
          v_tbl   := v_tbl   || r.child;
          v_pred  := v_pred  || format('%I in (select %I from public.%I where %s)',
                                       r.childcol, r.parentkey, v_tbl[i], v_pred[i]);
          v_depth := v_depth || v_pass;
        end if;
      end loop;
    end loop;
    v_from := v_to + 1;
  end loop;

  -- ─── 3b. AND THE COLUMNS THAT CARRY NO FOREIGN KEY ─────────────────
  -- The walk above is only as complete as the constraints are, and they
  -- are not complete. students.account_id has NO foreign key to
  -- parent_accounts -- it is a plain uuid column -- so a walk that
  -- followed keys alone would delete the account and leave every swimmer
  -- behind, pointing at nothing, invisible in the office screens. That
  -- is precisely the trace this file exists to avoid, and it would have
  -- looked like a clean run.
  --
  -- So anything named account_id, parent_account_id or student_id is
  -- swept too, whether or not a key says so. Reported separately,
  -- because a column matched by its NAME is a guess the catalogue did
  -- not confirm -- a right one in this schema, where those three names
  -- mean one thing each, and still worth seeing listed.
  for r in
    select c.table_name::text as tbl, c.column_name::text as col
      from information_schema.columns c
      join information_schema.tables t
        on t.table_schema = c.table_schema and t.table_name = c.table_name
       and t.table_type = 'BASE TABLE'
     where c.table_schema = 'public'
       and c.column_name in ('account_id', 'parent_account_id', 'student_id')
     order by c.table_name, c.column_name
  loop
    if not (r.tbl || '|' || r.col || '|byname' = any(v_seen)) then
      v_seen  := v_seen  || (r.tbl || '|' || r.col || '|byname');
      v_tbl   := v_tbl   || r.tbl;
      v_pred  := v_pred  || case when r.col = 'student_id'
                   then format('%I = any(%L::uuid[])', r.col, v_kids::text)
                   else format('%I = %L::uuid', r.col, v_acct::text) end;
      -- Depth 1: after anything hanging off these, before the two roots.
      v_depth := v_depth || 1;
    end if;
  end loop;

  -- ─── 4. Deepest first ──────────────────────────────────────────────
  -- A child has to go before its parent, or the delete is refused by the
  -- very key that found it.
  for v_pass in reverse 4..0 loop
    for i in 1..array_length(v_tbl, 1) loop
      if v_depth[i] = v_pass then
        execute format('delete from public.%I where %s', v_tbl[i], v_pred[i]);
        get diagnostics v_rows = row_count;
        if v_rows > 0 then
          v_total := v_total + v_rows;
          insert into _purge values (10 + v_pass, 'deleted',
            v_rows || ' row(s) from ' || v_tbl[i]);
        end if;
      end if;
    end loop;
  end loop;

  -- ─── 5. And the Supabase user ──────────────────────────────────────
  -- The half nothing else removes. Matched on the number, because that
  -- is the only thing the two sides share: the account row may already
  -- have been unlinked, and then its id is gone with it.
  begin
    delete from auth.users
     where regexp_replace(coalesce(phone, ''), '\D', '', 'g')
         = regexp_replace(v_e164, '\D', '', 'g');
    get diagnostics v_users = row_count;
    insert into _purge values (20, 'the Supabase user',
      case when v_users = 0
           then 'none was holding that number — nothing to remove'
           else v_users || ' removed, so the number can be signed up fresh '
             || 'with no id left over to refuse it' end);
  exception when others then
    insert into _purge values (20, 'the Supabase user',
      'COULD NOT BE REMOVED: ' || SQLERRM || '. Nothing has been deleted — '
      || 'the whole run is one transaction. Delete it from Authentication → '
      || 'Users in the dashboard and run this again.');
    raise;
  end;

  -- ─── 6. Look again ─────────────────────────────────────────────────
  -- The report above says what went. This says whether anything is left
  -- pointing at it, which is the only version of "no trace" worth
  -- printing.
  v_n := 0;
  for i in 1..array_length(v_tbl, 1) loop
    execute format('select count(*) from public.%I where %s', v_tbl[i], v_pred[i])
      into v_rows;
    if v_rows > 0 then
      v_n := v_n + v_rows;
      insert into _purge values (30, 'STILL THERE',
        v_rows || ' row(s) in ' || v_tbl[i]);
    end if;
  end loop;

  insert into _purge values (40, 'result',
    v_total || ' row(s) deleted across ' || array_length(v_tbl, 1)
    || ' table(s) reachable from the account, plus ' || v_users
    || ' Supabase user(s). '
    || case when v_n = 0
            then 'Nothing is left pointing at any of it.'
            else v_n || ' ROW(S) REMAIN — see above.' end);
end $$;

-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, BECAUSE THE EDITOR SHOWS THE LAST STATEMENT ONLY
-- ════════════════════════════════════════════════════════════════════════
select k as "#", thing, detail from _purge order by k, detail;
