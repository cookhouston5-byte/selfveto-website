// SelfVeto website — dashboard logic (v2).
//
// Reads the caller's active policy from the same `policy` edge
// function the app and the extension use, and renders it. Plan
// structure (windows, limits, tier) is still the app's job, but two
// settings are editable right here through the policy function's
// user-scoped POST actions: the blocked-websites list
// (set_blocked_sites) and the AI-control flag (set_ai_controlled).
// Agent writes still go through ai-policy with a service
// credential; the browser only ever presents the user's own JWT.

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
  var aiBusy = false;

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
        sub: "Write your reason, 45-second cooldown, then you decide",
      };
    }
    return {
      name: "Gentle",
      sub: "Breathe or solve a quick problem, then it opens for 15 minutes",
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
    excusePill.className = "pill" + (policy.excuse_flow_enabled ? " on" : "");
    excusePill.textContent = policy.excuse_flow_enabled ? "On" : "Off";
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
      left.textContent = fmtDays(w.daysOfWeek);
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
      ? "AI control is on"
      : "Turn AI control on";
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

  async function load() {
    show("loading");
    try {
      var policy = await svFetchPolicy(currentSession.access_token);
      if (!policy) {
        show("noplan");
        return;
      }
      renderAll(policy);
      show("dash");
    } catch (err) {
      document.getElementById("error-detail").textContent =
        "Something went wrong talking to SelfVeto (" +
        (err.message || "unknown error") +
        "). Your plan on your phone is unaffected.";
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
  }

  function wireCopyButtons() {
    var status = document.getElementById("copy-status");
    function note(text) {
      status.textContent = text;
    }
    document
      .getElementById("copy-connector")
      .addEventListener("click", function () {
        svCopyText(SELFVETO_CONNECTOR_URL)
          .then(function () { note("Connector link copied — paste it into your AI."); })
          .catch(function () { note("Copy didn't work — the link is in the box above."); });
      });
    document
      .getElementById("copy-token")
      .addEventListener("click", function () {
        if (!currentSession || !currentSession.access_token) {
          note("No token available right now — sign in again and come back to this card.");
          return;
        }
        svCopyText(currentSession.access_token)
          .then(function () { note("Connect token copied."); })
          .catch(function () { note("Copy didn't work — try again."); });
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
    load();
  }

  init();
})();
