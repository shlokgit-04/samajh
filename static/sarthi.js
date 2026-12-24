/* ============================================================
   Samajh Sarthi — Agentic Multi-Tab Browser Workspace Controller
   Connects:
   - Multi-tab isolated Chromium backend (/api/sarthi/browser/*)
   - Live SSE agent execution engine (/api/sarthi/agent/tasks/*)
   - Client-side E2EE Profile + Zero-Knowledge Vault Bridge (sarthi_bridge.js)
   - Preserved encrypted chat history (/api/sarthi/conversations/*)
   - Preserved Document Reader sub-tab

   Strict CSP, zero inline event handlers, safe DOM escaping everywhere.
   Never logs plaintext sensitive values or encryption keys.
   ============================================================ */

import { escHtml, renderMarkdown, safeUrl } from "./safe_md.js";
import {
  approveAndRedeemVaultDoc,
  buildApprovedFillPayload,
  clearBridgeMemory,
  createBridgeState,
  getSafeProfileKeys,
  getVaultBridgeSummary,
  resolvePreviewRows,
  revokeGrantAndPurgeFields,
  wipeBridgeForOriginChange,
} from "./sarthi_bridge.js";

const $ = (id) => document.getElementById(id);

const sarthi = {
  conversations: [],
  activeConvId: null,
  messages: [],
  streaming: false,
  abortCtrl: null,
  activeTaskId: null,
  lastUserMsg: "",
  attachment: null,

  // Browser workspace state
  browserAvailable: false,
  browserReason: "",
  sessionId: null,
  activeTabId: "",
  tabs: [],
  origin: "",
  currentUrl: "",
  trust: null,
  gates: [],
  downloads: [],
  manualControl: false,
  blockedEvents: [],

  // Form inspection & live bridge state
  analyzedFields: [],
  vaultSuggestions: [],
  fillResults: new Map(), // ref -> { status, verified, reason }
  bridge: createBridgeState(),

  // Live activity timeline (real backend events only)
  activity: [],
  activityExpanded: false,
  pendingApproval: null, // { kind, ref, reason, tabId, origin }

  // UI view state
  activeSideTab: "agent", // "agent" | "fields" | "reader"
  mobView: "browser",     // "browser" | "agent" | "fields" | "activity" | "reader"

  // Injected host deps
  getLang: () => "en",
  getUser: () => null,
  toast: () => {},
  speak: () => {},
  openAuth: () => {},
  getVaultDocs: () => [],
};

