# Working notes for this repo

## Handing Anthony code to deploy

Anthony deploys by hand: Supabase Edge Functions through the dashboard
editor, SQL through the SQL editor. Two rules, both from him:

**Always the whole file. Never a patch.** No "find this line and change
it", no "paste this block after that one". Select all, paste, deploy.
Partial edits in a web editor are how a function ends up half-deployed
with nobody sure which half.

**Never "edit this line before you run it".** A file handed over is a
file that runs exactly as it stands. Anthony said so on 31 December,
after `supabase_ikan_make_admin.sql` asked him to change one `who` line
inside a `do $$ ... $$` block: he pasted that line on its own, and
Postgres answered `syntax error at or near "who"` — which reads like the
file being broken and is not. It cost two rounds on one promotion, and
the round before that had quietly promoted nobody, because the unedited
file found its own number already an admin and reported success.

So the values go **in** the file before it is handed over. Where a file
needs a number, a name or a date, Claude puts it there and links the
result. Where it needs several, it takes a list. The file's own header
says *run it exactly as it is* and *ask for a new copy rather than
editing this one*. `tests/sql.test.js` fails on a placeholder left in
one.

**Always a GitHub URL. Never an attached file.** Link the file on `main`
and let him use GitHub's "Copy raw file" button. The file cards truncate
— a 310-line Edge Function came back as 150 lines and Deno rejected it
with "Unexpected eof", which reads like a syntax error and is not one.

So the shape of a hand-off is:

> Redeploy `punch`:
> https://github.com/AnthonyAngOLY/mystarswim.com/blob/main/supabase/functions/punch/index.ts

Which means the change has to be **on `main` before you link it**. Ask
to merge first, then give the link.

Where order matters between a function deploy and a SQL run, say which
goes first and what breaks if they are swapped.

## Pushing

**Merges to `main` are pre-approved.** Anthony said so on 4 December:
"all further merges pre-approved." Do not stop and ask. This replaces
the older rule here, which was to ask first — that rule existed because
work had sat on a feature branch for a stretch, and asking turned out to
cause the same delay it was meant to prevent.

Netlify builds `main`; a push to the feature branch deploys nothing. So
finishing a piece of work means merging it, not leaving it on the branch
with a question attached.

What still gets said out loud, every time: **what to deploy by hand
afterwards, and in what order.** A merge publishes the website and the
browser bundles. It does not run SQL and it does not redeploy an Edge
Function — those are Anthony's, through the dashboard, and a merge that
goes quiet about them leaves half the change live.

Develop on `claude/mystarswim-onboarding-9ytsvz`.

## The admin bundle

`app.js` is JSX and is **not** what the browser loads. `app.compiled.js`
is, and it is committed. After editing `app.js`, rebuild:

```
node build.js app.js app.compiled.js
```

with Babel configured as `@babel/preset-react` `{useSpread:true}`,
`compact:false`, `comments:true`,
`generatorOpts:{jsescOption:{minimal:true}}`. Those settings reproduce
the existing file byte-for-byte; without `jsescOption.minimal` every
box-drawing comment escapes to `\uXXXX` and the diff explodes.

A clean rebuild shows only the lines you changed. If the diff is larger
than your edit, the Babel settings are wrong — fix them rather than
committing the noise.

## Closing a venue

A pool is water. A branch is its **tag** — CENTRO, SJKCBSB, PATZ — and
the tag is what the selector at the top of every page switches between.
They were two unconnected switches: hiding Centro Main Pool left CENTRO
in the selector, and archiving CENTRO left its pools feeding the weekly
grid, its programmes filling the type chips and its packages on the
enrolment form. The office read both as the switch not having worked.

**Archiving a branch is derived, not cascaded.** Nothing is written to
the rows that carry the tag. `liveInBranch()` is what `activePools()`,
`activeLessonTypes()` and `activePackages()` all go through, so a row
tagged to an archived branch is not live wherever it is read — under
"All" as well — and restoring the branch puts every one of them back
with no repair step and no second list of what went down on the way.

A row whose branch was **deleted** stays live. Deleting a branch unlinks
what it held, and its confirm says so; reading a dangling id as archived
would make deleting a branch quietly destroy its pools.

**Hiding a pool asks two questions.** `pools.hide_history` holds the
first. `true`, the default, is what hiding a pool has always done — the
classes go, back to the first one ever taught there. `false` keeps the
weeks that have **finished** browsable and nothing else. Weeks, not
days: the grid draws seven at a time, and a rule that cut the current
week in half would show Monday's retired class and not Thursday's. The
answer is editable afterwards from the pool's own row.

The second question is the tag, and it is asked only when this is the
branch's last open pool.

**Attendance is not touched, on purpose.** The pool's attendance
location is a separate row with its own geofence and its own shift
history, and Anthony retires those himself. The dialog says so, because
otherwise somebody assumes it did.

**The website could not be fixed from the app.**
`public_schedule_preview` is read with the anon key by the marketing
site, and it joined pools and branches only to print a branch name — so
closing Centro went on advertising this week's Centro classes to the
public. `supabase_venue_retirement.sql` adds both guards, and
`tests/sql.test.js` drives the sequence against real rows — open,
closed, archived, restored — because `coalesce(p.is_active, true)` and
`coalesce(p.is_active, false)` read the same at a glance.

The scheduler is published by a merge and that file is run by hand
afterwards, so there is always a window where the column is not there.
`missingColumn()` covers it: the venue closes anyway, and the only thing
lost is the answer the column defaults to.

## Dormant is a question the office asks, not a number we chose

"Dormant" used to be one constant: no payment for 50 days. Both halves
were wrong for the question actually being asked.

**The basis is the last invoice, not the last payment.** A family on a
package pays once and swims for ten weeks; by the old rule they went
dormant halfway through a term they had already paid for. What says
somebody has stopped coming is that nothing has been **billed** to them.

**The window is the office's to set**, from the toolbar on Active &
dormant: 1, 2, 3 or 4 months. The default is 2. The choice is kept in
`localStorage` under `ssb.dormantMonths.v1`, because it is how one person
likes to look at the list, not a fact about the academy — and the nav
badge listens on a `CustomEvent` so it never disagrees with the tile the
toolbar is sitting under.

**Credits are fixed at zero and are not offered.** A family with credits
in hand has not left; they have lessons owing to them. A threshold there
would only ever be a way to call somebody dormant who is still owed
something.

