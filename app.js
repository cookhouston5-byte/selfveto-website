// SelfVeto website — dashboard logic (v2).
//
// Reads the caller's active policy from the same `policy` edge
// function the app and the extension use, and renders it. Two
// settings are editable right here through the policy function's
// user-scoped POST actions: the blocked-websites list
// (set_blocked_sites) and the AI-control flag (set_ai_controlled).
// "Create a new plan" runs the onboarding submit → review →
// approve flow, the same one app setup uses.
// The Connect card manages permanent connect tokens (svag_…) through
// the agent-tokens function: create (shown once, with a QR code for
// phone pairing), list, revoke. The
// browser only ever presents the user's own JWT; the permanent token
// itself is what the user pastes into their AI, and it never expires
// on its own — revoking it here is how access ends.

"use strict";

(function () {
  var states = {
    loading: document.getElementById("state-loading"),
    signedout: document.getElementById("state-signedout"),
    error: document.getElementById("state-error"),
    noplan: document.getElementById("state-noplan"),
    dash: document.getElementById("dash"),
  };
  var currentSession = null;
  var currentPolicy = null;
  var sitesBusy = false;
  var checklistPlan = false;
  var checklistToken = null; // null = not loaded yet
  var aiBusy = false;

  function renderChecklist() {
    var card = document.getElementById("firstrun");
    if (!card) return;
    if (checklistPlan && checklistToken) { card.hidden = true; return; }
    card.hidden = false;
    [["check-plan", checklistPlan], ["check-ai", !!checklistToken]].forEach(function (pair) {
      var li = document.getElementById(pair[0]);
      if (!li) return;
      li.classList.toggle("done", pair[1]);
      li.querySelector(".check-mark").textContent = pair[1] ? "\u2713" : (pair[0] === "check-plan" ? "1" : "2");
      var action = document.getElementById(pair[0] + "-action");
      if (action) action.hidden = pair[1] || (pair[0] === "check-ai" && !checklistPlan);
    });
  }

  function show(name) {
    Object.keys(states).forEach(function (key) {
      states[key].hidden = key !== name;
    });
  }

  // --- formatting -----------------------------------------------------------

  var DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  // daysOfWeek uses the backend convention: 1 = Sunday … 7 = Saturday.
  // An empty list means every day (same rule as the clients).
  function fmtDays(days) {
    if (!Array.isArray(days) || days.length === 0 || days.length === 7) {
      return "Every day";
    }
    var sorted = days.slice().sort(function (a, b) { return a - b; });
    var key = sorted.join(",");
    if (key === "2,3,4,5,6") return "Weekdays";
    if (key === "1,7") return "Weekends";
    return sorted
      .map(function (d) { return DAY_SHORT[d - 1] || ""; })
      .filter(Boolean)
      .join(", ");
  }

  function fmtTime(hhmm) {
    var parts = String(hhmm).split(":");
    var h = Number(parts[0]) || 0;
    var m = Number(parts[1]) || 0;
    var suffix = h >= 12 ? "PM" : "AM";
    var hour = h % 12 || 12;
    return hour + ":" + String(m).padStart(2, "0") + " " + suffix;
  }

  function fmtWindow(w) {
    if (w.start === "00:00" && w.end === "23:59") return "All day";
    return fmtTime(w.start) + " – " + fmtTime(w.end);
  }

  function capitalize(s) {
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
  }

  // Same normalization the backend applies (policy set_blocked_sites,
  // ai-policy, onboarding): trim to a bare lowercase domain — scheme,
  // path, port and trailing dot stripped. Returns null when the input
  // isn't domain-shaped, so the form can complain before any request.
  function normalizeDomain(raw) {
    var site = String(raw == null ? "" : raw)
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/\/.*$/, "")
      .replace(/:\d+$/, "")
      .replace(/\.$/, "");
    if (
      !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(site)
    ) {
      return null;
    }
    return site;
  }

  // Tier from the same fields the app routes on: hard mode wins, then
  // the excuse flow (Standard), otherwise the breathe-or-solve gate
  // (Gentle).
  function tierOf(policy) {
    if (policy.hard_mode) {
      return {
        name: "Hard mode",
        sub: "Money on the line — pay your set price to open early",
      };
    }
    if (policy.excuse_flow_enabled) {
      return {
        name: "Standard",
        sub: "A 45-second pause, then you decide",
      };
    }
    return {
      name: "Gentle",
      sub: "Take a few breaths, then it opens for 15 minutes",
    };
  }

  // --- rendering --------------------------------------------------------------

  function renderPlan(policy) {
    var tier = tierOf(policy);
    document.getElementById("plan-mode").firstChild.textContent = tier.name;
    document.getElementById("plan-mode-sub").textContent = tier.sub;

    var excuse = document.getElementById("plan-excuse");
    excuse.innerHTML = "";
    var excusePill = document.createElement("span");
    excusePill.className = "pill on";
    excusePill.textContent = policy.hard_mode
      ? "Pay to unlock"
      : policy.excuse_flow_enabled ? "45-second pause" : "Breathe first";
    excuse.appendChild(excusePill);

    var penaltyRow = document.getElementById("plan-penalty-row");
    if (policy.hard_mode) {
      penaltyRow.hidden = false;
      var cap =
        policy.daily_penalty_cap_cents != null
          ? " · daily cap " + svMoney(policy.daily_penalty_cap_cents)
          : " · no daily cap set";
      document.getElementById("plan-penalty").textContent =
        svMoney(policy.penalty_amount_cents || 0) + " per open" + cap;
    } else {
      penaltyRow.hidden = true;
    }

    var windows = document.getElementById("plan-windows");
    windows.innerHTML = "";
    var schedules = Array.isArray(policy.schedules) ? policy.schedules : [];
    if (schedules.length === 0) {
      var li = document.createElement("li");
      li.innerHTML = '<span class="empty-note">No blocked windows — your plan runs on daily limits and focus sessions.</span>';
      windows.appendChild(li);
    }
    schedules.forEach(function (w) {
      var li = document.createElement("li");
      var left = document.createElement("span");
      var groups = policy.app_groups || {};
      var who = w.group
        ? " · " + ((groups[w.group] && groups[w.group].label) || w.group) + " only"
        : "";
      left.textContent = (w.date ? "Only on " + w.date : fmtDays(w.daysOfWeek)) + who;
      var right = document.createElement("span");
      right.className = "mins";
      right.textContent = fmtWindow(w);
      li.appendChild(left);
      li.appendChild(right);
      windows.appendChild(li);
    });

    var limits = document.getElementById("plan-limits");
    limits.innerHTML = "";
    var entries = Object.entries(policy.daily_limits_minutes || {});
    if (entries.length === 0) {
      var li2 = document.createElement("li");
      li2.innerHTML = '<span class="empty-note">None set</span>';
      limits.appendChild(li2);
    }
    entries
      .sort(function (a, b) { return a[0].localeCompare(b[0]); })
      .forEach(function (pair) {
        var li = document.createElement("li");
        var left = document.createElement("span");
        left.textContent = capitalize(pair[0]);
        var right = document.createElement("span");
        right.className = "mins";
        right.textContent = pair[1] + " min/day";
        li.appendChild(left);
        li.appendChild(right);
        limits.appendChild(li);
      });

    var aiApps = Array.isArray(policy.blocked_apps) ? policy.blocked_apps : [];
    var aiBlock = document.getElementById("plan-ai-apps-block");
    if (aiApps.length > 0) {
      aiBlock.hidden = false;
      var list = document.getElementById("plan-ai-apps");
      list.innerHTML = "";
      aiApps.forEach(function (app) {
        var li = document.createElement("li");
        li.textContent = app;
        list.appendChild(li);
      });
    } else {
      aiBlock.hidden = true;
    }
  }

  function renderAiControl(policy) {
    var pill = document.getElementById("ai-control-pill");
    var on = policy.ai_controlled === true;
    pill.className = "pill" + (on ? " on" : "");
    pill.textContent = on ? "On" : "Off";
    var toggle = document.getElementById("ai-toggle");
    toggle.setAttribute("aria-checked", on ? "true" : "false");
    toggle.disabled = aiBusy;
    document.getElementById("ai-toggle-label").textContent = on
      ? "AI coach is on"
      : "Turn on your AI coach (recommended)";
  }

  function renderSites(policy) {
    var chips = document.getElementById("site-chips");
    chips.innerHTML = "";
    var sites = Array.isArray(policy.blocked_sites) ? policy.blocked_sites : [];
    document.getElementById("sites-empty").hidden = sites.length > 0;
    sites.forEach(function (site) {
      var li = document.createElement("li");
      var label = document.createElement("span");
      label.textContent = site;
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chip-remove";
      btn.textContent = "×";
      btn.disabled = sitesBusy;
      btn.setAttribute("aria-label", "Remove " + site + " from your blocked websites");
      btn.addEventListener("click", function () { removeSite(site); });
      li.appendChild(label);
      li.appendChild(btn);
      chips.appendChild(li);
    });
    document.getElementById("site-input").disabled = sitesBusy;
    document.getElementById("site-add-btn").disabled = sitesBusy;
  }

  // --- loading ------------------------------------------------------------------

  function renderAll(policy) {
    currentPolicy = policy;
    renderPlan(policy);
    renderAiControl(policy);
    renderSites(policy);
  }

  function sessionEmail() {
    return (currentSession && currentSession.user && currentSession.user.email) || "this account";
  }

  async function load(isRetry) {
    show("loading");
    try {
      var policy = await svFetchPolicy(currentSession.access_token);
      if (!policy) {
        // 404 = signed in, but no plan on THIS account. The common
        // cause is a second email: name the account and offer the
        // switch instead of a bare "no plan yet".
        document.getElementById("noplan-email").textContent = sessionEmail();
        checklistPlan = false;
        renderChecklist();
        loadTokens();
        show("noplan");
        return;
      }
      checklistPlan = true;
      renderChecklist();
      renderAll(policy);
      show("dash");
      loadTokens();
      loadWorkPasses();
    } catch (err) {
      var msg = (err && err.message) || "unknown error";
      // "Failed to fetch" is the browser's opaque network/CORS error —
      // often transient. Retry once automatically before bothering
      // the user, and never present it raw.
      if (!isRetry && /failed to fetch|network/i.test(msg)) {
        await new Promise(function (r) { setTimeout(r, 1200); });
        return load(true);
      }
      document.getElementById("error-detail").textContent =
        (/failed to fetch|network/i.test(msg)
          ? "Couldn't reach SelfVeto — check your connection and try again."
          : "Something went wrong talking to SelfVeto (" + msg + ").") +
        " Your plan on your phone is unaffected.";
      document.getElementById("error-email").textContent = sessionEmail();
      show("error");
    }
  }

  // After a successful write, pull the policy again and re-render so
  // what's on screen is exactly what the backend stored.
  async function refreshPolicy() {
    var policy = await svFetchPolicy(currentSession.access_token);
    if (policy) renderAll(policy);
  }

  // --- blocked-websites editor --------------------------------------------------

  function sitesNote(text, isError) {
    var el = document.getElementById("sites-status");
    el.textContent = text;
    el.className = "copy-status" + (isError ? " error" : "");
  }

  async function saveSites(nextSites, successText) {
    sitesBusy = true;
    renderSites(currentPolicy);
    try {
      await svPostPolicy(currentSession.access_token, {
        type: "set_blocked_sites",
        blocked_sites: nextSites,
      });
      await refreshPolicy();
      sitesNote(successText, false);
    } catch (err) {
      sitesNote(
        "That change didn't save (" + (err.message || "unknown error") +
          "). Your list is unchanged.",
        true,
      );
      renderSites(currentPolicy);
    } finally {
      sitesBusy = false;
      renderSites(currentPolicy);
    }
  }

  function addSite() {
    if (sitesBusy || !currentPolicy) return;
    var input = document.getElementById("site-input");
    var raw = input.value;
    if (!String(raw).trim()) {
      sitesNote("Type a website first — like youtube.com.", true);
      input.focus();
      return;
    }
    var site = normalizeDomain(raw);
    if (!site) {
      sitesNote(
        "That doesn't look like a website domain — try something like youtube.com.",
        true,
      );
      input.focus();
      return;
    }
    var sites = Array.isArray(currentPolicy.blocked_sites)
      ? currentPolicy.blocked_sites.slice()
      : [];
    if (sites.indexOf(site) !== -1) {
      sitesNote(site + " is already on your list.", false);
      input.value = "";
      return;
    }
    sites.push(site);
    input.value = "";
    saveSites(sites, site + " added — your extension picks it up on its next sync.");
  }

  function removeSite(site) {
    if (sitesBusy || !currentPolicy) return;
    var sites = (
      Array.isArray(currentPolicy.blocked_sites) ? currentPolicy.blocked_sites : []
    ).filter(function (s) { return s !== site; });
    saveSites(sites, site + " removed — your extension picks it up on its next sync.");
  }

  // --- AI-control toggle ----------------------------------------------------------

  function aiNote(text, isError) {
    var el = document.getElementById("ai-status");
    el.textContent = text;
    el.className = "copy-status" + (isError ? " error" : "");
  }

  async function toggleAiControl() {
    if (aiBusy || !currentPolicy) return;
    var next = currentPolicy.ai_controlled !== true;
    aiBusy = true;
    renderAiControl(currentPolicy);
    try {
      await svPostPolicy(currentSession.access_token, {
        type: "set_ai_controlled",
        ai_controlled: next,
      });
      await refreshPolicy();
      aiNote(
        next
          ? "AI control is on — a connected AI can now adjust your plan (never your money)."
          : "AI control is off — a connected AI can see your plan but can't change it.",
        false,
      );
    } catch (err) {
      aiNote(
        "That change didn't save (" + (err.message || "unknown error") +
          "). AI control is unchanged.",
        true,
      );
    } finally {
      aiBusy = false;
      renderAiControl(currentPolicy);
    }
  }

  function wireEditors() {
    document
      .getElementById("site-form")
      .addEventListener("submit", function (event) {
        event.preventDefault();
        addSite();
      });
    document
      .getElementById("ai-toggle")
      .addEventListener("click", function () { toggleAiControl(); });
    ["on", "confirm", "off"].forEach(function (mode) {
      document.getElementById("pass-" + mode).addEventListener("click", function () {
        saveWorkPassSettings({ action: "settings", mode: mode });
      });
    });
    document.getElementById("pass-hard").addEventListener("click", function () {
      var on = document.getElementById("pass-hard").getAttribute("aria-checked") !== "true";
      saveWorkPassSettings({ action: "settings", apply_in_hard_mode: on });
    });
  }

  var workPassSnapshot = null;

  function passNote(text, isError) {
    var el = document.getElementById("pass-status");
    el.textContent = text;
    el.className = "copy-status" + (isError ? " error" : "");
  }

  function renderWorkPasses(snapshot) {
    workPassSnapshot = snapshot;
    if (!snapshot) return;
    var mode = (snapshot.settings && snapshot.settings.mode) || "on";
    ["on", "confirm", "off"].forEach(function (value) {
      var button = document.getElementById("pass-" + value);
      button.className = mode === value ? "btn-gold" : "btn-ghost";
    });
    var hard = !!(snapshot.settings && snapshot.settings.apply_in_hard_mode);
    var hardButton = document.getElementById("pass-hard");
    hardButton.setAttribute("aria-checked", hard ? "true" : "false");
    document.getElementById("pass-hard-label").textContent = hard
      ? "Work passes also apply in hard mode"
      : "Hard mode still needs your commitment";
    var list = document.getElementById("pass-list");
    list.innerHTML = "";
    var pending = snapshot.pending || [];
    var active = (snapshot.active || []).filter(function (pass) {
      return Date.parse(pass.expires_at) > Date.now();
    });
    if (pending.length === 0 && active.length === 0) {
      var empty = document.createElement("li");
      empty.textContent = "No work pass open. " +
        (snapshot.remaining_daily_minutes != null
          ? snapshot.remaining_daily_minutes + " minutes left today."
          : "");
      list.appendChild(empty);
    }
    function row(pass, waiting) {
      var li = document.createElement("li");
      var targets = (pass.apps || []).concat(pass.domains || []).join(", ");
      li.textContent = (waiting ? "Waiting: " : "Open: ") + targets + " — " + pass.reason + " ";
      if (waiting) {
        var allow = document.createElement("button");
        allow.type = "button";
        allow.className = "btn-ghost btn-small";
        allow.textContent = "Allow";
        allow.addEventListener("click", function () {
          saveWorkPassSettings({ action: "confirm", id: pass.id });
        });
        var deny = document.createElement("button");
        deny.type = "button";
        deny.className = "btn-ghost btn-small";
        deny.textContent = "No";
        deny.addEventListener("click", function () {
          saveWorkPassSettings({ action: "deny", id: pass.id });
        });
        li.appendChild(allow);
        li.appendChild(deny);
      } else {
        var end = document.createElement("button");
        end.type = "button";
        end.className = "btn-ghost btn-small";
        end.textContent = "End now";
        end.addEventListener("click", function () {
          saveWorkPassSettings({ action: "revoke", id: pass.id });
        });
        li.appendChild(end);
      }
      list.appendChild(li);
    }
    pending.forEach(function (pass) { row(pass, true); });
    active.forEach(function (pass) { row(pass, false); });
  }

  async function loadWorkPasses() {
    try {
      renderWorkPasses(await svWorkPass(currentSession.access_token));
    } catch (err) {
      passNote(err.message || "Couldn't load work passes.", true);
    }
  }

  async function saveWorkPassSettings(payload) {
    try {
      var result = await svWorkPass(currentSession.access_token, payload);
      if (result && result.settings) renderWorkPasses(result);
      else await loadWorkPasses();
      passNote(result && result.message ? result.message : "Saved.", false);
    } catch (err) {
      passNote(err.message || "That didn't save.", true);
    }
  }

  function renderPrompts() {
    var grid = document.getElementById("prompt-grid");
    if (!grid || grid.childElementCount) return;
    // One main prompt only (Houston, 2026-12-17).
    (window.SV_MAIN_AI_PROMPT ? [window.SV_MAIN_AI_PROMPT] : (window.SV_AI_PROMPTS || []).slice(0, 1)).forEach(function (p) {
      var li = document.createElement("li");
      li.className = "prompt-card";
      var tag = document.createElement("span");
      tag.className = "prompt-tag";
      tag.textContent = p.tag;
      var h = document.createElement("strong");
      h.textContent = p.title;
      var t = document.createElement("p");
      t.textContent = "\u201C" + p.text + "\u201D";
      var b = document.createElement("button");
      b.type = "button";
      b.className = "btn-ghost btn-small";
      b.textContent = "Copy prompt";
      b.addEventListener("click", function () {
        svCopyText(p.text)
          .then(function () { b.textContent = "Copied ✓"; })
          .catch(function () { b.textContent = "Select and copy"; })
          .then(function () {
            setTimeout(function () { b.textContent = "Copy prompt"; }, 1800);
          });
      });
      li.appendChild(tag); li.appendChild(h); li.appendChild(t); li.appendChild(b);
      grid.appendChild(li);
    });
  }

  // --- permanent connect tokens -------------------------------------------------
  //
  // The token the user pastes into their AI. Permanent until revoked —
  // no hourly expiry, no re-pairing. Raw token shown exactly once, at
  // creation, together with a QR code encoding the connect link
  // (connect.js; token in the URL fragment only, rendered locally).
  // The list below only ever shows prefix + dates — it cannot
  // re-show a token or its QR code.

  var tokensBusy = false;

  function tokenNote(text, isError) {
    var el = document.getElementById("copy-status");
    el.textContent = text;
    el.className = "copy-status" + (isError ? " error" : "");
  }

  function fmtDate(iso) {
    if (!iso) return "never";
    var d = new Date(iso);
    return isNaN(d.getTime()) ? "never" : d.toLocaleDateString();
  }

  function renderTokens(credentials) {
    var list = document.getElementById("token-list");
    list.innerHTML = "";
    var live = (credentials || []).filter(function (c) { return !c.revoked_at; });
    checklistToken = live.length > 0;
    renderChecklist();
    document.getElementById("tokens-empty").hidden = live.length > 0;
    live.forEach(function (cred) {
      var li = document.createElement("li");
      var info = document.createElement("span");
      info.textContent =
        (cred.name || "Connect token") + " · " + cred.token_prefix + "… · " +
        "created " + fmtDate(cred.created_at) + " · last used " +
        fmtDate(cred.last_used_at);
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn-ghost btn-small";
      btn.textContent = "Revoke";
      btn.addEventListener("click", function () { revokeToken(cred); });
      li.appendChild(info);
      li.appendChild(btn);
      list.appendChild(li);
    });
  }

  async function loadTokens() {
    if (!currentSession) return;
    try {
      var result = await svAgentTokens(currentSession.access_token, {
        action: "list",
      });
      renderTokens(result.credentials);
    } catch (err) {
      tokenNote(
        "Couldn't load your connect tokens (" +
          (err.message || "unknown error") + ").",
        true,
      );
    }
  }

  async function createToken() {
    if (tokensBusy || !currentSession) return;
    tokensBusy = true;
    var btn = document.getElementById("create-token");
    btn.disabled = true;
    try {
      var created = await svAgentTokens(currentSession.access_token, {
        action: "create",
        name: "Connect AI",
      });
      document.getElementById("new-token").textContent = created.token;
      document.getElementById("new-token-row").hidden = false;
      var qrShown = svRenderConnectQr(
        document.getElementById("new-token-qr-img"),
        created.token,
      );
      document.getElementById("new-token-qr").hidden = !qrShown;
      tokenNote(
        "Permanent connect token created — copy it now, it's shown " +
          "once" +
          (qrShown ? ", or scan the QR code with your phone" : "") +
          ". Paste it into your AI with the connector link; it " +
          "keeps working until you revoke it below.",
      );
      loadTokens();
    } catch (err) {
      tokenNote(err.message || "Couldn't create a token — try again.", true);
    } finally {
      tokensBusy = false;
      btn.disabled = false;
    }
  }

  async function revokeToken(cred) {
    if (tokensBusy || !currentSession) return;
    tokensBusy = true;
    try {
      await svAgentTokens(currentSession.access_token, {
        action: "revoke",
        id: cred.id,
      });
      // If the just-created token on screen is the one revoked, clear
      // it and its QR code so nobody scans a dead credential.
      var shown = document.getElementById("new-token").textContent;
      if (shown && shown.slice(0, 12) === cred.token_prefix) {
        document.getElementById("new-token").textContent = "";
        document.getElementById("new-token-row").hidden = true;
        document.getElementById("new-token-qr-img").innerHTML = "";
        document.getElementById("new-token-qr").hidden = true;
      }
      tokenNote(
        "Revoked " + cred.token_prefix + "… — any AI using that token " +
          "is disconnected. Your other tokens still work.",
      );
      loadTokens();
    } catch (err) {
      tokenNote(err.message || "Couldn't revoke that token — try again.", true);
    } finally {
      tokensBusy = false;
    }
  }


  // --- create a new plan ------------------------------------------------------
  // Same onboarding flow as app setup: submit a setup payload, review
  // the draft's plain-language summary, approve to make it active.
  // Approving replaces the current plan (backend updates the active
  // row in place); phone app picks stay phone-side.

  var NEW_PLAN_APPS = [
    ["YouTube", "com.google.android.youtube", "youtube.com"],
    ["Instagram", "com.instagram.android", "instagram.com"],
    ["TikTok", "com.zhiliaoapp.musically", "tiktok.com"],
    ["Facebook", "com.facebook.katana", "facebook.com"],
    ["X", "com.twitter.android", "x.com"],
    ["Reddit", "com.reddit.frontpage", "reddit.com"],
    ["Snapchat", "com.snapchat.android", "snapchat.com"],
    ["Netflix", "com.netflix.mediaclient", "netflix.com"],
    ["Spotify", "com.spotify.music", "spotify.com"],
    ["Twitch", "com.twitch.android.app", "twitch.tv"],
  ];
  var newPlanBusy = false;
  var newPlanDraftId = null;

  function newPlanNote(text, isError) {
    var el = document.getElementById("new-plan-status");
    el.textContent = text;
    el.className = "copy-status" + (isError ? " error" : "");
  }

  function openNewPlan() {
    var card = document.getElementById("new-plan");
    card.hidden = false;
    card.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function closeNewPlan() {
    document.getElementById("new-plan").hidden = true;
    document.getElementById("new-plan-review-box").hidden = true;
    document.getElementById("new-plan-form").hidden = false;
    newPlanDraftId = null;
    newPlanNote("", false);
  }

  function buildNewPlanSetup() {
    var picked = NEW_PLAN_APPS.filter(function (app, i) {
      return document.getElementById("new-plan-app-" + i).checked;
    });
    if (picked.length === 0) return null;
    var labels = {};
    picked.forEach(function (app) { labels[app[1]] = app[0].toLowerCase(); });
    var mode = document.querySelector(
      'input[name="new-plan-mode"]:checked').value;
    var strictness = document.querySelector(
      'input[name="new-plan-strict"]:checked').value;
    var setup = {
      selected_packages: picked.map(function (app) { return app[1]; }),
      selected_labels: labels,
      mode: mode,
      strictness: strictness,
    };
    if (mode === "focus_hours") {
      setup.focus_start = document.getElementById("new-plan-start").value || "09:00";
      setup.focus_end = document.getElementById("new-plan-end").value || "17:00";
    }
    if (mode === "daily_limit") {
      setup.daily_limit_minutes =
        Number(document.getElementById("new-plan-limit").value) || 15;
    }
    if (document.getElementById("new-plan-sites-too").checked) {
      setup.blocked_sites = picked.map(function (app) { return app[2]; });
    }
    // Unchecked: omit blocked_sites entirely so the backend keeps
    // the current website list instead of wiping it.
    if (strictness === "hard") {
      var penalty = Math.round(
        Number(document.getElementById("new-plan-penalty").value) * 100);
      var cap = Math.round(
        Number(document.getElementById("new-plan-cap").value) * 100);
      setup.penalty = {
        amount_cents: penalty > 0 ? penalty : 200,
        daily_cap_cents: cap > 0 ? cap : null,
      };
    }
    return setup;
  }

  async function reviewNewPlan(event) {
    event.preventDefault();
    if (newPlanBusy) return;
    var setup = buildNewPlanSetup();
    if (!setup) {
      newPlanNote("Pick at least one app first.", true);
      return;
    }
    newPlanBusy = true;
    newPlanNote("Building your plan…", false);
    try {
      var result = await svOnboarding(currentSession.access_token, {
        action: "submit",
        setup: setup,
      });
      newPlanDraftId = result.interview_id;
      var lines = (result.draft_policy &&
        result.draft_policy.summary_lines) || [];
      var list = document.getElementById("new-plan-summary");
      list.innerHTML = "";
      lines.forEach(function (line) {
        var li = document.createElement("li");
        li.textContent = line;
        list.appendChild(li);
      });
      document.getElementById("new-plan-form").hidden = true;
      document.getElementById("new-plan-review-box").hidden = false;
      newPlanNote("", false);
    } catch (err) {
      newPlanNote(err.message || "Couldn't build that plan — try again.", true);
    } finally {
      newPlanBusy = false;
    }
  }

  async function approveNewPlan() {
    if (newPlanBusy || !newPlanDraftId) return;
    newPlanBusy = true;
    var status = document.getElementById("new-plan-review-status");
    status.textContent = "Saving your plan…";
    status.className = "copy-status";
    try {
      await svOnboarding(currentSession.access_token, {
        action: "approve",
        interview_id: newPlanDraftId,
      });
      closeNewPlan();
      load();
    } catch (err) {
      status.textContent =
        err.message || "Couldn't save that plan — your current plan is unchanged.";
      status.className = "copy-status error";
    } finally {
      newPlanBusy = false;
    }
  }

  function wireNewPlan() {
    var box = document.getElementById("new-plan-apps");
    NEW_PLAN_APPS.forEach(function (app, i) {
      var label = document.createElement("label");
      var input = document.createElement("input");
      input.type = "checkbox";
      input.id = "new-plan-app-" + i;
      label.appendChild(input);
      label.appendChild(document.createTextNode(" " + app[0]));
      box.appendChild(label);
    });
    document.getElementById("new-plan-open")
      .addEventListener("click", openNewPlan);
    document.getElementById("new-plan-open-noplan")
      .addEventListener("click", openNewPlan);
    document.getElementById("check-plan-btn")
      .addEventListener("click", openNewPlan);
    document.getElementById("new-plan-cancel")
      .addEventListener("click", closeNewPlan);
    document.getElementById("new-plan-form")
      .addEventListener("submit", reviewNewPlan);
    document.getElementById("new-plan-approve")
      .addEventListener("click", approveNewPlan);
    document.getElementById("new-plan-back")
      .addEventListener("click", function () {
        document.getElementById("new-plan-review-box").hidden = true;
        document.getElementById("new-plan-form").hidden = false;
      });
  }

  function wireCopyButtons() {
    document
      .getElementById("copy-connector")
      .addEventListener("click", function () {
        svCopyText(SELFVETO_CONNECTOR_URL)
          .then(function () { tokenNote("Connector link copied — paste it into your AI."); })
          .catch(function () { tokenNote("Copy didn't work — the link is in the box above.", true); });
      });
    document
      .getElementById("create-token")
      .addEventListener("click", function () { createToken(); });
    document
      .getElementById("copy-new-token")
      .addEventListener("click", function () {
        var token = document.getElementById("new-token").textContent;
        if (!token) return;
        svCopyText(token)
          .then(function () {
            tokenNote("Permanent connect token copied — paste it into your AI with the connector link.");
          })
          .catch(function () { tokenNote("Copy didn't work — select the token above and copy it manually.", true); });
      });
  }

  // --- init ---------------------------------------------------------------------

  async function init() {
    document
      .getElementById("signout-btn")
      .addEventListener("click", function () { svSignOut(); });
    document
      .getElementById("retry-btn")
      .addEventListener("click", function () { load(); });
    ["switch-account-btn", "switch-account-error-btn"].forEach(function (id) {
      var btn = document.getElementById(id);
      if (btn) btn.addEventListener("click", function () {
        btn.disabled = true;
        btn.textContent = "Switching…";
        svSwitchAccount().catch(function () { svSignOut(); });
      });
    });

    if (!svSdkReady()) {
      document.getElementById("error-detail").textContent =
        "The sign-in library didn't load — check your connection and refresh the page. Your plan on your phone is unaffected.";
      show("error");
      return;
    }
    if (!svConfigReady()) {
      document.getElementById("error-detail").textContent =
        "Sign-in is being switched on for this page — check back shortly. Your plan on your phone is unaffected.";
      show("error");
      return;
    }

    var result;
    try {
      result = await svGetSession();
    } catch (err) {
      document.getElementById("error-detail").textContent =
        "Couldn't check your sign-in (" + (err.message || "unknown error") + ").";
      show("error");
      return;
    }

    if (!result.session) {
      if (result.error) {
        document.getElementById("signedout-status").textContent =
          "Sign-in didn't finish: " + result.error;
      }
      show("signedout");
      return;
    }

    currentSession = result.session;
    var chip = document.getElementById("user-chip");
    document.getElementById("user-email").textContent =
      (result.session.user && result.session.user.email) || "";
    chip.hidden = false;

    wireCopyButtons();
    wireEditors();
    wireNewPlan();
    load();
  }

  renderPrompts();
  init();
})();