async function sApi(path, opts = {}) {
  const options = { credentials: "same-origin", ...opts };
  if (options.body && typeof options.body === "object" && !(options.body instanceof FormData)) {
    options.headers = { "Content-Type": "application/json", ...(options.headers || {}) };
    options.body = JSON.stringify(options.body);
  }
  const res = await fetch(path, options);
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  if (!res.ok) {
    const err = new Error((data && (data.detail || data.error || data.reason)) || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function makeIdemKey(prefix = "run") {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function trustClass(kind) {
  if (kind === "official_gov") return "gov";
  if (kind === "gov_affiliated") return "aff";
  if (kind === "private") return "priv";
  if (kind === "unverified") return "bad";
  return "";
}

function shortHost(url) {
  try {
    const u = new URL(url);
    return u.hostname || url;
  } catch {
    return url === "about:blank" || !url ? "New tab" : String(url).slice(0, 24);
  }
}

/* ============================== Activity Timeline ============================== */

function pushActivity({ stage, label, detail = "", status = "done", tabId = "", at = "" }) {
  sarthi.activity.push({
    stage: String(stage || "event"),
    label: String(label || ""),
    detail: String(detail || ""),
    status: String(status || "done"),
    tabId: String(tabId || sarthi.activeTabId || ""),
    at: at ? at.slice(11, 19) : new Date().toISOString().slice(11, 19),
  });
  if (sarthi.activity.length > 80) {
    sarthi.activity = sarthi.activity.slice(-80);
  }
  renderActivity();
}

function renderActivity() {
  const toggle = $("sw-activity-toggle");
  const stateEl = $("sw-activity-state");
  const detailEl = $("sw-activity-detail");
  const dot = $("sw-activity-dot");
  const stopBtn = $("sw-activity-stop");
  const body = $("sw-activity-body");

  if (toggle) toggle.textContent = `Activity (${sarthi.activity.length})`;
  if (stopBtn) stopBtn.hidden = !sarthi.streaming;

  const latest = sarthi.activity[sarthi.activity.length - 1];
  if (latest) {
    if (stateEl) stateEl.textContent = latest.label || latest.stage;
    if (detailEl) detailEl.textContent = latest.detail || (sarthi.origin ? `${sarthi.activeTabId} · ${sarthi.origin}` : "");
    if (dot) {
      dot.className = "sw-dot " + (
        latest.status === "running" ? "run" :
        latest.status === "waiting" ? "priv" :
        latest.status === "blocked" || latest.status === "error" ? "bad" :
        "gov"
      );
    }
  } else {
    if (stateEl) stateEl.textContent = "Ready";
    if (detailEl) detailEl.textContent = "Open a website or send an instruction to Sarthi";
    if (dot) dot.className = "sw-dot";
  }

  if (!body) return;
  if (!sarthi.activity.length) {
    body.innerHTML = '<p class="small" style="color:#7086a2">No execution events yet. Every event shown here comes from an actual backend browser or permission action.</p>';
    return;
  }
  body.innerHTML = [...sarthi.activity].reverse().map((ev) => `
    <div class="sw-event-row is-${escHtml(ev.status)}">
      <span class="sw-event-time">${escHtml(ev.at)}</span>
      <span class="sw-event-tab">${escHtml(ev.tabId || "session")}</span>
      <span><strong class="sw-event-stage">${escHtml(ev.label || ev.stage)}</strong>${ev.detail ? ` — ${escHtml(ev.detail)}` : ""}</span>
      <span class="sw-event-status">${escHtml(ev.status)}</span>
    </div>`).join("");
}

function toggleActivity(forceState = null) {
  sarthi.activityExpanded = forceState === null ? !sarthi.activityExpanded : Boolean(forceState);
  const body = $("sw-activity-body");
  const toggle = $("sw-activity-toggle");
  if (body) body.hidden = !sarthi.activityExpanded;
  if (toggle) toggle.setAttribute("aria-expanded", String(sarthi.activityExpanded));
}

/* ============================== Conversations ============================== */

export async function refreshConversations() {
  const listEl = $("sarthi-conv-list");
  if (!listEl) return;
  const user = sarthi.getUser();
  if (!user) {
    sarthi.conversations = [];
    listEl.innerHTML = '<p class="small muted">Sign in to save conversation history across sessions.</p>';
    renderRecentOnDashboard();
    return;
  }
  try {
    const data = await sApi("/api/sarthi/conversations");
    sarthi.conversations = data.conversations || [];
    renderConversationList();
    renderRecentOnDashboard();
  } catch {
    listEl.innerHTML = '<p class="small muted">Could not load saved chats.</p>';
  }
}

function renderConversationList() {
  const listEl = $("sarthi-conv-list");
  if (!listEl) return;
  if (!sarthi.conversations.length) {
    listEl.innerHTML = '<p class="small muted">No saved chats yet.</p>';
    return;
  }
  listEl.innerHTML = sarthi.conversations.map((c) => `
    <div class="conv-item ${c.id === sarthi.activeConvId ? "is-active" : ""}">
      <button type="button" class="conv-open" data-conv-open="${c.id}" title="${escHtml(c.title)}">${escHtml(c.title)}</button>
      <div class="conv-actions">
        <button type="button" class="icon-mini" data-conv-rename="${c.id}" aria-label="Rename conversation" title="Rename">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
        </button>
        <button type="button" class="icon-mini danger" data-conv-del="${c.id}" aria-label="Delete conversation" title="Delete">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/></svg>
        </button>
      </div>
    </div>`).join("");
}

function renderRecentOnDashboard() {
  const host = $("dash-recent-sarthi");
  if (!host) return;
  if (!sarthi.getUser() || !sarthi.conversations.length) {
    host.innerHTML = '<p class="muted small">No recent Sarthi conversations yet.</p>';
    return;
  }
  host.innerHTML = sarthi.conversations.slice(0, 4).map((c) => `
    <div class="dash-mini-row">
      <button type="button" class="link-btn" data-dash-open-conv="${c.id}">${escHtml(c.title)}</button>
      <span class="muted mono small">${escHtml(String(c.updated_at || "").slice(0, 10))}</span>
    </div>`).join("");
}

export async function openConversation(convId) {
  try {
    const data = await sApi(`/api/sarthi/conversations/${convId}`);
    sarthi.activeConvId = data.conversation.id;
    sarthi.messages = data.messages || [];
    renderConversationList();
    renderMessages();
    if ($("sw-history-drawer")) $("sw-history-drawer").hidden = true;
    setSideTab("agent");
    setMobView("agent");
  } catch (err) {
    sarthi.toast(err.message);
  }
}

function startNewConversation() {
  stopCurrentExecution();
  sarthi.activeConvId = null;
  sarthi.messages = [];
  sarthi.attachment = null;
  renderAttachmentChip();
  renderConversationList();
  renderMessages();
  if ($("sw-history-drawer")) $("sw-history-drawer").hidden = true;
  $("sarthi-input")?.focus();
}

/* ============================== Messages ============================== */

function renderMessages() {
  const box = $("sarthi-messages");
  if (!box) return;
  if (!sarthi.messages.length) {
    box.innerHTML = `
      <div class="sw-msg">
        <span class="sw-msg-role">Sarthi operator</span>
        <div class="sw-msg-body">
          <p>Open any website tab in the browser workspace and tell me what to inspect, compare, or prepare. I will never bypass CAPTCHAs, OTPs, passwords, or submit applications on your behalf.</p>
          <div class="sw-prompts" style="margin-top:8px">
            <button type="button" class="sw-chip" data-sarthi-prompt="Inspect this page and identify all form fields.">Inspect form fields</button>
            <button type="button" class="sw-chip" data-sarthi-prompt="Compare the application form with the guidelines tab.">Compare open tabs</button>
            <button type="button" class="sw-chip" data-sarthi-prompt="Check whether my income certificate is required.">Check income cert</button>
            <button type="button" class="sw-chip" data-sarthi-prompt="Find which fields are still missing.">Find missing fields</button>
          </div>
        </div>
      </div>`;
    return;
  }

  box.innerHTML = sarthi.messages.map((m, idx) => {
    const isUser = m.role === "user";
    const meta = m.meta || {};
    const roleTag = isUser ? "You" : (meta.ai_used === false ? "Sarthi · Local" : "Sarthi");
    const tabPill = meta.tab_id ? `<span class="sw-pill">${escHtml(meta.tab_id)}</span>` : "";
    const notices = (meta.notices || []).map((n) => `<p class="sw-banner warn" style="margin-bottom:6px">${escHtml(n)}</p>`).join("");
    const portalUrl = safeUrl(meta.portal_url || "");
    const portalBtn = portalUrl
      ? `<button type="button" class="sw-text-btn" data-open-browser="${escHtml(portalUrl)}">Open in browser</button>`
      : "";
    const actions = !isUser && !m.streaming && m.content
      ? `<div class="sw-msg-actions">
          <button type="button" class="sw-text-btn" data-copy-msg="${idx}">Copy</button>
          <button type="button" class="sw-text-btn" data-speak-msg="${idx}">Read aloud</button>
          ${portalBtn}
          ${meta.open_fields ? '<button type="button" class="sw-text-btn" data-sw-open-fields="1">Review field preview</button>' : ""}
        </div>`
      : "";
    return `
      <div class="sw-msg ${isUser ? "is-user" : ""}${m.error ? " is-error" : ""}">
        <span class="sw-msg-role">${escHtml(roleTag)} ${tabPill}</span>
        <div class="sw-msg-body">
          ${notices}
          ${isUser ? `<p>${escHtml(m.content)}</p>` : renderMarkdown(m.content || (m.streaming ? "Inspecting…" : ""))}
          ${actions}
        </div>
      </div>`;
  }).join("");
  box.scrollTop = box.scrollHeight;
}

function renderAttachmentChip() {
  const host = $("sarthi-attach-chip");
  if (!host) return;
  if (!sarthi.attachment) {
    host.hidden = true;
    host.innerHTML = "";
    return;
  }
  const a = sarthi.attachment;
  host.hidden = false;
  host.innerHTML = `
    <span>Attached: <strong>${escHtml(a.filename)}</strong> (${escHtml(a.metadata?.doc_type || a.mime)})</span>
    <button type="button" class="sw-text-btn danger" id="sarthi-attach-remove">Remove</button>`;
  $("sarthi-attach-remove")?.addEventListener("click", () => {
    sarthi.attachment = null;
    renderAttachmentChip();
  });
}

/* ============================== Stop / Cancel ============================== */

async function stopCurrentExecution() {
  if (sarthi.abortCtrl) {
    sarthi.abortCtrl.abort();
    sarthi.abortCtrl = null;
  }
  const tid = sarthi.activeTaskId;
  sarthi.activeTaskId = null;
  if (tid) {
    try { await sApi(`/api/sarthi/agent/tasks/${encodeURIComponent(tid)}/stop`, { method: "POST" }); } catch { /* ignore */ }
    pushActivity({ stage: "stopped", label: "Stopped by user", detail: `Cancelled task ${tid}.`, status: "blocked" });
  }
  setStreamingUi(false);
}

function setStreamingUi(on) {
  sarthi.streaming = on;
  if ($("sarthi-send")) $("sarthi-send").hidden = on;
  if ($("sarthi-stop")) $("sarthi-stop").hidden = !on;
  if ($("sw-activity-stop")) $("sw-activity-stop").hidden = !on;
}

/* ============================== Send / Agent Run ============================== */

async function consumeSseResponse(res, onEvent) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() || "";
    for (const block of blocks) {
      let evName = "message";
      let dataLine = "";
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) evName = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLine += line.slice(5).trim();
      }
      if (!dataLine) continue;
      let parsed = null;
      try { parsed = JSON.parse(dataLine); } catch { continue; }
      onEvent(evName, parsed);
    }
  }
}

