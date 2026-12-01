-- ════════════════════════════════════════════════════════════════════════
--  The certificate register: issued, serialised, and then locked
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--
--  IT CREATES TWO TABLES, so run supabase_rls_guard.sql after it. That
--  is the second half of the job, not optional: row security is the
--  only thing between the anon key -- printed in every page we serve --
--  and this database. These two tables hold every child's name and the
--  family number beside it.
--
--  DEPLOY ORDER: this file FIRST, then the apps. The apps call functions
--  that do not exist until it runs.
--
--  WHAT IT IS FOR
--  Until now "a certificate was handed over" was one timestamp on
--  student_milestones. That answers whether, and nothing else: not which
--  piece of paper, not whose name is on it, not who signed it, not when
--  it was dated, and not whether the one in a family's hands and the one
--  in our records are the same document. A register answers those, and a
--  serial makes a particular sheet of paper referable over a phone.
--
--  THE SERIAL
--      2611-SSP0035
--      ││││ │││ └── running number for that syllabus, never reset
--      ││││ └────── the syllabus's short code
--      └─────────── year and month it was issued
--
--  Short enough to read off a sheet and say over a phone, which is the
--  whole job of it. It carries no name and no account number: the name
--  is printed on the face of the certificate, siblings share an
--  account, and the register resolves a serial to a child in one
--  lookup. A serial is a reference, not a record.
--
--  The running number is per SYLLABUS and is never reset, so the month
--  in front of it is when that particular sheet went out rather than a
--  counter that restarts. 2611-SSP0035 and 2612-SSP0036 are
--  consecutive.
--
--  ONCE ISSUED, THE LEVEL LOCKS
--  A coach cannot un-tick a task on a level whose certificate has gone
--  out. Not because the first coach was certainly right, but because the
--  certificate is in a child's hands and we are not going to ask for it
--  back; a ladder that silently retreats behind a certificate a family
--  is holding is worse than a tick somebody disagrees with.
--
--  The way out is not a loophole, it is a record: the office VOIDS the
--  certificate, which is written down with a reason, and the level
--  unlocks. Void, do not delete -- the serial stays spent and the row
--  stays readable, because "this certificate was withdrawn" is a thing
--  the register has to be able to say.
-- ════════════════════════════════════════════════════════════════════════


-- ─── Is what this file builds on actually here? ─────────────────────────
do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema='public' and table_name='grading_milestones'
                    and column_name='award_name') then
    raise exception 'grading_milestones has no award_name. Run supabase_grading_awards.sql first.';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema='public' and table_name='parent_accounts'
                    and column_name='account_no') then
    raise exception 'parent_accounts has no account_no, and the serial is built from it. Run supabase_account_numbers.sql first.';
  end if;
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                  where n.nspname='public' and p.proname='certificates_to_issue') then
    raise exception 'certificates_to_issue() does not exist. Run supabase_certificates_to_issue.sql first.';
  end if;
end $$;


-- ═══ 1. A short code per syllabus, for the serial ═══════════════════════
alter table grading_programs add column if not exists code text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname='grading_programs_code_ck') then
    alter table grading_programs add constraint grading_programs_code_ck
      check (code is null or code ~ '^[A-Z0-9]{2,6}$');
  end if;
end $$;

comment on column grading_programs.code is
  'Short code in a certificate serial, e.g. SSP. Upper case and digits '
  'only, 2 to 6 characters, because it is read aloud and typed into a '
  'search box.';

-- Seeded by name where we know it, derived from initials where we do
-- not. Only where it is null: a code that has been in a printed serial
-- can never change, so this must not overwrite one.
update grading_programs set code = 'SSP'
 where code is null and name ilike '%passport%';
update grading_programs set code = 'SSS'
 where code is null and (name ilike '%starter%' or name ilike '%discovery%');
update grading_programs set code = 'MAS'
 where code is null and name ilike '%MAS%';

do $$
declare r record; v_try text; v_n int;
begin
  for r in select id, name from grading_programs where code is null loop
    -- Initials of the first three words, padded from the name if that
    -- gives fewer than two letters.
    select upper(substring(regexp_replace(
             coalesce(string_agg(left(w, 1), '' order by i), ''), '[^A-Za-z0-9]', '', 'g'),
             1, 4))
      into v_try
      from (select w, i from regexp_split_to_table(r.name, '\s+')
             with ordinality as t(w, i) where i <= 3) x;
    if coalesce(length(v_try), 0) < 2 then
      v_try := upper(substring(regexp_replace(r.name, '[^A-Za-z0-9]', '', 'g'), 1, 4));
    end if;
    if coalesce(length(v_try), 0) < 2 then v_try := 'SYL'; end if;
    -- Collisions get a digit. Two syllabuses sharing a code would put
    -- two different ladders behind one running number.
    v_n := 1;
    while exists (select 1 from grading_programs where code = v_try) loop
      v_try := upper(substring(v_try, 1, 3)) || v_n::text;
      v_n := v_n + 1;
      exit when v_n > 9;
    end loop;
    update grading_programs set code = v_try where id = r.id;
  end loop;
