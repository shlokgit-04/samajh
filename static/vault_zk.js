/* Samajh Zero-Knowledge Vault UI Controller.
 *
 * Manages:
 * - Public EN/HI/MR document catalogue + unified search (catalogue + unlocked client docs)
 * - Three distinct sections: Stored Documents, New Documents, Upload Other
 * - Keyring setup, one-time Recovery Key display, passphrase/recovery unlock, passphrase & VMK rotation
 * - Local client-side extraction review/edit before AES-256-GCM encryption & upload
 * - Decrypt-on-demand preview/download, metadata/field edits (never re-uploading file blobs), deletion
 * - Vault Access Gateway: 6 separate permission checkboxes, single-use origin-pinned grants,
 *   ciphertext-only Transfer Envelope generation for the Samajh MV3 Browser Extension, audit log.
 */

import { escHtml } from "./safe_md.js";
import {
  DEFAULT_KDF_ITERATIONS,
  MIN_PASSPHRASE_LENGTH,
  buildTransferEnvelope,
  decryptDocumentFields,
  decryptDocumentFile,
  decryptDocumentMeta,
  encryptDocumentPackage,
  rotatePassphrase,
  rotateVmk,
  setupKeyring,
  unlockWithPassphrase,
  unlockWithRecoveryKey,
  updateEncryptedMetaAndFields,
} from "./vault_crypto.js";
import {
  computeExpiryStatus,
  processDocumentLocally,
} from "./vault_extract.js";

const $ = (id) => document.getElementById(id);

const STATUS_LABELS = {
  uploading: { text: "Uploading", cls: "info" },
  processing_locally: { text: "Processing locally", cls: "info" },
  extraction_completed: { text: "Extraction completed", cls: "warn" },
  awaiting_confirmation: { text: "Awaiting user confirmation", cls: "warn" },
  stored: { text: "Encrypted and stored", cls: "ok" },
  processing_failed: { text: "Processing failed", cls: "bad" },
  expired: { text: "Expired", cls: "bad" },
  expiring_soon: { text: "Expiring soon", cls: "warn" },
};

const zk = {
  deps: null,
  catalogue: [],
  categories: [],
  keyring: null,
  vmkKey: null,       // non-extractable CryptoKey held strictly in RAM
  docs: [],           // encrypted records from GET /api/zk-vault/documents (no file blobs)
  decMeta: new Map(), // doc_uuid -> decrypted metadata JSON (RAM only)
  decFields: new Map(), // doc_uuid -> decrypted structured fields JSON (RAM only)
  queue: [],          // local "New Documents" processing/review queue (RAM only)
  selectedReviewId: null,
  activeDocUuid: null,
  activePreviewUrl: null,
  lastGrant: null,
  lastEnvelopeJson: "",
};

function apiJson(path, opts = {}) {
  return zk.deps.api(path, opts);
}
function notify(msg) {
  zk.deps.toast(msg);
}
function currentUser() {
  return zk.deps.getUser();
}

function lockStateToRamOnly() {
  zk.vmkKey = null;
  zk.decMeta.clear();
  zk.decFields.clear();
  zk.lastGrant = null;
  zk.lastEnvelopeJson = "";
  if (zk.activePreviewUrl) {
    URL.revokeObjectURL(zk.activePreviewUrl);
    zk.activePreviewUrl = null;
  }
}

function fmtBytes(n) {
  if (!n) return "0 KB";
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(2)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}

function fmtDate(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso.length <= 10 ? `${iso}T00:00:00` : iso)
      .toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  } catch { return String(iso); }
}

function pill(statusKey, overrideText) {
  const s = STATUS_LABELS[statusKey] || { text: statusKey, cls: "info" };
  return `<span class="zk-pill zk-${s.cls}">${escHtml(overrideText || s.text)}</span>`;
}

function findCatalogueType(docTypeId) {
  return zk.catalogue.find((t) => t.document_type_id === docTypeId) || null;
}

function docDisplayName(doc) {
  const dec = zk.decMeta.get(doc.doc_uuid);
  if (dec && dec.label) return dec.label;
  if (doc.is_custom) return "Custom encrypted document (unlock to view name)";
  const ct = findCatalogueType(doc.document_type_id);
  return ct ? ct.canonical_name : doc.document_type_id;
}

function docEffectiveStatus(doc) {
  const exp = computeExpiryStatus(doc.expires_at);
  if (exp === "expired") return "expired";
  if (exp === "expiring_soon") return "expiring_soon";
  return doc.processing_status || "stored";
}

export function getZkDocStats() {
  const expiring = zk.docs.filter((d) => {
    const s = computeExpiryStatus(d.expires_at);
    return s === "expired" || s === "expiring_soon";
  }).length;
  return { count: zk.docs.length, expiring };
}

function updateDashboardKpis() {
  if (zk.deps?.onZkDocsChanged) {
    const st = getZkDocStats();
    zk.deps.onZkDocsChanged(st.count, st.expiring);
  }
}

// ---------------------------------------------------------------- Catalogue

export async function loadZkCatalogue() {
  try {
    const data = await apiJson("/api/zk-vault/catalogue");
    zk.catalogue = data.document_types || [];
    zk.categories = data.categories || [];
    populateCatalogueSelects();
    renderUnifiedSearch();
  } catch { /* ignore if offline */ }
}

function populateCatalogueSelects() {
  const catFilter = $("zk-cat-filter");
  if (catFilter) {
    const prev = catFilter.value;
    catFilter.innerHTML = `<option value="">All categories</option>` +
      zk.categories.map((c) => `<option value="${escHtml(c.id)}">${escHtml(c.label)}</option>`).join("");
    if (prev) catFilter.value = prev;
  }
  const otherCat = $("zk-other-category");
  if (otherCat) {
    otherCat.innerHTML = zk.categories
      .map((c) => `<option value="${escHtml(c.id)}" ${c.id === "other" ? "selected" : ""}>${escHtml(c.label)}</option>`)
      .join("");
  }
  const typeSel = $("zk-upload-type");
  if (typeSel) {
    const prev = typeSel.value;
    typeSel.innerHTML = `<option value="">Choose document type…</option>` +
      zk.catalogue.map((t) => `<option value="${escHtml(t.document_type_id)}">${escHtml(t.canonical_name)} (${escHtml(t.category_label)})</option>`).join("");
    if (prev) typeSel.value = prev;
  }
}

// ---------------------------------------------------------------- Keyring & Docs Sync

