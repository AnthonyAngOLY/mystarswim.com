# A syllabus and progress ecosystem, as a pattern

This describes the structure we built and what it does on screen, with
the names taken out. Nothing here names a particular syllabus, stage or
award: the point is the shape, so it can be rebuilt on a platform that
stores its learners and its classes differently.

Written for somebody who wants the same thing, including the part we
have not built yet — a **periodical progress report** — which this shape
makes straightforward and which a flatter one makes very hard.

Vocabulary used throughout, so substitute your own:

| Here | Means |
|---|---|
| **learner** | the person being taught |
| **guardian** | whoever reads about them — a parent, a sponsor, the learner themselves |
| **instructor** | whoever observes and records |
| **office** | administrative staff, who can do anything an instructor can and more |
| **class type** | what a learner is enrolled on; the thing that decides which syllabus applies |
| **syllabus** | one ladder, start to finish |
| **stage** | one rung of that ladder |
| **criterion** | one observable thing, inside a stage |
| **mark** | one instructor saying they saw one criterion done |

---

## 1. Four levels, and only the bottom one is written by a human

```
syllabus          one ladder. A learner is on exactly one at a time.
  └─ stage        a rung. Ordered. Has its own name, colour, artwork.
       └─ criterion   one observable thing. Ordered within the stage.
            └─ mark      an instructor, a learner, a date. The only
                         thing anybody ever actually records.
```

**A mark is the only write.** Everything above it is derived:

- a **stage is earned** when every active criterion on it has a live mark
- a learner's **current stage** is the highest earned stage on their
  syllabus
- **progress on a stage** is marks over criteria, and nothing else

Nobody sets "earned". Nobody types a level. The one action in the whole
system is an instructor tapping a criterion, and every number on every
screen falls out of that.

This matters more than it sounds. The first instinct is to store a
`current_level` on the learner and update it. Then two screens disagree
about whether somebody has moved up, and you cannot say why either is
right. With the mark as the only input, the question "why does it say
stage 3?" always has an answer you can print.

### Where the derivation lives

In the database, not the client. A trigger on the mark table recomputes
the stage row when a mark is added or withdrawn, and every client reads
the answer back rather than working it out. Three clients computing the
same rule is three chances to compute it differently, and the one that
is wrong is always the one in front of a customer.

The client that just made the mark reads the answer back too. It does
not assume the tick it sent produced the stage it expected.

---

## 2. What hangs off each level

Worth being generous here. These are the fields that turned out to earn
their place:

**Syllabus** — name, a short subtitle, a longer description, a colour,
an icon, sort order, active flag. Plus **attribution**: who wrote the
syllabus, its name in their words, its version, a note, a link. If the
ladder is somebody else's framework, say so on the screen where a
guardian reads it; if it is yours, say that.

**Stage** — its position in the ladder, its **label**, its name, an
optional formal name, a description, a colour, artwork, an active flag.
Optionally: does this stage come with a certificate; does it come with a
separately-named award.

Three things about stages that were not obvious:

- **Position and label are different fields.** A ladder may start with
  two introductory rungs called A and B and then run 1 to 6. The
  position orders the ladder; the label is what the learner's own
  paperwork says. Print the position and you generate a year of "why
  does it say 3 when her book says 1?"
- **Name and formal name are different fields.** The friendly name is
  what a child reads; the formal name is what the syllabus document
  calls it. Both are in print, so both are on screen, with the friendly
  one leading.
- **A stage can belong to a band** — a named group of consecutive
  stages. See §6.

**Criterion** — the stage it belongs to, its wording, sort order, active
flag. Nothing else. Resist putting a score on it; a criterion is
observed or it is not.

**Mark** — learner, criterion, when, **who**, and optionally which
session it was made in. Plus a withdrawal: when it was taken off and by
whom.

---

## 3. Which syllabus a learner is on

**Not a column on the learner.** The learner is enrolled on a class
type, and the class type points at a syllabus. One setting, and it
covers everybody on that class type at once.

