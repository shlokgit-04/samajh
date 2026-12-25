/* ============================================================
   Samajh Auto-fill — privacy-first, client-side only.
   Your profile values are encrypted in THIS browser with a key
   derived from your passphrase (PBKDF2-SHA256, 250k iterations).
   The server only ever receives and stores opaque ciphertext.
   Confidential fields are masked on screen until you reveal them.
   ============================================================ */

const $ = (id) => document.getElementById(id);

function tr(key, fallback, vars = {}) {
  let text = fallback;
  if (typeof window !== "undefined" && typeof window.SAMAJH_T === "function") {
    const value = window.SAMAJH_T(key);
    if (value && value !== key) text = String(value);
  }
  return String(text).replace(/\{([a-zA-Z0-9_]+)\}/g, (m, name) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name] ?? "") : m);
}

/* ---------- PII masking (mirrors the server rules) ---------- */
const MASK_RULES = [
  { name: "aadhaar", re: /(?<!\d)(\d{4})[ -]?(\d{4})[ -]?(\d{4})(?!\d)/g, out: (m) => "•••• •••• " + m[3] },
  { name: "pan", re: /(?<![A-Z0-9])([A-Z]{5})(\d{4})([A-Z])(?![A-Z0-9])/g, out: (m) => "•••••" + m[2] + m[3] },
  { name: "email", re: /(?<![\w.])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}(?![\w.])/g, out: (m) => "•••@" + m[0].split("@")[1] },
  { name: "mobile", re: /(?<!\d)(?:\+?91[- ]?|0(?!\d))?([6-9]\d{4})[ -]?(\d{5})(?!\d)/g, out: (m) => "••••• " + m[2] },
  { name: "ifsc", re: /(?<![A-Za-z0-9])([A-Z]{4})(0[A-Z0-9]{6})(?![A-Za-z0-9])/g, out: (m) => m[1] + "0••••••" },
  { name: "card", re: /(?<!\d)(\d{4})[ -]?(\d{4})[ -]?(\d{4})[ -]?(\d{4,7})(?!\d)/g, out: (m) => "•••• •••• •••• " + m[4] },
  { name: "account", re: /(?:a\/c|account|acct)\.?\s*(?:no\.?|number|#)?[: ]{0,3}(\d{9,18})/gi, out: (m) => "•••••••" + m[1].slice(-2) },
  { name: "passport", re: /(?<![A-Za-z0-9])([A-Z])(\d{7})(?![A-Za-z0-9])/g, out: (m) => m[1] + "•••••••" },
];

const SENSITIVE_FIELDS = new Set([
  "aadhaar_no", "pan_no", "mobile", "email", "account_no", "ifsc", "card_no",
]);

function maskValue(value) {
  let out = String(value ?? "");
  if (!out) return "";
  for (const rule of MASK_RULES) {
    out = out.replace(rule.re, (...args) => {
      const groups = args.slice(0, -2);
      return rule.out(groups);
    });
  }
  return out;
}

/* ---------- WebCrypto helpers ---------- */
const PBKDF2_ITERATIONS = 250000;
const PROFILE_FORMAT_VERSION = 2;
const LEGACY_LS_LOCAL_BLOB = "samajh_af_local_v1";
const LS_PROFILE_PREFIX = "samajh_af_profile_v2:";
const LS_VAULT_REF_PREFIX = "samajh_af_vault_ref_v2:";
const LEGACY_LS_VAULT_REF = "samajh_af_vault_ref_v1";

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
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

function normalizeUserId(value) {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^[1-9]\d*$/.test(trimmed)) return null;
    return Number.isSafeInteger(Number(trimmed)) ? trimmed : null;
  }
  return null;
}

function ownerAad(ownerId) {
  return new TextEncoder().encode(`samajh-autofill|v${PROFILE_FORMAT_VERSION}|owner:${ownerId}`);
}

async function deriveKey(passphrase, saltB64) {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey(
    "raw", enc.encode(passphrase), "PBKDF2", false, ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: b64ToBytes(saltB64), iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

async function encryptProfile(passphrase, obj, ownerId) {
  const owner = normalizeUserId(ownerId);
  if (!owner) throw new Error("missing-owner");
  const salt = randomB64(16);
  const iv = randomB64(12);
  const key = await deriveKey(passphrase, salt);
  const plain = new TextEncoder().encode(JSON.stringify(obj));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: b64ToBytes(iv), additionalData: ownerAad(owner) }, key, plain
  );
  // bundle = v2.salt.iv.ciphertext — owner id is authenticated via AES-GCM AAD.
  return `v2.${salt}.${iv}.${bytesToB64(new Uint8Array(cipher))}`;
}

async function decryptProfile(passphrase, bundle, ownerId) {
  const owner = normalizeUserId(ownerId);
  if (!owner) throw new Error("missing-owner");
  const parts = String(bundle || "").split(".");
  if (parts.length !== 4 || parts[0] !== "v2") throw new Error("bad-bundle");
  const key = await deriveKey(passphrase, parts[1]);
  const plain = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: b64ToBytes(parts[2]),
      additionalData: ownerAad(owner),
    },
    key,
    b64ToBytes(parts[3])
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

/* Legacy v1 bundles are unowned. This helper is only called from the
   explicit, confirmed recovery flow — never during normal unlock. */
async function decryptLegacyBundle(passphrase, bundle) {
  const parts = String(bundle || "").split(".");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("bad-bundle");
  const key = await deriveKey(passphrase, parts[1]);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: b64ToBytes(parts[2]) }, key, b64ToBytes(parts[3])
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

/* ---------- account-scoped storage records ---------- */
function profileStorageKey(ownerId) {
  const owner = normalizeUserId(ownerId);
  return owner ? LS_PROFILE_PREFIX + owner : null;
}

function vaultRefStorageKey(ownerId) {
  const owner = normalizeUserId(ownerId);
  return owner ? LS_VAULT_REF_PREFIX + owner : null;
}

