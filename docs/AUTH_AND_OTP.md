# How sign-in works here, and how the SMS code fits in

Context for a session asked to reuse this pattern. Everything below is
read off the code in this repository, not recalled: file and function
names are exact, and the "where it lives" lines are where to look.

---

## 1. There are two populations and they never share a login

This is the first thing to get right, because almost every mistake in
this area comes from assuming one login system.

| | Parents | Crew (coaches, office) |
|---|---|---|
| Identified by | mobile number | staff ID, e.g. `SS-012` |
| Auth user keyed to | the phone | `ss-012@staff.mystarswim.internal` |
| Normal sign-in | number + password | staff ID + password |
| First time in | SMS code, then choose a password | staff ID + `star1234`, handed over in WhatsApp |
| SMS used for | signing in, and resets | **resets only** |

The two Auth users are never joined. A crew member who is also a parent
has two, and that is correct.

The internal domain is a convention, not a mailbox: `staff.mystarswim.internal`
does not resolve and no mail is ever sent to it. Supabase Auth wants an
email, so a staff ID is turned into one (`EMAIL_DOMAIN` in
`supabase/functions/login/index.ts`, `staff-auth/index.ts` and
`attendance/app.js` — all three must agree).

---

## 2. Why there is a gate in front of every code

**Supabase will send a one-time code to any number on earth.** Hit
`/auth/v1/otp` from a browser with the anon key — which is printed in
every page we serve — and a message goes out and an Auth user is
created. Two consequences, and only one is about security:

- **Anyone could hold a session.** They would see nothing: every read in
  the parent app is keyed to an account claiming their number. But "there
  is nothing to see" is a weak place to stand when the subject is other
  people's children.
- **Every code is money.** An ungated send endpoint is somebody else's
  bill to run up, a few thousand messages at a time, and nothing in the
  browser can stop it.

So the browser never calls `/auth/v1/otp`. It calls an Edge Function,
which runs as `service_role`, checks the number against our own records
**before anything is sent**, and only then asks Supabase to send.

No match → no message, no cost, no Auth user.

---

## 3. The shape, in four steps

This is the pattern worth copying.

```
browser  ──POST──▶  Edge Function (service_role)
                        │
                        │ 1. normalise the input
                        │ 2. db.rpc(<gate>)   ← decides AND logs, one transaction
                        │ 3. /auth/v1/otp     ← only if the gate said yes
                        │ 4. db.rpc(<record>) ← what the provider actually did
                        ▼
                     { known, error, cooldown_sec }
```

**1. Normalise first.** `e164()` in `parent-signin/index.ts` accepts the
three ways a Malaysian writes a number and yields one string:

```
+60125243477 ─┐
0125243477   ─┼─▶  +60125243477
60125243477  ─┘
```

The same normalisation exists in SQL (`staff_phone_e164`) so both sides
agree. A number typed the way somebody always writes it must be the same
number either side.

**2. One database call decides everything and writes the attempt.**
Not two. The gate and the log are in the same transaction as the
decision, so two requests arriving together cannot both read a count
below the cap and both send.

**3. Send only on a yes.**

**4. Record what the provider did,** against the row the gate wrote.
Without this the log says a message was *allowed* and never whether it
*went* — which is the half that explains a bill.

### The gates

| Function | Gate | Records the outcome |
|---|---|---|
| `parent-signin` | `parent_signin_check(text)` | `parent_signin_sent(uuid,boolean,text,text)` |
| `staff-reset` | `staff_reset_check(text)` | `staff_reset_sent(...)`, `staff_reset_attempt(...)` |

Both are `security definer`, both are revoked from `public`, `anon` and
`authenticated`, and both are granted to `service_role` only.

> **`revoke all … from public` also takes it from `service_role`.**
> `SECURITY DEFINER` decides whose privileges the body runs *with*, not
> who may *call* it. Getting this wrong makes every sign-in answer
> "we could not check that just now". Always re-grant explicitly.

---

## 4. Caps live in the database, not in the function

They used to be a `Map` in the function's memory. Supabase recycles
instances, so the count went with them: "six an hour" was really six per
instance lifetime, which can be minutes. **A limit that resets when the
platform feels like it is not a limit.**