This is worth insisting on. Putting the syllabus on the learner means
somebody has to set it for each new enrolment, and the day they forget,
that learner silently has no ladder. Putting it on the class type means
the only way to have no syllabus is for the office to have never
pointed that class type at one — which is a single, visible,
one-time setting, and the screens can say so in as many words.

A learner enrolled on two class types takes the first by a defined
order. Arbitrary, but stable, and the office controls it by ordering
the class types.

---

## 4. Moving a learner between syllabuses

This is the case that separates a design that lasts from one that does
not.

The class type changes, so the syllabus changes. **Nothing is undone.**
Marks hang off criteria, criteria hang off stages, stages hang off a
syllabus — and the learner's marks stay exactly where they were.

The guardian's screen then shows:

1. the **current** ladder, the one their class type points at now
2. below it, folded away, the **previous** ladder, with every mark still
   against the stage it was made on

And the rule that makes this work without any bookkeeping:

> A syllabus is "previous" when the learner has marks or earned stages
> on it **and it is not the current one**.

Derived, not stored. There is no "they switched" flag to set, and
therefore none to forget to clear. Consequences that fall out for free:

- reinstating the old class type makes that syllabus current again, so
  it leaves the previous list, so the remark about having moved
  disappears — nothing to undo
- a syllabus somebody pointed a class type at by mistake and never
  marked against **never appears at all**, because there is no progress
  on it
- a learner who came up through an introductory ladder keeps those
  badges on their guardian's screen forever

If you remember one thing from this document, make it this one. We
built the stored-flag version first and it was wrong within a month.

---

## 5. Earning something and being handed something are different events

A stage may carry a certificate. Earning the stage and the certificate
reaching the learner's hand are two facts, recorded separately:

- **earned** — derived, the moment the last criterion is marked
- **handed over** — recorded by whoever handed it over, with their name
  and the date

The office needs the second because the question they are actually
asked is "did she get her certificate?", and "she earned it in March" is
not an answer. Both are on the instructor's screen so the person
standing in front of the learner can record the hand-over, rather than
it being an office-only button that nobody presses.

Where a stage carries a second, separately-named award, that is a third
fact with its own button. Two pieces of paper, two records; collapsing
them loses which one actually arrived.

---

## 6. Bands: counting against the stretch somebody is enrolled for

A long ladder told an introductory learner they were on stage 1 of 8
with seven to go. That is not what their guardian bought, and it reads
as a very long way.

Two ways to deal with it, and we have used both:

- **Bands** — a named group of consecutive stages, stored as a field on
  the stage. The screen then leads with the band and counts within it,
  while still drawing the whole ladder below so nothing is hidden.
- **Separate syllabuses** — split the ladder in two and point class
  types at the appropriate half.

The honest answer is that it depends on whether the two halves are one
product or two. If a learner moves from one to the other as part of the
same course of study, band it. If they are sold separately, to different
people, with different expectations, split them — and §4 keeps the
history intact when somebody graduates from one to the other.

Either way: **count against the stretch they are actually enrolled for,
and show the whole ladder underneath.**

---

## 7. The three surfaces

The same four tables, read three ways. Each one answers a different
question, and the wording differs because the reader differs.

### The instructor, mid-session

A class list. Beside each learner's name, a small chip: the stage they
are on, out of the stages on their syllabus. A dash means no stage
finished yet — which is not the same as nothing done.

Tapping the chip, or the name, unfolds the syllabus **underneath that
learner's row**, pushing the rest of the class down. Not at the bottom
of the card: an instructor tapping the second of five should not have to
scroll past the other four to find what they opened.

Inside: one stage unfolded at a time, the rest folded to a name and a
progress bar. A full ladder is eight stages of ten criteria and drawn
open it buries the class. It opens on the stage they are working on —
the lowest unfinished one — and the pad is height-bounded and scrolls
inside itself, so however the syllabus grows it cannot push the class
list off the screen.

Marking is immediate. No save button. Tap again to withdraw.

Two rules that have to be stated out loud to instructors because they
are not guessable:

- **Any stage, not just the current one.** Learners do not learn in the
  order a syllabus is written. If an instructor has just watched
  somebody do something three stages up, they should be able to record
  it. The app must not make them wait, and must not make them lie.
