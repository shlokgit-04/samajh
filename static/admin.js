/* Samajh Admin Console — strictly server-enforced admin API-key & model management.
   Full API keys are NEVER returned by the backend, logged, or stored in browser storage. */

import { escHtml } from "./safe_md.js";

const $ = (id) => document.getElementById(id);

async function adminApi(path, opts = {}) {
  const options = { credentials: "same-origin", ...opts };
  if (options.body && typeof options.body === "object") {
    options.headers = { "Content-Type": "application/json", ...(options.headers || {}) };
    options.body = JSON.stringify(options.body);
  }
  const res = await fetch(path, options);
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok) {
    throw new Error((data && (data.detail || data.error)) || `Request failed (${res.status})`);
  }
  return data;
}

function showMsg(text, isErr = false) {
  const el = $("admin-msg");
  if (!el) return;
  el.textContent = text;
  el.className = isErr ? "error-note" : "admin-ok";
  el.hidden = !text;
}

export async function refreshAdminOverview() {
  showMsg("");
  const keysList = $("admin-keys-list");
  if (keysList) keysList.innerHTML = '<p class="muted small">Loading status…</p>';
  try {
    const data = await adminApi("/api/admin/overview");
    renderOverview(data);
  } catch (err) {
    showMsg(err.message, true);
    if (keysList) keysList.innerHTML = "";
  }
}

function renderOverview(data) {
  const cfg = data.config || {};
  if ($("adm-provider")) $("adm-provider").value = cfg.preferred_provider || "gemini";
  if ($("adm-gem-primary")) $("adm-gem-primary").value = cfg.primary_model || "";
  if ($("adm-gem-fallback")) $("adm-gem-fallback").value = cfg.fallback_model || "";
  if ($("adm-or-primary")) $("adm-or-primary").value = cfg.openrouter_model || "";
  if ($("adm-or-fallback")) $("adm-or-fallback").value = cfg.openrouter_fallback_model || "";
  if ($("adm-timeout")) $("adm-timeout").value = cfg.timeout_seconds || 18;

  const usage = data.usage || {};
  const summary = data.summary || {};
  if ($("admin-stats-strip")) {
    $("admin-stats-strip").innerHTML = `
      <div class="kpi-mini"><span class="kpi-lbl">Active keys</span><strong>${escHtml(summary.active ?? 0)} / ${escHtml(summary.total ?? 0)}</strong></div>
      <div class="kpi-mini"><span class="kpi-lbl">Cooling / disabled</span><strong>${escHtml(summary.cooling ?? 0)} / ${escHtml(summary.disabled ?? 0)}</strong></div>
      <div class="kpi-mini"><span class="kpi-lbl">AI requests</span><strong>${escHtml(usage.total_requests ?? 0)} (${escHtml(usage.ok_requests ?? 0)} ok)</strong></div>
      <div class="kpi-mini"><span class="kpi-lbl">Avg latency</span><strong>${usage.avg_latency_ms ? escHtml(usage.avg_latency_ms) + " ms" : "—"}</strong></div>
      <div class="kpi-mini"><span class="kpi-lbl">Users</span><strong>${escHtml(data.user_count ?? 0)}</strong></div>
      <div class="kpi-mini"><span class="kpi-lbl">Browser engine</span><strong>${data.browser && data.browser.available ? "Ready" : "Unavailable"}</strong></div>
    `;
  }

  const keys = data.keys || [];
  if ($("admin-keys-list")) {
    $("admin-keys-list").innerHTML = keys.length
      ? keys.map((k) => `
        <div class="adm-key-row">
          <div class="adm-key-info">
            <span class="adm-pill ${escHtml(k.status)}">${escHtml(k.status)}</span>
            <strong>${escHtml(k.label || k.provider)}</strong>
            <span class="mono small muted">${escHtml(k.provider)} · ${escHtml(k.masked)} · ${escHtml(k.source)}</span>
            <span class="small muted">Reqs: ${escHtml(k.stats?.requests ?? 0)} (${escHtml(k.stats?.ok ?? 0)} ok, ${escHtml(k.stats?.errors ?? 0)} err)${k.cooldown_seconds ? ` · cooldown ${k.cooldown_seconds}s` : ""}</span>
            ${k.stats?.last_error ? `<p class="small adm-err">${escHtml(k.stats.last_error)}</p>` : ""}
          </div>
          <div class="adm-key-actions">
            ${k.id ? `
              <button type="button" class="link-btn" data-adm-test="${k.id}">Test</button>
              <button type="button" class="link-btn" data-adm-share="${k.id}" data-share-next="${k.shared_enabled ? "0" : "1"}">${k.shared_enabled ? "Make private" : "Share with services"}</button>
              <button type="button" class="link-btn" data-adm-toggle="${k.id}" data-next="${k.enabled ? "0" : "1"}">${k.enabled ? "Disable" : "Enable"}</button>
              <button type="button" class="link-btn" data-adm-reset="${k.id}">Reset</button>
              <button type="button" class="link-btn danger" data-adm-del="${k.id}">Delete</button>
            ` : '<span class="small muted">Managed by env</span>'}
          </div>
        </div>`).join("")
      : '<p class="muted small">No API keys configured yet. Add a Gemini or OpenRouter key below.</p>';
  }

  const errs = data.recent_errors || [];
  if ($("admin-errors-list")) {
    $("admin-errors-list").innerHTML = errs.length
      ? errs.slice().reverse().slice(0, 10).map((e) =>
          `<div class="adm-log-row"><span class="mono small">${escHtml(e.at)}</span> <span class="adm-pill disabled">${escHtml(e.kind)}</span> <span>${escHtml(e.provider)}/${escHtml(e.model)}: ${escHtml(e.message)}</span></div>`
        ).join("")
      : '<p class="muted small">No provider errors recorded.</p>';
  }

  const audit = data.audit || [];
  if ($("admin-audit-list")) {
    $("admin-audit-list").innerHTML = audit.length
      ? audit.slice(0, 20).map((a) =>
          `<div class="adm-log-row"><span class="mono small">${escHtml(a.at)}</span> <strong>${escHtml(a.action)}</strong> <span class="muted small">${escHtml(a.admin_email)} · ${escHtml(a.target)}</span></div>`
        ).join("")
      : '<p class="muted small">No administrative events yet.</p>';
  }
}