end $$;


-- ═══ 2. Which artwork page, and where the writing goes on it ════════════
-- The page is in the repository as a PNG at 150 dpi, A4 landscape, taken
-- from the current Star Swim passport PDF. The positions are FRACTIONS
-- of the page, so the same numbers hold whatever size it is rendered or
-- printed at.
--
-- They were MEASURED off the artwork -- the ruled lines found by eroding
-- the page with a long horizontal kernel and reading back where the thin
-- runs are -- not eyeballed. A field nudged by eye lands differently on
-- screen and on paper, and nobody finds out until a hundred are printed.
--
--   y     the RULE's own line. The renderer sits the text just above it.
--   cx    where the text is centred, not where it starts: the rules are
--         a few pixels apart from page to page and centring absorbs that
--         where left-aligning would show it.
--
-- THE SERIAL SHARES THE DATE'S RULE. Its cx and y are the date's, and
-- the renderer lifts the date to make room and tucks the serial into
-- the gap just above the line.
--
-- It is not in the coloured footer band, where it started. White is
-- the only legible colour there and a monochrome laser has no white
-- toner, so on pre-printed stock the serial was simply not printed.
-- It is not out in the middle of the certificate either: that was
-- tried, and a number floating in the white read as something stamped
-- on the document rather than part of it.
alter table grading_milestones add column if not exists certificate_layout jsonb;
alter table grading_milestones add column if not exists award_certificate_layout jsonb;

comment on column grading_milestones.certificate_layout is
  'Which certificate artwork this stage prints on and where the name, '
  'examiner, date and serial sit on it, as fractions of the page.';

do $$
declare
  -- Pages 1-8: name on its own rule, Examiner and Date on two short
  -- rules of their own.
  v_stage jsonb := '{"name":{"cx":0.5006,"y":0.5222},
                     "examiner":{"cx":0.4242,"y":0.6728},
                     "date":{"cx":0.6155,"y":0.6728},
                     "serial":{"cx":0.6155,"y":0.6728}}';
  -- Pages 9-11: ONE long rule carries both Examiner and Date, with the
  -- labels under it at different places along it.
  v_award jsonb := '{"name":{"cx":0.5134,"y":0.5318},
                     "examiner":{"cx":0.4316,"y":0.6938},
                     "date":{"cx":0.6300,"y":0.6938},
                     "serial":{"cx":0.6300,"y":0.6938}}';
  v_sp uuid;
begin
  select id into v_sp from grading_programs
   where name ilike '%passport%' order by sort_order nulls last limit 1;

  -- Cleared first, so a re-run after a stage is renumbered does not
  -- leave a page pointing at the wrong ladder.
  update grading_milestones set certificate_layout = null, award_certificate_layout = null
   where certificate_layout is not null or award_certificate_layout is not null;

  -- The six Learn to Swim stages, by the label PRINTED on them. Matched
  -- on the label rather than level_no: A and B moved to their own
  -- syllabus and the numbers shifted, and the certificate still says 1.
  update grading_milestones m set certificate_layout =
    v_stage || jsonb_build_object('img', '/certs/lts-' || m.label || '-' ||
      case m.label when '1' then 'starfish' when '2' then 'crab'
                   when '3' then 'octopus'  when '4' then 'turtle'
                   when '5' then 'whale'    when '6' then 'ray' end || '.png')
   where m.label in ('1','2','3','4','5','6') and m.certificate;

  update grading_milestones m set certificate_layout =
    v_stage || '{"img":"/certs/ss-a-water-discovery.png"}'
   where m.label = 'A' and m.certificate;
  update grading_milestones m set certificate_layout =
    v_stage || '{"img":"/certs/ss-b-water-explorer.png"}'
   where m.label = 'B' and m.certificate;

  -- The three named awards, by the name on the badge.
  update grading_milestones m set award_certificate_layout =
    v_award || '{"img":"/certs/award-self-rescue.png"}'
   where m.award_name ilike '%self rescue%';
  update grading_milestones m set award_certificate_layout =
    v_award || '{"img":"/certs/award-novice-swimmer.png"}'
   where m.award_name ilike '%novice%';
  update grading_milestones m set award_certificate_layout =
    v_award || '{"img":"/certs/award-competent-swimmer.png"}'
   where m.award_name ilike '%competent%';
end $$;


-- ═══ 3. The running number ══════════════════════════════════════════════
-- A table rather than a sequence, because a sequence per syllabus means
-- creating and dropping sequences from application code, and because the
-- number has to be readable and settable by a person who is repairing
-- something at two in the morning.
create table if not exists certificate_serials (
  code    text primary key,
  next_no integer not null default 1 check (next_no > 0)
);
alter table certificate_serials enable row level security;

