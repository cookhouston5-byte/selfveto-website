// SelfVeto website — shared auth + backend client (v2).
//
// Mirrors the other clients in this repo (Android AuthService /
// SelfVetoApi, extension lib/api.js):
//   - Same Supabase project, same GoTrue auth, "Continue with Google"
//     as the primary sign-in.
//   - Every edge-function call presents the user's JWT + the anon key.
//   - GET /functions/v1/policy → the caller's active policy
//     (404 = no plan yet).
//   - POST /functions/v1/policy → two user-scoped writes with the
//     same JWT: { type: "set_blocked_sites", blocked_sites } and
//     { type: "set_ai_controlled", ai_controlled }.
//   - POST /functions/v1/onboarding → create a new plan from the
//     dashboard: { action: "submit", setup } returns a draft to
//     review, { action: "approve", interview_id } makes it the
//     active plan — the same two-step flow the app's setup uses.
//     Agent writes still go through ai-policy with a service
//     credential a browser never holds.
//
// Loaded AFTER the supabase-js CDN script. Plain script, no modules,
// no build step — GitHub Pages serves these files as-is.

"use strict";

// ---------------------------------------------------------------------------
// CONFIG — the one place the parent must finish.
//
// supabaseUrl: the live SelfVeto project (same value as the extension's
//   config.js and the Android app's BuildConfig default).
// anonKey:     the project's ANON / PUBLIC key. It is designed to ship
//   inside clients — the edge functions and row-level security do the
//   real guarding. It is NOT committed anywhere in this repo (the apps
//   receive it via CI secrets, the extension via its options page), so
//   it is a placeholder here too:
//
//   >>> TODO(parent): paste the anon key below before deploying. <<<
//   Find it in the Supabase dashboard → Project Settings → API →
//   "anon public" (same value as the repo's SUPABASE_ANON_KEY secret).
//   Until it is filled in, the site detects the placeholder and shows
//   a friendly "sign-in isn't switched on yet" note instead of a
//   broken button.
// ---------------------------------------------------------------------------
var SELFVETO_SUPABASE_URL = "https://cvtdtkfqbratbvyovrki.supabase.co";
var SELFVETO_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImN2dGR0a2ZxYnJhdGJ2eW92cmtpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYyNDI1OTYsImV4cCI6MjExMTgxODU5Nn0.ofS6rklieWH1FRKxid335YZkacnY4FI7T_FeOMLaaBM";
var SELFVETO_CONNECTOR_URL = "https://selfveto-mcp.onrender.com/mcp";
var SELFVETO_TERMS_KEY = "selfveto_terms_accepted_v1"; // matches legal v1.0

function svConfigReady() {
  return (
    typeof SELFVETO_ANON_KEY === "string" &&
    SELFVETO_ANON_KEY.length > 20 &&
    !SELFVETO_ANON_KEY.includes("PASTE_YOUR")
  );
}

function svSdkReady() {
  return typeof window !== "undefined" && !!window.supabase;
}

// Lazily-created supabase-js client. Session persistence is the SDK
// default (localStorage), and detectSessionInUrl stays on so the
// OAuth redirect back to this site completes the sign-in.
var _svClient = null;
function svClient() {
  if (_svClient) return _svClient;
  if (!svConfigReady() || !svSdkReady()) return null;
  _svClient = window.supabase.createClient(
    SELFVETO_SUPABASE_URL,
    SELFVETO_ANON_KEY,
  );
  return _svClient;
}

