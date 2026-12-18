// SelfVeto website — QR pairing helpers + connect.html page logic.
//
// Pairing flow: when a permanent connect token (svag_…) is created —
// on the dashboard or in the Android app — we also show a QR code
// encoding:
//
//   https://selfveto.com/connect.html#t=<token>
//
// The token rides in the URL *fragment* only. Fragments are never sent
// to a server, so opening the link does not transmit the token
// anywhere; connect.html reads location.hash locally, shows the
// connector link + token with copy buttons, and scrubs the fragment
// from the address bar. QR rendering is client-side too (vendored
// qrcode.js) — the token never leaves the device that created it
// except inside the QR image the user chooses to scan.
//
// Treat the QR code / connect link like a password: anyone holding it
// can connect an AI to the account until the token is revoked.

"use strict";

var SELFVETO_CONNECT_PAGE_URL = "https://selfveto.com/connect.html";
var SELFVETO_QR_CONNECTOR_URL = "https://selfveto-mcp.onrender.com/mcp";

// svag_ + base64url(32 random bytes) = 43 chars today; stay lenient on
// length so a future longer token still parses, strict on charset.
var SELFVETO_TOKEN_PATTERN = /^svag_[A-Za-z0-9_-]{20,}$/;

function svConnectUrl(token) {
  return SELFVETO_CONNECT_PAGE_URL + "#t=" + encodeURIComponent(token);
}

// Extract the token from a location.hash string ("#t=svag_…" or
// "t=svag_…", possibly alongside other fragment params). Returns the
// token, or null when absent/malformed.
function svParseConnectToken(hash) {
  if (!hash || typeof hash !== "string") return null;
  var fragment = hash.charAt(0) === "#" ? hash.slice(1) : hash;
  var pairs = fragment.split("&");
  for (var i = 0; i < pairs.length; i++) {
    var eq = pairs[i].indexOf("=");
    if (eq === -1) continue;
    if (pairs[i].slice(0, eq) !== "t") continue;
    var raw = pairs[i].slice(eq + 1);
    var token;
    try {
      token = decodeURIComponent(raw).trim();
    } catch (err) {
      return null;
    }
    return SELFVETO_TOKEN_PATTERN.test(token) ? token : null;
  }
  return null;
}

// Render the connect QR for `token` into `element` as inline SVG.
// Returns true on success; false when the vendored qrcode lib is not
// loaded or encoding fails (caller keeps the copy-token path).
function svRenderConnectQr(element, token) {
  if (!element || typeof qrcode !== "function" || !token) return false;
  try {
    var qr = qrcode(0, "M"); // type 0 = auto-size
    qr.addData(svConnectUrl(token));
    qr.make();
    element.innerHTML = qr.createSvgTag(
      6,
      12,
      "QR code to connect your AI to SelfVeto",
      "Scan to connect your AI",
    );
    return true;
  } catch (err) {
    return false;
  }
}

function svConnectCopyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text);
  }
  return new Promise(function (resolve, reject) {
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      if (document.execCommand("copy")) resolve();
      else reject(new Error("copy failed"));
    } catch (err) {
      reject(err);
    } finally {
      document.body.removeChild(ta);
    }
  });
}

// connect.html entry point. No network calls: the token is read from
// the fragment, displayed, and scrubbed from the address bar so it
// doesn't linger in browser history.
function svInitConnectPage() {
  var token = svParseConnectToken(window.location.hash);
  var hasToken = document.getElementById("connect-has-token");
  var noToken = document.getElementById("connect-no-token");
  var status = document.getElementById("connect-status");

  function note(text, isError) {
    if (!status) return;
    status.textContent = text;
    status.className = "copy-status" + (isError ? " error" : "");
  }

  if (!token) {
    if (hasToken) hasToken.hidden = true;
    if (noToken) noToken.hidden = false;
    return;
  }

  if (hasToken) hasToken.hidden = false;
  if (noToken) noToken.hidden = true;

  document.getElementById("connect-connector-url").textContent =
    SELFVETO_QR_CONNECTOR_URL;
  document.getElementById("connect-token").textContent = token;

  // Remove the token from the address bar / history now that we have
  // it. The token stays on this page until you leave it.
  try {
    window.history.replaceState(
      null,
      "",
      window.location.pathname + window.location.search,
    );
  } catch (err) {
    /* file:// or old browser — page still works */
  }

  document
    .getElementById("copy-connect-connector")
    .addEventListener("click", function () {
      svConnectCopyText(SELFVETO_QR_CONNECTOR_URL)
        .then(function () {
          note("Connector link copied — paste it into your AI.");
        })
        .catch(function () {
          note("Copy didn't work — the link is in the box above.", true);
        });
    });
  var promptBtn = document.getElementById("copy-connect-prompt");
  if (promptBtn) {
    promptBtn.addEventListener("click", function () {
      var el = document.getElementById("connect-main-prompt");
      svConnectCopyText(el ? el.textContent.trim() : "")
        .then(function () {
          note("Prompt copied — paste it into your AI and it takes it from there.");
        })
        .catch(function () {
          note("Copy didn't work — select the prompt above and copy it manually.", true);
        });
    });
  }
  document
    .getElementById("copy-connect-token")
    .addEventListener("click", function () {
      svConnectCopyText(token)
        .then(function () {
          note(
            "Permanent connect token copied — paste it into your AI " +
              "with the connector link.",
          );
        })
        .catch(function () {
          note(
            "Copy didn't work — select the token above and copy it manually.",
            true,
          );
        });
    });
}

// Node test harness support (no effect in the browser).
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    SELFVETO_CONNECT_PAGE_URL: SELFVETO_CONNECT_PAGE_URL,
    SELFVETO_QR_CONNECTOR_URL: SELFVETO_QR_CONNECTOR_URL,
    svConnectUrl: svConnectUrl,
    svParseConnectToken: svParseConnectToken,
    svRenderConnectQr: svRenderConnectQr,
  };
}