comment on table certificate_serials is
  'One running number per syllabus code. Never reset: a serial is a '
  'reference to a particular sheet of paper and reusing one makes two '
  'sheets answer to the same name. '
  'Locked with no policy, and closed by design: the only thing that may '
  'move this counter is next_certificate_serial(), which is SECURITY '
  'DEFINER. A select policy here would be a second door into the '
  'numbering that does not go through it.';


-- ═══ 4. The register itself ═════════════════════════════════════════════
create table if not exists certificates_issued (
  id            uuid primary key default gen_random_uuid(),
  serial        text not null unique,
  student_id    uuid not null references students(id) on delete restrict,
  milestone_id  uuid not null references grading_milestones(id) on delete restrict,
  kind          text not null check (kind in ('certificate','award')),

  -- WHAT WAS PRINTED, not what the record says today. A family may ask
  -- for a nickname, a name may be corrected afterwards, a stage may be
  -- renamed next year. The certificate in their hands says what it says,
  -- so the register keeps its own copy of every word that went on it.
  printed_name  text not null,
  examiner_name text not null,
  issued_on     date not null,
  title         text not null,
  program_name  text,
  program_code  text,
  level_label   text,

  issued_at     timestamptz not null default now(),
  issued_by     text,
  edited_at     timestamptz,
  edited_by     text,
  reprints      integer not null default 0,
  last_printed_at timestamptz,

  -- Void, do not delete. The serial stays spent and the row stays
  -- readable: "this certificate was withdrawn" is a thing the register
  -- has to be able to say, and a deleted row says nothing at all.
  void_at       timestamptz,
  void_by       text,
  void_reason   text
);
alter table certificates_issued enable row level security;

comment on table certificates_issued is
  'Every certificate that has actually gone out. A row lands here only '
  'when one is marked issued, and is voided rather than deleted. '
  'Locked with no policy, and closed by design: every way in is a '
  'SECURITY DEFINER function that asks can_write_office() first — '
  'certificates_register(), certificate_for_print(), issue_certificate(), '
  'edit_certificate(), void_certificate(). This table holds every '
  'child''s name beside their family''s account number, so a select '
  'policy would be a second door that does not ask.';

-- One LIVE certificate per piece of paper. A voided one does not block a
-- reissue, which is the whole point of voiding rather than deleting.
create unique index if not exists certificates_issued_one_live
  on certificates_issued (student_id, milestone_id, kind)
  where void_at is null;

create index if not exists certificates_issued_student_idx on certificates_issued (student_id);
create index if not exists certificates_issued_date_idx    on certificates_issued (issued_on desc);
create index if not exists certificates_issued_search_idx
  on certificates_issued (lower(printed_name), lower(examiner_name));


-- ═══ 5. Allocating a serial ═════════════════════════════════════════════
-- Atomic. Two coaches marking two certificates issued in the same second
-- must not both get 0035: the unique index would refuse the second and
-- the office would see a save fail for no reason they can act on.
-- p_account IS NO LONGER USED and is kept all the same. Removing a
-- parameter is the one change this repository does not make to a
-- function that is granted to a client role: an old caller resolves to
-- nothing and the error reads as "no such function" rather than as a
-- signature that moved. It costs a comment to leave it.
create or replace function next_certificate_serial(p_code text, p_account text default null)
returns text
language plpgsql security definer set search_path = public as $$
declare v_no integer; v_code text;
begin
  v_code := upper(regexp_replace(coalesce(nullif(btrim(p_code), ''), 'SYL'), '[^A-Z0-9]', '', 'gi'));
  v_code := left(v_code, 6);

  insert into certificate_serials (code, next_no) values (v_code, 1)
    on conflict (code) do nothing;
  update certificate_serials set next_no = next_no + 1
   where code = v_code
  returning next_no - 1 into v_no;

  return to_char(current_date, 'YYMM') || '-'
      || v_code || lpad(v_no::text, 4, '0');
end $$;

revoke all on function next_certificate_serial(text, text) from public, anon;
grant execute on function next_certificate_serial(text, text) to authenticated, service_role;


