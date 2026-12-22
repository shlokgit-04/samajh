/* ============================================================
   Samajh Sarthi — stateful AI assistant & real Playwright browser.
   Supports persistent encrypted conversations, SSE streaming,
   safe Markdown, PDF/image attachments, consent-gated Vault
   matching, resizable desktop split-pane, mobile tabs, and
   human-supervised browser automation with SSRF safety status.
   ============================================================ */

import { escHtml, renderMarkdown, safeUrl } from "./safe_md.js";

const $ = (id) => document.getElementById(id);

const sarthiState = {
  conversations: [],
  activeConvId: null,
  messages: [],
  streaming: false,
  abortCtrl: null,
  lastUserMsg: "",
  attachment: null, // { filename, extracted_text, metadata, warnings }
  browserSessionId: null,
  browserAvailable: false,
  browserReason: "",
  browserMeta: null,
  manualControl: false,
  pendingApproval: null, // { kind, params, reason, label }
  activeSideTab: "browser", // "browser" | "reader"
  mobileView: "chat", // "history" | "chat" | "browser" | "reader"
  getLang: () => "en",
  getUser: () => null,
  toast: () => {},
  speak: () => {},
  openAuth: () => {},
  getVaultDocs: () => [],
  onTrackHint: () => {},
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
    const err = new Error((data && (data.detail || data.error)) || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

/* ============================== conversations ============================== */

export async function refreshConversations() {
  const listEl = $("sarthi-conv-list");
  if (!listEl) return;
  const user = sarthiState.getUser();
  if (!user) {
    sarthiState.conversations = [];
    listEl.innerHTML = '<p class="muted small">Sign in to save conversation history across sessions. You can still ask questions below as a guest.</p>';
    renderRecentOnDashboard();
    return;
  }
  try {
    const data = await sApi("/api/sarthi/conversations");
    sarthiState.conversations = data.conversations || [];
    renderConversationList();
    renderRecentOnDashboard();
  } catch {
    listEl.innerHTML = '<p class="muted small">Could not load conversation history.</p>';
  }
}

function renderConversationList() {
  const listEl = $("sarthi-conv-list");
  if (!listEl) return;
  if (!sarthiState.conversations.length) {
    listEl.innerHTML = '<p class="muted small">No saved chats yet. Start a conversation.</p>';
    return;
  }
  listEl.innerHTML = sarthiState.conversations.map((c) => `
    <div class="conv-item ${c.id === sarthiState.activeConvId ? "is-active" : ""}" data-conv-id="${c.id}">
      <button type="button" class="conv-open" data-conv-open="${c.id}" title="${escHtml(c.title)}">${escHtml(c.title)}</button>
      <div class="conv-actions">
        <button type="button" class="icon-mini" data-conv-rename="${c.id}" aria-label="Rename conversation" title="Rename">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
        </button>
        <button type="button" class="icon-mini danger" data-conv-del="${c.id}" aria-label="Delete conversation" title="Delete">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>
        </button>
      </div>
    </div>`).join("");
}

function renderRecentOnDashboard() {
  const host = $("dash-recent-sarthi");
  if (!host) return;
  if (!sarthiState.getUser() || !sarthiState.conversations.length) {
    host.innerHTML = '<p class="muted small">No recent Sarthi conversations yet.</p>';
    return;
  }
  host.innerHTML = sarthiState.conversations.slice(0, 4).map((c) => `
    <div class="dash-mini-row">
      <button type="button" class="link-btn" data-dash-open-conv="${c.id}">${escHtml(c.title)}</button>
      <span class="muted mono small">${escHtml(String(c.updated_at || "").slice(0, 10))}</span>
    </div>`).join("");
}

export async function openConversation(convId) {
  try {
    const data = await sApi(`/api/sarthi/conversations/${convId}`);
    sarthiState.activeConvId = data.conversation.id;
    sarthiState.messages = data.messages || [];
    renderConversationList();
    renderMessages();
    setMobileView("chat");
  } catch (err) {
    sarthiState.toast(err.message);
  }
}

function startNewConversation() {
  if (sarthiState.streaming && sarthiState.abortCtrl) {
    sarthiState.abortCtrl.abort();
  }
  sarthiState.activeConvId = null;
  sarthiState.messages = [];
  sarthiState.attachment = null;
  renderAttachmentChip();
  renderConversationList();
  renderMessages();
  setMobileView("chat");
  $("sarthi-input")?.focus();
}

/* ============================== messages & streaming ============================== */

function renderMessages() {
  const box = $("sarthi-messages");
  if (!box) return;
  if (!sarthiState.messages.length) {
    box.innerHTML = `
      <div class="sarthi-empty">
        <p class="empty-kicker">Sarthi citizen assistant</p>
        <h3>Ask about any rule, scheme, notice, or portal</h3>
        <p class="muted">Samajh is not an official government portal. Verify fees, deadlines, and final submissions on official government sites.</p>
        <div class="suggest-chips">
          <button type="button" class="chip-btn" data-sarthi-prompt="Help me apply for a scholarship on NSP and tell me what documents I need.">Apply for NSP scholarship</button>
          <button type="button" class="chip-btn" data-sarthi-prompt="How do I get an income certificate? List eligibility, documents, and steps.">Income certificate guide</button>
          <button type="button" class="chip-btn" data-sarthi-prompt="Which government schemes fit my profile?">Schemes for my profile</button>
          <button type="button" class="chip-btn" data-sarthi-prompt="Open pmkisan.gov.in and explain what to check.">Check PM-KISAN portal</button>
        </div>
      </div>`;
    return;
  }

  box.innerHTML = sarthiState.messages.map((m, idx) => renderMessageHtml(m, idx)).join("");
  box.scrollTop = box.scrollHeight;
}

function renderVaultMatchHtml(vm) {
  if (!vm) return "";
  const ok = (vm.matched || []).map((x) => `<li class="vm-ok">Available: ${escHtml(x.requirement)} (${escHtml(x.document_label)})</li>`).join("");
  const att = (vm.needs_attention || []).map((x) => `<li class="vm-warn">${escHtml(x.status === "expired" ? "Expired" : "Expiring soon")}: ${escHtml(x.requirement)} (${escHtml(x.document_label)})</li>`).join("");
  const miss = (vm.missing || []).map((x) => `<li class="vm-miss">Missing: ${escHtml(x.requirement)}</li>`).join("");
  if (!ok && !att && !miss) return "";
  return `<div class="vm-inline"><p class="section-label">Vault document check</p><ul>${ok}${att}${miss}</ul><p class="muted small">${escHtml(vm.note || "")}</p></div>`;
}

function renderMessageHtml(m, idx) {
  const isUser = m.role === "user";
  const meta = m.meta || {};
  const steps = Array.isArray(meta.steps) && meta.steps.length
    ? `<details class="sarthi-steps"><summary>Workflow steps (${meta.steps.length})</summary><ul>${meta.steps.map((s) => `<li><strong>${escHtml(s.stage)}:</strong> ${escHtml(s.detail)}</li>`).join("")}</ul></details>`
    : "";
  const notices = Array.isArray(meta.notices) && meta.notices.length
    ? meta.notices.map((n) => `<p class="sarthi-notice">${escHtml(n)}</p>`).join("")
    : "";
  const portalUrl = safeUrl(meta.portal_url || "");
  const portalBtn = portalUrl
    ? `<button type="button" class="link-btn" data-open-browser="${escHtml(portalUrl)}">Open official portal in Browser</button>`
    : "";
  const followUps = Array.isArray(meta.follow_ups) && meta.follow_ups.length
    ? `<div class="suggest-chips">${meta.follow_ups.map((f) => `<button type="button" class="chip-btn" data-sarthi-prompt="${escHtml(f)}">${escHtml(f)}</button>`).join("")}</div>`
    : "";

  const body = isUser
    ? `<p>${escHtml(m.content)}</p>`
    : `${notices}${renderMarkdown(m.content || (m.streaming ? "…" : ""))}${renderVaultMatchHtml(meta.vault_match)}${steps}`;

  const actions = !isUser && !m.streaming && m.content
    ? `<div class="msg-actions">
        <button type="button" class="link-btn" data-copy-msg="${idx}">Copy</button>
        <button type="button" class="link-btn" data-speak-msg="${idx}">Read aloud</button>
        ${portalBtn}
      </div>`
    : "";

  return `
    <div class="msg-row ${isUser ? "is-user" : "is-assistant"}${m.error ? " is-error" : ""}">
      <span class="msg-speaker">${isUser ? "YOU" : "SARTHI"}</span>
      <div class="msg-bubble">
        ${body}
        ${actions}
        ${followUps}
      </div>
    </div>`;
}

function renderAttachmentChip() {
  const host = $("sarthi-attach-chip");
  if (!host) return;
  if (!sarthiState.attachment) {
    host.hidden = true;
    host.innerHTML = "";
    return;
  }
  const a = sarthiState.attachment;
  const warnText = a.warnings && a.warnings.length ? ` · ${a.warnings[0]}` : "";
  host.hidden = false;
  host.innerHTML = `
    <span>Attached: <strong>${escHtml(a.filename)}</strong> (${escHtml(a.metadata?.doc_type || a.mime)})${escHtml(warnText)}</span>
    <button type="button" class="link-btn danger" id="sarthi-attach-remove">Remove</button>`;
  $("sarthi-attach-remove")?.addEventListener("click", () => {
    sarthiState.attachment = null;
    renderAttachmentChip();
  });
}

export async function sendSarthiMessage(text) {
  const message = String(text ?? "").trim();
  if (!message || sarthiState.streaming) return;

  sarthiState.lastUserMsg = message;
  sarthiState.messages.push({ role: "user", content: message, meta: {} });
  const assistantIdx = sarthiState.messages.push({
    role: "assistant",
    content: "",
    streaming: true,
    meta: { steps: [], notices: [] },
  }) - 1;
  renderMessages();

  // Quick check: if user explicitly typed a URL to open and browser is running, hint/open smoothly.
  const urlMatch = message.match(/https?:\/\/[^\s]+/i);
  if (urlMatch && safeUrl(urlMatch[0]) && sarthiState.browserSessionId) {
    navigateBrowser(urlMatch[0]).catch(() => {});
  }

  const allowProfile = Boolean($("sarthi-allow-profile")?.checked);
  const allowVault = Boolean($("sarthi-allow-vault")?.checked);
  const attach = sarthiState.attachment;
  const payload = {
    message,
    conversation_id: sarthiState.activeConvId,
    lang: sarthiState.getLang(),
    allow_profile: allowProfile,
    allow_vault: allowVault,
    attachment_text: attach ? attach.extracted_text || "" : "",
    attachment_meta: attach ? attach.metadata || null : null,
  };

  sarthiState.streaming = true;
  sarthiState.abortCtrl = new AbortController();
  $("sarthi-send").hidden = true;
  $("sarthi-stop").hidden = false;
  $("sarthi-status-bar").textContent = "Thinking…";
  $("sarthi-status-bar").hidden = false;
  $("sarthi-retry").hidden = true;

  try {
    const res = await fetch("/api/sarthi/chat/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      signal: sarthiState.abortCtrl.signal,
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      let errMsg = `Request failed (${res.status})`;
      try { const d = await res.json(); errMsg = d.detail || d.error || errMsg; } catch { /* ignore */ }
      throw new Error(errMsg);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let eventName = "message";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() || "";

      for (const block of blocks) {
        let dataLine = "";
        eventName = "message";
        for (const line of block.split("\n")) {
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLine += line.slice(5).trim();
        }
        if (!dataLine) continue;
        let parsed = null;
        try { parsed = JSON.parse(dataLine); } catch { continue; }
        handleStreamEvent(assistantIdx, eventName, parsed);
      }
    }
    sarthiState.attachment = null;
    renderAttachmentChip();
  } catch (err) {
    const target = sarthiState.messages[assistantIdx];
    if (err.name === "AbortError") {
      target.content = target.content || "Generation stopped.";
      target.meta.notices.push("Stopped by user.");
    } else {
      target.error = true;
      target.content = err.message || "Could not reach Sarthi. Please retry.";
      $("sarthi-retry").hidden = false;
    }
  } finally {
    const target = sarthiState.messages[assistantIdx];
    if (target) target.streaming = false;
    sarthiState.streaming = false;
    sarthiState.abortCtrl = null;
    $("sarthi-send").hidden = false;
    $("sarthi-stop").hidden = true;
    $("sarthi-status-bar").hidden = true;
    renderMessages();
    if (sarthiState.getUser()) refreshConversations();
  }
}

function handleStreamEvent(idx, ev, data) {
  const msg = sarthiState.messages[idx];
  if (!msg) return;
  if (ev === "conversation" && data.conversation_id) {
    sarthiState.activeConvId = data.conversation_id;
  } else if (ev === "status") {
    msg.meta.steps = data.steps || [];
    $("sarthi-status-bar").textContent = `Working: ${data.intent || "analyzing"}…`;
  } else if (ev === "notice") {
    if (data.kind === "pii_masked" && Array.isArray(data.messages)) {
      msg.meta.notices.push(...data.messages);
    } else if (data.kind === "prompt_injection_guard") {
      msg.meta.notices.push("Security guard: suspicious instructions inside document/input were neutralized as data.");
    }
  } else if (ev === "vault_match") {
    msg.meta.vault_match = data;
  } else if (ev === "portal" && data.url) {
    msg.meta.portal_url = data.url;
  } else if (ev === "delta" && data.text) {
    msg.content += data.text;
    renderMessages();
  } else if (ev === "follow_ups") {
    msg.meta.follow_ups = data.items || [];
  } else if (ev === "done") {
    if (data.reply) msg.content = data.reply;
    msg.meta.steps = data.steps || msg.meta.steps;
    msg.meta.portal_url = data.portal_url || msg.meta.portal_url;
    msg.meta.vault_match = data.vault_match || msg.meta.vault_match;
    msg.meta.trace = data.trace || {};
  } else if (ev === "error") {
    msg.error = true;
    msg.content = data.message || "AI service unavailable.";
    $("sarthi-retry").hidden = false;
  }
}

/* ============================== browser panel ============================== */

export async function checkBrowserStatus() {
  try {
    const data = await sApi("/api/sarthi/browser/status");
    sarthiState.browserAvailable = Boolean(data.available);
    sarthiState.browserReason = data.reason || "";
  } catch {
    sarthiState.browserAvailable = false;
    sarthiState.browserReason = "Could not probe browser service status.";
  }
  renderBrowserStatusNote();
}

function renderBrowserStatusNote() {
  const note = $("br-unavailable");
  const controls = $("br-controls");
  if (!note || !controls) return;
  if (!sarthiState.browserAvailable) {
    note.hidden = false;
    note.textContent = `Embedded Playwright browser is unavailable on this host: ${sarthiState.browserReason} External official links open safely in a new tab instead.`;
  } else {
    note.hidden = true;
  }
}

export async function openUrlInBrowser(url) {
  const clean = safeUrl(url);
  if (!clean) {
    sarthiState.toast("Blocked unsafe URL.");
    return;
  }
  setSideTab("browser");
  setMobileView("browser");
  if ($("br-url")) $("br-url").value = clean;

  if (!sarthiState.getUser()) {
    sarthiState.openAuth("login");
    sarthiState.toast("Sign in to launch an isolated Sarthi browser session.");
    return;
  }
  if (!sarthiState.browserAvailable) {
    window.open(clean, "_blank", "noopener,noreferrer");
    return;
  }
  if (!sarthiState.browserSessionId) {
    await startBrowserSession(clean);
  } else {
    await navigateBrowser(clean);
  }
}

async function startBrowserSession(initialUrl = "") {
  if (!sarthiState.getUser()) {
    sarthiState.openAuth("login");
    return;
  }
  const btn = $("br-start-btn");
  if (btn) btn.disabled = true;
  try {
    const mobile = window.innerWidth <= 720;
    const snap = await sApi("/api/sarthi/browser/sessions", {
      method: "POST",
      body: { mobile, initial_url: initialUrl || undefined },
    });
    sarthiState.browserSessionId = snap.session_id;
    sarthiState.pendingApproval = null;
    renderBrowserSnapshot(snap);
    sarthiState.toast("Isolated browser session started.");
  } catch (err) {
    sarthiState.toast(err.message);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function navigateBrowser(url) {
  if (!sarthiState.browserSessionId) {
    await startBrowserSession(url);
    return;
  }
  $("br-status-line").textContent = "Loading safely…";
  try {
    const snap = await sApi(`/api/sarthi/browser/sessions/${sarthiState.browserSessionId}/navigate`, {
      method: "POST",
      body: { url },
    });
    sarthiState.pendingApproval = null;
    renderBrowserSnapshot(snap);
  } catch (err) {
    $("br-status-line").textContent = err.message;
    sarthiState.toast(err.message);
  }
}

async function closeBrowserSession() {
  if (!sarthiState.browserSessionId) return;
  const sid = sarthiState.browserSessionId;
  sarthiState.browserSessionId = null;
  sarthiState.browserMeta = null;
  sarthiState.pendingApproval = null;
  try { await sApi(`/api/sarthi/browser/sessions/${sid}`, { method: "DELETE" }); } catch { /* ignore */ }
  renderBrowserIdle();
  sarthiState.toast("Browser session terminated.");
}

function renderBrowserIdle() {
  $("br-start-btn").hidden = false;
  $("br-close-btn").hidden = true;
  $("br-viewport-wrap").hidden = true;
  $("br-elements-wrap").hidden = true;
  $("br-approval-box").hidden = true;
  $("br-gates-box").hidden = true;
  $("br-status-line").textContent = "No active browser session. Enter an official https:// URL and click Go.";
  $("br-trust-badge").textContent = "Isolated";
  $("br-trust-badge").className = "adm-pill";
}

function renderBrowserSnapshot(snap) {
  sarthiState.browserMeta = snap;
  $("br-start-btn").hidden = true;
  $("br-close-btn").hidden = false;
  $("br-viewport-wrap").hidden = false;
  $("br-elements-wrap").hidden = false;
  if (snap.current_url && snap.current_url !== "about:blank") {
    $("br-url").value = snap.current_url;
  }
  const badge = $("br-trust-badge");
  if (snap.is_gov_domain && snap.is_https) {
    badge.textContent = "HTTPS · Official .gov.in/.nic.in";
    badge.className = "adm-pill active";
  } else if (snap.is_https) {
    badge.textContent = "HTTPS · Non-gov site";
    badge.className = "adm-pill cooldown";
  } else {
    badge.textContent = "Blank / Unverified";
    badge.className = "adm-pill";
  }
  $("br-status-line").textContent = snap.title
    ? `${snap.title} · TTL ${Math.round((snap.ttl_remaining_seconds || 0) / 60)} min`
    : (snap.current_url || "Ready");
  if (snap.screenshot_jpeg_b64) {
    $("br-img").src = `data:image/jpeg;base64,${snap.screenshot_jpeg_b64}`;
  }

  sarthiState.manualControl = Boolean(snap.manual_control);
  if ($("br-manual-btn")) {
    $("br-manual-btn").textContent = sarthiState.manualControl ? "Return control to Sarthi" : "Take manual control";
    $("br-manual-btn").classList.toggle("is-active", sarthiState.manualControl);
  }

  // Detected CAPTCHA / OTP / payment / declaration gates
  const gates = snap.gates || [];
  const gatesBox = $("br-gates-box");
  if (gates.length) {
    gatesBox.hidden = false;
    gatesBox.innerHTML = gates.map((g) => `<p><strong>${escHtml(g.kind.toUpperCase())}:</strong> ${escHtml(g.message)}</p>`).join("");
  } else {
    gatesBox.hidden = true;
    gatesBox.innerHTML = "";
  }

  // Approval banner
  const appBox = $("br-approval-box");
  if (sarthiState.pendingApproval) {
    appBox.hidden = false;
    $("br-approval-text").textContent = sarthiState.pendingApproval.reason;
  } else {
    appBox.hidden = true;
  }

  // Interactive elements list
  const elsHost = $("br-elements");
  const elements = snap.elements || [];
  const vaultDocs = sarthiState.getVaultDocs() || [];
  if (!elements.length) {
    elsHost.innerHTML = '<p class="muted small">No interactive controls detected yet.</p>';
  } else {
    elsHost.innerHTML = elements.slice(0, 30).map((el) => {
      const warnTag = el.requires_approval ? ' <span class="adm-pill disabled">Approval req</span>' : (el.sensitive_field ? ' <span class="adm-pill cooldown">Sensitive</span>' : "");
      if (el.tag === "input" && el.type === "file") {
        const opts = vaultDocs.map((d) => `<option value="${d.id}">${escHtml(d.label)}</option>`).join("");
        return `<div class="br-el-row">
          <span class="br-el-lbl">#${el.ref} File: ${escHtml(el.label)}${warnTag}</span>
          ${vaultDocs.length
            ? `<select class="br-vault-sel" data-for-ref="${el.ref}">${opts}</select>
               <button type="button" class="link-btn" data-br-upload="${el.ref}">Attach approved</button>`
            : '<span class="muted small">No Vault docs saved</span>'}
        </div>`;
      }
      if (el.tag === "input" || el.tag === "textarea" || el.tag === "select") {
        return `<div class="br-el-row">
          <span class="br-el-lbl">#${el.ref} ${escHtml(el.tag)}: ${escHtml(el.label)}${warnTag}</span>
          <input type="${el.type === "password" ? "password" : "text"}" class="br-fill-inp" data-fill-inp="${el.ref}" placeholder="Enter value" />
          <button type="button" class="link-btn" data-br-fill="${el.ref}">Fill</button>
        </div>`;
      }
      return `<div class="br-el-row">
        <span class="br-el-lbl">#${el.ref} ${escHtml(el.tag)}: ${escHtml(el.label)}${warnTag}</span>
        <button type="button" class="link-btn" data-br-click="${el.ref}">Click</button>
      </div>`;
    }).join("");
  }

  // Action log
  const logHost = $("br-action-log");
  const logs = [...(snap.action_log || [])].reverse().slice(0, 12);
  logHost.innerHTML = logs.length
    ? logs.map((l) => `<div class="adm-log-row"><span class="mono small">${escHtml(l.action)}</span> <span class="small ${l.status === "blocked" ? "adm-err" : "muted"}">${escHtml(l.detail)}</span></div>`).join("")
    : '<p class="muted small">No actions yet.</p>';
}

/* ============================== layout / tabs ============================== */

function setSideTab(which) {
  sarthiState.activeSideTab = which;
  document.querySelectorAll("[data-sarthi-sidetab]").forEach((btn) => {
    const active = btn.dataset.sarthiSidetab === which;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  if ($("sarthi-browser-pane")) $("sarthi-browser-pane").hidden = which !== "browser";
  if ($("sarthi-reader-pane")) $("sarthi-reader-pane").hidden = which !== "reader";
}

function setMobileView(view) {
  sarthiState.mobileView = view;
  const shell = $("sarthi-shell");
  if (shell) shell.dataset.mobileView = view;
  document.querySelectorAll("[data-sarthi-mob]").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.sarthiMob === view);
  });
  if (view === "browser") setSideTab("browser");
  if (view === "reader") setSideTab("reader");
}

function initSplitResizer() {
  const handle = $("sarthi-resizer");
  const shell = $("sarthi-split");
  if (!handle || !shell) return;
  const saved = Number(localStorage.getItem("samajh_sarthi_split") || 0);
  if (saved >= 35 && saved <= 70) {
    shell.style.setProperty("--chat-fr", `${saved}%`);
  }
  let dragging = false;
  handle.addEventListener("pointerdown", (e) => {
    dragging = true;
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const rect = shell.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = Math.max(35, Math.min(70, ((e.clientX - rect.left) / rect.width) * 100));
    shell.style.setProperty("--chat-fr", `${pct.toFixed(1)}%`);
    localStorage.setItem("samajh_sarthi_split", pct.toFixed(1));
  });
  handle.addEventListener("pointerup", () => { dragging = false; });
}

/* ============================== init ============================== */

export function initSarthi(deps) {
  Object.assign(sarthiState, deps);
  if (!$("sarthi-form")) return;

  initSplitResizer();
  checkBrowserStatus();
  renderMessages();

  $("sarthi-new-btn")?.addEventListener("click", startNewConversation);
  $("sarthi-stop")?.addEventListener("click", () => {
    if (sarthiState.abortCtrl) sarthiState.abortCtrl.abort();
  });
  $("sarthi-retry")?.addEventListener("click", () => {
    if (sarthiState.lastUserMsg) sendSarthiMessage(sarthiState.lastUserMsg);
  });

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

  // Attachment extraction (local first, no cloud call on upload).
  $("sarthi-attach-btn")?.addEventListener("click", () => $("sarthi-file-input")?.click());
  $("sarthi-file-input")?.addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file, file.name);
    try {
      const data = await sApi("/api/sarthi/attachments/extract", { method: "POST", body: fd });
      sarthiState.attachment = data;
      renderAttachmentChip();
      sarthiState.toast(`Attached ${data.filename} (scanned locally).`);
    } catch (err) {
      sarthiState.toast(err.message);
    } finally {
      e.target.value = "";
    }
  });

  // Conversation list actions
  $("sarthi-conv-list")?.addEventListener("click", async (e) => {
    const open = e.target.closest("[data-conv-open]");
    const ren = e.target.closest("[data-conv-rename]");
    const del = e.target.closest("[data-conv-del]");
    if (open) {
      await openConversation(Number(open.dataset.convOpen));
    } else if (ren) {
      const next = window.prompt("Rename conversation:");
      if (!next || !next.trim()) return;
      try {
        await sApi(`/api/sarthi/conversations/${ren.dataset.convRename}`, {
          method: "PATCH",
          body: { title: next.trim() },
        });
        await refreshConversations();
      } catch (err) { sarthiState.toast(err.message); }
    } else if (del) {
      if (!window.confirm("Delete this conversation permanently?")) return;
      try {
        const id = Number(del.dataset.convDel);
        await sApi(`/api/sarthi/conversations/${id}`, { method: "DELETE" });
        if (sarthiState.activeConvId === id) startNewConversation();
        await refreshConversations();
      } catch (err) { sarthiState.toast(err.message); }
    }
  });

  // Delegated clicks inside chat stream
  $("sarthi-messages")?.addEventListener("click", async (e) => {
    const promptBtn = e.target.closest("[data-sarthi-prompt]");
    if (promptBtn) {
      sendSarthiMessage(promptBtn.dataset.sarthiPrompt);
      return;
    }
    const copyBtn = e.target.closest("[data-copy-msg]");
    if (copyBtn) {
      const m = sarthiState.messages[Number(copyBtn.dataset.copyMsg)];
      if (m && m.content) {
        try { await navigator.clipboard.writeText(m.content); sarthiState.toast("Copied."); } catch { /* ignore */ }
      }
      return;
    }
    const speakBtn = e.target.closest("[data-speak-msg]");
    if (speakBtn) {
      const m = sarthiState.messages[Number(speakBtn.dataset.speakMsg)];
      if (m && m.content) sarthiState.speak(m.content);
      return;
    }
    const openBr = e.target.closest("[data-open-browser]");
    if (openBr) {
      openUrlInBrowser(openBr.dataset.openBrowser);
    }
  });

  // Side pane tabs & mobile view tabs
  document.querySelectorAll("[data-sarthi-sidetab]").forEach((btn) => {
    btn.addEventListener("click", () => setSideTab(btn.dataset.sarthiSidetab));
  });
  document.querySelectorAll("[data-sarthi-mob]").forEach((btn) => {
    btn.addEventListener("click", () => setMobileView(btn.dataset.sarthiMob));
  });

  // Browser toolbar
  $("br-start-btn")?.addEventListener("click", () => startBrowserSession($("br-url")?.value.trim() || ""));
  $("br-close-btn")?.addEventListener("click", closeBrowserSession);
  $("br-url-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const u = $("br-url").value.trim();
    if (!u) return;
    navigateBrowser(u);
  });
  $("br-back-btn")?.addEventListener("click", async () => {
    if (!sarthiState.browserSessionId) return;
    try { renderBrowserSnapshot(await sApi(`/api/sarthi/browser/sessions/${sarthiState.browserSessionId}/history`, { method: "POST", body: { action: "back" } })); } catch (err) { sarthiState.toast(err.message); }
  });
  $("br-fwd-btn")?.addEventListener("click", async () => {
    if (!sarthiState.browserSessionId) return;
    try { renderBrowserSnapshot(await sApi(`/api/sarthi/browser/sessions/${sarthiState.browserSessionId}/history`, { method: "POST", body: { action: "forward" } })); } catch (err) { sarthiState.toast(err.message); }
  });
  $("br-reload-btn")?.addEventListener("click", async () => {
    if (!sarthiState.browserSessionId) return;
    try { renderBrowserSnapshot(await sApi(`/api/sarthi/browser/sessions/${sarthiState.browserSessionId}/history`, { method: "POST", body: { action: "reload" } })); } catch (err) { sarthiState.toast(err.message); }
  });
  $("br-manual-btn")?.addEventListener("click", async () => {
    if (!sarthiState.browserSessionId) return;
    try {
      const meta = await sApi(`/api/sarthi/browser/sessions/${sarthiState.browserSessionId}/manual`, {
        method: "POST",
        body: { enabled: !sarthiState.manualControl },
      });
      renderBrowserSnapshot({ ...sarthiState.browserMeta, ...meta });
    } catch (err) { sarthiState.toast(err.message); }
  });
  $("br-scroll-up")?.addEventListener("click", async () => {
    if (!sarthiState.browserSessionId) return;
    try { renderBrowserSnapshot(await sApi(`/api/sarthi/browser/sessions/${sarthiState.browserSessionId}/scroll`, { method: "POST", body: { direction: "up" } })); } catch (err) { sarthiState.toast(err.message); }
  });
  $("br-scroll-down")?.addEventListener("click", async () => {
    if (!sarthiState.browserSessionId) return;
    try { renderBrowserSnapshot(await sApi(`/api/sarthi/browser/sessions/${sarthiState.browserSessionId}/scroll`, { method: "POST", body: { direction: "down" } })); } catch (err) { sarthiState.toast(err.message); }
  });

  // Coordinate click directly on screenshot image (useful in manual takeover mode!)
  $("br-img")?.addEventListener("click", async (e) => {
    if (!sarthiState.browserSessionId || !sarthiState.browserMeta) return;
    const rect = e.target.getBoundingClientRect();
    const vp = sarthiState.browserMeta.viewport || { width: 1280, height: 800 };
    const x = ((e.clientX - rect.left) / rect.width) * vp.width;
    const y = ((e.clientY - rect.top) / rect.height) * vp.height;
    try {
      const snap = await sApi(`/api/sarthi/browser/sessions/${sarthiState.browserSessionId}/click`, {
        method: "POST",
        body: { x, y, user_confirmed: sarthiState.manualControl },
      });
      renderBrowserSnapshot(snap);
    } catch (err) { sarthiState.toast(err.message); }
  });

  // Interactive element list actions
  $("br-elements")?.addEventListener("click", async (e) => {
    if (!sarthiState.browserSessionId) return;
    const clickBtn = e.target.closest("[data-br-click]");
    const fillBtn = e.target.closest("[data-br-fill]");
    const upBtn = e.target.closest("[data-br-upload]");
    try {
      if (clickBtn) {
        const ref = Number(clickBtn.dataset.brClick);
        const res = await sApi(`/api/sarthi/browser/sessions/${sarthiState.browserSessionId}/click`, {
          method: "POST",
          body: { ref, user_confirmed: false },
        });
        if (res.approval_required) {
          sarthiState.pendingApproval = { kind: "click", ref, reason: res.reason };
          renderBrowserSnapshot({ ...sarthiState.browserMeta, ...res.session });
        } else {
          sarthiState.pendingApproval = null;
          renderBrowserSnapshot(res);
        }
      } else if (fillBtn) {
        const ref = Number(fillBtn.dataset.brFill);
        const inp = document.querySelector(`[data-fill-inp="${ref}"]`);
        const value = inp ? inp.value : "";
        const res = await sApi(`/api/sarthi/browser/sessions/${sarthiState.browserSessionId}/fill`, {
          method: "POST",
          body: { ref, value, user_confirmed: false },
        });
        if (res.approval_required) {
          sarthiState.pendingApproval = { kind: "fill", ref, value, reason: res.reason };
          renderBrowserSnapshot({ ...sarthiState.browserMeta, ...res.session });
        } else {
          sarthiState.pendingApproval = null;
          renderBrowserSnapshot(res);
        }
      } else if (upBtn) {
        const ref = Number(upBtn.dataset.brUpload);
        const sel = document.querySelector(`.br-vault-sel[data-for-ref="${ref}"]`);
        const docId = sel ? Number(sel.value) : 0;
        if (!docId) return;
        if (!window.confirm("Upload this Vault document to the current official webpage?")) return;
        const res = await sApi(`/api/sarthi/browser/sessions/${sarthiState.browserSessionId}/upload-vault`, {
          method: "POST",
          body: { ref, vault_doc_id: docId, user_confirmed: true },
        });
        renderBrowserSnapshot(res);
        sarthiState.toast("Approved Vault document attached.");
      }
    } catch (err) { sarthiState.toast(err.message); }
  });

  // Approval confirmation / cancel
  $("br-approve-btn")?.addEventListener("click", async () => {
    const p = sarthiState.pendingApproval;
    if (!p || !sarthiState.browserSessionId) return;
    sarthiState.pendingApproval = null;
    try {
      const endpoint = p.kind === "fill" ? "fill" : "click";
      const body = p.kind === "fill"
        ? { ref: p.ref, value: p.value, user_confirmed: true }
        : { ref: p.ref, user_confirmed: true };
      const snap = await sApi(`/api/sarthi/browser/sessions/${sarthiState.browserSessionId}/${endpoint}`, {
        method: "POST",
        body,
      });
      renderBrowserSnapshot(snap);
    } catch (err) { sarthiState.toast(err.message); }
  });
  $("br-cancel-approval-btn")?.addEventListener("click", () => {
    sarthiState.pendingApproval = null;
    if ($("br-approval-box")) $("br-approval-box").hidden = true;
  });

  // Global hook for Dashboard recent chats
  document.addEventListener("click", (e) => {
    const dConv = e.target.closest("[data-dash-open-conv]");
    if (dConv) {
      document.getElementById("tab-sarthi")?.click();
      openConversation(Number(dConv.dataset.dashOpenConv));
    }
  });
}

export function setSarthiUser(user) {
  if (!user && sarthiState.browserSessionId) {
    closeBrowserSession();
  }
  refreshConversations();
}

export function switchSarthiSideTab(which) {
  setSideTab(which);
  setMobileView(which);
}