export async function sendSarthiMessage(text) {
  const message = String(text ?? "").trim();
  if (!message || sarthi.streaming) return;

  // Use the live Agent Executor SSE stream whenever a browser session is active.
  if (sarthi.sessionId && sarthi.getUser()) {
    await runAgentTask(message);
    return;
  }

  // Otherwise run the existing persistent encrypted chat assistant (no browser control).
  sarthi.lastUserMsg = message;
  sarthi.messages.push({ role: "user", content: message, meta: {} });
  const assistantIdx = sarthi.messages.push({
    role: "assistant",
    content: "",
    streaming: true,
    meta: { notices: [] },
  }) - 1;
  renderMessages();

  const allowProfile = Boolean($("sarthi-allow-profile")?.checked);
  const allowVault = Boolean($("sarthi-allow-vault")?.checked);
  const attach = sarthi.attachment;

  sarthi.abortCtrl = new AbortController();
  setStreamingUi(true);
  pushActivity({ stage: "understand", label: "Analyzing request", detail: "Chat mode (no browser tab open).", status: "running" });

  try {
    const res = await fetch("/api/sarthi/chat/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      signal: sarthi.abortCtrl.signal,
      body: JSON.stringify({
        message,
        conversation_id: sarthi.activeConvId,
        lang: sarthi.getLang(),
        allow_profile: allowProfile,
        allow_vault: allowVault,
        attachment_text: attach ? attach.extracted_text || "" : "",
        attachment_meta: attach ? attach.metadata || null : null,
      }),
    });
    if (!res.ok) {
      let errMsg = `Request failed (${res.status})`;
      try { const d = await res.json(); errMsg = d.detail || d.error || errMsg; } catch { /* ignore */ }
      throw new Error(errMsg);
    }

    await consumeSseResponse(res, (ev, data) => {
      const msg = sarthi.messages[assistantIdx];
      if (!msg) return;
      if (ev === "conversation" && data.conversation_id) {
        sarthi.activeConvId = data.conversation_id;
      } else if (ev === "status") {
        pushActivity({ stage: "plan", label: `Chat: ${data.intent || "analyzing"}`, detail: (data.steps || []).slice(-1)[0]?.detail || "", status: "running" });
      } else if (ev === "notice") {
        if (data.kind === "pii_masked" && Array.isArray(data.messages)) msg.meta.notices.push(...data.messages);
        if (data.kind === "prompt_injection_guard") msg.meta.notices.push("Prompt-injection phrasing neutralized as untrusted data.");
      } else if (ev === "portal" && data.url) {
        msg.meta.portal_url = data.url;
      } else if (ev === "delta" && data.text) {
        msg.content += data.text;
        renderMessages();
      } else if (ev === "done") {
        if (data.reply) msg.content = data.reply;
        msg.meta.portal_url = data.portal_url || msg.meta.portal_url;
        pushActivity({ stage: "done", label: "Reply ready", detail: "Chat response completed.", status: "done" });
      } else if (ev === "error") {
        msg.error = true;
        msg.content = data.message || "AI service unavailable.";
        pushActivity({ stage: "error", label: "AI unavailable", detail: msg.content, status: "error" });
        if ($("sarthi-retry")) $("sarthi-retry").hidden = false;
      }
    });
    sarthi.attachment = null;
    renderAttachmentChip();
  } catch (err) {
    const target = sarthi.messages[assistantIdx];
    if (err.name === "AbortError") {
      target.content = target.content || "Stopped by user.";
    } else {
      target.error = true;
      target.content = err.message || "Could not reach Sarthi.";
      if ($("sarthi-retry")) $("sarthi-retry").hidden = false;
      pushActivity({ stage: "error", label: "Request failed", detail: err.message, status: "error" });
    }
  } finally {
    const target = sarthi.messages[assistantIdx];
    if (target) target.streaming = false;
    sarthi.abortCtrl = null;
    setStreamingUi(false);
    renderMessages();
    if (sarthi.getUser()) refreshConversations();
  }
}

async function runAgentTask(goal) {
  sarthi.lastUserMsg = goal;
  sarthi.messages.push({ role: "user", content: goal, meta: { tab_id: sarthi.activeTabId } });
  const assistantIdx = sarthi.messages.push({
    role: "assistant",
    content: "",
    streaming: true,
    meta: { notices: [], tab_id: sarthi.activeTabId, ai_used: false },
  }) - 1;
  renderMessages();

  const allowProfile = Boolean($("sarthi-allow-profile")?.checked);
  const allowVault = Boolean($("sarthi-allow-vault")?.checked);
  const aiConsent = Boolean($("sarthi-ai-consent")?.checked);
  const profileKeys = getSafeProfileKeys(allowProfile);

  sarthi.abortCtrl = new AbortController();
  setStreamingUi(true);
  if ($("sarthi-retry")) $("sarthi-retry").hidden = true;

  try {
    const res = await fetch("/api/sarthi/agent/tasks/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      signal: sarthi.abortCtrl.signal,
      body: JSON.stringify({
        session_id: sarthi.sessionId,
        tab_id: sarthi.activeTabId,
        goal,
        allow_profile: allowProfile,
        allow_vault: allowVault,
        ai_consent: aiConsent,
        profile_keys_present: profileKeys,
        idempotency_key: makeIdemKey("task"),
      }),
    });
    if (!res.ok) {
      let errMsg = `Agent request failed (${res.status})`;
      try { const d = await res.json(); errMsg = d.detail || d.error || errMsg; } catch { /* ignore */ }
      throw new Error(errMsg);
    }

    await consumeSseResponse(res, (ev, data) => {
      const msg = sarthi.messages[assistantIdx];
      if (!msg) return;
      if (ev === "task_started") {
        sarthi.activeTaskId = data.task_id;
        pushActivity({ stage: "start", label: "Task started", detail: `${data.tab_id} · ${data.origin || data.url}`, status: "running", tabId: data.tab_id, at: data.at });
      } else if (ev === "stage") {
        pushActivity({ stage: data.stage, label: data.label, detail: data.detail, status: data.status, tabId: data.tab_id, at: data.at });
      } else if (ev === "security_notice") {
        msg.meta.notices.push(data.message);
        pushActivity({ stage: "security", label: "Security guard", detail: data.message, status: "blocked", at: data.at });
      } else if (ev === "form_analysis") {
        sarthi.analyzedFields = data.fields || [];
        sarthi.vaultSuggestions = data.vault_bridge_suggestions || [];
        sarthi.fillResults.clear();
        wipeBridgeForOriginChange(sarthi.bridge, data.origin || sarthi.origin);
        renderFieldsPane();
      } else if (ev === "vault_bridge_request") {
        sarthi.vaultSuggestions = data.suggestions || [];
        renderFieldsPane();
      } else if (ev === "tabs_compared") {
        pushActivity({
          stage: "compare",
          label: "Tabs compared",
          detail: `${data.application_tab_id} vs ${data.reference_tab_id} (${(data.guideline_facts?.required_documents || []).length} doc rules)`,
          status: "done",
          tabId: data.reference_tab_id,
          at: data.at,
        });
      } else if (ev === "assistant_message") {
        msg.content = data.text || "";
        msg.meta.ai_used = Boolean(data.ai_used);
        msg.meta.open_fields = sarthi.analyzedFields.length > 0;
        renderMessages();
      } else if (ev === "task_done") {
        sarthi.activeTaskId = data.task_id || sarthi.activeTaskId;
        if (data.summary && data.summary.total > 0) {
          setSideTab("fields");
        }
      } else if (ev === "task_cancelled") {
        msg.meta.notices.push(data.reason || "Stopped by user.");
        pushActivity({ stage: "cancelled", label: "Task cancelled", detail: data.reason || "", status: "blocked", at: data.at });
      } else if (ev === "task_error") {
        msg.error = true;
        msg.content = data.message || "Agent execution failed.";
        pushActivity({ stage: "error", label: "Task error", detail: msg.content, status: "error", at: data.at });
      }
    });
  } catch (err) {
    const target = sarthi.messages[assistantIdx];
    if (err.name === "AbortError") {
      target.content = target.content || "Task stopped by user.";
    } else {
      target.error = true;
      target.content = err.message || "Could not run agent task.";
      if ($("sarthi-retry")) $("sarthi-retry").hidden = false;
      pushActivity({ stage: "error", label: "Agent error", detail: err.message, status: "error" });
    }
  } finally {
    const target = sarthi.messages[assistantIdx];
    if (target) target.streaming = false;
    sarthi.abortCtrl = null;
    setStreamingUi(false);
    renderMessages();
  }
}

/* ============================== Browser Workspace ============================== */

export async function checkBrowserStatus() {
  try {
    const data = await sApi("/api/sarthi/browser/status");
    sarthi.browserAvailable = Boolean(data.available);
    sarthi.browserReason = data.reason || "";
  } catch {
    sarthi.browserAvailable = false;
    sarthi.browserReason = "Could not probe browser service status.";
  }
  const note = $("br-unavailable");
  if (!note) return;
  if (!sarthi.browserAvailable) {
    note.hidden = false;
    note.textContent = `Embedded Chromium is unavailable on this host: ${sarthi.browserReason}`;
  } else {
    note.hidden = true;
  }
}

export async function openUrlInBrowser(url) {
  const clean = safeUrl(url);
  if (!clean) {
    sarthi.toast("Blocked unsafe URL.");
    return;
  }
  setMobView("browser");
  if ($("br-url")) $("br-url").value = clean;
  if (!sarthi.getUser()) {
    sarthi.openAuth("login");
    sarthi.toast("Sign in to launch an isolated Sarthi browser session.");
    return;
  }
  if (!sarthi.browserAvailable) {
    window.open(clean, "_blank", "noopener,noreferrer");
    return;
  }
  if (!sarthi.sessionId) {
    await startBrowserSession(clean);
  } else {
    await navigateTab(clean, sarthi.activeTabId);
  }
}