Counted in tables (`parent_otp_sends`, `staff_otp_sends`), tunable from
the admin screen, never redeployed:

| | Parents | Crew resets |
|---|---|---|
| Cooldown between codes | 60 s | 60 s |
| Max per hour | 6 | 5 |
| Max per day | 10 | 8 |
| Wrong codes before refusal | — | 6 |

Two rules that matter:

- **Counted on the phone, not the account.** One person with two
  accounts, or one number re-typed, must not buy more messages.
- **A refusal does not consume allowance.** Only sends that actually went
  out count, or a run of refusals locks out the real customer.

**Every attempt is a row, refusals included.** A run of refusals against
numbers that are not ours is what probing looks like, and it is invisible
if only successes are written.

---

## 5. The reusable trick: OTP as proof-of-possession, never as a session

This is the part most worth lifting.

A coach who has forgotten their password proves the mobile on their crew
record is theirs, and then **chooses a new password**. The code gets them
as far as the password box and no further.

```
request { staff_id }                      → gate → /auth/v1/otp
confirm { staff_id, code, new_password }  → gate → /auth/v1/verify
                                                 → auth.admin.updateUserById({ password })
```

Three things make it safe:

- **The function never returns a session, access token or refresh token.**
  A code that signed you straight in would make every crew phone a
  permanent key to the attendance register — and a phone is lost, lent and
  resold far more often than a password is guessed.
- **Verifying a phone code mints an Auth user keyed to the NUMBER.** That
  is not the staff login. The phone user exists only as somewhere for
  Supabase to hang the code. The session it returns is read and thrown
  away on purpose (`await res.text();` in `staff-reset/index.ts`) — it is
  the one place somebody later might be tempted to return it. It carries
  no role, so it reads nothing.
- **The app signs in afterwards through the ordinary front door,** with
  the password the person just typed, which it already has in memory. No
  second trip to a login form.

**We never generate, store or compare a code.** Hashing it, expiring it,
comparing it in constant time and refusing a replay are four things to get
wrong, and all four are already right in the platform. What our code owns
is the question Supabase cannot answer: *should this person be sent
anything at all, and at whose expense.*

---

## 6. Malaysia makes the message itself a constraint

Not style preferences — Twilio's own rules for the destination. Breaking
them does not throw an error; the message is silently truncated, filtered
by the operator, or dropped.

- **Must begin `RM 0.00`.** Without it the content is truncated or fails
  outright.
- **Must carry the brand name,** or operators filter it.
- **No URLs. No phone numbers in the body. No requests for personal
  details.** Never put a link in one of these.
- **Alphanumeric sender IDs are not supported.** The sender is overwritten
  with a random approved shortcode whatever you register, so registering a
  branded sender buys nothing. Tell users the message comes from a short
  number, or they will not trust it.
- **Malaysian long codes are person-to-person only.** A2P goes over an
  **international** long code — a plain US local number is correct and
  needs no regulatory bundle.

The live template:

```
RM 0.00 Star Swim: your sign-in code is {{ .Code }}. Valid 5 minutes. Do not share it.
```

**OTP expiry is 300 seconds, not the 60 Supabase defaults to.** Sixty
seconds is not enough for a parent to find a message and type six digits.

**One template, two audiences.** Supabase Auth holds a single SMS message
per project, so the same words reach a parent signing in and a coach
resetting a password. If it is ever reworded, `your code is` covers both
at 73 characters — still one segment, still `RM 0.00`, still branded, still
no URL. Change it in Supabase first, then in `CLAUDE.md`.

---

## 7. Three failures that cost real time

Worth knowing before repeating them.

**A default that lies.** `PARENT_OTP_CHANNEL` said `whatsapp` for months.
There was never a WhatsApp sender. Asking Twilio for a channel it has no
sender for does **not** fail cleanly — the request is accepted and dropped
afterwards, so Supabase answers 200, the function reports success, the app
tells a parent their code is on its way, and nothing arrives. A default
that lies is worse than one that is merely wrong, because the failure it
produces looks like somebody else's. It is `sms` now, and only ever falls
back *out of* WhatsApp, never into it.