Months, not days: `monthsBack()` walks the calendar back, so February
does not quietly become a longer gap than March.

The figure Anthony sees moved when this landed — a different basis and a
different default — so the tile says what it is counting in words:
`0 credits and no invoice for 2 month(s)`.

## The shop: a product, its sizes, and whose stock it is

**An invoice line is plain text.** `confirmSale` writes
`"Active Swim Fins — 27-29 · SKU: SF2729-PURP"` at the moment of the sale
and never joins back to the catalogue. That one fact is what makes the
shop safe to restructure: regrouping, renaming or deleting a product
cannot change a receipt, an invoice or a revenue figure. It is also why
removing a product or a variant is removing a card from the shop window,
not deleting a record — the record is on the invoice, where it belongs.

**Type says whose stock it is.** `own` is Star Swim's; `consignment` is
somebody else's, sold on their behalf for a margin, and the row has to
say whose. The database refuses both half-answers — a consignment with no
consignor, and own stock carrying a supplier's name — because a rule that
lives only in the screen is one a stray call skips. The editor builds both
halves in one place, `supplyFields()`, and `tests/files.test.js` fails if
either save path stops going through it.

**Category is free text, on purpose.** The editor offers what is already
on the shelf and matches case-insensitively on save, so "fins", "Fins"
and "FINS" land on one category. No second screen, no list of empty
categories to tidy. If it ever earns a table, what is typed now is what
would seed it.

**Variants are optional, and that is the design.** A product with no
variants behaves exactly as it always did: one card, one price, one tap
to the cart. Goggles and a workshop place have nothing to choose between,
and giving them an empty list of choices would be inventing work. Only
things that genuinely come in sizes get them.

A variant leans on its product for anything it does not state: a null
price means the product's price, a null image means the product's photo.
So six sizes at one price are six short rows rather than six copies of
the same fields — and changing the product's price moves all of them,
which is the point. Where a size really does cost something else, it says
so: the purple 27-29 fins are RM35 and the teal ones RM58.

**The catalogue is filtered, never regrouped.** Its order is the one
Anthony dragged it into. Headings that regrouped the cards would throw
that away — drop a card into a group it does not belong to and the
reorder means nothing.

## The SQL is run, not read

`bash tests/run.sh sql` installs every migration in `tests/sql.test.js`'s
`FILES` list against a real Postgres and then calls what it created.
**Adding a file to that list is part of writing the file.** One not in it
is one still being checked by reading.

Reading let two faults through to the live database in an afternoon, and
neither is visible on the page:

`min(pa.id)` on a uuid column. There is no `min(uuid)`, and plpgsql
resolves function names when the body *runs* — so the file installed
cleanly, the confirm block reported success, and the first parent to ask
for a code got "we could not check that just now".

`revoke all ... from public` on a gate function, which also takes it from
`service_role` — the role the Edge Functions run as. `SECURITY DEFINER`
does not cover this: it decides whose privileges the body runs *with*,
not who may call it.

Each file is probed **the moment it installs**, before any later file can
redefine what it created. The first version of this suite probed only at
the end and caught neither fault, because a later migration re-creates
`parent_signin_check` and papered over both.

Without a local Postgres the suite skips itself and says so. A machine
without one is not a broken checkout.

## One result per file

The Supabase SQL editor shows the result of the **last statement only**.
A file that ends in three `select`s reports one of them, and the other
two are simply not there — which reads as the file having done less than
it did.

So a confirm block is one statement. Stack the parts with `union all`,
or put them in a single query with a column saying which part each row
belongs to, as `supabase_migration_check.sql` does.

This has gone wrong twice: the migration check reported only its
row-security list for two runs, hiding the file list that was the whole
point, and the training opening balance reported only its closing check.
Both times the output looked like a smaller answer rather than a partial
one.

## After any file that creates a table

Row security is the only thing between the anon key — which is printed
in every page we serve — and this database. A table created without it
is readable and writable by anyone who views source. `roster_weeks` sat
like that for a week.

So: whenever a file creates a table, hand over
`supabase_rls_guard.sql` with it and say it is the second half of the
job, not optional. Its last query names anything open, anything locked
with no policy, and gives the statement to fix it.

`supabase_rls_guard.sql` also tries to install an event trigger that
locks new tables on creation. Where the project allows it that makes
forgetting impossible; where it does not, the file says so and the check
is the control.

## Database functions are a published contract

An installed PWA runs whatever build it last cached, for as long as
nobody refreshes it. `mark_attendance` went from two arguments to three
and survived only because the third had a default.

So: never remove or reorder a parameter on a function a phone calls, and
never change what it returns in a way an old build cannot read. Add, with
a default. When that is genuinely impossible, ship the new client, then
raise the floor with `require_client_build`, and say in the hand-off that
the two go in that order — raising it first locks out every phone.

`BUILD` in `attendance/app.js` and `attendance/sw.js` must match. A test
asserts it.

## Records

Void, do not delete. Attendance, leave and voucher history is the point
of the system. The one documented exception is the test-data purge
script, which says so in its own header.

A syllabus is the near miss. `delete_grading_program` exists and it
really does delete — but it refuses the moment any swimmer has a tick
or a certificate against it, and says to turn it off instead. Deleting
is for the ladder that was typed in, looked wrong, and was never
taught. The refusal lives in the database, not in the admin screen,
because a confirmation that only exists in JavaScript is one a stray
call skips.

## An archived family is told the account is closed

Both sign-in gates used to answer an archived family exactly as they
answer a stranger — "we do not have that number on file", and on the
password screen "that number and password do not match" — so that nobody
could learn which numbers are ours by trying them one at a time. Both
files said so in as many words.

**That was reversed, on purpose, and it is not to be reversed back
without a reason better than the one it replaced.** The silence bought
very little: a *current* customer was always tellable apart, because
they get a code and a stranger does not, so all it hid was whether a
number *used* to be a customer. What it cost was a family we closed in
March being told in September that we have never heard of a number we
have had for two years — which nobody reads as "archived". They read it
as the app being broken, and most of them never ring.

Both paths now say the account is closed and give **012 253 9655**, the
class-enquiries line, which is the one that can actually un-archive
somebody. A stranger's answer is unchanged, and `known` stays `false`,
so the app still cannot advance to the code screen.