-- ═══ 6. What a certificate needs before it can be printed ═══════════════
-- Everything the template draws, for a certificate that has NOT been
-- issued yet: the artwork, the positions, the child's name, the date the
-- last task was ticked, and the coach the office would otherwise have to
-- remember.
--
-- The examiner falls back to whoever marked the FINAL task on that
-- level. Not the swimmer's current coach: the person who signs a
-- certificate should be the person who saw the thing being signed for,
-- and on a level finished in March by a coach who has since moved on,
-- today's coach is the wrong name.
create or replace function certificate_draft(
  p_student uuid, p_milestone uuid, p_kind text default 'certificate')
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_out jsonb; v_last record;
begin
  if p_kind not in ('certificate','award') then
    return jsonb_build_object('ok', false, 'error', 'Unknown kind of certificate.');
  end if;
  if not can_note_on_student(p_student) then
    return jsonb_build_object('ok', false, 'error', 'You are not rostered to this swimmer.');
  end if;

  -- The last tick on this level: its date is the date the child finished,
  -- and its coach is who saw them do it.
  select k.marked_at, k.marked_by_name into v_last
    from student_task_marks k
    join grading_tasks t on t.id = k.task_id
   where k.student_id = p_student and k.removed_at is null
     and t.milestone_id = p_milestone
   order by k.marked_at desc
   limit 1;

  select jsonb_build_object(
    'ok', true,
    'student_id', s.id,
    'milestone_id', m.id,
    'kind', p_kind,
    'printed_name', s.name,
    'account_no', pa.account_no,
    'title', case when p_kind = 'award' then m.award_name else m.name end,
    'program_name', g.name,
    'program_code', g.code,
    'level_label', m.label,
    'layout', case when p_kind = 'award' then m.award_certificate_layout
                   else m.certificate_layout end,
    -- The completion date, which is the date it is dated. The office can
    -- change it in the dialog; this is what it offers.
    'issued_on', coalesce(v_last.marked_at::date, sm.achieved_at::date, current_date),
    'examiner_name', coalesce(v_last.marked_by_name, ''),
    'earned', (sm.id is not null and sm.revoked_at is null),
    -- Already out? Then this is a reprint, not an issue.
    'issued', (select to_jsonb(ci) from certificates_issued ci
                where ci.student_id = s.id and ci.milestone_id = m.id
                  and ci.kind = p_kind and ci.void_at is null))
    into v_out
    from students s
    join grading_milestones m on m.id = p_milestone
    join grading_programs g on g.id = m.program_id
    left join parent_accounts pa on pa.id = s.account_id
    left join student_milestones sm on sm.student_id = s.id and sm.milestone_id = m.id
   where s.id = p_student;

  if v_out is null then
    return jsonb_build_object('ok', false, 'error', 'No such swimmer or level.');
  end if;
  if (v_out->>'earned') <> 'true' then
    return jsonb_build_object('ok', false,
      'error', 'This swimmer has not finished that level yet.');
  end if;
  if v_out->'layout' is null or v_out->'layout'->>'img' is null then
    return jsonb_build_object('ok', false,
      'error', 'No certificate artwork is set for that level. Run '
            || 'supabase_certificate_register.sql again, or set '
            || 'certificate_layout on the stage.');
  end if;
  return v_out;
end $$;

revoke all on function certificate_draft(uuid, uuid, text) from public, anon;
grant execute on function certificate_draft(uuid, uuid, text) to authenticated, service_role;


