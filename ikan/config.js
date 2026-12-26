// ─────────────────────────────────────────────────────────────────────────
//  Ikan Do It! — which database this app talks to
// ─────────────────────────────────────────────────────────────────────────
//  A DIFFERENT PROJECT FROM THE ACADEMY'S, and that is the whole point.
//  A sign-in code issued here cannot open mystarswim.com, because there
//  is no shared auth for it to open -- not a rule in code that somebody
//  could later relax, but a wall.
//
//  The key below is the PUBLISHABLE one and it belongs in version
//  control: it is served to every browser that loads this page, so
//  hiding it would buy nothing. Everything that matters is enforced in
//  the database instead -- anon holds no privilege on a single table in
//  this project, and its entire reach is ikan_public_info(), which
//  returns what a flyer says.
//
//  The SECRET key is not here and never will be. It lives in the
//  environment's secrets.
// ─────────────────────────────────────────────────────────────────────────
window.APP_CONFIG = {
  supabaseUrl: "https://jwrrvbtlsudbyjeorygp.supabase.co",
  supabaseAnonKey: "sb_publishable_tYzo4sUpZTKgTQMzo7A0XQ_-Jo4lupv"
};
