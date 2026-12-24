/* ============================================================
   Samajh Sarthi — Agentic Multi-Tab Browser Workspace Controller
   Phase 9: Beginner-first Simple Mode (default) + Advanced Mode,
   5-step onboarding, redesigned Start Page, grouped Form Review,
   streaming delta patcher, dynamic viewport coords, mobile dock.

   Strict CSP, zero inline event handlers, safe DOM escaping everywhere.
   Never logs plaintext sensitive values or encryption keys.
   ============================================================ */

import { escHtml, renderMarkdown, safeUrl } from "./safe_md.js";
import {
  formatBeginnerError,
  formatFieldExplanation,
  formatStageDetail,
  formatStageLabel,
  sourceLabel,
  tSarthi,
} from "./sarthi_copy.js";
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
const LS_MODE = "samajh_sarthi_mode";
const LS_ONBOARDED = "samajh_sarthi_onboarded";
const LS_RECENT = "samajh_sarthi_recent_sites";

const sarthi = {
  conversations: [],
  activeConvId: null,
  messages: [],
  streaming: false,
  abortCtrl: null,
  activeTaskId: null,
  lastUserMsg: "",
  attachment: null,

  // Interface mode & onboarding
  mode: localStorage.getItem(LS_MODE) === "advanced" ? "advanced" : "simple",
  onbStep: 0,
  lastOpMs: null,
  lastTaskMs: null,

  // Browser workspace state
  browserAvailable: false,
  browserReason: "",
  sessionId: null,
  activeTabId: "",
  tabs: [],
  viewport: { width: 1280, height: 800 },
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
  pendingApproval: null,

  // UI view state
  activeSideTab: "agent",
  mobView: "browser",

  // Injected host deps
  getLang: () => "en",
  getUser: () => null,
  toast: () => {},
  speak: () => {},
  openAuth: () => {},
  getVaultDocs: () => [],
  getCatalogItems: () => [],
  openExplore: () => {},
  openDashboard: () => {},
};

const txt = (key, fallback = "") => tSarthi(sarthi.getLang(), key, fallback);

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

function normalizeUserUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)) return s;
  return `https://${s}`;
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

/* ============================== Safe Recent Sites ============================== */

function loadRecentSites() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_RECENT) || "[]");
    return Array.isArray(raw) ? raw.filter((x) => x && safeUrl(x.url)).slice(0, 4) : [];
  } catch {
    return [];
  }
}

function saveRecentSite(url, title = "") {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return;
    // Strip query string and hash so sensitive parameters are never stored locally.
    const cleanUrl = `${parsed.origin}${parsed.pathname}`;
    const host = parsed.hostname;
    if (host === "localhost" || host === "127.0.0.1") return;
    const prev = loadRecentSites().filter((x) => x.url !== cleanUrl);
    prev.unshift({ url: cleanUrl, label: (title || host).slice(0, 40) });
    localStorage.setItem(LS_RECENT, JSON.stringify(prev.slice(0, 4)));
    renderStartPage();
  } catch { /* ignore */ }
}

function renderStartPage() {
  const recent = loadRecentSites();
  const recentWrap = $("sw-recent-wrap");
  const recentList = $("sw-recent-list");
  const contBtn = $("sw-continue-btn");
  if (recentWrap && recentList) {
    recentWrap.hidden = recent.length === 0;
    recentList.innerHTML = recent.map((s) =>
      `<button type="button" class="sw-chip" data-open-browser="${escHtml(s.url)}">${escHtml(s.label)}</button>`
    ).join("");
    if (contBtn) {
      contBtn.hidden = recent.length === 0;
      contBtn.dataset.openBrowser = recent[0]?.url || "";
    }
  }

  const offHost = $("sw-official-links");
  if (offHost) {
    // Pull strictly verified official URLs from Samajh's own catalog (zero fabricated links).
    const items = sarthi.getCatalogItems() || [];
    const seen = new Set();
    const picks = [];
    for (const it of items) {
      const u = safeUrl(it.official_url || "");
      if (!u || seen.has(u)) continue;
      try {
        const host = new URL(u).hostname.toLowerCase();
        if (!host.endsWith(".gov.in") && !host.endsWith(".nic.in")) continue;
      } catch {
        continue;
      }
      seen.add(u);
      picks.push({ url: u, name: String(it.name || "").split("(")[0].trim().slice(0, 32) });
      if (picks.length >= 6) break;
    }
    if (picks.length) {
      offHost.innerHTML = picks.map((p) =>
        `<button type="button" class="sw-chip" data-open-browser="${escHtml(p.url)}">${escHtml(p.name)}</button>`
      ).join("");
    } else {
      offHost.innerHTML = '<span class="small sw-muted-text">Official directory loads from Explore.</span>';
    }
  }
}

/* ============================== Display Mode & Copy ============================== */

function syncPermissionCheckboxes(source) {
  const pairs = [
    ["sarthi-allow-profile", "sw-set-profile"],
    ["sarthi-allow-vault", "sw-set-vault"],
    ["sarthi-ai-consent", "sw-set-ai"],
  ];
  for (const [advId, setId] of pairs) {
    const advEl = $(advId);
    const setEl = $(setId);
    if (!advEl || !setEl) continue;
    if (source === "settings") advEl.checked = setEl.checked;
    else setEl.checked = advEl.checked;
  }
}

function applyMode(nextMode) {
  sarthi.mode = nextMode === "advanced" ? "advanced" : "simple";
  localStorage.setItem(LS_MODE, sarthi.mode);
  const shell = $("sarthi-shell");
  if (shell) shell.dataset.mode = sarthi.mode;
  document.querySelectorAll("[data-sw-mode]").forEach((btn) => {
    const active = btn.dataset.swMode === sarthi.mode;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-checked", String(active));
  });
  renderStaticCopy();
  renderActivity();
  renderMessages();
  renderFieldsPane();
  renderPerfMetrics();
}