function readProfileRecord(ownerId) {
  const owner = normalizeUserId(ownerId);
  const key = profileStorageKey(owner);
  if (!key) return null;
  let raw;
  try {
    raw = localStorage.getItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;
  let record;
  try {
    record = JSON.parse(raw);
  } catch {
    throw new Error("corrupt-profile");
  }
  if (
    !record || typeof record !== "object" ||
    record.version !== PROFILE_FORMAT_VERSION ||
    normalizeUserId(record.ownerId) !== owner ||
    typeof record.bundle !== "string" ||
    !record.bundle.startsWith("v2.")
  ) {
    throw new Error("owner-mismatch");
  }
  return { version: PROFILE_FORMAT_VERSION, ownerId: owner, bundle: record.bundle };
}

function writeProfileRecord(ownerId, bundle) {
  const owner = normalizeUserId(ownerId);
  const key = profileStorageKey(owner);
  if (!key) throw new Error("missing-owner");
  if (typeof bundle !== "string" || !bundle.startsWith("v2.")) {
    throw new Error("bad-bundle");
  }
  localStorage.setItem(key, JSON.stringify({
    version: PROFILE_FORMAT_VERSION,
    ownerId: owner,
    bundle,
  }));
}

function deleteProfileRecord(ownerId) {
  const key = profileStorageKey(ownerId);
  if (!key) return;
  try { localStorage.removeItem(key); } catch { /* storage unavailable */ }
}

/* ---------- module state ---------- */
const PROFILE_FIELDS = [
  { id: "full_name", label: "Full name" },
  { id: "guardian_name", label: "Father's / mother's / spouse's name" },
  { id: "dob", label: "Date of birth", type: "date" },
  { id: "mobile", label: "Mobile number", sensitive: true },
  { id: "email", label: "Email", sensitive: true },
  { id: "aadhaar_no", label: "Aadhaar number", sensitive: true },
  { id: "pan_no", label: "PAN", sensitive: true },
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

let passphrase = null;      // lives only in this tab's memory
let profile = null;         // decrypted original values, this tab only
let profileOwnerId = null;  // owner id bound to the decrypted profile
let localBundle = null;     // ciphertext kept in localStorage
let templates = [];
let revealed = new Set();
let currentUser = null;
let authEpoch = 0;
let legacyRecoveryBtn = null;

function ownerMatchesCurrent(ownerId) {
  const owner = normalizeUserId(ownerId);
  const current = normalizeUserId(userIdOf(currentUser));
  return Boolean(owner && current && owner === current);
}

function activeProfileForCurrentUser() {
  if (!profile || !profileOwnerId) return null;
  return ownerMatchesCurrent(profileOwnerId) ? profile : null;
}

function originalValue(fieldId) {
  const active = activeProfileForCurrentUser();
  if (!active || active[fieldId] === undefined || active[fieldId] === null) return "";
  return String(active[fieldId]);
}

function toast(msg) {
  const el = $("toast");
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, 3200);
}

/* ---------- auth freshness gate ---------- */
function markAuthStale() {
  window.SAMAJH_AUTH_STALE = true;
}

function lockForRevalidation() {
  window.SAMAJH_AUTH_STALE = true;
  lockProfile();
}

function notifyHostIdentityInvalidated(ownerId) {
  const sync = authSyncController();
  if (!sync || typeof sync.invalidateIdentity !== "function") return;
  try {
    sync.invalidateIdentity({ ownerId: ownerId || null });
  } catch { /* host remains protected by its own visibility/focus revalidation */ }
}

function invalidateIdentity(ownerId) {
  // One fail-closed path for any confirmed account-identity mismatch/401/403.
  // Encrypted per-account profile records stay on disk; only this owner's
  // cached server reference, local identity, and decrypted memory are dropped.
  const owner = normalizeUserId(ownerId)
    || normalizeUserId(profileOwnerId)
    || normalizeUserId(userIdOf(currentUser))
    || normalizeUserId(userIdOf(window.SAMAJH_USER));
  if (owner) clearVaultRef(owner);
  currentUser = null;
  window.SAMAJH_USER = null;
  window.SAMAJH_AUTH_STALE = true;
  lockProfile();
  updateAccountUI();
  // Notify the host synchronously so its auth generation advances and older
  // in-flight /api/auth/me responses cannot restore the previous account.
  notifyHostIdentityInvalidated(owner);
}

function authSyncController() {
  const sync = window.SAMAJH_AUTH_SYNC;
  return sync && typeof sync.revalidate === "function" ? sync : null;
}

function clearVaultRef(ownerId) {
  const owner = normalizeUserId(ownerId);
  const key = vaultRefStorageKey(owner);
  if (!key) return;
  try {
    localStorage.removeItem(key);
    const legacy = localStorage.getItem(LEGACY_LS_VAULT_REF);
    if (legacy) {
      let ref = null;
      try {
        ref = JSON.parse(legacy);
      } catch { /* malformed JSON must be preserved */ }
      // Only a fully valid reference for this exact owner may be removed.
      // A matching userId with a malformed profile id is not trustworthy.
      if (
        ref &&
        typeof ref === "object" &&
        normalizeUserId(ref.userId) === owner &&
        isValidProfileId(ref.id)
      ) {
        localStorage.removeItem(LEGACY_LS_VAULT_REF);
      }
    }
  } catch { /* storage unavailable */ }
}

function profileOwnedBy(ownerId) {
  return Boolean(
    profile &&
    profileOwnerId &&
    normalizeUserId(profileOwnerId) === normalizeUserId(ownerId) &&
    ownerMatchesCurrent(ownerId)
  );
}

async function verifySessionFallback() {
  const epoch = authEpoch;
  const owner = normalizeUserId(userIdOf(currentUser));
  let res;
  try {
    res = await fetch("/api/auth/me", { credentials: "same-origin" });
  } catch {
    if (epoch !== authEpoch || normalizeUserId(userIdOf(currentUser)) !== owner) return false;
    // Fail closed: keep requiring a fresh resolution until the server answers.
    lockForRevalidation();
    return false;
  }
  // A newer local login/logout superseded this request: never let a stale
  // response overwrite or lock the newer account state.
  if (epoch !== authEpoch || normalizeUserId(userIdOf(currentUser)) !== owner) return false;
  if (res.status === 401 || res.status === 403) {
    // The server confirmed there is no valid local session. Drop the stale
    // identity completely and stay stale until the host resolves who is signed in.
    invalidateIdentity(owner);
    return false;
  }
  if (!res.ok) {
    // An unverifiable session must never authorise profile access.
    lockForRevalidation();
    return false;
  }
  let me;
  try {
    me = await res.json();
  } catch {
    if (epoch !== authEpoch || normalizeUserId(userIdOf(currentUser)) !== owner) return false;
    lockForRevalidation();
    return false;
  }
  if (epoch !== authEpoch || normalizeUserId(userIdOf(currentUser)) !== owner) return false;
  if (!me || me.id === undefined || me.id === null) {
    lockForRevalidation();
    return false;
  }
  const meId = normalizeUserId(me.id);
  if (!meId) {
    lockForRevalidation();
    return false;
  }
  if (!owner) {
    // No locally cached identity can be authorised by a fallback response.
    // Drop the stale identity and let the host resolve who is signed in.
    invalidateIdentity(null);
    return false;
  }
  if (owner !== meId) {
    // The server now belongs to a different account. The old identity is no
    // longer usable: drop it, lock decrypted state and require a fresh
    // resolution. Encrypted per-account records are deliberately preserved.
    invalidateIdentity(owner);
    return false;
  }
  // Only now, with the same owner confirmed, may the gate become fresh.
  window.SAMAJH_AUTH_STALE = false;
  return true;
}

async function ensureAuthFresh() {
  if (!window.SAMAJH_AUTH_STALE) return true;
  const sync = authSyncController();
  if (!sync) return verifySessionFallback();
  const beforeId = normalizeUserId(userIdOf(currentUser));
  const epoch = authEpoch;
  let result;
  try {
    result = await sync.revalidate();
  } catch {
    if (epoch !== authEpoch || normalizeUserId(userIdOf(currentUser)) !== beforeId) return false;
    lockProfile();
    return false;
  }
  // Local account state changed while revalidation was in flight.
  if (epoch !== authEpoch || normalizeUserId(userIdOf(currentUser)) !== beforeId) return false;
  if (!result) {
    lockProfile();
    return false;
  }
  if (result.stale) return false;
  if (result.changed || result.expired) {
    clearVaultRef(beforeId);
    lockProfile();
    return false;
  }
  if (!result.ok) {
    lockProfile();
    return false;
  }
  if (normalizeUserId(userIdOf(currentUser)) !== beforeId) {
    clearVaultRef(beforeId);
    lockProfile();
    return false;
  }
  return true;
}

/* ---------- legacy profile recovery / hint UI ---------- */
function legacyProfileExists() {
  try {
    return Boolean(localStorage.getItem(LEGACY_LS_LOCAL_BLOB));
  } catch {
    return false;
  }
}

function ensureLegacyRecoveryButton() {
  if (legacyRecoveryBtn) return legacyRecoveryBtn;
  const existing = document.getElementById("af-legacy-recover-btn");
  if (existing && existing.tagName === "BUTTON") {
    legacyRecoveryBtn = existing;
    return legacyRecoveryBtn;
  }
  const btn = document.createElement("button");
  btn.id = "af-legacy-recover-btn";
  btn.type = "button";
  btn.className = "link-btn";
  btn.textContent = tr("af.recover", "Recover an older unlinked profile");
  btn.hidden = true;
  btn.addEventListener("click", recoverLegacyProfile);
  const host = $("af-profile-body");
  if (host && typeof host.appendChild === "function") host.appendChild(btn);
  legacyRecoveryBtn = btn;
  return legacyRecoveryBtn;
}

function autofillSummary() {
  const owner = normalizeUserId(userIdOf(currentUser));
  const activeProfile = activeProfileForCurrentUser();
  const template = activeProfile ? currentTemplate() : null;
  let hasProfile = false;
  if (owner) {
    try { hasProfile = Boolean(localStorage.getItem(profileStorageKey(owner))); } catch { /* ignore */ }
  }
  return {
    signedIn: Boolean(owner),
    hasProfile,
    unlocked: Boolean(profile && profileOwnerId && ownerMatchesCurrent(profileOwnerId)),
    templateCount: Array.isArray(templates) ? templates.length : 0,
    prepared: template?.fields.some((field) => valueFor(field.profile, activeProfile))
      ? { name: template.name, missing: template.fields.filter((field) => field.required && !valueFor(field.profile, activeProfile)).length }
      : null,
  };
}

function publishAutofillSummary() {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  try {
    if (typeof CustomEvent !== "function") return;
    window.dispatchEvent(new CustomEvent("samajh:autofill-summary", { detail: autofillSummary() }));
  } catch { /* ignore */ }
}

function updateAccountUI() {
  const owner = normalizeUserId(userIdOf(currentUser));
  const hint = $("af-lock-hint");
  let hasOwn = false;
  if (owner) {
    try { hasOwn = Boolean(localStorage.getItem(profileStorageKey(owner))); } catch { /* ignore */ }
  }
  if (hint) {
    if (!owner) {
      hint.textContent = tr("af.hint.signin", "Sign in to create or unlock your encrypted profile.");
    } else if (hasOwn) {
      hint.textContent = tr("af.hint.hasOwn", "A saved encrypted profile is on this device. Enter your passphrase to unlock it.");
    } else {
      hint.textContent = tr("af.hint.create", "Create or unlock a profile with a passphrase. The passphrase never leaves this device.");
    }
  }
  const btn = ensureLegacyRecoveryButton();
  if (btn) btn.hidden = !(owner && legacyProfileExists());
  publishAutofillSummary();
}

/* ---------- lock / unlock ---------- */
async function unlock() {
  const owner = normalizeUserId(userIdOf(currentUser));
  if (!owner) {
    toast(tr("af.toast.signinUnlock", "Sign in to unlock your encrypted profile."));
    return;
  }
  const pass = $("af-passphrase").value;
  if (!pass || pass.length < 8) {
    toast(tr("af.toast.passLength", "Use a passphrase of at least 8 characters."));
    return;
  }
  const epoch = authEpoch;
  if (!(await ensureAuthFresh())) return;
  if (epoch !== authEpoch || !ownerMatchesCurrent(owner)) return;
  try {
    const record = readProfileRecord(owner);
    if (record) {
      const decrypted = await decryptProfile(pass, record.bundle, owner);
      if (epoch !== authEpoch || !ownerMatchesCurrent(owner)) return;
      profile = decrypted && typeof decrypted === "object" ? decrypted : {};
      localBundle = record.bundle;
      toast(tr("af.toast.unlocked", "Profile unlocked."));
    } else {
      if (epoch !== authEpoch || !ownerMatchesCurrent(owner)) return;
      profile = {};
      localBundle = null;
      toast(tr("af.toast.created", "New secure profile created. Fill it and save."));
    }
    passphrase = pass;
    profileOwnerId = owner;
    revealed.clear();
    setUnlocked(true);
    renderProfileFields();
    renderFillGrid();
  } catch (e) {
    if (epoch !== authEpoch || !ownerMatchesCurrent(owner)) return;
    if (e && e.message === "owner-mismatch") {
      toast(tr("af.toast.ownerMismatch", "The stored profile belongs to another account and was not opened."));
    } else if (e && e.message === "corrupt-profile") {
      toast(tr("af.toast.corrupt", "The stored profile data is damaged and was not opened."));
    } else {
      toast(tr("af.toast.wrongPass", "Wrong passphrase for the saved profile."));
    }
  }
}

async function recoverLegacyProfile() {
  const owner = normalizeUserId(userIdOf(currentUser));
  if (!owner) {
    toast(tr("af.toast.signinRecover", "Sign in to recover an older profile into your account."));
    return;
  }
  const pass = $("af-passphrase").value;
  if (!pass || pass.length < 8) {
    toast(tr("af.toast.oldPassLength", "Enter the older profile's passphrase (at least 8 characters)."));
    return;
  }
  const confirmed = typeof window.confirm === "function"
    ? window.confirm(tr("af.confirmRecover", "This older profile is not linked to any account. Recover it only if you know it is yours. It will be encrypted for your signed-in account on this device."))
    : false;
  if (!confirmed) return;
  const epoch = authEpoch;
  if (!(await ensureAuthFresh())) return;
  if (epoch !== authEpoch || !ownerMatchesCurrent(owner)) return;
  let legacy;
  try { legacy = localStorage.getItem(LEGACY_LS_LOCAL_BLOB); } catch { legacy = null; }
  if (!legacy) {
    toast(tr("af.toast.noLegacy", "No older unlinked profile was found."));
    updateAccountUI();
    return;
  }
  let values;
  try {
    values = await decryptLegacyBundle(pass, legacy);
  } catch {
    if (epoch === authEpoch && ownerMatchesCurrent(owner)) {
      toast(tr("af.toast.legacyUnlockFail", "Could not unlock the older profile with that passphrase."));
    }
    return;
  }
  if (epoch !== authEpoch || !ownerMatchesCurrent(owner)) return;
  if (!values || typeof values !== "object" || Array.isArray(values)) {
    toast(tr("af.toast.legacyUnsafe", "The older profile could not be read safely."));
    return;
  }
  let existing = null;
  try { existing = readProfileRecord(owner); } catch { existing = true; }
  if (existing) {
    toast(tr("af.toast.alreadyOwned", "This account already has a profile. It was not overwritten."));
    return;
  }
  const bundle = await encryptProfile(pass, values, owner);
  if (epoch !== authEpoch || !ownerMatchesCurrent(owner)) return;
  try {
    writeProfileRecord(owner, bundle);
  } catch {
    if (epoch === authEpoch && ownerMatchesCurrent(owner)) {
      toast(tr("af.toast.recoverSaveFail", "Could not save the recovered profile on this device. The older profile was preserved."));
    }
    return;
  }
  // Remove the unowned copy only after the owner-bound copy is safely stored.
  if (epoch === authEpoch && ownerMatchesCurrent(owner)) {
    try { localStorage.removeItem(LEGACY_LS_LOCAL_BLOB); } catch { /* ignore */ }
  }
  localBundle = bundle;
  passphrase = pass;
  profile = values;
  profileOwnerId = owner;
  revealed.clear();
  setUnlocked(true);
  renderProfileFields();
  renderFillGrid();
  updateAccountUI();
  toast(tr("af.toast.recovered", "Older profile recovered into your account."));
}

function setUnlocked(on) {
  $("af-lock-badge").textContent = on
    ? tr("af.badge.unlocked", "Unlocked · encrypted on this device")
    : tr("af.badge.locked", "Locked");
  $("af-lock-badge").dataset.locked = on ? "false" : "true";
  $("af-lock-hint").hidden = on;
  $("af-profile-fields").hidden = !on;
  $("af-passphrase").disabled = on;
  $("af-unlock-btn").hidden = on;
  if (!on) {
    authEpoch += 1;
    passphrase = null;
    profile = null;
    profileOwnerId = null;
    localBundle = null;
    revealed.clear();
    // Clear rendered inputs before removing them so no decrypted value can
    // survive in the DOM (or in a detached node held by an event handler).
    PROFILE_FIELDS.forEach((f) => {
      const el = $("af-f-" + f.id);
      if (!el) return;
      el.value = f.sensitive ? maskValue("") : "";
      if (f.sensitive) el.readOnly = true;
    });
    const grid = $("af-fields-grid");
    if (grid) grid.innerHTML = "";
    const printHost = document.getElementById("af-print-host");
    if (printHost) printHost.innerHTML = "";
    const note = $("af-sync-note");
    if (note) {
      note.textContent = "";
      delete note.dataset.afNoteKey;
    }
    renderFillGrid();
  }
  publishAutofillSummary();
}

function lockProfile() {
  setUnlocked(false);
  const passInput = $("af-passphrase");
  if (passInput) passInput.value = "";
}

function isValidProfileId(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) && value > 0;
  if (typeof value === "string") {
    if (!/^[1-9]\d*$/.test(value)) return false;
    return Number.isSafeInteger(Number(value));
  }
  return false;
}