`supabase_parent_archived_message.sql`, and the reasoning is in its
header at length. `staff-guide.html` and `welcome.html` teach the new
message; `tests/guides.test.js` fails if either goes back to teaching
the old rule.

## The passport is the file Anthony last uploaded. Nothing else is.

Currently **`STAR_SWIM_PASSPORT_SYLLABUS.pdf`** (30 November 2026).
Before that it was `Star_Swim_Passport_System.pdf`, which has been
deleted. That one file is the syllabus, the stage artwork, the
stickers, the progression chart and every certificate. When he says
"the passport", "the chart" or "the certs", he means it and only it.

**The newest upload wins, always — and the name is not the rule.** It
has already changed once. Go by upload time and by what the file
contains, not by matching a filename, or a re-upload under a new name
reads as a second document to reconcile against the first. There is no
merging and no "the old one said".

**Delete the older copies** rather than leaving them to be picked up by
mistake. He has said this each time he re-uploads.

**Never design a replacement.** The artwork exists, it is finished, and
it is print-ready. A certificate or a badge invented in HTML because it
was quicker to draw than to look up is wasted work and wrong.

### Every syllabus question goes to the PDF. Always.

Any task that touches the syllabus — wording, levels, tasks, distances,
certificates, charts, flyers, poolside tools, a sentence in an app —
resolves against **`STAR_SWIM_PASSPORT_SYLLABUS.pdf`** and nothing else.
Open it. Render the page. Read it.

**If it is not in the container, ask for it.** A fresh session does not
carry uploads. The right move is to say so and ask Anthony to re-send
it. The wrong move, and the one that has already cost an afternoon, is
to find something in the repository that looks authoritative and use
that instead.

**A `supabase_*.sql` file is history, not state.** It records one change
made on one day. The seed, `supabase_swim_passport_syllabus.sql`, is the
*oldest* statement about every level and it still carries pre-alignment
distances — 10 metres where the book says 15. It is not wrong; it is
simply over. `supabase_swim_passport_wording.sql` is what corrected it.
Grepping the repo for a level name and taking the first list that comes
back is how a set of A2 poolside cards got printed with four wrong
distances on level 3.

Where the live database is the question, `tests/sql.test.js` already
asserts fourteen specific tasks against the book on every run. That is
the check. Do not invent a query to re-prove it and hand it to Anthony
to run.

### Levels are numbered. Tasks are not — except on teaching tools.

The number belongs to the level: A, B, 1 to 6. The tasks beneath it are
an unnumbered list, and nothing in the coach app or the parent app shows
a task number — `sort_order` is print order, not something anybody
reads. So in the repo, in a commit message, in a hand-off: **"the second
task on level 3"**, never "task 2".

**On a teaching tool, numbering is fine and Anthony has said so.** A
poolside card, a flip chart, a worksheet — "Task 1", "Task 2", "3 of 8"
— because a coach calling across a pool needs something to call. Use it
where it helps. Just never let it leak back into the database, the apps,
or the way a level's contents are described.

### Settled is settled. Do not manufacture outstanding items.

A decision Anthony has made is closed. It does not come back as a
"finding", an "open item", a "flag" or a line in a summary table,
however carefully worded. Re-reporting a closed matter is not
diligence — it reads as the work being unfinished when it is not, and
it buries the two or three things that genuinely are open.

Before writing that something is outstanding, three questions:

1. **Has it been decided?** If Anthony has ruled, it is finished. See
   Water Explorer above — raised three times after it was settled.
2. **Did I check, or did I infer?** A difference between two files is
   not a defect until the authoritative one has been read. Two of the
   "discrepancies" reported in one afternoon were between a stale seed
   and the printed book, and the book had won months earlier.
3. **Is the control already there?** A test, a constraint or a migration
   that enforces it means there is nothing to report. Look first.

What *does* belong in a hand-off: something broken right now, something
Anthony must run or decide, and a question that blocks the next step.
Nothing else.

### If the art looks wrong, measure the file before blaming the art

The 28 November upload drew the background's stripes and dots *over*
the dolphin, with a faint rectangle around him. It was not a drawing
mistake. That PDF had been written with **transparency flattening** on:
page 1 alone held **526 JPEG tiles at 150 ppi**, and the whole 16-page
file contained not one `/SMask`, `/Group /Transparency` or `/BM`. 150
ppi is the gradient-and-mesh resolution of Illustrator's Medium
Resolution flattener preset — a fingerprint. The rectangle was an
atomic-region seam; the wash over the dolphin was a blend that had been
isolated in the `.ai` and lost its isolation when flattened.

The 30 November upload is the same art exported unflattened: 2 images
on page 1 instead of 526, 300 soft masks, 1188 transparency groups,
7.2 MB instead of 21.9 MB, and the dolphin renders clean at 600 dpi.

So the check, when a page looks wrong:

```
pdfimages -list -f 1 -l 1 <file> | wc -l      # hundreds = flattened
grep -c /SMask <file>                          # zero = flattened
```

And the fix is always in Illustrator, never in the PDF — flattening
cannot be undone. Save As → Adobe PDF, Compatibility **Acrobat 5 (PDF
1.4)** or higher. `PDF/X-1a:2001` and `Acrobat 4 (PDF 1.3)` force
flattening and grey the option out.

### Water Explorer. Settled.

Stage B is **Water Explorer**. The certificates say it, the database
says it, the stickers say it, `tests/sql.test.js` fails if a level is
ever named "Water Exploration", and `supabase_swim_passport_split.sql`
renames it away if one turns up.

The progression chart prints "Water Exploration" in one place. That is
the exception, not the rule, and Anthony has ruled on it: Explorer is
correct and the chart's wording is a known blemish on one page of
artwork. It is **not an open question, not a discrepancy, and not a
finding.** Do not raise it, do not list it as outstanding, and do not
offer to reconcile it. It has been raised once too often already.

### NO MORE KURENANG

The passport, the stickers and the certificates were originally another
academy's — **KuRenang Swimming Academy**, koala mascot, "KuRenang
Awards" roundel. Every one of those has been redrawn for Star Swim and
is in the passport file named above.

Nothing KuRenang-branded is a reference for anything, ever. Not for a
layout, not for wording, not for a page order, not "to see what the old
one did". The files it came in on have been deleted on his instruction.
If a KuRenang-branded file turns up again, it is superseded by
definition; say so and use the passport.

