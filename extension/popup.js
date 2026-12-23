/* Samajh MV3 Popup Controller — Zero-Knowledge local decrypt + explicit consent. */

import { decryptApprovedEnvelopeFields } from "./crypto.js";
import { matchApprovedFieldsToDom } from "./field_matcher.js";

const $ = (id) => document.getElementById(id);

let pendingSession = null; // RAM only — wiped on cancel, fill, or popup close

function showStatus(msg, isError = false) {
  const el = $("status");
  if (!el) return;
  el.textContent = msg;
  el.className = `status${isError ? " err" : ""}`;
  el.hidden = false;
}

function wipePending() {
  pendingSession = null;
  if ($("pw-input")) $("pw-input").value = "";
  if ($("matched-list")) $("matched-list").textContent = "";
  $("step-review").hidden = true;
  $("step-input").hidden = false;
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tabs || !tabs[0] || !tabs[0].id || !tabs[0].url) {
    throw new Error("Could not read the active browser tab.");
  }
  return tabs[0];
}

async function ensureContentScript(tabId) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
}

$("verify-btn")?.addEventListener("click", async () => {
  $("status").hidden = true;
  const rawEnv = $("env-input").value.trim();
  const pw = $("pw-input").value;
  if (!rawEnv) { showStatus("Paste the encrypted Transfer Envelope from Samajh Vault.", true); return; }

  let env;
  try { env = JSON.parse(rawEnv); } catch { showStatus("Envelope JSON is invalid.", true); return; }

  try {
    const tab = await getActiveTab();
    const dec = await decryptApprovedEnvelopeFields(env, pw, tab.url);
    // Wipe passphrase input immediately after decryption.
    $("pw-input").value = "";

    await ensureContentScript(tab.id);
    const scanRes = await chrome.tabs.sendMessage(tab.id, { type: "SAMAJH_SCAN_FIELDS" });
    if (!scanRes || !scanRes.ok) throw new Error("Could not inspect form fields on this page.");

    if (scanRes.origin !== dec.destinationOrigin) {
      throw new Error(`Origin changed to ${scanRes.origin}. Expected ${dec.destinationOrigin}.`);
    }

    const match = matchApprovedFieldsToDom(dec.approvedFields, scanRes.descriptors);
    pendingSession = {
      tabId: tab.id,
      expectedOrigin: dec.destinationOrigin,
      matched: match.matched,
    };

    $("review-meta").textContent = `Origin verified: ${dec.destinationOrigin} · ${match.matched.length} field(s) matched`;
    const list = $("matched-list");
    list.textContent = "";
    if (!match.matched.length) {
      const p = document.createElement("p");
      p.className = "small muted";
      p.textContent = "No matching inputs detected on this page.";
      list.appendChild(p);
    } else {
      for (const m of match.matched) {
        const row = document.createElement("div");
        row.className = "item";
        const k = document.createElement("span");
        k.textContent = m.targetLabel || m.fieldKey;
        const v = document.createElement("code");
        v.textContent = m.maskedPreview;
        row.appendChild(k);
        row.appendChild(v);
        list.appendChild(row);
      }
    }
    $("unmatched-box").textContent = match.unmatchedVaultFields.length
      ? `Unmatched approved fields: ${match.unmatchedVaultFields.join(", ")}`
      : "";
    $("blocked-box").textContent = match.blocked.length
      ? `Blocked (never autofilled): ${match.blocked.length} sensitive control(s) skipped.`
      : "";

    $("step-input").hidden = true;
    $("step-review").hidden = false;
  } catch (err) {
    wipePending();
    showStatus(err.message || "Verification or decryption failed.", true);
  }
});

$("fill-btn")?.addEventListener("click", async () => {
  if (!pendingSession || !pendingSession.matched.length) {
    showStatus("Nothing matched to fill.", true);
    return;
  }
  const session = pendingSession;
  try {
    const res = await chrome.tabs.sendMessage(session.tabId, {
      type: "SAMAJH_FILL_APPROVED",
      expectedOrigin: session.expectedOrigin,
      assignments: session.matched.map((m) => ({ domKey: m.domKey, fieldKey: m.fieldKey, value: m.value })),
    });
    wipePending();
    if (!res || !res.ok) {
      showStatus(res?.error || "Autofill aborted.", true);
      return;
    }
    $("clear-page-btn").hidden = false;
    showStatus(`Filled ${res.filled.length} approved field(s). Review and submit manually.`);
  } catch (err) {
    wipePending();
    showStatus(err.message || "Could not send values to tab.", true);
  }
});

$("cancel-btn")?.addEventListener("click", () => {
  wipePending();
  showStatus("Cancelled. Decrypted values wiped from extension memory.");
});

$("clear-page-btn")?.addEventListener("click", async () => {
  try {
    const tab = await getActiveTab();
    await chrome.tabs.sendMessage(tab.id, { type: "SAMAJH_CLEAR_FILLED" });
    $("clear-page-btn").hidden = true;
    showStatus("Cleared autofilled values from active tab.");
  } catch { /* ignore */ }
});

window.addEventListener("unload", wipePending);
