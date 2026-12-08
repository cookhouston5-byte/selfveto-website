# SelfVeto website

The web home of SelfVeto — a static site (plain HTML/CSS/vanilla JS, no build step) styled to match the app's navy/gold Moai design system: palette `#0C1019` / `#141A29` / `#232C42` / gold `#C6A15B`, hexagon motif, bold headings, glowing gold buttons, rounded cards.

## What v2 is

- **`index.html`** — landing page (hero, the three tiers, connect-your-AI and VC for Web panels) plus the sign-in card: the same Terms + Privacy agreement gate as the app, then **Continue with Google** (Apple sign-in is noted as coming later — no fake button). Signed-in visitors see a shortcut to their dashboard.
- **`app.html` + `app.js`** — the signed-in **dashboard**:
  - **Your plan**, read live from the same backend the app uses: mode/tier, excuse flow, hard-mode penalty, blocked windows, daily limits, and any apps the user's AI has blocked outright.
  - **Connect your AI** — the connector URL (`https://selfveto-mcp.onrender.com/mcp`) with a copy button, a **Copy my connect token** button (copies the current session's access token, with the app's ~1-hour expiry note), and a working **AI-control toggle** (see "Backend notes" below).
  - **Websites you block** — the policy's `blocked_sites`, shown as removable chips with an add-domain form, plus a note that the VC for Web extension enforces the list. Editable here (see "Backend notes" below); plan structure (windows, limits, tier) still changes in the app.
  - **Get the extension** — what VC for Web does and the load-unpacked install steps; pairing = signing in with the same Google account.
- **`auth.js`** — shared config + Supabase client + the `policy` fetch (`svFetchPolicy`) and the user-scoped `policy` writes (`svPostPolicy`). Uses the supabase-js v2 UMD build from CDN; session persistence is the SDK default. Every failure state (signed out, no plan yet, load error, sign-in not configured) renders a friendly panel — never a blank page.
- **`terms.html` / `privacy.html`** — the full Terms of Service and Privacy Policy (from `../legal/TERMS.md` / `PRIVACY.md`), unchanged apart from a Dashboard nav link.
- **`icon.png`** — the Moai icon (`../branding/selfveto-icon-moai.png`), logo and favicon.

## Config TODO — anon key (required before sign-in works)

The Supabase **anon/public key is not committed anywhere in this repo** (Android gets it from CI secrets, iOS/extension use placeholders), so `auth.js` ships with:

```js
var SELFVETO_ANON_KEY = "PASTE_YOUR_SUPABASE_ANON_KEY";
```

Paste the real key there (Supabase dashboard → Project Settings → API → "anon public"; same value as the repo's `SUPABASE_ANON_KEY` secret). Until then the site detects the placeholder and shows a friendly "sign-in is being switched on" note instead of a broken sign-in. The key is designed to ship in clients — it is **not** the service-role key; never put the service-role key in this folder.

## Config TODO — Supabase redirect URLs (required before sign-in works)

In the Supabase dashboard → **Authentication → URL Configuration**:

- **Site URL:** `https://selfveto.com`
- **Redirect URLs** — add each of these (the OAuth flow returns to `app.html` after Google; the github.io copies cover the pre-DNS / fallback address):

```
https://selfveto.com/
https://selfveto.com/index.html
https://selfveto.com/app.html
https://cookhouston5-byte.github.io/selfveto-website/
https://cookhouston5-byte.github.io/selfveto-website/index.html
https://cookhouston5-byte.github.io/selfveto-website/app.html
```

(Equivalently, the wildcard forms `https://selfveto.com/**` and `https://cookhouston5-byte.github.io/selfveto-website/**` cover all three paths each.) The Google provider must be enabled in the same dashboard — it already is, for the apps. The extension's `https://alancddibghaaldbokfhfpldbbocifbg.chromiumapp.org/` redirect is separate and already listed.

## Hosting

Hosted on GitHub Pages from the `cookhouston5-byte/selfveto-website` repo with the custom domain **selfveto.com** (DNS records live in Porkbun). Plain static files only — no build step, nothing server-side. Once live, `https://selfveto.com/privacy.html` is the privacy policy URL for the Google Play listing and the Google OAuth consent screen, and `https://selfveto.com/` is the homepage URL both need.

## Backend notes

The dashboard's two editable settings go through **user-scoped write actions on the `policy` function** — the caller presents their own Supabase JWT (exactly as for the function's GET), and each action updates only that user's own active policy:

- `POST /functions/v1/policy` with `{ "type": "set_blocked_sites", "blocked_sites": [...] }` — replaces `blocked_sites`. Validation is the same normalization `ai-policy`/`onboarding` apply: lowercase, strip protocol/path/port/trailing dot, domain-shape regex, dedupe, 500-entry cap. Returns the updated policy (same shape as GET); 404 when there is no active policy; 400 on malformed input.
- `POST /functions/v1/policy` with `{ "type": "set_ai_controlled", "ai_controlled": true|false }` — flips only the `ai_controlled` flag. Same return/404 contract; 400 when `ai_controlled` isn't a boolean.

Hard rules baked into those actions: they can never touch `penalty_amount_cents`, `hard_mode`, `daily_penalty_cap_cents`, or deposit fields, and a user JWT can only ever affect that user's own policy (the update is keyed on the JWT's user id + `is_active`).

What still does **not** happen from the website, by design:

- `ai-policy` — the agent-facing writer of `blocked_sites` / `blocked_apps` / `ai_controlled` / limits — requires the **service-role key** as its bearer token. The MCP server holds that credential; a browser must never hold that key, so the website cannot (and does not) call it.
- `onboarding` approve can write `blocked_sites`, but only by rebuilding the entire policy from a fresh setup payload — the dashboard deliberately doesn't use it for edits.
- Plan structure — blocked windows, daily limits, tier/strictness, penalty setup — changes in the SelfVeto app (or via a connected AI for the fields `ai-policy` allows).
