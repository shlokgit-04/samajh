/* SARTHI agent adapter + conversational workspace regression tests.
   Runs the real adapter/transport/workspace scripts in a VM with a small DOM
   mock so the approval, missing-information, privacy and adapter contracts
   are exercised without a browser or network. */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STATIC = path.join(ROOT, "static");

function loadAdapter() {
  const ctx = { window: {}, URL, URLSearchParams, TextDecoder, TextEncoder, AbortController, FormData, Blob, setTimeout, clearTimeout };
  ctx.window.window = ctx.window;
  ctx.window.setTimeout = setTimeout;
  ctx.window.clearTimeout = clearTimeout;
  ctx.window.URL = URL;
  ctx.window.URLSearchParams = URLSearchParams;
  ctx.window.AbortController = AbortController;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(STATIC, "sarthi-adapter.js"), "utf8"), ctx, { filename: "sarthi-adapter.js" });
  return ctx.window.SAMAJH_AGENT_ADAPTER;
}

const adapterApi = loadAdapter();

function makeElement(id, tag = "DIV") {
  const listeners = new Map();
  const classes = new Set();
  const attrs = {};
  return {
    id,
    tagName: tag,
    innerHTML: "",
    textContent: "",
    value: "",
    hidden: false,
    disabled: false,
    open: false,
    dataset: {},
    attrs,
    listeners,
    classList: {
      add(name) { classes.add(name); },
      remove(name) { classes.delete(name); },
      toggle(name, force) {
        const next = force === undefined ? !classes.has(name) : Boolean(force);
        if (next) classes.add(name); else classes.delete(name);
        return next;
      },
      contains(name) { return classes.has(name); },
    },
    setAttribute(name, value) { attrs[name] = String(value); },
    removeAttribute(name) { delete attrs[name]; },
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    click() { this.clicked = (this.clicked || 0) + 1; },
    focus() { this.focused = (this.focused || 0) + 1; },
    contains(node) { return node === this; },
    closest() { return null; },
    setSelectionRange() {},
    querySelector() { return null; },
    scrollTop: 0,
    scrollHeight: 0,
  };
}