function readVaultRef(ownerId) {
  const owner = normalizeUserId(ownerId);
  const key = vaultRefStorageKey(owner);
  if (!key) return null;
  let raw;
  try {
    raw = localStorage.getItem(key);
  } catch {
    return null;
  }
  if (!raw) {
    // Safely migrate a legacy reference only when its explicit owner matches.
    try {
      const legacyRaw = localStorage.getItem(LEGACY_LS_VAULT_REF);
      if (legacyRaw) {
        const legacy = JSON.parse(legacyRaw);
        if (
          legacy &&
          normalizeUserId(legacy.userId) === owner &&
          isValidProfileId(legacy.id)
        ) {
          writeVaultRef(owner, { userId: owner, id: legacy.id });
          if (localStorage.getItem(key)) localStorage.removeItem(LEGACY_LS_VAULT_REF);
          return { userId: owner, id: legacy.id };
        }
      }
    } catch { /* ignore malformed legacy metadata */ }
    return null;
  }
  try {
    const ref = JSON.parse(raw);
    if (
      ref &&
      normalizeUserId(ref.userId) === owner &&
      isValidProfileId(ref.id)
    ) {
      return { userId: owner, id: ref.id };
    }
  } catch { /* corrupt metadata */ }
  // Never keep a malformed or wrong-owner reference around.
  clearVaultRef(owner);
  return null;
}