export async function refreshZkVault() {
  const user = currentUser();
  const signedOut = $("zk-signed-out");
  const signedIn = $("zk-signed-in");
  if (!user) {
    lockStateToRamOnly();
    zk.keyring = null;
    zk.docs = [];
    if (signedOut) signedOut.hidden = false;
    if (signedIn) signedIn.hidden = true;
    renderUnifiedSearch();
    return;
  }
  if (signedOut) signedOut.hidden = true;
  if (signedIn) signedIn.hidden = false;

  try {
    const [krData, docData] = await Promise.all([
      apiJson("/api/zk-vault/keyring"),
      apiJson("/api/zk-vault/documents"),
    ]);
    zk.keyring = krData.configured ? krData.keyring : null;
    zk.docs = docData.documents || [];
    if (zk.vmkKey && zk.keyring) {
      await decryptAllMetadata();
    }
    renderKeyringUI();
    renderUnifiedSearch();
    renderStoredDocs();
    renderNewQueue();
    populateGatewayDocSelect();
    refreshZkAudit();
    updateDashboardKpis();
  } catch (err) {
    notify(err.message || "Could not load Zero-Knowledge Vault.");
  }
}

async function decryptAllMetadata() {
  const user = currentUser();
  if (!user || !zk.vmkKey) return;
  for (const doc of zk.docs) {
    if (!zk.decMeta.has(doc.doc_uuid)) {
      try {
        const meta = await decryptDocumentMeta(user.id, zk.vmkKey, doc);
        zk.decMeta.set(doc.doc_uuid, meta);
      } catch {
        zk.decMeta.set(doc.doc_uuid, { label: "[Unable to decrypt — key mismatch or tampered data]", error: true });
      }
    }
  }
}

function renderKeyringUI() {
  const setupCard = $("zk-setup-card");
  const unlockCard = $("zk-unlock-card");
  const unlockedBar = $("zk-unlocked-bar");
  const rotatePanel = $("zk-rotate-panel");
  const statusPill = $("zk-lock-pill");
  const versionText = $("zk-key-version");

  if (!zk.keyring) {
    if (setupCard) setupCard.hidden = false;
    if (unlockCard) unlockCard.hidden = true;
    if (unlockedBar) unlockedBar.hidden = true;
    if (rotatePanel) rotatePanel.hidden = true;
    if (statusPill) { statusPill.textContent = "Not initialized"; statusPill.className = "zk-pill zk-warn"; }
    return;
  }
  if (!zk.vmkKey) {
    if (setupCard) setupCard.hidden = true;
    if (unlockCard) unlockCard.hidden = false;
    if (unlockedBar) unlockedBar.hidden = true;
    if (rotatePanel) rotatePanel.hidden = true;
    if (statusPill) { statusPill.textContent = "Locked"; statusPill.className = "zk-pill zk-warn"; }
    return;
  }
  if (setupCard) setupCard.hidden = true;
  if (unlockCard) unlockCard.hidden = true;
  if (unlockedBar) unlockedBar.hidden = false;
  if (versionText) versionText.textContent = `Key v${zk.keyring.key_version} · PBKDF2-SHA256 (${Number(zk.keyring.kdf_iterations).toLocaleString("en-IN")} rounds)`;
  if (statusPill) { statusPill.textContent = "Unlocked in RAM"; statusPill.className = "zk-pill zk-ok"; }
}

// ---------------------------------------------------------------- Unified Search

function matchesCatalogue(item, needle, category) {
  if (category && item.category_id !== category) return false;
  if (!needle) return true;
  const hay = [
    item.document_type_id,
    item.canonical_name,
    item.category_label,
    item.document_code,
    item.description,
    ...(item.aliases || []),
  ].join(" ").toLowerCase();
  return hay.includes(needle);
}

function renderUnifiedSearch() {
  const host = $("zk-search-results");
  if (!host) return;
  const rawQ = ($("zk-unified-search")?.value || "").trim();
  const needle = rawQ.toLowerCase();
  const category = $("zk-cat-filter")?.value || "";

  // Show compact catalogue browse grid even when query is empty (if category chosen or first load).
  const catMatches = zk.catalogue.filter((t) => matchesCatalogue(t, needle, category));

  // Client-side match against unlocked stored documents (never sent to server).
  const storedMatches = zk.docs.filter((d) => {
    if (category) {
      const ct = findCatalogueType(d.document_type_id);
      const decMeta = zk.decMeta.get(d.doc_uuid);
      const docCat = decMeta?.category_id || ct?.category_id || "other";
      if (docCat !== category) return false;
    }
    if (!needle) return false;
    const dec = zk.decMeta.get(d.doc_uuid);
    const ct = findCatalogueType(d.document_type_id);
    const hay = [
      dec?.label || "",
      dec?.notes || "",
      dec?.custom_type_name || "",
      ct?.canonical_name || "",
      ct?.document_code || "",
      ...(ct?.aliases || []),
    ].join(" ").toLowerCase();
    return hay.includes(needle);
  });

  if (!rawQ && !category) {
    // Show clean featured quick-pick chips instead of dumping all 25 cards unprompted.
    const featured = ["aadhaar-card", "pan-card", "income-certificate", "caste-certificate", "domicile-certificate", "ssc-marksheet", "hsc-marksheet", "bank-passbook"]
      .map(findCatalogueType)
      .filter(Boolean);
    host.innerHTML = `<div class="zk-quick-row">
      <span class="mono small muted">Popular types:</span>
      ${featured.map((t) => `<button type="button" class="zk-chip" data-zk-pick-type="${escHtml(t.document_type_id)}">${escHtml(t.canonical_name)}</button>`).join("")}
      <span class="muted small">· Search in English, हिंदी, or मराठी (${zk.catalogue.length} catalogue types)</span>
    </div>`;
    return;
  }

  // Case C: No catalogue entry and no stored doc match.
  if (!catMatches.length && !storedMatches.length) {
    host.innerHTML = `<div class="zk-search-empty">
      <p><strong>No document type found</strong> for “${escHtml(rawQ)}”.</p>
      <p class="muted small">Add it under Upload Other as a custom document. Custom entries are never labelled as verified government document types.</p>
      <button type="button" class="primary-btn btn-sm" id="zk-add-other-from-search">Add Other Document</button>
    </div>`;
    $("zk-add-other-from-search")?.addEventListener("click", () => {
      if ($("zk-other-name")) $("zk-other-name").value = rawQ;
      $("zk-other-section")?.scrollIntoView({ behavior: "smooth", block: "center" });
      $("zk-other-name")?.focus();
    });
    return;
  }

  const cards = [];
  const renderedDocIds = new Set();

  // Case A & Case B for catalogue matches.
  for (const t of catMatches.slice(0, 12)) {
    const owned = zk.docs.filter((d) => d.document_type_id === t.document_type_id && !d.is_custom);
    owned.forEach((d) => renderedDocIds.add(d.doc_uuid));
    if (owned.length) {
      cards.push(`<article class="zk-result-card has-doc">
        <div class="card-top">
          <span class="mono small muted">${escHtml(t.category_label)} · ${escHtml(t.document_code)}</span>
          ${pill("stored", `${owned.length} stored`)}
        </div>
        <h4>${escHtml(t.canonical_name)}</h4>
        <div class="zk-mini-list">
          ${owned.map((d) => {
            const st = docEffectiveStatus(d);
            return `<div class="zk-mini-row">
              <span>${escHtml(docDisplayName(d))} ${pill(st)}</span>
              <span class="zk-mini-actions">
                <button type="button" class="link-btn" data-zk-open="${escHtml(d.doc_uuid)}" ${zk.vmkKey ? "" : "disabled"}>Open</button>
                <button type="button" class="link-btn" data-zk-bridge="${escHtml(d.doc_uuid)}" ${zk.vmkKey ? "" : "disabled"}>Autofill</button>
                <button type="button" class="link-btn danger" data-zk-del="${escHtml(d.doc_uuid)}">Delete</button>
              </span>
            </div>`;
          }).join("")}
        </div>
        <div class="result-tools">
          <button type="button" class="tool-btn btn-sm" data-zk-pick-type="${escHtml(t.document_type_id)}">Upload another copy</button>
        </div>
      </article>`);
    } else {
      cards.push(`<article class="zk-result-card">
        <div class="card-top">
          <span class="mono small muted">${escHtml(t.category_label)} · ${escHtml(t.document_code)}</span>
          <span class="zk-pill zk-muted">No document stored yet</span>
        </div>
        <h4>${escHtml(t.canonical_name)}</h4>
        <p class="muted small">${escHtml(t.description)}</p>
        <div class="result-tools">
          <button type="button" class="primary-btn btn-sm" data-zk-pick-type="${escHtml(t.document_type_id)}">Upload</button>
        </div>
      </article>`);
    }
  }

  // Also include matching custom stored documents (Case B for Upload Other).
  for (const d of storedMatches) {
    if (renderedDocIds.has(d.doc_uuid)) continue;
    const dec = zk.decMeta.get(d.doc_uuid);
    cards.push(`<article class="zk-result-card has-doc">
      <div class="card-top">
        <span class="mono small muted">Custom · Unverified type</span>
        ${pill(docEffectiveStatus(d))}
      </div>
      <h4>${escHtml(docDisplayName(d))}</h4>
      ${dec?.custom_type_name ? `<p class="muted small">${escHtml(dec.custom_type_name)}</p>` : ""}
      <div class="result-tools">
        <button type="button" class="link-btn" data-zk-open="${escHtml(d.doc_uuid)}" ${zk.vmkKey ? "" : "disabled"}>Open</button>
        <button type="button" class="link-btn" data-zk-bridge="${escHtml(d.doc_uuid)}" ${zk.vmkKey ? "" : "disabled"}>Autofill</button>
        <button type="button" class="link-btn danger" data-zk-del="${escHtml(d.doc_uuid)}">Delete</button>
      </div>
    </article>`);
  }

  host.innerHTML = `<div class="zk-results-grid">${cards.join("")}</div>`;
}