function makeWorkspaceHarness({ search = "", transport = null, demo = false, user = { id: 1 }, narrow = false } = {}) {
  const elements = new Map();
  const ids = [
    "sarthi-workspace", "sarthi-engine-state", "sarthi-engine-note", "sarthi-history-list",
    "sarthi-new", "sarthi-messages", "sarthi-attachments", "sarthi-error", "sarthi-form",
    "sarthi-input", "sarthi-file", "sarthi-attach", "sarthi-send", "sarthi-stop",
    "sarthi-activity", "sarthi-task", "sarthi-activity-details", "sarthi-activity-count",
    "sarthi-history-toggle", "sarthi-history-panel", "sarthi-history-backdrop",
    "sarthi-cap-btn", "sarthi-cap-menu", "sarthi-cap-btn-label", "sarthi-cap-context",
    "sarthi-cap-context-name", "sarthi-cap-open-tool",
  ];
  for (const id of ids) elements.set(id, makeElement(id));
  const winListeners = new Map();
  const openedTabs = [];
  let dict = {};
  let lang = "en";

  let English = {};
  {
    const i18nCtx = { window: {} };
    i18nCtx.window.window = i18nCtx.window;
    i18nCtx.globalThis = i18nCtx;
    vm.createContext(i18nCtx);
    vm.runInContext(fs.readFileSync(path.join(STATIC, "i18n-en.js"), "utf8"), i18nCtx, { filename: "i18n-en.js" });
    English = i18nCtx.window.SAMAJH_I18N.en;
  }
  const windowObj = {
    location: { search: search || (demo ? "?sarthi_demo=1" : ""), hash: "", pathname: "/" },
    document: null,
    SAMAJH_USER: user,
    SAMAJH_T: (key) => dict[key] || English[key] || key,
    SAMAJH_GET_LANG: () => lang,
    SAMAJH_OPEN_TAB: (tab) => { openedTabs.push(tab); },
    matchMedia(query) {
      return {
        matches: Boolean(narrow) && /max-width/.test(String(query || "")),
        addEventListener() {},
        addListener() {},
      };
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener() {},
    setTimeout,
    clearTimeout,
    URL,
    URLSearchParams,
    AbortController,
    FormData,
    Blob,
    TextDecoder,
    TextEncoder,
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
  };
  windowObj.window = windowObj;
  if (transport) windowObj.SAMAJH_AGENT_TRANSPORT = transport;

  const document = {
    activeElement: null,
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, makeElement(id));
      return elements.get(id);
    },
    querySelector() { return null; },
  };
  windowObj.document = document;

  const ctx = {
    window: windowObj,
    document,
    setTimeout,
    clearTimeout,
    URL,
    URLSearchParams,
    AbortController,
    FormData,
    Blob,
    TextDecoder,
    TextEncoder,
    console,
  };
  windowObj.console = console;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(STATIC, "sarthi-adapter.js"), "utf8"), ctx, { filename: "sarthi-adapter.js" });
  if (demo) {
    vm.runInContext(fs.readFileSync(path.join(STATIC, "sarthi-demo-transport.js"), "utf8"), ctx, { filename: "sarthi-demo-transport.js" });
  }
  vm.runInContext(fs.readFileSync(path.join(STATIC, "sarthi-workspace.js"), "utf8"), ctx, { filename: "sarthi-workspace.js" });

  const el = (id) => document.getElementById(id);
  const fire = (type, event) => {
    for (const fn of el("sarthi-workspace").listeners.get(type) || []) fn(event);
  };
  const fireWindow = (type, detail) => {
    for (const fn of winListeners.get(type) || []) fn({ type, detail });
  };
  const clickWith = (attrs) => {
    const dataset = Object.assign({}, attrs);
    const selectors = Object.keys(attrs).map((key) => "data-" + key.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()));
    const node = { dataset };
    const target = {
      closest(selector) {
        const name = String(selector || "").replace(/^\[|\]$/g, "");
        return selectors.includes(name) ? node : null;
      },
    };
    fire("click", { target });
  };
  return {
    el, fire, fireWindow, clickWith, openedTabs,
    setDict(next) { dict = next; },
    setLang(next) { lang = next; },
    close() {},
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeMockTransport() {
  const calls = [];
  let streamCallbacks = null;
  let streamClosed = false;
  const transport = {
    async sendMessage(input) {
      calls.push(["send", input]);
      return {
        conversationId: input.conversationId || "conv-1",
        assistantMessageId: "assistant-1",
        taskId: "task-1",
        streaming: true,
      };
    },
    async getConversation(id) {
      calls.push(["getConversation", id]);
      return {
        id,
        title: "Loaded conversation",
        messages: [{ id: "m1", role: "user", text: "Loaded question" }],
        activities: [],
        approvals: [],
      };
    },
    streamEvents(conversationId, callbacks) {
      streamCallbacks = callbacks;
      streamClosed = false;
      return { close() { streamClosed = true; } };
    },
    async uploadDocument(file) {
      calls.push(["upload", file.name]);
      return { id: "up-1", name: file.name, mime: file.type, size: file.size, kind: "image" };
    },
    async submitApproval(input) {
      calls.push(["approval", input]);
      return {
        approvalId: input.approvalId,
        status: "submitted",
        message: "Engine received the decision.",
        result: {
          summary: "Engine result summary only",
          reference: "ENG-REF-42",
          status: "queued-by-engine",
          details: [{ label: "Desk", value: "Engine queue" }],
        },
      };
    },
    async getTaskStatus(input) {
      calls.push(["task", input]);
      return { taskId: input.taskId, status: "completed", label: "Task finished" };
    },
    async listConversations() {
      return { conversations: [{ id: "conv-0", title: "Older conversation" }] };
    },
  };
  return {
    transport,
    calls,
    emit(ev) { assert.ok(streamCallbacks, "stream should be open"); streamCallbacks.onEvent(ev); },
    closeStream() { if (streamCallbacks) streamCallbacks.onClose(); },
    wasClosed() { return streamClosed; },
    hasStream() { return Boolean(streamCallbacks); },
  };
}

/* ---------------- adapter contract ---------------- */

test("adapter defaults to an honest not_configured state with no invented endpoints", async () => {
  const adapter = adapterApi.createAdapter(null);
  assert.equal(adapter.isConfigured(), false);
  assert.equal(adapter.capabilities().connected, false);
  const expected = [
    ["sendMessage", [{ text: "hi" }]],
    ["getConversation", ["conv-1"]],
    ["uploadDocument", [{ name: "a.png", size: 10, type: "image/png" }]],
    ["submitApproval", [{ approvalId: "ap-1", decision: "approve" }]],
    ["getTaskStatus", [{ taskId: "task-1" }]],
  ];
  for (const [method, args] of expected) {
    await assert.rejects(() => adapter[method](...args), (err) => {
      assert.equal(err.code, "not_configured");
      assert.equal(err.retryable, false);
      return true;
    });
  }
  assert.equal(JSON.stringify(await adapter.listConversations()), JSON.stringify({ conversations: [], supported: false }));
  await assert.rejects(() => adapter.sendMessage({ text: "" }), (err) => err.code === "invalid_input");
  await assert.rejects(
    () => adapter.uploadDocument({ name: "big.pdf", size: 9 * 1024 * 1024, type: "application/pdf" }),
    (err) => err.code === "file_too_large",
  );
  await assert.rejects(
    () => adapter.uploadDocument({ name: "script.exe", size: 10, type: "application/octet-stream" }),
    (err) => err.code === "unsupported_file_type",
  );
});

test("adapter normalises event aliases, activities, approvals and task statuses", () => {
  const delta = adapterApi.normalizeEvent({ type: "message_delta", message_id: "m1", text: "Hello" });
  assert.equal(delta.type, "message.delta");
  assert.equal(delta.messageId, "m1");
  assert.equal(delta.delta, "Hello");

  const activity = adapterApi.normalizeEvent({
    event: "activity_updated",
    activity: { id: "a1", kind: "reading_documents", status: "in_progress", detail: "Reading" },
  });
  assert.equal(activity.type, "activity.updated");
  assert.equal(activity.activity.kind, "reading_documents");
  assert.equal(activity.activity.state, "running");

  const approval = adapterApi.normalizeEvent({
    type: "approval_requested",
    approval: {
      id: "ap1",
      title: "Review",
      fields: [
        { key: "name", label: "Name", value: "Asha", state: "confirmed" },
        { key: "ref", label: "Reference", value: "", state: "missing" },
        { key: "district", label: "District", value: "Pune", state: "uncertain", options: ["Pune", "Mumbai"] },
      ],
    },
  });
  assert.equal(approval.type, "approval.requested");
  assert.equal(approval.approval.id, "ap1");
  assert.equal(approval.approval.fields[1].required, true);
  assert.equal(approval.approval.fields[2].type, "select");
  assert.equal(approval.approval.fields[2].options.length, 2);

  assert.equal(adapterApi.normalizeEvent({ type: "complete" }).type, "done");
  assert.equal(adapterApi.normalizeEvent({ type: "unknown_event" }).type, "unknown");
  assert.equal(adapterApi.normalizeTask({ taskId: "t1", status: "done" }).status, "completed");
  assert.equal(adapterApi.normalizeTask({ taskId: "t1", status: "needs_input" }).status, "requires_input");
});

test("HTTP transport refuses missing endpoints and maps fetch errors honestly", async () => {
  const unconfigured = adapterApi.createHttpTransport({ endpoints: {} });
  await assert.rejects(() => unconfigured.sendMessage({ text: "hi" }), (err) => err.code === "not_configured");

  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url, init });
    if (String(url).includes("fail")) {
      return { ok: false, status: 503, text: async () => JSON.stringify({ error: "down" }) };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) };
  };
  const transport = adapterApi.createHttpTransport({
    baseUrl: "https://engine.example",
    fetchImpl,
    endpoints: {
      sendMessage: "/v1/turn",
      getConversation: "/v1/conversations/{conversationId}",
      getTaskStatus: "/v1/fail",
    },
  });
  const adapter = adapterApi.createAdapter(transport);
  await adapter.sendMessage({ conversationId: "c1", text: "hello", language: "hi" });
  assert.equal(requests[0].url, "https://engine.example/v1/turn");
  assert.equal(requests[0].init.method, "POST");
  assert.equal(JSON.parse(requests[0].init.body).text, "hello");

  await adapter.getConversation("c 2");
  assert.equal(requests[1].url, "https://engine.example/v1/conversations/c%202");

  await assert.rejects(() => adapter.getTaskStatus({ taskId: "t1" }), (err) => {
    assert.equal(err.code, "server");
    assert.equal(err.retryable, true);
    assert.equal(err.status, 503);
    return true;
  });
});