function writeVaultRef(ownerId, ref) {
  const owner = normalizeUserId(ownerId);
  const key = vaultRefStorageKey(owner);
  if (!key) return;
  try {
    if (!ref) {
      localStorage.removeItem(key);
      return;
    }
    if (normalizeUserId(ref.userId) !== owner || !isValidProfileId(ref.id)) return;
    localStorage.setItem(key, JSON.stringify({ userId: owner, id: ref.id }));
  } catch { /* storage unavailable */ }
}

async function verifySessionUserId(expectedUserId) {
  const expected = normalizeUserId(expectedUserId);
  if (!expected) return "mismatch";
  let res;
  try {
    res = await fetch("/api/auth/me", { credentials: "same-origin" });
  } catch {
    return "failed";
  }
  if (res.status === 401 || res.status === 403) return "expired";
  if (!res.ok) return "failed";
  let me;
  try {
    me = await res.json();
  } catch {
    return "failed";
  }
  if (!me || me.id === undefined || me.id === null) return "failed";
  const actual = normalizeUserId(me.id);
  if (!actual) return "failed";
  return actual === expected ? "ok" : "mismatch";
}

function vaultIdentityStable(ownerId, epoch) {
  return epoch === authEpoch && ownerMatchesCurrent(ownerId);
}