// ---------------------------------------------------------------- Section A: Stored Documents

function renderStoredDocs() {
  const host = $("zk-stored-list");
  if (!host) return;
  const countEl = $("zk-stored-count");
  if (countEl) countEl.textContent = String(zk.docs.length);

  if (!zk.docs.length) {
    host.innerHTML = `<p class="muted small">No encrypted documents stored yet. Search a document type above or upload a custom document below.</p>`;
    return;
  }

  host.innerHTML = zk.docs.map((d) => {
    const ct = findCatalogueType(d.document_type_id);
    const dec = zk.decMeta.get(d.doc_uuid);
    const st = docEffectiveStatus(d);
    const typeLabel = d.is_custom
      ? `Custom (unverified)${dec?.custom_type_name ? ` · ${dec.custom_type_name}` : ""}`
      : (ct ? `${ct.canonical_name} · ${ct.document_code}` : d.document_type_id);
    const unlockedActions = zk.vmkKey
      ? `<button type="button" class="link-btn" data-zk-open="${escHtml(d.doc_uuid)}">Preview / edit</button>
         <button type="button" class="link-btn" data-zk-dl="${escHtml(d.doc_uuid)}">Download</button>
         <button type="button" class="link-btn" data-zk-bridge="${escHtml(d.doc_uuid)}">Autofill bridge</button>`
      : `<span class="muted small">Unlock Vault to view or autofill</span>`;
    return `<article class="vault-card zk-doc-card">
      <div class="card-top">
        <span class="mono small muted">${escHtml(d.mime_class.toUpperCase())} · ${escHtml(fmtBytes(d.size_bytes))} · v${d.key_version}</span>
        ${pill(st)}
      </div>
      <h3>${escHtml(docDisplayName(d))}</h3>
      <p class="muted small">${escHtml(typeLabel)}</p>
      ${d.expires_at ? `<p class="mono small">Expiry: ${escHtml(fmtDate(d.expires_at))}</p>` : ""}
      <div class="result-tools">
        ${unlockedActions}
        <button type="button" class="link-btn danger" data-zk-del="${escHtml(d.doc_uuid)}">Delete</button>
      </div>
    </article>`;
  }).join("");
}

// ---------------------------------------------------------------- Section B: New Documents Queue & Local Review

function renderNewQueue() {
  const host = $("zk-new-list");
  if (!host) return;
  const pending = zk.queue.filter((q) => q.status !== "dismissed");
  const countEl = $("zk-new-count");
  if (countEl) countEl.textContent = String(pending.filter((q) => q.status !== "stored").length);

  if (!pending.length) {
    host.innerHTML = `<p class="muted small">No documents pending local extraction or confirmation. Choose a file above to process locally inside your browser.</p>`;
    renderReviewCard();
    return;
  }

  host.innerHTML = pending.map((q) => `
    <div class="zk-queue-row ${zk.selectedReviewId === q.localId ? "is-selected" : ""}">
      <div class="zk-queue-main">
        <strong>${escHtml(q.label || q.fileName)}</strong>
        <span class="muted small">${escHtml(q.isCustom ? `Custom (${q.customTypeName || "Other"})` : (q.docTypeDef?.canonical_name || q.documentTypeId))} · ${escHtml(fmtBytes(q.sizeBytes))}</span>
        ${q.error ? `<p class="adm-err small">${escHtml(q.error)}</p>` : ""}
      </div>
      <div class="zk-queue-actions">
        ${pill(q.status)}
        ${(q.status === "awaiting_confirmation" || q.status === "extraction_completed")
          ? `<button type="button" class="primary-btn btn-sm" data-zk-review="${escHtml(q.localId)}">Review &amp; encrypt</button>`
          : ""}
        <button type="button" class="link-btn danger" data-zk-qremove="${escHtml(q.localId)}">Dismiss</button>
      </div>
    </div>
  `).join("");

  renderReviewCard();
}