test("HTTP transport parses SSE events and closes cleanly", async () => {
  const encoder = new TextEncoder();
  const sse = "event: message.delta\ndata: {\"type\":\"message.delta\",\"messageId\":\"m1\",\"delta\":\"Hi\"}\n\n" +
    "data: {\"type\":\"done\",\"conversationId\":\"c1\"}\n\n";
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(sse));
      controller.close();
    },
  });
  const fetchImpl = async () => ({ ok: true, status: 200, body });
  const transport = adapterApi.createHttpTransport({
    fetchImpl,
    endpoints: { streamEvents: "/v1/stream?conversationId={conversationId}" },
  });
  const events = [];
  let closed = false;
  transport.streamEvents("c1", {
    onEvent: (ev) => events.push(ev),
    onClose: () => { closed = true; },
  });
  await sleep(30);
  assert.deepEqual(events.map((e) => e.type), ["message.delta", "done"]);
  assert.equal(events[0].delta, "Hi");
  assert.equal(closed, true);
});

/* ---------------- workspace: unconfigured default ---------------- */

test("workspace without an engine reports not connected and never fabricates an answer", async () => {
  const h = makeWorkspaceHarness();
  await sleep(10);
  assert.match(h.el("sarthi-engine-state").textContent, /not connected/i);
  assert.match(h.el("sarthi-messages").innerHTML, /What can SARTHI help you with today/);

  h.el("sarthi-input").value = "Please find my scholarship";
  h.fire("submit", { target: h.el("sarthi-form"), preventDefault() {} });
  await sleep(30);

  const errorHtml = h.el("sarthi-error").innerHTML;
  assert.match(errorHtml, /not connected/i, "error banner should explain the missing engine");
  const messagesHtml = h.el("sarthi-messages").innerHTML;
  assert.match(messagesHtml, /Please find my scholarship/, "user message is kept for retry");
  assert.match(messagesHtml, /Not sent/, "failed user message is marked");
  assert.doesNotMatch(messagesHtml, /sarthi-msg is-assistant/, "no assistant answer may be fabricated");
  assert.equal(h.el("sarthi-input").value, "Please find my scholarship", "typed text is restored");
  assert.equal(h.el("sarthi-error").hidden, false);
  assert.equal(h.el("sarthi-activity").innerHTML.includes("sarthi-activity-item"), false);
});

