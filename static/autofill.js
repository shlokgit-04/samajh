/* ============================================================
   Samajh Auto-fill — privacy-first, client-side E2EE profile.
   Values are encrypted in THIS browser with AES-256-GCM using a
   key derived from your passphrase (PBKDF2-SHA256, 250k rounds).
   The server only ever receives opaque ciphertext it cannot open.
   ============================================================ */

import { escHtml } from "./safe_md.js";

const $ = (id) => document.getElementById(id);

const EYE_CLOSED_SVG =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 20c-7 0-11-8-11-8a21.77 21.77 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a21.77 21.77 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
const EYE_OPEN_SVG =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';

const MASK_RULES = [
  { re: /(?<!\d)(\d{4})[ -]?(\d{4})[ -]?(\d{4})(?!\d)/g, out: (m) => "•••• •••• " + m[3] },
  { re: /(?<![A-Z0-9])([A-Z]{5})(\d{4})([A-Z])(?![A-Z0-9])/g, out: (m) => "•••••" + m[2] + m[3] },
  { re: /(?<![\w.])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}(?![\w.])/g, out: (m) => "•••@" + m[0].split("@")[1] },
  { re: /(?<!\d)(?:\+?91[- ]?|0(?!\d))?([6-9]\d{4})[ -]?(\d{5})(?!\d)/g, out: (m) => "••••• " + String(m[2]).slice(-3) },
  { re: /(?<![A-Za-z0-9])([A-Z]{4})(0[A-Z0-9]{6})(?![A-Za-z0-9])/g, out: (m) => m[1] + "0••••••" },
  { re: /(?<!\d)(\d{4})[ -]?(\d{4})[ -]?(\d{4})[ -]?(\d{4,7})(?!\d)/g, out: (m) => "•••• •••• •••• " + m[4] },
  { re: /(?:a\/c|account|acct)\.?\s*(?:no\.?|number|#)?[: ]{0,3}(\d{9,18})/gi, out: (m) => "•••••••" + m[1].slice(-2) },
  { re: /(?<![A-Za-z0-9])([A-Z])(\d{7})(?![A-Za-z0-9])/g, out: (m) => m[1] + "•••••••" },
];

const SENSITIVE_FIELDS = new Set(["aadhaar_no", "pan_no", "mobile", "email"]);

function maskValue(value) {
  let out = String(value ?? "");
  if (!out) return "";
  for (const rule of MASK_RULES) {
    out = out.replace(rule.re, (...args) => rule.out(args.slice(0, -2)));
  }
  return out;
}

const PBKDF2_ITERATIONS = 250000;
const LS_LOCAL_BLOB = "samajh_af_local_v1";
const LS_SYNCED_ID = "samajh_af_synced_id_v1";

function randomB64(n) {
  const bytes = new Uint8Array(n);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(bytes) {
  let bin = "";
  const arr = new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin);
}

async function deriveKey(passphrase, saltB64) {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey("raw", enc.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: b64ToBytes(saltB64), iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

async function encryptProfile(passphrase, obj) {
  const salt = randomB64(16);
  const iv = randomB64(12);
  const key = await deriveKey(passphrase, salt);
  const plain = new TextEncoder().encode(JSON.stringify(obj));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv: b64ToBytes(iv) }, key, plain);
  return `v1.${salt}.${iv}.${bytesToB64(new Uint8Array(cipher))}`;
}

async function decryptProfile(passphrase, bundle) {
  const parts = String(bundle || "").split(".");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("bad-bundle");
  const key = await deriveKey(passphrase, parts[1]);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: b64ToBytes(parts[2]) },
    key,
    b64ToBytes(parts[3])
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

const PROFILE_FIELDS = [
  { id: "full_name", label: "Full name" },
  { id: "guardian_name", label: "Father's / mother's / spouse's name" },
  { id: "dob", label: "Date of birth", type: "date" },
  { id: "mobile", label: "Mobile number", sensitive: true },
  { id: "email", label: "Email", sensitive: true },
  { id: "aadhaar_no", label: "Aadhaar number (optional)", sensitive: true },
  { id: "pan_no", label: "PAN (optional)", sensitive: true },
  { id: "occupation", label: "Occupation" },
  { id: "house", label: "House / flat no." },
  { id: "street", label: "Street / road / lane" },
  { id: "landmark", label: "Landmark" },
  { id: "area_locality", label: "Area / locality / sector" },
  { id: "city", label: "Village / town / city" },
  { id: "post_office", label: "Post office" },
  { id: "district", label: "District" },
  { id: "state", label: "State" },
  { id: "pincode", label: "PIN code" },
];

let passphrase = null;
let profile = null; // Canonical plaintext model (never polluted with mask bullets!)
let draftValues = {}; // Separate live edits tracking so blurred masked inputs don't overwrite real data
let localBundle = null;
let templates = [];
let revealed = new Set();

function toast(msg) {
  const el = $("toast");
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, 3200);
}

