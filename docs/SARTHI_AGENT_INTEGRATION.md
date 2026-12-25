# SARTHI agent frontend integration

The conversational workspace opens at `/#app`, independently of Home,
Explore, My Docs and Profile. Its markup is in `static/index.html`
(`#sarthi-workspace`). Its logic is isolated in:

| File | Role |
| --- | --- |
| `static/sarthi-adapter.js` | Proposed frontend interface to the SARTHI agent engine. Pure, transport-agnostic, normalises payloads/events. Exposes `window.SAMAJH_AGENT_ADAPTER`. |
| `static/sarthi-workspace.js` | Event-driven UI: chat, history, attachments, activity timeline, structured cards, missing-information forms and the review/approval flow. Loads as an ES module after `app.js` and `dashboard.js`. |
| `static/sarthi-demo-transport.js` | In-page **sample preview** transport, active only with `?sarthi_demo=1`. Never calls the network and marks every reply/card as a sample. |
| `static/sarthi.css` | Workspace styling built on the existing paper / ink / vermilion editorial tokens. |

## Status: backend contract pending

The SARTHI engine is being developed separately and its HTTP contract is not
final. This frontend therefore **does not invent any backend routes** and does
not call `/api/chat` or any other existing Samajh endpoint for agent turns.

By default no transport is configured:

- The workspace shows “Agent engine not connected”.
- Every call (`sendMessage`, `uploadDocument`, `submitApproval`, ...) fails
  honestly with `AgentAdapterError` code `not_configured`.
- No answer, activity, scheme, approval result or success message is
  fabricated. The existing Samajh capabilities and the six feature tabs are
  untouched and remain fully usable.

For live integration, agree the routes or SDK methods with the engine team
and configure one of the transports below. The server must scope conversations,
documents, task status and approval decisions to the authenticated owner,
and enforce confirmation and terminal states independently of the UI.
Verify one normal turn, cancellation, attachment access, missing-information
submission, and both approval decisions with a test account before enabling
the transport for users.

## Wiring a transport

Two options exist; both require agreement with the engine team first.

### 1. Inject an object (recommended for SDK/proxy integrations)

Set `window.SAMAJH_AGENT_TRANSPORT` **before** `sarthi-workspace.js` runs
(module execution happens after classic scripts; a small classic script or
application bootstrap can assign it). Any method may be omitted, in which
case the workspace reports that capability as unsupported.

```js
window.SAMAJH_AGENT_TRANSPORT = {
  async sendMessage(input, options) { /* ... */ },
  async getConversation(conversationId, options) { /* ... */ },
  streamEvents(conversationId, handlers, options) { /* returns { close() } */ },
  async uploadDocument(file, options) { /* ... */ },
  async submitApproval(input, options) { /* ... */ },
  async getTaskStatus(input, options) { /* ... */ },
  async listConversations(options) { /* optional */ },
};
```

`options.signal` is an `AbortSignal` when cancellation applies.

### 2. Generate an HTTP transport from agreed endpoints

```js
const transport = SAMAJH_AGENT_ADAPTER.createHttpTransport({
  baseUrl: "",                 // optional; same-origin by default
  credentials: "same-origin",
  endpoints: {
    sendMessage: "/...",       // string or (params) => string; {placeholders} supported
    getConversation: "/.../{conversationId}",
    streamEvents: "/...?conversationId={conversationId}",
    uploadDocument: "/...",
    submitApproval: "/...",
    getTaskStatus: "/.../{taskId}",
    listConversations: "/...", // optional
  },
  // streamMethod: "POST" only if agreed; default is GET with fetch SSE
});
window.SAMAJH_AGENT_TRANSPORT = transport;
```

There are **no default endpoint URLs**: missing entries throw `not_configured`.
`streamEvents` reads `text/event-stream` via `fetch` and parses SSE `data:`
JSON payloads (or `event:` names). The current CSP
(`connect-src 'self'`) permits same-origin endpoints only; any cross-origin
engine would need an explicit backend proxy/CSP decision, not a frontend hack.

## Proposed request/response contract

All fields are already normalised defensively by `sarthi-adapter.js`; extra
fields are ignored, missing optional fields become safe defaults.

### `sendMessage(input, options)`

Request:

```json
{
  "conversationId": "string | null",
  "text": "string",
  "attachments": ["attachmentId"],
  "language": "en|hi|mr|ta|te|bn|gu|kn|ml|pa",
  "structuredResponse": { "blockId": "string", "values": { "fieldKey": "value" } }
}
```

`structuredResponse` is only present when the citizen submits a
missing-information form returned by the engine.

Response:

```json
{
  "conversationId": "string",
  "userMessage": { "id": "string", "role": "user", "text": "string", "attachments": [] },
  "assistantMessageId": "string",
  "assistantMessage": { "id": "string", "role": "assistant", "text": "string", "blocks": [] },
  "taskId": "string | null",
  "streaming": true
}
```

- `streaming: true` (default) means the client will call `streamEvents` and
  consume deltas. If `streamEvents` is not implemented, the workspace shows
  the `assistantMessage` (or an honest “no answer returned” note) instead of
  pretending to stream.
- `streaming: false` means `assistantMessage` is final and no stream is opened.
- Errors should use HTTP 4xx/5xx with `{ "error", "code", "retryable" }` or a
  thrown `AgentAdapterError`; the UI maps codes to localised guidance.