test("workspace preview mode is clearly labelled and marks sample content", async () => {
  const h = makeWorkspaceHarness({ demo: true });
  await sleep(10);
  assert.match(h.el("sarthi-engine-state").textContent, /Preview/i);
  assert.match(h.el("sarthi-engine-note").textContent, /sample/i);
  h.el("sarthi-input").value = "Help with a scholarship";
  h.fire("submit", { target: h.el("sarthi-form"), preventDefault() {} });
  await sleep(40);
  assert.match(h.el("sarthi-messages").innerHTML, /Sample/);
  h.clickWith({});
  // Clean up pending demo timers by simulating auth invalidation.
  h.fireWindow("samajh:auth-invalidated", {});
});

test("a pending preview turn cannot repopulate history after the account changes", async () => {
  const h = makeWorkspaceHarness({ demo: true, search: "?sarthi_demo=1" });
  h.fireWindow("samajh:user", { id: 1 });
  h.el("sarthi-input").value = "Disposable prior account draft";
  h.fire("submit", { target: h.el("sarthi-form"), preventDefault() {} });
  h.fireWindow("samajh:user", { id: 2 });
  await sleep(300);
  h.fireWindow("samajh:tab", { tab: "dash" });
  await sleep(20);
  assert.doesNotMatch(h.el("sarthi-history-list").innerHTML, /Disposable prior account draft/);
  assert.doesNotMatch(h.el("sarthi-messages").innerHTML, /Disposable prior account draft/);
});

/* ---------------- workspace: streaming, activity, approvals ---------------- */

test("workspace streams replies, shows activity, gates approval and displays only returned results", async () => {
  const mock = makeMockTransport();
  const h = makeWorkspaceHarness({ transport: mock.transport });
  await sleep(10);
  assert.match(h.el("sarthi-engine-state").textContent, /connected/i);
  assert.match(h.el("sarthi-history-list").innerHTML, /Older conversation/);

  h.el("sarthi-input").value = "Help me apply";
  h.fire("submit", { target: h.el("sarthi-form"), preventDefault() {} });
  await sleep(30);
  assert.equal(mock.calls[0][0], "send");
  assert.equal(mock.calls[0][1].text, "Help me apply");
  assert.equal(mock.calls[0][1].language, "en");

  mock.emit({ type: "activity.updated", activity: { id: "act-1", kind: "reading_documents", state: "running" } });
  mock.emit({ type: "message.delta", messageId: "assistant-1", delta: "Partial answer" });
  await sleep(20);
  assert.match(h.el("sarthi-messages").innerHTML, /Partial answer/);
  assert.match(h.el("sarthi-activity").innerHTML, /Reading documents/);

  mock.emit({
    type: "message.completed",
    message: {
      id: "assistant-1", role: "assistant", text: "Partial answer complete",
      blocks: [
        { type: "scheme_card", name: "Sample scheme", benefits: ["Benefit A"], sample: true },
        { type: "review_approval", id: "ap-1", sample: true },
      ],
      sample: true,
    },
  });
  mock.emit({
    type: "approval.requested",
    approval: {
      id: "ap-1",
      title: "Review application details",
      summary: "Check before continuing.",
      uses: [{ label: "Application", value: "Scholarship" }],
      consequences: "This would use the details above.",
      fields: [
        { key: "name", label: "Applicant name", value: "Asha", state: "confirmed", editable: true, required: true },
        { key: "ref", label: "Reference", value: "", state: "missing", editable: true, required: true },
      ],
    },
  });
  mock.emit({ type: "done", conversationId: "conv-1", taskId: "task-1" });
  await sleep(20);

  let html = h.el("sarthi-messages").innerHTML;
  assert.match(html, /Partial answer complete/);
  assert.match(html, /Sample scheme/);
  assert.match(html, /Review application details/);
  assert.match(html, /Applicant name/);
  assert.match(html, /Confirmed/);
  assert.match(html, /Missing/);
  assert.match(h.el("sarthi-task").innerHTML, /task-1/);

  // Approval cannot proceed without the explicit confirmation checkbox.
  h.clickWith({ approvalId: "ap-1", approvalDecision: "approve" });
  await sleep(10);
  assert.match(h.el("sarthi-messages").innerHTML, /Tick the confirmation box/);
  assert.equal(mock.calls.filter(([k]) => k === "approval").length, 0);

  // Confirmation tick + missing field validation before the transport is called.
  h.fire("change", { target: { dataset: { approvalConfirm: "ap-1" }, checked: true } });
  h.clickWith({ approvalId: "ap-1", approvalDecision: "approve" });
  await sleep(10);
  assert.match(h.el("sarthi-messages").innerHTML, /Fill in the highlighted fields/);
  assert.equal(mock.calls.filter(([k]) => k === "approval").length, 0);

  // Edit the missing field, approve, and show only what the transport returned.
  h.fire("input", { target: { dataset: { draftKey: "approval:ap-1:ref" }, value: "REF-99" } });
  h.clickWith({ approvalId: "ap-1", approvalDecision: "approve" });
  await sleep(30);
  const approvalCall = mock.calls.find(([k]) => k === "approval");
  assert.ok(approvalCall, "approval should be submitted after confirmation and valid fields");
  assert.equal(JSON.stringify(approvalCall[1]), JSON.stringify({
    conversationId: "conv-1",
    approvalId: "ap-1",
    decision: "approve",
    fields: { name: "Asha", ref: "REF-99" },
  }));
  html = h.el("sarthi-messages").innerHTML;
  assert.match(html, /Returned result/);
  assert.match(html, /ENG-REF-42/);
  assert.match(html, /Engine result summary only/);
  assert.match(html, /not a government confirmation/i);
  assert.doesNotMatch(html, /Approved by the government|Application approved successfully/i);
});

