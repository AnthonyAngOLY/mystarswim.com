// ─────────────────────────────────────────────────────────────────────────
// Edge Function: staff-reset  (Star Swim Attendance)
//
// A coach who has forgotten their password proves the mobile on their
// crew record is theirs, and then chooses a new one. Two calls:
//
//   request { staff_id }                        send a code
//   confirm { staff_id, code, new_password }    check it, set the password
//
// WHY THIS IS NOT A WAY TO SIGN IN
// The code gets you as far as CHOOSING A PASSWORD, and then you sign in
// with it like any other morning. A code that signed you straight in
// would make every crew phone a permanent key to the attendance
// register, and a phone is lost, lent and resold far more often than a
// password is guessed. This function never returns a session, an access
// token or a refresh token to the browser. The app signs in afterwards
// through the ordinary front door, with the password the person just
// typed, which it already has.
//
// WHY THE CODE IS SUPABASE'S AND NOT OURS
// We ask /auth/v1/otp to send one and /auth/v1/verify whether the one
// they typed is right. We never generate, store or compare a code.
// Hashing it, expiring it, comparing it in constant time and refusing a
// replay are four things to get wrong, and all four are already right in
// the platform. What this function owns is the question Supabase cannot
// answer: whether this person should be sent anything at all, and at
// whose expense. That lives in staff_reset_check(), in the database,
// with the caps and the log.
//
// A NOTE ON THE PHONE AUTH USER
// Verifying a phone code creates (or reuses) an Auth user keyed to that
// NUMBER. It is not the staff login -- that one is keyed to
// <staff-id>@staff.mystarswim.internal -- and the two are never joined.
// The phone user exists only as somewhere for Supabase to hang the code.
// Any session it hands back is dropped here and never leaves this
// function. It carries no role, so it reads nothing: the admin app gates
// on app_users, the parent app gates on parent_accounts, and a bare
// phone user is in neither.
//
// WHAT A STRANGER IS TOLD
// Plainly, which staff ID we do not have, and that there is no login or
// no mobile on one we do. The parent side answers every refusal with one
// sentence because a phone number can be walked a thousand at a time;
// a staff ID cannot, the population is forty people the office knows by
// name, and the person reading the refusal is at a poolside at 7am
// deciding whether to ring the office or try their other number. The
// reasoning is written out in supabase_staff_password_reset.sql.
//
// Deploy:  supabase functions deploy staff-reset
// Secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and SUPABASE_ANON_KEY,
//          all injected by the platform. No others -- the Twilio
//          credentials live in the Supabase Phone provider, which is the
//          only place that can be authoritative about them.
//
// PREREQUISITE: supabase_staff_password_reset.sql. Without it every call
// answers "we could not check that just now", because the functions it
// creates do not exist.
// ─────────────────────────────────────────────────────────────────────────
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? "";

// SMS, because SMS is what is registered: an international long code, a
// Messaging Service, and a Supabase Phone provider holding the Twilio
// credentials. There is no WhatsApp sender. Asking Twilio for a channel
// it has no sender for does not fail cleanly -- the request can be
// accepted and dropped afterwards, so Supabase answers 200, this
// function reports success, and nothing ever arrives. The parent side
// had that exact bug for months.
const CHANNEL = (Deno.env.get("STAFF_OTP_CHANNEL") ?? "sms").toLowerCase();

// Same floor as staff-auth. Workers key this in on a phone, often
// one-handed at a poolside.
const MIN_PASSWORD = 8;

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function reply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