- **Not limited to today.** The attendance register closes at midnight;
  marks do not. An instructor can record something they watched last
  week.

### The office, at a desk

The same panel, reachable from the learner's record and from the class
they are in, so somebody on the phone can answer without three screens.
Plus:

- the syllabus editor: ladders, stages, criteria, artwork, colours
- a list of **certificates owed** — earned, not yet handed over — oldest
  first, because the one earned in March is the one somebody has been
  waiting for
- a usage view: which class types point at which syllabus. A syllabus
  nothing points at grades nobody.

### The guardian, on their phone

Under the learner's name, before anything they have to read:

- a **badge** — the stage reached, and how many stages the ladder has
- the **whole ladder**, every stage, each with a progress bar of
  criteria met over criteria on that stage
- tapping a stage opens its criteria. Met ones are ticked and in full
  colour; unmet ones are greyed. **Not hidden** — a guardian wants to
  know what is coming
- **in printed order, always.** We sorted completed criteria to the top
  once. A line moved up the page the week it was marked and a guardian
  following along with the paper book lost their place. A line stays
  where it is and lights up instead
- stages earned on a **previous** syllabus, folded away below (§4)
- who marked each thing, and when

Two wording rules:

- **A stage not yet reached is "not yet", never a failure.** The copy on
  that screen is the difference between a progress page and a report
  card.
- **Call it what the learner's own paperwork calls it.** Our internal
  word for this was "grading". No guardian reading "grading programme"
  knew it meant the book in their child's bag. Every label a guardian or
  instructor sees was renamed; **none of the function or table names
  were**, because those are a contract (§9).

---

## 8. Identity: who is allowed to mark whom

The one question that must have exactly one answer.

Our mistake, in full, because it is the easiest one to repeat: the
timetable had its own id for an instructor, the attendance system had a
different id for the same person, and a single column joined the two.
One function compared the two ids directly. It is never true. Every
instructor got an empty answer — and an empty answer means "nobody here
is on a syllabus", which is a perfectly normal thing to be told. No
error, no log, nothing on screen. Office staff saw everything correctly
because their check short-circuited before the comparison.

The fix was not to correct the comparison. It was to **delete it** and
have the function ask the one that already answered the question
properly — the same call the class list itself is drawn from. Now the
badges and the names they sit beside cannot disagree, because there is
no second rule to disagree with.

So: have exactly one function that answers "whose learners may this
person see right now", and make everything else call it. If you find
yourself writing that logic a second time, you have found a bug you have
not had yet.

Three ways in, resolved in order of precision: a session-level identity;
the same human signed in at a desk; general administrative access.

---

## 9. Published contracts, if any client is installed

If learners' guardians or instructors have an installed app — a PWA, a
phone app, anything cached — then your function signatures and your
response keys are a **published contract**. An installed client runs
whatever it last cached, for as long as nobody refreshes it.

- never remove or reorder a parameter; **add, with a default**
- never remove or reorder a key in a response; add at the end. A client
  ignores a key it does not know, but only because nothing before it
  moved
- when a change genuinely cannot be additive: ship the new client first,
  **then** raise the minimum version. In that order. The other way round
  locks out every device
- a client must treat "this function does not exist" as *this feature is
  not installed* and change nothing on screen; and must treat any other
  failure as *something is broken* and say so. Swallowing both alike is
  how a real fault hid behind a screen that looked merely empty

Rename labels freely. Never rename the functions.

---

## 10. Records, and why nothing is deleted

**Void, do not delete.** A mark withdrawn keeps its row, with who
withdrew it and when. A syllabus turned off keeps its rows. The history
is the product; an audit that can be quietly rewritten is not one.

The one place deletion is allowed: a ladder that was typed in, looked
wrong, and was never taught. So the delete exists — and **refuses** the
moment any learner has a mark or an earned stage against it, and says to
turn it off instead. That refusal lives in the database, not in the
screen, because a confirmation that only exists in JavaScript is one a
stray call skips.