test("workspace validates and submits missing-information forms as structured responses", async () => {
  const mock = makeMockTransport();
  const h = makeWorkspaceHarness({ transport: mock.transport });
  await sleep(10);
  h.el("sarthi-input").value = "Scholarship";
  h.fire("submit", { target: h.el("sarthi-form"), preventDefault() {} });
  await sleep(30);
  mock.emit({
    type: "message.completed",
    message: {
      id: "assistant-1", role: "assistant", text: "Need a couple of details.",
      blocks: [{
        type: "missing_information",
        id: "mi-1",
        title: "Tell SARTHI about your studies",
        fields: [
          { key: "state", label: "State", type: "select", required: true, options: ["Maharashtra", "Karnataka"] },
          { key: "course", label: "Course", type: "text", required: true },
        ],
      }],
    },
  });
  mock.emit({ type: "done", conversationId: "conv-1" });
  await sleep(20);
  assert.match(h.el("sarthi-messages").innerHTML, /Tell SARTHI about your studies/);

  // Submit empty: required validation blocks sending.
  h.fire("submit", { target: { dataset: { missingForm: "mi-1" } }, preventDefault() {} });
  await sleep(10);
  assert.match(h.el("sarthi-messages").innerHTML, /This field is required/);
  assert.equal(mock.calls.filter(([k]) => k === "send").length, 1);

  h.fire("input", { target: { dataset: { draftKey: "missing:mi-1:state" }, value: "Maharashtra" } });
  h.fire("input", { target: { dataset: { draftKey: "missing:mi-1:course" }, value: "B.A." } });
  h.fire("submit", { target: { dataset: { missingForm: "mi-1" } }, preventDefault() {} });
  await sleep(30);
  const sends = mock.calls.filter(([k]) => k === "send");
  assert.equal(sends.length, 2);
  assert.equal(JSON.stringify(sends[1][1].structuredResponse), JSON.stringify({
    blockId: "mi-1",
    values: { state: "Maharashtra", course: "B.A." },
  }));
  assert.match(sends[1][1].text, /State: Maharashtra/);
  assert.match(h.el("sarthi-messages").innerHTML, /Details sent\. Waiting for the agent/);
});

test("workspace uploads attachments with size/type validation and clears drafts on i18n", async () => {
  const mock = makeMockTransport();
  const h = makeWorkspaceHarness({ transport: mock.transport });
  await sleep(10);

  h.fire("change", { target: { id: "sarthi-file", files: [{ name: "huge.pdf", size: 9 * 1024 * 1024, type: "application/pdf" }], value: "" } });
  await sleep(10);
  assert.match(h.el("sarthi-error").innerHTML, /larger than 8 MB/);

  h.fire("change", { target: { id: "sarthi-file", files: [{ name: "bad.exe", size: 100, type: "application/octet-stream" }], value: "" } });
  await sleep(10);
  assert.match(h.el("sarthi-error").innerHTML, /Only images and PDF/);

  h.fire("change", {
    target: {
      id: "sarthi-file",
      files: [{ name: "notice.png", size: 2048, type: "image/png" }],
      value: "",
    },
  });
  await sleep(20);
  assert.match(h.el("sarthi-attachments").innerHTML, /notice\.png/);
  assert.equal(mock.calls.filter(([k]) => k === "upload").length, 1);

  h.el("sarthi-input").value = "Explain this";
  h.fire("submit", { target: h.el("sarthi-form"), preventDefault() {} });
  await sleep(30);
  const send = mock.calls.find(([k]) => k === "send");
  assert.equal(JSON.stringify(send[1].attachments), JSON.stringify(["up-1"]));
});