async function guardedVaultFetch(url, options, ownerId, epoch) {
  const owner = normalizeUserId(ownerId);
  if (!owner || !vaultIdentityStable(owner, epoch)) return { aborted: "mismatch" };
  // Client-side preflight is supplementary only. The same expected owner is
  // sent with the request so the server can enforce it against the cookie.
  const session = await verifySessionUserId(owner);
  if (session === "expired" || session === "mismatch") {
    if (vaultIdentityStable(owner, epoch)) invalidateIdentity(owner);
    return { aborted: session };
  }
  if (session !== "ok") {
    if (vaultIdentityStable(owner, epoch)) lockForRevalidation();
    return { aborted: "failed" };
  }
  if (!vaultIdentityStable(owner, epoch)) return { aborted: "mismatch" };
  const baseOptions = options || {};
  const guardedOptions = {
    ...baseOptions,
    headers: {
      ...(baseOptions.headers || {}),
      "X-Samajh-Expected-User": owner,
    },
  };
  let res;
  try {
    res = await fetch(url, guardedOptions);
  } catch {
    if (vaultIdentityStable(owner, epoch)) lockForRevalidation();
    return { aborted: "failed" };
  }
  if (!vaultIdentityStable(owner, epoch)) return { aborted: "mismatch" };
  if (res.status === 401) {
    invalidateIdentity(owner);
    return { aborted: "expired", res };
  }
  if (res.status === 403) {
    invalidateIdentity(owner);
    return { aborted: "mismatch", res };
  }
  return { res };
}

function vaultWriteConfirmed(data, expectedProfileId, ownerId) {
  const owner = normalizeUserId(ownerId);
  if (!owner) return false;
  if (!data || typeof data !== "object") return false;
  if (normalizeUserId(data.owner_id) !== owner) return false;
  if (!isValidProfileId(data.id) || String(data.id) !== String(expectedProfileId)) {
    return false;
  }
  return true;
}

async function confirmVaultWrite(res, expectedProfileId, ownerId, epoch = authEpoch) {
  const owner = normalizeUserId(ownerId);
  let data;
  try {
    data = await res.json();
  } catch {
    if (vaultIdentityStable(owner, epoch)) lockForRevalidation();
    return false;
  }
  if (!vaultIdentityStable(owner, epoch)) return false;
  if (vaultWriteConfirmed(data, expectedProfileId, owner)) return true;
  if (!owner) return false;
  // Any successful write response without an explicit matching owner_id is a
  // confirmed ownership failure: fail closed on identity, not just the view.
  const hasMatchingOwner =
    data && typeof data === "object" && normalizeUserId(data.owner_id) === owner;
  if (!hasMatchingOwner) invalidateIdentity(owner);
  else lockForRevalidation();
  return false;
}

function abortStatus(aborted) {
  return aborted === "expired" || aborted === "mismatch" ? aborted : "failed";
}