`tests/files.test.js` asserts no committed sticker names the old
academy. Read what it actually checks before trusting it: it searches
the file's bytes for the string, which catches a name left in metadata
and **cannot** catch a logo that is only pixels. The real control is
this rule.

### What is on which page

16 pages, A4 landscape, so a page can be pulled without reading the
whole file:

| Page | What |
|---|---|
| 1–6 | Learn to Swim stage certificates: 1 Starfish · 2 Crab · 3 Octopus · 4 Turtle · 5 Whale · 6 Ray |
| 7 | Water Discovery — stage **A** |
| 8 | Water Explorer — stage **B** |
| 9 | Level 3 milestone — Basic Survival and Self Rescue |
| 10 | Level 4 milestone — Novice Swimmer |
| 11 | Completion — Competent Swimmer |
| 13 | The sticker sheet: every stage roundel and the three award badges |
| 14 | The progression chart (the back page) |
| 15–16 | The passport itself, cover and inside spread |

Every stage certificate is the same layout: the stage's own colour, its
character, the big stage mark (`2`, `B`), *Congratulations! This
certificate is awarded to* over a ruled name line, **Examiner** and
**Date** lines, the Star Swim Awards roundel top right, the StarSwim
wordmark bottom right, and along the foot the strip
`A B L1 L2 L3 L4 L5 L6 COMPLETION` with a small triangle under the one
this certificate is for.

Most of the text is converted to outlines, so `pdftotext` returns
nothing for several pages. Render with `pdftoppm` and look.

## It is called Syllabus to everyone outside this repository

Parents, coaches and the office see **Syllabus**. The word "grading"
was ours, and no parent reading "grading programme" knew it meant the
book in their child's bag.

The database keeps its names anyway — `grading_programs`,
`student_grading`, `my_roster_grading`, `mark_grading_task`. They are a
published contract, an installed PWA calls them by name, and renaming
them buys nothing a label does not. So the rule is: **rename the
labels, never the functions.**

### Moving a swimmer between syllabuses

Point the lesson type somewhere else and nothing is lost. The parent
app shows the current ladder and then, below it, the one they came off
— collapsed, with every tick still against the stage it was made on.

That list is built from **real progress**, not from a stored "they
switched" flag: a syllabus is "previous" when the swimmer has ticks or
stages on it and it is not the current one. Which is why reinstating
the old one needs nothing undone — it becomes current, so it leaves the
list, so the remark goes — and why a syllabus somebody pointed at by
mistake and never ticked never appears at all.

## Ikan Do It! — the meet, and where its exclamation mark goes

The meet is **Ikan Do It!** It was *Ikan! Swim* until 26 December, and
the change was about sound, not spelling: a bang in the middle of a
phrase stops the reader dead on the first word — "Ikan!!! Swim" — and
then makes them start again. It does not roll.

So the rule, everywhere: **the exclamation mark ends the phrase or it
is not there.**

| | |
|---|---|
| The meet | **Ikan Do It!** |
| The series | Perak Novice Swim Series |
| The three events | **Ikan Kick!** (25 m kick) · **Ikan Swim!** (25 m) · **Ikan Race!** (50 m) |
| The tagline | **Sure Can.** — capital C, full stop, exactly so |
| The roll line | I can kick. I can swim. I can race. |
| Where it lives | `ikan.mystarswim.com`, its own Supabase project, `ikan/` in this repo |

`tests/ikan.test.js` fails if any line of the page puts "Ikan!" in
front of more words on the same line, which is the shape that was
rejected. It also fails if the three event names are missing from the
page text.

**The tagline is Sure Can., and the office chose it.** Anthony ran a
survey rather than taking a recommendation, and it beat *Can or not?*,
*Confirm can.* and *Slow slow can.* It sits under the title on the
page, the infopack, the portal header and the DuitNow card. It is
**not** a question — an earlier line, *From "I can't" to Ikan!*, was
removed on 26 December as corny, and the slot sat empty until this
replaced it.

**The roll line is a different thing and is not the tagline.** "I can
kick. I can swim. I can race." happens to match the three events now;
it did not before and may not again. It is the three words a child
says, in the order they say them, and it is not rewritten to track
whatever the events are called. Both lines appear in the hero, tagline
first.

**The event codes did not change.** The 50 m is still `doit` in
`ikan_events.code` even though it now reads *Ikan Race!*, the same way
the syllabus keeps `grading_programs`: rename the labels, never the
keys. The label lives in the database, so renaming an event again is
one `update` and no deploy.

**The badge artwork reads IKAN KICK!, IKAN SWIM! and IKAN RACE!** — all
three now agree with the words, which they did not between 23 and 26
December. Nothing needs redrawing.

### Two doors, one corridor

The portal has **two entrances and one path behind them**.

**Register** — `/app#register`, which is where every *Register now*
button on the public page points. A mobile number and nothing else. It
asks for no password, because asking somebody to type one before they
have an account is a question with no answer; the empty box on the
combined screen it replaced was read as a required one.

**Log in** — `/app`, the default, because after the first week most
people arriving have already entered somebody and only want to look.
A number, a password, and *Forgotten your password?* beside it.

**Both doors are buttons on the public page, and that is the correction.**
The second one started as a sentence in small type under the Register
button — *Already entered somebody? Log in* — on the reasoning that the
page's job is to get a first-timer to enter and anybody coming back
already knows the way. Anthony read the live page and asked where the
log-in button was. A sentence is not a door. So Log in is now an
outlined pill beside Register in the sticky header, and a second one
under the hero button, in both cases linking `./app.html` with **no**
`#register` — that hash is what opens the first-time screen, and sending
somebody who has a password there is the confusion being fixed. Gold
stays spent on Register alone, because two buttons shouting equally
loudly leave a page with no primary action. `tests/ikan.test.js` fails
if either door stops being a visible control, or if the header loses
one.

Each screen carries a link to the other, and **the number already typed
goes with it** — being sent to the other door with an empty box reads as
having lost what you just typed, and people retype it wrong.

Behind both: `sendCode()` is one function. Registering and having
forgotten a password are the same six digits and the same *choose a
password* afterwards; the only difference is which box the number came
from. Two functions would be two behaviours to keep in step by hand.