export function initAdminUI() {
  const form = $("admin-add-key-form");
  if (!form) return;

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const provider = $("adm-new-provider").value;
    const label = $("adm-new-label").value.trim();
    const api_key = $("adm-new-key").value.trim();
    const shared_enabled = Boolean($("adm-new-shared")?.checked);
    if (!api_key) return;
    try {
      const res = await adminApi("/api/admin/keys", {
        method: "POST",
        body: { provider, label, api_key, shared_enabled },
      });
      // Immediately wipe key input from DOM.
      $("adm-new-key").value = "";
      $("adm-new-label").value = "";
      if ($("adm-new-shared")) $("adm-new-shared").checked = false;
      showMsg(`Key saved encrypted (${res.masked}). Full key is never shown again.${res.shared_enabled ? " Shared with services." : " Private until you enable sharing."}`);
      await refreshAdminOverview();
    } catch (err) {
      $("adm-new-key").value = "";
      showMsg(err.message, true);
    }
  });

  const cfgForm = $("admin-config-form");
  if (cfgForm) {
    cfgForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await adminApi("/api/admin/config", {
          method: "PUT",
          body: {
            preferred_provider: $("adm-provider").value,
            primary_model: $("adm-gem-primary").value.trim(),
            fallback_model: $("adm-gem-fallback").value.trim(),
            openrouter_model: $("adm-or-primary").value.trim(),
            openrouter_fallback_model: $("adm-or-fallback").value.trim(),
            timeout_seconds: Number($("adm-timeout").value) || 18,
          },
        });
        showMsg("Model configuration updated.");
        await refreshAdminOverview();
      } catch (err) {
        showMsg(err.message, true);
      }
    });
  }

  const keysList = $("admin-keys-list");
  if (keysList) {
    keysList.addEventListener("click", async (e) => {
      const testBtn = e.target.closest("[data-adm-test]");
      const shareBtn = e.target.closest("[data-adm-share]");
      const toggleBtn = e.target.closest("[data-adm-toggle]");
      const resetBtn = e.target.closest("[data-adm-reset]");
      const delBtn = e.target.closest("[data-adm-del]");
      try {
        if (testBtn) {
          showMsg("Testing key with a live request…");
          const res = await adminApi(`/api/admin/keys/${testBtn.dataset.admTest}/test`, { method: "POST" });
          showMsg(
            res.ok
              ? `Live test passed (${res.provider}/${res.model} in ${res.latency_ms} ms).`
              : `Live test failed: ${res.error || res.kind || "unknown error"}`,
            !res.ok
          );
          await refreshAdminOverview();
        } else if (shareBtn) {
          await adminApi(`/api/admin/keys/${shareBtn.dataset.admShare}`, {
            method: "PATCH",
            body: { shared_enabled: shareBtn.dataset.shareNext === "1" },
          });
          showMsg(shareBtn.dataset.shareNext === "1" ? "Key sharing enabled for Samajh services." : "Key set to private (unshared).");
          await refreshAdminOverview();
        } else if (toggleBtn) {
          await adminApi(`/api/admin/keys/${toggleBtn.dataset.admToggle}`, {
            method: "PATCH",
            body: { enabled: toggleBtn.dataset.next === "1" },
          });
          showMsg("Key status updated.");
          await refreshAdminOverview();
        } else if (resetBtn) {
          await adminApi(`/api/admin/keys/${resetBtn.dataset.admReset}/reset`, { method: "POST" });
          showMsg("Key cooldown/error state reset.");
          await refreshAdminOverview();
        } else if (delBtn) {
          if (!window.confirm("Remove this encrypted API key permanently?")) return;
          await adminApi(`/api/admin/keys/${delBtn.dataset.admDel}`, { method: "DELETE" });
          showMsg("Key deleted.");
          await refreshAdminOverview();
        }
      } catch (err) {
        showMsg(err.message, true);
      }
    });
  }

  const closeBtn = $("admin-close");
  if (closeBtn) closeBtn.addEventListener("click", () => { $("admin-overlay").hidden = true; document.body.classList.remove("overlay-open"); });
  const refreshBtn = $("admin-refresh-btn");
  if (refreshBtn) refreshBtn.addEventListener("click", refreshAdminOverview);
}