function renderStaticCopy() {
  const isAdv = sarthi.mode === "advanced";
  if ($("sw-start-title")) $("sw-start-title").textContent = txt("start.title");
  if ($("br-idle-note")) $("br-idle-note").textContent = txt("start.subtitle");
  if ($("br-home-url")) $("br-home-url").placeholder = txt("start.placeholder");
  if ($("br-start-btn")) $("br-start-btn").textContent = txt("start.open");
  if ($("sw-recent-title")) $("sw-recent-title").textContent = txt("start.recent");
  if ($("sw-continue-btn")) $("sw-continue-btn").textContent = txt("start.continue");
  if ($("sw-tasks-title")) $("sw-tasks-title").textContent = txt("start.tasks");
  if ($("sw-official-title")) $("sw-official-title").textContent = txt("start.official");
  if ($("sw-official-note")) $("sw-official-note").textContent = txt("start.officialNote");
  if ($("sw-settings-title")) $("sw-settings-title").textContent = txt("settings.title");
  if ($("sw-mode-label")) $("sw-mode-label").textContent = txt("settings.mode");
  if ($("sw-settings-help-btn")) $("sw-settings-help-btn").textContent = txt("settings.help");
  if ($("sarthi-input")) $("sarthi-input").placeholder = txt("agent.placeholder");
  if ($("sarthi-send")) $("sarthi-send").textContent = isAdv ? "Run" : txt("agent.send");
  if ($("sarthi-stop")) $("sarthi-stop").textContent = txt("agent.stop");
  if ($("sw-task-banner-stop")) $("sw-task-banner-stop").textContent = txt("agent.stop");
  if ($("sw-activity-stop")) $("sw-activity-stop").textContent = txt("agent.stop");
  if ($("sw-mob-stop-btn")) $("sw-mob-stop-btn").textContent = txt("agent.stop");
  if ($("sw-review-all-btn")) $("sw-review-all-btn").textContent = txt("btn.reviewAll");
  if ($("sw-approve-safe-btn")) $("sw-approve-safe-btn").textContent = isAdv ? "Approve safe" : txt("btn.approveSelected");
  if ($("sw-fill-approved-btn")) $("sw-fill-approved-btn").textContent = isAdv ? "Fill approved" : txt("btn.fillApproved");

  document.querySelectorAll("[data-sw-task]").forEach((btn) => {
    btn.textContent = txt(`task.${btn.dataset.swTask}`, btn.textContent);
  });
}

function renderPerfMetrics() {
  if ($("sw-pm-op")) $("sw-pm-op").textContent = sarthi.lastOpMs != null ? `${sarthi.lastOpMs} ms` : "—";
  if ($("sw-pm-task")) $("sw-pm-task").textContent = sarthi.lastTaskMs != null ? `${sarthi.lastTaskMs} ms` : "—";
  if ($("sw-pm-tabs")) $("sw-pm-tabs").textContent = String(sarthi.tabs.length);
  if ($("sw-pm-sess")) $("sw-pm-sess").textContent = sarthi.sessionId ? sarthi.sessionId.slice(0, 8) : "idle";
}

/* ============================== First-Time Onboarding ============================== */

const ONB_STEPS = [1, 2, 3, 4, 5];

function showOnboarding(step = 0) {
  const modal = $("sw-onboarding");
  if (!modal) return;
  sarthi.onbStep = Math.max(0, Math.min(ONB_STEPS.length - 1, step));
  const num = ONB_STEPS[sarthi.onbStep];
  if ($("sw-onb-kicker")) $("sw-onb-kicker").textContent = `${txt("onb.kicker")} · ${num} / 5`;
  if ($("sw-onb-title")) $("sw-onb-title").textContent = txt(`onb.${num}.title`);
  if ($("sw-onb-body")) $("sw-onb-body").textContent = txt(`onb.${num}.body`);
  if ($("sw-onb-skip")) $("sw-onb-skip").textContent = txt("onb.skip");
  if ($("sw-onb-back")) {
    $("sw-onb-back").textContent = txt("onb.back");
    $("sw-onb-back").disabled = sarthi.onbStep === 0;
  }
  if ($("sw-onb-next")) {
    $("sw-onb-next").textContent = sarthi.onbStep === ONB_STEPS.length - 1 ? txt("onb.done") : txt("onb.next");
  }
  if ($("sw-onb-dots")) {
    $("sw-onb-dots").innerHTML = ONB_STEPS.map((_n, i) =>
      `<span class="sw-onb-dot ${i === sarthi.onbStep ? "is-active" : ""}"></span>`
    ).join("");
  }
  modal.hidden = false;
  $("sw-onb-next")?.focus();
}

function dismissOnboarding() {
  localStorage.setItem(LS_ONBOARDED, "1");
  const modal = $("sw-onboarding");
  if (modal) modal.hidden = true;
  $("sw-help-btn")?.focus();
}

/* ============================== Activity Timeline ============================== */

function pushActivity({ stage, label, detail = "", status = "done", tabId = "", at = "", stageMs = null }) {
  sarthi.activity.push({
    stage: String(stage || "event"),
    label: String(label || ""),
    detail: String(detail || ""),
    status: String(status || "done"),
    tabId: String(tabId || sarthi.activeTabId || ""),
    at: at ? at.slice(11, 19) : new Date().toISOString().slice(11, 19),
    stageMs: stageMs != null ? Number(stageMs) : null,
  });
  if (sarthi.activity.length > 80) {
    sarthi.activity = sarthi.activity.slice(-80);
  }
  renderActivity();
}

function renderActivity() {
  const isAdv = sarthi.mode === "advanced";
  const toggle = $("sw-activity-toggle");
  const stateEl = $("sw-activity-state");
  const detailEl = $("sw-activity-detail");
  const dot = $("sw-activity-dot");
  const stopBtn = $("sw-activity-stop");
  const body = $("sw-activity-body");
  const mobDot = $("sw-mob-dot");
  const mobLabel = $("sw-mob-ask-label");
  const taskBanner = $("sw-task-banner");
  const taskBannerText = $("sw-task-banner-text");

  if (toggle) toggle.textContent = isAdv ? `Activity (${sarthi.activity.length})` : (sarthi.activityExpanded ? "Hide updates" : "Updates");
  if (stopBtn) stopBtn.hidden = !sarthi.streaming;
  if ($("sw-mob-stop-btn")) $("sw-mob-stop-btn").hidden = !sarthi.streaming;

  const latest = sarthi.activity[sarthi.activity.length - 1];
  const dotCls = latest
    ? (latest.status === "running" ? "run" : latest.status === "waiting" ? "priv" : (latest.status === "blocked" || latest.status === "error") ? "bad" : "gov")
    : "";

  if (latest) {
    const shownLabel = formatStageLabel(latest.stage, latest.label, sarthi.mode, sarthi.getLang());
    const shownDetail = formatStageDetail(latest.stage, latest.detail, sarthi.mode);
    if (stateEl) stateEl.textContent = shownLabel;
    if (detailEl) detailEl.textContent = shownDetail || (isAdv && sarthi.origin ? `${sarthi.activeTabId} · ${sarthi.origin}` : "");
    if (dot) dot.className = `sw-dot ${dotCls}`;
    if (mobDot) mobDot.className = `sw-dot ${dotCls}`;
    if (mobLabel) mobLabel.textContent = sarthi.streaming ? shownLabel : "Ask Sarthi…";
    if (taskBanner && taskBannerText) {
      taskBanner.hidden = !sarthi.streaming;
      taskBannerText.textContent = shownLabel;
    }
  } else {
    if (stateEl) stateEl.textContent = txt("status.ready");
    if (detailEl) detailEl.textContent = txt("status.readySub");
    if (dot) dot.className = "sw-dot";
    if (mobDot) mobDot.className = "sw-dot";
    if (mobLabel) mobLabel.textContent = "Ask Sarthi…";
    if (taskBanner) taskBanner.hidden = !sarthi.streaming;
  }

  if (!body) return;
  if (!sarthi.activity.length) {
    body.innerHTML = `<p class="small sw-muted-text">${isAdv ? "No execution events yet. Every event corresponds to a real backend browser or permission action." : "No updates yet. Actions appear here as they happen."}</p>`;
    return;
  }
  body.innerHTML = [...sarthi.activity].reverse().map((ev) => {
    const shownLabel = formatStageLabel(ev.stage, ev.label, sarthi.mode, sarthi.getLang());
    const shownDetail = formatStageDetail(ev.stage, ev.detail, sarthi.mode);
    const msTag = isAdv && ev.stageMs != null ? ` (${ev.stageMs} ms)` : "";
    return `
      <div class="sw-event-row is-${escHtml(ev.status)}">
        <span class="sw-event-time">${escHtml(ev.at)}</span>
        <span class="sw-event-tab">${escHtml(isAdv ? (ev.tabId || "session") : "")}</span>
        <span><strong class="sw-event-stage">${escHtml(shownLabel)}</strong>${shownDetail ? ` — ${escHtml(shownDetail)}` : ""}${escHtml(msTag)}</span>
        <span class="sw-event-status">${escHtml(ev.status)}</span>
      </div>`;
  }).join("");
}