`#register` is read once, when the page loads. A hash change on a
document already open does not re-run it — which is why the test for
that door loads a fresh page rather than setting `location.hash`.

**A code is how you get in, not how you sign in.** Leave the password
empty and the page sends six digits — and a code always ends at *choose
a password*, with no way past it. That covers both reasons anybody
arrives by code: the first time, and a forgotten password. Skipping the
step when somebody already had one would let a person who came here
*because* they forgot it straight through still holding the password they
could not remember.

**"No password to invent" was true and is not any more.** The old flow
ended at the code; this one ends at *choose a password*, so that line —
which was on the public page, the infopack, the A4 poster, the social
cards and the launch post — had become a promise the portal breaks on
the first screen. All five now say a code arrives and then you pick a
password. A sentence about how a flow works has to be corrected in the
print and social files too, not just the page: the page is the one
nobody is holding in their hand.

It also stops an SMS per sign-in. Every code costs money at Twilio, and
the old flow sent one every single time somebody wanted to look at what
they had already entered.

**The brand at the top of the portal is the way back to the meet page.**
A logo at the top of a page is read as a way home whether or not
anybody made it one, so somebody who opened `/app` to look and now
wants the public page taps it and nothing happens. It is an `<a>` to
`./index.html` on both the portal and the office desk, and it carries
`color:inherit` — without it the page's own `a{}` rule paints the
wordmark link blue on a blue header, which is nearly invisible.
`tests/ikan.test.js` checks the colour as well as the link, because
that is the half that fails silently.

**Every password box has an eye, and the reason is not convenience.**
A password box is the one field nobody can read back, so autofill
putting in the wrong saved entry and a phone keyboard capitalising the
first letter both surface as *that number and password do not match* —
which reads as a forgotten password rather than a mistyped one, and the
next thing anybody does is ask for a code they did not need. All three
boxes carry `autocapitalize`, `autocorrect` and `spellcheck` off as
well. `hidePasswords()` shuts every box wherever a password is cleared:
emptying the value and leaving the box revealed is the half that gets
forgotten, and it would leave the next person at that phone a login
screen set to show whatever they type.

**A test OTP is a code, not a password, and that catches people out.**
The row in Supabase under Phone → test numbers short-circuits the SMS
and nothing else. Typing those six digits into the *password* box is
refused, correctly, because `grant_type=password` never consults it.
The way in with a test OTP is *Forgotten your password?*, which is the
code path, and it ends where every code path ends — at *choose a
password*.

### The portal is six rooms, not one scroll

**My entry · Swimmers · Payment · Events · Notices · Message.** It began
as one scroll: the Next step card said *"the details are just below"*
and the details were below the swimmer list **and** the whole
add-a-swimmer form, so a parent who had just entered a child scrolled
past a blank form to find the bank account. "Just below" was a lie the
page told.

The order is the order the job is done in — where am I up to, who is
swimming, what do I owe, what happens on the day, what have you told me,
talk to me — and **My entry is where you land**, because the first
question anybody arriving has is what they still have to do.

**The office desk is a phone screen too, and that was missed.** Six
columns in 358px wrapped every name onto three lines, cut an email off
mid-word, and parked Money, On the day and Withdraw to the right inside
a box that scrolls sideways — which nobody thinks to do. On the Money
tab it was worse: **Confirm and Reject were off-screen**, so a slip
could not be confirmed from a phone at all, which is the one thing the
office does away from a desk.

Below 640px each row becomes a card, every cell carrying its own heading
in `data-l` — without the header row a bare "RM120.00" says nothing
about which number it is. The label sits **above** the value, both
ranged left: the first attempt put the label left and the value right,
which reads beautifully for a one-value cell and falls apart the moment
a cell holds two, sending an account's name one way and its phone the
other. The `<thead>` is parked at `-9999px` rather than hidden, so
anything reading the page aloud still gets the real headers — the test
knows to exempt it, because off-screen by design is not the same fault
as off-screen by accident.

**Six do not fit on one phone row, and a strip that scrolls sideways
hides the rooms nobody scrolled to.** `.ptabs` is a grid: three and
three on a phone, one row from 560px up. The suite checks all six are on
screen, that no label is truncated mid-word, that the page does not
scroll sideways and that the rows never exceed two.

**Nothing is drawn for a null.** Not a dash, not a zero, not "pending",
not "TBC" — every one of those reads as a number on its way, and the
whole point of these rooms is that they can exist before there is
anything in them without promising a thing. The Events room prints a
heat, a lane, an event number, a stroke or a time **only** where the
database holds one, and its empty sentence says what is missing without
naming a date, because nobody has promised one. A test asserts each of
those five words never appears.

**That rule is enforced in the database, not in a screen**, and it
already was before any of this:

```
ikan_announcements_read  ... using (published_at is not null)
ikan_program_read        ... using (locked_at is not null)
```

A draft notice and an unlocked programme are not greyed out in a
parent's browser — they never arrive. Which is why writing a notice is
safe and publishing is the deliberate act.

**The Next step card rides all five other rooms and not My entry**,
which is that card at length: showing both put the same sentence and the
same button on screen twice. Its button opens the room it names and
hides itself while you are in it. Confirming the swimmer list lands you
on Payment, because *"show me how to pay"* that leaves you where you
were is a button that did not do what it said.

**The Payment room always has something in it.** Before the list is
confirmed there are no bank details, so `paySoon` names the missing step
and offers the way back. A tab that opens on nothing reads as broken.

**Where you stand is a word, not a number**: *All clear · With us · Slip
not matched · Not finished · RM 120 to pay*. The Payment button under it
appears only when there is money to move — a button to a room with
nothing in it for you teaches people to ignore buttons.

**Two dots, two meanings.** Messages uses `status.unread`, which is a
real per-account count. Notices uses "newest published, against what
this phone last saw", kept in `localStorage` — a read receipt on a
notice board would be a row per parent per notice, for something nobody
would ever read.

**A time is milliseconds, never a string.** `ikan_entries.result_ms`.
1:02.45 kept as text cannot be sorted, compared or totalled, and
somebody will want to. `swimTime()` is the only place it becomes words.

**An announcement has three weights and no more** — info, highlight,
alert — because a palette with eleven colours in it is one where nothing
stands out. The office's preview uses the parent's own `.ann` styles,
copied into `office.html`: two stylesheets drifting apart is how an
alert ends up looking like everything else on the phone it was written
for. A test fails if the three stop drawing three distinct colours.