test("workspace clears in-memory conversations on logout, account switch and auth invalidation", async () => {
  const mock = makeMockTransport();
  const h = makeWorkspaceHarness({ transport: mock.transport, user: { id: 7 } });
  await sleep(10);

  h.el("sarthi-input").value = "Private question one";
  h.fire("submit", { target: h.el("sarthi-form"), preventDefault() {} });
  await sleep(30);
  mock.emit({ type: "message.delta", messageId: "assistant-1", delta: "Private answer" });
  await sleep(20);
  h.fire("input", { target: { dataset: { draftKey: "missing:x:y" }, value: "secret draft" } });

  h.fireWindow("samajh:user", null);
  assert.equal(h.el("sarthi-input").value, "");
  assert.doesNotMatch(h.el("sarthi-messages").innerHTML, /Private question|Private answer/);
  assert.match(h.el("sarthi-messages").innerHTML, /What can SARTHI help you with today/);
  assert.match(h.el("sarthi-activity").innerHTML, /Activity appears here/);

  // Sign in as another account and create content, then invalidate.
  h.fireWindow("samajh:user", { id: 8 });
  await sleep(10);
  h.el("sarthi-input").value = "Second account question";
  h.fire("submit", { target: h.el("sarthi-form"), preventDefault() {} });
  await sleep(30);
  h.fireWindow("samajh:auth-invalidated", {});
  assert.equal(h.el("sarthi-input").value, "");
  assert.doesNotMatch(h.el("sarthi-messages").innerHTML, /Second account question/);
});

test("workspace re-renders dynamic strings for all languages through the i18n event", async () => {
  const mock = makeMockTransport();
  const h = makeWorkspaceHarness({ transport: mock.transport });
  const ta = {
    "sarthi.engine.connected": "ஏஜென்ட் இயந்திரம் இணைக்கப்பட்டுள்ளது",
    "sarthi.chat.emptyTitle": "இன்று சாரதி உங்களுக்கு எப்படி உதவ முடியும்?",
    "sarthi.chat.suggestedTitle": "பரிந்துரைக்கப்பட்ட பணிகள்",
    "sarthi.task.scholarship.title": "கல்வி உதவித்தொகை தேடல்",
    "sarthi.history.untitled": "தலைப்பில்லா உரையாடல்",
  };
  await sleep(10);
  h.setLang("ta");
  h.setDict(ta);
  h.fireWindow("samajh:i18n", { lang: "ta" });
  assert.equal(h.el("sarthi-engine-state").textContent, ta["sarthi.engine.connected"]);
  assert.match(h.el("sarthi-messages").innerHTML, /கல்வி உதவித்தொகை தேடல்/);
});

test("workspace shows a retryable error without fabricating an answer and retries on request", async () => {
  const mock = makeMockTransport();
  let attempts = 0;
  const originalSend = mock.transport.sendMessage;
  mock.transport.sendMessage = async function (input) {
    attempts += 1;
    if (attempts === 1) {
      const err = new Error("offline");
      err.code = "network";
      err.retryable = true;
      throw err;
    }
    return originalSend.call(this, input);
  };
  const h = makeWorkspaceHarness({ transport: mock.transport });
  await sleep(10);

  h.el("sarthi-input").value = "Retry this question";
  h.fire("submit", { target: h.el("sarthi-form"), preventDefault() {} });
  await sleep(30);
  assert.equal(attempts, 1);
  assert.match(h.el("sarthi-error").innerHTML, /could not be reached/i);
  assert.match(h.el("sarthi-error").innerHTML, /data-retry="1"/);
  assert.doesNotMatch(h.el("sarthi-messages").innerHTML, /sarthi-msg is-assistant/);
  assert.match(h.el("sarthi-messages").innerHTML, /Not sent/);
  assert.equal(h.el("sarthi-input").value, "Retry this question");

  h.clickWith({ retry: "1" });
  await sleep(40);
  assert.equal(attempts, 2);
  assert.equal(h.el("sarthi-error").hidden, true);
  const messages = h.el("sarthi-messages").innerHTML;
  assert.equal((messages.match(/Retry this question/g) || []).length, 1, "retry replaces the failed user message instead of duplicating it");
  assert.match(messages, /sarthi-msg is-assistant/);
  assert.doesNotMatch(messages, /Not sent/);
  assert.ok(mock.hasStream(), "a successful retry opens the event stream");

  mock.emit({ type: "message.delta", messageId: "assistant-1", delta: "Recovered answer" });
  mock.emit({ type: "done", conversationId: "conv-1" });
  await sleep(20);
  assert.match(h.el("sarthi-messages").innerHTML, /Recovered answer/);
});

test("workspace stop closes the stream and keeps only the partial answer", async () => {
  const mock = makeMockTransport();
  const h = makeWorkspaceHarness({ transport: mock.transport });
  await sleep(10);
  h.el("sarthi-input").value = "Stop this answer";
  h.fire("submit", { target: h.el("sarthi-form"), preventDefault() {} });
  await sleep(30);
  mock.emit({ type: "message.delta", messageId: "assistant-1", delta: "Partial text" });
  await sleep(20);
  assert.match(h.el("sarthi-messages").innerHTML, /Partial text/);

  const stopListeners = h.el("sarthi-stop").listeners.get("click") || [];
  assert.ok(stopListeners.length, "stop button should be wired");
  stopListeners.forEach((fn) => fn({ target: h.el("sarthi-stop") }));
  await sleep(20);
  assert.equal(mock.wasClosed(), true);
  assert.equal(h.el("sarthi-stop").hidden, true);
  assert.match(h.el("sarthi-messages").innerHTML, /Partial text/);
  assert.doesNotMatch(h.el("sarthi-messages").innerHTML, /Stopped before the answer finished/);
  mock.emit({ type: "message.delta", messageId: "assistant-1", delta: "Late ignored text" });
  await sleep(20);
  assert.doesNotMatch(h.el("sarthi-messages").innerHTML, /Late ignored text/);
});