function renderReviewCard() {
  const host = $("zk-review-card");
  if (!host) return;
  const item = zk.queue.find((q) => q.localId === zk.selectedReviewId && (q.status === "awaiting_confirmation" || q.status === "extraction_completed"));
  if (!item) {
    host.hidden = true;
    host.innerHTML = "";
    return;
  }

  const schemaFields = item.docTypeDef?.fields?.length
    ? item.docTypeDef.fields
    : Object.keys(item.extracted.fields).map((k) => ({ key: k, label: k.replace(/_/g, " "), sensitive: /aadhaar|pan|account|ifsc|passport|licence|epic|udid/i.test(k) }));

  const warningsHtml = [
    ...(item.extracted.notes || []).map((n) => `<p class="small">${escHtml(n)}</p>`),
    ...(item.extracted.warnings || []).map((w) => `<p class="redflag small">${escHtml(w)}</p>`),
    item.extracted.maskedTypes?.length
      ? `<p class="small"><strong>Masked locally before review:</strong> ${escHtml(item.extracted.maskedTypes.join(", "))}</p>`
      : "",
    item.isCustom
      ? `<p class="small"><strong>Notice:</strong> Saved as an unverified custom document type.</p>`
      : "",
  ].filter(Boolean).join("");

  host.hidden = false;
  host.innerHTML = `
    <div class="zk-review-head">
      <div>
        <h3>Review locally extracted fields</h3>
        <p class="muted small">Verify or edit every value before AES-256-GCM encryption. Nothing has left your browser yet.</p>
      </div>
      ${pill("awaiting_confirmation")}
    </div>
    ${warningsHtml ? `<div class="privacy-box small">${warningsHtml}</div>` : ""}
    <form id="zk-confirm-encrypt-form" class="auth-form">
      <div class="form-row two">
        <label>Document label
          <input id="zk-rev-label" type="text" maxlength="120" value="${escHtml(item.label)}" required />
        </label>
        <label>Expiry date (optional)
          <input id="zk-rev-expiry" type="date" value="${escHtml(item.extracted.expiryDate || "")}" />
        </label>
      </div>
      <div class="zk-fields-grid">
        ${schemaFields.map((f) => {
          const val = item.extracted.fields[f.key] ?? "";
          return `<label class="${f.sensitive ? "zk-sensitive-field" : ""}">
            <span>${escHtml(f.label)}${f.sensitive ? " (keep masked)" : ""}</span>
            <input type="text" data-zk-field="${escHtml(f.key)}" maxlength="240" value="${escHtml(val)}" autocomplete="off" />
          </label>`;
        }).join("")}
      </div>
      <label>Private notes (encrypted client-side, optional)
        <input id="zk-rev-notes" type="text" maxlength="400" placeholder="Optional personal note" />
      </label>
      <div class="head-actions">
        <button type="submit" class="primary-btn" id="zk-commit-btn">Confirm, Encrypt &amp; Store</button>
        <button type="button" class="link-btn" id="zk-cancel-review">Cancel</button>
      </div>
    </form>
  `;

  $("zk-cancel-review")?.addEventListener("click", () => {
    zk.selectedReviewId = null;
    renderReviewCard();
  });

  $("zk-confirm-encrypt-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const user = currentUser();
    if (!user || !zk.keyring || !zk.vmkKey) {
      notify("Unlock your Zero-Knowledge Vault first.");
      return;
    }
    const btn = $("zk-commit-btn");
    if (btn) btn.disabled = true;
    const fields = {};
    host.querySelectorAll("[data-zk-field]").forEach((inp) => {
      const v = inp.value.trim();
      if (v) fields[inp.dataset.zkField] = v;
    });
    const label = $("zk-rev-label").value.trim() || item.fileName;
    const expiry = $("zk-rev-expiry").value || null;
    const notes = $("zk-rev-notes").value.trim();

    const meta = {
      label,
      original_file_name: item.fileName,
      mime_type: item.extracted.mimeType,
      category_id: item.isCustom ? item.customCategoryId : (item.docTypeDef?.category_id || "other"),
      custom_type_name: item.isCustom ? item.customTypeName : "",
      notes,
      detected_lang: item.extracted.detectedLang,
      needs_local_ocr: item.extracted.needsLocalOcr,
      masked_types: item.extracted.maskedTypes,
      is_verified_govt_type: !item.isCustom,
    };

    try {
      item.status = "uploading";
      renderNewQueue();

      const t0 = performance.now();
      const pkg = await encryptDocumentPackage({
        userId: user.id,
        vmkKey: zk.vmkKey,
        keyVersion: Number(zk.keyring.key_version),
        docTypeId: item.isCustom ? "other" : item.documentTypeId,
        isCustom: item.isCustom,
        schemaVersion: Number(item.docTypeDef?.extraction_schema_version || 1),
        mimeClass: item.extracted.mimeClass,
        fileBytes: item.fileBytes,
        structuredFields: fields,
        meta,
        processingStatus: "stored",
        expiresAt: expiry,
      });
      const encMs = Math.round(performance.now() - t0);

      const res = await apiJson("/api/zk-vault/documents", { method: "POST", body: pkg });
      item.status = "stored";
      item.fileBytes = null; // drop plaintext bytes from RAM immediately
      zk.selectedReviewId = null;
      zk.decMeta.set(res.document.doc_uuid, meta);
      zk.decFields.set(res.document.doc_uuid, fields);
      notify(`Encrypted locally (${encMs} ms) and stored as ciphertext.`);
      await refreshZkVault();
    } catch (err) {
      item.status = "processing_failed";
      item.error = err.message || "Encryption or upload failed.";
      renderNewQueue();
      notify(item.error);
    } finally {
      if (btn) btn.disabled = false;
    }
  });
}