**Taking a notice down is `published_at = null`, never a delete** — the
same rule as everywhere else here.

### Withdrawing, refunding, and the sum that needs no machinery

**A swimmer is voided, never deleted — from either side.** `ikan_swimmers`
refuses a `delete` outright, with a sentence saying to withdraw instead.
The record that somebody entered and then did not swim is the point: it
is what a refund hangs off, what the entry list explains, and what
answers a question in March. A family may withdraw their own; so may the
office; neither may delete. The withdrawal shows on both screens.

**MOVING A PAID PLACE BETWEEN SIBLINGS NEEDS NO MACHINERY, and this is
written down so that nobody builds it.** Money here is per **account**:
`due` is live swimmers × fee, `paid` is confirmed payments. A family with
one paid child and one unpaid child who withdraws the paid one goes from
due 240 / paid 120 to due 120 / paid 120 — square, the survivor covered,
and **no refund offered**, because `paid − due` is zero. The office
transfers nothing. The arithmetic already did, and `tests/sql.test.js`
proves it so the sum cannot quietly change.

The desk says so out loud at that moment, because silence there reads as
the money having gone missing and the family rings.

**A refund is the mirror of a payment and it moves the other way**: the
office transfers, the office attaches the slip, and **the family
confirms it landed**. `received_at` is written from the parent's portal
and nowhere else, and once written the database closes the row to
everybody — the office included. A refund marked done by the person who
sent it, and never received, is the dispute the whole table exists to
prevent.

    requested ──► sent ──► received
         └──► cancelled (the office, before it is sent)

It is its own table rather than another status on `ikan_payments`,
because a payment is money in with a slip the family uploaded and a
refund is money out with a slip the office uploaded. Folded together,
every query about money in has to remember to exclude money out, and the
first one that forgets reports a refunded entry as revenue.

**The closing date is a wall and it is in the database.** No refund may
be raised after `entries_close`: the lane was held and the programme was
drawn around it. The portal states that rule **before** anybody
withdraws — a parent who learns of a deadline at the moment they are
refused is a parent who rings, and rightly.

**Edits lock, withdrawals do not.** `ikan_settings.edits_open` is the
office's second switch: once the heats are drawn and the lane cards are
printed, a family may no longer change a name or an event. Saying *we
are not coming* breaks no heat sheet — the lane simply empties — so an
update touching nothing but `withdrawn_at` goes through whatever the
switch says. **The office is never locked out**, because pool-side
corrections on the morning are what an organiser is for.

It is a trigger and not a policy because a policy cannot explain itself,
and `new row violates row-level security policy` is not a sentence to
show a parent. The refusal names the office's phone number.

**Two plpgsql traps, both caught by the suite rather than by reading.**
A `before delete` trigger that returns `new` returns **null**, which
cancels the row silently — every admin delete of an entry would have
done nothing, with no error anywhere. And one trigger function serving
two tables cannot test the table name in the same `and` chain as a
column: plpgsql plans the condition as one SQL expression, so
`new.club` is resolved even for an `ikan_entries` row that has no such
column. The table test is an outer `if`.

**A merge publishes the desk; the SQL behind it is Anthony's, after.**
So there is always a window where a new table is not there — and on the
first live load of the refunds work the whole desk went dark behind
*Nothing here is up to date* because `ikan_refunds` 404'd, while the
entries, the money and the notices were all fine. `loadAll()` now treats
the first five reads as the desk and the last two as optional: the two
panels that need the migration name the file to run, and nothing else
notices. The academy has had `missingColumn()` for this since the venue
work; this is the same rule, late.

**The office stub's branch order is load bearing.** The refunds URL
embeds `account:ikan_accounts` and `swimmer:ikan_swimmers`, so a looser
`indexOf('ikan_swimmers')` above it matched and handed back the swimmer
list as though it were refunds — and the probe read that as the panel
working while the table was missing. Specific routes go first.

**On a phone the entry list is one line a swimmer.** The full card is
right on a desk and three screens of scrolling on a phone, so each row
collapses to name · reference · money and opens on a tap. `.peek` is
the only cell without a `data-l` heading, because it says what it is by
saying the swimmer's name; the test exempts it and `.acts` and nothing
else.

**The printed list is plain text with two colours.** Unpaid is red and a
withdrawn line is grey, and that is the lot — a sheet that colours every
heading costs ink and tells a poolside reader nothing. It prints what is
on screen, filters and all, and **says at the top which filters were
applied**, because a list that silently ignored the filter somebody had
just set is one they would act on wrongly. The medical note and the
emergency contact are on it, since that is what the sheet is carried
for. A test fails if the stylesheet grows past four colours.

**A spot is confirmed by payment, not by signing up**, and
`ikan_entry_summary()` exists to draw that line: signed up · confirmed ·
awaiting payment · withdrawn · refunds out, plus live counts by event
and age group for seeding the heats. Admin only, and a parent calling it
gets null.

### 300 is a scarcity line, not a bolt on the door

The poster says *limited to 300 swimmers* to make a parent enter this
week rather than next. It had been wired up as a real limit:
`ikan_capacity_guard()` refused the 301st swimmer outright, and
`ikan_public_info()` reported `registration_open` false the moment
`ikan_places_left()` hit zero. Four siblings arriving together would
have tripped it, and a meet that fills to 304 is a meet with 304
swimmers, not a fault.

**`ikan_settings.registration_open` is the switch, and it is the only
thing that closes sign-ups.** It already existed and the portal already
read it — it simply had the counter ANDed onto it.
`supabase_ikan_signups_switch.sql` takes that term out and repoints the
trigger at the switch. `capacity` stays at 300, untouched: it is what
the tiles count against and what the page says, and it refuses nobody.

**The gate is still in the database**, and that part did not change. A
switch read only by JavaScript is one a stale tab has not heard about —
somebody with the add-a-swimmer screen already open taps Add ten minutes
after entries close and it goes through. **An admin is exempt**, because
pool-side entry on the morning *is* the office adding a swimmer after
the public door is shut. `entries_close`, the date, still closes it on
its own; it was published and it should not need somebody awake at
midnight.

Closing it does three things, and the test suite checks all three:

1. **The public page** slaps a red strip across the top and greys every
   *Register now* — `pointer-events:none` as well as `aria-disabled`,
   because the attribute alone is a label, not a lock. **Log in stays
   live**: a family already entered still has a fee to pay and a slip to
   upload, and greying their door reads as the meet having shut on them.
2. **The portal** replaces the add-a-swimmer form with the 300-seat-cap
   message. The form goes rather than being disabled, so nobody fills it
   in and is refused afterwards.
3. **The office desk** turns red and the switch reads *Reopen sign-ups*.

**If the public page cannot reach the database it stays open.** Telling
somebody the meet is full because a fetch timed out is the one wrong
answer — they do not come back. A late entry is refused by the trigger
anyway, with a sentence saying why.

**Withdrawing is on the desk now**, per row, and it is `withdrawn_at`,
never a delete. The row stays, greys out, keeps its reference and stops
counting towards what the family owes. *Put back* is the same field set
to null.

**And the family sees it, which they did not at first.** `loadSwimmers()`
filtered `withdrawn_at=is.null`, so a child the office had withdrawn
disappeared from the parent's portal altogether and it read *Nothing
entered yet* — which nobody reads as "withdrawn". They read it as the
system having lost their child. Anthony hit it himself and took it for a
broken link between parent and swimmer, which is how little the old
screen gave him to go on.

Withdrawn swimmers are loaded and drawn, greyed, with a **Withdrawn**
chip and a line offering the phone number. **Counting and listing are
different questions**, and the bug was answering both from one array:
`liveSwimmers()` is what the fee, the tiles and *where you stand* go
through, while the lists show everybody.

**The account's name is editable.** `ikan_accounts_own_update` always
allowed it and nothing ever called it, so the name was write-once: typed
on the way in, with no way back. Somebody who typed their phone number
into that box — which has happened — was stuck with it, and so was the
office, short of SQL.

**A test caught `[hidden]` losing to `.msg.show`.** The closed notice
carried `display:block` from the page's own stylesheet, which beats the
browser's rule for `hidden`, so the box stayed on screen with entries
open. Toggle the class, not the attribute, on anything `.msg`.

**A refused sign-in never says whether the number is ours.** "That number
and password do not match", the same sentence either way — the rule the
academy's own gates follow, for the same reason.

**The admin check comes before the account read, and that order is load
bearing.** An admin passes `ikan_is_admin()`, and `_admin_all` reads as
*may do anything on everything* — so the portal's
`select ikan_accounts limit 1` would hand them the FIRST family on the
list and draw it as their own. Ask who they are before asking what they
have. `ikan_settings` is the probe, because it is the one table a
signed-in non-admin cannot read: the events and the age bands are
readable by anyone signed in and could not tell an admin from a parent.

**The office has no sign-in of its own.** `/office` is reached already
signed in, from `/app`; no session sends you back there. The two pages
share one localStorage key for exactly that reason.

**Being refused and a read falling over are different answers.** Refused
is about who you are, so the sentence goes back to the login page where
something can be done about it. A failed read is about the connection,
and bouncing for that would tell an admin they are not an admin — a lie
they would act on by going to find Anthony about their account.

**The Ikan database IS reachable from a session, and I had this wrong.**
For several rounds I told Anthony the meet's project was out of reach
and that only he could inspect it. That was true of one route and not of
the others, and it turned an answerable question — *is the claim
actually set?* — into a guessing game played through screenshots.

What is true, host by host:

| Route | Works? |
|---|---|
| `api.supabase.com` Management API (the PAT) | **No.** `GET /v1/projects` returns the academy only, whatever the credential is labelled. So no SQL editor, no `/database/query`, no auth config. |
| `jwrrvbtlsudbyjeorygp.supabase.co` REST + Auth admin, with the stored Ikan **secret key** | **Yes.** |

The second one answers almost everything worth asking:

```
GET  /auth/v1/admin/users?per_page=50     every account, with app_metadata
PUT  /auth/v1/admin/users/<uuid>          set a claim, as the merge below
GET  /rest/v1/<table>?select=*            any ikan_ table, past RLS
```

Promoting somebody this way is one call, and it takes the same care the
SQL file does — send `provider` and `providers` back alongside the new
claim, because an admin update that drops them leaves an account that
cannot sign in at all:

```
{"app_metadata":{"provider":"phone","providers":["phone"],"ikan_role":"admin"}}
```

**Check before reporting that something cannot be reached.** The label
on a credential is not a test. `get_environment` lists what is saved;
one `curl` says which of them actually answers.

**There is no Edge Function and no single sign-on with the academy.** It
was offered and it was the wrong idea: the meet now has its own proper
login, so nothing needs to reach across. The wall stays.

An admin is made by signing up like a parent, stopping at the *tell us
your name* screen — the `ikan_accounts` row is only written when that
form is submitted, so no phantom family appears — and then adding
`{"ikan_role": "admin"}` to that auth user's **App Metadata** in the
dashboard. The claim is read from the token, so they must sign out and
in again before it counts.

## The company's own particulars

Kept here because they are asked for constantly — invoices, LHDN
e-invoicing, provider sign-ups, compliance forms — and because getting
one of them wrong is expensive. The Twilio registration failed its
automated check twice on the strength of the wrong registration number
alone.

| | |
|---|---|
| Legal name | **STAR SWIM SDN. BHD.** — with the full stops, as the certificate prints it |
| SSM registration | **202501001260** (new 12-digit format) |
| Former SSM number | 1602674-U (pre-2019 format) |
| Incorporated | 8 January 2025 |
| **Registered address** | **B-2-13, Tingkat 2, Intan Business Centre 2, Lebuh Medan Ipoh, Bandar Baru Medan, 31400 Ipoh, Perak, Malaysia** |
| Operating address | 137, Jalan Sultan Abdul Jalil, 30000 Ipoh, Perak — where lessons and the office are, and **not on the SSM register**: the Section 14 form records Business Address as NIL |
| Director / authorised representative | **ANG KANG KEAM** (Anthony), Director |
| Other directors | Chan Cheong Pin, Clara Chung Lai Sze |
| MSIC codes | 85411 sports instruction · 82301 event management · 47631 retail of sports goods |
| TIN (LHDN) | C59796139050 |
| Employer number | E9617129307 |
| SST number | none registered |
| MSIC code | 85411 — sports and recreation education |
| Bank | **Maybank**, Ipoh Garden branch |
| Bank account | **558172787025**, in the name STAR SWIM SDN. BHD. |
| Business email | starswimsb@gmail.com |
| Class enquiries | 012 253 9655 |
| Anthony | 012 524 3477 |
| Website | https://www.mystarswim.com |

