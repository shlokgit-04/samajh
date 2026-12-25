/* Samajh — SARTHI agent workspace
 *
 * Event-driven conversational workspace for SARTHI. All content from the engine
 * is treated as untrusted data and escaped before rendering. No conversation
 * data is written to localStorage, sessionStorage or BroadcastChannel. All
 * in-memory conversation state is cleared on account change, logout, auth
 * invalidation or account deletion. When no transport is configured the
 * workspace says so honestly and never fabricates answers or approvals.
 */
(function (global) {
  "use strict";

  const adapterApi = global.SAMAJH_AGENT_ADAPTER;
  const doc = global.document;
  const ws = doc ? doc.getElementById("sarthi-workspace") : null;
  if (!adapterApi || !ws) return;

  const MAX_ATTACHMENTS = adapterApi.MAX_ATTACHMENTS || 4;
  const MAX_UPLOAD_BYTES = adapterApi.MAX_UPLOAD_BYTES || 8 * 1024 * 1024;
  const VALID_TABS = ["doc", "forms", "track", "foryou", "autofill", "centres"];
  const CAPABILITY_KEYS = {
    doc: "tab.doc",
    forms: "tab.forms",
    track: "tab.track",
    foryou: "tab.foryou",
    autofill: "tab.autofill",
    centres: "tab.centres",
  };
  const SUGGESTIONS = ["scholarship", "application", "document", "form", "progress"];

  function $(id) { return doc.getElementById(id); }
  function t(key) {
    if (typeof global.SAMAJH_T === "function") {
      const value = global.SAMAJH_T(key);
      if (value) return value;
    }
    return key;
  }
  function esc(value) {
    return String(value === undefined || value === null ? "" : value).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function str(value) { return value === undefined || value === null ? "" : String(value); }
  function fmtBytes(n) {
    const size = Number(n) || 0;
    if (typeof global.SAMAJH_FMT_BYTES === "function") return global.SAMAJH_FMT_BYTES(size);
    if (size < 1024) return size + " B";
    if (size < 1024 * 1024) return (size / 1024).toFixed(1) + " KB";
    return (size / (1024 * 1024)).toFixed(1) + " MB";
  }
  function currentLang() {
    if (typeof global.SAMAJH_GET_LANG === "function") return global.SAMAJH_GET_LANG();
    return "en";
  }
  function currentUserId() {
    const user = global.SAMAJH_USER || null;
    return user && user.id !== undefined && user.id !== null ? String(user.id) : null;
  }
  function safeMediaUrl(url) {
    const s = str(url);
    if (/^blob:/i.test(s) || /^data:image\//i.test(s) || /^\/(?!\/)/.test(s)) return s;
    return "";
  }
  function listOf(value) {
    if (!Array.isArray(value)) return [];
    return value.map(function (item) {
      if (item && typeof item === "object") {
        return str(item.label || item.text || item.name || item.title || item.value || "");
      }
      return str(item);
    }).filter(function (item) { return item.trim().length > 0; });
  }
  function safeTab(tab) {
    const value = str(tab).replace(/^#?app-?/, "").toLowerCase();
    return VALID_TABS.includes(value) ? value : "";
  }

  /* ---------- transport + state ---------- */

  let transport = null;
  let preview = false;
  try {
    const params = new URLSearchParams(global.location ? global.location.search || "" : "");
    if (params.get("sarthi_demo") === "1" && global.SAMAJH_AGENT_DEMO_TRANSPORT) {
      transport = global.SAMAJH_AGENT_DEMO_TRANSPORT;
      preview = true;
    }
  } catch (_) { /* ignore malformed location */ }
  if (!transport && global.SAMAJH_AGENT_TRANSPORT) transport = global.SAMAJH_AGENT_TRANSPORT;
  const adapter = adapterApi.createAdapter(transport);

  const state = {
    ownerId: currentUserId(),
    generation: 0,
    seq: 0,
    conversationId: null,
    conversations: [],
    historySupported: Boolean(adapter.capabilities().listConversations),
    historyError: false,
    messages: [],
    activities: [],
    approvals: new Map(),
    approvalResults: new Map(),
    approvalBusy: new Map(),
    approvalConfirm: new Map(),
    approvalError: null,
    missingStates: new Map(),
    missingErrors: new Map(),
    drafts: new Map(),
    task: null,
    taskRefreshing: false,
    attachments: [],
    uploadsInFlight: 0,
    pending: false,
    stream: null,
    abort: null,
    error: null,
    retryAction: null,
    lastSend: null,
    capability: null,
    activityAutoOpened: false,
  };

  const els = {
    engineState: $("sarthi-engine-state"),
    engineNote: $("sarthi-engine-note"),
    history: $("sarthi-history-list"),
    newBtn: $("sarthi-new"),
    messages: $("sarthi-messages"),
    attachments: $("sarthi-attachments"),
    error: $("sarthi-error"),
    form: $("sarthi-form"),
    input: $("sarthi-input"),
    file: $("sarthi-file"),
    attachBtn: $("sarthi-attach"),
    sendBtn: $("sarthi-send"),
    stopBtn: $("sarthi-stop"),
    activity: $("sarthi-activity"),
    activityDetails: $("sarthi-activity-details"),
    activityCount: $("sarthi-activity-count"),
    task: $("sarthi-task"),
    historyToggle: $("sarthi-history-toggle"),
    historyPanel: $("sarthi-history-panel"),
    historyBackdrop: $("sarthi-history-backdrop"),
    capBtn: $("sarthi-cap-btn"),
    capBtnLabel: $("sarthi-cap-btn-label"),
    capMenu: $("sarthi-cap-menu"),
    capContext: $("sarthi-cap-context"),
    capContextName: $("sarthi-cap-context-name"),
    capOpenTool: $("sarthi-cap-open-tool"),
  };

  /* ---------- collapsible conversation sidebar ---------- */

  function historyIsNarrow() {
    try {
      if (typeof global.matchMedia === "function") {
        return global.matchMedia("(max-width: 1080px)").matches;
      }
    } catch (_) { /* ignore */ }
    return false;
  }

  let historyOpen = !historyIsNarrow();

  function setHistoryOpen(open, options) {
    historyOpen = Boolean(open);
    if (ws.classList && typeof ws.classList.toggle === "function") {
      ws.classList.toggle("is-history-collapsed", !historyOpen);
    }
    if (els.historyToggle && typeof els.historyToggle.setAttribute === "function") {
      els.historyToggle.setAttribute("aria-expanded", historyOpen ? "true" : "false");
    }
    if (els.historyPanel) {
      els.historyPanel.hidden = !historyOpen;
      if (typeof els.historyPanel.setAttribute === "function") {
        els.historyPanel.setAttribute("aria-hidden", historyOpen ? "false" : "true");
        if (historyOpen && historyIsNarrow()) {
          els.historyPanel.setAttribute("role", "dialog");
          els.historyPanel.setAttribute("aria-modal", "true");
        } else if (typeof els.historyPanel.removeAttribute === "function") {
          els.historyPanel.removeAttribute("aria-modal");
          els.historyPanel.removeAttribute("role");
        }
      }
    }
    if (els.historyBackdrop) els.historyBackdrop.hidden = !historyOpen;
    if (!historyOpen && options && options.focusToggle && els.historyToggle && typeof els.historyToggle.focus === "function") {
      try { els.historyToggle.focus(); } catch (_) { /* ignore */ }
    }
  }

  let lastHistoryNarrow = historyIsNarrow();
  function onHistoryViewportChange() {
    const narrow = historyIsNarrow();
    if (narrow === lastHistoryNarrow) return;
    lastHistoryNarrow = narrow;
    setHistoryOpen(!narrow);
  }
  if (typeof global.addEventListener === "function") {
    global.addEventListener("resize", onHistoryViewportChange);
  }

  /* ---------- capability selector ---------- */

  let capMenuIsOpen = false;

  function capMenuOpen() {
    return Boolean(capMenuIsOpen && els.capMenu && !els.capMenu.hidden);
  }

  function setCapMenu(open) {
    if (!els.capBtn || !els.capMenu) return;
    capMenuIsOpen = Boolean(open);
    els.capMenu.hidden = !capMenuIsOpen;
    if (typeof els.capBtn.setAttribute === "function") {
      els.capBtn.setAttribute("aria-expanded", capMenuIsOpen ? "true" : "false");
    }
    if (els.capBtn.classList && typeof els.capBtn.classList.toggle === "function") {
      els.capBtn.classList.toggle("is-open", capMenuIsOpen);
    }
    if (capMenuIsOpen && typeof els.capMenu.querySelector === "function") {
      const first = els.capMenu.querySelector(".sarthi-cap-item");
      if (first && typeof first.focus === "function") {
        try { first.focus(); } catch (_) { /* ignore */ }
      }
    }
  }

  function setCapability(tab) {
    const value = safeTab(tab);
    if (!value) return;
    state.capability = value;
    renderCapabilityState();
  }

  function clearCapability() {
    if (!state.capability) return;
    state.capability = null;
    renderCapabilityState();
  }

  function renderCapabilityState() {
    const cap = state.capability && CAPABILITY_KEYS[state.capability] ? state.capability : null;
    if (!cap) state.capability = null;
    if (els.capMenu && typeof els.capMenu.querySelectorAll === "function") {
      const items = Array.prototype.slice.call(els.capMenu.querySelectorAll(".sarthi-cap-item"));
      items.forEach(function (item) {
        const itemCap = safeTab(item && item.dataset ? (item.dataset.capability || item.dataset.openTab) : "");
        const active = Boolean(cap && itemCap === cap);
        if (typeof item.setAttribute === "function") item.setAttribute("aria-checked", active ? "true" : "false");
        if (item.classList && typeof item.classList.toggle === "function") item.classList.toggle("is-active", active);
      });
    }
    if (els.capContext) {
      els.capContext.hidden = !cap;
      if (cap && els.capContextName) els.capContextName.textContent = t(CAPABILITY_KEYS[cap]);
    }
    if (els.capBtnLabel) {
      els.capBtnLabel.textContent = cap ? t(CAPABILITY_KEYS[cap]) : t("sarthi.cap.label");
    }
    if (els.capOpenTool) {
      if (typeof els.capOpenTool.setAttribute === "function") {
        if (cap) els.capOpenTool.setAttribute("data-open-tab", cap);
        else els.capOpenTool.removeAttribute("data-open-tab");
      }
    }
  }

  /* ---------- render helpers ---------- */

  function sampleTag(isSample) {
    if (!isSample) return "";
    return '<span class="sarthi-tag sarthi-tag-sample">' + esc(t("sarthi.chat.sample")) + "</span>";
  }

  function stateLabel(value) {
    const key = "sarthi.activity." + str(value);
    const known = ["pending", "running", "completed", "requires_input", "failed"];
    return t(known.includes(str(value)) ? key : "sarthi.activity.pending");
  }

  function kindLabel(kind) {
    const known = [
      "understanding", "planning", "selecting_capabilities", "requesting_information",
      "reading_documents", "finding_schemes", "preparing_forms", "reviewing_application",
      "awaiting_approval", "completed", "failed",
    ];
    return t(known.includes(str(kind)) ? "sarthi.kind." + kind : "sarthi.kind.unknown");
  }

  function approvalStatusLabel(status) {
    const known = ["submitted", "rejected", "pending", "requires_input", "failed"];
    return t(known.includes(str(status)) ? "sarthi.approval.status." + status : "sarthi.approval.status.pending");
  }

  function approvalIsTerminal(status) {
    return status === "submitted" || status === "rejected";
  }

  function renderEngine() {
    if (!els.engineState) return;
    const configured = adapter.isConfigured();
    let label = t("sarthi.engine.notConnected");
    let mode = "not-connected";
    if (preview) { label = t("sarthi.engine.preview"); mode = "preview"; }
    else if (configured) { label = t("sarthi.engine.connected"); mode = "connected"; }
    els.engineState.textContent = label;
    els.engineState.dataset.state = mode;
    if (els.engineNote) {
      const note = preview ? t("sarthi.sample.banner") : (!configured ? t("sarthi.engine.note") : "");
      els.engineNote.textContent = note;
      els.engineNote.hidden = !note;
    }
  }

  function renderHistory() {
    if (!els.history) return;
    if (!state.historySupported) {
      els.history.innerHTML = '<p class="sarthi-hint">' + esc(t("sarthi.history.unsupported")) + "</p>";
      publishSummary();
      return;
    }
    if (state.historyError) {
      els.history.innerHTML = '<p class="sarthi-hint sarthi-hint-error">' + esc(t("sarthi.history.loadError")) + "</p>";
      publishSummary();
      return;
    }
    if (!state.conversations.length) {
      els.history.innerHTML = '<p class="sarthi-hint">' + esc(t("sarthi.history.empty")) + "</p>";
      publishSummary();
      return;
    }
    els.history.innerHTML = state.conversations.map(function (conv) {
      const active = conv.id === state.conversationId;
      const title = conv.title || t("sarthi.history.untitled");
      return '<button class="sarthi-history-item' + (active ? " is-active" : "") + '" type="button" data-conv-id="' +
        esc(conv.id) + '"' + (active ? ' aria-current="true"' : "") + ">" +
        "<span>" + esc(title) + "</span></button>";
    }).join("");
    publishSummary();
  }

  /* Keep the My Work view informed using existing page-memory state only;
     no conversation text is persisted or copied into storage. */
  let lastSummaryKey = "";
  function publishSummary() {
    if (typeof global.dispatchEvent !== "function") return;
    const pendingApprovals = Array.from(state.approvals.values()).filter(function (a) {
      return a && !approvalIsTerminal(a.status);
    }).length;
    const missing = new Set();
    for (const message of state.messages) {
      for (const block of message.blocks || []) {
        if (block.type !== "missing_information") continue;
        const id = str(block.id || block.blockId || block.block_id);
        if (id && !state.missingStates.has(id)) missing.add(id);
      }
    }
    const payload = {
      conversations: state.conversations.slice(0, 6).map(function (conv) {
        return { id: str(conv.id), title: str(conv.title) || t("sarthi.history.untitled") };
      }),
      messages: state.messages.length,
      drafts: state.drafts ? state.drafts.size : 0,
      attachments: state.attachments.length,
      pending: Boolean(state.pending),
      pendingApprovals: pendingApprovals,
      missingInformation: missing.size,
      sample: preview,
      task: state.task && state.task.taskId ? {
        taskId: str(state.task.taskId),
        status: str(state.task.status),
        label: str(state.task.label),
      } : null,
      hasError: Boolean(state.error),
    };
    try {
      const key = JSON.stringify(payload);
      if (key === lastSummaryKey) return;
      lastSummaryKey = key;
      if (typeof global.CustomEvent !== "function") return;
      global.dispatchEvent(new global.CustomEvent("samajh:sarthi-summary", { detail: payload }));
    } catch (_) { /* ignore */ }
  }

  function renderSuggestions() {
    const cards = SUGGESTIONS.map(function (id) {
      return '<button class="sarthi-suggestion" type="button" data-suggest-id="' + esc(id) + '">' +
        '<span class="sarthi-suggestion-title">' + esc(t("sarthi.task." + id + ".title")) + "</span>" +
        "</button>";
    }).join("");
    const kicker = preview ? t("sarthi.chat.sample") + " · " + t("nav.sarthi") : "";
    return '<div class="sarthi-empty">' +
      (kicker ? '<p class="sarthi-empty-kicker">' + esc(kicker) + "</p>" : "") +
      '<h2 class="sarthi-empty-title">' + esc(t("sarthi.chat.emptyTitle")) + "</h2>" +
      '<p class="sarthi-suggested-title">' + esc(t("sarthi.chat.suggestedTitle")) + "</p>" +
      '<div class="sarthi-suggestions">' + cards + "</div></div>";
  }

  function attachmentChipHtml(att) {
    const url = safeMediaUrl(att.localUrl);
    const thumb = url && String(att.kind) === "image"
      ? '<img class="sarthi-att-thumb" src="' + esc(url) + '" alt="" />'
      : "";
    return '<span class="sarthi-att-chip">' + thumb +
      '<span class="sarthi-att-name">' + esc(att.name || t("sarthi.card.document")) + "</span>" +
      '<span class="sarthi-att-meta">' + esc(fmtBytes(att.size)) + "</span>" +
      '<button class="sarthi-att-remove" type="button" data-remove-attachment="' + esc(att.id) +
      '" aria-label="' + esc(t("sarthi.chat.attachRemove")) + '" title="' + esc(t("sarthi.chat.attachRemove")) + '">×</button>' +
      "</span>";
  }

  function renderMessages() {
    if (!els.messages) return;
    const active = doc.activeElement;
    const activeDraft = active && active.dataset ? active.dataset.draftKey : "";
    if (!state.messages.length) {
      els.messages.innerHTML = renderSuggestions();
      return;
    }
    const html = state.messages.map(renderMessage).join("");
    els.messages.innerHTML = html;
    if (activeDraft) {
      const next = els.messages.querySelector('[data-draft-key="' + String(activeDraft).replace(/"/g, '\\"') + '"]');
      if (next && typeof next.focus === "function") {
        try { next.focus(); } catch (_) { /* ignore */ }
      }
    }
    publishSummary();
  }

  function renderMessage(msg) {
    const roleClass = msg.role === "user" ? "is-user" : "is-assistant";
    const speaker = msg.role === "user" ? t("sarthi.chat.you") : t("sarthi.chat.sarthi");
    const failed = msg.status === "failed";
    const streaming = msg.status === "streaming";
    const attachments = Array.isArray(msg.attachments) ? msg.attachments : [];
    const blocks = Array.isArray(msg.blocks) ? msg.blocks : [];
    let body = "";
    if (msg.text) {
      body += '<div class="sarthi-msg-text">' + esc(msg.text) + (streaming ? '<span class="sarthi-caret" aria-hidden="true"></span>' : "") + "</div>";
    } else if (streaming) {
      body += '<div class="sarthi-msg-text sarthi-thinking"><span class="sarthi-dots" aria-hidden="true"><span></span><span></span><span></span></span>' +
        esc(t("sarthi.chat.thinking")) + "</div>";
    }
    if (msg.localNotice) {
      body += '<p class="sarthi-msg-notice">' + esc(msg.localNotice) + "</p>";
    }
    if (attachments.length) {
      body += '<div class="sarthi-msg-attachments">' + attachments.map(attachmentChipHtml).join("") + "</div>";
    }
    if (blocks.length) {
      body += '<div class="sarthi-blocks">' + blocks.map(function (block) { return renderBlock(block); }).join("") + "</div>";
    }
    return '<article class="sarthi-msg ' + roleClass + (failed ? " is-failed" : "") + '" data-message-id="' + esc(msg.id) + '">' +
      '<header class="sarthi-msg-head"><span class="sarthi-speaker">' + esc(speaker) + "</span>" +
      sampleTag(msg.sample) +
      (failed ? '<span class="sarthi-tag sarthi-tag-failed">' + esc(t("sarthi.chat.failed")) + "</span>" : "") +
      "</header>" +
      '<div class="sarthi-msg-body">' + body + "</div></article>";
  }

  function renderBlock(raw) {
    const block = raw && typeof raw === "object" ? raw : {};
    switch (String(block.type || "")) {
      case "scheme_card": return renderScheme(block);
      case "eligibility_summary": return renderEligibility(block);
      case "document_checklist": return renderChecklist(block);
      case "document_preview": return renderDocument(block);
      case "form_preparation": return renderForm(block);
      case "next_steps": return renderNextSteps(block);
      case "missing_information": return renderMissing(block);
      case "review_approval": return renderApprovalBlock(block);
      default: return "";
    }
  }

  function cardHead(kicker, title, isSample) {
    return '<header class="sarthi-card-head"><div><span class="sarthi-card-kicker">' + esc(kicker) + "</span>" +
      (title ? '<h4 class="sarthi-card-title">' + esc(title) + "</h4>" : "") +
      "</div>" + sampleTag(isSample) + "</header>";
  }

  function renderScheme(b) {
    const benefits = listOf(b.benefits);
    const eligibility = listOf(b.eligibility);
    const warnings = listOf(b.warnings);
    const forms = listOf(b.forms);
    const costs = Array.isArray(b.costs) ? b.costs.filter(function (c) { return c && typeof c === "object"; }) : [];
    let html = cardHead(t("sarthi.card.scheme"), str(b.name), b.sample);
    if (b.provider) html += '<p class="sarthi-card-meta">' + esc(t("sarthi.card.scheme.provider")) + ": " + esc(b.provider) + "</p>";
    if (b.summary) html += '<p class="sarthi-card-text">' + esc(b.summary) + "</p>";
    if (benefits.length) html += '<div class="sarthi-card-section"><h5>' + esc(t("sarthi.card.scheme.benefits")) + "</h5><ul>" +
      benefits.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul></div>";
    if (eligibility.length) html += '<div class="sarthi-card-section"><h5>' + esc(t("sarthi.card.scheme.eligibility")) + "</h5><ul>" +
      eligibility.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul></div>";
    if (costs.length) html += '<div class="sarthi-card-section"><h5>' + esc(t("sarthi.card.scheme.costs")) + '</h5><dl class="sarthi-dl">' +
      costs.map(function (c) { return "<dt>" + esc(c.label || c.name || "") + "</dt><dd>" + esc(c.value || c.detail || "") + "</dd>"; }).join("") + "</dl></div>";
    if (forms.length) html += '<div class="sarthi-card-section"><h5>' + esc(t("sarthi.card.scheme.forms")) + "</h5><ul>" +
      forms.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul></div>";
    if (b.whereToGo || b.where_to_go) html += '<p class="sarthi-card-line"><strong>' + esc(t("sarthi.card.scheme.where")) + ":</strong> " +
      esc(b.whereToGo || b.where_to_go) + "</p>";
    if (warnings.length) html += '<div class="sarthi-card-section sarthi-warning"><h5>' + esc(t("sarthi.card.scheme.warnings")) + "</h5><ul>" +
      warnings.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul></div>";
    return '<article class="sarthi-card sarthi-card-scheme">' + html + "</article>";
  }

  function renderEligibility(b) {
    const items = Array.isArray(b.items) ? b.items.filter(function (i) { return i && typeof i === "object"; }) : [];
    let html = cardHead(t("sarthi.card.eligibility"), str(b.title), b.sample);
    if (items.length) {
      html += '<ul class="sarthi-facts">' + items.map(function (item) {
        const st = ["confirmed", "uncertain", "missing"].includes(str(item.state)) ? str(item.state) : "uncertain";
        return '<li class="sarthi-fact is-' + st + '"><span class="sarthi-fact-label">' + esc(item.label || item.name || "") +
          '</span><span class="sarthi-fact-value">' + esc(item.value !== undefined && item.value !== null ? item.value : "—") +
          '</span><span class="sarthi-pill is-' + st + '">' + esc(t("sarthi.card." + st)) + "</span></li>";
      }).join("") + "</ul>";
    } else if (b.note || b.summary) {
      html += '<p class="sarthi-card-text">' + esc(b.note || b.summary) + "</p>";
    }
    return '<article class="sarthi-card">' + html + "</article>";
  }

  function renderChecklist(b) {
    const groups = [
      ["required", t("sarthi.card.checklist.required")],
      ["optional", t("sarthi.card.checklist.optional")],
      ["extra", t("sarthi.card.checklist.extra")],
    ];
    let html = cardHead(t("sarthi.card.checklist"), str(b.title || t("sarthi.card.checklist")), b.sample);
    let any = false;
    groups.forEach(function (group) {
      const items = listOf(b[group[0]]);
      if (!items.length) return;
      any = true;
      html += '<div class="sarthi-card-section sarthi-checklist-group is-' + group[0] + '"><h5>' + esc(group[1]) + "</h5><ul>" +
        items.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul></div>";
    });
    if (!any) html += '<p class="sarthi-card-text sarthi-hint">' + esc(t("sarthi.card.checklist.none")) + "</p>";
    return '<article class="sarthi-card sarthi-card-checklist">' + html + "</article>";
  }

  function renderDocument(b) {
    const url = safeMediaUrl(b.previewUrl || b.preview_url);
    let html = cardHead(t("sarthi.card.document"), str(b.name || b.title), b.sample);
    if (url && String(b.kind) === "image") {
      html += '<img class="sarthi-doc-preview" src="' + esc(url) + '" alt="' + esc(str(b.name)) + '" />';
    }
    const rows = [];
    if (b.mime) rows.push([t("sarthi.card.document.type"), b.mime]);
    if (b.size) rows.push([t("sarthi.card.document.size"), fmtBytes(b.size)]);
    if (b.status) rows.push([t("sarthi.card.document.status"), b.status]);
    if (rows.length) {
      html += '<dl class="sarthi-dl">' + rows.map(function (r) {
        return "<dt>" + esc(r[0]) + "</dt><dd>" + esc(r[1]) + "</dd>";
      }).join("") + "</dl>";
    }
    if (b.summary || b.detail) html += '<p class="sarthi-card-text">' + esc(b.summary || b.detail) + "</p>";
    return '<article class="sarthi-card">' + html + "</article>";
  }

  function renderForm(b) {
    const fields = Array.isArray(b.fields) ? b.fields.filter(function (f) { return f && typeof f === "object"; }) : [];
    let html = cardHead(t("sarthi.card.form"), str(b.formName || b.form_name || b.name), b.sample);
    if (fields.length) {
      html += '<ul class="sarthi-facts">' + fields.map(function (f) {
        const st = ["filled", "missing", "uncertain"].includes(str(f.status)) ? str(f.status) : "uncertain";
        return '<li class="sarthi-fact is-' + st + '"><span class="sarthi-fact-label">' + esc(f.label || f.name || "") +
          '</span><span class="sarthi-fact-value">' + esc(f.value !== undefined && f.value !== null && f.value !== "" ? f.value : "—") +
          '</span><span class="sarthi-pill is-' + st + '">' + esc(t("sarthi.card.form." + st)) + "</span></li>";
      }).join("") + "</ul>";
    }
    if (b.notes) html += '<p class="sarthi-card-line">' + esc(t("sarthi.card.form.notes")) + ": " + esc(b.notes) + "</p>";
    return '<article class="sarthi-card">' + html + "</article>";
  }

  function renderNextSteps(b) {
    const steps = Array.isArray(b.steps) ? b.steps.filter(function (s) { return s && typeof s === "object"; }) : [];
    let html = cardHead(t("sarthi.card.nextSteps"), str(b.title || t("sarthi.card.nextSteps")), b.sample);
    if (steps.length) {
      html += '<ul class="sarthi-steps">' + steps.map(function (step) {
        const tab = safeTab(step.capability || step.tab);
        return '<li class="sarthi-step"><div><strong>' + esc(step.title || step.label || "") + "</strong>" +
          (step.detail || step.description ? "<span>" + esc(step.detail || step.description) + "</span>" : "") + "</div>" +
          (tab ? '<button class="sarthi-ghost-btn" type="button" data-open-tab="' + esc(tab) + '">' + esc(t("sarthi.card.openTool")) + "</button>" : "") +
          "</li>";
      }).join("") + "</ul>";
    }
    return '<article class="sarthi-card">' + html + "</article>";
  }

  function draftValue(key, fallback) {
    if (state.drafts.has(key)) return state.drafts.get(key);
    return fallback === undefined || fallback === null ? "" : String(fallback);
  }

  function renderFieldInput(draftKey, field, value) {
    const type = str(field.type || "text").toLowerCase();
    const options = Array.isArray(field.options) ? field.options : [];
    const req = field.required ? " required" : "";
    if (type === "select" || options.length) {
      let html = '<select data-draft-key="' + esc(draftKey) + '"' + req + ">";
      const current = draftValue(draftKey, value);
      html += '<option value="">' + esc(t("sarthi.missing.select")) + "</option>";
      options.forEach(function (opt) {
        const optValue = opt && typeof opt === "object" ? str(opt.value) : str(opt);
        const optLabel = opt && typeof opt === "object" ? str(opt.label || opt.value) : str(opt);
        html += '<option value="' + esc(optValue) + '"' + (current === optValue ? " selected" : "") + ">" + esc(optLabel) + "</option>";
      });
      return html + "</select>";
    }
    return '<input type="' + (type === "number" ? "text" : esc(type)) + '" data-draft-key="' + esc(draftKey) +
      '" value="' + esc(draftValue(draftKey, value)) + '"' + req + " />";
  }

  function renderMissing(b) {
    const id = str(b.id || b.blockId || b.block_id || "missing-" + state.seq);
    const fields = Array.isArray(b.fields) ? b.fields.filter(function (f) { return f && typeof f === "object"; }) : [];
    const submitted = state.missingStates.get(id);
    const errors = state.missingErrors.get(id) || {};
    const disabled = submitted || state.pending ? " disabled" : "";
    let html = cardHead(t("sarthi.missing.title"), str(b.title), b.sample);
    if (b.note) html += '<p class="sarthi-card-text sarthi-hint">' + esc(b.note) + "</p>";
    if (submitted) {
      html += '<p class="sarthi-card-submitted" role="status">' + esc(t("sarthi.missing.submitted")) + "</p>";
      return '<article class="sarthi-card sarthi-card-missing" data-missing-card="' + esc(id) + '">' + html + "</article>";
    }
    html += '<form class="sarthi-missing-form" data-missing-form="' + esc(id) + '" novalidate>';
    if (!fields.length) html += '<p class="sarthi-card-text sarthi-hint">' + esc(t("sarthi.missing.hint")) + "</p>";
    fields.forEach(function (field, index) {
      const key = str(field.key || field.name || "field_" + index);
      const draftKey = "missing:" + id + ":" + key;
      const err = errors[key];
      html += '<label class="sarthi-field' + (err ? " has-error" : "") + '"><span class="sarthi-field-label">' +
        esc(field.label || field.name || key) + (field.required ? ' <em aria-hidden="true">*</em>' : "") + "</span>" +
        renderFieldInput(draftKey, field, field.value) +
        (field.hint ? '<span class="sarthi-field-hint">' + esc(field.hint) + "</span>" : "") +
        (err ? '<span class="sarthi-field-error">' + esc(t("sarthi.missing.required")) + "</span>" : "") + "</label>";
    });
    html += '<div class="sarthi-form-foot"><button class="sarthi-send-btn" type="submit"' + disabled + ">" +
      esc(t("sarthi.missing.submit")) + "</button></div></form>";
    return '<article class="sarthi-card sarthi-card-missing" data-missing-card="' + esc(id) + '">' + html + "</article>";
  }

  function renderApprovalBlock(block) {
    const id = str(block.id || block.approvalId || block.approval_id || "");
    let approval = state.approvals.get(id) || null;
    if (!approval && block.approval && typeof block.approval === "object") {
      approval = adapterApi.normalizeApproval(block.approval);
      if (approval.id) state.approvals.set(approval.id, approval);
    }
    if (!approval && block.fields) {
      approval = adapterApi.normalizeApproval(block);
      if (approval.id) state.approvals.set(approval.id, approval);
    }
    if (!approval) {
      return '<article class="sarthi-card"><header class="sarthi-card-head"><span class="sarthi-card-kicker">' +
        esc(t("sarthi.approval.title")) + "</span></header><p class=\"sarthi-card-text sarthi-hint\">" +
        esc(t("sarthi.approval.unavailable")) + "</p></article>";
    }
    return renderApprovalCard(approval);
  }

  function renderApprovalCard(approval) {
    const id = approval.id;
    const result = state.approvalResults.get(id);
    const status = result ? result.status : approval.status;
    const resolved = Boolean(result);
    const locked = resolved || approvalIsTerminal(status);
    const busy = Boolean(state.approvalBusy.get(id));
    const errorInfo = state.approvalError && state.approvalError.id === id ? state.approvalError : null;
    const fieldError = Boolean(errorInfo && errorInfo.type === "fields");
    const confirmError = Boolean(errorInfo && errorInfo.type === "confirm");
    let html = cardHead(t("sarthi.approval.title"), str(approval.title || t("sarthi.approval.title")), approval.sample);
    if (approval.summary) html += '<p class="sarthi-card-text">' + esc(approval.summary) + "</p>";
    if (approval.uses.length) {
      html += '<div class="sarthi-card-section"><h5>' + esc(t("sarthi.approval.uses")) + '</h5><dl class="sarthi-dl">' +
        approval.uses.map(function (u) { return "<dt>" + esc(u.label || "—") + "</dt><dd>" + esc(u.value) + "</dd>"; }).join("") + "</dl></div>";
    }
    if (approval.consequences) {
      html += '<div class="sarthi-approval-note"><h5>' + esc(t("sarthi.approval.consequences")) + "</h5><p>" + esc(approval.consequences) + "</p></div>";
    }
    if (result) {
      html += renderApprovalResult(result);
    }
    if (status) html += '<p class="sarthi-approval-status is-' + esc(status) + '">' + esc(t("sarthi.approval.title")) + ": " + esc(approvalStatusLabel(status)) + "</p>";
    if (approval.fields.length) {
      html += '<div class="sarthi-card-section"><h5>' + esc(t("sarthi.approval.fields")) + "</h5>";
      if (!locked) html += '<p class="sarthi-field-hint">' + esc(t("sarthi.approval.editHint")) + "</p>";
      html += '<div class="sarthi-approval-fields">';
      approval.fields.forEach(function (field, index) {
        const key = field.key || ("field_" + index);
        const draftKey = "approval:" + id + ":" + key;
        const st = field.state || (field.value ? "confirmed" : "missing");
        const cls = st === "missing" || st === "uncertain" ? " is-" + st : "";
        html += '<label class="sarthi-field sarthi-approval-field' + cls + '"><span class="sarthi-field-label">' +
          esc(field.label || key) + (field.required ? ' <em aria-hidden="true">*</em>' : "") +
          '<span class="sarthi-pill is-' + esc(st) + '">' + esc(t("sarthi.card." + (st === "confirmed" ? "confirmed" : (st === "uncertain" ? "uncertain" : "missing")))) + "</span></span>";
        if (locked || !field.editable) {
          html += '<span class="sarthi-approval-readonly">' + esc(draftValue(draftKey, field.value) || "—") + "</span>";
        } else {
          const fieldForInput = Object.assign({}, field, { required: Boolean(field.required || field.state === "missing") });
          html += renderFieldInput(draftKey, fieldForInput, field.value);
        }
        if (field.hint) html += '<span class="sarthi-field-hint">' + esc(field.hint) + "</span>";
        if (fieldError && field.required && !draftValue(draftKey, field.value)) {
          html += '<span class="sarthi-field-error">' + esc(t("sarthi.approval.needFields")) + "</span>";
        }
        html += "</label>";
      });
      html += "</div></div>";
    }
    if (!resolved && approval.fields.some(function (f) { return f.required; })) {
      html += '<p class="sarthi-approval-hint">' + esc(t("sarthi.approval.needFields")) + "</p>";
    }
    if (!locked) {
      const checked = Boolean(state.approvalConfirm.get(id));
      html += '<label class="sarthi-confirm"><input type="checkbox" data-approval-confirm="' + esc(id) + '"' + (checked ? " checked" : "") + (busy ? " disabled" : "") + " />" +
        '<span><strong>' + esc(t("sarthi.approval.confirmLabel")) + "</strong><small>" + esc(t("sarthi.approval.confirmHint")) + "</small></span></label>";
      if (fieldError) html += '<p class="sarthi-field-error" role="alert">' + esc(t("sarthi.approval.needFields")) + "</p>";
      if (confirmError) html += '<p class="sarthi-field-error" role="alert">' + esc(t("sarthi.approval.needConfirm")) + "</p>";
      html += '<div class="sarthi-approval-actions"><button class="sarthi-send-btn" type="button" data-approval-id="' + esc(id) +
        '" data-approval-decision="approve"' + (busy ? " disabled" : "") + ">" +
        esc(busy ? t("sarthi.approval.submitting") : t("sarthi.approval.approve")) + "</button>" +
        '<button class="sarthi-ghost-btn sarthi-reject-btn" type="button" data-approval-id="' + esc(id) +
        '" data-approval-decision="reject"' + (busy ? " disabled" : "") + ">" + esc(t("sarthi.approval.reject")) + "</button></div>";
    }
    return '<article class="sarthi-card sarthi-card-approval" data-approval-card="' + esc(id) + '">' + html + "</article>";
  }

  function renderApprovalResult(result) {
    let html = '<div class="sarthi-approval-result"><h5>' + esc(t("sarthi.approval.result")) + "</h5>";
    html += '<p class="sarthi-approval-result-status">' + esc(approvalStatusLabel(result.status)) + "</p>";
    if (result.message) html += '<p class="sarthi-card-text">' + esc(result.message) + "</p>";
    if (result.result) {
      const r = result.result;
      if (r.summary) html += '<p class="sarthi-card-text">' + esc(r.summary) + "</p>";
      if (r.reference) html += '<p class="sarthi-card-line"><strong>' + esc(t("sarthi.approval.reference")) + ":</strong> " + esc(r.reference) + "</p>";
      if (r.status) html += '<p class="sarthi-card-line"><strong>' + esc(t("sarthi.card.document.status")) + ":</strong> " + esc(r.status) + "</p>";
      if (Array.isArray(r.details) && r.details.length) {
        html += '<dl class="sarthi-dl">' + r.details.map(function (d) {
          return "<dt>" + esc(d.label || "—") + "</dt><dd>" + esc(d.value) + "</dd>";
        }).join("") + "</dl>";
      }
    }
    return html + "</div>";
  }

  function renderAttachments() {
    if (!els.attachments) return;
    const list = state.attachments.slice();
    if (!list.length) {
      els.attachments.hidden = true;
      els.attachments.innerHTML = "";
      return;
    }
    els.attachments.hidden = false;
    els.attachments.innerHTML = list.map(function (att) {
      if (att.uploading) {
        return '<span class="sarthi-att-chip is-uploading"><span class="sarthi-att-name">' + esc(att.name) +
          '</span><span class="sarthi-att-meta">' + esc(t("sarthi.chat.uploading")) + "</span>" +
          '<button class="sarthi-att-remove" type="button" data-remove-attachment="' + esc(att.id) +
          '" aria-label="' + esc(t("sarthi.chat.attachRemove")) + '">×</button></span>';
      }
      return attachmentChipHtml(att);
    }).join("");
  }

  function renderError() {
    if (!els.error) return;
    const err = state.error;
    if (!err) {
      els.error.hidden = true;
      els.error.innerHTML = "";
      return;
    }
    els.error.hidden = false;
    els.error.innerHTML = '<div class="sarthi-error-copy"><strong>' + esc(t("sarthi.err.title")) + "</strong><span>" +
      esc(err.message || t("sarthi.err.generic")) + "</span>" +
      (err.detail ? '<small>' + esc(err.detail) + "</small>" : "") + "</div>" +
      '<div class="sarthi-error-actions">' +
      (err.retryable && state.retryAction ? '<button class="sarthi-ghost-btn" type="button" data-retry="1">' + esc(t("sarthi.err.retry")) + "</button>" : "") +
      '<button class="sarthi-ghost-btn" type="button" data-dismiss-error="1">' + esc(t("sarthi.err.dismiss")) + "</button></div>";
  }

  function renderActivity() {
    if (!els.activity) return;
    const count = state.activities.length;
    if (els.activityCount) {
      els.activityCount.textContent = count ? String(count) : "";
      els.activityCount.hidden = count === 0;
    }
    if (els.activityDetails) {
      if (els.activityDetails.classList && typeof els.activityDetails.classList.toggle === "function") {
        els.activityDetails.classList.toggle("has-activity", count > 0);
      }
      const activeWork = state.activities.some(function (a) {
        return ["pending", "running", "requires_input"].includes(a.state);
      });
      if (activeWork && !state.activityAutoOpened) {
        els.activityDetails.open = true;
        state.activityAutoOpened = true;
      }
    }
    if (!count) {
      els.activity.innerHTML = '<li class="sarthi-activity-empty sarthi-hint">' + esc(t("sarthi.activity.empty")) + "</li>";
      return;
    }
    els.activity.innerHTML = state.activities.map(function (a) {
      const st = ["pending", "running", "completed", "requires_input", "failed"].includes(a.state) ? a.state : "pending";
      return '<li class="sarthi-activity-item is-' + st + '" data-activity-id="' + esc(a.id) + '">' +
        '<span class="sarthi-activity-dot" aria-hidden="true"></span>' +
        '<div class="sarthi-activity-copy"><div class="sarthi-activity-top"><strong>' + esc(kindLabel(a.kind)) +
        '</strong><span class="sarthi-activity-state">' + esc(stateLabel(st)) + "</span></div>" +
        (a.detail ? '<p class="sarthi-activity-detail">' + esc(a.detail) + "</p>" : "") +
        "</div></li>";
    }).join("");
  }

  function renderTask() {
    if (!els.task) return;
    const task = state.task;
    let html = '<div class="sarthi-task-head"><h4>' + esc(t("sarthi.taskStatus.title")) + "</h4>";
    if (task && task.taskId) {
      html += '<button class="sarthi-ghost-btn" type="button" data-task-refresh="1"' + (state.taskRefreshing ? " disabled" : "") + ">" +
        esc(t("sarthi.taskStatus.refresh")) + "</button>";
    }
    html += "</div>";
    if (!task || !task.taskId) {
      html += '<p class="sarthi-hint">' + esc(t("sarthi.taskStatus.empty")) + "</p>";
    } else {
      const st = ["pending", "running", "completed", "requires_input", "failed"].includes(task.status) ? task.status : "pending";
      html += '<div class="sarthi-task-body is-' + st + '"><span class="sarthi-task-status">' + esc(stateLabel(st)) + "</span>" +
        (task.label ? '<p class="sarthi-task-label">' + esc(task.label) + "</p>" : "") +
        '<p class="sarthi-task-id">' + esc(task.taskId) + "</p>" +
        (task.detail ? '<p class="sarthi-activity-detail">' + esc(task.detail) + "</p>" : "") + "</div>";
    }
    els.task.innerHTML = html;
  }

  function updateComposerState() {
    const hasText = els.input && els.input.value.trim().length > 0;
    const hasReadyAttachment = state.attachments.some(function (a) { return !a.uploading; });
    const uploading = state.uploadsInFlight > 0;
    if (els.sendBtn) els.sendBtn.disabled = state.pending || uploading || (!hasText && !hasReadyAttachment);
    if (els.stopBtn) els.stopBtn.hidden = !state.pending;
    if (els.attachBtn) els.attachBtn.disabled = state.pending || uploading || state.attachments.length >= MAX_ATTACHMENTS;
    if (els.file) els.file.disabled = state.pending || uploading;
  }

  function renderAll() {
    renderEngine();
    renderCapabilityState();
    renderHistory();
    renderMessages();
    renderAttachments();
    renderError();
    renderActivity();
    renderTask();
    updateComposerState();
    publishSummary();
  }

  /* ---------- errors ---------- */

  function errorMessage(code) {
    switch (code) {
      case "not_configured": return t("sarthi.err.notConfigured");
      case "not_supported": return t("sarthi.err.notSupported");
      case "network": return t("sarthi.err.network");
      case "auth": return t("sarthi.err.auth");
      case "not_found": return t("sarthi.err.notFound");
      case "rate_limit": return t("sarthi.err.rateLimit");
      case "server": return t("sarthi.err.server");
      case "aborted": return t("sarthi.err.aborted");
      case "invalid_input": case "invalid_request": case "file_too_large":
      case "unsupported_file_type": case "invalid_response":
        return t("sarthi.err.invalid");
      default: return t("sarthi.err.generic");
    }
  }

  function toUiError(err) {
    const code = err && err.code ? String(err.code) : "error";
    const retryable = Boolean(err && err.retryable) || code === "network" || code === "server" || code === "rate_limit";
    let detail = "";
    if (err && err.message && !["not_configured", "aborted", "not_supported"].includes(code)) detail = String(err.message);
    return { code: code, message: errorMessage(code), detail: detail, retryable: retryable };
  }

  function setError(uiError, retryFn) {
    state.error = uiError;
    state.retryAction = typeof retryFn === "function" ? retryFn : null;
    renderError();
  }

  function showLocalError(message) {
    setError({ code: "local", message: message, detail: "", retryable: false }, null);
  }

  /* ---------- stream rendering throttle ---------- */

  let rafPending = false;
  function scheduleMessagesRender() {
    if (rafPending) return;
    rafPending = true;
    const run = function () { rafPending = false; renderMessages(); };
    if (typeof global.requestAnimationFrame === "function") global.requestAnimationFrame(run);
    else setTimeout(run, 16);
  }

  function scrollMessagesToEnd() {
    if (!els.messages) return;
    try { els.messages.scrollTop = els.messages.scrollHeight; } catch (_) { /* ignore */ }
  }

  /* ---------- attachments ---------- */

  function isAllowedFile(file) {
    const type = str(file && file.type).toLowerCase();
    const name = str(file && file.name);
    return type === "application/pdf" || type.indexOf("image/") === 0 || /\.(jpe?g|png|webp|gif|pdf)$/i.test(name);
  }

  function isImageFile(file) {
    return str(file && file.type).toLowerCase().indexOf("image/") === 0 || /\.(jpe?g|png|webp|gif)$/i.test(str(file && file.name));
  }

  function revokeUrl(url) {
    if (!url) return;
    try {
      if (global.URL && typeof global.URL.revokeObjectURL === "function") global.URL.revokeObjectURL(url);
    } catch (_) { /* ignore */ }
  }

  function clearPendingAttachments() {
    state.attachments.forEach(function (att) { revokeUrl(att.localUrl); });
    state.attachments = [];
  }

  function revokeAllLocalUrls() {
    const seen = new Set();
    const collect = function (att) {
      if (att && att.localUrl && !seen.has(att.localUrl)) {
        seen.add(att.localUrl);
        revokeUrl(att.localUrl);
      }
    };
    state.attachments.forEach(collect);
    state.messages.forEach(function (msg) {
      (Array.isArray(msg.attachments) ? msg.attachments : []).forEach(collect);
    });
  }

  async function handleFiles(fileList) {
    const files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    const gen = state.generation;
    for (const file of files) {
      if (state.attachments.length >= MAX_ATTACHMENTS) { showLocalError(t("sarthi.chat.tooMany")); break; }
      if (Number(file.size) > MAX_UPLOAD_BYTES) { showLocalError(t("sarthi.chat.tooLarge")); continue; }
      if (!isAllowedFile(file)) { showLocalError(t("sarthi.chat.badType")); continue; }
      const tempId = "local-upload-" + (++state.seq);
      let localUrl = "";
      if (isImageFile(file) && global.URL && typeof global.URL.createObjectURL === "function") {
        try { localUrl = global.URL.createObjectURL(file); } catch (_) { localUrl = ""; }
      }
      const temp = {
        id: tempId,
        name: file.name || t("sarthi.card.document"),
        size: Number(file.size) || 0,
        mime: file.type || "",
        kind: isImageFile(file) ? "image" : "file",
        uploading: true,
        localUrl: localUrl,
      };
      state.attachments.push(temp);
      state.uploadsInFlight += 1;
      state.error = null;
      renderAttachments();
      renderError();
      updateComposerState();
      try {
        const uploaded = await adapter.uploadDocument(file, { conversationId: state.conversationId });
        if (gen !== state.generation) { revokeUrl(localUrl); continue; }
        const index = state.attachments.indexOf(temp);
        if (index < 0) { revokeUrl(localUrl); continue; }
        state.attachments[index] = Object.assign({}, uploaded, {
          name: uploaded.name || temp.name,
          size: uploaded.size || temp.size,
          mime: uploaded.mime || temp.mime,
          kind: uploaded.kind || temp.kind,
          localUrl: localUrl,
        });
        state.uploadsInFlight -= 1;
        renderAttachments();
        updateComposerState();
      } catch (err) {
        state.uploadsInFlight -= 1;
        const index = state.attachments.indexOf(temp);
        if (index >= 0) state.attachments.splice(index, 1);
        revokeUrl(localUrl);
        renderAttachments();
        updateComposerState();
        if (gen !== state.generation) continue;
        if (err && err.code !== "aborted") setError(toUiError(err), null);
      }
    }
  }

  function removeAttachment(id) {
    const index = state.attachments.findIndex(function (a) { return a.id === id; });
    if (index < 0) return;
    const att = state.attachments[index];
    state.attachments.splice(index, 1);
    if (!att.uploading) revokeUrl(att.localUrl);
    renderAttachments();
    updateComposerState();
  }

  /* ---------- conversation lifecycle ---------- */

  function resetConversationState() {
    if (typeof global.dispatchEvent === "function" && typeof global.CustomEvent === "function") {
      global.dispatchEvent(new global.CustomEvent("samajh:sarthi-reset"));
    }
    state.conversationId = null;
    state.messages = [];
    state.activities = [];
    state.approvals = new Map();
    state.approvalResults = new Map();
    state.approvalBusy = new Map();
    state.approvalConfirm = new Map();
    state.approvalError = null;
    state.missingStates = new Map();
    state.missingErrors = new Map();
    state.drafts = new Map();
    state.task = null;
    state.taskRefreshing = false;
    state.pending = false;
    state.stream = null;
    state.abort = null;
    state.error = null;
    state.retryAction = null;
    state.lastSend = null;
    state.uploadsInFlight = 0;
    state.capability = null;
    state.activityAutoOpened = false;
    if (els.activityDetails) els.activityDetails.open = false;
  }

  function abortActive() {
    if (state.stream) {
      const stream = state.stream;
      state.stream = null;
      try { stream.close(); } catch (_) { /* ignore */ }
    }
    if (state.abort) {
      try { state.abort.abort(); } catch (_) { /* ignore */ }
      state.abort = null;
    }
  }

  function clearWorkspace() {
    state.generation += 1;
    abortActive();
    revokeAllLocalUrls();
    state.attachments = [];
    resetConversationState();
    state.conversations = [];
    state.historyError = false;
    state.historySupported = Boolean(adapter.capabilities().listConversations);
    if (preview && transport && typeof transport.reset === "function") {
      try { transport.reset(); } catch (_) { /* ignore */ }
    }
    if (els.input) els.input.value = "";
    renderAll();
  }

  function newConversation() {
    state.generation += 1;
    abortActive();
    revokeAllLocalUrls();
    state.attachments = [];
    resetConversationState();
    if (els.input) els.input.value = "";
    renderAll();
    if (historyIsNarrow()) setHistoryOpen(false);
    if (els.input && typeof els.input.focus === "function") els.input.focus();
  }

  async function loadHistory() {
    if (!state.historySupported) { renderHistory(); return; }
    const gen = state.generation;
    try {
      const res = await adapter.listConversations();
      if (gen !== state.generation) return;
      state.historySupported = Boolean(res.supported);
      state.conversations = Array.isArray(res.conversations) ? res.conversations : [];
      state.historyError = false;
    } catch (err) {
      if (gen !== state.generation) return;
      state.historyError = true;
    }
    renderHistory();
  }

  async function loadConversation(id) {
    if (!id) return;
    state.generation += 1;
    abortActive();
    revokeAllLocalUrls();
    clearPendingAttachments();
    resetConversationState();
    state.conversationId = id;
    renderAll();
    const gen = state.generation;
    try {
      const conv = await adapter.getConversation(id);
      if (gen !== state.generation) return;
      state.conversationId = conv.id || id;
      state.messages = conv.messages.map(function (m) {
        return Object.assign({}, m, { status: "complete" });
      });
      state.activities = conv.activities.slice();
      conv.approvals.forEach(function (a) { if (a.id) state.approvals.set(a.id, a); });
      renderAll();
      scrollMessagesToEnd();
    } catch (err) {
      if (gen !== state.generation) return;
      if (err && err.code !== "aborted") setError(toUiError(err), function () { loadConversation(id); });
      renderAll();
    }
  }

  /* ---------- send + stream ---------- */

  function upsertActivity(activity) {
    if (!activity) return;
    const id = activity.id || ("activity-" + state.activities.length);
    const item = Object.assign({}, activity, { id: id });
    const index = state.activities.findIndex(function (a) { return a.id === id; });
    if (index >= 0) state.activities[index] = Object.assign({}, state.activities[index], item);
    else state.activities.push(item);
  }

  function finalizeAssistant(msg) {
    if (!msg || msg.status === "failed") return;
    msg.status = "complete";
    if (!msg.text && !(Array.isArray(msg.blocks) && msg.blocks.length) && !msg.localNotice) {
      msg.localNotice = t("sarthi.chat.noContent");
    }
  }

  function finishTurn(gen) {
    if (gen !== state.generation) return;
    state.pending = false;
    state.abort = null;
    const stream = state.stream;
    state.stream = null;
    state.messages.forEach(function (msg) {
      if (msg.status === "streaming") finalizeAssistant(msg);
    });
    renderAll();
    scrollMessagesToEnd();
    if (stream) {
      try { stream.close(); } catch (_) { /* ignore */ }
    }
  }

  function openStream(conversationId, placeholder, gen) {
    let handle = null;
    const active = function () {
      return gen === state.generation && state.stream === handle;
    };
    const streamHandle = adapter.streamEvents(conversationId, {
      onEvent: function (event) {
        if (!active() || !event) return;
        switch (event.type) {
          case "message.started":
            if (event.messageId) placeholder.id = event.messageId;
            if (event.sample) placeholder.sample = true;
            placeholder.status = "streaming";
            scheduleMessagesRender();
            break;
          case "message.delta": {
            let target = event.messageId
              ? state.messages.find(function (m) { return m.id === event.messageId; })
              : null;
            if (!target) target = placeholder;
            if (event.messageId && target === placeholder && target.id !== event.messageId) target.id = event.messageId;
            target.text = (target.text || "") + str(event.delta);
            target.status = "streaming";
            scheduleMessagesRender();
            break;
          }
          case "message.completed": {
            const m = event.message;
            let target = m.id ? state.messages.find(function (msg) { return msg.id === m.id; }) : null;
            if (!target) target = placeholder;
            if (m.id) target.id = m.id;
            target.text = m.text;
            target.blocks = m.blocks;
            target.attachments = m.attachments && m.attachments.length ? m.attachments : target.attachments;
            target.status = "complete";
            if (m.sample || preview) target.sample = true;
            if (!target.text && !(target.blocks && target.blocks.length) && !target.localNotice) {
              target.localNotice = t("sarthi.chat.noContent");
            }
            renderMessages();
            break;
          }
          case "activity.updated":
            upsertActivity(event.activity);
            renderActivity();
            break;
          case "task.updated":
            if (event.task) state.task = event.task;
            renderTask();
            break;
          case "approval.requested":
            if (event.approval && event.approval.id) {
              state.approvals.set(event.approval.id, event.approval);
              renderMessages();
            }
            break;
          case "message.failed":
            if (event.message && event.message.id) {
              const target = state.messages.find(function (m) { return m.id === event.message.id; }) || placeholder;
              target.status = "failed";
            }
            setError(toUiError(event.error), null);
            finishTurn(gen);
            break;
          case "error":
            setError(toUiError(event.error), null);
            if (placeholder.status === "streaming") placeholder.status = "failed";
            finishTurn(gen);
            break;
          case "done":
            if (event.taskId && (!state.task || !state.task.taskId)) {
              state.task = { taskId: event.taskId, status: "running", label: "", updatedAt: new Date().toISOString() };
            }
            finishTurn(gen);
            loadHistory();
            break;
          default:
            break;
        }
      },
      onError: function (err) {
        if (!active()) return;
        setError(toUiError(err), null);
        if (placeholder.status === "streaming") placeholder.status = "failed";
        finishTurn(gen);
      },
      onClose: function () {
        if (!active()) return;
        finishTurn(gen);
      },
    }, { signal: state.abort ? state.abort.signal : undefined });
    if (state.abort && state.abort.signal && state.abort.signal.aborted) {
      try { streamHandle.close(); } catch (_) { /* ignore */ }
      return;
    }
    handle = streamHandle;
    state.stream = streamHandle;
  }

  function currentAssistantPlaceholder() {
    for (let i = state.messages.length - 1; i >= 0; i -= 1) {
      if (state.messages[i].role === "assistant") return state.messages[i];
    }
    return null;
  }

  function performSend(action) {
    if (state.pending) return;
    if (!action.text && !(action.attachments && action.attachments.length)) return;
    const gen = state.generation;
    if (action.retryOfId) {
      state.messages = state.messages.filter(function (m) { return m.id !== action.retryOfId; });
    }
    const userMsg = {
      id: "local-user-" + (++state.seq),
      role: "user",
      text: action.text || "",
      blocks: [],
      attachments: (action.attachments || []).map(function (a) { return Object.assign({}, a); }),
      createdAt: new Date().toISOString(),
      status: "complete",
      sample: preview,
    };
    const placeholder = {
      id: "local-assistant-" + (++state.seq),
      role: "assistant",
      text: "",
      blocks: [],
      attachments: [],
      createdAt: new Date().toISOString(),
      status: "streaming",
      sample: preview,
      localNotice: "",
    };
    state.messages.push(userMsg, placeholder);
    state.pending = true;
    state.lastSend = action;
    state.error = null;
    state.retryAction = null;
    renderMessages();
    renderError();
    updateComposerState();
    scrollMessagesToEnd();

    const controller = new AbortController();
    state.abort = controller;
    const payload = {
      conversationId: state.conversationId,
      text: action.text || "",
      attachments: (action.attachments || []).map(function (a) { return a.id; }),
      language: currentLang(),
    };
    if (action.structuredResponse) payload.structuredResponse = action.structuredResponse;
    if (state.capability) payload.context = { capability: state.capability };

    Promise.resolve().then(function () {
      return adapter.sendMessage(payload, { signal: controller.signal });
    }).then(function (res) {
      if (gen !== state.generation) return;
      state.conversationId = res.conversationId || state.conversationId;
      if (res.userMessage && res.userMessage.id) {
        const index = state.messages.indexOf(userMsg);
        if (index >= 0) {
          state.messages[index] = Object.assign({}, res.userMessage, {
            sample: Boolean(res.userMessage.sample || preview),
            status: "complete",
          });
        }
      }
      if (res.assistantMessageId && placeholder.id.indexOf("local-assistant-") === 0) {
        placeholder.id = res.assistantMessageId;
      }
      if (res.assistantMessage) {
        const serverMsg = res.assistantMessage;
        if (serverMsg.id) placeholder.id = serverMsg.id;
        if (serverMsg.text) placeholder.text = serverMsg.text;
        if (serverMsg.blocks && serverMsg.blocks.length) placeholder.blocks = serverMsg.blocks;
        if (serverMsg.attachments && serverMsg.attachments.length) placeholder.attachments = serverMsg.attachments;
        if (serverMsg.sample || preview) placeholder.sample = true;
      }
      if (res.taskId) {
        state.task = {
          taskId: res.taskId,
          status: "running",
          label: "",
          updatedAt: new Date().toISOString(),
        };
      }
      if (action.blockId) {
        state.missingStates.set(action.blockId, { submitted: true });
        state.missingErrors.delete(action.blockId);
        (action.draftKeys || []).forEach(function (key) { state.drafts.delete(key); });
      }
      renderHistory();
      renderTask();
      renderMessages();
      scrollMessagesToEnd();
      const canStream = res.streaming !== false && adapter.capabilities().streamEvents;
      if (canStream) {
        openStream(state.conversationId, placeholder, gen);
      } else {
        if (res.streaming !== false) placeholder.localNotice = t("sarthi.chat.noContent");
        finalizeAssistant(placeholder);
        finishTurn(gen);
      }
      loadHistory();
    }).catch(function (err) {
      if (gen !== state.generation) return;
      if (!err || err.code !== "aborted") {
        state.messages = state.messages.filter(function (m) { return m !== placeholder; });
        userMsg.status = "failed";
        if (action.fromComposer && els.input && !els.input.value) {
          els.input.value = action.text || "";
          const restored = (action.attachments || []).filter(function (a) { return a.id && a.id.indexOf("local-") !== 0; });
          restored.forEach(function (a) {
            if (!state.attachments.some(function (existing) { return existing.id === a.id; })) state.attachments.push(a);
          });
          renderAttachments();
        }
        setError(toUiError(err), function () {
          performSend(Object.assign({}, action, { retryOfId: userMsg.id }));
        });
      }
      state.pending = false;
      state.abort = null;
      state.stream = null;
      renderMessages();
      updateComposerState();
      scrollMessagesToEnd();
    });
  }

  function handleComposerSubmit() {
    if (state.pending || state.uploadsInFlight > 0) return;
    const text = els.input ? els.input.value.trim() : "";
    const ready = state.attachments.filter(function (a) { return !a.uploading; });
    if (!text && !ready.length) return;
    ElInputReset();
    const action = {
      text: text,
      attachments: ready,
      structuredResponse: null,
      blockId: null,
      draftKeys: [],
      fromComposer: true,
    };
    performSend(action);
  }

  function ElInputReset() {
    if (els.input) els.input.value = "";
    // Attachments move into the optimistic user message; their object URLs stay
    // alive there until the workspace is cleared.
    state.attachments = [];
    renderAttachments();
    updateComposerState();
  }

  function stopGeneration() {
    if (!state.pending && !state.stream) return;
    state.generation += 1;
    abortActive();
    state.pending = false;
    state.messages.forEach(function (msg) {
      if (msg.status === "streaming") {
        if (!msg.text && !(msg.blocks && msg.blocks.length)) msg.localNotice = t("sarthi.chat.stopped");
        msg.status = "complete";
      }
    });
    renderAll();
  }

  /* ---------- missing information + approvals ---------- */

  function findBlock(type, id) {
    for (let i = state.messages.length - 1; i >= 0; i -= 1) {
      const blocks = state.messages[i].blocks || [];
      for (let j = 0; j < blocks.length; j += 1) {
        const block = blocks[j];
        if (block && block.type === type) {
          const blockId = str(block.id || block.blockId || block.block_id || "");
          if (!id || blockId === id) return block;
        }
      }
    }
    return null;
  }

  function submitMissingForm(missingId) {
    const block = findBlock("missing_information", missingId);
    if (!block) return;
    const fields = Array.isArray(block.fields) ? block.fields.filter(function (f) { return f && typeof f === "object"; }) : [];
    const values = {};
    const errors = {};
    const draftKeys = [];
    fields.forEach(function (field, index) {
      const key = str(field.key || field.name || "field_" + index);
      const draftKey = "missing:" + missingId + ":" + key;
      draftKeys.push(draftKey);
      const value = str(draftValue(draftKey, field.value)).trim();
      values[key] = value;
      if (field.required && !value) errors[key] = true;
    });
    if (Object.keys(errors).length) {
      state.missingErrors.set(missingId, errors);
      renderMessages();
      return;
    }
    state.missingErrors.delete(missingId);
    const text = fields.map(function (field, index) {
      const key = str(field.key || field.name || "field_" + index);
      return str(field.label || key) + ": " + str(values[key]);
    }).filter(function (line) { return line.trim().length > 0; }).join("; ") || t("sarthi.missing.submit");
    performSend({
      text: text,
      attachments: [],
      structuredResponse: { blockId: missingId, values: values },
      blockId: missingId,
      draftKeys: draftKeys,
      fromComposer: false,
    });
  }

  function readApprovalValues(approval) {
    const values = {};
    let hasErrors = false;
    approval.fields.forEach(function (field, index) {
      const key = field.key || ("field_" + index);
      const draftKey = "approval:" + approval.id + ":" + key;
      const value = str(draftValue(draftKey, field.value)).trim();
      values[key] = value;
      if ((field.required || field.state === "missing") && !value) hasErrors = true;
    });
    return { values: values, hasErrors: hasErrors };
  }

  function onApprovalDecision(approvalId, decision) {
    const approval = state.approvals.get(approvalId);
    if (!approval || approvalIsTerminal(approval.status) ||
        state.approvalBusy.get(approvalId) || state.approvalResults.has(approvalId)) return;
    if (decision !== "approve" && decision !== "reject") return;
    state.approvalError = null;
    let fields = {};
    if (decision === "approve") {
      if (!state.approvalConfirm.get(approvalId)) {
        state.approvalError = { id: approvalId, type: "confirm" };
        renderMessages();
        return;
      }
      const read = readApprovalValues(approval);
      if (read.hasErrors) {
        state.approvalError = { id: approvalId, type: "fields" };
        renderMessages();
        return;
      }
      fields = read.values;
    }
    submitApprovalRequest(approvalId, decision, fields);
  }

  async function submitApprovalRequest(approvalId, decision, fields) {
    const gen = state.generation;
    state.approvalBusy.set(approvalId, true);
    state.error = null;
    state.retryAction = null;
    renderMessages();
    renderError();
    try {
      const res = await adapter.submitApproval({
        conversationId: state.conversationId,
        approvalId: approvalId,
        decision: decision,
        fields: fields || {},
      });
      if (gen !== state.generation) return;
      state.approvalBusy.delete(approvalId);
      const approval = state.approvals.get(approvalId);
      if (approval) approval.status = res.status;
      state.approvalResults.set(approvalId, {
        status: res.status,
        message: res.message || "",
        result: res.result || null,
      });
      renderMessages();
      renderActivity();
      if (adapter.capabilities().getTaskStatus) refreshTaskStatus(true);
      if (adapter.capabilities().getConversation && state.conversationId) {
        const convId = state.conversationId;
        adapter.getConversation(convId).then(function (conv) {
          if (gen !== state.generation || state.conversationId !== convId) return;
          state.activities = conv.activities.slice();
          renderActivity();
        }).catch(function () { /* background activity refresh is best-effort */ });
      }
    } catch (err) {
      if (gen !== state.generation) return;
      state.approvalBusy.delete(approvalId);
      if (err && err.code === "aborted") { renderMessages(); return; }
      setError(toUiError(err), function () { submitApprovalRequest(approvalId, decision, fields); });
      renderMessages();
    }
  }

  async function refreshTaskStatus(silent) {
    const task = state.task;
    if (!task || !task.taskId || state.taskRefreshing) return;
    state.taskRefreshing = true;
    renderTask();
    const gen = state.generation;
    try {
      const updated = await adapter.getTaskStatus({ conversationId: state.conversationId, taskId: task.taskId });
      if (gen !== state.generation) return;
      state.task = Object.assign({}, updated, { taskId: updated.taskId || task.taskId });
      state.taskRefreshing = false;
      renderTask();
    } catch (err) {
      if (gen !== state.generation) return;
      state.taskRefreshing = false;
      renderTask();
      if (!silent && err && err.code !== "aborted") {
        setError(toUiError(err), refreshTaskStatus);
      }
    }
  }

  /* ---------- actions ---------- */

  function openTab(tab) {
    if (!tab) return;
    if (typeof global.SAMAJH_OPEN_TAB === "function") global.SAMAJH_OPEN_TAB(tab);
    else if (typeof global.SAMAJH_SELECT_TAB === "function") global.SAMAJH_SELECT_TAB(tab, { userInitiated: true });
  }

  function useSuggestion(id) {
    const text = t("sarthi.task." + id + ".prompt");
    if (els.input) {
      els.input.value = text;
      updateComposerState();
      if (typeof els.input.focus === "function") els.input.focus();
      try { els.input.setSelectionRange(text.length, text.length); } catch (_) { /* ignore */ }
    }
  }

  /* ---------- events ---------- */

  ws.addEventListener("click", function (event) {
    const target = event.target;
    if (!target || typeof target.closest !== "function") return;
    if (els.historyToggle && (target === els.historyToggle || (typeof els.historyToggle.contains === "function" && els.historyToggle.contains(target)))) {
      setHistoryOpen(!historyOpen);
      if (historyOpen && historyIsNarrow()) els.newBtn?.focus();
      return;
    }
    if (target.closest("[data-close-history]")) {
      setHistoryOpen(false, { focusToggle: true });
      return;
    }
    const dismiss = target.closest("[data-dismiss-error]");
    if (dismiss) { state.error = null; state.retryAction = null; renderError(); return; }
    const retry = target.closest("[data-retry]");
    if (retry) {
      const action = state.retryAction;
      if (typeof action === "function") { state.error = null; renderError(); action(); }
      return;
    }
    const suggestion = target.closest("[data-suggest-id]");
    if (suggestion) { useSuggestion(suggestion.dataset.suggestId); return; }
    const remove = target.closest("[data-remove-attachment]");
    if (remove) { removeAttachment(remove.dataset.removeAttachment); return; }
    const historyItem = target.closest("[data-conv-id]");
    if (historyItem) {
      if (historyIsNarrow()) setHistoryOpen(false, { focusToggle: true });
      loadConversation(historyItem.dataset.convId);
      return;
    }
    const approvalBtn = target.closest("[data-approval-id]");
    if (approvalBtn) { onApprovalDecision(approvalBtn.dataset.approvalId, approvalBtn.dataset.approvalDecision); return; }
    if (els.capBtn && (target === els.capBtn || (typeof els.capBtn.contains === "function" && els.capBtn.contains(target)))) {
      setCapMenu(!capMenuOpen());
      return;
    }
    const capItem = target.closest(".sarthi-cap-item");
    if (capItem) {
      setCapMenu(false);
      const nextCap = capItem.dataset ? (capItem.dataset.capability || capItem.dataset.openTab) : "";
      if (nextCap) setCapability(nextCap);
      if (els.input && typeof els.input.focus === "function") {
        try { els.input.focus(); } catch (_) { /* ignore */ }
      }
      return;
    }
    if (target.closest("[data-cap-clear]")) {
      clearCapability();
      return;
    }
    if (els.capOpenTool && (target === els.capOpenTool || (typeof els.capOpenTool.contains === "function" && els.capOpenTool.contains(target)))) {
      if (state.capability) openTab(state.capability);
      return;
    }
    const tabBtn = target.closest("[data-open-tab]");
    if (tabBtn) { openTab(tabBtn.dataset.openTab); return; }
    if (target.closest("[data-task-refresh]")) { refreshTaskStatus(); }
  });

  ws.addEventListener("submit", function (event) {
    const form = event.target;
    if (!form) return;
    if (form.id === "sarthi-form") {
      event.preventDefault();
      handleComposerSubmit();
      return;
    }
    if (form.dataset && form.dataset.missingForm) {
      event.preventDefault();
      submitMissingForm(form.dataset.missingForm);
    }
  });

  ws.addEventListener("input", function (event) {
    const target = event.target;
    if (!target) return;
    if (target.id === "sarthi-input") { updateComposerState(); return; }
    if (target.dataset && target.dataset.draftKey) {
      state.drafts.set(target.dataset.draftKey, target.value);
      publishSummary();
    }
  });

  ws.addEventListener("change", function (event) {
    const target = event.target;
    if (!target) return;
    if (target.id === "sarthi-file") {
      handleFiles(target.files);
      target.value = "";
      return;
    }
    if (target.dataset && target.dataset.draftKey) {
      state.drafts.set(target.dataset.draftKey, target.value);
      return;
    }
    if (target.dataset && target.dataset.approvalConfirm) {
      state.approvalConfirm.set(target.dataset.approvalConfirm, Boolean(target.checked));
      if (state.approvalError && state.approvalError.type === "confirm" && state.approvalError.id === target.dataset.approvalConfirm) {
        state.approvalError = null;
      }
      renderMessages();
    }
  });

  ws.addEventListener("keydown", function (event) {
    const target = event.target;
    if (!target) return;
    if (capMenuOpen()) {
      const key = event.key;
      const focusCap = function (el) {
        if (el && typeof el.focus === "function") {
          try { el.focus(); } catch (_) { /* ignore */ }
        }
      };
      if (key === "Escape") {
        event.preventDefault();
        setCapMenu(false);
        if (els.capBtn) focusCap(els.capBtn);
        return;
      }
      const items = els.capMenu && typeof els.capMenu.querySelectorAll === "function"
        ? Array.prototype.slice.call(els.capMenu.querySelectorAll(".sarthi-cap-item"))
        : [];
      if (items.length && ["ArrowDown", "ArrowUp", "Home", "End"].includes(key)) {
        const current = items.indexOf(target);
        let next = current;
        if (key === "Home") next = 0;
        else if (key === "End") next = items.length - 1;
        else if (key === "ArrowDown") next = current < 0 ? 0 : (current + 1) % items.length;
        else if (key === "ArrowUp") next = current <= 0 ? items.length - 1 : current - 1;
        event.preventDefault();
        focusCap(items[next]);
        return;
      }
    }
    if (historyOpen && historyIsNarrow()) {
      if (event.key === "Escape") {
        event.preventDefault();
        setHistoryOpen(false, { focusToggle: true });
      } else if (event.key === "Tab") {
        const buttons = els.historyPanel.querySelectorAll("button:not([disabled])");
        const first = buttons[0];
        const last = buttons[buttons.length - 1];
        if (event.shiftKey ? target === first : target === last) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
      return;
    }
    if (target.id !== "sarthi-input") return;
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      handleComposerSubmit();
    }
  });

  if (els.attachBtn) {
    els.attachBtn.addEventListener("click", function () {
      if (els.file && typeof els.file.click === "function") els.file.click();
    });
  }
  if (els.stopBtn) {
    els.stopBtn.addEventListener("click", stopGeneration);
  }
  if (els.newBtn) {
    els.newBtn.addEventListener("click", newConversation);
  }

  if (doc && typeof doc.addEventListener === "function") {
    doc.addEventListener("click", function (event) {
      if (!capMenuOpen()) return;
      const target = event && event.target;
      if (!target) return;
      if (els.capBtn && (target === els.capBtn || (typeof els.capBtn.contains === "function" && els.capBtn.contains(target)))) return;
      if (els.capMenu && (target === els.capMenu || (typeof els.capMenu.contains === "function" && els.capMenu.contains(target)))) return;
      setCapMenu(false);
    });
    doc.addEventListener("keydown", function (event) {
      if (capMenuOpen() && event && event.key === "Escape") {
        setCapMenu(false);
        if (els.capBtn && typeof els.capBtn.focus === "function") {
          try { els.capBtn.focus(); } catch (_) { /* ignore */ }
        }
      }
    });
  }

  global.addEventListener("samajh:i18n", function () {
    renderAll();
  });

  global.addEventListener("samajh:user", function (event) {
    const detail = event && event.detail !== undefined ? event.detail : (global.SAMAJH_USER || null);
    const nextId = detail && detail.id !== undefined && detail.id !== null ? String(detail.id) : null;
    if (nextId !== state.ownerId) {
      clearWorkspace();
      state.ownerId = nextId;
      if (nextId !== null && state.historySupported) loadHistory();
    }
  });

  global.addEventListener("samajh:auth-invalidated", function () {
    clearWorkspace();
    state.ownerId = null;
  });

  global.addEventListener("samajh:account-deleted", function (event) {
    const detail = (event && event.detail) || {};
    const deletedId = detail.userId !== undefined && detail.userId !== null ? String(detail.userId) : null;
    if (deletedId !== null && state.ownerId !== null && deletedId !== state.ownerId) return;
    clearWorkspace();
    state.ownerId = null;
  });

  global.addEventListener("samajh:tab", function (event) {
    const detail = (event && event.detail) || {};
    if (detail.tab !== "dash") setCapMenu(false);
    if (detail.tab === "dash" && state.historySupported && !state.pending) loadHistory();
  });

  global.addEventListener("samajh:destination", function (event) {
    if (event.detail.view === "sarthi") return;
    setCapMenu(false);
    if (historyIsNarrow()) setHistoryOpen(false);
  });

  global.SAMAJH_DRAFT_SARTHI = function (question) {
    global.SAMAJH_OPEN_TAB("dash");
    if (!els.input) return;
    const existing = els.input.value.trim();
    els.input.value = existing ? els.input.value + "\n\n" + question : question;
    updateComposerState();
    els.input.scrollTop = els.input.scrollHeight;
  };

  /* ---------- boot ---------- */

  setHistoryOpen(historyOpen);
  renderAll();
  if (state.historySupported) loadHistory();
})(typeof window !== "undefined" ? window : globalThis);