function toggleActivity(forceState = null) {
  sarthi.activityExpanded = forceState === null ? !sarthi.activityExpanded : Boolean(forceState);
  const body = $("sw-activity-body");
  const toggle = $("sw-activity-toggle");
  if (body) body.hidden = !sarthi.activityExpanded;
  if (toggle) toggle.setAttribute("aria-expanded", String(sarthi.activityExpanded));
  renderActivity();
}

/* ============================== Conversations ============================== */

export async function refreshConversations() {
  const listEl = $("sarthi-conv-list");
  if (!listEl) return;
  const user = sarthi.getUser();
  if (!user) {
    sarthi.conversations = [];
    listEl.innerHTML = '<p class="small muted">Sign in to save your chats across visits.</p>';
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
        <button type="button" class="icon-mini" data-conv-rename="${c.id}" aria-label="Rename chat" title="Rename">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
        </button>
        <button type="button" class="icon-mini danger" data-conv-del="${c.id}" aria-label="Delete chat" title="Delete">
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
    sarthi.toast(formatBeginnerError(err, sarthi.mode, sarthi.getLang()));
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

/* ============================== Messages (with delta patching!) ============================== */

function renderMessages() {
  const box = $("sarthi-messages");
  if (!box) return;
  if (!sarthi.messages.length) {
    box.innerHTML = `
      <div class="sw-greet-card">
        <h3>${escHtml(txt("agent.greeting"))}</h3>
        <p>${escHtml(txt("agent.sub"))}</p>
        <div class="sw-prompts">
          <button type="button" class="sw-chip" data-sarthi-prompt="Help me fill the form on this website.">${escHtml(txt("agent.chip.fill"))}</button>
          <button type="button" class="sw-chip" data-sarthi-prompt="Find a scholarship I can apply for and explain the steps.">${escHtml(txt("agent.chip.scholarship"))}</button>
          <button type="button" class="sw-chip" data-sarthi-prompt="Explain what this website is asking in simple words.">${escHtml(txt("agent.chip.explain"))}</button>
          <button type="button" class="sw-chip" data-sarthi-prompt="Check my eligibility requirements on this page.">${escHtml(txt("agent.chip.eligibility"))}</button>
          <button type="button" class="sw-chip" data-sarthi-prompt="Compare the application form with the other open page.">${escHtml(txt("agent.chip.compare"))}</button>
        </div>
      </div>`;
    return;
  }

  const isAdv = sarthi.mode === "advanced";
  box.innerHTML = sarthi.messages.map((m, idx) => {
    const isUser = m.role === "user";
    const meta = m.meta || {};
    const roleTag = isUser ? "You" : (isAdv && meta.ai_used === false ? "Sarthi · Local" : "Sarthi");
    const tabPill = isAdv && meta.tab_id ? `<span class="sw-pill">${escHtml(meta.tab_id)}</span>` : "";
    const notices = (meta.notices || []).map((n) => `<p class="sw-banner warn" style="margin-bottom:6px">${escHtml(n)}</p>`).join("");
    const portalUrl = safeUrl(meta.portal_url || "");
    const portalBtn = portalUrl
      ? `<button type="button" class="sw-text-btn" data-open-browser="${escHtml(portalUrl)}">Open website</button>`
      : "";
    const actions = !isUser && !m.streaming && m.content
      ? `<div class="sw-msg-actions">
          <button type="button" class="sw-text-btn" data-copy-msg="${idx}">Copy</button>
          <button type="button" class="sw-text-btn" data-speak-msg="${idx}">Read aloud</button>
          ${portalBtn}
          ${meta.open_fields ? `<button type="button" class="sw-text-btn" data-sw-open-fields="1">${isAdv ? "Review field preview" : "Review form details"}</button>` : ""}
        </div>`
      : "";
    return `
      <div class="sw-msg ${isUser ? "is-user" : ""}${m.error ? " is-error" : ""}" data-msg-idx="${idx}">
        <span class="sw-msg-role">${escHtml(roleTag)} ${tabPill}</span>
        <div class="sw-msg-body">
          ${notices}
          <div class="sw-msg-content">${isUser ? `<p>${escHtml(m.content)}</p>` : renderMarkdown(m.content || (m.streaming ? "Checking…" : ""))}</div>
          ${actions}
        </div>
      </div>`;
  }).join("");
  box.scrollTop = box.scrollHeight;
}

// Lightweight delta updater avoids re-parsing and rebuilding the entire chat DOM on every SSE token.
function patchStreamingMessage(idx) {
  const m = sarthi.messages[idx];
  const node = document.querySelector(`.sw-msg[data-msg-idx="${idx}"] .sw-msg-content`);
  if (!m || !node) {
    renderMessages();
    return;
  }
  node.innerHTML = renderMarkdown(m.content || "Checking…");
  const box = $("sarthi-messages");
  if (box) box.scrollTop = box.scrollHeight;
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
    <span>Attached: <strong>${escHtml(a.filename)}</strong></span>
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
    pushActivity({ stage: "stopped", label: "Stopped by user", detail: sarthi.mode === "advanced" ? `Cancelled task ${tid}.` : "", status: "blocked" });
  }
  setStreamingUi(false);
}

function setStreamingUi(on) {
  sarthi.streaming = on;
  if ($("sarthi-send")) $("sarthi-send").hidden = on;
  if ($("sarthi-stop")) $("sarthi-stop").hidden = !on;
  if ($("sw-activity-stop")) $("sw-activity-stop").hidden = !on;
  if ($("sw-mob-stop-btn")) $("sw-mob-stop-btn").hidden = !on;
  if ($("sw-task-banner")) $("sw-task-banner").hidden = !on;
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

  // Auto-open Sarthi panel cleanly on mobile when a task starts.
  if (window.innerWidth <= 820) setMobView("agent");

  if (sarthi.sessionId && sarthi.getUser()) {
    await runAgentTask(message);
    return;
  }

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
  if ($("sw-retry-bar")) $("sw-retry-bar").hidden = true;
  pushActivity({ stage: "understand", label: "Analyzing request", detail: "Chat mode (no website open).", status: "running" });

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
      const err = new Error(errMsg);
      err.status = res.status;
      throw err;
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
        if (data.kind === "prompt_injection_guard") msg.meta.notices.push("Untrusted instructions in the text were ignored for safety.");
      } else if (ev === "portal" && data.url) {
        msg.meta.portal_url = data.url;
      } else if (ev === "delta" && data.text) {
        msg.content += data.text;
        patchStreamingMessage(assistantIdx);
      } else if (ev === "done") {
        if (data.reply) msg.content = data.reply;
        msg.meta.portal_url = data.portal_url || msg.meta.portal_url;
        pushActivity({ stage: "report", label: "Reply ready", detail: "Chat response completed.", status: "done" });
      } else if (ev === "error") {
        msg.error = true;
        msg.content = formatBeginnerError(data.message || "AI service unavailable.", sarthi.mode, sarthi.getLang());
        pushActivity({ stage: "error", label: "Unable to reply", detail: data.message || "", status: "error" });
        if ($("sw-retry-bar")) $("sw-retry-bar").hidden = false;
      }
    });
    sarthi.attachment = null;
    renderAttachmentChip();
  } catch (err) {
    const target = sarthi.messages[assistantIdx];
    if (err.name === "AbortError") {
      target.content = target.content || txt("status.stopped");
    } else {
      target.error = true;
      target.content = formatBeginnerError(err, sarthi.mode, sarthi.getLang());
      if ($("sw-retry-bar")) $("sw-retry-bar").hidden = false;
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
  if ($("sw-retry-bar")) $("sw-retry-bar").hidden = true;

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
      const err = new Error(errMsg);
      err.status = res.status;
      throw err;
    }

    await consumeSseResponse(res, (ev, data) => {
      const msg = sarthi.messages[assistantIdx];
      if (!msg) return;
      if (ev === "task_started") {
        sarthi.activeTaskId = data.task_id;
        pushActivity({ stage: "understand", label: "Task started", detail: `${data.tab_id} · ${data.origin || data.url}`, status: "running", tabId: data.tab_id, at: data.at });
      } else if (ev === "stage") {
        pushActivity({ stage: data.stage, label: data.label, detail: data.detail, status: data.status, tabId: data.tab_id, at: data.at, stageMs: data.stage_ms });
      } else if (ev === "security_notice") {
        msg.meta.notices.push(data.message);
        pushActivity({ stage: "security", label: "Safety check", detail: data.message, status: "blocked", at: data.at });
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
          stage: "compare_tabs",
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
        if (data.total_ms != null) sarthi.lastTaskMs = data.total_ms;
        renderPerfMetrics();
        if (data.summary && data.summary.total > 0) {
          setSideTab("fields");
        }
      } else if (ev === "task_cancelled") {
        msg.meta.notices.push(txt("status.stopped"));
        pushActivity({ stage: "cancelled", label: "Task cancelled", detail: data.reason || "", status: "blocked", at: data.at });
      } else if (ev === "task_error") {
        msg.error = true;
        msg.content = formatBeginnerError(data.message || "Agent execution failed.", sarthi.mode, sarthi.getLang());
        pushActivity({ stage: "error", label: "Task error", detail: data.message || "", status: "error", at: data.at });
      }
    });
  } catch (err) {
    const target = sarthi.messages[assistantIdx];
    if (err.name === "AbortError") {
      target.content = target.content || txt("status.stopped");
    } else {
      target.error = true;
      target.content = formatBeginnerError(err, sarthi.mode, sarthi.getLang());
      if ($("sw-retry-bar")) $("sw-retry-bar").hidden = false;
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
    sarthi.browserReason = "Could not reach browser service.";
  }
  const note = $("br-unavailable");
  if (!note) return;
  if (!sarthi.browserAvailable) {
    note.hidden = false;
    note.textContent = formatBeginnerError(`Browser unavailable: ${sarthi.browserReason}`, sarthi.mode, sarthi.getLang());
  } else {
    note.hidden = true;
  }
}