**Use 202501001260 on anything official.** SSM reissued every company a
12-digit number in 2019 and the old `1602674-U` is what most registries
and verification services will fail to find. Where both are wanted the
convention is `202501001260 (1602674-U)`.

**Which address depends on who is asking.** Anything that will be checked
against a register — a provider's compliance profile, LHDN, a bank —
takes the **registered address**, because that is the only one SSM holds
and the only one an authoritative lookup can confirm. Anything a customer
reads — an invoice, the website, a receipt — takes the **operating
address**, because that is where they actually come to swim. Twilio
rejected the profile with error 18603, "the address you provided could
not be verified", on the operating address alone.

**The legal name carries full stops.** `STAR SWIM SDN. BHD.`, not
`STAR SWIM SDN BHD`. An exact-match registry lookup fails on the
difference, and did.

**An authorised representative is the name on the IC**, not the name
people use. SSM and the NRIC both read ANG KANG KEAM; a form filled in
as "Anthony Ang" cannot be reconciled with the photo ID uploaded beside
it, which is what Twilio's error 18604 is about.

**Both numbers are already on every financial document**, in the order
`202501001260 (1602674-U)` — new first, because that is the one LHDN
e-invoicing and any registry lookup works off, with the old one beside
it for anyone who has filed with us before. That covers `printInvoice`,
`printReceipt`, `printCreditNote`, `printInvoiceAndReceipt`, `printPV`,
`printDirectory`, `printRevenueStatement` and
`printReplacementTracker`, and `tests/files.test.js` fails on a bare
`1602674-U` that is not preceded by the new number. The schedule and
account-summary prints carry no company block at all, which is right:
they are internal, not financial.

This paragraph used to say the opposite — that the layouts printed only
the old number — long after it had been fixed, and that stale sentence
got repeated to Anthony as a finding. A note about work still to do has
to be deleted when the work is done, or it becomes a false report with
the repo's own authority behind it.

**The name now follows one rule, everywhere.** A document that states
who the company is — an invoice, a receipt, a credit note, the Terms, a
signed form, a copyright line — carries `STAR SWIM SDN. BHD.` exactly.
Everything else — app chrome, page titles, alt text, marketing copy,
"thank you for choosing…" — carries the trading name, `Star Swim`, which
is never wrong and never shouts. `tests/files.test.js` fails on the
entity suffix written without its full stops anywhere in the repository,
with two files named as exempt because their job is to rewrite it.

This was found to be wider than it had been recorded as: not just
`ADMIN_COMPANY.name`, but 41 places across eight pages, four browser
bundles and the Terms the database serves. The Terms needed a migration
of their own, `supabase_terms_legal_name.sql` — the module that seeds
them uses `on conflict (id) do nothing`, rightly, so that re-running it
cannot overwrite what the office has since written, which also means a
corrected word in the seeded text reaches nobody. That file corrects the
name in place in all three sources `terms_for()` glues together —
`terms_defaults.body`, `branches.terms_content` and
`scheduler_lesson_types.terms_content` — and leaves every other word
alone.

**The bank account is recorded here, on Anthony's instruction**, 26
December. This reverses what this section said before, which was that a
payment instrument does not belong in version control. He was told
before deciding that this repository is **public on GitHub** — so the
account number is world-readable, indexed and scrapeable — and he
decided it goes in anyway. It is the account a customer is asked to pay
into, not a credential: it authorises nothing, and it is already on
every invoice the system prints.

What it still does **not** change: nobody signs in with it, and it is
not a secret in the sense the Twilio keys are. Those stay out.

**The running app does not read it from here.** Ikan Do It! serves its bank
block from one row of `ikan_settings`, so the account can change
without a deploy, and the Pay card says the details are not set rather
than showing a panel with nothing in it. The number above is the record
for invoices, forms and provider sign-ups. If the two ever disagree,
the database is what parents actually see — fix that first, then this.

### Twilio

The parent app signs people in with a phone code, so an SMS provider is
a hard dependency — Supabase does not send messages itself.

| | |
|---|---|
| Trust Hub primary profile | BUa702a6d2a2bce8d60716a5e4a0eb87a9 |
| Messaging Service | "Star Swim sign-in codes" |

The account SID and auth token are **not** written down here. GitHub's
push protection rejects an `AC...` account SID outright, and it is right
to: these live in the Twilio console, which is the only place that can
be authoritative about them anyway. The profile SID is kept because it
is what a support ticket has to quote.

Malaysia is a restricted destination and the rules are not optional.
From Twilio's own Malaysia guidelines:

- Every message **must** begin `RM 0.00`. Without it the content is
  truncated or the message fails outright.
- The message **must** carry the brand name, or operators filter it.
- **URLs are blocked**, as are phone numbers in the body and requests
  for personal details. Never put `mystarswim.com/get` in an SMS.
- Alphanumeric sender IDs are **not supported**. The sender is
  overwritten with a random approved shortcode whatever you register, so
  there is no point registering a branded sender.
- Malaysian long codes are person-to-person only. A2P traffic goes over
  an **international** long code — a plain US local number is correct
  and needs no regulatory bundle.

So the template is:

```
RM 0.00 Star Swim: your sign-in code is {{ .Code }}. Valid 5 minutes. Do not share it.
```

Set the OTP expiry to **300** seconds, not the 60 Supabase defaults to.
Sixty seconds is not enough time for a parent to find a message and type
six digits.

**There is one template and two audiences.** Supabase Auth holds a
single SMS message per project, so the same words go to a parent
signing in and to a coach resetting a password through `staff-reset`.
A coach never sees it when they are taken on — onboarding is a staff ID
and `star1234` handed over in WhatsApp, with no message sent — so the
only time a coach reads it is a reset, where "sign-in code" describes
something they are not doing.

Neither audience is confused enough for it to matter much, and the
template above is the one that is live. If it is ever reworded, `your
code is` covers both at 73 characters, still one segment, still RM 0.00
and the brand, still no URL. Change it in Supabase first, then here —
a template recorded here that is not the one being sent is worse than
no record, because it reads with this repository's authority.