### Event schema (`streamEvents`)

The transport may emit events through `onEvent(payload)`, optionally with SSE.
Types (aliases such as `activity_updated` are normalised):

| Event | Payload |
| --- | --- |
| `message.started` | `{ type, messageId, role }` |
| `message.delta` | `{ type, messageId, delta }` |
| `message.completed` | `{ type, message: { id, role, text, blocks, attachments?, sample? } }` |
| `message.failed` | `{ type, message?, error }` |
| `activity.updated` | `{ type, activity: { id, kind, state, label?, detail? } }` |
| `task.updated` | `{ type, task: { taskId, status, label?, detail?, result? } }` |
| `approval.requested` | `{ type, approval: { id, title, summary?, uses?, fields?, consequences?, expiresAt?, sample? } }` |
| `error` | `{ type, error: { code, message, retryable } }` |
| `done` | `{ type, conversationId?, taskId? }` |

Activity `kind` values: `understanding`, `planning`,
`selecting_capabilities`, `requesting_information`, `reading_documents`,
`finding_schemes`, `preparing_forms`, `reviewing_application`,
`awaiting_approval`, `completed`, `failed` (unknown values fall back to a
generic label).

Activity/task states: `pending`, `running`, `completed`, `requires_input`,
`failed`.

### `getConversation(conversationId, options)`

Returns `{ id, conversationId?, title?, messages?, activities?, approvals?, createdAt?, updatedAt? }`
(or `{ conversation: { ... } }`). Messages use the message shape above with
`status: "complete"`.

### `listConversations(options)` (optional)

Returns `{ conversations: [{ id, title, updatedAt?, preview? }] }` or an array.
If the transport omits it, the history panel states that the engine does not
provide conversation history.

### `uploadDocument(file, options)`

`file` is a browser `File` (image or PDF, ≤ 8 MB, max 4 per message). Options
include `conversationId` and `onProgress`. Must return at least
`{ id, name?, mime?, size?, kind?, status?, previewUrl? }`. Local image
object URLs are used only for in-page thumbnails; raw file content is never
stored by the workspace.

### `submitApproval(input, options)`

Request:

```json
{
  "conversationId": "string | null",
  "approvalId": "string",
  "decision": "approve | reject",
  "fields": { "fieldKey": "edited value" }
}
```

Response:

```json
{
  "approvalId": "string",
  "status": "submitted | rejected | pending | requires_input | failed",
  "message": "string",
  "result": {
    "summary": "string",
    "reference": "string",
    "status": "string",
    "details": [{ "label": "string", "value": "string" }]
  }
}
```

The UI displays only what this response actually returns. `submitted` is
labelled as “Received by the engine — not a government confirmation”; the
frontend never invents an application/reference number or claims government
approval. `reject` must not trigger any external action.

### `getTaskStatus(input, options)`

Request `{ conversationId, taskId }`; response `{ taskId, status, label?, detail?, updatedAt?, result? }`.
Used only when the citizen presses “Refresh status”.

## Structured blocks

Assistant messages may carry `blocks` rendered as contextual cards. All text
is escaped and treated as untrusted. The frontend supports:

- `scheme_card` — name, provider, summary, benefits, eligibility, costs,
  forms, where to go, warnings.
- `eligibility_summary` — items with `confirmed` / `uncertain` / `missing`.
- `document_checklist` — `required`, `optional`, `extra`.
- `document_preview` — metadata/summary and an optional safe `previewUrl`.
- `form_preparation` — form name, fields with `filled`/`missing`/`uncertain`,
  notes.
- `next_steps` — steps with an optional `capability` limited to existing
  Samajh tabs (`doc`, `forms`, `track`, `foryou`, `autofill`, `centres`).
  Clicking opens that existing tool via `SAMAJH_OPEN_TAB`.
- `missing_information` — `{ id, title?, note?, fields: [{ key, label, type,
  required, options?, hint?, value? }] }`. Submitting validates required
  fields and calls `sendMessage` with `text` summarising the answers plus
  `structuredResponse: { blockId, values }`.
- `review_approval` — references an approval (by `id`) supplied via
  `approval.requested` or embedded in the block. The UI shows the information
  to be used, consequences, editable fields with missing/uncertain highlights,
  requires an explicit confirmation checkbox before “Approve and continue”,
  and displays the returned result only.

## Privacy and lifecycle

- Conversation state lives only in page memory. Nothing is written to
  `localStorage`, `sessionStorage` or `BroadcastChannel`.
- On `samajh:user` with a different account, logout, `samajh:auth-invalidated`
  or `samajh:account-deleted`, all messages, activities, approvals, drafts,
  attachments and in-flight streams are cleared/aborted; local object URLs are
  revoked. Preview transport memory is also cleared.
- Auto-fill vault data is never read, decrypted or forwarded to the agent
  workspace.
- `prefers-reduced-motion` disables animations; all dynamic text is escaped;
  activity and messages are announced through polite live regions and errors
  through `role="alert"`.

## Local preview

Open the app with `?sarthi_demo=1` to review the states without an engine
(empty conversation, streaming, activity timeline, missing information,
review/approval, task status refresh, error/retry preview). The preview is
clearly labelled “Preview samples only” and every message/card is marked
`sample`. It is not the SARTHI engine.