**`.catch()` on a thenable that has no `catch`.** `db.rpc()` returns a
thenable implementing `then` and nothing else. `db.rpc(...).catch(...)`
throws — *after* the message has gone. The function then died below the
send, the platform returned 500 with none of the CORS headers, and the
phone reported it could not reach us. **The parent got their code and was
told the opposite.** Use `try/catch`. Recording the outcome must never be
able to fail the request: the message has already left, and losing a log
line beats telling a parent nothing was sent.

**`min(uuid)`.** There is no `min()` for uuid, and plpgsql resolves
function names when the body *runs*. The file installed cleanly, the
confirm block reported success, and the first parent to ask for a code got
"we could not check that just now". Use `(array_agg(id))[1]`. This is why
`bash tests/run.sh sql` installs every migration against a real Postgres
and then *calls* what it created.

---

## 8. What a refusal is allowed to say

Deliberately different on the two sides, and the reasoning differs with it.

**Parents — one sentence for most refusals.** A phone number can be walked
a thousand at a time, so an unknown number, a number on no account and a
wrong password all read the same.

**One exception, added deliberately:** an **archived** family is now told
the account is closed and given **012 253 9655**. The reasoning is in the
header of `supabase_parent_archived_message.sql` and in `CLAUDE.md`. In
short: a current customer was always distinguishable anyway (they get a
code), so the silence only hid whether a number *used* to be a customer —
at the price of telling a returning family we had never heard of them.

**Crew — plainly which staff ID we do not have.** A staff ID cannot be
walked; the population is forty people the office knows by name, and the
person reading the refusal is at a poolside at 7am deciding whether to
ring the office or try their other number.

**The words live in SQL, not in the client.** Both apps print whatever
`error` the server returns. That is why changing what an archived family
reads was a migration and no app deploy at all — and it is why the rule
and the sentence cannot drift apart.

---

## 9. Where everything is

| What | Where |
|---|---|
| Parent code send | `supabase/functions/parent-signin/index.ts` |
| Parent password sign-in | `supabase/functions/parent-login/index.ts` |
| Crew sign-in (attendance) | `supabase/functions/staff-auth/index.ts` |
| Crew sign-in (scheduler) | `supabase/functions/login/index.ts` |
| Crew password reset | `supabase/functions/staff-reset/index.ts` |
| Parent gate + caps | `supabase_parent_signin_guard.sql` |
| Parent password gate | `supabase_parent_password.sql` |
| Cleared-row cap fix | `supabase_signin_reset_attempts.sql` ← **the live definitions** |
| Archived-family message | `supabase_parent_archived_message.sql` |
| Crew reset gate + caps | `supabase_staff_password_reset.sql` |
| Twilio particulars | `CLAUDE.md`, "Twilio" |

> **`parent_signin_check` and `parent_login_check` are re-created in four
> files.** The live versions are the ones in
> `supabase_signin_reset_attempts.sql` and then
> `supabase_parent_archived_message.sql`. Rebuilding either from the two
> older files installs cleanly and silently drops the
> `and cleared_at is null` clauses. `tests/sql.test.js` reads those three
> clauses back off the installed source for exactly this reason.

**Secrets are not in this repository and must not be.** The Twilio account
SID and auth token live in the Twilio console; GitHub's push protection
rejects an `AC…` SID outright, and it is right to. The Edge Functions take
only `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and `SUPABASE_ANON_KEY`,
all injected by the platform. The Trust Hub profile SID is in `CLAUDE.md`
because a support ticket has to quote it.

---

## 10. If you are copying this pattern

1. Never let a browser reach the provider's send endpoint.
2. One gate function, in the database, that decides **and** logs in one
   transaction.
3. Normalise the identifier identically on both sides.
4. Caps in a table, counted on the identifier that costs money, refusals
   excluded from the allowance, every attempt written.
5. Let the platform own the code. Own the question of whether to send one.
6. If the code is proving possession rather than signing in, **drop the
   session** and say so in a comment where somebody would be tempted to
   return it.
7. Refusal wording in SQL, so the rule and the sentence cannot drift.
8. Check the destination country's rules before writing the message; in
   Malaysia they are not style notes.