async function syncBundleToVault(bundle, ownerId, epoch) {
  const owner = normalizeUserId(ownerId);
  if (!owner) return "signed_out";
  if (!ownerMatchesCurrent(owner) || epoch !== authEpoch) return "mismatch";

  async function putProfile(profileId) {
    return guardedVaultFetch(`/api/vault/profiles/${encodeURIComponent(profileId)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ name: "Main profile", blob: bundle }),
    }, owner, epoch);
  }

  let ref = readVaultRef(owner);
  if (ref && ref.userId === owner) {
    const put = await putProfile(ref.id);
    if (put.aborted) return abortStatus(put.aborted);
    const res = put.res;
    if (res.ok) {
      const confirmed = await confirmVaultWrite(res, ref.id, owner, epoch);
      if (!vaultIdentityStable(owner, epoch)) return "mismatch";
      return confirmed ? "synced" : "failed";
    }
    if (res.status !== 404 && res.status !== 422 && res.status !== 400) {
      if (vaultIdentityStable(owner, epoch)) lockForRevalidation();
      return "failed";
    }
    if (!vaultIdentityStable(owner, epoch)) return "mismatch";
    clearVaultRef(owner);
    ref = null;
  }

  // No cached id (fresh browser or cleared storage): reuse an existing server
  // profile for this account before creating a new record.
  const list = await guardedVaultFetch("/api/vault/profiles", {
    credentials: "same-origin",
  }, owner, epoch);
  if (list.aborted) return abortStatus(list.aborted);
  if (!list.res.ok) {
    if (vaultIdentityStable(owner, epoch)) lockForRevalidation();
    return "failed";
  }
  let listing;
  try {
    listing = await list.res.json();
  } catch {
    if (vaultIdentityStable(owner, epoch)) lockForRevalidation();
    return "failed";
  }
  if (!vaultIdentityStable(owner, epoch)) return "mismatch";
  if (!listing || typeof listing !== "object" ||
      normalizeUserId(listing.owner_id) !== owner) {
    if (vaultIdentityStable(owner, epoch)) invalidateIdentity(owner);
    return "mismatch";
  }
  const allProfiles = Array.isArray(listing.profiles) ? listing.profiles : [];
  const profiles = allProfiles.filter((p) => p && isValidProfileId(p.id));
  const existing = profiles.find((p) => p.name === "Main profile") ||
    (profiles.length === 1 ? profiles[0] : null);
  if (existing) {
    const put = await putProfile(existing.id);
    if (put.aborted) return abortStatus(put.aborted);
    if (!put.res.ok) {
      if (vaultIdentityStable(owner, epoch)) lockForRevalidation();
      return "failed";
    }
    const confirmed = await confirmVaultWrite(put.res, existing.id, owner, epoch);
    if (!vaultIdentityStable(owner, epoch)) return "mismatch";
    if (!confirmed) return "failed";
    writeVaultRef(owner, { userId: owner, id: existing.id });
    return "synced";
  }

  const created = await guardedVaultFetch("/api/vault/profiles", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ name: "Main profile", blob: bundle }),
  }, owner, epoch);
  if (created.aborted) return abortStatus(created.aborted);
  if (!created.res.ok) {
    if (vaultIdentityStable(owner, epoch)) lockForRevalidation();
    return "failed";
  }
  let data;
  try {
    data = await created.res.json();
  } catch {
    if (vaultIdentityStable(owner, epoch)) lockForRevalidation();
    return "failed";
  }
  if (!vaultIdentityStable(owner, epoch)) return "mismatch";
  if (!data || typeof data !== "object") {
    if (vaultIdentityStable(owner, epoch)) lockForRevalidation();
    return "failed";
  }
  if (normalizeUserId(data.owner_id) !== owner) {
    if (vaultIdentityStable(owner, epoch)) invalidateIdentity(owner);
    return "mismatch";
  }
  if (!isValidProfileId(data.id)) {
    if (vaultIdentityStable(owner, epoch)) lockForRevalidation();
    return "failed";
  }
  writeVaultRef(owner, { userId: owner, id: data.id });
  return "synced";
}

function collectProfileValues() {
  const values = {};
  const owner = normalizeUserId(userIdOf(currentUser));
  if (!profileOwnedBy(owner)) {
    PROFILE_FIELDS.forEach((f) => { values[f.id] = ""; });
    return values;
  }
  PROFILE_FIELDS.forEach((f) => {
    let raw;
    if (f.sensitive && !revealed.has(f.id)) {
      // The visible text is a mask; the decrypted profile keeps the original.
      raw = originalValue(f.id);
    } else {
      const el = $("af-f-" + f.id);
      raw = el ? el.value : originalValue(f.id);
    }
    values[f.id] = String(raw ?? "").trim();
  });
  return values;
}

async function saveProfile() {
  const owner = normalizeUserId(userIdOf(currentUser));
  if (!owner || !profileOwnedBy(owner) || !passphrase || profile === null) return;
  const epoch = authEpoch;
  if (!(await ensureAuthFresh())) return;
  if (epoch !== authEpoch || !profileOwnedBy(owner)) return;
  if (!passphrase || profile === null) return;
  const values = collectProfileValues();
  if (!Object.values(values).some((v) => String(v || "").trim())) {
    toast(tr("af.toast.noValues", "Fill at least one value before saving."));
    return;
  }
  let bundle;
  try {
    bundle = await encryptProfile(passphrase, values, owner);
  } catch {
    if (ownerMatchesCurrent(owner)) toast(tr("af.toast.encryptFail", "Could not encrypt the profile."));
    return;
  }
  if (epoch !== authEpoch || !ownerMatchesCurrent(owner)) return;
  try {
    writeProfileRecord(owner, bundle);
  } catch {
    toast(tr("af.toast.saveFail", "Could not save the encrypted profile on this device."));
    return;
  }
  localBundle = bundle;
  profile = values;

  // optional server sync: ciphertext only, the server cannot open it
  const note = $("af-sync-note");
  const setSyncNote = (key, fallback) => {
    if (!note) return;
    note.dataset.afNoteKey = key;
    note.textContent = tr(key, fallback);
  };
  setSyncNote("af.note.savedLocal", "Saved on this device (encrypted).");
  if (ownerMatchesCurrent(owner)) {
    const status = await syncBundleToVault(bundle, owner, epoch);
    if (status === "mismatch" || status === "expired") {
      if (epoch === authEpoch && ownerMatchesCurrent(owner)) invalidateIdentity(owner);
      return;
    }
    // If the account changed while sync was in flight, leave the newer
    // account's state untouched and abort silently.
    if (epoch !== authEpoch || !ownerMatchesCurrent(owner)) return;
    if (status === "synced") {
      setSyncNote("af.note.savedSynced", "Saved encrypted on this device + encrypted copy on the server (it cannot be read there).");
    } else if (status === "signed_out") {
      setSyncNote("af.note.savedOnly", "Saved encrypted on this device.");
    } else {
      setSyncNote("af.note.savedSkipped", "Saved encrypted on this device. Server copy skipped (try again after signing in).");
    }
  }
  if (epoch !== authEpoch || !profileOwnedBy(owner)) return;
  renderProfileFields();
  renderFillGrid();
  publishAutofillSummary();
  toast(tr("af.toast.saved", "Profile saved, encrypted."));
}

/* ---------- profile fields UI ---------- */
function renderProfileFields() {
  const grid = $("af-fields-grid");
  grid.innerHTML = "";
  const renderOwner = normalizeUserId(userIdOf(currentUser));
  if (!profileOwnedBy(renderOwner)) return;
  PROFILE_FIELDS.forEach((f) => {
    const wrap = document.createElement("label");
    wrap.className = "af-field" + (f.sensitive ? " is-sensitive" : "");
    const label = tr("af.field." + f.id, f.label);
    const span = document.createElement("span");
    span.textContent = label;
    const input = document.createElement("input");
    input.id = "af-f-" + f.id;
    input.type = f.type || "text";
    input.autocomplete = "off";
    const visible = !f.sensitive || revealed.has(f.id);
    input.value = visible ? originalValue(f.id) : maskValue(originalValue(f.id));
    if (f.sensitive) {
      input.readOnly = !visible;
      const eye = document.createElement("button");
      eye.type = "button";
      eye.className = "af-eye";
      eye.textContent = visible ? "👁" : "🙈";
      eye.setAttribute("aria-label", tr("af.eyeAria", "Show or hide {label}", { label }));
      // Keep the input focused while clicking the eye so blur does not
      // re-mask first and turn the intended hide click into another reveal.
      eye.addEventListener("mousedown", (e) => {
        if (e && e.preventDefault) e.preventDefault();
      });
      eye.addEventListener("click", async () => {
        const owner = normalizeUserId(userIdOf(currentUser));
        if (!profileOwnedBy(owner)) return;
        if (revealed.has(f.id)) {
          // Preserve an edit made while visible; never copy masked text.
          if (profileOwnedBy(owner)) profile[f.id] = input.value.trim();
          revealed.delete(f.id);
          input.value = maskValue(originalValue(f.id));
          input.readOnly = true;
          eye.textContent = "🙈";
        } else {
          const epoch = authEpoch;
          if (!(await ensureAuthFresh())) return;
          // Profile may have been locked or the account switched while the
          // async revalidation was in flight: do not resume revealing.
          if (epoch !== authEpoch || !profileOwnedBy(owner)) return;
          revealed.add(f.id);
          input.value = originalValue(f.id);
          input.readOnly = false;
          eye.textContent = "👁";
          input.focus();
        }
      });
      input.addEventListener("blur", () => {
        const owner = normalizeUserId(userIdOf(currentUser));
        if (!profileOwnedBy(owner)) return;
        if (revealed.has(f.id)) {
          // The revealed value is the user's real edit; keep it as original,
          // then re-mask so the value is not left exposed on screen.
          if (profileOwnedBy(owner)) profile[f.id] = input.value.trim();
          revealed.delete(f.id);
          input.value = maskValue(originalValue(f.id));
          input.readOnly = true;
          eye.textContent = "🙈";
        } else {
          // Masked text is presentation-only and must never become the value.
          input.value = maskValue(originalValue(f.id));
          input.readOnly = true;
        }
      });
      wrap.appendChild(eye);
    }
    wrap.appendChild(span);
    wrap.appendChild(input);
    grid.appendChild(wrap);
  });
}

/* ---------- templates + fill ---------- */
let templatesLoaded = false;

function refreshTemplateSelectLanguage() {
  const select = $("af-template-select");
  if (!select) return;
  const current = select.value;
  if (!templates.length) {
    select.innerHTML = `<option value="">${tr("af.templateUnavailable", "Templates unavailable")}</option>`;
  } else {
    select.innerHTML = `<option value="">${tr("af.chooseForm", "Choose a form…")}</option>` +
      templates.map((t) => `<option value="${t.id}">${t.name}</option>`).join("");
  }
  if (current) select.value = current;
}

async function loadTemplates() {
  const select = $("af-template-select");
  try {
    const res = await fetch("/api/autofill/templates", { credentials: "same-origin" });
    const data = await res.json();
    templates = data.templates || [];
  } catch {
    templates = [];
  }
  templatesLoaded = true;
  refreshTemplateSelectLanguage();
  publishAutofillSummary();
  if (!templates.length) return;
  $("af-proof-note").textContent = "";
  renderFillGrid();
}

function currentTemplate() {
  return templates.find((t) => t.id === $("af-template-select").value) || null;
}

function valueFor(profileKey, profile) {
  if (!profile) return "";
  return String(profile[profileKey] || "").trim();
}

function renderFillGrid() {
  const grid = $("af-fill-grid");
  const tpl = currentTemplate();
  const proof = $("af-proof-note");
  const activeProfile = activeProfileForCurrentUser();
  $("af-copy-btn").disabled = true;
  $("af-print-btn").disabled = true;
  $("af-download-btn").disabled = true;
  if (!tpl) {
    grid.innerHTML = "";
    proof.textContent = "";
    return;
  }
  proof.textContent = tpl.proofs && tpl.proofs.length
    ? tr("af.proofsPrefix", "Documents to carry:") + " " + tpl.proofs.join(" · ") +
      (tpl.office ? ` · ${tr("af.proofOffice", "Where:")} ${tpl.office}` : "")
    : "";
  const fields = tpl.fields.map((f) => {
    const val = valueFor(f.profile, activeProfile);
    const masked = SENSITIVE_FIELDS.has(f.profile) ? maskValue(val) : val;
    return `
      <label class="af-field${f.sensitive ? " is-sensitive" : ""}${f.required && !val ? " is-missing" : ""}">
        <span>${f.label}${f.required ? " *" : ""}</span>
        <input readonly data-fill value="${masked.replace(/"/g, "&quot;")}" />
      </label>`;
  }).join("");
  const missing = tpl.fields.filter((f) => f.required && !valueFor(f.profile, activeProfile));
  const missingText = missing.length === 1
    ? tr("af.missingOne", "1 required value is missing from your profile — add it above and save.")
    : tr("af.missingMany", "{n} required values are missing from your profile — add them above and save.", { n: missing.length });
  grid.innerHTML = fields + (missing.length
    ? `<p class="af-missing muted small">${missingText}</p>`
    : "");
  const canFill = tpl.fields.some((f) => valueFor(f.profile, activeProfile));
  $("af-copy-btn").disabled = !canFill;
  $("af-print-btn").disabled = !canFill;
  $("af-download-btn").disabled = !canFill;
}

function fillValues() {
  const tpl = currentTemplate();
  const activeProfile = activeProfileForCurrentUser();
  if (!tpl || !activeProfile) return [];
  return tpl.fields
    .map((f) => ({ label: f.label, value: valueFor(f.profile, activeProfile), required: !!f.required }))
    .filter((x) => x.value);
}

async function copyValues() {
  const owner = normalizeUserId(userIdOf(currentUser));
  if (!profileOwnedBy(owner)) return;
  const epoch = authEpoch;
  if (!(await ensureAuthFresh())) return;
  if (epoch !== authEpoch || !profileOwnedBy(owner)) return;
  const rows = fillValues();
  if (!rows.length) return;
  const tpl = currentTemplate();
  const text = `${tpl.name}\n` + rows.map((r) => `${r.label}: ${r.value}`).join("\n");
  if (epoch !== authEpoch || !profileOwnedBy(owner)) return;
  try {
    await navigator.clipboard.writeText(text);
    if (epoch !== authEpoch || !profileOwnedBy(owner)) return;
    toast(tr("af.toast.copied", "Filled values copied. Paste them into the real form."));
  } catch {
    if (epoch !== authEpoch || !profileOwnedBy(owner)) return;
    toast(tr("af.toast.copyFail", "Copy failed. Use the printable sheet instead."));
  }
}

async function printSheet() {
  const owner = normalizeUserId(userIdOf(currentUser));
  if (!profileOwnedBy(owner)) return;
  const epoch = authEpoch;
  if (!(await ensureAuthFresh())) return;
  if (epoch !== authEpoch || !profileOwnedBy(owner)) return;
  const tpl = currentTemplate();
  const rows = fillValues();
  if (!tpl || !rows.length) return;
  if (epoch !== authEpoch || !profileOwnedBy(owner)) return;
  const original = $("af-print-host");
  const host = original || document.createElement("div");
  host.id = "af-print-host";
  const locale = (document.documentElement && document.documentElement.lang) || "en-IN";
  const date = new Date().toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" });
  host.innerHTML = `
    <div class="af-sheet">
      <h1>${tpl.name}</h1>
      <p class="af-sheet-sub">${tr("af.print.sub", "Filled from your encrypted Samajh profile · {date}", { date })}</p>
      <table>
        ${rows.map((r) => `<tr><th>${r.label}</th><td>${r.value}</td></tr>`).join("")}
      </table>
      <p class="af-sheet-note">${tpl.office
        ? tr("af.print.where", "Where to submit: {office}", { office: tpl.office })
        : tr("af.print.whereFallback", "Where to submit: see the form guide tab")}</p>
    </div>`;
  if (epoch !== authEpoch || !profileOwnedBy(owner)) {
    host.innerHTML = "";
    return;
  }
  if (!original) document.body.appendChild(host);
  document.body.classList.add("af-printing");
  window.print();
  setTimeout(() => {
    document.body.classList.remove("af-printing");
    if (!original) host.remove();
  }, 400);
}

async function downloadValues() {
  const owner = normalizeUserId(userIdOf(currentUser));
  if (!profileOwnedBy(owner)) return;
  const epoch = authEpoch;
  if (!(await ensureAuthFresh())) return;
  if (epoch !== authEpoch || !profileOwnedBy(owner)) return;
  const tpl = currentTemplate();
  const rows = fillValues();
  if (!tpl || !rows.length) return;
  if (epoch !== authEpoch || !profileOwnedBy(owner)) return;
  const data = { form: tpl.name, filled_on: new Date().toISOString(), values: Object.fromEntries(rows.map((r) => [r.label, r.value])) };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "samajh-filled-" + tpl.id + ".json";
  a.click();
  URL.revokeObjectURL(a.href);
  toast(tr("af.toast.downloaded", "Values downloaded to this device only."));
}

/* ---------- auth state from app.js (single source of truth) ---------- */
function userIdOf(user) {
  if (!user || user.id === undefined || user.id === null) return null;
  return String(user.id);
}

window.addEventListener("samajh:user", (e) => {
  const nextUser = (e && e.detail) || null;
  const prevId = normalizeUserId(userIdOf(currentUser));
  const nextId = normalizeUserId(userIdOf(nextUser));
  currentUser = nextUser;
  window.SAMAJH_USER = nextUser;
  if (prevId && prevId !== nextId) {
    // Logout or a direct account switch: clear only the previous account's
    // cached server reference and lock decrypted memory. Encrypted profiles
    // for every account stay intact on this device.
    clearVaultRef(prevId);
    lockProfile();
  } else if (profileOwnerId && profileOwnerId !== nextId) {
    clearVaultRef(profileOwnerId);
    lockProfile();
  }
  if (prevId !== nextId || !profileOwnerId) updateAccountUI();
});

window.addEventListener("samajh:account-deleted", (e) => {
  const deletedId = normalizeUserId(e && e.detail && e.detail.userId);
  if (!deletedId) return; // never guess whose data to erase
  deleteProfileRecord(deletedId);
  clearVaultRef(deletedId);
  if (profileOwnerId === deletedId || normalizeUserId(userIdOf(currentUser)) === deletedId) {
    lockProfile();
  }
  updateAccountUI();
});

window.addEventListener("samajh:auth-invalidated", () => {
  // Remote logout/account change/expiry: drop only this owner's vault ref and
  // all decrypted in-memory state, but keep every locally encrypted profile.
  const owner = profileOwnerId || normalizeUserId(userIdOf(currentUser));
  if (owner) clearVaultRef(owner);
  lockProfile();
});

window.addEventListener("samajh:i18n", () => {
  updateAccountUI();
  if (legacyRecoveryBtn) {
    legacyRecoveryBtn.textContent = tr("af.recover", "Recover an older unlinked profile");
  }
  const unlocked = Boolean(profile && profileOwnerId && ownerMatchesCurrent(profileOwnerId));
  const badge = $("af-lock-badge");
  if (badge) {
    badge.textContent = unlocked
      ? tr("af.badge.unlocked", "Unlocked · encrypted on this device")
      : tr("af.badge.locked", "Locked");
  }
  const note = $("af-sync-note");
  if (note && note.dataset.afNoteKey) {
    const key = note.dataset.afNoteKey;
    const fallbacks = {
      "af.note.savedLocal": "Saved on this device (encrypted).",
      "af.note.savedSynced": "Saved encrypted on this device + encrypted copy on the server (it cannot be read there).",
      "af.note.savedOnly": "Saved encrypted on this device.",
      "af.note.savedSkipped": "Saved encrypted on this device. Server copy skipped (try again after signing in).",
    };
    note.textContent = tr(key, fallbacks[key] || "");
  }
  if (templatesLoaded) refreshTemplateSelectLanguage();
  if (unlocked) {
    // Preserve any unsaved edits the user has typed, including revealed
    // sensitive fields, across a language switch.
    const draft = {};
    PROFILE_FIELDS.forEach((f) => {
      const el = $("af-f-" + f.id);
      if (el) draft[f.id] = el.value;
    });
    renderProfileFields();
    PROFILE_FIELDS.forEach((f) => {
      if (!Object.prototype.hasOwnProperty.call(draft, f.id)) return;
      const el = $("af-f-" + f.id);
      // Never restore a real value into a field that should be masked. The
      // key is only copied when the field was visible (not sensitive or
      // currently revealed); masked display text is safe either way.
      if (!el) return;
      if (f.sensitive && !revealed.has(f.id)) {
        el.value = maskValue(originalValue(f.id));
      } else {
        el.value = draft[f.id];
      }
    });
  }
  renderFillGrid();
});

function revalidateOnReturn() {
  markAuthStale();
  const sync = authSyncController();
  if (sync) {
    sync.revalidate().catch(() => {});
  } else {
    verifySessionFallback().catch(() => {});
  }
}

function installStandaloneRevalidation() {
  if (authSyncController()) return;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden || document.visibilityState === "hidden") {
      markAuthStale();
      return;
    }
    revalidateOnReturn();
  });
  window.addEventListener("blur", markAuthStale);
  window.addEventListener("focus", revalidateOnReturn);
}

/* ---------- boot ---------- */
function init() {
  if (window.SAMAJH_USER === undefined) window.SAMAJH_USER = null;
  currentUser = window.SAMAJH_USER || null;
  setUnlocked(false);
  $("af-unlock-btn").addEventListener("click", unlock);
  $("af-passphrase").addEventListener("keydown", (e) => {
    if (e.key === "Enter") unlock();
  });
  $("af-save-btn").addEventListener("click", saveProfile);
  $("af-clear-btn").addEventListener("click", () => {
    if (!profileOwnedBy(normalizeUserId(userIdOf(currentUser)))) return;
    PROFILE_FIELDS.forEach((f) => {
      if (profile) profile[f.id] = "";
      const el = $("af-f-" + f.id);
      if (el) el.value = "";
    });
    toast(tr("af.toast.cleared", "Fields cleared. Save to keep the empty profile."));
  });
  $("af-template-select").addEventListener("change", () => {
    renderFillGrid();
    publishAutofillSummary();
  });
  $("af-copy-btn").addEventListener("click", copyValues);
  $("af-print-btn").addEventListener("click", printSheet);
  $("af-download-btn").addEventListener("click", downloadValues);
  const capMenu = $("sarthi-cap-menu");
  if (capMenu) {
    capMenu.addEventListener("click", (event) => {
      const target = event.target;
      const item = target && typeof target.closest === "function"
        ? target.closest('[data-capability="autofill"], [data-open-tab="autofill"]')
        : null;
      if (item && !templates.length) loadTemplates();
    });
  }

  localBundle = null;
  updateAccountUI();
  installStandaloneRevalidation();
  loadTemplates();
}

window.SAMAJH_GET_AUTOFILL_SUMMARY = () => autofillSummary();

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