async function queueFileForLocalExtraction({ file, documentTypeId, isCustom = false, customTypeName = "", customCategoryId = "other" }) {
  if (!currentUser()) { zk.deps.openAuth("login"); return; }
  if (!zk.keyring || !zk.vmkKey) {
    notify("Initialize and unlock your Zero-Knowledge Vault before uploading.");
    $("zk-setup-card")?.scrollIntoView({ behavior: "smooth", block: "center" });
    $("zk-unlock-card")?.scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }
  if (!file) return;

  const docTypeDef = isCustom ? null : findCatalogueType(documentTypeId);
  const localId = `q-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const entry = {
    localId,
    fileName: file.name || "document",
    label: isCustom ? (customTypeName || file.name) : `${docTypeDef?.canonical_name || documentTypeId}`,
    documentTypeId: isCustom ? "other" : documentTypeId,
    isCustom,
    customTypeName,
    customCategoryId,
    docTypeDef,
    sizeBytes: file.size || 0,
    fileBytes: null,
    status: "processing_locally",
    extracted: null,
    error: "",
  };
  zk.queue.unshift(entry);
  renderNewQueue();

  try {
    const buf = new Uint8Array(await file.arrayBuffer());
    const extracted = await processDocumentLocally(buf, file.name, docTypeDef);
    entry.fileBytes = buf;
    entry.extracted = extracted;
    entry.sizeBytes = extracted.sizeBytes;
    entry.status = "awaiting_confirmation";
    zk.selectedReviewId = localId;
    renderNewQueue();
    $("zk-review-card")?.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    entry.status = "processing_failed";
    entry.error = err.message || "Local validation or extraction failed.";
    renderNewQueue();
    notify(entry.error);
  }
}

// ---------------------------------------------------------------- Stored Doc Modal (Decrypt-on-demand)

async function openZkDocModal(docUuid) {
  const user = currentUser();
  if (!user || !zk.vmkKey) { notify("Unlock your Vault first."); return; }
  const doc = zk.docs.find((d) => d.doc_uuid === docUuid);
  if (!doc) return;
  zk.activeDocUuid = docUuid;

  const modal = $("zk-doc-overlay");
  const prev = $("zk-doc-preview");
  const fieldsHost = $("zk-doc-fields-host");
  if (prev) prev.innerHTML = `<p class="muted small">Decrypting locally in your browser…</p>`;
  if (fieldsHost) fieldsHost.innerHTML = "";
  if (modal) modal.hidden = false;
  document.body.classList.add("overlay-open");

  try {
    // Load metadata + structured fields (compact), and file blob only when previewing.
    const meta = zk.decMeta.get(docUuid) || await decryptDocumentMeta(user.id, zk.vmkKey, doc);
    const fields = await decryptDocumentFields(user.id, zk.vmkKey, doc);
    zk.decMeta.set(docUuid, meta);
    zk.decFields.set(docUuid, fields);

    const ct = findCatalogueType(doc.document_type_id);
    const schemaFields = ct?.fields?.length
      ? ct.fields
      : Object.keys(fields).map((k) => ({ key: k, label: k.replace(/_/g, " "), sensitive: false }));

    $("zk-m-title").textContent = meta.label || "Encrypted document";
    $("zk-m-label").value = meta.label || "";
    $("zk-m-expiry").value = doc.expires_at || "";
    $("zk-m-notes").value = meta.notes || "";
    $("zk-m-type-badge").textContent = doc.is_custom
      ? `Custom (unverified): ${meta.custom_type_name || "Other"}`
      : (ct ? `${ct.canonical_name} · ${ct.document_code}` : doc.document_type_id);

    fieldsHost.innerHTML = schemaFields.map((f) => `
      <label class="${f.sensitive ? "zk-sensitive-field" : ""}">
        <span>${escHtml(f.label)}</span>
        <input type="text" data-zk-edit-field="${escHtml(f.key)}" maxlength="240" value="${escHtml(fields[f.key] ?? "")}" autocomplete="off" />
      </label>
    `).join("");

    const fileRes = await apiJson(`/api/zk-vault/documents/${encodeURIComponent(docUuid)}/file`);
    const plainBytes = await decryptDocumentFile(user.id, zk.vmkKey, fileRes.document);
    if (zk.activePreviewUrl) URL.revokeObjectURL(zk.activePreviewUrl);
    const blob = new Blob([plainBytes], { type: meta.mime_type || (doc.mime_class === "pdf" ? "application/pdf" : "image/png") });
    zk.activePreviewUrl = URL.createObjectURL(blob);
    if (doc.mime_class === "pdf") {
      prev.innerHTML = `<iframe title="Decrypted PDF preview" class="vdoc-iframe" src="${zk.activePreviewUrl}" sandbox=""></iframe>`;
    } else {
      prev.innerHTML = `<img alt="Decrypted document preview" class="vdoc-img" src="${zk.activePreviewUrl}" />`;
    }
  } catch (err) {
    if (prev) prev.innerHTML = `<p class="adm-err small">${escHtml(err.message || "Decryption failed (tampered ciphertext or wrong key).")}</p>`;
  }
}

function closeZkDocModal() {
  const modal = $("zk-doc-overlay");
  if (modal) modal.hidden = true;
  document.body.classList.remove("overlay-open");
  if (zk.activePreviewUrl) {
    URL.revokeObjectURL(zk.activePreviewUrl);
    zk.activePreviewUrl = null;
  }
}

async function downloadZkDecrypted(docUuid) {
  const user = currentUser();
  if (!user || !zk.vmkKey) { notify("Unlock your Vault first."); return; }
  try {
    const fileRes = await apiJson(`/api/zk-vault/documents/${encodeURIComponent(docUuid)}/file`);
    const meta = zk.decMeta.get(docUuid) || await decryptDocumentMeta(user.id, zk.vmkKey, fileRes.document);
    const plainBytes = await decryptDocumentFile(user.id, zk.vmkKey, fileRes.document);
    const blob = new Blob([plainBytes], { type: meta.mime_type || "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = meta.original_file_name || `samajh-${docUuid}.${fileRes.document.mime_class}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  } catch (err) {
    notify(err.message || "Download or decryption failed.");
  }
}

// ---------------------------------------------------------------- Vault Access Gateway & Bridge

function populateGatewayDocSelect() {
  const sel = $("zk-gw-doc");
  if (!sel) return;
  const prev = sel.value;
  sel.innerHTML = `<option value="">Select encrypted document…</option>` +
    zk.docs.map((d) => `<option value="${escHtml(d.doc_uuid)}">${escHtml(docDisplayName(d))}</option>`).join("");
  if (prev && zk.docs.some((d) => d.doc_uuid === prev)) sel.value = prev;
  renderGatewayFieldChecks();
}

async function renderGatewayFieldChecks() {
  const host = $("zk-gw-fields");
  const previewHost = $("zk-gw-preview");
  if (!host) return;
  const docUuid = $("zk-gw-doc")?.value || "";
  if (!docUuid || !zk.vmkKey) {
    host.innerHTML = `<p class="muted small">${docUuid ? "Unlock Vault to select extracted fields." : "Pick a document to inspect its available structured fields."}</p>`;
    if (previewHost) previewHost.innerHTML = "";
    return;
  }
  const user = currentUser();
  const doc = zk.docs.find((d) => d.doc_uuid === docUuid);
  if (!doc || !user) return;
  try {
    let fields = zk.decFields.get(docUuid);
    if (!fields) {
      fields = await decryptDocumentFields(user.id, zk.vmkKey, doc);
      zk.decFields.set(docUuid, fields);
    }
    const keys = Object.keys(fields).filter((k) => fields[k]);
    if (!keys.length) {
      host.innerHTML = `<p class="muted small">No extracted fields saved for this document yet. Open it to add structured fields first.</p>`;
      return;
    }
    host.innerHTML = keys.map((k) => `
      <label class="inline-check zk-field-check">
        <input type="checkbox" data-gw-field="${escHtml(k)}" checked />
        <span><strong>${escHtml(k.replace(/_/g, " "))}</strong> <span class="mono small muted">(${escHtml(String(fields[k]).slice(0, 40))})</span></span>
      </label>
    `).join("");
    updateGatewayPreview();
  } catch (err) {
    host.innerHTML = `<p class="adm-err small">${escHtml(err.message || "Could not decrypt fields.")}</p>`;
  }
}

