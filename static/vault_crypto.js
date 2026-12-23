/* Samajh Zero-Knowledge Vault Cryptography (Browser + Node v24 Web Crypto API).
 *
 * Protocol: zk-aes256gcm-v2
 * - KDF: PBKDF2-SHA256 (600,000 iterations default, random 16-byte salt)
 * - VMK: Random 256-bit AES-GCM Vault Master Key per user
 *   - Wrapped by PWK (passphrase-derived) with AAD: samajh:zk:vmk:pw:v2|<userId>|<keyVersion>
 *   - Wrapped by RWK (HKDF-SHA256 of 256-bit Recovery Key) with AAD: samajh:zk:vmk:rec:v2|<userId>|<keyVersion>
 *   - Verification blob: AES-256-GCM(VMK, "samajh:zk:verify:v2|<userId>", iv)
 * - Per-document DEK: Random 256-bit AES-GCM key
 *   - Wrapped by VMK with AAD: samajh:zk:doc:dek:v2|<userId>|<docUuid>|<keyVersion>
 *   - File blob AAD: samajh:zk:doc:file:v2|<userId>|<docUuid>|<docTypeId>
 *   - Structured fields AAD: samajh:zk:doc:fields:v2|<userId>|<docUuid>|<docTypeId>
 *   - Metadata blob AAD: samajh:zk:doc:meta:v2|<userId>|<docUuid>|<docTypeId>
 *
 * Zero plaintext keys, passphrases, or recovery keys are persisted to storage
 * or transmitted to the backend. Unlocked VMKs are held strictly in memory as
 * non-extractable CryptoKey handles.
 */

export const ENCRYPTION_VERSION = "zk-aes256gcm-v2";
export const KDF_ALG = "PBKDF2-SHA256";
export const DEFAULT_KDF_ITERATIONS = 600_000;
export const RECOVERY_HKDF_INFO = "samajh:zk:recovery:v2";
export const MIN_PASSPHRASE_LENGTH = 10;

const te = new TextEncoder();
const td = new TextDecoder();

function subtle() {
  const s = globalThis.crypto && globalThis.crypto.subtle;
  if (!s) throw new Error("Web Crypto API is unavailable. Use HTTPS or localhost in a modern browser.");
  return s;
}

export function randomBytes(length) {
  const out = new Uint8Array(length);
  globalThis.crypto.getRandomValues(out);
  return out;
}

