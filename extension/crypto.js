/* Samajh MV3 Extension Web Crypto Decryptor (identical to static/vault_crypto.js).
 * Zero network calls, zero persistent storage of passphrases or decrypted fields. */

const te = new TextEncoder();
const td = new TextDecoder();

export const ENCRYPTION_VERSION = "zk-aes256gcm-v2";
export const ENVELOPE_VERSION = "samajh-zk-transfer-v1";

function subtle() {
  const s = globalThis.crypto && globalThis.crypto.subtle;
  if (!s) throw new Error("Web Crypto API unavailable.");
  return s;
}

export function base64ToBytes(b64) {
  const bin = atob(String(b64 || ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function normalizeOrigin(rawUrl) {
  const u = new URL(String(rawUrl || "").trim());
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    throw new Error("Unsupported page protocol.");
  }
  if (u.username || u.password) throw new Error("Origin must not contain credentials.");
  return `${u.protocol}//${u.host}`.toLowerCase();
}

const aadVmkPw = (userId, keyVersion) => te.encode(`samajh:zk:vmk:pw:v2|${userId}|${keyVersion}`);
const aadVerify = (userId) => te.encode(`samajh:zk:verify:v2|${userId}`);
const aadDocDek = (userId, docUuid, keyVersion) => te.encode(`samajh:zk:doc:dek:v2|${userId}|${docUuid}|${keyVersion}`);
const aadDocFields = (userId, docUuid, docTypeId) => te.encode(`samajh:zk:doc:fields:v2|${userId}|${docUuid}|${docTypeId}`);

async function gcmDecrypt(key, ctBytes, ivBytes, aadBytes) {
  const pt = await subtle().decrypt(
    { name: "AES-GCM", iv: ivBytes, additionalData: aadBytes, tagLength: 128 },
    key,
    ctBytes,
  );
  return new Uint8Array(pt);
}

/**
 * Validate a Transfer Envelope against origin, expiry, and non-wildcard allowlist,
 * then decrypt ONLY the approved fields strictly inside extension memory.
 */
export async function decryptApprovedEnvelopeFields(envelope, passphrase, activeTabUrl, nowSec = Math.floor(Date.now() / 1000)) {
  if (!envelope || typeof envelope !== "object") throw new Error("Invalid Transfer Envelope JSON.");
  if (envelope.envelope_version !== ENVELOPE_VERSION) throw new Error("Unsupported envelope_version.");
  if (envelope.encryption_version !== ENCRYPTION_VERSION) throw new Error("Unsupported encryption_version.");
  if (!envelope.keyring || !envelope.encrypted_key_envelope || !envelope.encrypted_structured_fields) {
    throw new Error("Envelope is missing required encrypted payloads.");
  }
  if (!passphrase) throw new Error("Enter your Vault passphrase.");

  const expiresAt = Number(envelope.expires_at);
  if (!Number.isFinite(expiresAt) || nowSec > expiresAt) {
    throw new Error("Transfer Envelope has expired. Issue a fresh single-use grant from Samajh Vault.");
  }

  const expectedOrigin = normalizeOrigin(envelope.destination_origin);
  const actualOrigin = normalizeOrigin(activeTabUrl);
  if (actualOrigin !== expectedOrigin) {
    throw new Error(`Origin mismatch: envelope is pinned to ${expectedOrigin}, but active tab is ${actualOrigin}.`);
  }

  const approved = Array.isArray(envelope.approved_fields) ? envelope.approved_fields : [];
  if (!approved.length || approved.some((f) => typeof f !== "string" || !f.trim() || f.includes("*"))) {
    throw new Error("Envelope contains invalid or wildcard field permissions.");
  }

  const userId = envelope.user_id;
  const kr = envelope.keyring;
  const keyVer = Number(kr.key_version);
  const docKeyVer = Number(envelope.key_version || keyVer);

  const pwMat = await subtle().importKey("raw", te.encode(String(passphrase)), "PBKDF2", false, ["deriveKey"]);
  const pwk = await subtle().deriveKey(
    { name: "PBKDF2", salt: base64ToBytes(kr.pw_salt), iterations: Number(kr.kdf_iterations), hash: "SHA-256" },
    pwMat,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"],
  );

  let rawVmk;
  try {
    rawVmk = await gcmDecrypt(pwk, base64ToBytes(kr.pw_wrapped_vmk), base64ToBytes(kr.pw_iv), aadVmkPw(userId, keyVer));
  } catch {
    throw new Error("Incorrect Vault passphrase or corrupted keyring.");
  }

  let rawDek;
  try {
    const vmkKey = await subtle().importKey("raw", rawVmk, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    const verPt = await gcmDecrypt(vmkKey, base64ToBytes(kr.verification_blob), base64ToBytes(kr.verification_iv), aadVerify(userId));
    if (td.decode(verPt) !== `samajh:zk:verify:v2|${userId}`) {
      throw new Error("Vault verification failed.");
    }
    rawDek = await gcmDecrypt(
      vmkKey,
      base64ToBytes(envelope.encrypted_key_envelope),
      base64ToBytes(envelope.key_iv),
      aadDocDek(userId, envelope.doc_uuid, docKeyVer),
    );
    const dekKey = await subtle().importKey("raw", rawDek, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    const fieldsPt = await gcmDecrypt(
      dekKey,
      base64ToBytes(envelope.encrypted_structured_fields),
      base64ToBytes(envelope.fields_iv),
      aadDocFields(userId, envelope.doc_uuid, envelope.document_type_id),
    );
    const allFields = JSON.parse(td.decode(fieldsPt));
    // Strictly project ONLY approved field keys (drop everything else immediately).
    const filtered = {};
    for (const k of approved) {
      if (Object.prototype.hasOwnProperty.call(allFields, k) && allFields[k]) {
        filtered[k] = String(allFields[k]);
      }
    }
    return {
      destinationOrigin: expectedOrigin,
      docUuid: envelope.doc_uuid,
      documentTypeId: envelope.document_type_id,
      approvedFields: filtered,
      expiresAt,
    };
  } finally {
    if (rawVmk) rawVmk.fill(0);
    if (rawDek) rawDek.fill(0);
  }
}
