/* Samajh — SARTHI interface preview transport.
 *
 * This transport is ONLY active when the page is opened with ?sarthi_demo=1.
 * It never calls the network, never touches a government system and every
 * message/card it emits is marked sample=true. It exists so the agent
 * workspace states (activity, streaming, missing information, approval,
 * structured cards, errors) can be reviewed before the real engine arrives.
 *
 * It is not the SARTHI AI engine and must not be treated as real guidance.
 */
(function (global) {
  "use strict";

  const adapterApi = global.SAMAJH_AGENT_ADAPTER;
  if (!adapterApi) return;

  function now() { return new Date().toISOString(); }
  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
  function clip(value, n) {
    const s = String(value || "").trim();
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
  }
  function kindOf(mime, name) {
    const type = String(mime || "").toLowerCase();
    if (type === "application/pdf" || /\.pdf$/i.test(name || "")) return "pdf";
    if (type.startsWith("image/") || /\.(jpe?g|png|webp|gif)$/i.test(name || "")) return "image";
    return "file";
  }

  function createDemoTransport() {
    const conversations = new Map();
    const uploads = new Map();
    const timers = new Set();
    let generation = 0;
    let seq = 0;

    async function waitForPreview(ms, options) {
      const started = generation;
      await wait(ms);
      if (started !== generation || options?.signal?.aborted) {
        throw new adapterApi.AgentAdapterError("aborted", "Preview request stopped.");
      }
    }

    function nextId(prefix) { return prefix + "-" + (++seq); }

    function getConv(id) {
      return conversations.get(String(id || ""));
    }

    function ensureConv(input) {
      let conv = input && input.conversationId ? getConv(input.conversationId) : null;
      if (conv) return conv;
      const id = "sample-conversation-" + (++seq);
      conv = {
        id,
        title: clip((input && input.text) || "", 46) || "Sample conversation",
        messages: [],
        activities: [],
        approvals: [],
        subscribers: new Set(),
        task: null,
        createdAt: now(),
        updatedAt: now(),
      };
      conversations.set(id, conv);
      return conv;
    }

    function emit(conv, event) {
      conv.updatedAt = now();
      Array.from(conv.subscribers).forEach(function (sub) {
        if (!sub.closed && sub.callbacks && typeof sub.callbacks.onEvent === "function") {
          try { sub.callbacks.onEvent(event); } catch (_) { /* ignore listener errors */ }
        }
      });
    }

    function setActivity(conv, activity) {
      const full = Object.assign({ sample: true, startedAt: now() }, activity);
      const idx = conv.activities.findIndex(function (a) { return a.id === full.id; });
      if (idx >= 0) conv.activities[idx] = Object.assign({}, conv.activities[idx], full);
      else conv.activities.push(full);
      emit(conv, { type: "activity.updated", activity: full });
    }

    function setTask(conv, status) {
      if (!conv.task) return;
      conv.task.status = status;
      conv.task.updatedAt = now();
      emit(conv, { type: "task.updated", task: conv.task });
    }

    function schedule(conv, ms, fn) {
      const timer = setTimeout(function () {
        timers.delete(timer);
        try { fn(); } catch (_) { /* never break preview on a listener error */ }
      }, ms);
      timers.add(timer);
    }

    function upsertApproval(conv, approval) {
      const idx = conv.approvals.findIndex(function (a) { return a.id === approval.id; });
      if (idx >= 0) conv.approvals[idx] = approval;
      else conv.approvals.push(approval);
      emit(conv, { type: "approval.requested", approval });
    }

    function assistantMessage(conv, id) {
      return conv.messages.find(function (m) { return m.id === id; });
    }

    function streamMessage(conv, events) {
      // events: array of {at, text, blocks?}
      const assistant = assistantMessage(conv, events.id);
      schedule(conv, events.at, function () {
        emit(conv, { type: "message.started", messageId: events.id, role: "assistant", sample: true });
      });
      let offset = events.at + 180;
      events.chunks.forEach(function (chunk) {
        schedule(conv, offset, function () {
          if (assistant) assistant.text += chunk;
          emit(conv, { type: "message.delta", messageId: events.id, delta: chunk });
        });
        offset += 170;
      });
      schedule(conv, offset + 120, function () {
        if (assistant) {
          assistant.status = "complete";
          assistant.blocks = events.blocks || [];
          assistant.sample = true;
        }
        emit(conv, {
          type: "message.completed",
          message: assistant ? {
            id: assistant.id,
            role: "assistant",
            text: assistant.text,
            blocks: assistant.blocks,
            attachments: [],
            createdAt: assistant.createdAt,
            status: "complete",
            sample: true,
          } : {
            id: events.id,
            role: "assistant",
            text: events.chunks.join(""),
            blocks: events.blocks || [],
            status: "complete",
            sample: true,
          },
        });
      });
      return offset + 140;
    }

    function sampleChecklist() {
      return {
        type: "document_checklist",
        title: "Sample document checklist (illustrative)",
        required: ["Sample proof of identity", "Sample proof of address"],
        optional: ["Sample optional supporting copy"],
        extra: ["Sample extra document a centre may request"],
        sample: true,
      };
    }

    function sampleNextSteps() {
      return {
        type: "next_steps",
        steps: [
          { title: "Explore For you", detail: "Sample step — view scheme lists in Samajh's local knowledge base.", capability: "foryou" },
          { title: "Open Forms & guide", detail: "Sample step — check a form's document list and costs.", capability: "forms" },
          { title: "Open the reading desk", detail: "Sample step — read a real document in your language.", capability: "doc" },
        ],
        sample: true,
      };
    }

    function finishFlow(conv, startAt) {
      schedule(conv, startAt, function () {
        setActivity(conv, { id: "act-complete", kind: "completed", state: "completed", detail: "Sample preview flow finished." });
        setTask(conv, "completed");
        emit(conv, { type: "done", conversationId: conv.id, taskId: conv.task ? conv.task.taskId : "" });
      });
    }

    function firstTurnScholarship(conv) {
      schedule(conv, 240, function () { setActivity(conv, { id: "act-understanding", kind: "understanding", state: "running" }); });
      schedule(conv, 620, function () {
        setActivity(conv, { id: "act-understanding", kind: "understanding", state: "completed" });
        setActivity(conv, { id: "act-planning", kind: "planning", state: "running" });
      });
      schedule(conv, 1020, function () {
        setActivity(conv, { id: "act-planning", kind: "planning", state: "completed" });
        setActivity(conv, { id: "act-select", kind: "selecting_capabilities", state: "running" });
      });
      schedule(conv, 1380, function () {
        setActivity(conv, { id: "act-select", kind: "selecting_capabilities", state: "completed" });
        setActivity(conv, {
          id: "act-request",
          kind: "requesting_information",
          state: "requires_input",
          detail: "Sample preview needs 2 details before showing sample cards.",
        });
        const msg = {
          id: "sample-assistant-missing",
          role: "assistant",
          text: "Sample preview: before showing illustrative cards, SARTHI asks for missing information. No real assessment is being made.",
          blocks: [{
            type: "missing_information",
            id: "missing-sample-scholarship",
            title: "Tell SARTHI a little about your studies",
            note: "Sample preview only. In preview mode these values stay in this page and are not sent anywhere.",
            fields: [
              { key: "state", label: "State you live in", type: "select", required: true, options: ["Maharashtra", "Karnataka", "Tamil Nadu", "Other"] },
              { key: "course", label: "Course or class", type: "text", required: true, hint: "For example: B.A. first year" },
            ],
            sample: true,
          }],
          attachments: [],
          createdAt: now(),
          status: "complete",
          sample: true,
        };
        conv.messages.push(msg);
        emit(conv, { type: "message.completed", message: msg });
        conv.task.status = "requires_input";
        emit(conv, { type: "task.updated", task: conv.task });
        emit(conv, { type: "done", conversationId: conv.id, taskId: conv.task.taskId });
      });
    }

    function scholarshipResult(conv, values) {
      const state = values && values.state ? values.state : "Not provided";
      const course = values && values.course ? values.course : "Not provided";
      schedule(conv, 220, function () {
        setActivity(conv, { id: "act-request", kind: "requesting_information", state: "completed" });
        setActivity(conv, { id: "act-read", kind: "reading_documents", state: "running", detail: "Sample step — no real document is read in preview." });
      });
      schedule(conv, 640, function () {
        setActivity(conv, { id: "act-read", kind: "reading_documents", state: "completed" });
        setActivity(conv, { id: "act-find", kind: "finding_schemes", state: "running" });
      });
      schedule(conv, 1050, function () {
        setActivity(conv, { id: "act-find", kind: "finding_schemes", state: "completed" });
      });
      const finish = streamMessage(conv, {
        id: "sample-assistant-scholarship",
        at: 1180,
        chunks: [
          "Sample preview response. ",
          "The SARTHI engine is not connected, so this is illustrative only — ",
          "not a real scholarship result. ",
          "The cards below show how structured results will appear.",
        ],
        blocks: [
          {
            type: "scheme_card",
            name: "Sample student support scheme (illustrative)",
            provider: "Preview sample",
            summary: "Illustrative preview only. This is not a real scheme, benefit or official record.",
            benefits: ["Sample benefit one", "Sample benefit two"],
            eligibility: ["Sample eligibility note — verify on the official portal"],
            costs: [{ label: "Sample cost", value: "Check the official portal" }],
            whereToGo: "Sample office / official portal",
            warnings: ["Preview data only. Verify every detail on an official government portal."],
            officialUrl: "",
            forms: ["Sample form"],
            sample: true,
          },
          {
            type: "eligibility_summary",
            title: "Sample eligibility summary",
            status: "needs_information",
            items: [
              { label: "State", value: state, state: "uncertain" },
              { label: "Course", value: course, state: "confirmed" },
            ],
            sample: true,
          },
          sampleChecklist(),
          sampleNextSteps(),
        ],
      });
      finishFlow(conv, finish + 120);
    }

    function progressFlow(conv) {
      schedule(conv, 240, function () { setActivity(conv, { id: "act-understanding", kind: "understanding", state: "running" }); });
      schedule(conv, 620, function () {
        setActivity(conv, { id: "act-understanding", kind: "understanding", state: "completed" });
        setActivity(conv, { id: "act-planning", kind: "planning", state: "running" });
      });
      schedule(conv, 1000, function () {
        setActivity(conv, { id: "act-planning", kind: "planning", state: "completed" });
        setActivity(conv, { id: "act-select", kind: "selecting_capabilities", state: "running" });
      });
      schedule(conv, 1340, function () {
        setActivity(conv, { id: "act-select", kind: "selecting_capabilities", state: "completed" });
        setActivity(conv, { id: "act-review", kind: "reviewing_application", state: "running" });
      });
      schedule(conv, 1700, function () {
        setActivity(conv, { id: "act-review", kind: "reviewing_application", state: "completed" });
        setActivity(conv, { id: "act-approval", kind: "awaiting_approval", state: "requires_input", detail: "Sample preview waits for explicit approval." });
        const approval = {
          id: "approval-sample-progress",
          title: "Sample review before approval",
          summary: "Illustrative preview only. No real application or government system is connected.",
          actionLabel: "Submit sample application update",
          uses: [
            { label: "Sample application", value: "Sample application / onboarding" },
            { label: "Office", value: "Sample office" },
          ],
          fields: [
            { key: "applicant_name", label: "Applicant name", value: "Sample Citizen", state: "confirmed", editable: true, required: true },
            { key: "reference", label: "Reference number", value: "SAMPLE-0000", state: "uncertain", editable: true, required: true },
            { key: "district", label: "District", value: "", state: "missing", editable: true, required: true, type: "text" },
          ],
          consequences: "In preview mode, approving only shows a sample result. Nothing is sent to any government system.",
          expiresAt: "",
          sample: true,
        };
        upsertApproval(conv, approval);
        const msg = {
          id: "sample-assistant-progress",
          role: "assistant",
          text: "Sample preview: this is where SARTHI pauses for your explicit approval before any action that could affect the outside world. Review the fields, correct anything wrong, then confirm.",
          blocks: [{ type: "review_approval", id: approval.id, sample: true }],
          attachments: [],
          createdAt: now(),
          status: "complete",
          sample: true,
        };
        conv.messages.push(msg);
        emit(conv, { type: "message.completed", message: msg });
        conv.task.status = "requires_input";
        emit(conv, { type: "task.updated", task: conv.task });
        emit(conv, { type: "done", conversationId: conv.id, taskId: conv.task.taskId });
      });
    }

    function formFlow(conv) {
      schedule(conv, 240, function () { setActivity(conv, { id: "act-understanding", kind: "understanding", state: "running" }); });
      schedule(conv, 620, function () {
        setActivity(conv, { id: "act-understanding", kind: "understanding", state: "completed" });
        setActivity(conv, { id: "act-planning", kind: "planning", state: "running" });
      });
      schedule(conv, 1000, function () {
        setActivity(conv, { id: "act-planning", kind: "planning", state: "completed" });
        setActivity(conv, { id: "act-select", kind: "selecting_capabilities", state: "running" });
      });
      schedule(conv, 1340, function () {
        setActivity(conv, { id: "act-select", kind: "selecting_capabilities", state: "completed" });
        setActivity(conv, { id: "act-prepare", kind: "preparing_forms", state: "running" });
      });
      schedule(conv, 1720, function () {
        setActivity(conv, { id: "act-prepare", kind: "preparing_forms", state: "completed" });
      });
      const finish = streamMessage(conv, {
        id: "sample-assistant-form",
        at: 1840,
        chunks: [
          "Sample preview response. ",
          "The SARTHI engine is not connected, so no form has been checked. ",
          "Here is how a prepared-form card will look with real engine data.",
        ],
        blocks: [
          {
            type: "form_preparation",
            formName: "Sample form — address update (illustrative)",
            fields: [
              { label: "Full name", value: "Sample Citizen", status: "filled" },
              { label: "Address", value: "", status: "missing" },
              { label: "PIN code", value: "411001", status: "uncertain" },
            ],
            notes: "Preview sample only. Use Auto-fill for real local, encrypted form preparation.",
            sample: true,
          },
          sampleChecklist(),
          sampleNextSteps(),
        ],
      });
      finishFlow(conv, finish + 120);
    }

    function documentFlow(conv) {
      schedule(conv, 240, function () { setActivity(conv, { id: "act-understanding", kind: "understanding", state: "running" }); });
      schedule(conv, 620, function () {
        setActivity(conv, { id: "act-understanding", kind: "understanding", state: "completed" });
        setActivity(conv, { id: "act-planning", kind: "planning", state: "running" });
      });
      schedule(conv, 980, function () {
        setActivity(conv, { id: "act-planning", kind: "planning", state: "completed" });
        setActivity(conv, { id: "act-select", kind: "selecting_capabilities", state: "running" });
      });
      schedule(conv, 1300, function () {
        setActivity(conv, { id: "act-select", kind: "selecting_capabilities", state: "completed" });
        setActivity(conv, { id: "act-read", kind: "reading_documents", state: "running", detail: "Sample step — no document is read in preview." });
      });
      schedule(conv, 1720, function () {
        setActivity(conv, { id: "act-read", kind: "reading_documents", state: "completed" });
      });
      const finish = streamMessage(conv, {
        id: "sample-assistant-document",
        at: 1840,
        chunks: [
          "Sample preview response. ",
          "No document was read because the engine is not connected. ",
          "The reading desk stays available for real document explanations.",
        ],
        blocks: [
          {
            type: "document_preview",
            name: "Sample notice (illustrative)",
            kind: "image",
            mime: "image/jpeg",
            size: 245000,
            status: "Sample preview — not read",
            summary: "Placeholder metadata showing how a document preview card appears. No document was read.",
            sample: true,
          },
          sampleChecklist(),
          sampleNextSteps(),
        ],
      });
      finishFlow(conv, finish + 120);
    }

    function genericFlow(conv) {
      schedule(conv, 240, function () { setActivity(conv, { id: "act-understanding", kind: "understanding", state: "running" }); });
      schedule(conv, 620, function () {
        setActivity(conv, { id: "act-understanding", kind: "understanding", state: "completed" });
        setActivity(conv, { id: "act-planning", kind: "planning", state: "running" });
      });
      schedule(conv, 1000, function () {
        setActivity(conv, { id: "act-planning", kind: "planning", state: "completed" });
        setActivity(conv, { id: "act-select", kind: "selecting_capabilities", state: "running" });
      });
      schedule(conv, 1320, function () {
        setActivity(conv, { id: "act-select", kind: "selecting_capabilities", state: "completed" });
      });
      const finish = streamMessage(conv, {
        id: "sample-assistant-generic",
        at: 1440,
        chunks: [
          "Sample preview response. ",
          "The SARTHI agent engine is not connected yet, so no real guidance was generated. ",
          "Once the engine transport is connected, its real answers, activity steps and cards will appear here.",
        ],
        blocks: [sampleNextSteps()],
      });
      finishFlow(conv, finish + 120);
    }

    function chooseFlow(conv, input) {
      const text = String((input && input.text) || "").toLowerCase();
      const structured = input && input.structuredResponse;
      if (structured && structured.values) {
        if (String(structured.blockId || "").includes("scholarship")) {
          scholarshipResult(conv, structured.values);
        } else {
          genericFlow(conv);
        }
        return;
      }
      if (/scholar|student|course|छात्रवृत्ति|शिष्यवृत्ती|உதவித்தொகை|స్కాలర్|স্কলার|સ્કોલર|ವಿದ್ಯಾರ್ಥಿ|സ്കോളർ|ਸਕਾਲਰ/.test(text)) {
        firstTurnScholarship(conv);
      } else if (/progress|status|track|application|आवेदन|अर्ज|விண்ணப்ப|దరఖాస్తు|আবেদন|અરજી|ಅರ್ಜಿ|അപേക്ഷ|ਅਰਜ਼ੀ/.test(text)) {
        progressFlow(conv);
      } else if (/form|fill|prepare|auto|passport|aadhaar|फ़ॉर्म|फॉर्म|फॉर्म|படிவம்|ఫారమ్|ফর্ম|ફોર્મ|ಫಾರ್ಮ್|ഫോം|ਫਾਰਮ/.test(text)) {
        formFlow(conv);
      } else if (/notice|bill|document|explain|letter|दस्तावेज़|कागदपत्र|ஆவணம்|పత్రం|নথি|દસ્તાવેજ|ದಾಖಲೆ|രേഖ|ਦਸਤਾਵੇਜ਼/.test(text)) {
        documentFlow(conv);
      } else {
        genericFlow(conv);
      }
    }

    return {
      reset: function () {
        generation += 1;
        timers.forEach(clearTimeout);
        timers.clear();
        conversations.forEach(function (conv) {
          conv.subscribers.forEach(function (sub) { sub.closed = true; });
          conv.subscribers.clear();
        });
        conversations.clear();
        uploads.clear();
        seq = 0;
      },
      async sendMessage(input, options) {
        await waitForPreview(180, options);
        const conv = ensureConv(input);
        if (!conv.title || conv.title === "Sample conversation") {
          conv.title = clip((input && input.text) || "", 46) || "Sample conversation";
        }
        const attachments = (Array.isArray(input && input.attachments) ? input.attachments : [])
          .map(function (id) { return uploads.get(String(id)); })
          .filter(Boolean);
        const userMessage = {
          id: nextId("sample-user"),
          role: "user",
          text: String((input && input.text) || ""),
          attachments,
          blocks: [],
          createdAt: now(),
          status: "complete",
          sample: true,
        };
        conv.messages.push(userMessage);
        const assistantMsg = {
          id: nextId("sample-assistant"),
          role: "assistant",
          text: "",
          blocks: [],
          attachments: [],
          createdAt: now(),
          status: "streaming",
          sample: true,
        };
        conv.messages.push(assistantMsg);
        conv.task = {
          taskId: "sample-task-" + conv.id,
          status: "running",
          label: "Sample preview task",
          updatedAt: now(),
        };
        emit(conv, { type: "task.updated", task: conv.task });
        chooseFlow(conv, input);
        return {
          conversationId: conv.id,
          userMessage,
          assistantMessageId: assistantMsg.id,
          taskId: conv.task.taskId,
          streaming: true,
        };
      },
      async getConversation(conversationId) {
        const conv = getConv(conversationId);
        if (!conv) {
          throw new adapterApi.AgentAdapterError("not_found", "Sample conversation not found.", { retryable: false });
        }
        return {
          id: conv.id,
          title: conv.title,
          messages: conv.messages,
          activities: conv.activities,
          approvals: conv.approvals,
          createdAt: conv.createdAt,
          updatedAt: conv.updatedAt,
        };
      },
      async listConversations() {
        return {
          conversations: Array.from(conversations.values()).map(function (conv) {
            return {
              id: conv.id,
              title: conv.title,
              updatedAt: conv.updatedAt,
              preview: "",
            };
          }),
        };
      },
      streamEvents(conversationId, callbacks) {
        const conv = getConv(conversationId);
        const sub = { callbacks: callbacks || {}, closed: false };
        if (conv) conv.subscribers.add(sub);
        return {
          close: function () {
            sub.closed = true;
            if (conv) conv.subscribers.delete(sub);
          },
        };
      },
      async uploadDocument(file, options) {
        await waitForPreview(260, options);
        const id = nextId("sample-upload");
        const name = (file && file.name) || "sample-document";
        const mime = (file && file.type) || "image/jpeg";
        const size = Number(file && file.size) || 0;
        const attachment = {
          id,
          name,
          mime,
          size,
          kind: kindOf(mime, name),
          status: "uploaded",
          sample: true,
        };
        uploads.set(id, attachment);
        return attachment;
      },
      async submitApproval(input, options) {
        await waitForPreview(420, options);
        const conv = input && input.conversationId ? getConv(input.conversationId) : null;
        const approvalId = String((input && input.approvalId) || "");
        const decision = String((input && input.decision) || "");
        if (conv) {
          const target = conv.approvals.find(function (a) { return a.id === approvalId; });
          if (target) target.status = decision === "reject" ? "rejected" : "submitted";
          if (decision === "reject") {
            setActivity(conv, { id: "act-approval", kind: "awaiting_approval", state: "completed", detail: "Sample preview: cancelled, nothing sent." });
            setActivity(conv, { id: "act-complete", kind: "completed", state: "completed", detail: "Sample preview cancelled." });
            setTask(conv, "completed");
          } else {
            setActivity(conv, { id: "act-approval", kind: "awaiting_approval", state: "completed", detail: "Sample preview approval handled locally." });
            setActivity(conv, { id: "act-complete", kind: "completed", state: "completed", detail: "Sample preview finished — no external action performed." });
            setTask(conv, "completed");
          }
        }
        if (decision === "reject") {
          return {
            approvalId,
            status: "rejected",
            message: "Cancelled in preview mode. Nothing was sent.",
            result: null,
          };
        }
        return {
          approvalId,
          status: "submitted",
          message: "Received by the sample preview transport only.",
          result: {
            summary: "Preview result only: the sample transport received this approval. No application, form or request was sent to any government system.",
            reference: "PREVIEW-ONLY — not a government reference",
            status: "sample_preview",
            details: [
              { label: "Transport", value: "In-page sample preview" },
              { label: "External action", value: "None performed" },
            ],
          },
        };
      },
      async getTaskStatus(input) {
        const conv = input && input.conversationId ? getConv(input.conversationId) : null;
        if (!conv || !conv.task) {
          return { taskId: (input && input.taskId) || "sample-task", status: "pending", label: "Sample preview task" };
        }
        return conv.task;
      },
    };
  }

  global.SAMAJH_AGENT_DEMO_TRANSPORT = createDemoTransport();
})(typeof window !== "undefined" ? window : globalThis);