async function unlock() {
  const pass = $("af-passphrase").value;
  if (!pass || pass.length < 8) {
    toast("Use a passphrase of at least 8 characters.");
    return;
  }
  try {
    let bundle = localStorage.getItem(LS_LOCAL_BLOB);
    // Attempt pulling synced ciphertext from server if signed in and no local copy exists.
    if (!bundle && window.SAMAJH_USER) {
      const listRes = await fetch("/api/vault/profiles", { credentials: "same-origin" });
      if (listRes.ok) {
        const listData = await listRes.json();
        const first = (listData.profiles || [])[0];
        if (first) {
          const getRes = await fetch(`/api/vault/profiles/${first.id}`, { credentials: "same-origin" });
          if (getRes.ok) {
            const full = await getRes.json();
            if (full && full.blob) {
              bundle = full.blob;
              localStorage.setItem(LS_LOCAL_BLOB, bundle);
              localStorage.setItem(LS_SYNCED_ID, String(first.id));
            }
          }
        }
      }
    }
    if (bundle) {
      profile = await decryptProfile(pass, bundle);
      toast("Profile unlocked.");
    } else {
      profile = {};
      toast("New encrypted profile created. Add details and save.");
    }
    draftValues = { ...profile };
    passphrase = pass;
    localBundle = bundle || null;
    $("af-passphrase").value = "";
    setUnlocked(true);
    renderProfileFields();
    renderFillGrid();
  } catch {
    toast("Wrong passphrase for the saved profile.");
  }
}

function setUnlocked(on) {
  const badge = $("af-lock-badge");
  if (badge) {
    badge.textContent = on ? "Unlocked — encrypted on this device" : "Locked";
    badge.dataset.locked = on ? "false" : "true";
  }
  if ($("af-lock-hint")) $("af-lock-hint").hidden = on;
  if ($("af-profile-fields")) $("af-profile-fields").hidden = !on;
  if ($("af-passphrase")) $("af-passphrase").disabled = on;
  if ($("af-unlock-btn")) $("af-unlock-btn").hidden = on;
  if ($("af-relock-btn")) $("af-relock-btn").hidden = !on;
  if (!on) {
    passphrase = null;
    profile = null;
    draftValues = {};
    revealed.clear();
  }
}

async function saveProfile() {
  if (!passphrase || profile === null) return;
  const values = {};
  PROFILE_FIELDS.forEach((f) => {
    values[f.id] = String(draftValues[f.id] ?? "").trim();
  });
  if (!Object.values(values).some(Boolean)) {
    toast("Fill at least one field before saving.");
    return;
  }
  const bundle = await encryptProfile(passphrase, values);
  localBundle = bundle;
  localStorage.setItem(LS_LOCAL_BLOB, bundle);
  profile = { ...values };
  draftValues = { ...values };

  const note = $("af-sync-note");
  if (note) note.textContent = "Saved encrypted on this device.";
  if (window.SAMAJH_USER) {
    try {
      const existingId = localStorage.getItem(LS_SYNCED_ID);
      const url = existingId ? `/api/vault/profiles/${encodeURIComponent(existingId)}` : "/api/vault/profiles";
      const method = existingId ? "PUT" : "POST";
      let res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ name: "Main profile", blob: bundle }),
      });
      if (existingId && res.status === 404) {
        localStorage.removeItem(LS_SYNCED_ID);
        res = await fetch("/api/vault/profiles", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ name: "Main profile", blob: bundle }),
        });
      }
      if (res.ok) {
        const saved = await res.json();
        if (saved && saved.id) localStorage.setItem(LS_SYNCED_ID, String(saved.id));
        if (note) note.textContent = "Saved encrypted on this device and synced as opaque ciphertext to your account.";
      } else if (note) {
        note.textContent = "Saved encrypted on this device. Account sync skipped.";
      }
    } catch {
      if (note) note.textContent = "Saved encrypted on this device (offline).";
    }
  }
  toast("Profile saved encrypted.");
  renderFillGrid();
}

