/* ============================================================
   Samajh — Built-in Diagnostics & Safe Report Exporter
   Zero secrets, tokens, document contents, or user PII exposed.
   ============================================================ */

import { escHtml } from "./safe_md.js";
import { t } from "./i18n.js";

let lastDiag = null;
let lastChecks = null;

function pill(ok, yesLabel = "Working", noLabel = "Unavailable") {
  return ok
    ? `<span class="adm-pill active">${escHtml(yesLabel)}</span>`
    : `<span class="adm-pill">${escHtml(noLabel)}</span>`;
}

export async function refreshDiagnostics(api, getLang) {
  const host = document.getElementById("diag-summary-grid");
  const adv = document.getElementById("diag-advanced-body");
  if (!host) return;
  const lang = getLang();
  try {
    const d = await api("/api/system/diagnostics");
    lastDiag = d;
    const s = d.summary || {};
    const online = navigator.onLine !== false;
    host.innerHTML = `
      <div class="diag-row"><span>Samajh</span>${pill(s.samajh_working)}</div>
      <div class="diag-row"><span>${escHtml(t(lang, "diag.browser"))}</span>${pill(s.browser_available, "Ready", "Unavailable")}</div>
      <div class="diag-row"><span>${escHtml(t(lang, "diag.sarthi"))}</span>${pill(s.sarthi_ai_available, "AI ready", "Local mode")}</div>
      <div class="diag-row"><span>${escHtml(t(lang, "diag.vault"))}</span>${pill(s.vault_available)}</div>
      <div class="diag-row"><span>${escHtml(t(lang, "diag.network"))}</span>${pill(online, "Online", "Offline")}</div>
      <div class="diag-row"><span>Google Sign-In</span>${pill(s.auth_google_ready, "Configured", "Not set")}</div>
      <div class="diag-row"><span>Email OTP</span>${pill(s.auth_otp_ready, "Configured", "Not set")}</div>`;
    if (adv) {
      const a = d.advanced || {};
      adv.innerHTML = `
        <p class="mono small">Version: ${escHtml(d.version)} (${escHtml(d.channel)}) · OS: ${escHtml(a.os)} · Python: ${escHtml(a.python)}</p>
        <p class="mono small">DB: ${escHtml(a.db_backend)} (${a.db_ok ? "ok" : "error"}) · Browser: ${escHtml(a.browser_engine)}</p>
        <p class="mono small">Active sessions/tabs: ${a.active_browser_sessions}/${a.active_browser_tabs} · AI keys active: ${a.ai_keys_active}/${a.ai_keys_total}</p>
        <p class="mono small">Repo: ${escHtml(a.update_repo)} · Checked: ${escHtml(a.checked_at)}</p>`;
    }
  } catch {
    host.innerHTML = `<p class="muted small">${escHtml(t(lang, "err.reach"))}</p>`;
  }
}

export async function runHealthChecks(api, toast) {
  const out = document.getElementById("diag-checks-out");
  try {
    const res = await api("/api/system/diagnostics/run-check?target=all", { method: "POST" });
    lastChecks = res;
    const CHECK_LABELS = {
      database: "Database",
      ssrf_guard: "SSRF guard",
      browser_engine: "Browser engine",
      vault_catalogue: "Vault catalogue",
      sensitive_field_block: "Sensitive field block",
    };
    if (out) {
      out.hidden = false;
      out.innerHTML = (res.checks || []).map((c) =>
        `<div class="diag-row"><span>${escHtml(CHECK_LABELS[c.name] || c.name.replace(/_/g, " "))}</span>${pill(c.ok, "Pass", "Note")} <span class="muted small">${escHtml(c.detail)}</span></div>`
      ).join("");
    }
    toast(res.ok ? "Health checks passed." : "Checks finished with notes.");
  } catch (err) {
    toast(err.message);
  }
}

export function exportSafeDiagnosticReport(toast) {
  const report = {
    generated_at: new Date().toISOString(),
    online: navigator.onLine !== false,
    user_agent: navigator.userAgent,
    diagnostics: lastDiag,
    checks: lastChecks,
    note: "Redacted diagnostic report. Contains zero API keys, tokens, passwords, or document contents.",
  };
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "samajh-diagnostic-report.json";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast("Safe diagnostic report downloaded.");
}