test("workspace loads a conversation and does not allow re-approving an already-submitted approval", async () => {
  const mock = makeMockTransport();
  mock.transport.getConversation = async function (id) {
    return {
      id,
      title: "Submitted conversation",
      messages: [{
        id: "m-old", role: "assistant", text: "Earlier approval",
        blocks: [{ type: "review_approval", id: "old-ap" }],
      }],
      activities: [{ id: "a-old", kind: "awaiting_approval", state: "completed" }],
      approvals: [{
        id: "old-ap", title: "Old approval", status: "submitted",
        fields: [{ key: "name", label: "Applicant name", value: "Asha", state: "confirmed", editable: true, required: true }],
      }],
    };
  };
  const h = makeWorkspaceHarness({ transport: mock.transport });
  await sleep(10);
  h.clickWith({ convId: "conv-0" });
  await sleep(40);
  const html = h.el("sarthi-messages").innerHTML;
  assert.match(html, /Earlier approval/);
  assert.match(html, /Old approval/);
  assert.match(html, /Received by the engine/);
  assert.match(html, /Applicant name/);
  assert.doesNotMatch(html, /data-approval-decision="approve"/, "already submitted approvals must not be actionable");
  assert.match(h.el("sarthi-activity").innerHTML, /Waiting for your approval/);
});


/* ---------------- workspace: collapsible sidebar + contextual activity ---------------- */

test("workspace conversation sidebar collapses and expands on desktop and as a drawer on narrow screens", async () => {
  const desktop = makeWorkspaceHarness({ transport: makeMockTransport().transport });
  await sleep(10);
  assert.equal(desktop.el("sarthi-history-panel").hidden, false, "history starts open on desktop");
  assert.equal(desktop.el("sarthi-history-toggle").attrs["aria-expanded"], "true");
  assert.equal(desktop.el("sarthi-workspace").classList.contains("is-history-collapsed"), false);

  const toggle = desktop.el("sarthi-history-toggle");
  desktop.fire("click", { target: toggle });
  assert.equal(desktop.el("sarthi-history-panel").hidden, true);
  assert.equal(desktop.el("sarthi-history-toggle").attrs["aria-expanded"], "false");
  assert.equal(desktop.el("sarthi-workspace").classList.contains("is-history-collapsed"), true);

  desktop.fire("click", { target: toggle });
  assert.equal(desktop.el("sarthi-history-panel").hidden, false);
  assert.equal(desktop.el("sarthi-history-toggle").attrs["aria-expanded"], "true");
  assert.equal(desktop.el("sarthi-workspace").classList.contains("is-history-collapsed"), false);

  const mobile = makeWorkspaceHarness({ transport: makeMockTransport().transport, narrow: true });
  await sleep(10);
  assert.equal(mobile.el("sarthi-history-panel").hidden, true, "drawer starts closed on narrow screens");
  assert.equal(mobile.el("sarthi-history-toggle").attrs["aria-expanded"], "false");
  mobile.fire("click", { target: mobile.el("sarthi-history-toggle") });
  assert.equal(mobile.el("sarthi-history-panel").hidden, false);
  assert.equal(mobile.el("sarthi-history-toggle").attrs["aria-expanded"], "true");
  assert.equal(mobile.el("sarthi-history-backdrop").hidden, false);

  let prevented = false;
  mobile.fire("keydown", {
    key: "Escape",
    target: mobile.el("sarthi-history-panel"),
    preventDefault() { prevented = true; },
  });
  assert.equal(prevented, true);
  assert.equal(mobile.el("sarthi-history-panel").hidden, true);
  assert.equal(mobile.el("sarthi-history-backdrop").hidden, true);
  assert.equal(mobile.el("sarthi-history-toggle").attrs["aria-expanded"], "false");
  assert.ok(mobile.el("sarthi-history-toggle").focused >= 1, "focus returns to the toggle");
});

test("workspace activity stays inline, auto-expands while working, shows a count and resets on new conversation", async () => {
  const mock = makeMockTransport();
  const h = makeWorkspaceHarness({ transport: mock.transport });
  await sleep(10);
  assert.equal(h.el("sarthi-activity-details").open, false);
  assert.equal(h.el("sarthi-activity-count").hidden, true);

  h.el("sarthi-input").value = "Check my scholarship";
  h.fire("submit", { target: h.el("sarthi-form"), preventDefault() {} });
  await sleep(20);
  mock.emit({ type: "activity.updated", activity: { id: "act-1", kind: "reading_documents", state: "running" } });
  await sleep(10);
  assert.equal(h.el("sarthi-activity-details").open, true, "active work opens the inline activity panel");
  assert.equal(h.el("sarthi-activity-count").hidden, false);
  assert.equal(h.el("sarthi-activity-count").textContent, "1");

  h.el("sarthi-new").listeners.get("click")[0]();
  assert.equal(h.el("sarthi-activity-details").open, false);
  assert.equal(h.el("sarthi-activity-count").hidden, true);
  assert.match(h.el("sarthi-history-list").innerHTML, /Older conversation/, "history is preserved when supported");
  assert.equal(h.el("sarthi-messages").innerHTML.includes("Check my scholarship"), false, "new conversation clears context");
});