function renderProfileFields() {
  const grid = $("af-fields-grid");
  if (!grid) return;
  grid.innerHTML = "";
  PROFILE_FIELDS.forEach((f) => {
    const wrap = document.createElement("label");
    wrap.className = "af-field" + (f.sensitive ? " is-sensitive" : "");
    const span = document.createElement("span");
    span.textContent = f.label;
    const input = document.createElement("input");
    input.id = "af-f-" + f.id;
    input.type = f.type || "text";
    input.autocomplete = "off";

    const currentRaw = String(draftValues[f.id] ?? "");
    input.value = f.sensitive && currentRaw && !revealed.has(f.id) ? maskValue(currentRaw) : currentRaw;

    input.addEventListener("input", () => {
      draftValues[f.id] = input.value;
    });

    if (f.sensitive) {
      input.addEventListener("focus", () => {
        input.value = String(draftValues[f.id] ?? "");
      });
      input.addEventListener("blur", () => {
        draftValues[f.id] = input.value;
        if (!revealed.has(f.id) && input.value) {
          input.value = maskValue(draftValues[f.id]);
        }
      });

      const eye = document.createElement("button");
      eye.type = "button";
      eye.className = "af-eye";
      eye.innerHTML = revealed.has(f.id) ? EYE_OPEN_SVG : EYE_CLOSED_SVG;
      eye.setAttribute("aria-label", "Toggle visibility for " + f.label);
      eye.addEventListener("click", (e) => {
        e.preventDefault();
        if (revealed.has(f.id)) {
          revealed.delete(f.id);
          input.value = maskValue(draftValues[f.id] ?? "");
          eye.innerHTML = EYE_CLOSED_SVG;
        } else {
          revealed.add(f.id);
          input.value = String(draftValues[f.id] ?? "");
          eye.innerHTML = EYE_OPEN_SVG;
        }
      });
      wrap.appendChild(eye);
    }

    wrap.appendChild(span);
    wrap.appendChild(input);
    grid.appendChild(wrap);
  });
}

async function loadTemplates() {
  const select = $("af-template-select");
  if (!select) return;
  try {
    const res = await fetch("/api/autofill/templates", { credentials: "same-origin" });
    const data = await res.json();
    templates = Array.isArray(data.templates) ? data.templates : [];
  } catch {
    templates = [];
  }
  select.innerHTML = "";
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = templates.length ? "Choose a form" : "Templates unavailable";
  select.appendChild(placeholder);

  templates.forEach((t) => {
    const opt = document.createElement("option");
    opt.value = String(t.id || "");
    opt.textContent = String(t.name || "");
    select.appendChild(opt);
  });
  if ($("af-proof-note")) $("af-proof-note").textContent = "";
  renderFillGrid();
}

function currentTemplate() {
  const sel = $("af-template-select");
  return sel ? templates.find((t) => t.id === sel.value) || null : null;
}

function valueFor(profileKey, obj) {
  if (!obj) return "";
  return String(obj[profileKey] || "").trim();
}

function renderFillGrid() {
  const grid = $("af-fill-grid");
  const proof = $("af-proof-note");
  if (!grid || !proof) return;
  const tpl = currentTemplate();
  $("af-copy-btn").disabled = true;
  $("af-print-btn").disabled = true;
  $("af-download-btn").disabled = true;
  if (!tpl) {
    grid.innerHTML = "";
    proof.textContent = "";
    return;
  }
  proof.textContent = tpl.proofs && tpl.proofs.length
    ? "Documents to carry: " + tpl.proofs.join(" · ") + (tpl.office ? ` · Where: ${tpl.office}` : "")
    : "";

  grid.innerHTML = (tpl.fields || []).map((f) => {
    const val = valueFor(f.profile, profile);
    const display = SENSITIVE_FIELDS.has(f.profile) ? maskValue(val) : val;
    const label = String(f.label || "") + (f.required ? " *" : "");
    return `
      <label class="af-field${f.sensitive ? " is-sensitive" : ""}${f.required && !val ? " is-missing" : ""}">
        <span>${escHtml(label)}</span>
        <input readonly data-fill value="${escHtml(display)}" />
      </label>`;
  }).join("");

  const missing = (tpl.fields || []).filter((f) => f.required && !valueFor(f.profile, profile));
  if (missing.length) {
    const p = document.createElement("p");
    p.className = "af-missing muted small";
    p.textContent = `${missing.length} required value${missing.length > 1 ? "s" : ""} missing from your profile.`;
    grid.appendChild(p);
  }
  const canFill = (tpl.fields || []).some((f) => valueFor(f.profile, profile));
  $("af-copy-btn").disabled = !canFill;
  $("af-print-btn").disabled = !canFill;
  $("af-download-btn").disabled = !canFill;
}

function fillValues() {
  const tpl = currentTemplate();
  if (!tpl || !profile) return [];
  return (tpl.fields || [])
    .map((f) => ({ label: String(f.label || ""), value: valueFor(f.profile, profile), required: !!f.required }))
    .filter((x) => x.value);
}