-- ═══ 7. Issuing it ══════════════════════════════════════════════════════
-- This is the moment the level locks, so it is also the moment the
-- register gets its row. One statement does both, or a crash between
-- them leaves a locked level with nothing on record saying why.
create or replace function issue_certificate(
  p_student uuid, p_milestone uuid, p_kind text default 'certificate',
  p_printed_name text default null, p_examiner text default null,
  p_issued_on date default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_d jsonb; v_serial text; v_row certificates_issued;
  v_name text; v_exam text; v_on date; v_by text;
begin
  v_d := certificate_draft(p_student, p_milestone, p_kind);
  if (v_d->>'ok') <> 'true' then return v_d; end if;
  if v_d->'issued' is not null and v_d->'issued' <> 'null'::jsonb then
    return jsonb_build_object('ok', false,
      'error', 'That certificate has already been issued as '
            || (v_d->'issued'->>'serial') || '. Reprint it from the register, '
            || 'or void it first.');
  end if;

  v_name := nullif(btrim(coalesce(p_printed_name, v_d->>'printed_name')), '');
  v_exam := nullif(btrim(coalesce(p_examiner, v_d->>'examiner_name')), '');
  v_on   := coalesce(p_issued_on, (v_d->>'issued_on')::date);
  v_by   := acting_person_name();

  if v_name is null then
    return jsonb_build_object('ok', false, 'error', 'A certificate needs a name on it.');
  end if;
  if v_exam is null then
    return jsonb_build_object('ok', false,
      'error', 'A certificate needs an examiner. Nobody ticked the last task on '
            || 'this level, so there is no name to fall back on — type one.');
  end if;

  v_serial := next_certificate_serial(v_d->>'program_code', v_d->>'account_no');

  insert into certificates_issued (
    serial, student_id, milestone_id, kind,
    printed_name, examiner_name, issued_on,
    title, program_name, program_code, level_label, issued_by)
  values (
    v_serial, p_student, p_milestone, p_kind,
    v_name, v_exam, v_on,
    v_d->>'title', v_d->>'program_name', v_d->>'program_code',
    v_d->>'level_label', v_by)
  returning * into v_row;

  -- The old single timestamp still moves, because the coaches' pad, the
  -- parent app and certificates_to_issue() all read it. The register is
  -- the record; that column is the flag three screens already watch.
  if p_kind = 'certificate' then
    update student_milestones
       set certificate_claimed_at = now(), certificate_claimed_by = v_by
     where student_id = p_student and milestone_id = p_milestone;
  else
    update student_milestones
       set award_claimed_at = now(), award_claimed_by = v_by
     where student_id = p_student and milestone_id = p_milestone;
  end if;

  return jsonb_build_object('ok', true, 'certificate', to_jsonb(v_row));
end $$;

revoke all on function issue_certificate(uuid, uuid, text, text, text, date) from public, anon;
grant execute on function issue_certificate(uuid, uuid, text, text, text, date) to authenticated, service_role;


-- ═══ 8. Correcting one, and withdrawing one ═════════════════════════════
-- A typo, or a family who would rather the certificate said the name
-- their child is actually called. Changing what was printed does NOT
-- change the serial: it is the same sheet of paper, reprinted.
create or replace function edit_certificate(
  p_id uuid, p_printed_name text default null, p_examiner text default null,
  p_issued_on date default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_row certificates_issued;
begin
  if not can_write_office() then
    return jsonb_build_object('ok', false, 'error', 'Not allowed.');
  end if;
  select * into v_row from certificates_issued where id = p_id;
  if v_row.id is null then
    return jsonb_build_object('ok', false, 'error', 'No such certificate.');
  end if;
  if v_row.void_at is not null then
    return jsonb_build_object('ok', false,
      'error', 'That certificate was withdrawn. Issue a new one instead.');
  end if;

  update certificates_issued
     set printed_name  = coalesce(nullif(btrim(p_printed_name), ''), printed_name),
         examiner_name = coalesce(nullif(btrim(p_examiner), ''), examiner_name),
         issued_on     = coalesce(p_issued_on, issued_on),
         edited_at     = now(),
         edited_by     = acting_person_name()
   where id = p_id
  returning * into v_row;

  return jsonb_build_object('ok', true, 'certificate', to_jsonb(v_row));
end $$;

revoke all on function edit_certificate(uuid, text, text, date) from public, anon;
grant execute on function edit_certificate(uuid, text, text, date) to authenticated, service_role;


-- Withdrawing one. The ONLY way a locked level unlocks, and it is
-- written down: who, when, and why.
create or replace function void_certificate(p_id uuid, p_reason text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_row certificates_issued; v_why text;
begin
  if not can_write_office() then
    return jsonb_build_object('ok', false, 'error', 'Not allowed.');
  end if;
  v_why := nullif(btrim(coalesce(p_reason, '')), '');
  if v_why is null then
    return jsonb_build_object('ok', false,
      'error', 'Say why this certificate is being withdrawn. It unlocks the level, '
            || 'and in a year the reason is the only thing that explains it.');
  end if;
  select * into v_row from certificates_issued where id = p_id;
  if v_row.id is null then
    return jsonb_build_object('ok', false, 'error', 'No such certificate.');
  end if;
  if v_row.void_at is not null then
    return jsonb_build_object('ok', true, 'already', true,
                              'certificate', to_jsonb(v_row));
  end if;

  update certificates_issued
     set void_at = now(), void_by = acting_person_name(), void_reason = v_why
   where id = p_id
  returning * into v_row;

  -- The flag the three screens watch goes back too, so the certificate
  -- reappears on the "to issue" list rather than vanishing from both
  -- places at once.
  if v_row.kind = 'certificate' then
    update student_milestones set certificate_claimed_at = null
     where student_id = v_row.student_id and milestone_id = v_row.milestone_id;
  else
    update student_milestones set award_claimed_at = null
     where student_id = v_row.student_id and milestone_id = v_row.milestone_id;
  end if;

  return jsonb_build_object('ok', true, 'certificate', to_jsonb(v_row));
end $$;

revoke all on function void_certificate(uuid, text) from public, anon;
grant execute on function void_certificate(uuid, text) to authenticated, service_role;


-- Counted when the template actually prints, so the register can say a
-- sheet has been run off four times.
create or replace function certificate_printed(p_id uuid)
returns jsonb
language sql security definer set search_path = public as $$
  update certificates_issued
     set reprints = reprints + 1, last_printed_at = now()
   where id = p_id and can_write_office()
  returning jsonb_build_object('ok', true, 'reprints', reprints);
$$;

revoke all on function certificate_printed(uuid) from public, anon;
grant execute on function certificate_printed(uuid) to authenticated, service_role;


-- ═══ 9. The register, searchable ════════════════════════════════════════
-- One search box over everything a person at the counter would have in
-- their head: a serial off the sheet, the child's name, the family's
-- name or number, the coach who signed it, or the level.
--
-- Punctuation is stripped from BOTH sides of the serial comparison. A
-- serial read off paper gets typed with the hyphens, without them, or
-- with spaces, and all three mean the same sheet.
create or replace function certificates_register(
  p_q text default null, p_limit integer default 200, p_include_void boolean default false)
returns table (
  id            uuid,
  serial        text,
  student_id    uuid,
  student_name  text,
  printed_name  text,
  account_name  text,
  account_no    text,
  title         text,
  kind          text,
  program_name  text,
  level_label   text,
  examiner_name text,
  issued_on     date,
  issued_at     timestamptz,
  issued_by     text,
  edited_at     timestamptz,
  edited_by     text,
  reprints      integer,
  last_printed_at timestamptz,
  void_at       timestamptz,
  void_by       text,
  void_reason   text
)
language sql stable security definer set search_path = public as $$
  with q as (
    select nullif(btrim(coalesce(p_q, '')), '') as raw,
           upper(regexp_replace(coalesce(p_q, ''), '[^A-Za-z0-9]', '', 'g')) as flat
  )
  select ci.id, ci.serial, ci.student_id, s.name::text, ci.printed_name,
         coalesce(pa.display_name, '—')::text, pa.account_no,
         ci.title, ci.kind, ci.program_name, ci.level_label,
         ci.examiner_name, ci.issued_on, ci.issued_at, ci.issued_by,
         ci.edited_at, ci.edited_by, ci.reprints, ci.last_printed_at,
         ci.void_at, ci.void_by, ci.void_reason
    from certificates_issued ci
    join students s on s.id = ci.student_id
    left join parent_accounts pa on pa.id = s.account_id
   cross join q
   where can_write_office()
     and (p_include_void or ci.void_at is null)
     and (q.raw is null
       or upper(regexp_replace(ci.serial, '[^A-Za-z0-9]', '', 'g')) like '%' || q.flat || '%'
       or s.name           ilike '%' || q.raw || '%'
       or ci.printed_name  ilike '%' || q.raw || '%'
       or ci.examiner_name ilike '%' || q.raw || '%'
       or ci.title         ilike '%' || q.raw || '%'
       or ci.program_name  ilike '%' || q.raw || '%'
       or coalesce(pa.display_name, '') ilike '%' || q.raw || '%'
       or upper(regexp_replace(coalesce(pa.account_no, ''), '[^A-Za-z0-9]', '', 'g'))
            like '%' || q.flat || '%')
   order by ci.issued_at desc
   limit greatest(1, least(coalesce(p_limit, 200), 1000));
$$;

revoke all on function certificates_register(text, integer, boolean) from public, anon;
grant execute on function certificates_register(text, integer, boolean) to authenticated, service_role;


-- Everything the template needs to redraw an already-issued one. The
-- words come from the REGISTER, not from the student record: a reprint
-- has to be the same document, down to a name that has since been
-- corrected somewhere else.
create or replace function certificate_for_print(p_id uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  select case when not can_write_office() then jsonb_build_object('ok', false, 'error', 'Not allowed.')
              when ci.id is null then jsonb_build_object('ok', false, 'error', 'No such certificate.')
              else jsonb_build_object(
                'ok', true,
                'certificate', to_jsonb(ci),
                'student_name', s.name,
                'account_no', pa.account_no,
                'layout', case when ci.kind = 'award' then m.award_certificate_layout
                               else m.certificate_layout end) end
    from certificates_issued ci
    join students s on s.id = ci.student_id
    join grading_milestones m on m.id = ci.milestone_id
    left join parent_accounts pa on pa.id = s.account_id
   where ci.id = p_id;
$$;

revoke all on function certificate_for_print(uuid) from public, anon;
grant execute on function certificate_for_print(uuid) to authenticated, service_role;


-- ═══ 10. The lock ═══════════════════════════════════════════════════════
-- Re-created whole. The ONLY difference from supabase_grading_marked_by
-- .sql is the refusal when p_on is false and a live certificate exists
-- for that level.
create or replace function mark_grading_task(
  p_student uuid, p_task uuid, p_on boolean, p_session uuid default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_me   uuid := attendance_my_crew_id();
  v_name text;
  v_ms   uuid;
  v_exists uuid;
  v_cert certificates_issued;
begin
  if not can_note_on_student(p_student) then
    return jsonb_build_object('ok', false,
      'error', 'You are not rostered to this swimmer.');
  end if;

  select t.milestone_id into v_ms from grading_tasks t where t.id = p_task and t.is_active;
  if v_ms is null then
    return jsonb_build_object('ok', false, 'error', 'That task is no longer on the syllabus.');
  end if;

  -- THE LOCK. Only on taking a tick AWAY: adding one to a level that is
  -- already certified is harmless and happens whenever a task is added
  -- to the syllabus afterwards.
  --
  -- It refuses everybody, the office included. The reason is not that
  -- the first coach was certainly right -- it is that the certificate is
  -- in a child's hands and we are not going to ask for it back. A ladder
  -- that retreats behind a certificate a family is holding is worse than
  -- a tick somebody disagrees with. The way out is to withdraw the
  -- certificate, which is a thing that gets written down.
  if not p_on then
    select * into v_cert from certificates_issued ci
     where ci.student_id = p_student and ci.milestone_id = v_ms
       and ci.void_at is null
     order by ci.issued_at limit 1;
    if v_cert.id is not null then
      return jsonb_build_object('ok', false, 'locked', true,
        'serial', v_cert.serial,
        'error', 'This level is signed off — certificate ' || v_cert.serial
              || ' was issued on ' || to_char(v_cert.issued_on, 'DD Mon YYYY')
              || ' to ' || v_cert.printed_name || '. A tick cannot be taken back '
              || 'while the family is holding the certificate. If it is genuinely '
              || 'wrong, the office withdraws the certificate first.');
    end if;
  end if;

  v_name := acting_person_name();

  select m.id into v_exists
    from student_task_marks m
   where m.student_id = p_student and m.task_id = p_task and m.removed_at is null;

  if p_on then
    if v_exists is not null then
      return jsonb_build_object('ok', true, 'already', true, 'task_id', p_task);
    end if;
    insert into student_task_marks (student_id, task_id, marked_by, marked_by_name, session_id)
    values (p_student, p_task, v_me, v_name, p_session);
  else
    if v_exists is null then
      return jsonb_build_object('ok', true, 'already', true, 'task_id', p_task);
    end if;
    update student_task_marks
       set removed_at = now(), removed_by = v_me, removed_by_name = v_name
     where id = v_exists;
  end if;

  return jsonb_build_object(
    'ok', true,
    'task_id', p_task,
    'by', v_name,
    'milestone_id', v_ms,
    'activated', exists (select 1 from student_milestones sm
                          where sm.student_id = p_student
                            and sm.milestone_id = v_ms
                            and sm.revoked_at is null),
    'milestone', (select m.name from grading_milestones m where m.id = v_ms),
    'level_no', (select m.level_no from grading_milestones m where m.id = v_ms),
    'certificate', (select m.certificate from grading_milestones m where m.id = v_ms));
end $$;

revoke all on function mark_grading_task(uuid, uuid, boolean, uuid) from public, anon;
grant execute on function mark_grading_task(uuid, uuid, boolean, uuid) to authenticated;


-- ═══ 11. The ladder says it is locked ═══════════════════════════════════
-- Re-created whole. Two NEW KEYS AT THE END of each milestone object --
-- `locked` and `serial` -- so a phone running last month's build ignores
-- what it has never heard of, and only because nothing before them
-- moved. A pad that cannot see the lock still cannot break it: the
-- refusal is in mark_grading_task, not in the screen.
create or replace function grading_ladder(p_student uuid, p_program uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce((
    select jsonb_agg(ms order by (ms->>'level_no')::int)
      from (
        select jsonb_build_object(
          'id', m.id, 'level_no', m.level_no, 'label', m.label, 'name', m.name,
          'formal_name', m.formal_name,
          'band', m.band,
          'description', m.description, 'icon', m.icon_path,
          'colour', m.colour,
          'certificate', m.certificate,
          'award', m.award_name,
          'award_icon', m.award_icon_path,
          'award_claimed_at', sm.award_claimed_at,
          'award_claimed_by', sm.award_claimed_by,
          'achieved_at', sm.achieved_at,
          'activated', (sm.id is not null and sm.revoked_at is null),
          'certificate_claimed_at', sm.certificate_claimed_at,
          'certificate_claimed_by', sm.certificate_claimed_by,
          'total', (select count(*) from grading_tasks t
                     where t.milestone_id = m.id and t.is_active),
          'done',  (select count(*) from grading_tasks t
                      join student_task_marks k on k.task_id = t.id
                                               and k.student_id = p_student
                                               and k.removed_at is null
                     where t.milestone_id = m.id and t.is_active),
          'tasks', coalesce((
            select jsonb_agg(jsonb_build_object(
                     'id', t.id, 'name', t.name, 'description', t.description,
                     'done', (k.id is not null),
                     'marked_at', k.marked_at,
                     'marked_by', k.marked_by_name,
                     'video', t.video_url)
                   order by t.sort_order, t.name)
              from grading_tasks t
              left join student_task_marks k
                     on k.task_id = t.id and k.student_id = p_student
                    and k.removed_at is null
             where t.milestone_id = m.id and t.is_active), '[]'::jsonb),
          -- NEW.
          --
          -- ONE SERIAL PER PIECE OF PAPER, not per level. Level 3 carries
          -- both its own stage certificate and the Self Rescue award;
          -- they are two sheets with two serials that go out on two
          -- days. A single `serial` here would put the award's number on
          -- the stage certificate's button the moment the second one was
          -- issued, and a coach reading it off the pad would quote the
          -- wrong sheet to the office.
          'locked', exists (select 1 from certificates_issued ci
                             where ci.student_id = p_student
                               and ci.milestone_id = m.id and ci.void_at is null),
          'serial', (select ci.serial from certificates_issued ci
                      where ci.student_id = p_student and ci.milestone_id = m.id
                        and ci.kind = 'certificate' and ci.void_at is null
                      order by ci.issued_at limit 1),
          'award_serial', (select ci.serial from certificates_issued ci
                            where ci.student_id = p_student and ci.milestone_id = m.id
                              and ci.kind = 'award' and ci.void_at is null
                            order by ci.issued_at limit 1)
        ) as ms
        from grading_milestones m
        left join student_milestones sm
               on sm.milestone_id = m.id and sm.student_id = p_student
       where m.program_id = p_program and m.is_active
      ) z), '[]'::jsonb);
$$;

revoke all on function grading_ladder(uuid, uuid) from public, anon;
grant execute on function grading_ladder(uuid, uuid) to authenticated, service_role;


notify pgrst, 'reload schema';


-- ═══ What is now in place ═══════════════════════════════════════════════
-- One statement. The Supabase editor shows the result of the last
-- statement only.
--
-- COUNTED FROM THE TABLES, NOT THROUGH THE GATED FUNCTIONS. The register
-- is office-only and the SQL editor carries no JWT, so counting through
-- certificates_register() would print an empty register whatever is in
-- it. That mistake has been made in this repository twice.
select z.k as "#", z.thing, z.detail
  from (
  select 0 k, 'who is running this' as thing,
         case when can_write_office()
              then 'the office — what you see here is what the screen will show'
              else 'NOT the office, which is normal in the SQL editor: it carries '
                || 'no JWT. The counts below read the tables directly and are '
                || 'still true.' end as detail
  union all
  select 1, 'row security on the two new tables',
         (select string_agg(c.relname || ' ' ||
                   case when not c.relrowsecurity then 'OPEN — FIX THIS'
                        when coalesce(obj_description(c.oid, 'pg_class'), '')
                               ilike '%closed by design%'
                        then 'locked, closed by design'
                        else 'LOCKED but not declared — the guard will call it '
                          || 'unfinished' end, ', ')
            from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname='public'
             and c.relname in ('certificates_issued','certificate_serials'))
      || '. No policy, deliberately: every way in is a SECURITY DEFINER function '
      || 'that asks can_write_office() first, and a select policy would be a '
      || 'second door that does not ask. Run supabase_rls_guard.sql and it will '
      || 'now read them as settled rather than outstanding.'
  union all
  select 2, 'syllabus codes, which go into every serial',
         coalesce((select string_agg(g.name || ' → ' || g.code, '  ·  ' order by g.sort_order, g.name)
                     from grading_programs g where g.code is not null), 'NONE — nothing was coded')
  union all
  select 3, 'stages with certificate artwork',
         (select count(*)::text from grading_milestones where certificate_layout is not null)
      || ' stage certificate(s) and '
      || (select count(*)::text from grading_milestones where award_certificate_layout is not null)
      || ' award(s) point at a page. Expect 8 and 3 on the Star Swim Passport.'
  union all
  select 4, 'stages that offer a certificate but have no artwork',
         coalesce((select string_agg(g.name || ' ' || coalesce(m.label, m.level_no::text)
                                  || ' ' || m.name, ', ' order by g.name, m.level_no)
                     from grading_milestones m
                     join grading_programs g on g.id = m.program_id
                    where m.is_active and m.certificate and m.certificate_layout is null),
                  'none — every certificate stage can be printed')
  union all
  select 5, 'certificates on the register',
         (select count(*)::text from certificates_issued where void_at is null)
      || ' live, '
      || (select count(*)::text from certificates_issued where void_at is not null)
      || ' withdrawn. On the day you run this both are 0: this file creates the '
      || 'register, it does not back-fill one.'
  union all
  select 6, 'the lock is in the database, not in the screen',
         case when (select p.prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='mark_grading_task')
                   like '%certificates_issued%'
              then 'mark_grading_task refuses to take a tick back off a certified level'
              else 'NOT INSTALLED — tell Claude' end
  union all
  select 7, 'next',
         'Run supabase_rls_guard.sql, then deploy the apps. The office then has '
      || 'Certificates → Register, and the printer opens from the "to issue" list.'
  ) z
 order by z.k;
