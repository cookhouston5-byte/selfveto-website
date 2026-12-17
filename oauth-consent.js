// SelfVeto — OAuth consent page (one-tap AI connect).
//
// The MCP server's /oauth/authorize redirects here with ONLY an
// opaque request id. This page:
//   1. asks the MCP server who is asking (client name + redirect
//      host) so the user approves something concrete;
//   2. signs the user in with Google if needed (same flow as the
//      dashboard, returning to this exact URL so the request id
//      survives);
//   3. on Approve, mints a permanent connect token through the
//      backend agent-tokens function with the user's own session,
//      and hands it to the MCP server's /oauth/complete in a POST
//      body — the token never appears in a URL, is never displayed,
//      and is never stored by this page;
//   4. follows the returned redirect back to the AI client, which
//      exchanges its authorization code for the token server-side.
// Deny completes the request with access_denied instead.
//
// All server-supplied strings are inserted with textContent only.

"use strict";

function svMcpOrigin() {
  // SELFVETO_CONNECTOR_URL is https://selfveto-mcp.onrender.com/mcp
  var connectorUrl =
    typeof SELFVETO_CONNECTOR_URL === "string" && SELFVETO_CONNECTOR_URL
      ? SELFVETO_CONNECTOR_URL
      : "https://selfveto-mcp.onrender.com/mcp";
  return new URL(connectorUrl).origin;
}

function svConsentShow(id) {
  ["consent-loading", "consent-signin", "consent-approve", "consent-error"].forEach(
    function (panelId) {
      var el = document.getElementById(panelId);
      if (el) el.hidden = panelId !== id;
    },
  );
}

function svConsentError(message) {
  if (message) {
    document.getElementById("consent-error-text").textContent = message;
  }
  svConsentShow("consent-error");
}

async function svOAuthComplete(requestId, payload) {
  var response = await fetch(svMcpOrigin() + "/oauth/complete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(Object.assign({ request_id: requestId }, payload)),
  });
  var parsed = null;
  try {
    parsed = await response.json();
  } catch (e) {
    // Non-JSON body — handled by the status check below.
  }
  if (!response.ok || !parsed || !parsed.redirect_url) {
    throw new Error(
      "Couldn't finish connecting (" + response.status + "). " +
        "Go back to your AI app and try adding the connector again.",
    );
  }
  return parsed.redirect_url;
}

async function svInitOAuthConsentPage() {
  var requestId = new URLSearchParams(window.location.search).get("request");
  if (!requestId) {
    svConsentError(
      "This page finishes connecting your AI when you add the SelfVeto " +
        "connector in Claude, Grok, or Muse. Add the connector link there " +
        "and you'll land back here to approve.",
    );
    return;
  }

  // Who is asking? (Also validates the request is still live.)
  var info;
  try {
    var response = await fetch(
      svMcpOrigin() + "/oauth/request/" + encodeURIComponent(requestId),
    );
    if (!response.ok) throw new Error("expired");
    info = await response.json();
  } catch (e) {
    svConsentError();
    return;
  }
  var clientName = info.client_name || "Your AI";
  document.getElementById("signin-client-name").textContent = clientName;
  document.getElementById("approve-client-name").textContent = clientName;
  document.getElementById("approve-redirect-host").textContent =
    info.redirect_host || "your AI app";

  var sessionResult = await svGetSession();
  var session = sessionResult.session;
  if (!session) {
    svConsentShow("consent-signin");
    if (sessionResult.error) {
      document.getElementById("signin-status").textContent =
        "Sign-in didn't finish: " + sessionResult.error;
    }
    document
      .getElementById("consent-signin-btn")
      .addEventListener("click", async function () {
        try {
          // Return to this exact URL (request id included) after Google.
          await svSignInWithGoogle(window.location.href);
        } catch (e) {
          document.getElementById("signin-status").textContent =
            "Couldn't start sign-in. Try again in a moment.";
        }
      });
    return;
  }

  document.getElementById("approve-email").textContent =
    (session.user && session.user.email) || "your account";
  svConsentShow("consent-approve");

  var approveBtn = document.getElementById("consent-approve-btn");
  var denyBtn = document.getElementById("consent-deny-btn");
  var status = document.getElementById("approve-status");

  approveBtn.addEventListener("click", async function () {
    approveBtn.disabled = true;
    denyBtn.disabled = true;
    status.textContent = "Connecting…";
    try {
      var created = await svAgentTokens(session.access_token, {
        action: "create",
        name: clientName + " (one-tap connect)",
      });
      var redirectUrl = await svOAuthComplete(requestId, {
        access_token: created.token,
      });
      window.location.href = redirectUrl;
    } catch (e) {
      approveBtn.disabled = false;
      denyBtn.disabled = false;
      status.textContent =
        (e && e.message) ||
        "Couldn't finish connecting. Go back to your AI app and try again.";
    }
  });

  denyBtn.addEventListener("click", async function () {
    approveBtn.disabled = true;
    denyBtn.disabled = true;
    status.textContent = "Denying…";
    try {
      window.location.href = await svOAuthComplete(requestId, { denied: true });
    } catch (e) {
      status.textContent =
        "Couldn't send the denial — just close this tab; nothing was connected.";
    }
  });
}