async function copyValues() {
  const rows = fillValues();
  if (!rows.length) return;
  const tpl = currentTemplate();
  const text = `${tpl.name}\n` + rows.map((r) => `${r.label}: ${r.value}`).join("\n");
  try {
    await navigator.clipboard.writeText(text);
    toast("Filled values copied locally.");
  } catch {
    toast("Copy failed. Use the printable sheet instead.");
  }
}

function printSheet() {
  const tpl = currentTemplate();
  const rows = fillValues();
  if (!tpl || !rows.length) return;
  const original = $("af-print-host");
  const host = original || document.createElement("div");
  host.id = "af-print-host";
  const date = new Date().toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  const rowsHtml = rows.map((r) => `<tr><th>${escHtml(r.label)}</th><td>${escHtml(r.value)}</td></tr>`).join("");
  host.innerHTML = `
    <div class="af-sheet">
      <h1>${escHtml(tpl.name)}</h1>
      <p class="af-sheet-sub">Filled locally from your encrypted Samajh profile · ${escHtml(date)}</p>
      <table>${rowsHtml}</table>
      <p class="af-sheet-note">Where to submit: ${escHtml(tpl.office || "verify on official portal")}</p>
    </div>`;
  if (!original) document.body.appendChild(host);
  document.body.classList.add("af-printing");
  window.print();
  setTimeout(() => {
    document.body.classList.remove("af-printing");
    if (!original) host.remove();
  }, 400);
}

function downloadValues() {
  const tpl = currentTemplate();
  const rows = fillValues();
  if (!tpl || !rows.length) return;
  if (!window.confirm("This downloads an UNENCRYPTED plaintext JSON file containing your personal values. Continue?")) {
    return;
  }
  const data = {
    form: tpl.name,
    warning: "Plaintext personal data export — store securely and delete after use.",
    filled_on: new Date().toISOString(),
    values: Object.fromEntries(rows.map((r) => [r.label, r.value])),
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "samajh-filled-" + String(tpl.id || "form").replace(/[^a-z0-9_-]/gi, "") + ".json";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast("Plaintext copy downloaded to this device.");
}

window.addEventListener("samajh:user", (e) => {
  window.SAMAJH_USER = e.detail && e.detail.id ? e.detail : null;
  if (!window.SAMAJH_USER) setUnlocked(false);
});

function init() {
  if (!$("af-unlock-btn")) return;
  $("af-unlock-btn").addEventListener("click", unlock);
  if ($("af-relock-btn")) {
    $("af-relock-btn").addEventListener("click", () => {
      setUnlocked(false);
      toast("Profile locked.");
    });
  }
  $("af-passphrase").addEventListener("keydown", (e) => {
    if (e.key === "Enter") unlock();
  });
  $("af-save-btn").addEventListener("click", saveProfile);
  $("af-clear-btn").addEventListener("click", () => {
    if (!profile) return;
    PROFILE_FIELDS.forEach((f) => {
      draftValues[f.id] = "";
      const el = $("af-f-" + f.id);
      if (el) el.value = "";
    });
    toast("Fields cleared. Save to store the updated profile.");
  });
  $("af-template-select").addEventListener("change", renderFillGrid);
  $("af-copy-btn").addEventListener("click", copyValues);
  $("af-print-btn").addEventListener("click", printSheet);
  $("af-download-btn").addEventListener("click", downloadValues);

  const mePromise = window.__samajhMePromise || (window.__samajhMePromise = fetch("/api/auth/me", { credentials: "same-origin" })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null));
  mePromise
    .then((me) => {
      window.SAMAJH_USER = me && me.id ? me : null;
    })
    .catch(() => {});

  localBundle = localStorage.getItem(LS_LOCAL_BLOB);
  if (localBundle && $("af-lock-hint")) {
    $("af-lock-hint").textContent = "An encrypted profile is stored on this device. Enter your passphrase to unlock it.";
  }
  loadTemplates();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}

/* Clean read-only exports for Sarthi Workspace (in-memory only, zero passphrase exposure). */
export function getUnlockedProfileSnapshot() {
  if (!passphrase || !profile) return null;
  const out = {};
  for (const f of PROFILE_FIELDS) {
    const val = String(draftValues[f.id] ?? profile[f.id] ?? "").trim();
    if (val) out[f.id] = val;
  }
  if (!out.address) {
    const parts = [out.house, out.street, out.landmark, out.area_locality, out.city, out.district, out.state].filter(Boolean);
    if (parts.length) out.address = parts.join(", ");
  }
  return out;
}

export function getUnlockedProfileKeys() {
  const snap = getUnlockedProfileSnapshot();
  return snap ? Object.keys(snap) : [];
}
