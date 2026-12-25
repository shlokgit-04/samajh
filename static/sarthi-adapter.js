/* Samajh — SARTHI agent integration adapter
 *
 * This file is deliberately isolated from the rest of the frontend. It defines
 * the proposed frontend interface to the separately developed SARTHI engine and
 * makes NO assumptions about backend routes. By default no transport is
 * configured, so every call fails honestly with code "not_configured" instead
 * of calling an invented endpoint or faking a result.
 *
 * Proposed interface (see docs/SARTHI_AGENT_INTEGRATION.md):
 *   sendMessage(input, options)
 *   getConversation(conversationId, options)
 *   streamEvents(conversationId, handlers, options)
 *   uploadDocument(file, options)
 *   submitApproval(input, options)
 *   getTaskStatus(input, options)
 * Optional helpers:
 *   listConversations(options)
 *
 * Integrators can either:
 *   1. set window.SAMAJH_AGENT_TRANSPORT to an object implementing the methods
 *      before sarthi-workspace.js runs, or
 *   2. call SAMAJH_AGENT_ADAPTER.createHttpTransport({ endpoints: {...} })
 *      with endpoint URLs agreed with the engine team (no defaults exist).
 */
(function (global) {
  "use strict";

  const INTERFACE_VERSION = "2026-12-draft";
  const ACTIVITY_KINDS = Object.freeze([
    "understanding",
    "planning",
    "selecting_capabilities",
    "requesting_information",
    "reading_documents",
    "finding_schemes",
    "preparing_forms",
    "reviewing_application",
    "awaiting_approval",
    "completed",
    "failed",
    "unknown",
  ]);
  const ACTIVITY_STATES = Object.freeze([
    "pending",
    "running",
    "completed",
    "requires_input",
    "failed",
  ]);
  const TASK_STATUSES = Object.freeze([
    "pending",
    "running",
    "completed",
    "requires_input",
    "failed",
  ]);
  const APPROVAL_STATUSES = Object.freeze([
    "submitted",
    "rejected",
    "pending",
    "requires_input",
    "failed",
  ]);
  const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
  const MAX_ATTACHMENTS = 4;
  const MAX_MESSAGE_LENGTH = 8000;

  class AgentAdapterError extends Error {
    constructor(code, message, extra) {
      const info = extra && typeof extra === "object" ? extra : {};
      super(message || code || "Agent adapter error");
      this.name = "AgentAdapterError";
      this.code = String(code || "error");
      this.retryable = Boolean(info.retryable);
      this.status = info.status;
    }
  }

  function toError(err, fallbackCode) {
    if (err instanceof AgentAdapterError) return err;
    if (err && (err.name === "AbortError" || err.code === 20)) {
      return new AgentAdapterError("aborted", "The request was cancelled.", { retryable: false });
    }
    if (err && typeof err === "object" && typeof err.code === "string") {
      const status = typeof err.status === "number" ? err.status : undefined;
      return new AgentAdapterError(err.code, err.message || fallbackCode || "Agent request failed", {
        retryable: Boolean(err.retryable) || status === 429 || (typeof status === "number" && status >= 500),
        status,
      });
    }
    if (err && err.name === "TypeError") {
      return new AgentAdapterError("network", "The agent service could not be reached.", { retryable: true });
    }
    return new AgentAdapterError(fallbackCode || "error", (err && err.message) || "Agent request failed", {
      retryable: false,
    });
  }

  function str(value, max) {
    const out = value === undefined || value === null ? "" : String(value);
    return typeof max === "number" ? out.slice(0, max) : out;
  }

  function inferKind(mime, name) {
    const type = str(mime).toLowerCase();
    const filename = str(name).toLowerCase();
    if (type === "application/pdf" || filename.endsWith(".pdf")) return "pdf";
    if (type.startsWith("image/") || /\.(jpe?g|png|webp|gif)$/.test(filename)) return "image";
    return "file";
  }

  function normalizeAttachment(raw) {
    const item = raw && typeof raw === "object" ? raw : {};
    const mime = str(item.mime || item.type, 120);
    const name = str(item.name || item.filename, 240);
    const sizeNum = Number(item.size);
    return {
      id: str(item.id || item.documentId || item.document_id, 200),
      name,
      mime,
      size: Number.isFinite(sizeNum) && sizeNum > 0 ? Math.round(sizeNum) : 0,
      kind: str(item.kind, 24) || inferKind(mime, name),
      status: str(item.status, 32) || "uploaded",
      previewUrl: str(item.previewUrl || item.preview_url, 2000),
    };
  }

  function normalizeApprovalField(raw, index) {
    const item = raw && typeof raw === "object" ? raw : {};
    const rawState = str(item.state || item.status, 32).toLowerCase();
    const state = ["confirmed", "missing", "uncertain"].includes(rawState) ? rawState : "";
    const rawOptions = Array.isArray(item.options) ? item.options : [];
    const options = rawOptions.map((opt) => {
      if (opt && typeof opt === "object") {
        return { value: str(opt.value, 500), label: str(opt.label || opt.value, 300) };
      }
      return { value: str(opt, 500), label: str(opt, 300) };
    }).slice(0, 200);
    const rawValue = item.value;
    const value = rawValue === undefined || rawValue === null ? "" : str(rawValue, 2000);
    return {
      key: str(item.key || item.id || item.name, 120) || "field_" + index,
      label: str(item.label || item.name || item.key, 300),
      value,
      state,
      editable: item.editable !== false && item.readonly !== true,
      required: Boolean(item.required) || state === "missing",
      type: str(item.type || (options.length ? "select" : "text"), 32),
      options,
      hint: str(item.hint, 500),
    };
  }

  function normalizeApproval(raw) {
    const item = raw && typeof raw === "object" ? raw : {};
    const rawUses = Array.isArray(item.uses) ? item.uses : [];
    const uses = rawUses.map((use) => {
      if (use && typeof use === "object") {
        return { label: str(use.label || use.name, 300), value: str(use.value, 1000) };
      }
      return { label: "", value: str(use, 1000) };
    }).filter((use) => use.label || use.value).slice(0, 100);
    const rawFields = Array.isArray(item.fields) ? item.fields : [];
    const fields = rawFields.map((field, index) => normalizeApprovalField(field, index)).slice(0, 100);
    const rawStatus = str(item.status, 32).toLowerCase();
    return {
      id: str(item.id || item.approvalId || item.approval_id, 200),
      title: str(item.title, 300),
      summary: str(item.summary || item.description, 2000),
      actionLabel: str(item.actionLabel || item.action_label, 200),
      fields,
      uses,
      consequences: str(item.consequences || item.consequence, 2000),
      expiresAt: str(item.expiresAt || item.expires_at, 80),
      status: APPROVAL_STATUSES.includes(rawStatus) ? rawStatus : "",
      sample: Boolean(item.sample),
    };
  }

  function normalizeActivity(raw, fallbackId) {
    const item = raw && typeof raw === "object" ? raw : {};
    let kind = str(item.kind || item.activityKind || item.activity_kind || item.type, 60).toLowerCase();
    if (kind === "activity" || kind === "activity.updated") kind = "unknown";
    if (!ACTIVITY_KINDS.includes(kind)) kind = "unknown";
    let state = str(item.state || item.status, 40).toLowerCase();
    const stateAliases = {
      "in_progress": "running",
      "in-progress": "running",
      "started": "running",
      "done": "completed",
      "success": "completed",
      "complete": "completed",
      "needs_input": "requires_input",
      "needs-input": "requires_input",
      "awaiting_input": "requires_input",
      "awaiting_approval": "requires_input",
      "error": "failed",
    };
    if (stateAliases[state]) state = stateAliases[state];
    if (!ACTIVITY_STATES.includes(state)) state = "pending";
    return {
      id: str(item.id || item.activityId || item.activity_id || fallbackId, 200),
      kind,
      state,
      label: str(item.label || item.title, 400),
      detail: str(item.detail || item.description, 1000),
      startedAt: str(item.startedAt || item.started_at, 80),
      completedAt: str(item.completedAt || item.completed_at, 80),
    };
  }

  function normalizeTask(raw) {
    const item = raw && typeof raw === "object" ? raw : {};
    let status = str(item.status || item.state, 40).toLowerCase();
    if (status === "in_progress" || status === "started") status = "running";
    if (status === "done" || status === "success") status = "completed";
    if (status === "needs_input") status = "requires_input";
    if (!TASK_STATUSES.includes(status)) status = "pending";
    const result = item.result && typeof item.result === "object" ? item.result : null;
    return {
      taskId: str(item.taskId || item.task_id || item.id, 200),
      status,
      label: str(item.label || item.title, 300),
      detail: str(item.detail, 1000),
      updatedAt: str(item.updatedAt || item.updated_at, 80),
      result,
    };
  }

  function normalizeMessage(raw) {
    const item = raw && typeof raw === "object" ? raw : {};
    const role = ["user", "assistant", "system"].includes(item.role) ? item.role : "assistant";
    const rawBlocks = Array.isArray(item.blocks) ? item.blocks : [];
    const blocks = rawBlocks
      .filter((block) => block && typeof block === "object" && typeof block.type === "string")
      .map((block) => Object.assign({}, block));
    const rawAttachments = Array.isArray(item.attachments) ? item.attachments : [];
    const rawStatus = str(item.status, 32).toLowerCase();
    const status = rawStatus === "streaming" ? "streaming" : (rawStatus === "failed" ? "failed" : "complete");
    return {
      id: str(item.id || item.messageId || item.message_id, 200),
      role,
      text: str(item.text !== undefined ? item.text : item.content, MAX_MESSAGE_LENGTH),
      blocks,
      attachments: rawAttachments.map(normalizeAttachment).slice(0, MAX_ATTACHMENTS),
      createdAt: str(item.createdAt || item.created_at, 80),
      status,
      sample: Boolean(item.sample),
    };
  }

  function normalizeErrorPayload(raw) {
    const item = raw && typeof raw === "object" ? raw : { message: str(raw) };
    return {
      code: str(item.code || "error", 60),
      message: str(item.message || item.detail || "Agent request failed", 1000),
      retryable: Boolean(item.retryable),
      status: typeof item.status === "number" ? item.status : undefined,
    };
  }

  function normalizeEvent(raw) {
    if (!raw || typeof raw !== "object") return { type: "unknown" };
    let type = str(raw.type || raw.event, 80);
    const aliases = {
      "activity": "activity.updated",
      "activity_updated": "activity.updated",
      "activity.updated": "activity.updated",
      "message_start": "message.started",
      "message.started": "message.started",
      "message_delta": "message.delta",
      "message.delta": "message.delta",
      "message_complete": "message.completed",
      "message.completed": "message.completed",
      "message_failed": "message.failed",
      "message.failed": "message.failed",
      "approval": "approval.requested",
      "approval_requested": "approval.requested",
      "approval.requested": "approval.requested",
      "task": "task.updated",
      "task_updated": "task.updated",
      "task.updated": "task.updated",
      "done": "done",
      "complete": "done",
      "completed": "done",
      "error": "error",
      "heartbeat": "heartbeat",
    };
    type = aliases[type] || type;
    switch (type) {
      case "activity.updated":
        return { type, activity: normalizeActivity(raw.activity || raw) };
      case "message.started":
        return {
          type,
          messageId: str(raw.messageId || raw.message_id || raw.id, 200),
          role: raw.role === "user" ? "user" : "assistant",
          sample: Boolean(raw.sample),
        };
      case "message.delta":
        return {
          type,
          messageId: str(raw.messageId || raw.message_id || raw.id, 200),
          delta: str(raw.delta !== undefined ? raw.delta : raw.text, 4000),
        };
      case "message.completed": {
        const source = raw.message && typeof raw.message === "object" ? raw.message : raw;
        const message = normalizeMessage(source);
        if (raw.messageId && !message.id) message.id = str(raw.messageId, 200);
        return { type, message };
      }
      case "message.failed": {
        const message = normalizeMessage(raw.message && typeof raw.message === "object" ? raw.message : raw);
        return { type, message, error: normalizeErrorPayload(raw.error || raw) };
      }
      case "approval.requested":
        return { type, approval: normalizeApproval(raw.approval || raw) };
      case "task.updated":
        return { type, task: normalizeTask(raw.task || raw) };
      case "error":
        return { type, error: normalizeErrorPayload(raw.error || raw) };
      case "heartbeat":
        return { type };
      case "done":
        return {
          type,
          conversationId: str(raw.conversationId || raw.conversation_id, 200),
          taskId: str(raw.taskId || raw.task_id, 200),
        };
      default:
        return { type: "unknown", rawType: type };
    }
  }

  function capabilitiesOf(transport) {
    const tx = transport || null;
    return {
      connected: Boolean(tx),
      sendMessage: Boolean(tx && typeof tx.sendMessage === "function"),
      getConversation: Boolean(tx && typeof tx.getConversation === "function"),
      streamEvents: Boolean(tx && typeof tx.streamEvents === "function"),
      uploadDocument: Boolean(tx && typeof tx.uploadDocument === "function"),
      submitApproval: Boolean(tx && typeof tx.submitApproval === "function"),
      getTaskStatus: Boolean(tx && typeof tx.getTaskStatus === "function"),
      listConversations: Boolean(tx && typeof tx.listConversations === "function"),
    };
  }

  function createAdapter(transport) {
    const tx = transport || null;

    function require(method) {
      if (!tx) {
        throw new AgentAdapterError(
          "not_configured",
          "The SARTHI agent engine is not connected yet.",
          { retryable: false }
        );
      }
      if (typeof tx[method] !== "function") {
        throw new AgentAdapterError(
          "not_supported",
          "This SARTHI transport does not support " + method + ".",
          { retryable: false }
        );
      }
    }

    async function call(method, args, options, fallbackCode) {
      require(method);
      try {
        return await tx[method].apply(tx, args);
      } catch (err) {
        throw toError(err, fallbackCode);
      }
    }

    async function sendMessage(input, options) {
      const opts = options || {};
      const raw = input && typeof input === "object" ? input : {};
      const text = str(raw.text, MAX_MESSAGE_LENGTH).trim();
      const attachments = Array.isArray(raw.attachments)
        ? raw.attachments.map((id) => str(id, 200)).filter(Boolean).slice(0, MAX_ATTACHMENTS)
        : [];
      if (!text && !attachments.length) {
        throw new AgentAdapterError("invalid_input", "A message or attachment is required.", { retryable: false });
      }
      if (!tx) {
        throw new AgentAdapterError(
          "not_configured",
          "The SARTHI agent engine is not connected yet.",
          { retryable: false }
        );
      }
      const payload = {
        conversationId: raw.conversationId ? str(raw.conversationId, 200) : null,
        text,
        attachments,
        language: str(raw.language || "en", 10),
      };
      if (raw.structuredResponse && typeof raw.structuredResponse === "object") {
        payload.structuredResponse = raw.structuredResponse;
      }
      if (raw.context && typeof raw.context === "object") payload.context = raw.context;
      const res = await call("sendMessage", [payload, { signal: opts.signal }], opts, "send_failed");
      if (!res || typeof res !== "object") {
        throw new AgentAdapterError("invalid_response", "The agent returned an unreadable send response.", { retryable: true });
      }
      const conversationId = str(res.conversationId || res.conversation_id || payload.conversationId, 200);
      const assistantMessage = res.assistantMessage || res.assistant_message
        ? normalizeMessage(res.assistantMessage || res.assistant_message)
        : null;
      const streaming = res.streaming === false ? false : true;
      if (!conversationId && (streaming || !assistantMessage)) {
        throw new AgentAdapterError("invalid_response", "The agent did not return a conversation id.", { retryable: true });
      }
      return {
        conversationId,
        userMessage: res.userMessage || res.user_message ? normalizeMessage(res.userMessage || res.user_message) : null,
        assistantMessageId: str(res.assistantMessageId || res.assistant_message_id || (assistantMessage && assistantMessage.id), 200),
        assistantMessage,
        taskId: str(res.taskId || res.task_id, 200) || null,
        streaming,
      };
    }

    async function getConversation(conversationId, options) {
      const id = str(conversationId, 200);
      if (!id) throw new AgentAdapterError("invalid_input", "A conversation id is required.", { retryable: false });
      const opts = options || {};
      const res = await call("getConversation", [id, { signal: opts.signal }], opts, "conversation_failed");
      if (!res || typeof res !== "object") {
        throw new AgentAdapterError("invalid_response", "The agent returned an unreadable conversation.", { retryable: true });
      }
      const source = res.conversation && typeof res.conversation === "object" ? res.conversation : res;
      const messages = (Array.isArray(source.messages) ? source.messages : []).map(normalizeMessage);
      const activities = (Array.isArray(source.activities) ? source.activities : []).map((a, i) => normalizeActivity(a, "activity-" + i));
      const approvals = (Array.isArray(source.approvals) ? source.approvals : []).map(normalizeApproval);
      return {
        id: str(source.id || source.conversationId || id, 200),
        title: str(source.title, 200),
        messages,
        activities,
        approvals,
        createdAt: str(source.createdAt || source.created_at, 80),
        updatedAt: str(source.updatedAt || source.updated_at, 80),
      };
    }

    async function listConversations(options) {
      if (!tx) {
        return { conversations: [], supported: false };
      }
      if (typeof tx.listConversations !== "function") {
        return { conversations: [], supported: false };
      }
      const opts = options || {};
      const res = await call("listConversations", [{ signal: opts.signal }], opts, "conversation_list_failed");
      const list = Array.isArray(res) ? res : (res && Array.isArray(res.conversations) ? res.conversations : []);
      return {
        supported: true,
        conversations: list.map((item) => {
          const c = item && typeof item === "object" ? item : {};
          return {
            id: str(c.id || c.conversationId || c.conversation_id, 200),
            title: str(c.title, 200),
            updatedAt: str(c.updatedAt || c.updated_at, 80),
            preview: str(c.preview, 200),
          };
        }).filter((c) => c.id),
      };
    }

    function streamEvents(conversationId, handlers, options) {
      const id = str(conversationId, 200);
      const h = handlers || {};
      const opts = options || {};
      if (!tx || typeof tx.streamEvents !== "function") {
        return { close: function () {}, supported: false };
      }
      if (!id) {
        if (typeof h.onError === "function") {
          h.onError(new AgentAdapterError("invalid_input", "A conversation id is required.", { retryable: false }));
        }
        return { close: function () {}, supported: false };
      }
      let closed = false;
      let handle = null;
      function closeHandle(value) {
        if (!value) return;
        try {
          if (typeof value === "function") value();
          else if (typeof value.close === "function") value.close();
          else if (typeof value.unsubscribe === "function") value.unsubscribe();
        } catch (_) { /* ignore cleanup failures */ }
      }
      function normalizeAndEmit(raw) {
        if (closed) return;
        const event = normalizeEvent(raw);
        if (typeof h.onEvent === "function") h.onEvent(event);
      }
      function emitError(err) {
        if (closed) return;
        if (typeof h.onError === "function") h.onError(toError(err, "stream_failed"));
      }
      try {
        const callbacks = {
          onEvent: normalizeAndEmit,
          onError: emitError,
          onClose: function () {
            if (closed) return;
            if (typeof h.onClose === "function") h.onClose();
          },
        };
        const maybe = tx.streamEvents(id, callbacks, { signal: opts.signal });
        if (maybe && typeof maybe.then === "function") {
          maybe.then(function (value) {
            if (closed) closeHandle(value);
            else handle = value;
          }).catch(emitError);
        } else {
          handle = maybe;
        }
      } catch (err) {
        emitError(err);
      }
      return {
        supported: true,
        close: function () {
          if (closed) return;
          closed = true;
          closeHandle(handle);
        },
      };
    }

    async function uploadDocument(file, options) {
      const opts = options || {};
      if (!file || typeof file !== "object") {
        throw new AgentAdapterError("invalid_input", "A file is required.", { retryable: false });
      }
      const size = Number(file.size) || 0;
      const name = str(file.name, 240);
      const mime = str(file.type || "", 120).toLowerCase();
      if (size > MAX_UPLOAD_BYTES) {
        throw new AgentAdapterError("file_too_large", "File is larger than 8 MB.", { retryable: false });
      }
      if (size <= 0) {
        throw new AgentAdapterError("invalid_input", "The file is empty.", { retryable: false });
      }
      const allowed = mime === "application/pdf" || mime.startsWith("image/") || /\.(jpe?g|png|webp|gif|pdf)$/i.test(name);
      if (!allowed) {
        throw new AgentAdapterError("unsupported_file_type", "Only images and PDF files are supported.", { retryable: false });
      }
      if (!tx) {
        throw new AgentAdapterError(
          "not_configured",
          "The SARTHI agent engine is not connected yet.",
          { retryable: false }
        );
      }
      const res = await call("uploadDocument", [file, {
        conversationId: opts.conversationId ? str(opts.conversationId, 200) : null,
        onProgress: typeof opts.onProgress === "function" ? opts.onProgress : undefined,
        signal: opts.signal,
      }], opts, "upload_failed");
      if (!res || typeof res !== "object") {
        throw new AgentAdapterError("invalid_response", "The agent returned an unreadable upload response.", { retryable: true });
      }
      const attachment = normalizeAttachment(res);
      if (!attachment.id) {
        throw new AgentAdapterError("invalid_response", "The uploaded document has no id.", { retryable: false });
      }
      return attachment;
    }

    async function submitApproval(input, options) {
      const opts = options || {};
      const raw = input && typeof input === "object" ? input : {};
      const approvalId = str(raw.approvalId, 200);
      const decision = str(raw.decision, 20).toLowerCase();
      if (!approvalId) {
        throw new AgentAdapterError("invalid_input", "An approval id is required.", { retryable: false });
      }
      if (decision !== "approve" && decision !== "reject") {
        throw new AgentAdapterError("invalid_input", "Decision must be approve or reject.", { retryable: false });
      }
      if (!tx) {
        throw new AgentAdapterError(
          "not_configured",
          "The SARTHI agent engine is not connected yet.",
          { retryable: false }
        );
      }
      const fields = {};
      if (raw.fields && typeof raw.fields === "object") {
        Object.keys(raw.fields).slice(0, 100).forEach(function (key) {
          fields[str(key, 120)] = str(raw.fields[key], 2000);
        });
      }
      const res = await call("submitApproval", [{
        conversationId: raw.conversationId ? str(raw.conversationId, 200) : null,
        approvalId,
        decision,
        fields,
      }, { signal: opts.signal }], opts, "approval_failed");
      if (!res || typeof res !== "object") {
        throw new AgentAdapterError("invalid_response", "The agent returned an unreadable approval response.", { retryable: true });
      }
      const status = str(res.status, 32).toLowerCase();
      if (!APPROVAL_STATUSES.includes(status)) {
        throw new AgentAdapterError("invalid_response", "The approval response has an unknown status.", { retryable: false });
      }
      let result = null;
      if (res.result && typeof res.result === "object") {
        const source = res.result;
        const details = Array.isArray(source.details || source.fields) ? (source.details || source.fields) : [];
        result = {
          summary: str(source.summary || source.message, 2000),
          reference: str(source.reference || source.referenceNumber || source.reference_number, 200),
          status: str(source.status, 60),
          details: details.map(function (item) {
            if (item && typeof item === "object") {
              return { label: str(item.label || item.name, 300), value: str(item.value, 1000) };
            }
            return { label: "", value: str(item, 1000) };
          }).slice(0, 100),
        };
      }
      return {
        approvalId,
        status,
        message: str(res.message || res.detail, 1000),
        result,
      };
    }

    async function getTaskStatus(input, options) {
      const opts = options || {};
      const raw = input && typeof input === "object" ? input : { taskId: input };
      const taskId = str(raw.taskId, 200);
      if (!taskId) {
        throw new AgentAdapterError("invalid_input", "A task id is required.", { retryable: false });
      }
      if (!tx) {
        throw new AgentAdapterError(
          "not_configured",
          "The SARTHI agent engine is not connected yet.",
          { retryable: false }
        );
      }
      const res = await call("getTaskStatus", [{
        conversationId: raw.conversationId ? str(raw.conversationId, 200) : null,
        taskId,
      }, { signal: opts.signal }], opts, "task_failed");
      if (!res || typeof res !== "object") {
        throw new AgentAdapterError("invalid_response", "The agent returned an unreadable task status.", { retryable: true });
      }
      const task = normalizeTask(res);
      if (!task.taskId) task.taskId = taskId;
      return task;
    }

    return {
      version: INTERFACE_VERSION,
      capabilities: function () { return capabilitiesOf(tx); },
      isConfigured: function () { return Boolean(tx); },
      sendMessage,
      getConversation,
      streamEvents,
      uploadDocument,
      submitApproval,
      getTaskStatus,
      listConversations,
    };
  }

  function statusToCode(status) {
    if (status === 401 || status === 403) return "auth";
    if (status === 404) return "not_found";
    if (status === 409) return "conflict";
    if (status === 429) return "rate_limit";
    if (status === 400 || status === 413 || status === 415 || status === 422) return "invalid_request";
    if (status >= 500) return "server";
    return "error";
  }

  function createHttpTransport(config) {
    const cfg = config && typeof config === "object" ? config : {};
    const endpoints = cfg.endpoints && typeof cfg.endpoints === "object" ? cfg.endpoints : {};
    const fetchImpl = cfg.fetchImpl || (typeof global.fetch === "function" ? global.fetch.bind(global) : null);
    const baseUrl = str(cfg.baseUrl, 2000).replace(/\/+$/, "");
    const staticHeaders = cfg.headers && typeof cfg.headers === "object" ? cfg.headers : {};
    const credentials = cfg.credentials || "same-origin";

    function hasEndpoint(name) {
      return typeof endpoints[name] === "function" || (typeof endpoints[name] === "string" && endpoints[name].length > 0);
    }

    function buildUrl(name, params, queryKeys) {
      const p = params || {};
      let url = endpoints[name];
      if (typeof url === "function") {
        url = url(p);
      }
      url = str(url, 2000);
      let used = false;
      url = url.replace(/\{([a-zA-Z0-9_]+)\}/g, function (match, key) {
        if (Object.prototype.hasOwnProperty.call(p, key)) {
          used = true;
          return encodeURIComponent(str(p[key], 500));
        }
        return match;
      });
      if (/^https?:\/\//i.test(url)) {
        // absolute URL supplied by integrator; keep as-is
      } else if (baseUrl) {
        url = baseUrl + (url.startsWith("/") ? "" : "/") + url;
      }
      const query = [];
      (queryKeys || []).forEach(function (key) {
        if (Object.prototype.hasOwnProperty.call(p, key) && !used) query.push(key);
      });
      if (query.length) {
        const sep = url.includes("?") ? "&" : "?";
        url += sep + query.map(function (key) {
          return encodeURIComponent(key) + "=" + encodeURIComponent(str(p[key], 500));
        }).join("&");
      }
      return url;
    }

    function fetchOrThrow() {
      if (typeof fetchImpl !== "function") {
        throw new AgentAdapterError("not_configured", "Fetch is unavailable for the agent transport.", { retryable: false });
      }
      return fetchImpl;
    }

    async function parseBody(res) {
      const text = await res.text().catch(function () { return ""; });
      if (!text) return {};
      try { return JSON.parse(text); } catch (_) { return { message: text.slice(0, 500) }; }
    }

    async function request(name, url, init) {
      requireEndpoint(name);
      const doFetch = fetchOrThrow();
      let res;
      try {
        res = await doFetch(url, Object.assign({
          credentials: credentials,
          headers: Object.assign({ "Accept": "application/json" }, staticHeaders),
        }, init));
      } catch (err) {
        throw toError(err, "network");
      }
      const body = await parseBody(res);
      if (!res.ok) {
        const message = str(body.error || body.detail || body.message, 500) || ("Agent request failed (" + res.status + ").");
        const code = statusToCode(res.status);
        throw new AgentAdapterError(code, message, {
          status: res.status,
          retryable: code === "rate_limit" || code === "server" || code === "network",
        });
      }
      return body;
    }

    function requireEndpoint(name) {
      if (!hasEndpoint(name)) {
        throw new AgentAdapterError("not_configured", "No endpoint is configured for " + name + ".", { retryable: false });
      }
    }

    const transport = {
      async sendMessage(input, options) {
        const opts = options || {};
        const url = buildUrl("sendMessage", {}, []);
        return request("sendMessage", url, {
          method: "POST",
          headers: Object.assign({ "Content-Type": "application/json", "Accept": "application/json" }, staticHeaders),
          body: JSON.stringify(input || {}),
          signal: opts.signal,
        });
      },
      async getConversation(conversationId, options) {
        const opts = options || {};
        const url = buildUrl("getConversation", { conversationId: conversationId }, ["conversationId"]);
        return request("getConversation", url, {
          method: "GET",
          signal: opts.signal,
        });
      },
      async uploadDocument(file, options) {
        const opts = options || {};
        const url = buildUrl("uploadDocument", { conversationId: opts.conversationId || "" }, []);
        const form = new FormData();
        form.append("file", file, (file && file.name) || "document");
        if (opts.conversationId) form.append("conversationId", opts.conversationId);
        return request("uploadDocument", url, {
          method: "POST",
          headers: Object.assign({ "Accept": "application/json" }, staticHeaders),
          body: form,
          signal: opts.signal,
        });
      },
      async submitApproval(input, options) {
        const opts = options || {};
        const url = buildUrl("submitApproval", {}, []);
        return request("submitApproval", url, {
          method: "POST",
          headers: Object.assign({ "Content-Type": "application/json", "Accept": "application/json" }, staticHeaders),
          body: JSON.stringify(input || {}),
          signal: opts.signal,
        });
      },
      async getTaskStatus(input, options) {
        const opts = options || {};
        const url = buildUrl("getTaskStatus", {
          conversationId: input && input.conversationId ? input.conversationId : "",
          taskId: input && input.taskId ? input.taskId : "",
        }, ["conversationId", "taskId"]);
        return request("getTaskStatus", url, {
          method: "GET",
          signal: opts.signal,
        });
      },
    };

    if (hasEndpoint("listConversations")) {
      transport.listConversations = async function (options) {
        const opts = options || {};
        const url = buildUrl("listConversations", {}, []);
        return request("listConversations", url, {
          method: "GET",
          signal: opts.signal,
        });
      };
    }

    if (hasEndpoint("streamEvents")) {
      transport.streamEvents = function (conversationId, callbacks, options) {
        const opts = options || {};
        const h = callbacks || {};
        if (!hasEndpoint("streamEvents")) {
          if (typeof h.onError === "function") {
            h.onError(new AgentAdapterError("not_configured", "No endpoint is configured for streamEvents.", { retryable: false }));
          }
          return { close: function () {} };
        }
        if (cfg.streamMethod === "POST") {
          const controller = new AbortController();
          if (opts.signal) {
            if (opts.signal.aborted) controller.abort();
            else opts.signal.addEventListener("abort", function () { controller.abort(); }, { once: true });
          }
          const url = buildUrl("streamEvents", {}, []);
          (async function () {
            try {
              const doFetch = fetchOrThrow();
              const res = await doFetch(url, {
                method: "POST",
                credentials: credentials,
                headers: Object.assign({
                  "Content-Type": "application/json",
                  "Accept": "text/event-stream",
                }, staticHeaders),
                body: JSON.stringify({ conversationId: conversationId }),
                signal: controller.signal,
              });
              if (!res.ok) {
                const body = await parseBody(res);
                throw new AgentAdapterError(statusToCode(res.status), str(body.error || body.detail || body.message, 500) || "Stream request failed.", {
                  status: res.status,
                  retryable: res.status === 429 || res.status >= 500,
                });
              }
              await readSse(res, h, controller.signal);
            } catch (err) {
              if (!controller.signal.aborted && typeof h.onError === "function") h.onError(toError(err, "stream_failed"));
            }
          })();
          return {
            close: function () {
              try { controller.abort(); } catch (_) { /* ignore */ }
            },
          };
        }
        // Default: EventSource-style GET is not used here because it cannot send
        // headers or be aborted cleanly via fetch. Use fetch SSE with GET.
        const controller = new AbortController();
        if (opts.signal) {
          if (opts.signal.aborted) controller.abort();
          else opts.signal.addEventListener("abort", function () { controller.abort(); }, { once: true });
        }
        const url = buildUrl("streamEvents", { conversationId: conversationId }, ["conversationId"]);
        (async function () {
          try {
            const doFetch = fetchOrThrow();
            const res = await doFetch(url, {
              method: "GET",
              credentials: credentials,
              headers: Object.assign({ "Accept": "text/event-stream" }, staticHeaders),
              signal: controller.signal,
            });
            if (!res.ok) {
              const body = await parseBody(res);
              throw new AgentAdapterError(statusToCode(res.status), str(body.error || body.detail || body.message, 500) || "Stream request failed.", {
                status: res.status,
                retryable: res.status === 429 || res.status >= 500,
              });
            }
            await readSse(res, h, controller.signal);
          } catch (err) {
            if (!controller.signal.aborted && typeof h.onError === "function") h.onError(toError(err, "stream_failed"));
          }
        })();
        return {
          close: function () {
            try { controller.abort(); } catch (_) { /* ignore */ }
          },
        };
      };
    }

    return transport;
  }

  async function readSse(res, handlers, signal) {
    const h = handlers || {};
    if (!res || !res.body || typeof res.body.getReader !== "function") {
      if (typeof h.onError === "function") {
        h.onError(new AgentAdapterError("stream_unsupported", "Streaming is not supported by this response.", { retryable: false }));
      }
      return;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    function flushBlock(block) {
      const dataLines = [];
      let eventName = "";
      block.split(/\r?\n/).forEach(function (line) {
        if (line.startsWith(":")) return;
        if (line.startsWith("event:")) eventName = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
      });
      if (!dataLines.length) return;
      const rawData = dataLines.join("\n");
      let payload = null;
      try { payload = JSON.parse(rawData); } catch (_) { payload = null; }
      if (payload && typeof payload === "object") {
        if (!payload.type && eventName) payload.type = eventName;
        if (typeof h.onEvent === "function") h.onEvent(payload);
      } else if (rawData === "[DONE]") {
        if (typeof h.onEvent === "function") h.onEvent({ type: "done" });
      }
    }
    try {
      while (true) {
        const result = await reader.read();
        if (result.done) break;
        if (signal && signal.aborted) break;
        buffer += decoder.decode(result.value, { stream: true });
        let match = buffer.match(/\r?\n\r?\n/);
        while (match && match.index !== undefined) {
          const block = buffer.slice(0, match.index);
          buffer = buffer.slice(match.index + match[0].length);
          flushBlock(block);
          match = buffer.match(/\r?\n\r?\n/);
        }
      }
      if (buffer.trim()) flushBlock(buffer);
      if (!signal || !signal.aborted) {
        if (typeof h.onClose === "function") h.onClose();
      }
    } catch (err) {
      if (!signal || !signal.aborted) throw err;
    } finally {
      try { reader.releaseLock(); } catch (_) { /* ignore */ }
    }
  }

  const api = {
    INTERFACE_VERSION,
    ACTIVITY_KINDS,
    ACTIVITY_STATES,
    TASK_STATUSES,
    APPROVAL_STATUSES,
    MAX_UPLOAD_BYTES,
    MAX_ATTACHMENTS,
    MAX_MESSAGE_LENGTH,
    AgentAdapterError,
    createAdapter,
    createHttpTransport,
    capabilitiesOf,
    normalizeEvent,
    normalizeMessage,
    normalizeActivity,
    normalizeApproval,
    normalizeTask,
    normalizeAttachment,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.SAMAJH_AGENT_ADAPTER = api;
})(typeof window !== "undefined" ? window : globalThis);