function updateGatewayPreview() {
  const host = $("zk-gw-preview");
  if (!host) return;
  const docUuid = $("zk-gw-doc")?.value || "";
  const origin = ($("zk-gw-origin")?.value || "").trim();
  const fields = zk.decFields.get(docUuid) || {};
  const chosen = [...document.querySelectorAll("[data-gw-field]:checked")].map((el) => el.dataset.gwField);
  if (!docUuid || !chosen.length) {
    host.innerHTML = "";
    return;
  }
  host.innerHTML = `<div class="privacy-box small">
    <strong>Transfer preview:</strong> Destination <code>${escHtml(origin || "(enter origin)")}</code> · Selected fields (${chosen.length}):
    ${chosen.map((k) => `<code>${escHtml(k)}</code>`).join(", ")}. Full document file is NOT included.
  </div>`;
}

async function refreshZkAudit() {
  const host = $("zk-audit-list");
  if (!host || !currentUser()) return;
  try {
    const data = await apiJson("/api/zk-vault/audit");
    const evs = data.events || [];
    host.innerHTML = evs.length
      ? evs.slice(0, 20).map((e) => `<div class="adm-log-row">
          <span class="mono small">${escHtml(e.at)}</span>
          <strong>${escHtml(e.outcome)}</strong>
          <span class="muted small">${escHtml(e.purpose)}${e.destination_origin ? ` · ${escHtml(e.destination_origin)}` : ""}</span>
          ${e.field_names?.length ? `<span class="mono small">[${escHtml(e.field_names.join(", "))}]</span>` : ""}
        </div>`).join("")
      : `<p class="muted small">No Zero-Knowledge Vault audit events yet.</p>`;
  } catch { /* ignore */ }
}

// ---------------------------------------------------------------- Event Wiring