export async function openUrlInBrowser(url) {
  const normalized = normalizeUserUrl(url);
  const clean = safeUrl(normalized);
  if (!clean) {
    sarthi.toast(formatBeginnerError("Blocked unsafe URL.", sarthi.mode, sarthi.getLang()));
    return;
  }
  setMobView("browser");
  if ($("br-url")) $("br-url").value = clean;
  if (!sarthi.getUser()) {
    sarthi.openAuth("login");
    sarthi.toast("Please sign in to open a website in Sarthi.");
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
  const cleanInit = initialUrl ? safeUrl(normalizeUserUrl(initialUrl)) : "";
  const btn = $("br-start-btn");
  if (btn) btn.disabled = true;
  try {
    const mobile = window.innerWidth <= 820;
    const snap = await sApi("/api/sarthi/browser/sessions", {
      method: "POST",
      body: { mobile, initial_url: cleanInit || undefined },
    });
    sarthi.sessionId = snap.session_id;
    applyBrowserSnapshot(snap);
    pushActivity({ stage: "browser", label: "Isolated browser started", detail: `Session ${snap.session_id.slice(0, 8)} · ${snap.tabs?.length || 1} tab(s)`, status: "done", tabId: snap.active_tab_id });
    if (cleanInit) saveRecentSite(cleanInit, snap.title || "");
  } catch (err) {
    sarthi.toast(formatBeginnerError(err, sarthi.mode, sarthi.getLang()));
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
    sarthi.toast(formatBeginnerError(err, sarthi.mode, sarthi.getLang()));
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
    sarthi.toast(formatBeginnerError(err, sarthi.mode, sarthi.getLang()));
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
    sarthi.toast(formatBeginnerError(err, sarthi.mode, sarthi.getLang()));
  }
}

async function navigateTab(url, tabId = sarthi.activeTabId) {
  const normalized = normalizeUserUrl(url);
  if (!sarthi.sessionId) {
    await startBrowserSession(normalized);
    return;
  }
  if ($("br-status-line")) $("br-status-line").textContent = "Opening website safely…";
  try {
    const snap = await sApi(`/api/sarthi/browser/sessions/${sarthi.sessionId}/tabs/${encodeURIComponent(tabId)}/navigate`, {
      method: "POST",
      body: { url: normalized },
    });
    sarthi.pendingApproval = null;
    sarthi.analyzedFields = [];
    sarthi.fillResults.clear();
    applyBrowserSnapshot(snap);
    renderFieldsPane();
    saveRecentSite(snap.current_url || normalized, snap.title || "");
    pushActivity({ stage: "navigate", label: "Opened website", detail: `${snap.origin || normalized} (${snap.trust?.label || "Unverified"})`, status: "done", tabId: snap.tab_id });
  } catch (err) {
    const friendly = formatBeginnerError(err, sarthi.mode, sarthi.getLang());
    if ($("br-status-line")) $("br-status-line").textContent = friendly;
    sarthi.toast(friendly);
    pushActivity({ stage: "blocked", label: "Website blocked", detail: err.message, status: "blocked", tabId });
  }
}

async function inspectActiveForm() {
  if (!sarthi.sessionId || !sarthi.activeTabId) {
    sarthi.toast("Open a website first.");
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
    sarthi.toast(formatBeginnerError(err, sarthi.mode, sarthi.getLang()));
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
  renderPerfMetrics();
  pushActivity({ stage: "stopped", label: "Session terminated", detail: "Browser context & temp files wiped.", status: "blocked" });
  sarthi.toast("Browser closed and temporary data cleared.");
}

function renderBrowserIdle() {
  if ($("br-idle-state")) $("br-idle-state").hidden = false;
  if ($("br-viewport-wrap")) $("br-viewport-wrap").hidden = true;
  if ($("br-close-btn")) $("br-close-btn").hidden = true;
  if ($("br-trust-text")) $("br-trust-text").textContent = sarthi.mode === "advanced" ? "Isolated" : "Safe browser";
  if ($("br-trust-badge")) $("br-trust-badge").className = "sw-origin-pill";
  if ($("br-trust-dot")) $("br-trust-dot").className = "sw-dot";
  if ($("br-status-line")) $("br-status-line").textContent = txt("status.readySub");
  if ($("sw-banners")) $("sw-banners").innerHTML = "";
  if ($("sw-tab-list")) {
    $("sw-tab-list").innerHTML = '<div class="sw-btab is-active" role="tab" aria-selected="true"><span class="sw-dot"></span><button type="button" class="sw-btab-title">New tab</button></div>';
  }
  renderStartPage();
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
  if (snap.viewport && snap.viewport.width && snap.viewport.height) {
    sarthi.viewport = { width: Number(snap.viewport.width), height: Number(snap.viewport.height) };
  }
  if (snap.last_op_ms != null) sarthi.lastOpMs = snap.last_op_ms;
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
  if ($("br-trust-text")) $("br-trust-text").textContent = sarthi.trust?.label || (sarthi.mode === "advanced" ? "Isolated" : "Safe browser");

  if ($("br-status-line")) {
    const mins = Math.max(0, Math.round((snap.ttl_remaining_seconds || 0) / 60));
    $("br-status-line").textContent = sarthi.mode === "advanced"
      ? `${sarthi.origin || "about:blank"} · ${sarthi.activeTabId} · TTL ${mins}m${sarthi.lastOpMs != null ? ` · ${sarthi.lastOpMs} ms` : ""}`
      : (sarthi.origin ? `${shortHost(sarthi.origin)} · ${sarthi.trust?.label || "Unverified website"}` : txt("status.readySub"));
  }
  if ($("br-manual-btn")) {
    $("br-manual-btn").classList.toggle("is-active", sarthi.manualControl);
    $("br-manual-btn").textContent = sarthi.manualControl ? "Manual ON" : "Manual";
  }
  if ($("br-frame-wrap")) {
    $("br-frame-wrap").classList.toggle("manual-mode", sarthi.manualControl);
  }

  const dlBtn = $("br-dl-toggle");
  if (dlBtn) {
    dlBtn.hidden = sarthi.downloads.length === 0;
    dlBtn.textContent = `Downloads (${sarthi.downloads.length})`;
  }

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

  renderPerfMetrics();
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
      body: { tab_id: p.tabId, expected_origin: p.origin, ref: p.ref, user_confirmed: true },
    });
    applyBrowserSnapshot(snap);
    pushActivity({ stage: "execute", label: "Approved action executed", detail: `Ref #${p.ref} on ${p.origin}`, status: "done", tabId: p.tabId });
  } catch (err) {
    sarthi.toast(formatBeginnerError(err, sarthi.mode, sarthi.getLang()));
  }
}