test("composer microphone and attachment controls are icon-only with accessible localized labels", () => {
  const html = fs.readFileSync(path.join(STATIC, "index.html"), "utf8");
  const mic = html.match(/<button[^>]*id="sarthi-mic"[^>]*>([\s\S]*?)<\/button>/);
  assert.ok(mic, "microphone button exists");
  assert.match(mic[0], /data-i18n-aria-label="sarthi.voice.buttonAria"/);
  assert.match(mic[0], /data-i18n-title="sarthi.voice.button"/);
  assert.doesNotMatch(mic[1], />[^<]*[A-Za-z]{3,}/, "microphone button has no visible text label");
  assert.match(mic[1], /<svg/);

  const attach = html.match(/<button[^>]*id="sarthi-attach"[^>]*>([\s\S]*?)<\/button>/);
  assert.ok(attach, "attachment button exists");
  assert.match(attach[0], /data-i18n-aria-label="sarthi.chat.attach"/);
  assert.doesNotMatch(attach[1], />[^<]*[A-Za-z]{3,}/, "attachment button has no visible text label");
  assert.match(attach[1], /<svg/);
});

/* ---------------- voice input ---------------- */

test("voice input uses ten language mappings and writes an editable transcript without sending", () => {
  const locales = {
    en: "en-IN", hi: "hi-IN", mr: "mr-IN", ta: "ta-IN", te: "te-IN",
    bn: "bn-IN", gu: "gu-IN", kn: "kn-IN", ml: "ml-IN", pa: "pa-IN",
  };
  const voiceSource = fs.readFileSync(path.join(STATIC, "sarthi-voice.js"), "utf8");
  for (const [lang, expectedLocale] of Object.entries(locales)) {
    const elements = {};
    for (const id of ["sarthi-mic", "sarthi-voice-status", "sarthi-input"]) {
      const listeners = new Map();
      elements[id] = {
        id,
        value: "",
        textContent: "",
        hidden: false,
        dataset: {},
        attrs: {},
        listeners,
        events: [],
        classList: { toggle() {}, add() {}, remove() {} },
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, []);
          listeners.get(type).push(fn);
        },
        dispatchEvent(event) { this.events.push(event); return true; },
        setAttribute(name, value) { this.attrs[name] = String(value); },
        getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; },
        focus() {},
      };
    }
    elements["sarthi-voice-status"].hidden = true;
    const instances = [];
    class FakeRecognition {
      constructor() { instances.push(this); this.started = false; }
      start() { this.started = true; if (this.onstart) this.onstart(); }
      stop() { if (this.onend) this.onend(); }
      abort() { if (this.onend) this.onend(); }
    }
    const docListeners = new Map();
    const document = {
      getElementById(id) { return elements[id] || null; },
      addEventListener(type, fn) {
        if (!docListeners.has(type)) docListeners.set(type, []);
        docListeners.get(type).push(fn);
      },
    };
    const windowObj = {
      document,
      SAMAJH_GET_LANG: () => lang,
      SAMAJH_T: (key) => key,
      addEventListener() {},
    };
    windowObj.Windows = undefined;
    windowObj.window = windowObj;
    windowObj.SpeechRecognition = FakeRecognition;
    const ctx = { window: windowObj, document, globalThis: windowObj };
    vm.createContext(ctx);
    vm.runInContext(voiceSource, ctx);

    const mic = elements["sarthi-mic"];
    const input = elements["sarthi-input"];
    const status = elements["sarthi-voice-status"];
    assert.equal(mic.textContent, "", "voice button remains icon-only");
    mic.listeners.get("click")[0]({ preventDefault() {} });
    assert.equal(instances.length, 1);
    assert.equal(instances[0].lang, expectedLocale, `${lang} locale mapping`);
    assert.equal(instances[0].started, true);
    assert.equal(mic.attrs["aria-pressed"], "true");

    const results = [{ transcript: "draft words", isFinal: true }];
    results[0][0] = { transcript: "draft words" };
    results.item = (i) => results[i];
    results.length = 1;
    instances[0].onresult({ resultIndex: 0, results });
    assert.equal(input.value, "draft words", `${lang} transcript lands in message box`);
    // The person can keep editing the transcript; finishing never clears or sends it.
    input.value = "draft words, edited by hand";
    instances[0].onend();
    assert.equal(input.value, "draft words, edited by hand");
    assert.equal(status.textContent, "sarthi.voice.transcript");
    assert.equal(mic.textContent, "", "voice button still has no visible text");
    assert.equal(input.events.filter((e) => e.type === "submit").length, 0, "transcript is never auto-submitted");
  }
});