A mark carries the marker's **name as text**, not only their id. The
name on a record is what was true when it was made. Somebody who leaves
is still the person who watched the learner do it.

---

## 11. Traps, each of which cost us something

- **A stage with no criteria must read 0 of 0 with an empty bar**, not a
  full one. `done/total` with `total = 0` is the one division everybody
  gets wrong, and a full bar on an empty stage is a lie in the
  learner's favour, which is the worse direction.
- **Two instructors marking the same squad** is not an error and not a
  second achievement. A mark that already exists returns success and
  changes nothing.
- **Deriving a date from stored parts.** If a session stores a week and
  a weekday rather than a date, derive it the same way everywhere. One
  function derived it differently, installed cleanly, and raised on
  every call — and because the client treated that as "feature not
  installed", the only symptom was no badges, anywhere, for a week.
- **A view does not inherit row-level security.** It reads its base
  tables as the *view's owner* unless you say otherwise, so a policy can
  be correct and simply never run. Check the flag on every view over
  per-person data.
- **A list of what a learner may see must be filtered by the
  database**, not the client, or the data is in the response and the
  filtering is decoration.
- **A fixture shaped to fit the function, rather than the database,**
  tests nothing. Ours invented a column the real table did not have, and
  later put the wrong kind of id in a real one. Both times the suite was
  happy and production was not. Take the test schema from the real
  migrations.

---

## 12. Extending this to a periodical progress report

This is the part the shape was built for, even though we have not
shipped it yet. Everything needed is already recorded.

**Why it is easy here.** Every mark carries a date, a marker and a
session. So "what happened between two dates" is a query, not a
reconstruction. A system that stores only a current level cannot answer
it at all: it knows where the learner is, not how they got there.

A report for a learner over a window is:

| Section | Where it comes from |
|---|---|
| Where they started the period | highest stage earned as at the start date |
| Where they are now | highest stage earned as at the end date |
| What was newly met | marks in the window, grouped by stage, in printed order |
| What stages were completed | stage rows whose earned date falls in the window |
| What is next | the unmet criteria on the stage they are working on |
| Attendance alongside it | sessions attended over sessions scheduled in the window |
| In their instructor's words | free-text notes written in the window |
| Certificates | earned in the window, and whether each has been handed over |

Four design notes from building the pieces:

1. **Compute "as at" from the marks, not from a stored level.** The
   stage row's earned date is itself derived, so a report can be rebuilt
   for any window at any time, including after a correction. If you
   store the level, your report is only as honest as the last time
   somebody remembered to update it.
2. **Count within the band or the current syllabus**, not across the
   whole catalogue (§6). A report that says "4 of 24" when the family is
   enrolled for a stretch of 6 is demoralising and wrong.
3. **Say nothing happened, out loud, when nothing happened.** A period
   with no new marks must say so and say why — fewer sessions, a stage
   that takes longer, a gap in attendance — because a silent empty
   section reads as a broken report, and the guardian will assume the
   worst of either the app or the instructor.
4. **Withdrawn marks belong in the record, not in the narrative.** A
   criterion marked and then withdrawn inside the window is not an
   achievement. It is also not nothing; keep it where somebody asking
   can find it.

And one of substance: the report should be **generated from, and link
back to, the live ladder** rather than being a frozen document. A
guardian who reads "she completed stage 2 in March" should be one tap
from the stage, its criteria, and who signed each one off. A PDF that
cannot be traced back to the thing it describes is a second source of
truth, and it will eventually disagree with the first.

### A minimal build order

If you are starting from nothing, this order gets something useful in
front of people earliest, and never leaves a half-state that lies:

1. the four tables, and the trigger that derives an earned stage
2. one function per reader — instructor, office, guardian — rather than
   one function with a role flag
3. the instructor's marking surface. Nothing else is worth building
   until marks are actually being made
4. the guardian's ladder view, read-only
5. certificates owed, and hand-over
6. the previous-syllabus rule (§4) — the first time anybody moves
7. the periodical report, over data that by now has a real history in it

Steps 1–4 are the system. Everything after is leverage on it.