async function startBrowserSession(initialUrl = "") {
  if (!sarthi.getUser()) {
    sarthi.openAuth("login");
    return;
  }
  const btn = $("br-start-btn");
  if (btn) btn.disabled = true;
  try {
    const mobile = window.innerWidth <= 820;
    const snap = await sApi("/api/sarthi/browser/sessions", {
      method: "POST",
      body: { mobile, initial_url: initialUrl || undefined },
    });
    sarthi.sessionId = snap.session_id;
    applyBrowserSnapshot(snap);
    pushActivity({ stage: "browser", label: "Isolated browser started", detail: `Session ${snap.session_id.slice(0, 8)} · ${snap.tabs?.length || 1} tab(s)`, status: "done", tabId: snap.active_tab_id });
    sarthi.toast("Isolated browser workspace ready.");
  } catch (err) {
    sarthi.toast(err.message);
    pushActivity({ stage: "error", label: "Browser start failed", detail: err.message, status: "error" });
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function createNewTab(url = "") {
  if (!sarthi.sessionId) {
    await startBrowserSession(url);
    return;
  }
  try {
    const snap = await sApi(`/api/sarthi/browser/sessions/${sarthi.sessionId}/tabs`, {
      method: "POST",
      body: { url: url || undefined, activate: true },
    });
    sarthi.analyzedFields = [];
    sarthi.fillResults.clear();
    applyBrowserSnapshot(snap);
    pushActivity({ stage: "tab", label: "New tab opened", detail: snap.tab_id, status: "done", tabId: snap.tab_id });
  } catch (err) {
    sarthi.toast(err.message);
  }
}

async function activateTab(tabId) {
  if (!sarthi.sessionId || tabId === sarthi.activeTabId) return;
  try {
    const snap = await sApi(`/api/sarthi/browser/sessions/${sarthi.sessionId}/tabs/${encodeURIComponent(tabId)}/activate`, {
      method: "POST",
    });
    sarthi.analyzedFields = [];
    sarthi.fillResults.clear();
    applyBrowserSnapshot(snap);
    renderFieldsPane();
  } catch (err) {
    sarthi.toast(err.message);
  }
}

async function closeTab(tabId) {
  if (!sarthi.sessionId) return;
  try {
    const snap = await sApi(`/api/sarthi/browser/sessions/${sarthi.sessionId}/tabs/${encodeURIComponent(tabId)}`, {
      method: "DELETE",
    });
    sarthi.analyzedFields = [];
    sarthi.fillResults.clear();
    applyBrowserSnapshot(snap);
    renderFieldsPane();
  } catch (err) {
    sarthi.toast(err.message);
  }
}

async function navigateTab(url, tabId = sarthi.activeTabId) {
  if (!sarthi.sessionId) {
    await startBrowserSession(url);
    return;
  }
  if ($("br-status-line")) $("br-status-line").textContent = "Validating URL & loading safely…";
  try {
    const snap = await sApi(`/api/sarthi/browser/sessions/${sarthi.sessionId}/tabs/${encodeURIComponent(tabId)}/navigate`, {
      method: "POST",
      body: { url },
    });
    sarthi.pendingApproval = null;
    sarthi.analyzedFields = [];
    sarthi.fillResults.clear();
    applyBrowserSnapshot(snap);
    renderFieldsPane();
    pushActivity({ stage: "navigate", label: "Opened website", detail: `${snap.origin || url} (${snap.trust?.label || "Unverified"})`, status: "done", tabId: snap.tab_id });
  } catch (err) {
    if ($("br-status-line")) $("br-status-line").textContent = err.message;
    sarthi.toast(err.message);
    pushActivity({ stage: "blocked", label: "Navigation blocked", detail: err.message, status: "blocked", tabId });
  }
}

async function inspectActiveForm() {
  if (!sarthi.sessionId || !sarthi.activeTabId) {
    sarthi.toast("Open a website tab first.");
    return;
  }
  try {
    const res = await sApi(`/api/sarthi/browser/sessions/${sarthi.sessionId}/tabs/${encodeURIComponent(sarthi.activeTabId)}/inspect-form`, {
      method: "POST",
    });
    const analysis = res.analysis || { fields: [], vault_bridge_suggestions: [] };
    sarthi.analyzedFields = analysis.fields || [];
    sarthi.vaultSuggestions = analysis.vault_bridge_suggestions || [];
    sarthi.fillResults.clear();
    wipeBridgeForOriginChange(sarthi.bridge, res.origin || sarthi.origin);
    setSideTab("fields");
    setMobView("fields");
    renderFieldsPane();
    pushActivity({ stage: "inspect", label: "Form inspected", detail: `${sarthi.analyzedFields.length} editable control(s) analyzed`, status: "done", tabId: res.tab_id });
  } catch (err) {
    sarthi.toast(err.message);
  }
}

async function killBrowserSession() {
  if (!sarthi.sessionId) return;
  await stopCurrentExecution();
  const sid = sarthi.sessionId;
  sarthi.sessionId = null;
  sarthi.activeTabId = "";
  sarthi.tabs = [];
  sarthi.origin = "";
  sarthi.currentUrl = "";
  sarthi.gates = [];
  sarthi.downloads = [];
  sarthi.analyzedFields = [];
  sarthi.vaultSuggestions = [];
  sarthi.fillResults.clear();
  clearBridgeMemory(sarthi.bridge);
  try { await sApi(`/api/sarthi/browser/sessions/${sid}/kill`, { method: "POST" }); } catch { /* ignore */ }
  renderBrowserIdle();
  renderFieldsPane();
  pushActivity({ stage: "kill", label: "Session terminated", detail: "Browser context & temp files wiped.", status: "blocked" });
  sarthi.toast("Browser session terminated and wiped.");
}

function renderBrowserIdle() {
  if ($("br-idle-state")) $("br-idle-state").hidden = false;
  if ($("br-viewport-wrap")) $("br-viewport-wrap").hidden = true;
  if ($("br-close-btn")) $("br-close-btn").hidden = true;
  if ($("br-trust-text")) $("br-trust-text").textContent = "Isolated";
  if ($("br-trust-badge")) $("br-trust-badge").className = "sw-origin-pill";
  if ($("br-trust-dot")) $("br-trust-dot").className = "sw-dot";
  if ($("br-status-line")) $("br-status-line").textContent = "Idle · Zero shared cookies across users · DNS-rebinding proxy active";
  if ($("sw-banners")) $("sw-banners").innerHTML = "";
  if ($("sw-tab-list")) {
    $("sw-tab-list").innerHTML = '<div class="sw-btab is-active" role="tab" aria-selected="true"><span class="sw-dot"></span><button type="button" class="sw-btab-title">New tab</button></div>';
  }
}

function applyBrowserSnapshot(snap) {
  sarthi.activeTabId = snap.active_tab_id || snap.tab_id || "";
  sarthi.tabs = snap.tabs || [];
  sarthi.currentUrl = snap.current_url || "about:blank";
  sarthi.origin = snap.origin || "";
  sarthi.trust = snap.trust || null;
  sarthi.gates = snap.gates || [];
  sarthi.downloads = snap.downloads || [];
  sarthi.blockedEvents = snap.blocked_events || [];
  sarthi.manualControl = Boolean(snap.manual_control);
  wipeBridgeForOriginChange(sarthi.bridge, sarthi.origin);

  const hasPage = sarthi.currentUrl && sarthi.currentUrl !== "about:blank";
  if ($("br-idle-state")) $("br-idle-state").hidden = Boolean(hasPage && snap.screenshot_jpeg_b64);
  if ($("br-viewport-wrap")) $("br-viewport-wrap").hidden = !(hasPage && snap.screenshot_jpeg_b64);
  if ($("br-close-btn")) $("br-close-btn").hidden = false;

  if (snap.screenshot_jpeg_b64 && $("br-img")) {
    $("br-img").src = `data:image/jpeg;base64,${snap.screenshot_jpeg_b64}`;
  }
  if ($("br-url") && hasPage) $("br-url").value = sarthi.currentUrl;

  const tKind = sarthi.trust?.kind || "";
  const tCls = trustClass(tKind);
  if ($("br-trust-badge")) $("br-trust-badge").className = `sw-origin-pill ${tCls}`;
  if ($("br-trust-dot")) $("br-trust-dot").className = `sw-dot ${tCls}`;
  if ($("br-trust-text")) $("br-trust-text").textContent = sarthi.trust?.label || "Isolated";

  if ($("br-status-line")) {
    const mins = Math.max(0, Math.round((snap.ttl_remaining_seconds || 0) / 60));
    $("br-status-line").textContent = `${sarthi.origin || "about:blank"} · ${sarthi.activeTabId} · TTL ${mins}m`;
  }
  if ($("br-manual-btn")) {
    $("br-manual-btn").classList.toggle("is-active", sarthi.manualControl);
    $("br-manual-btn").textContent = sarthi.manualControl ? "Manual ON" : "Manual";
  }
  if ($("br-frame-wrap")) {
    $("br-frame-wrap").classList.toggle("manual-mode", sarthi.manualControl);
  }

  // Downloads toggle
  const dlBtn = $("br-dl-toggle");
  if (dlBtn) {
    dlBtn.hidden = sarthi.downloads.length === 0;
    dlBtn.textContent = `Downloads (${sarthi.downloads.length})`;
  }

  // Tab strip
  const tabList = $("sw-tab-list");
  if (tabList) {
    tabList.innerHTML = sarthi.tabs.map((t) => {
      const tc = trustClass(t.trust?.kind || "");
      const title = t.title || shortHost(t.url);
      return `<div class="sw-btab ${t.active ? "is-active" : ""}" role="tab" aria-selected="${t.active ? "true" : "false"}" title="${escHtml(t.url)}">
        <span class="sw-dot ${tc}"></span>
        <button type="button" class="sw-btab-title" data-sw-tab="${escHtml(t.tab_id)}">${escHtml(title)}</button>
        <button type="button" class="sw-btab-close" data-sw-tab-close="${escHtml(t.tab_id)}" aria-label="Close tab">×</button>
      </div>`;
    }).join("");
  }

  renderBanners();
}

function renderBanners() {
  const host = $("sw-banners");
  if (!host) return;
  const parts = [];
  if (sarthi.gates.length) {
    for (const g of sarthi.gates) {
      parts.push(`<div class="sw-banner warn"><span><strong>${escHtml(g.kind.toUpperCase())}:</strong> ${escHtml(g.message)}</span></div>`);
    }
  }
  if (sarthi.pendingApproval) {
    parts.push(`<div class="sw-banner warn">
      <span>${escHtml(sarthi.pendingApproval.reason)}</span>
      <span class="sw-nav-group">
        <button type="button" class="sw-icon-btn is-primary" id="br-approve-btn">Approve</button>
        <button type="button" class="sw-icon-btn" id="br-cancel-approval-btn">Cancel</button>
      </span>
    </div>`);
  }
  host.innerHTML = parts.join("");
  $("br-approve-btn")?.addEventListener("click", executePendingApproval);
  $("br-cancel-approval-btn")?.addEventListener("click", () => {
    sarthi.pendingApproval = null;
    renderBanners();
  });
}

async function executePendingApproval() {
  const p = sarthi.pendingApproval;
  if (!p || !sarthi.sessionId) return;
  sarthi.pendingApproval = null;
  renderBanners();
  try {
    const snap = await sApi(`/api/sarthi/browser/sessions/${sarthi.sessionId}/click`, {
      method: "POST",
      body: {
        tab_id: p.tabId,
        expected_origin: p.origin,
        ref: p.ref,
        user_confirmed: true,
      },
    });
    applyBrowserSnapshot(snap);
    pushActivity({ stage: "approved", label: "Approved action executed", detail: `Ref #${p.ref} on ${p.origin}`, status: "done", tabId: p.tabId });
  } catch (err) {
    sarthi.toast(err.message);
  }
}

/* ============================== Fields & Zero-Knowledge Vault Bridge ============================== */

function renderFieldsPane() {
  const countBadge = $("sw-fields-count");
  const metaEl = $("sw-fields-meta");
  const tableWrap = $("sw-field-table-wrap");
  const bridgeHost = $("sw-vault-bridge-host");
  const approveSafeBtn = $("sw-approve-safe-btn");
  const fillBtn = $("sw-fill-approved-btn");

  const allowProfile = Boolean($("sarthi-allow-profile")?.checked);
  const rows = resolvePreviewRows({
    fields: sarthi.analyzedFields,
    allowProfile,
    bridgeState: sarthi.bridge,
    currentOrigin: sarthi.origin,
  });

  if (countBadge) countBadge.textContent = String(rows.length);

  // Render Zero-Knowledge Vault Bridge consent card
  if (bridgeHost) {
    const zkStatus = getVaultBridgeSummary();
    const activeGrantsHtml = sarthi.bridge.activeGrants.map((g) => `
      <div class="sw-banner ok" style="margin-top:6px">
        <span>Active grant: <strong>${escHtml(g.label)}</strong> (${escHtml(g.field_keys.join(", "))}) pinned to <code>${escHtml(g.origin)}</code></span>
        <span class="sw-nav-group">
          <button type="button" class="sw-chip" data-sw-copy-env="${escHtml(g.grant_jti)}">Copy Ext Envelope</button>
          <button type="button" class="sw-text-btn danger" data-sw-revoke="${escHtml(g.grant_jti)}">Revoke</button>
        </span>
      </div>`).join("");

    if (sarthi.vaultSuggestions.length && sarthi.origin) {
      // Let user switch cleanly across all suggested Vault document schemas (default to certificate doc if present).
      const preferredIdx = sarthi.vaultSuggestions.findIndex((s) => s.document_type_id.includes("certificate"));
      const sug = sarthi.vaultSuggestions[preferredIdx >= 0 ? preferredIdx : 0];
      const allReqSummary = sarthi.vaultSuggestions.map((s) => s.document_name).slice(0, 4).join(", ");
      const matchingDocs = zkStatus.docs.filter((d) => d.document_type_id === sug.document_type_id);
      const allDocs = matchingDocs.length ? matchingDocs : zkStatus.docs;
      const docOptions = allDocs.map((d) => `<option value="${escHtml(d.doc_uuid)}">${escHtml(d.label)}</option>`).join("");
      const fieldChecks = (sug.requested_fields || []).map((fk) => `
        <label class="sw-check"><input type="checkbox" data-sw-vb-field value="${escHtml(fk)}" checked /> <span>${escHtml(fk)}</span></label>`).join("");

      bridgeHost.innerHTML = `
        <div class="sw-bridge-card">
          <h3>Zero-Knowledge Vault Bridge consent</h3>
          <p>Your <strong>${escHtml(sug.document_name)}</strong>${sarthi.vaultSuggestions.length > 1 ? ` (+${sarthi.vaultSuggestions.length - 1} other doc types: ${escHtml(allReqSummary)})` : ""} may contain requested fields. Share selected fields only with <code>${escHtml(sarthi.origin)}</code>? AI consent remains separate.</p>
          ${!zkStatus.signedIn
            ? '<p class="small">Sign in and unlock your Zero-Knowledge Vault to use document fields.</p>'
            : !zkStatus.unlocked
              ? '<p class="small">Vault is locked. Open the <strong>Vault</strong> tab to unlock your Zero-Knowledge Keyring in memory first.</p>'
              : !allDocs.length
                ? '<p class="small">No unlocked Vault documents found yet. You can still type values manually below.</p>'
                : `
                  <div class="sw-bridge-row">
                    <select class="sw-select" id="sw-vb-doc">${docOptions}</select>
                    <button type="button" class="sw-icon-btn is-teal" id="sw-vb-approve">Approve selected fields</button>
                  </div>
                  <div class="sw-bridge-row">${fieldChecks}</div>
                  <p class="small" style="color:#7086a2">Single-use origin-pinned grant (120s). Approved values are relayed transiently in RAM to type into the target tab (never logged or sent to AI). For zero-server-relay external autofill, copy the MV3 Extension Envelope.</p>
                `}
          ${activeGrantsHtml}
        </div>`;
    } else if (activeGrantsHtml) {
      bridgeHost.innerHTML = activeGrantsHtml;
    } else {
      bridgeHost.innerHTML = "";
    }
  }

  // Bind Vault Bridge grant button
  $("sw-vb-approve")?.addEventListener("click", async () => {
    const docSel = $("sw-vb-doc");
    const docUuid = docSel ? docSel.value : "";
    if (!docUuid || !sarthi.origin) return;
    const reqFields = [...document.querySelectorAll("[data-sw-vb-field]:checked")].map((el) => el.value);
    if (!reqFields.length) {
      sarthi.toast("Select at least one field to release.");
      return;
    }
    const label = docSel.options[docSel.selectedIndex]?.text || "Vault document";
    try {
      await approveAndRedeemVaultDoc({
        bridgeState: sarthi.bridge,
        docUuid,
        docLabel: label,
        destinationOrigin: sarthi.origin,
        requestedFields: reqFields,
      });
      pushActivity({ stage: "vault_bridge", label: "Vault Bridge approved", detail: `Released ${reqFields.join(", ")} for ${sarthi.origin}`, status: "done", tabId: sarthi.activeTabId });
      sarthi.toast("Selected Vault fields decrypted in RAM for preview.");
      renderFieldsPane();
    } catch (err) {
      sarthi.toast(err.message);
      pushActivity({ stage: "vault_bridge", label: "Vault Bridge denied", detail: err.message, status: "blocked" });
    }
  });

  if (!tableWrap) return;
  if (!rows.length) {
    if (metaEl) metaEl.textContent = "Inspect a page to analyze its form fields.";
    if (approveSafeBtn) approveSafeBtn.disabled = true;
    if (fillBtn) fillBtn.disabled = true;
    tableWrap.innerHTML = '<p class="small" style="padding:16px;color:#7086a2">No editable form fields detected yet. Open a form tab and click Inspect form.</p>';
    return;
  }

  const readyCount = rows.filter((r) => r.canApprove && r.decision === "approve").length;
  const blockedCount = rows.filter((r) => r.hard_blocked).length;
  const missingCount = rows.filter((r) => r.resolvedStatus === "missing").length;
  if (metaEl) metaEl.textContent = `${rows.length} fields · ${readyCount} approved · ${missingCount} missing · ${blockedCount} blocked`;
  if (approveSafeBtn) approveSafeBtn.disabled = !rows.some((r) => r.canApprove && r.resolvedStatus === "ready");
  if (fillBtn) fillBtn.disabled = readyCount === 0;

  tableWrap.innerHTML = `
    <table class="sw-field-table">
      <thead>
        <tr>
          <th>Field</th>
          <th>Value</th>
          <th>Status</th>
          <th>Fill</th>
        </tr>
      </thead>
      <tbody>
        ${rows.map((r) => {
          const fillRes = sarthi.fillResults.get(r.ref);
          const shortStatus = {
            vault_approval_needed: "Vault req",
            approval_required: "Approve",
            filled_verified: "Verified",
            filled_unverified: "Check",
            ask_user: "Ask user",
            missing: "Missing",
            blocked: "Blocked",
            ready: "Ready",
          };
          const statusCls = fillRes
            ? (fillRes.status === "filled_verified" ? "verified" : (fillRes.status === "blocked" ? "blocked" : "approval"))
            : (r.hard_blocked ? "blocked" : r.resolvedStatus === "ready" ? "ready" : (r.resolvedStatus === "missing" || r.resolvedStatus === "ask_user" ? "missing" : "approval"));
          const rawSt = fillRes ? fillRes.status : (r.hard_blocked ? "blocked" : r.resolvedStatus);
          const statusLabel = shortStatus[rawSt] || rawSt.replace(/_/g, " ");
          const isApproved = r.decision === "approve" && r.canApprove;
          const rowCls = r.hard_blocked ? "is-blocked" : (isApproved ? "is-approved" : "");
          return `<tr class="${rowCls}" data-ref="${r.ref}">
            <td>
              <div>${escHtml(r.label)}</div>
              <div class="sw-field-meta">
                <span class="sw-pill">${escHtml(r.resolvedSource)}</span>
                ${r.section_heading ? `<span>${escHtml(r.section_heading)}</span>` : ""}
              </div>
            </td>
            <td>
              ${r.hard_blocked
                ? '<span class="small" style="color:#f87171">Manual only</span>'
                : `<input type="text" class="sw-val-input" data-sw-edit="${r.ref}" value="${escHtml(r.resolvedValue && r.revealed ? r.resolvedValue : "")}" placeholder="${escHtml(r.displayValue)}" aria-label="Value for ${escHtml(r.label)}" />
                   ${r.resolvedValue ? `<button type="button" class="sw-text-btn" data-sw-reveal="${r.ref}">${r.revealed ? "Hide" : "Show"}</button>` : ""}`}
            </td>
            <td><span class="sw-pill ${statusCls}">${escHtml(statusLabel)}</span></td>
            <td>
              ${r.hard_blocked
                ? '<span class="small" style="color:#7086a2">—</span>'
                : `<input type="checkbox" data-sw-approve="${r.ref}" aria-label="Approve ${escHtml(r.label)}" ${isApproved ? "checked" : ""} ${r.canApprove ? "" : "disabled"} />`}
            </td>
          </tr>`;
        }).join("")}
      </tbody>
    </table>`;

  renderDownloads();
}

function renderDownloads() {
  const host = $("sw-downloads-host");
  if (!host) return;
  if (!sarthi.downloads.length || !sarthi.sessionId) {
    host.hidden = true;
    host.innerHTML = "";
    return;
  }
  host.hidden = false;
  host.innerHTML = `
    <div class="sw-bridge-card" style="border-color:rgba(148,179,209,.28)">
      <h3 style="color:#e6eef7">Session downloads (auto-wiped on close)</h3>
      ${sarthi.downloads.map((d) => `
        <div class="sw-bridge-row" style="justify-content:space-between">
          <span class="small">${escHtml(d.filename)} (${Math.max(1, Math.round(d.size_bytes / 1024))} KB)</span>
          <a class="sw-text-btn" href="/api/sarthi/browser/sessions/${encodeURIComponent(sarthi.sessionId)}/downloads/${encodeURIComponent(d.download_id)}" download="${escHtml(d.filename)}">Download</a>
        </div>`).join("")}
    </div>`;
}

async function executeApprovedFills() {
  if (!sarthi.sessionId || !sarthi.activeTabId || !sarthi.origin) return;
  const allowProfile = Boolean($("sarthi-allow-profile")?.checked);
  const rows = resolvePreviewRows({
    fields: sarthi.analyzedFields,
    allowProfile,
    bridgeState: sarthi.bridge,
    currentOrigin: sarthi.origin,
  });
  const assignments = buildApprovedFillPayload(rows);
  if (!assignments.length) {
    sarthi.toast("No fields are approved with values to fill.");
    return;
  }
  if (!sarthi.activeTaskId) {
    // Ensure a tracked task exists for permission audit/stop semantics.
    await runAgentTask("Prepare field fill approvals on this tab.");
  }
  const taskId = sarthi.activeTaskId;
  if (!taskId) return;

  pushActivity({ stage: "execute", label: `Filling ${assignments.length} approved field(s)`, detail: `${sarthi.activeTabId} · ${sarthi.origin}`, status: "running", tabId: sarthi.activeTabId });
  try {
    const res = await sApi(`/api/sarthi/agent/tasks/${encodeURIComponent(taskId)}/execute-fills`, {
      method: "POST",
      body: {
        session_id: sarthi.sessionId,
        tab_id: sarthi.activeTabId,
        expected_origin: sarthi.origin,
        assignments,
        user_approved: true,
        allow_profile: allowProfile,
        allow_vault: sarthi.bridge.activeGrants.length > 0,
        idempotency_key: makeIdemKey("fill"),
      },
    });
    for (const r of res.results || []) {
      sarthi.fillResults.set(r.ref, r);
    }
    if (res.snapshot) applyBrowserSnapshot(res.snapshot);
    renderFieldsPane();
    const sum = res.summary || {};
    pushActivity({
      stage: "verify",
      label: `Verified ${sum.filled_verified || 0}/${sum.total || assignments.length} field(s)`,
      detail: sum.blocked ? `${sum.blocked} blocked for safety.` : "Review form and submit manually.",
      status: "done",
      tabId: sarthi.activeTabId,
    });
    sarthi.toast(`Filled & verified ${sum.filled_verified || 0} field(s). Review and submit manually.`);
  } catch (err) {
    sarthi.toast(err.message);
    pushActivity({ stage: "error", label: "Fill failed", detail: err.message, status: "error" });
  }
}

/* ============================== Tabs, Mobile & Resizer ============================== */

function setSideTab(which) {
  sarthi.activeSideTab = which;
  document.querySelectorAll("[data-sarthi-sidetab]").forEach((btn) => {
    const active = btn.dataset.sarthiSidetab === which;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  if ($("sarthi-agent-pane")) $("sarthi-agent-pane").hidden = which !== "agent";
  if ($("sarthi-fields-pane")) $("sarthi-fields-pane").hidden = which !== "fields";
  if ($("sarthi-reader-pane")) $("sarthi-reader-pane").hidden = which !== "reader";
}

function setMobView(view) {
  sarthi.mobView = view;
  const shell = $("sarthi-shell");
  if (shell) shell.dataset.mob = view;
  document.querySelectorAll("[data-sw-mob]").forEach((btn) => {
    const active = btn.dataset.swMob === view;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  if (view === "agent") setSideTab("agent");
  if (view === "fields") setSideTab("fields");
  if (view === "reader") setSideTab("reader");
  if (view === "activity") toggleActivity(true);
}

function initResizer() {
  const handle = $("sarthi-resizer");
  const main = $("sarthi-split");
  if (!handle || !main) return;
  const saved = Number(localStorage.getItem("samajh_sarthi_browser_pct") || 0);
  if (saved >= 40 && saved <= 76) {
    main.style.setProperty("--sw-browser-pct", `${saved}%`);
  }
  let dragging = false;
  handle.addEventListener("pointerdown", (e) => {
    dragging = true;
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const rect = main.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = Math.max(40, Math.min(76, ((e.clientX - rect.left) / rect.width) * 100));
    main.style.setProperty("--sw-browser-pct", `${pct.toFixed(1)}%`);
    localStorage.setItem("samajh_sarthi_browser_pct", pct.toFixed(1));
  });
  handle.addEventListener("pointerup", () => { dragging = false; });
  handle.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const cur = parseFloat(getComputedStyle(main).getPropertyValue("--sw-browser-pct")) || 62;
    const next = Math.max(40, Math.min(76, cur + (e.key === "ArrowRight" ? 2 : -2)));
    main.style.setProperty("--sw-browser-pct", `${next}%`);
    localStorage.setItem("samajh_sarthi_browser_pct", String(next));
  });
}

/* ============================== Init ============================== */

export function initSarthi(deps) {
  Object.assign(sarthi, deps);
  if (!$("sarthi-form")) return;

  initResizer();
  checkBrowserStatus();
  renderMessages();
  renderActivity();

  // Browser toolbar & tabs
  $("br-start-btn")?.addEventListener("click", () => startBrowserSession($("br-url")?.value.trim() || ""));
  $("br-close-btn")?.addEventListener("click", killBrowserSession);
  $("sw-new-tab-btn")?.addEventListener("click", () => createNewTab(""));
  $("br-inspect-btn")?.addEventListener("click", inspectActiveForm);
  $("br-dl-toggle")?.addEventListener("click", () => { setSideTab("fields"); setMobView("fields"); renderDownloads(); });
  $("br-url-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const u = $("br-url")?.value.trim() || "";
    if (!u) return;
    navigateTab(u, sarthi.activeTabId);
  });

  $("br-back-btn")?.addEventListener("click", async () => {
    if (!sarthi.sessionId) return;
    try { applyBrowserSnapshot(await sApi(`/api/sarthi/browser/sessions/${sarthi.sessionId}/history`, { method: "POST", body: { tab_id: sarthi.activeTabId, action: "back" } })); } catch (err) { sarthi.toast(err.message); }
  });
  $("br-fwd-btn")?.addEventListener("click", async () => {
    if (!sarthi.sessionId) return;
    try { applyBrowserSnapshot(await sApi(`/api/sarthi/browser/sessions/${sarthi.sessionId}/history`, { method: "POST", body: { tab_id: sarthi.activeTabId, action: "forward" } })); } catch (err) { sarthi.toast(err.message); }
  });
  $("br-reload-btn")?.addEventListener("click", async () => {
    if (!sarthi.sessionId) return;
    try { applyBrowserSnapshot(await sApi(`/api/sarthi/browser/sessions/${sarthi.sessionId}/history`, { method: "POST", body: { tab_id: sarthi.activeTabId, action: "reload" } })); } catch (err) { sarthi.toast(err.message); }
  });
  $("br-scroll-up")?.addEventListener("click", async () => {
    if (!sarthi.sessionId) return;
    try { applyBrowserSnapshot(await sApi(`/api/sarthi/browser/sessions/${sarthi.sessionId}/scroll`, { method: "POST", body: { tab_id: sarthi.activeTabId, direction: "up" } })); } catch (err) { sarthi.toast(err.message); }
  });
  $("br-scroll-down")?.addEventListener("click", async () => {
    if (!sarthi.sessionId) return;
    try { applyBrowserSnapshot(await sApi(`/api/sarthi/browser/sessions/${sarthi.sessionId}/scroll`, { method: "POST", body: { tab_id: sarthi.activeTabId, direction: "down" } })); } catch (err) { sarthi.toast(err.message); }
  });
  $("br-manual-btn")?.addEventListener("click", async () => {
    if (!sarthi.sessionId) return;
    try {
      const meta = await sApi(`/api/sarthi/browser/sessions/${sarthi.sessionId}/manual`, {
        method: "POST",
        body: { enabled: !sarthi.manualControl },
      });
      sarthi.manualControl = Boolean(meta.manual_control);
      if (sarthi.manualControl && sarthi.streaming) stopCurrentExecution();
      $("br-manual-btn").classList.toggle("is-active", sarthi.manualControl);
      $("br-manual-btn").textContent = sarthi.manualControl ? "Manual ON" : "Manual";
      $("br-frame-wrap")?.classList.toggle("manual-mode", sarthi.manualControl);
      pushActivity({ stage: "control", label: sarthi.manualControl ? "Manual control enabled" : "Control returned to Sarthi", status: "done", tabId: sarthi.activeTabId });
    } catch (err) { sarthi.toast(err.message); }
  });

  // Tab strip delegation
  $("sw-tab-list")?.addEventListener("click", (e) => {
    const closeBtn = e.target.closest("[data-sw-tab-close]");
    if (closeBtn) {
      closeTab(closeBtn.dataset.swTabClose);
      return;
    }
    const openBtn = e.target.closest("[data-sw-tab]");
    if (openBtn) activateTab(openBtn.dataset.swTab);
  });

  // Click inside live browser viewport (manual control takeover)
  $("br-img")?.addEventListener("click", async (e) => {
    if (!sarthi.sessionId || !sarthi.activeTabId) return;
    const rect = e.target.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 1280;
    const y = ((e.clientY - rect.top) / rect.height) * 800;
    try {
      const res = await sApi(`/api/sarthi/browser/sessions/${sarthi.sessionId}/click`, {
        method: "POST",
        body: { tab_id: sarthi.activeTabId, expected_origin: sarthi.origin, x, y, user_confirmed: sarthi.manualControl },
      });
      if (res.approval_required) {
        sarthi.pendingApproval = { kind: "click", ref: res.element?.ref, reason: res.reason, tabId: sarthi.activeTabId, origin: sarthi.origin };
        renderBanners();
      } else {
        applyBrowserSnapshot(res);
      }
    } catch (err) { sarthi.toast(err.message); }
  });

  // Quick official links in empty state
  document.getElementById("panel-sarthi")?.addEventListener("click", (e) => {
    const openBr = e.target.closest("[data-open-browser]");
    if (openBr) {
      openUrlInBrowser(openBr.dataset.openBrowser);
      return;
    }
    const openFields = e.target.closest("[data-sw-open-fields]");
    if (openFields) {
      setSideTab("fields");
      setMobView("fields");
    }
  });

  // Agent composer & Stop
  $("sarthi-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const inp = $("sarthi-input");
    const val = inp.value.trim();
    if (!val) return;
    inp.value = "";
    sendSarthiMessage(val);
  });
  $("sarthi-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      $("sarthi-form").requestSubmit();
    }
  });
  $("sarthi-stop")?.addEventListener("click", stopCurrentExecution);
  $("sw-activity-stop")?.addEventListener("click", stopCurrentExecution);
  $("sarthi-retry")?.addEventListener("click", () => {
    if (sarthi.lastUserMsg) sendSarthiMessage(sarthi.lastUserMsg);
  });
  $("sarthi-allow-profile")?.addEventListener("change", () => renderFieldsPane());

  // Local attachment scanning
  $("sarthi-attach-btn")?.addEventListener("click", () => $("sarthi-file-input")?.click());
  $("sarthi-file-input")?.addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file, file.name);
    try {
      const data = await sApi("/api/sarthi/attachments/extract", { method: "POST", body: fd });
      sarthi.attachment = data;
      renderAttachmentChip();
      sarthi.toast(`Attached ${data.filename} (scanned locally).`);
    } catch (err) { sarthi.toast(err.message); }
    finally { e.target.value = ""; }
  });

  // Messages delegated actions
  $("sarthi-messages")?.addEventListener("click", async (e) => {
    const promptBtn = e.target.closest("[data-sarthi-prompt]");
    if (promptBtn) { sendSarthiMessage(promptBtn.dataset.sarthiPrompt); return; }
    const copyBtn = e.target.closest("[data-copy-msg]");
    if (copyBtn) {
      const m = sarthi.messages[Number(copyBtn.dataset.copyMsg)];
      if (m?.content) try { await navigator.clipboard.writeText(m.content); sarthi.toast("Copied."); } catch { /* ignore */ }
      return;
    }
    const speakBtn = e.target.closest("[data-speak-msg]");
    if (speakBtn) {
      const m = sarthi.messages[Number(speakBtn.dataset.speakMsg)];
      if (m?.content) sarthi.speak(m.content);
    }
  });

  // Fields pane delegation (approve / edit / reveal / revoke / copy envelope)
  $("sw-fields-scroll")?.addEventListener("click", async (e) => {
    const revBtn = e.target.closest("[data-sw-reveal]");
    if (revBtn) {
      const ref = Number(revBtn.dataset.swReveal);
      const cur = sarthi.bridge.fieldDecisions[ref] || {};
      sarthi.bridge.fieldDecisions[ref] = { ...cur, revealed: !cur.revealed };
      renderFieldsPane();
      return;
    }
    const revokeBtn = e.target.closest("[data-sw-revoke]");
    if (revokeBtn) {
      await revokeGrantAndPurgeFields(sarthi.bridge, revokeBtn.dataset.swRevoke);
      pushActivity({ stage: "revoked", label: "Vault grant revoked", detail: "Released fields wiped from memory.", status: "blocked" });
      sarthi.toast("Vault grant revoked and values wiped.");
      renderFieldsPane();
      return;
    }
    const copyEnvBtn = e.target.closest("[data-sw-copy-env]");
    if (copyEnvBtn) {
      const g = sarthi.bridge.activeGrants.find((x) => x.grant_jti === copyEnvBtn.dataset.swCopyEnv);
      if (g?.envelope_json) {
        try { await navigator.clipboard.writeText(g.envelope_json); sarthi.toast("MV3 Extension envelope copied."); } catch { sarthi.toast("Clipboard unavailable."); }
      }
    }
  });

  $("sw-fields-scroll")?.addEventListener("change", (e) => {
    const chk = e.target.closest("[data-sw-approve]");
    if (chk) {
      const ref = Number(chk.dataset.swApprove);
      const cur = sarthi.bridge.fieldDecisions[ref] || {};
      sarthi.bridge.fieldDecisions[ref] = { ...cur, action: chk.checked ? "approve" : "skip" };
      renderFieldsPane();
    }
  });

  $("sw-fields-scroll")?.addEventListener("input", (e) => {
    const inp = e.target.closest("[data-sw-edit]");
    if (inp) {
      const ref = Number(inp.dataset.swEdit);
      const cur = sarthi.bridge.fieldDecisions[ref] || {};
      sarthi.bridge.fieldDecisions[ref] = {
        ...cur,
        customValue: inp.value,
        action: inp.value.trim() ? "approve" : "skip",
        revealed: true,
      };
      const fillBtn = $("sw-fill-approved-btn");
      if (fillBtn) fillBtn.disabled = false;
    }
  });

  $("sw-approve-safe-btn")?.addEventListener("click", () => {
    const allowProfile = Boolean($("sarthi-allow-profile")?.checked);
    const rows = resolvePreviewRows({ fields: sarthi.analyzedFields, allowProfile, bridgeState: sarthi.bridge, currentOrigin: sarthi.origin });
    for (const r of rows) {
      if (r.canApprove && r.resolvedStatus === "ready" && !r.hard_blocked) {
        sarthi.bridge.fieldDecisions[r.ref] = { ...(sarthi.bridge.fieldDecisions[r.ref] || {}), action: "approve" };
      }
    }
    renderFieldsPane();
  });

  $("sw-fill-approved-btn")?.addEventListener("click", executeApprovedFills);

  // Activity drawer toggle
  $("sw-activity-toggle")?.addEventListener("click", () => toggleActivity());

  // History slide-over drawer
  $("sw-history-toggle")?.addEventListener("click", () => {
    const d = $("sw-history-drawer");
    if (d) d.hidden = !d.hidden;
  });
  $("sw-history-close")?.addEventListener("click", () => {
    if ($("sw-history-drawer")) $("sw-history-drawer").hidden = true;
  });
  $("sarthi-new-btn")?.addEventListener("click", startNewConversation);
  $("sarthi-conv-list")?.addEventListener("click", async (e) => {
    const open = e.target.closest("[data-conv-open]");
    const ren = e.target.closest("[data-conv-rename]");
    const del = e.target.closest("[data-conv-del]");
    if (open) await openConversation(Number(open.dataset.convOpen));
    else if (ren) {
      const next = window.prompt("Rename conversation:");
      if (!next || !next.trim()) return;
      try { await sApi(`/api/sarthi/conversations/${ren.dataset.convRename}`, { method: "PATCH", body: { title: next.trim() } }); await refreshConversations(); } catch (err) { sarthi.toast(err.message); }
    } else if (del) {
      if (!window.confirm("Delete this conversation permanently?")) return;
      try {
        const id = Number(del.dataset.convDel);
        await sApi(`/api/sarthi/conversations/${id}`, { method: "DELETE" });
        if (sarthi.activeConvId === id) startNewConversation();
        await refreshConversations();
      } catch (err) { sarthi.toast(err.message); }
    }
  });

  // Side tabs & mobile tabs
  document.querySelectorAll("[data-sarthi-sidetab]").forEach((btn) => {
    btn.addEventListener("click", () => setSideTab(btn.dataset.sarthiSidetab));
  });
  document.querySelectorAll("[data-sw-mob]").forEach((btn) => {
    btn.addEventListener("click", () => setMobView(btn.dataset.swMob));
  });

  // Dashboard recent chat links
  document.addEventListener("click", (e) => {
    const dConv = e.target.closest("[data-dash-open-conv]");
    if (dConv) {
      document.getElementById("tab-sarthi")?.click();
      openConversation(Number(dConv.dataset.dashOpenConv));
    }
  });
}

export function setSarthiUser(user) {
  if (!user && sarthi.sessionId) killBrowserSession();
  refreshConversations();
}

export function switchSarthiSideTab(which) {
  setSideTab(which);
  setMobView(which);
}