const db = createClient(SUPABASE_URL, SERVICE_ROLE, {
  auth: { persistSession: false, autoRefreshToken: false },
});

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return reply({ error: "POST only" }, 405);

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return reply({ error: "Could not read that request." }, 400);
  }

  const action = String(body.action ?? "");
  const staffId = String(body.staff_id ?? "").trim();

  // ── The gate. Both actions go through it ────────────────────────────
  // CONFIRM IS GATED TOO, not just request. Without that, the wrong-code
  // counter would be a thing this function writes and never reads, and
  // somebody holding a staff ID could sit on /confirm guessing six
  // digits for as long as the code lives.
  const { data: gate, error: gateErr } = await db.rpc("staff_reset_check", {
    p_staff_id: staffId,
  });

  if (gateErr) {
    console.error("gate failed", gateErr.message);
    return reply({ error: "We could not check that just now. Please try again." }, 500);
  }
  if (!gate || gate.ok !== true) {
    // 429 only where waiting is the remedy. Everything else is a
    // standing fact about the record and will read the same in an hour.
    const waiting = gate && (gate.wait_sec || /wait an hour|many wrong|as many codes/i
      .test(String(gate.error ?? "")));
    return reply({
      error: (gate && gate.error) ||
        "We could not send a code just now. Please try again shortly.",
      wait_sec: gate ? gate.wait_sec : undefined,
    }, waiting ? 429 : 200);
  }

  const phone = String(gate.phone ?? "");

  // ── request: send the code ──────────────────────────────────────────
  if (action === "request") {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/otp`, {
      method: "POST",
      headers: { apikey: ANON || SERVICE_ROLE, "Content-Type": "application/json" },
      body: JSON.stringify({ phone, create_user: true, channel: CHANNEL }),
    });
    const ok = res.ok;
    const detail = ok ? "" : await res.text();

    // try/catch, NOT .catch() on the builder. db.rpc() returns a thenable
    // that implements then and nothing else, so .catch is undefined and
    // calling it throws -- AFTER the message has gone, with no CORS
    // headers on the 500 that follows. The phone then reports it could
    // not reach us while the code is already in the person's hand.
    // Losing a log line is better than that.
    try {
      await db.rpc("staff_reset_sent", {
        p_log: gate.log_id,
        p_ok: ok,
        p_channel: CHANNEL,
        p_error: ok ? null : `${res.status} ${detail}`.slice(0, 500),
      });
    } catch (e) {
      console.error("could not record the send", e);
    }

    if (!ok) {
      console.error("otp send failed", res.status, detail);
      return reply({
        error: "We could not send a code just now. Please try again shortly.",
      }, 502);
    }

    // The masked tail, never the number. Anyone can type a colleague's
    // staff ID, and a screen that prints the whole number in answer is a
    // staff directory with no sign-in on it.
    return reply({
      ok: true,
      masked: gate.masked,
      cooldown_sec: gate.cooldown_sec,
    });
  }

  // ── confirm: check the code, then set the password ──────────────────
  if (action === "confirm") {
    const code = String(body.code ?? "").replace(/\D/g, "");
    const pw = String(body.new_password ?? "");

    if (code.length < 4) {
      return reply({ error: "Type the code from the message." }, 400);
    }
    if (pw.length < MIN_PASSWORD) {
      return reply({
        error: `Your new password must be at least ${MIN_PASSWORD} characters.`,
      }, 400);
    }

    const res = await fetch(`${SUPABASE_URL}/auth/v1/verify`, {
      method: "POST",
      headers: { apikey: ANON || SERVICE_ROLE, "Content-Type": "application/json" },
      body: JSON.stringify({ type: "sms", phone, token: code }),
    });

    if (!res.ok) {
      const detail = await res.text();
      try {
        await db.rpc("staff_reset_attempt", {
          p_staff_id: staffId, p_ok: false,
          p_error: `${res.status} ${detail}`.slice(0, 500),
        });
      } catch (e) {
        console.error("could not record the attempt", e);
      }
      return reply({
        error: "That code is not right, or it has expired. Ask for a new one.",
      }, 401);
    }

    // The session this just minted belongs to the PHONE user and is
    // dropped here. Reading the body and throwing it away is deliberate:
    // it is the one place somebody later might be tempted to return.
    await res.text();

    const authUserId = String(gate.auth_user_id ?? "");
    if (!authUserId) {
      // staff_reset_check already refuses a record with no login, so
      // reaching here means the row changed between the two calls.
      return reply({ error: "That login has gone. Ring the office." }, 409);
    }

    const { error: upErr } = await db.auth.admin.updateUserById(authUserId, {
      password: pw,
    });
    if (upErr) {
      console.error("could not set the password", upErr.message);
      return reply({ error: "Could not set that password. Please try again." }, 400);
    }

    // They CHOSE this one, so the must-change prompt has nothing left to
    // ask. An admin-issued password arms it; one the person typed
    // themselves does not.
    const crewId = String(gate.crew_id ?? "");
    if (crewId) {
      try {
        await db.from("attendance_password_state").upsert(
          {
            crew_id: crewId,
            must_change: false,
            changed_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
          { onConflict: "crew_id" },
        );
      } catch (e) {
        console.error("could not clear must_change", e);
      }
    }

    try {
      await db.rpc("staff_reset_attempt", { p_staff_id: staffId, p_ok: true, p_error: null });
    } catch (e) {
      console.error("could not record the attempt", e);
    }

    return reply({ ok: true });
  }

  return reply({ error: "Unknown action." }, 400);
});