export function bytesToBase64(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < view.length; i += chunk) {
    bin += String.fromCharCode(...view.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function base64ToBytes(b64) {
  const bin = atob(String(b64 || ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function formatRecoveryKey(rawBytes) {
  const hex = Array.from(rawBytes, (b) => b.toString(16).padStart(2, "0").toUpperCase()).join("");
  const groups = [];
  for (let i = 0; i < hex.length; i += 4) groups.push(hex.slice(i, i + 4));
  return groups.join("-");
}

export function parseRecoveryKey(input) {
  const clean = String(input || "").replace(/[\s-]+/g, "").toUpperCase();
  if (!/^[0-9A-F]{64}$/.test(clean)) {
    throw new Error("Recovery Key must contain 64 hexadecimal characters (256 bits).");
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function generateUuid() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  const b = randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// AAD builders — keep identical across web app, MV3 extension, and tests.
export const aadVmkPw = (userId, keyVersion) => te.encode(`samajh:zk:vmk:pw:v2|${userId}|${keyVersion}`);
export const aadVmkRec = (userId, keyVersion) => te.encode(`samajh:zk:vmk:rec:v2|${userId}|${keyVersion}`);
export const aadVerify = (userId) => te.encode(`samajh:zk:verify:v2|${userId}`);
export const aadDocDek = (userId, docUuid, keyVersion) => te.encode(`samajh:zk:doc:dek:v2|${userId}|${docUuid}|${keyVersion}`);
export const aadDocFile = (userId, docUuid, docTypeId) => te.encode(`samajh:zk:doc:file:v2|${userId}|${docUuid}|${docTypeId}`);
export const aadDocFields = (userId, docUuid, docTypeId) => te.encode(`samajh:zk:doc:fields:v2|${userId}|${docUuid}|${docTypeId}`);
export const aadDocMeta = (userId, docUuid, docTypeId) => te.encode(`samajh:zk:doc:meta:v2|${userId}|${docUuid}|${docTypeId}`);

async function derivePassphraseKey(passphrase, saltBytes, iterations) {
  const material = await subtle().importKey(
    "raw",
    te.encode(String(passphrase)),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return subtle().deriveKey(
    { name: "PBKDF2", salt: saltBytes, iterations, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function deriveRecoveryKey(recoveryBytes) {
  const hkdfBase = await subtle().importKey(
    "raw",
    recoveryBytes,
    "HKDF",
    false,
    ["deriveKey"],
  );
  return subtle().deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: te.encode(RECOVERY_HKDF_INFO) },
    hkdfBase,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function importNonExtractableAesKey(rawBytes) {
  return subtle().importKey("raw", rawBytes, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

async function gcmEncrypt(key, plaintextBytes, aadBytes) {
  const iv = randomBytes(12);
  const ct = await subtle().encrypt(
    { name: "AES-GCM", iv, additionalData: aadBytes, tagLength: 128 },
    key,
    plaintextBytes,
  );
  return { ct: new Uint8Array(ct), iv };
}

async function gcmDecrypt(key, ctBytes, ivBytes, aadBytes) {
  const pt = await subtle().decrypt(
    { name: "AES-GCM", iv: ivBytes, additionalData: aadBytes, tagLength: 128 },
    key,
    ctBytes,
  );
  return new Uint8Array(pt);
}

function zeroize(...arrays) {
  for (const a of arrays) {
    if (a && typeof a.fill === "function") a.fill(0);
  }
}

async function buildKeyringFromRawVmk({ userId, passphrase, rawVmk, rawRecovery, keyVersion, kdfIterations }) {
  const pwSalt = randomBytes(16);
  const pwk = await derivePassphraseKey(passphrase, pwSalt, kdfIterations);
  const rwk = await deriveRecoveryKey(rawRecovery);
  const vmkKey = await importNonExtractableAesKey(rawVmk);

  const pwWrap = await gcmEncrypt(pwk, rawVmk, aadVmkPw(userId, keyVersion));
  const recWrap = await gcmEncrypt(rwk, rawVmk, aadVmkRec(userId, keyVersion));
  const verify = await gcmEncrypt(vmkKey, aadVerify(userId), aadVerify(userId));

  return {
    vmkKey,
    keyringPayload: {
      key_version: keyVersion,
      kdf_alg: KDF_ALG,
      kdf_iterations: kdfIterations,
      pw_salt: bytesToBase64(pwSalt),
      pw_wrapped_vmk: bytesToBase64(pwWrap.ct),
      pw_iv: bytesToBase64(pwWrap.iv),
      recovery_wrapped_vmk: bytesToBase64(recWrap.ct),
      recovery_iv: bytesToBase64(recWrap.iv),
      verification_blob: bytesToBase64(verify.ct),
      verification_iv: bytesToBase64(verify.iv),
    },
  };
}

/**
 * Create a brand-new per-user Zero-Knowledge keyring.
 * Returns { keyringPayload, vmkKey, recoveryKeyFormatted }.
 * IMPORTANT: recoveryKeyFormatted MUST be displayed once to the user and NEVER sent to server.
 */
export async function setupKeyring(userId, passphrase, kdfIterations = DEFAULT_KDF_ITERATIONS) {
  if (!passphrase || String(passphrase).length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`Vault passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`);
  }
  const rawVmk = randomBytes(32);
  const rawRecovery = randomBytes(32);
  try {
    const recoveryKeyFormatted = formatRecoveryKey(rawRecovery);
    const { vmkKey, keyringPayload } = await buildKeyringFromRawVmk({
      userId,
      passphrase,
      rawVmk,
      rawRecovery,
      keyVersion: 1,
      kdfIterations,
    });
    return { keyringPayload, vmkKey, recoveryKeyFormatted };
  } finally {
    zeroize(rawVmk, rawRecovery);
  }
}

async function verifyVmk(vmkKey, userId, keyring) {
  const plain = await gcmDecrypt(
    vmkKey,
    base64ToBytes(keyring.verification_blob),
    base64ToBytes(keyring.verification_iv),
    aadVerify(userId),
  );
  const expected = `samajh:zk:verify:v2|${userId}`;
  if (td.decode(plain) !== expected) {
    throw new Error("Vault key verification failed.");
  }
}

async function unwrapRawVmkWithPassphrase(userId, passphrase, keyring) {
  const pwk = await derivePassphraseKey(
    passphrase,
    base64ToBytes(keyring.pw_salt),
    Number(keyring.kdf_iterations),
  );
  try {
    return await gcmDecrypt(
      pwk,
      base64ToBytes(keyring.pw_wrapped_vmk),
      base64ToBytes(keyring.pw_iv),
      aadVmkPw(userId, Number(keyring.key_version)),
    );
  } catch {
    throw new Error("Incorrect Vault passphrase or corrupted keyring.");
  }
}

async function unwrapRawVmkWithRecovery(userId, recoveryKeyText, keyring) {
  const recBytes = parseRecoveryKey(recoveryKeyText);
  try {
    const rwk = await deriveRecoveryKey(recBytes);
    try {
      return await gcmDecrypt(
        rwk,
        base64ToBytes(keyring.recovery_wrapped_vmk),
        base64ToBytes(keyring.recovery_iv),
        aadVmkRec(userId, Number(keyring.key_version)),
      );
    } catch {
      throw new Error("Invalid Recovery Key or corrupted keyring.");
    }
  } finally {
    zeroize(recBytes);
  }
}

export async function unlockWithPassphrase(userId, passphrase, keyring) {
  const rawVmk = await unwrapRawVmkWithPassphrase(userId, passphrase, keyring);
  try {
    const vmkKey = await importNonExtractableAesKey(rawVmk);
    await verifyVmk(vmkKey, userId, keyring);
    return vmkKey;
  } finally {
    zeroize(rawVmk);
  }
}

export async function unlockWithRecoveryKey(userId, recoveryKeyText, keyring) {
  const rawVmk = await unwrapRawVmkWithRecovery(userId, recoveryKeyText, keyring);
  try {
    const vmkKey = await importNonExtractableAesKey(rawVmk);
    await verifyVmk(vmkKey, userId, keyring);
    return vmkKey;
  } finally {
    zeroize(rawVmk);
  }
}

/**
 * Re-wrap the SAME VMK under a new passphrase (and optionally rotate Recovery Key).
 * Existing documents do NOT need re-encryption because key_version stays identical.
 */
export async function rotatePassphrase(userId, currentPassphraseOrRecovery, newPassphrase, keyring, useRecovery = false) {
  if (!newPassphrase || String(newPassphrase).length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`New Vault passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`);
  }
  const rawVmk = useRecovery
    ? await unwrapRawVmkWithRecovery(userId, currentPassphraseOrRecovery, keyring)
    : await unwrapRawVmkWithPassphrase(userId, currentPassphraseOrRecovery, keyring);
  const rawRecovery = randomBytes(32);
  try {
    const recoveryKeyFormatted = formatRecoveryKey(rawRecovery);
    const { vmkKey, keyringPayload } = await buildKeyringFromRawVmk({
      userId,
      passphrase: newPassphrase,
      rawVmk,
      rawRecovery,
      keyVersion: Number(keyring.key_version),
      kdfIterations: Number(keyring.kdf_iterations) || DEFAULT_KDF_ITERATIONS,
    });
    return { keyringPayload, vmkKey, recoveryKeyFormatted };
  } finally {
    zeroize(rawVmk, rawRecovery);
  }
}

/**
 * Rotate to a brand-new VMK (key_version + 1) and produce re-wrapped DEK envelopes
 * for every existing document metadata record (file blobs NEVER need re-upload!).
 */
export async function rotateVmk(userId, currentPassphrase, newPassphrase, keyring, docEnvelopes) {
  if (!newPassphrase || String(newPassphrase).length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`New Vault passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`);
  }
  const oldRawVmk = await unwrapRawVmkWithPassphrase(userId, currentPassphrase, keyring);
  const newRawVmk = randomBytes(32);
  const newRawRecovery = randomBytes(32);
  try {
    const oldVmkKey = await importNonExtractableAesKey(oldRawVmk);
    const oldKeyVersion = Number(keyring.key_version);
    const newKeyVersion = oldKeyVersion + 1;
    const recoveryKeyFormatted = formatRecoveryKey(newRawRecovery);
    const { vmkKey: newVmkKey, keyringPayload } = await buildKeyringFromRawVmk({
      userId,
      passphrase: newPassphrase,
      rawVmk: newRawVmk,
      rawRecovery: newRawRecovery,
      keyVersion: newKeyVersion,
      kdfIterations: Number(keyring.kdf_iterations) || DEFAULT_KDF_ITERATIONS,
    });
    const rewrapped = [];
    for (const doc of docEnvelopes || []) {
      const rawDek = await gcmDecrypt(
        oldVmkKey,
        base64ToBytes(doc.encrypted_key_envelope),
        base64ToBytes(doc.key_iv),
        aadDocDek(userId, doc.doc_uuid, Number(doc.key_version || oldKeyVersion)),
      );
      try {
        const encEnv = await gcmEncrypt(
          newVmkKey,
          rawDek,
          aadDocDek(userId, doc.doc_uuid, newKeyVersion),
        );
        rewrapped.push({
          doc_uuid: doc.doc_uuid,
          encrypted_key_envelope: bytesToBase64(encEnv.ct),
          key_iv: bytesToBase64(encEnv.iv),
          key_version: newKeyVersion,
        });
      } finally {
        zeroize(rawDek);
      }
    }
    return { keyringPayload, vmkKey: newVmkKey, recoveryKeyFormatted, rewrapped };
  } finally {
    zeroize(oldRawVmk, newRawVmk, newRawRecovery);
  }
}

/**
 * Encrypt file bytes, structured fields JSON, and metadata JSON with a unique
 * random 256-bit DEK wrapped by the user's VMK.
 */
export async function encryptDocumentPackage({
  userId,
  vmkKey,
  keyVersion,
  docUuid,
  docTypeId,
  isCustom = false,
  schemaVersion = 1,
  mimeClass = "pdf",
  fileBytes,
  structuredFields = {},
  meta = {},
  processingStatus = "stored",
  expiresAt = null,
}) {
  const id = docUuid || generateUuid();
  const storedTypeId = isCustom ? "other" : docTypeId;
  const rawDek = randomBytes(32);
  try {
    const dekKey = await importNonExtractableAesKey(rawDek);
    const encFile = await gcmEncrypt(dekKey, fileBytes, aadDocFile(userId, id, storedTypeId));
    const encFields = await gcmEncrypt(
      dekKey,
      te.encode(JSON.stringify(structuredFields || {})),
      aadDocFields(userId, id, storedTypeId),
    );
    const encMeta = await gcmEncrypt(
      dekKey,
      te.encode(JSON.stringify(meta || {})),
      aadDocMeta(userId, id, storedTypeId),
    );
    const encEnv = await gcmEncrypt(vmkKey, rawDek, aadDocDek(userId, id, Number(keyVersion)));
    return {
      doc_uuid: id,
      document_type_id: storedTypeId,
      is_custom: Boolean(isCustom),
      encrypted_file_blob: bytesToBase64(encFile.ct),
      file_iv: bytesToBase64(encFile.iv),
      encrypted_structured_fields: bytesToBase64(encFields.ct),
      fields_iv: bytesToBase64(encFields.iv),
      encrypted_meta_blob: bytesToBase64(encMeta.ct),
      meta_iv: bytesToBase64(encMeta.iv),
      encrypted_key_envelope: bytesToBase64(encEnv.ct),
      key_iv: bytesToBase64(encEnv.iv),
      encryption_version: ENCRYPTION_VERSION,
      key_version: Number(keyVersion),
      schema_version: Number(schemaVersion),
      mime_class: mimeClass,
      size_bytes: fileBytes.byteLength,
      processing_status: processingStatus,
      expires_at: expiresAt || null,
    };
  } finally {
    zeroize(rawDek);
  }
}

async function unwrapDocumentDek(userId, vmkKey, docRecord) {
  const rawDek = await gcmDecrypt(
    vmkKey,
    base64ToBytes(docRecord.encrypted_key_envelope),
    base64ToBytes(docRecord.key_iv),
    aadDocDek(userId, docRecord.doc_uuid, Number(docRecord.key_version)),
  );
  try {
    return await importNonExtractableAesKey(rawDek);
  } finally {
    zeroize(rawDek);
  }
}

export async function decryptDocumentMeta(userId, vmkKey, docRecord) {
  const dekKey = await unwrapDocumentDek(userId, vmkKey, docRecord);
  const pt = await gcmDecrypt(
    dekKey,
    base64ToBytes(docRecord.encrypted_meta_blob),
    base64ToBytes(docRecord.meta_iv),
    aadDocMeta(userId, docRecord.doc_uuid, docRecord.document_type_id),
  );
  return JSON.parse(td.decode(pt));
}

export async function decryptDocumentFields(userId, vmkKey, docRecord) {
  const dekKey = await unwrapDocumentDek(userId, vmkKey, docRecord);
  const pt = await gcmDecrypt(
    dekKey,
    base64ToBytes(docRecord.encrypted_structured_fields),
    base64ToBytes(docRecord.fields_iv),
    aadDocFields(userId, docRecord.doc_uuid, docRecord.document_type_id),
  );
  return JSON.parse(td.decode(pt));
}

export async function decryptDocumentFile(userId, vmkKey, docRecord) {
  const dekKey = await unwrapDocumentDek(userId, vmkKey, docRecord);
  return gcmDecrypt(
    dekKey,
    base64ToBytes(docRecord.encrypted_file_blob),
    base64ToBytes(docRecord.file_iv),
    aadDocFile(userId, docRecord.doc_uuid, docRecord.document_type_id),
  );
}

/**
 * Re-encrypt updated structured fields and/or metadata under the document's existing DEK
 * (avoids touching or re-uploading the multi-MB encrypted file blob).
 */
export async function updateEncryptedMetaAndFields(userId, vmkKey, docRecord, { meta, structuredFields }) {
  const dekKey = await unwrapDocumentDek(userId, vmkKey, docRecord);
  const out = {};
  if (meta !== undefined) {
    const encMeta = await gcmEncrypt(
      dekKey,
      te.encode(JSON.stringify(meta)),
      aadDocMeta(userId, docRecord.doc_uuid, docRecord.document_type_id),
    );
    out.encrypted_meta_blob = bytesToBase64(encMeta.ct);
    out.meta_iv = bytesToBase64(encMeta.iv);
  }
  if (structuredFields !== undefined) {
    const encFields = await gcmEncrypt(
      dekKey,
      te.encode(JSON.stringify(structuredFields)),
      aadDocFields(userId, docRecord.doc_uuid, docRecord.document_type_id),
    );
    out.encrypted_structured_fields = bytesToBase64(encFields.ct);
    out.fields_iv = bytesToBase64(encFields.iv);
  }
  return out;
}

/**
 * Build a zero-knowledge Transfer Envelope for the Samajh MV3 Browser Extension.
 * Contains ONLY ciphertext + public KDF params + gateway grant metadata — NEVER
 * plaintext field values, passphrases, or decryption keys.
 */
export function buildTransferEnvelope({ userId, keyring, grant, redeemedDoc, serverOrigin = "" }) {
  return {
    envelope_version: "samajh-zk-transfer-v1",
    encryption_version: ENCRYPTION_VERSION,
    server_origin: serverOrigin,
    user_id: userId,
    grant_jti: grant.grant_jti,
    doc_uuid: redeemedDoc.doc_uuid,
    document_type_id: redeemedDoc.document_type_id,
    purpose: grant.purpose,
    destination_origin: grant.destination_origin,
    approved_fields: [...grant.requested_fields],
    expires_at: Number(grant.expires_at),
    key_version: Number(redeemedDoc.key_version),
    keyring: {
      key_version: Number(keyring.key_version),
      kdf_alg: keyring.kdf_alg,
      kdf_iterations: Number(keyring.kdf_iterations),
      pw_salt: keyring.pw_salt,
      pw_wrapped_vmk: keyring.pw_wrapped_vmk,
      pw_iv: keyring.pw_iv,
      verification_blob: keyring.verification_blob,
      verification_iv: keyring.verification_iv,
    },
    encrypted_key_envelope: redeemedDoc.encrypted_key_envelope,
    key_iv: redeemedDoc.key_iv,
    encrypted_structured_fields: redeemedDoc.encrypted_structured_fields,
    fields_iv: redeemedDoc.fields_iv,
  };
}