// Absolute URL of a sibling page, correct both at the custom-domain
// root (https://selfveto.com/app.html) and under the GitHub Pages
// project path (https://…github.io/selfveto-website/app.html).
function svPageUrl(file) {
  var dir = window.location.pathname.replace(/[^/]*$/, "");
  return window.location.origin + dir + file;
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

// Resolves the current session (or null). Also surfaces an OAuth
// error bounced back in the redirect (e.g. the user closed Google)
// via the returned { error } — callers show it and move on.
async function svGetSession() {
  var client = svClient();
  if (!client) return { session: null, error: null };
  var params = new URLSearchParams(window.location.search);
  var oauthError =
    params.get("error_description") || params.get("error") || null;
  var result = await client.auth.getSession();
  return { session: result.data.session || null, error: oauthError };
}

// "Continue with Google" — the same provider=google GoTrue flow the
// apps run. After Google, Supabase redirects back to `redirectTo`
// (this site — app.html by default, so sign-in lands on the
// dashboard); supabase-js picks the session out of the redirect.
async function svSignInWithGoogle(redirectTo, opts) {
  var client = svClient();
  if (!client) throw new Error("sign-in unavailable");
  var target = redirectTo || svPageUrl("app.html");
  var options = { redirectTo: target };
  // Account-mismatch recovery: force Google's account picker so the
  // user can choose the email their plan actually lives under,
  // instead of silently re-signing into the same wrong account.
  if (opts && opts.selectAccount) {
    options.queryParams = { prompt: "select_account" };
  }
  var result = await client.auth.signInWithOAuth({
    provider: "google",
    options: options,
  });
  if (result.error) throw result.error;
}

// Best-effort server logout; local session is cleared regardless
// (same contract as the extension's svSignOut).
async function svSignOut() {
  var client = svClient();
  if (client) {
    try {
      await client.auth.signOut();
    } catch (e) {
      // Local sign-out is what the user sees; server-side is best-effort.
    }
  }
  window.location.href = svPageUrl("index.html");
}

// Switch accounts: sign out locally, then straight into Google sign-in
// with the account picker forced. Used by the no-plan mismatch banner.
async function svSwitchAccount() {
  var client = svClient();
  if (client) {
    try { await client.auth.signOut(); } catch (e) { /* local clear is what matters */ }
  }
  await svSignInWithGoogle(svPageUrl("app.html"), { selectAccount: true });
}

// ---------------------------------------------------------------------------
// Policy — the app-facing read API (backend/functions/policy).
// ---------------------------------------------------------------------------

// The caller's active policy, or null when they have none yet (404).
// Throws an Error carrying the backend's own words on other failures,
// so the UI can show something friendly instead of a blank page.
async function svFetchPolicy(accessToken) {
  var response = await fetch(
    SELFVETO_SUPABASE_URL + "/functions/v1/policy",
    {
      method: "GET",
      headers: {
        Authorization: "Bearer " + accessToken,
        apikey: SELFVETO_ANON_KEY,
      },
    },
  );
  if (response.status === 404) return null;
  var text = await response.text();
  var parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch (e) {
    // Non-JSON body — fall through to the status-based error.
  }
  if (!response.ok) {
    throw new Error(
      (parsed && parsed.error) || "policy request failed (" + response.status + ")",
    );
  }
  return parsed;
}

// User-scoped policy write (see the POST actions in
// backend/functions/policy): payload is one of
//   { type: "set_blocked_sites", blocked_sites: [...] }
//   { type: "set_ai_controlled", ai_controlled: true|false }
// Resolves with the updated policy (same shape as svFetchPolicy).
// Throws an Error carrying the backend's own words on failure —
// including its 404 "no active policy" — so callers can show them
// and leave the displayed state unchanged.
async function svPostPolicy(accessToken, payload) {
  var response = await fetch(
    SELFVETO_SUPABASE_URL + "/functions/v1/policy",
    {
      method: "POST",
      headers: {
        Authorization: "Bearer " + accessToken,
        apikey: SELFVETO_ANON_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    },
  );
  var text = await response.text();
  var parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch (e) {
    // Non-JSON body — fall through to the status-based error.
  }
  if (!response.ok) {
    throw new Error(
      (parsed && parsed.error) || "policy update failed (" + response.status + ")",
    );
  }
  return parsed;
}

// ---------------------------------------------------------------------------
// Permanent connect tokens — the agent-tokens function.
// ---------------------------------------------------------------------------

// Create / list / revoke the user's permanent connect tokens (svag_…).
// Payload is one of:
//   { action: "create", name? } → { id, token, token_prefix, scopes, hint }
//                                 (the raw token is returned ONCE)
//   { action: "list" }          → { credentials: [...] } (no secrets)
//   { action: "revoke", id }    → { id, revoked: true }
// The caller presents their own session JWT; a token itself can never
// mint or revoke tokens. Throws an Error carrying the backend's words.
async function svAgentTokens(accessToken, payload) {
  var response = await fetch(
    SELFVETO_SUPABASE_URL + "/functions/v1/agent-tokens",
    {
      method: "POST",
      headers: {
        Authorization: "Bearer " + accessToken,
        apikey: SELFVETO_ANON_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    },
  );
  var text = await response.text();
  var parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch (e) {
    // Non-JSON body — report raw text below.
  }
  if (!response.ok) {
    throw new Error(
      (parsed && (parsed.hint || parsed.error)) ||
        text ||
        "token request failed (" + response.status + ")",
    );
  }
  return parsed;
}

// Work passes — GET the list, or POST { action, ... }.
// Throws an Error with the backend's own words.
async function svWorkPass(accessToken, payload) {
  var response = await fetch(
    SELFVETO_SUPABASE_URL + "/functions/v1/work-pass",
    {
      method: payload ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + accessToken,
        apikey: SELFVETO_ANON_KEY,
        "Content-Type": "application/json",
      },
      body: payload ? JSON.stringify(payload) : undefined,
    },
  );
  var text = await response.text();
  var parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch (e) {
    // Non-JSON body — report raw text below.
  }
  if (!response.ok) {
    throw new Error(
      (parsed && (parsed.hint || parsed.error)) ||
        text ||
        "work pass request failed (" + response.status + ")",
    );
  }
  return parsed;
}

// ---------------------------------------------------------------------------
// Small shared helpers
// ---------------------------------------------------------------------------

async function svCopyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  // Fallback for non-secure contexts / older browsers.
  var area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  try {
    document.execCommand("copy");
  } finally {
    document.body.removeChild(area);
  }
}

function svMoney(cents) {
  return "$" + (cents / 100).toFixed(2);
}

// ---------------------------------------------------------------------------
// Create a new plan — the onboarding function, same flow as app setup.
// Payload is one of:
//   { action: "submit", setup: { selected_packages, selected_labels,
//       mode, focus_start, focus_end, daily_limit_minutes, strictness,
//       blocked_sites?, penalty? } } → { interview_id, draft_policy }
//   { action: "approve", interview_id } → { policy } (now active)
//   { action: "discard", interview_id }
// Nothing is enforced until approve; submit only stores a draft.
// ---------------------------------------------------------------------------
async function svOnboarding(accessToken, payload) {
  var response = await fetch(
    SELFVETO_SUPABASE_URL + "/functions/v1/onboarding",
    {
      method: "POST",
      headers: {
        Authorization: "Bearer " + accessToken,
        apikey: SELFVETO_ANON_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    },
  );
  var text = await response.text();
  var parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch (e) {
    // Non-JSON body — fall through to the status-based error.
  }
  if (!response.ok) {
    throw new Error(
      (parsed && (parsed.hint || parsed.error)) ||
        "plan request failed (" + response.status + ")",
    );
  }
  return parsed;
}