export function initZkVault(deps) {
  zk.deps = deps;

  // Unified search + category filter
  let searchTimer = null;
  $("zk-unified-search")?.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderUnifiedSearch, 90);
  });
  $("zk-cat-filter")?.addEventListener("change", renderUnifiedSearch);

  // Pick a type from search results -> focus upload input
  $("panel-vault")?.addEventListener("click", (e) => {
    const pickBtn = e.target.closest("[data-zk-pick-type]");
    if (pickBtn) {
      const typeId = pickBtn.dataset.zkPickType;
      if ($("zk-upload-type")) $("zk-upload-type").value = typeId;
      $("zk-upload-file")?.focus();
      $("zk-upload-section")?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    const openBtn = e.target.closest("[data-zk-open]");
    if (openBtn) { openZkDocModal(openBtn.dataset.zkOpen); return; }
    const dlBtn = e.target.closest("[data-zk-dl]");
    if (dlBtn) { downloadZkDecrypted(dlBtn.dataset.zkDl); return; }
    const bridgeBtn = e.target.closest("[data-zk-bridge]");
    if (bridgeBtn) {
      if ($("zk-gw-doc")) $("zk-gw-doc").value = bridgeBtn.dataset.zkBridge;
      renderGatewayFieldChecks();
      $("zk-gateway-card")?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    const delBtn = e.target.closest("[data-zk-del]");
    if (delBtn) {
      if (!window.confirm("Permanently delete this encrypted document from Vault?")) return;
      apiJson(`/api/zk-vault/documents/${encodeURIComponent(delBtn.dataset.zkDel)}`, { method: "DELETE" })
        .then(() => {
          zk.decMeta.delete(delBtn.dataset.zkDel);
          zk.decFields.delete(delBtn.dataset.zkDel);
          notify("Encrypted document deleted.");
          refreshZkVault();
        })
        .catch((err) => notify(err.message));
      return;
    }
    const revBtn = e.target.closest("[data-zk-review]");
    if (revBtn) {
      zk.selectedReviewId = revBtn.dataset.zkReview;
      renderNewQueue();
      $("zk-review-card")?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    const rmBtn = e.target.closest("[data-zk-qremove]");
    if (rmBtn) {
      const idx = zk.queue.findIndex((q) => q.localId === rmBtn.dataset.zkQremove);
      if (idx >= 0) {
        if (zk.queue[idx].fileBytes) zk.queue[idx].fileBytes.fill(0);
        zk.queue.splice(idx, 1);
        if (zk.selectedReviewId === rmBtn.dataset.zkQremove) zk.selectedReviewId = null;
        renderNewQueue();
      }
    }
  });

  // Setup keyring
  $("zk-setup-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const user = currentUser();
    if (!user) return;
    const p1 = $("zk-setup-pw").value;
    const p2 = $("zk-setup-pw2").value;
    const ack = $("zk-setup-ack").checked;
    const errEl = $("zk-setup-err");
    if (errEl) errEl.hidden = true;
    if (p1.length < MIN_PASSPHRASE_LENGTH) {
      if (errEl) { errEl.textContent = `Use at least ${MIN_PASSPHRASE_LENGTH} characters.`; errEl.hidden = false; }
      return;
    }
    if (p1 !== p2) {
      if (errEl) { errEl.textContent = "Passphrases do not match."; errEl.hidden = false; }
      return;
    }
    if (!ack) {
      if (errEl) { errEl.textContent = "Please confirm you understand key-loss permanence."; errEl.hidden = false; }
      return;
    }
    const btn = $("zk-setup-btn");
    if (btn) btn.disabled = true;
    try {
      const { keyringPayload, vmkKey, recoveryKeyFormatted } = await setupKeyring(user.id, p1, DEFAULT_KDF_ITERATIONS);
      await apiJson("/api/zk-vault/keyring", { method: "PUT", body: keyringPayload });
      zk.keyring = keyringPayload;
      zk.vmkKey = vmkKey;
      $("zk-setup-form").reset();
      // Show one-time Recovery Key modal.
      $("zk-recovery-code").textContent = recoveryKeyFormatted;
      $("zk-recovery-saved").checked = false;
      $("zk-recovery-done").disabled = true;
      $("zk-recovery-overlay").hidden = false;
      document.body.classList.add("overlay-open");
      renderKeyringUI();
      notify("Zero-Knowledge Vault initialized.");
    } catch (err) {
      if (errEl) { errEl.textContent = err.message; errEl.hidden = false; }
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  $("zk-recovery-copy")?.addEventListener("click", async () => {
    const code = $("zk-recovery-code")?.textContent || "";
    try { await navigator.clipboard.writeText(code); notify("Recovery Key copied. Store it offline."); } catch { notify("Select and copy the Recovery Key manually."); }
  });
  $("zk-recovery-saved")?.addEventListener("change", (e) => {
    if ($("zk-recovery-done")) $("zk-recovery-done").disabled = !e.target.checked;
  });
  $("zk-recovery-done")?.addEventListener("click", () => {
    $("zk-recovery-code").textContent = "";
    $("zk-recovery-overlay").hidden = true;
    document.body.classList.remove("overlay-open");
  });

  // Unlock with passphrase or recovery key
  $("zk-unlock-mode")?.addEventListener("change", (e) => {
    const useRec = e.target.checked;
    $("zk-unlock-pw-wrap").hidden = useRec;
    $("zk-unlock-rec-wrap").hidden = !useRec;
  });

  $("zk-unlock-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const user = currentUser();
    if (!user || !zk.keyring) return;
    const useRec = $("zk-unlock-mode")?.checked;
    const errEl = $("zk-unlock-err");
    if (errEl) errEl.hidden = true;
    const btn = $("zk-unlock-btn");
    if (btn) btn.disabled = true;
    try {
      const vmk = useRec
        ? await unlockWithRecoveryKey(user.id, $("zk-unlock-rec").value, zk.keyring)
        : await unlockWithPassphrase(user.id, $("zk-unlock-pw").value, zk.keyring);
      zk.vmkKey = vmk;
      $("zk-unlock-form").reset();
      await decryptAllMetadata();
      renderKeyringUI();
      renderUnifiedSearch();
      renderStoredDocs();
      populateGatewayDocSelect();
      notify("Zero-Knowledge Vault unlocked in memory.");
    } catch (err) {
      if (errEl) { errEl.textContent = err.message; errEl.hidden = false; }
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  $("zk-lock-btn")?.addEventListener("click", () => {
    lockStateToRamOnly();
    renderKeyringUI();
    renderUnifiedSearch();
    renderStoredDocs();
    populateGatewayDocSelect();
    notify("Vault locked. Keys cleared from memory.");
  });

  $("zk-rotate-toggle")?.addEventListener("click", () => {
    const panel = $("zk-rotate-panel");
    if (panel) panel.hidden = !panel.hidden;
  });

  $("zk-rotate-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const user = currentUser();
    if (!user || !zk.keyring) return;
    const cur = $("zk-rot-current").value;
    const next = $("zk-rot-new").value;
    const mode = $("zk-rot-mode").value;
    const btn = $("zk-rot-submit");
    if (btn) btn.disabled = true;
    try {
      let res;
      if (mode === "vmk") {
        res = await rotateVmk(user.id, cur, next, zk.keyring, zk.docs);
        await apiJson("/api/zk-vault/keyring", { method: "PUT", body: res.keyringPayload });
        for (const rw of res.rewrapped) {
          await apiJson(`/api/zk-vault/documents/${encodeURIComponent(rw.doc_uuid)}`, {
            method: "PATCH",
            body: {
              encrypted_key_envelope: rw.encrypted_key_envelope,
              key_iv: rw.key_iv,
              key_version: rw.key_version,
            },
          });
        }
      } else {
        res = await rotatePassphrase(user.id, cur, next, zk.keyring, mode === "recovery");
        await apiJson("/api/zk-vault/keyring", { method: "PUT", body: res.keyringPayload });
      }
      zk.keyring = res.keyringPayload;
      zk.vmkKey = res.vmkKey;
      $("zk-rotate-form").reset();
      $("zk-rotate-panel").hidden = true;
      $("zk-recovery-code").textContent = res.recoveryKeyFormatted;
      $("zk-recovery-saved").checked = false;
      $("zk-recovery-done").disabled = true;
      $("zk-recovery-overlay").hidden = false;
      document.body.classList.add("overlay-open");
      await refreshZkVault();
      notify(mode === "vmk" ? "Master Key rotated across all documents." : "Vault passphrase & Recovery Key rotated.");
    } catch (err) {
      notify(err.message);
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  // Catalogue upload form (Section B trigger)
  $("zk-upload-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const file = $("zk-upload-file")?.files[0];
    const docTypeId = $("zk-upload-type")?.value;
    if (!docTypeId) { notify("Select a document type first (or use Upload Other below)."); return; }
    if (!file) { notify("Select a PDF, JPG, PNG, or WebP file."); return; }
    await queueFileForLocalExtraction({ file, documentTypeId: docTypeId, isCustom: false });
    $("zk-upload-file").value = "";
  });

  // Upload Other form (Section C)
  $("zk-other-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const file = $("zk-other-file")?.files[0];
    const name = ($("zk-other-name")?.value || "").trim();
    const catId = $("zk-other-category")?.value || "other";
    if (!name) { notify("Enter a name for this custom document."); return; }
    if (!file) { notify("Choose a file to process locally."); return; }
    await queueFileForLocalExtraction({
      file,
      documentTypeId: "other",
      isCustom: true,
      customTypeName: name,
      customCategoryId: catId,
    });
    $("zk-other-form").reset();
  });

  // Stored document modal controls
  $("zk-m-close")?.addEventListener("click", closeZkDocModal);
  $("zk-m-dl")?.addEventListener("click", () => { if (zk.activeDocUuid) downloadZkDecrypted(zk.activeDocUuid); });
  $("zk-m-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const user = currentUser();
    const docUuid = zk.activeDocUuid;
    const doc = zk.docs.find((d) => d.doc_uuid === docUuid);
    if (!user || !zk.vmkKey || !doc) return;
    try {
      const prevMeta = zk.decMeta.get(docUuid) || {};
      const nextMeta = {
        ...prevMeta,
        label: $("zk-m-label").value.trim() || prevMeta.label || "Document",
        notes: $("zk-m-notes").value.trim(),
      };
      const nextFields = {};
      $("zk-doc-fields-host").querySelectorAll("[data-zk-edit-field]").forEach((inp) => {
        const v = inp.value.trim();
        if (v) nextFields[inp.dataset.zkEditField] = v;
      });
      const patchEnc = await updateEncryptedMetaAndFields(user.id, zk.vmkKey, doc, {
        meta: nextMeta,
        structuredFields: nextFields,
      });
      const expiry = $("zk-m-expiry").value || "";
      await apiJson(`/api/zk-vault/documents/${encodeURIComponent(docUuid)}`, {
        method: "PATCH",
        body: { ...patchEnc, expires_at: expiry || null },
      });
      zk.decMeta.set(docUuid, nextMeta);
      zk.decFields.set(docUuid, nextFields);
      closeZkDocModal();
      await refreshZkVault();
      notify("Updated encrypted fields & metadata (file blob untouched).");
    } catch (err) {
      notify(err.message);
    }
  });

  // Gateway form
  $("zk-gw-doc")?.addEventListener("change", renderGatewayFieldChecks);
  $("zk-gw-origin")?.addEventListener("input", updateGatewayPreview);
  $("zk-gw-fields")?.addEventListener("change", updateGatewayPreview);

  $("zk-gw-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const user = currentUser();
    if (!user || !zk.keyring) { notify("Initialize and unlock your Vault first."); return; }
    const docUuid = $("zk-gw-doc").value;
    const origin = $("zk-gw-origin").value.trim();
    const fields = [...document.querySelectorAll("[data-gw-field]:checked")].map((el) => el.dataset.gwField);
    const scopes = [...document.querySelectorAll("[data-gw-scope]:checked")].map((el) => el.value);
    const approved = $("zk-gw-approve").checked;
    const errEl = $("zk-gw-err");
    if (errEl) errEl.hidden = true;

    try {
      const t0 = performance.now();
      const grant = await apiJson("/api/zk-vault/gateway/grants", {
        method: "POST",
        body: {
          doc_uuid: docUuid,
          purpose: "autofill",
          scopes,
          requested_fields: fields,
          destination_origin: origin,
          ttl_seconds: 120,
          user_approved: approved,
        },
      });
      // Immediately redeem ONLY the compact encrypted structured fields + DEK envelope (zero file blob).
      const redeemed = await apiJson("/api/zk-vault/gateway/redeem", {
        method: "POST",
        body: {
          grant_jti: grant.grant_jti,
          destination_origin: origin,
          scope: "autofill_transfer",
        },
      });
      const elapsedMs = Math.round(performance.now() - t0);
      const env = buildTransferEnvelope({
        userId: user.id,
        keyring: zk.keyring,
        grant,
        redeemedDoc: redeemed.document,
        serverOrigin: window.location.origin,
      });
      zk.lastGrant = grant;
      zk.lastEnvelopeJson = JSON.stringify(env);
      $("zk-gw-output").hidden = false;
      $("zk-gw-envelope").value = zk.lastEnvelopeJson;
      $("zk-gw-stats").textContent = `Grant issued & redeemed in ${elapsedMs} ms · ${(zk.lastEnvelopeJson.length / 1024).toFixed(2)} KB ciphertext-only envelope · Single-use · Expires ${new Date(grant.expires_at * 1000).toLocaleTimeString()}`;
      refreshZkAudit();
      notify("Ciphertext-only Transfer Envelope ready for the Samajh Extension.");
    } catch (err) {
      if (errEl) { errEl.textContent = err.message; errEl.hidden = false; }
    }
  });

  $("zk-gw-copy")?.addEventListener("click", async () => {
    if (!zk.lastEnvelopeJson) return;
    try { await navigator.clipboard.writeText(zk.lastEnvelopeJson); notify("Encrypted envelope copied. Paste inside the Samajh Extension popup."); }
    catch { $("zk-gw-envelope")?.select(); notify("Select and copy the envelope text manually."); }
  });

  $("zk-gw-clear")?.addEventListener("click", () => {
    zk.lastEnvelopeJson = "";
    zk.lastGrant = null;
    if ($("zk-gw-envelope")) $("zk-gw-envelope").value = "";
    if ($("zk-gw-output")) $("zk-gw-output").hidden = true;
  });

  $("zk-signin-btn")?.addEventListener("click", () => zk.deps.openAuth("login"));

  // Close overlays via Escape / backdrop
  $("zk-doc-overlay")?.addEventListener("click", (e) => { if (e.target === $("zk-doc-overlay")) closeZkDocModal(); });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && $("zk-doc-overlay") && !$("zk-doc-overlay").hidden) closeZkDocModal();
  });

  // Initial public catalogue load
  loadZkCatalogue();
}

/* ==================== Sarthi Zero-Knowledge Vault Bridge Exports ====================
 * Reuses the EXACT existing keyring, AES-256-GCM crypto, and Access Gateway routes.
 * Exposes field key NAMES only until the user approves an origin-pinned single-use grant.
 * Never exposes VMK, DEKs, passphrases, or file blobs. */

export function getZkBridgeStatus() {
  const user = currentUser();
  if (!user) return { signedIn: false, configured: false, unlocked: false, docs: [] };
  const unlocked = Boolean(zk.vmkKey && zk.keyring);
  const docs = unlocked
    ? zk.docs.map((d) => {
        const meta = zk.decMeta.get(d.doc_uuid) || {};
        const ct = findCatalogueType(d.document_type_id);
        const schemaKeys = (ct?.fields || []).map((f) => f.key);
        const cachedKeys = zk.decFields.has(d.doc_uuid)
          ? Object.keys(zk.decFields.get(d.doc_uuid) || {}).filter((k) => zk.decFields.get(d.doc_uuid)[k])
          : schemaKeys;
        return {
          doc_uuid: d.doc_uuid,
          document_type_id: d.document_type_id,
          label: meta.label || (ct ? ct.canonical_name : d.document_type_id),
          field_keys: cachedKeys,
          expires_at: d.expires_at,
          expiry_status: computeExpiryStatus(d.expires_at),
          is_custom: Boolean(d.is_custom),
        };
      })
    : [];
  return { signedIn: true, configured: Boolean(zk.keyring), unlocked, docs };
}

export async function issueZkBridgeGrant({
  docUuid,
  destinationOrigin,
  requestedFields,
  userApproved = false,
  ttlSeconds = 120,
}) {
  if (!userApproved) throw new Error("Explicit user approval is required before issuing a Vault Bridge grant.");
  const user = currentUser();
  if (!user || !zk.vmkKey || !zk.keyring) {
    throw new Error("Unlock your Zero-Knowledge Vault in the Vault tab first.");
  }
  const cleanFields = (requestedFields || [])
    .map((f) => String(f || "").trim())
    .filter((f) => f && !f.includes("*"));
  if (!cleanFields.length) throw new Error("Select at least one specific field to share.");

  return apiJson("/api/zk-vault/gateway/grants", {
    method: "POST",
    body: {
      doc_uuid: docUuid,
      purpose: "autofill",
      scopes: ["selected_fields", "autofill_transfer"],
      requested_fields: cleanFields,
      destination_origin: destinationOrigin,
      ttl_seconds: Math.min(300, Math.max(15, Number(ttlSeconds) || 120)),
      user_approved: true,
    },
  });
}

export async function redeemZkBridgeGrant({ grant, destinationOrigin }) {
  const user = currentUser();
  if (!user || !zk.vmkKey || !zk.keyring) {
    throw new Error("Vault is locked. Unlock your Vault before redeeming the grant.");
  }
  const redeemed = await apiJson("/api/zk-vault/gateway/redeem", {
    method: "POST",
    body: {
      grant_jti: grant.grant_jti,
      destination_origin: destinationOrigin,
      scope: "autofill_transfer",
    },
  });
  // Decrypt ONLY in browser RAM and immediately project strictly approved fields.
  const allFields = await decryptDocumentFields(user.id, zk.vmkKey, redeemed.document);
  const approvedFields = {};
  for (const key of redeemed.approved_fields || []) {
    if (Object.prototype.hasOwnProperty.call(allFields, key) && allFields[key] !== undefined && allFields[key] !== "") {
      approvedFields[key] = String(allFields[key]);
    }
  }
  const envelope = buildTransferEnvelope({
    userId: user.id,
    keyring: zk.keyring,
    grant,
    redeemedDoc: redeemed.document,
    serverOrigin: window.location.origin,
  });
  refreshZkAudit();
  return {
    grant_jti: grant.grant_jti,
    doc_uuid: redeemed.document.doc_uuid,
    destination_origin: redeemed.destination_origin,
    approved_fields: approvedFields,
    expires_at: grant.expires_at,
    envelope_json: JSON.stringify(envelope),
  };
}

export async function revokeZkBridgeGrant(grantJti) {
  if (!grantJti) return false;
  await apiJson(`/api/zk-vault/gateway/grants/${encodeURIComponent(grantJti)}/revoke`, { method: "POST" });
  refreshZkAudit();
  return true;
}