/* ============================== Form Preview (Simple Grouped vs Advanced Table) ============================== */

function renderFieldsPane() {
  const isAdv = sarthi.mode === "advanced";
  const countBadge = $("sw-fields-count");
  const mobCountBadge = $("sw-mob-fields-count");
  const metaEl = $("sw-fields-meta");
  const tableWrap = $("sw-field-table-wrap");
  const groupsWrap = $("sw-field-groups");
  const bridgeHost = $("sw-vault-bridge-host");
  const approveSafeBtn = $("sw-approve-safe-btn");
  const reviewAllBtn = $("sw-review-all-btn");
  const fillBtn = $("sw-fill-approved-btn");

  const allowProfile = Boolean($("sarthi-allow-profile")?.checked);
  const rows = resolvePreviewRows({
    fields: sarthi.analyzedFields,
    allowProfile,
    bridgeState: sarthi.bridge,
    currentOrigin: sarthi.origin,
  });

  if (countBadge) countBadge.textContent = String(rows.length);
  if (mobCountBadge) mobCountBadge.textContent = String(rows.length);

  // Render Zero-Knowledge Vault Bridge consent card
  if (bridgeHost) {
    const zkStatus = getVaultBridgeSummary();
    const activeGrantsHtml = sarthi.bridge.activeGrants.map((g) => `
      <div class="sw-banner ok" style="margin-top:6px">
        <span>${isAdv
          ? `Active grant: <strong>${escHtml(g.label)}</strong> (${escHtml(g.field_keys.join(", "))}) pinned to <code>${escHtml(g.origin)}</code>`
          : `Allowed from <strong>${escHtml(g.label)}</strong> for ${escHtml(shortHost(g.origin))}`}</span>
        <span class="sw-nav-group">
          ${isAdv ? `<button type="button" class="sw-chip" data-sw-copy-env="${escHtml(g.grant_jti)}">Copy Ext Envelope</button>` : ""}
          <button type="button" class="sw-text-btn danger" data-sw-revoke="${escHtml(g.grant_jti)}">Remove</button>
        </span>
      </div>`).join("");

    if (sarthi.vaultSuggestions.length && sarthi.origin) {
      const preferredIdx = sarthi.vaultSuggestions.findIndex((s) => s.document_type_id.includes("certificate"));
      const sug = sarthi.vaultSuggestions[preferredIdx >= 0 ? preferredIdx : 0];
      const allReqSummary = sarthi.vaultSuggestions.map((s) => s.document_name).slice(0, 4).join(", ");
      const matchingDocs = zkStatus.docs.filter((d) => d.document_type_id === sug.document_type_id);
      const allDocs = matchingDocs.length ? matchingDocs : zkStatus.docs;
      const docOptions = allDocs.map((d) => `<option value="${escHtml(d.doc_uuid)}">${escHtml(d.label)}</option>`).join("");
      const fieldChecks = (sug.requested_fields || []).map((fk) => `
        <label class="sw-check"><input type="checkbox" data-sw-vb-field value="${escHtml(fk)}" checked /> <span>${escHtml(fk.replace(/_/g, " "))}</span></label>`).join("");

      const cardTitle = isAdv ? "Zero-Knowledge Vault Bridge consent" : txt("vault.askTitle");
      const cardBody = isAdv
        ? `Your <strong>${escHtml(sug.document_name)}</strong>${sarthi.vaultSuggestions.length > 1 ? ` (+${sarthi.vaultSuggestions.length - 1}: ${escHtml(allReqSummary)})` : ""} may contain requested fields. Share selected fields only with <code>${escHtml(sarthi.origin)}</code>? AI consent remains separate.`
        : txt("vault.askBody").replace("{doc}", sug.document_name).replace("{origin}", shortHost(sarthi.origin));

      bridgeHost.innerHTML = `
        <div class="sw-bridge-card">
          <h3>${escHtml(cardTitle)}</h3>
          <p>${isAdv ? cardBody : escHtml(cardBody)}</p>
          ${!zkStatus.signedIn
            ? `<p class="small">${escHtml(txt("vault.signedOut"))}</p>`
            : !zkStatus.unlocked
              ? `<p class="small">${escHtml(txt("vault.locked"))}</p>`
              : !allDocs.length
                ? `<p class="small">${escHtml(txt("vault.noDocs"))}</p>`
                : `
                  <div class="sw-bridge-row">
                    <select class="sw-select" id="sw-vb-doc" aria-label="Choose document">${docOptions}</select>
                    <button type="button" class="sw-icon-btn is-teal" id="sw-vb-approve">${isAdv ? "Approve selected fields" : escHtml(txt("vault.approveBtn"))}</button>
                  </div>
                  <div class="sw-bridge-row">${fieldChecks}</div>
                  ${isAdv ? '<p class="small sw-muted-text">Single-use origin-pinned grant (120s). Approved values are relayed transiently in RAM (never logged or sent to AI).</p>' : ""}
                `}
          ${activeGrantsHtml}
        </div>`;
    } else if (activeGrantsHtml) {
      bridgeHost.innerHTML = activeGrantsHtml;
    } else {
      bridgeHost.innerHTML = "";
    }
  }

  $("sw-vb-approve")?.addEventListener("click", async () => {
    const docSel = $("sw-vb-doc");
    const docUuid = docSel ? docSel.value : "";
    if (!docUuid || !sarthi.origin) return;
    const reqFields = [...document.querySelectorAll("[data-sw-vb-field]:checked")].map((el) => el.value);
    if (!reqFields.length) {
      sarthi.toast("Tick at least one detail to share.");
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
      sarthi.toast("Selected document details are ready to review below.");
      renderFieldsPane();
    } catch (err) {
      sarthi.toast(formatBeginnerError(err, sarthi.mode, sarthi.getLang()));
      pushActivity({ stage: "vault_bridge", label: "Vault Bridge denied", detail: err.message, status: "blocked" });
    }
  });

  if (!rows.length) {
    if (metaEl) metaEl.textContent = "Open a form and choose Check form to review its fields.";
    if (approveSafeBtn) approveSafeBtn.disabled = true;
    if (reviewAllBtn) reviewAllBtn.hidden = true;
    if (fillBtn) fillBtn.disabled = true;
    if (groupsWrap) groupsWrap.innerHTML = '<p class="small sw-muted-pad">No form checked yet. Open a website tab and choose Check form or ask Sarthi.</p>';
    if (tableWrap) tableWrap.innerHTML = '<p class="small sw-muted-pad">No editable form fields detected yet.</p>';
    return;
  }

  const readyCount = rows.filter((r) => r.canApprove && r.decision === "approve").length;
  const blockedCount = rows.filter((r) => r.hard_blocked).length;
  const missingCount = rows.filter((r) => r.resolvedStatus === "missing" || r.resolvedStatus === "ask_user").length;
  if (metaEl) {
    metaEl.textContent = isAdv
      ? `${rows.length} fields · ${readyCount} approved · ${missingCount} missing · ${blockedCount} blocked`
      : `${readyCount} selected to fill · ${missingCount} need your answer · ${blockedCount} manual only`;
  }
  if (approveSafeBtn) approveSafeBtn.disabled = !rows.some((r) => r.canApprove && r.resolvedStatus === "ready");
  if (reviewAllBtn) reviewAllBtn.hidden = isAdv;
  if (fillBtn) fillBtn.disabled = readyCount === 0;

  // --- SIMPLE MODE: 4 grouped human-readable sections ---
  if (groupsWrap) {
    const bReady = [];
    const bVault = [];
    const bMissing = [];
    const bBlocked = [];
    for (const r of rows) {
      if (r.hard_blocked) bBlocked.push(r);
      else if (r.resolvedSource === "vault" || r.resolvedStatus === "vault_approval_needed") bVault.push(r);
      else if (r.resolvedValue && (r.resolvedStatus === "ready" || r.resolvedStatus === "approval_required")) bReady.push(r);
      else bMissing.push(r);
    }

    const renderGroup = (cls, titleKey, subKey, items) => {
      if (!items.length) return "";
      const cards = items.map((r) => {
        const fillRes = sarthi.fillResults.get(r.ref);
        const isApproved = r.decision === "approve" && r.canApprove;
        const badge = fillRes
          ? (fillRes.status === "filled_verified" ? '<span class="sw-pill verified">Filled &amp; checked</span>' : '<span class="sw-pill approval">Please check</span>')
          : r.hard_blocked
            ? '<span class="sw-pill blocked">Manual only</span>'
            : `<span class="sw-pill ${isApproved ? "ready" : "missing"}">${escHtml(sourceLabel(r.resolvedSource, sarthi.getLang()))}</span>`;
        return `
          <div class="sw-fcard ${isApproved ? "is-approved" : ""}" data-ref="${r.ref}">
            <div class="sw-fcard-top">
              <span class="sw-fcard-label">${escHtml(r.label)}</span>
              ${badge}
            </div>
            <p class="sw-fcard-explain">${escHtml(formatFieldExplanation(r, sarthi.getLang()))}</p>
            ${r.hard_blocked ? "" : `
              <div class="sw-fcard-controls">
                <input type="text" class="sw-val-input" data-sw-edit="${r.ref}" value="${escHtml(r.resolvedValue && r.revealed ? r.resolvedValue : "")}" placeholder="${escHtml(r.resolvedValue ? r.displayValue : "Enter value…")}" aria-label="${escHtml(r.label)}" />
                ${r.resolvedValue ? `<button type="button" class="sw-chip" data-sw-reveal="${r.ref}">${escHtml(r.revealed ? txt("btn.hide") : txt("btn.show"))}</button>` : ""}
                <label class="sw-check"><input type="checkbox" data-sw-approve="${r.ref}" aria-label="Use for ${escHtml(r.label)}" ${isApproved ? "checked" : ""} ${r.canApprove ? "" : "disabled"} /> <span>Use</span></label>
                <button type="button" class="sw-text-btn" data-sw-skip="${r.ref}">${escHtml(txt("btn.skip"))}</button>
              </div>
            `}
          </div>`;
      }).join("");
      return `
        <section class="sw-fgroup ${cls}">
          <div class="sw-fgroup-head">
            <h4>${escHtml(txt(titleKey))}</h4>
            <span class="sw-count-badge">${items.length}</span>
          </div>
          <p class="sw-fgroup-sub">${escHtml(txt(subKey))}</p>
          ${cards}
        </section>`;
    };

    groupsWrap.innerHTML =
      renderGroup("is-ready", "group.ready", "group.readySub", bReady) +
      renderGroup("is-vault", "group.vault", "group.vaultSub", bVault) +
      renderGroup("", "group.missing", "group.missingSub", bMissing) +
      renderGroup("is-blocked", "group.blocked", "group.blockedSub", bBlocked);
  }

  // --- ADVANCED MODE: preserved compact 4-column table ---
  if (tableWrap) {
    tableWrap.innerHTML = `
      <table class="sw-field-table">
        <thead>
          <tr><th>Field</th><th>Value</th><th>Status</th><th>Fill</th></tr>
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
                  ? '<span class="small sw-muted-text">—</span>'
                  : `<input type="checkbox" data-sw-approve="${r.ref}" aria-label="Approve ${escHtml(r.label)}" ${isApproved ? "checked" : ""} ${r.canApprove ? "" : "disabled"} />`}
              </td>
            </tr>`;
          }).join("")}
        </tbody>
      </table>`;
  }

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
      <h3 style="color:#e6eef7">Session downloads (removed when closed)</h3>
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
    sarthi.toast("Tick at least one ready field before filling.");
    return;
  }
  if (!sarthi.activeTaskId) {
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
      detail: sum.blocked ? `${sum.blocked} blocked for safety.` : "Review the form and submit yourself.",
      status: "done",
      tabId: sarthi.activeTabId,
    });
    sarthi.toast(`Filled and checked ${sum.filled_verified || 0} field(s). Please review and submit yourself.`);
  } catch (err) {
    sarthi.toast(formatBeginnerError(err, sarthi.mode, sarthi.getLang()));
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
    if (!btn.classList.contains("sw-mob-tab")) return;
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

function toggleSettings(forceState = null) {
  const drawer = $("sw-settings-drawer");
  const btn = $("sw-settings-btn");
  if (!drawer) return;
  const open = forceState === null ? drawer.hidden : Boolean(forceState);
  drawer.hidden = !open;
  if (btn) btn.setAttribute("aria-expanded", String(open));
  if (open) {
    syncPermissionCheckboxes("adv");
    renderPerfMetrics();
  }
}

/* ============================== Init ============================== */

export function initSarthi(deps) {
  Object.assign(sarthi, deps);
  if (!$("sarthi-form")) return;

  initResizer();
  checkBrowserStatus();
  applyMode(sarthi.mode);
  renderStartPage();

  // Trigger concise 5-step onboarding on first visit when Sarthi tab is opened.
  $("tab-sarthi")?.addEventListener("click", () => {
    if (localStorage.getItem(LS_ONBOARDED) !== "1") {
      showOnboarding(0);
    }
  });

  // Onboarding controls
  $("sw-help-btn")?.addEventListener("click", () => showOnboarding(0));
  $("sw-settings-help-btn")?.addEventListener("click", () => { toggleSettings(false); showOnboarding(0); });
  $("sw-onb-skip")?.addEventListener("click", dismissOnboarding);
  $("sw-onb-back")?.addEventListener("click", () => showOnboarding(sarthi.onbStep - 1));
  $("sw-onb-next")?.addEventListener("click", () => {
    if (sarthi.onbStep >= ONB_STEPS.length - 1) dismissOnboarding();
    else showOnboarding(sarthi.onbStep + 1);
  });

  // Settings drawer & mode switcher
  $("sw-settings-btn")?.addEventListener("click", () => toggleSettings());
  $("sw-settings-close")?.addEventListener("click", () => toggleSettings(false));
  document.querySelectorAll("[data-sw-mode]").forEach((btn) => {
    btn.addEventListener("click", () => applyMode(btn.dataset.swMode));
  });
  ["sw-set-profile", "sw-set-vault", "sw-set-ai"].forEach((id) => {
    $(id)?.addEventListener("change", () => {
      syncPermissionCheckboxes("settings");
      if (id === "sw-set-profile") renderFieldsPane();
    });
  });

  // Start page form & 7 task shortcuts
  $("br-home-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const u = $("br-home-url")?.value.trim() || "";
    if (!u) return;
    openUrlInBrowser(u);
  });
  $("sw-task-grid")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-sw-task]");
    if (!btn) return;
    const task = btn.dataset.swTask;
    if (task === "scheme" || task === "service") { sarthi.openExplore(); return; }
    if (task === "track") { sarthi.openDashboard(); return; }
    if (task === "document") { setSideTab("reader"); setMobView("reader"); return; }
    const prompts = {
      scholarship: "Help me find a scholarship and understand what documents are needed.",
      eligibility: "Help me check my eligibility for schemes or scholarships.",
      fill: "Help me fill an application form step by step.",
    };
    setSideTab("agent");
    setMobView("agent");
    sendSarthiMessage(prompts[task] || "Help me get started.");
  });

  // Browser toolbar & tabs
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
    try { applyBrowserSnapshot(await sApi(`/api/sarthi/browser/sessions/${sarthi.sessionId}/history`, { method: "POST", body: { tab_id: sarthi.activeTabId, action: "back" } })); } catch (err) { sarthi.toast(formatBeginnerError(err, sarthi.mode, sarthi.getLang())); }
  });
  $("br-fwd-btn")?.addEventListener("click", async () => {
    if (!sarthi.sessionId) return;
    try { applyBrowserSnapshot(await sApi(`/api/sarthi/browser/sessions/${sarthi.sessionId}/history`, { method: "POST", body: { tab_id: sarthi.activeTabId, action: "forward" } })); } catch (err) { sarthi.toast(formatBeginnerError(err, sarthi.mode, sarthi.getLang())); }
  });
  $("br-reload-btn")?.addEventListener("click", async () => {
    if (!sarthi.sessionId) return;
    try { applyBrowserSnapshot(await sApi(`/api/sarthi/browser/sessions/${sarthi.sessionId}/history`, { method: "POST", body: { tab_id: sarthi.activeTabId, action: "reload" } })); } catch (err) { sarthi.toast(formatBeginnerError(err, sarthi.mode, sarthi.getLang())); }
  });
  $("br-scroll-up")?.addEventListener("click", async () => {
    if (!sarthi.sessionId) return;
    try { applyBrowserSnapshot(await sApi(`/api/sarthi/browser/sessions/${sarthi.sessionId}/scroll`, { method: "POST", body: { tab_id: sarthi.activeTabId, direction: "up" } })); } catch (err) { sarthi.toast(formatBeginnerError(err, sarthi.mode, sarthi.getLang())); }
  });
  $("br-scroll-down")?.addEventListener("click", async () => {
    if (!sarthi.sessionId) return;
    try { applyBrowserSnapshot(await sApi(`/api/sarthi/browser/sessions/${sarthi.sessionId}/scroll`, { method: "POST", body: { tab_id: sarthi.activeTabId, direction: "down" } })); } catch (err) { sarthi.toast(formatBeginnerError(err, sarthi.mode, sarthi.getLang())); }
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
    } catch (err) { sarthi.toast(formatBeginnerError(err, sarthi.mode, sarthi.getLang())); }
  });

  // Tab strip delegation
  $("sw-tab-list")?.addEventListener("click", (e) => {
    const closeBtn = e.target.closest("[data-sw-tab-close]");
    if (closeBtn) { closeTab(closeBtn.dataset.swTabClose); return; }
    const openBtn = e.target.closest("[data-sw-tab]");
    if (openBtn) activateTab(openBtn.dataset.swTab);
  });

  // Click inside live browser viewport using ACTUAL viewport dimensions (fixes mobile coordinate bug!)
  $("br-img")?.addEventListener("click", async (e) => {
    if (!sarthi.sessionId || !sarthi.activeTabId) return;
    const rect = e.target.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * (sarthi.viewport.width || 1280);
    const y = ((e.clientY - rect.top) / rect.height) * (sarthi.viewport.height || 800);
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
    } catch (err) { sarthi.toast(formatBeginnerError(err, sarthi.mode, sarthi.getLang())); }
  });

  // Delegated open-browser / open-fields clicks across panel
  document.getElementById("panel-sarthi")?.addEventListener("click", (e) => {
    const openBr = e.target.closest("[data-open-browser]");
    if (openBr && openBr.dataset.openBrowser) {
      openUrlInBrowser(openBr.dataset.openBrowser);
      return;
    }
    const openFields = e.target.closest("[data-sw-open-fields]");
    if (openFields) {
      setSideTab("fields");
      setMobView("fields");
    }
  });

  // Composer & Stop buttons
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
  $("sw-task-banner-stop")?.addEventListener("click", stopCurrentExecution);
  $("sw-activity-stop")?.addEventListener("click", stopCurrentExecution);
  $("sw-mob-stop-btn")?.addEventListener("click", stopCurrentExecution);
  $("sarthi-retry")?.addEventListener("click", () => {
    if (sarthi.lastUserMsg) sendSarthiMessage(sarthi.lastUserMsg);
  });
  $("sarthi-allow-profile")?.addEventListener("change", () => {
    syncPermissionCheckboxes("adv");
    renderFieldsPane();
  });
  $("sarthi-allow-vault")?.addEventListener("change", () => syncPermissionCheckboxes("adv"));
  $("sarthi-ai-consent")?.addEventListener("change", () => syncPermissionCheckboxes("adv"));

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
      sarthi.toast(`Attached ${data.filename}.`);
    } catch (err) { sarthi.toast(formatBeginnerError(err, sarthi.mode, sarthi.getLang())); }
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

  // Fields pane delegation (reveal / skip / revoke / copy envelope)
  $("sw-fields-scroll")?.addEventListener("click", async (e) => {
    const revBtn = e.target.closest("[data-sw-reveal]");
    if (revBtn) {
      const ref = Number(revBtn.dataset.swReveal);
      const cur = sarthi.bridge.fieldDecisions[ref] || {};
      sarthi.bridge.fieldDecisions[ref] = { ...cur, revealed: !cur.revealed };
      renderFieldsPane();
      return;
    }
    const skipBtn = e.target.closest("[data-sw-skip]");
    if (skipBtn) {
      const ref = Number(skipBtn.dataset.swSkip);
      const cur = sarthi.bridge.fieldDecisions[ref] || {};
      sarthi.bridge.fieldDecisions[ref] = { ...cur, action: "skip" };
      renderFieldsPane();
      return;
    }
    const revokeBtn = e.target.closest("[data-sw-revoke]");
    if (revokeBtn) {
      await revokeGrantAndPurgeFields(sarthi.bridge, revokeBtn.dataset.swRevoke);
      pushActivity({ stage: "revoked", label: "Vault grant revoked", detail: "Released fields wiped from memory.", status: "blocked" });
      sarthi.toast("Document permission removed.");
      renderFieldsPane();
      return;
    }
    const copyEnvBtn = e.target.closest("[data-sw-copy-env]");
    if (copyEnvBtn) {
      const g = sarthi.bridge.activeGrants.find((x) => x.grant_jti === copyEnvBtn.dataset.swCopyEnv);
      if (g?.envelope_json) {
        try { await navigator.clipboard.writeText(g.envelope_json); sarthi.toast("Extension envelope copied."); } catch { sarthi.toast("Clipboard unavailable."); }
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

  $("sw-review-all-btn")?.addEventListener("click", () => {
    $("sw-field-groups")?.scrollIntoView({ behavior: "smooth", block: "start" });
  });

  $("sw-approve-safe-btn")?.addEventListener("click", () => {
    const allowProfile = Boolean($("sarthi-allow-profile")?.checked);
    const rows = resolvePreviewRows({ fields: sarthi.analyzedFields, allowProfile, bridgeState: sarthi.bridge, currentOrigin: sarthi.origin });
    for (const r of rows) {
      // Strictly never auto-approve Vault fields — only safe ready profile fields!
      if (r.canApprove && r.resolvedStatus === "ready" && r.resolvedSource !== "vault" && !r.hard_blocked) {
        sarthi.bridge.fieldDecisions[r.ref] = { ...(sarthi.bridge.fieldDecisions[r.ref] || {}), action: "approve" };
      }
    }
    renderFieldsPane();
  });

  $("sw-fill-approved-btn")?.addEventListener("click", executeApprovedFills);

  // Activity drawer toggle
  $("sw-activity-toggle")?.addEventListener("click", () => toggleActivity());

  // History drawer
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
      const next = window.prompt("Rename chat:");
      if (!next || !next.trim()) return;
      try { await sApi(`/api/sarthi/conversations/${ren.dataset.convRename}`, { method: "PATCH", body: { title: next.trim() } }); await refreshConversations(); } catch (err) { sarthi.toast(formatBeginnerError(err, sarthi.mode, sarthi.getLang())); }
    } else if (del) {
      if (!window.confirm("Delete this chat permanently?")) return;
      try {
        const id = Number(del.dataset.convDel);
        await sApi(`/api/sarthi/conversations/${id}`, { method: "DELETE" });
        if (sarthi.activeConvId === id) startNewConversation();
        await refreshConversations();
      } catch (err) { sarthi.toast(formatBeginnerError(err, sarthi.mode, sarthi.getLang())); }
    }
  });

  // Side tabs & mobile dock/sheet buttons
  document.querySelectorAll("[data-sarthi-sidetab]").forEach((btn) => {
    btn.addEventListener("click", () => setSideTab(btn.dataset.sarthiSidetab));
  });
  document.querySelectorAll("[data-sw-mob]").forEach((btn) => {
    btn.addEventListener("click", () => setMobView(btn.dataset.swMob));
  });

  // Escape closes onboarding card, settings drawer, or history drawer
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if ($("sw-onboarding") && !$("sw-onboarding").hidden) dismissOnboarding();
    else if ($("sw-settings-drawer") && !$("sw-settings-drawer").hidden) toggleSettings(false);
    else if ($("sw-history-drawer") && !$("sw-history-drawer").hidden) $("sw-history-drawer").hidden = true;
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

export function refreshSarthiCatalogLinks() {
  renderStartPage();
}

export function onSarthiLanguageChange() {
  renderStaticCopy();
  renderActivity();
  renderMessages();
  renderFieldsPane();
}
