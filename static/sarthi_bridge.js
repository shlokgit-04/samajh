/* ============================================================
   Samajh Sarthi Bridge — Client-side Zero-Knowledge coordinator
   Merges:
     Source 1: Unlocked E2EE Autofill Profile (RAM only)
     Source 2: Approved ZK Vault Gateway fields (origin-pinned,
               single-use grant, decrypted strictly in browser RAM)
     Source 3: Explicit user edits / conversation entries
     Source 4: Official public info (never treated as personal data)

   Zero duplicate Vault or encryption code — strictly reuses
   vault_zk.js and autofill.js exports.
   ============================================================ */

import { getUnlockedProfileKeys, getUnlockedProfileSnapshot } from "./autofill.js";
import {
  getZkBridgeStatus,
  issueZkBridgeGrant,
  redeemZkBridgeGrant,
  revokeZkBridgeGrant,
} from "./vault_zk.js";

const PROFILE_KEY_MAP = {
  full_name: ["full_name", "name"],
  guardian_name: ["guardian_name", "father_name"],
  dob: ["dob"],
  gender: ["gender"],
  email: ["email"],
  mobile: ["mobile", "phone"],
  address: ["address"],
  city: ["city", "area_locality"],
  district: ["district"],
  state: ["state"],
  pincode: ["pincode"],
  occupation: ["occupation"],
  aadhaar_masked: ["aadhaar_no"],
  pan_masked: ["pan_no"],
  certificate_no: ["certificate_no"],
  annual_income: ["annual_income"],
  issuing_authority: ["issuing_authority"],
  institution: ["institution"],
  qualification: ["qualification"],
  year: ["passing_year", "year"],
  category: ["category"],
};

const SENSITIVE_PREVIEW_KEYS = new Set([
  "aadhaar_masked", "pan_masked", "account_masked", "ifsc_masked",
  "mobile", "email", "certificate_no", "annual_income", "passport_no",
]);

export function maskDisplayValue(canonicalKey, rawValue) {
  const val = String(rawValue ?? "");
  if (!val) return "";
  if (!SENSITIVE_PREVIEW_KEYS.has(canonicalKey)) {
    return val.length > 48 ? `${val.slice(0, 45)}…` : val;
  }
  if (val.includes("X") || val.includes("•")) return val;
  if (canonicalKey === "email" && val.includes("@")) {
    const [u, d] = val.split("@", 2);
    return `${u.slice(0, 2)}•••@${d}`;
  }
  if (val.length <= 4) return "••••";
  return `${"•".repeat(Math.min(8, Math.max(4, val.length - 4)))}${val.slice(-4)}`;
}

export function createBridgeState() {
  return {
    origin: "",
    // Released strictly per origin in RAM; wiped on origin change, revoke, or close.
    releasedVaultFields: {}, // canonicalKey -> { value, doc_uuid, grant_jti, origin, expires_at }
    activeGrants: [],        // [{ grant_jti, doc_uuid, label, origin, expires_at, envelope_json }]
    fieldDecisions: {},      // ref -> { action: "approve"|"reject"|"skip", customValue: null|string, revealed: false }
  };
}

export function wipeBridgeForOriginChange(bridgeState, newOrigin) {
  const norm = String(newOrigin || "").toLowerCase();
  if (bridgeState.origin && bridgeState.origin !== norm) {
    bridgeState.releasedVaultFields = {};
    bridgeState.activeGrants = [];
    bridgeState.fieldDecisions = {};
  }
  bridgeState.origin = norm;
}

export function clearBridgeMemory(bridgeState) {
  bridgeState.releasedVaultFields = {};
  bridgeState.activeGrants = [];
  bridgeState.fieldDecisions = {};
}

export function getSafeProfileKeys(allowProfile) {
  if (!allowProfile) return [];
  return getUnlockedProfileKeys();
}

export function getVaultBridgeSummary() {
  return getZkBridgeStatus();
}

export async function approveAndRedeemVaultDoc({
  bridgeState,
  docUuid,
  docLabel,
  destinationOrigin,
  requestedFields,
}) {
  const grant = await issueZkBridgeGrant({
    docUuid,
    destinationOrigin,
    requestedFields,
    userApproved: true,
    ttlSeconds: 120,
  });
  let redeemed;
  try {
    redeemed = await redeemZkBridgeGrant({ grant, destinationOrigin });
  } catch (err) {
    // Immediate revoke on any partial failure so unused grant cannot linger.
    try { await revokeZkBridgeGrant(grant.grant_jti); } catch { /* ignore */ }
    throw err;
  }
  bridgeState.origin = String(destinationOrigin || "").toLowerCase();
  for (const [key, val] of Object.entries(redeemed.approved_fields || {})) {
    bridgeState.releasedVaultFields[key] = {
      value: String(val),
      doc_uuid: redeemed.doc_uuid,
      grant_jti: redeemed.grant_jti,
      origin: redeemed.destination_origin,
      expires_at: redeemed.expires_at,
    };
  }
  bridgeState.activeGrants.push({
    grant_jti: redeemed.grant_jti,
    doc_uuid: redeemed.doc_uuid,
    label: docLabel || "Vault document",
    origin: redeemed.destination_origin,
    expires_at: redeemed.expires_at,
    field_keys: Object.keys(redeemed.approved_fields || {}),
    envelope_json: redeemed.envelope_json,
  });
  return redeemed;
}

export async function revokeGrantAndPurgeFields(bridgeState, grantJti) {
  try {
    await revokeZkBridgeGrant(grantJti);
  } catch { /* single-use grant already consumed — still wipe local RAM copy */ }
  for (const [k, entry] of Object.entries(bridgeState.releasedVaultFields)) {
    if (entry.grant_jti === grantJti) {
      delete bridgeState.releasedVaultFields[k];
    }
  }
  bridgeState.activeGrants = bridgeState.activeGrants.filter((g) => g.grant_jti !== grantJti);
}

/**
 * Resolve every analyzed form field against client-side RAM sources ONLY:
 * Profile (Source 1), Approved Vault Bridge (Source 2), User Edit (Source 3).
 */
export function resolvePreviewRows({ fields, allowProfile, bridgeState, currentOrigin }) {
  const normOrigin = String(currentOrigin || "").toLowerCase();
  const profileSnap = allowProfile ? getUnlockedProfileSnapshot() : null;
  const rows = [];

  for (const f of fields || []) {
    const decision = bridgeState.fieldDecisions[f.ref] || {};
    if (f.hard_blocked || f.status === "blocked") {
      rows.push({
        ...f,
        resolvedValue: "",
        displayValue: "Blocked — manual only",
        resolvedSource: "blocked",
        resolvedStatus: "blocked",
        canApprove: false,
        decision: "skip",
        revealed: false,
      });
      continue;
    }

    let val = "";
    let source = f.source || "missing";
    let status = f.status || "missing";
    let verified = Boolean(f.verified);

    // Source 3: Explicit user edit always wins (unless hard-blocked above).
    if (decision.customValue !== undefined && decision.customValue !== null) {
      val = String(decision.customValue);
      source = "user_edit";
      status = val.trim() ? "ready" : "missing";
      verified = true;
    } else if (
      bridgeState.releasedVaultFields[f.canonical_key] &&
      bridgeState.releasedVaultFields[f.canonical_key].origin === normOrigin
    ) {
      // Source 2: Explicitly granted & origin-pinned ZK Vault field.
      const vEntry = bridgeState.releasedVaultFields[f.canonical_key];
      if (!vEntry.expires_at || Math.floor(Date.now() / 1000) <= Number(vEntry.expires_at)) {
        val = vEntry.value;
        source = "vault";
        status = "approval_required";
        verified = true;
      }
    } else if (profileSnap && PROFILE_KEY_MAP[f.canonical_key]) {
      // Source 1: Unlocked local E2EE Autofill Profile.
      for (const pk of PROFILE_KEY_MAP[f.canonical_key]) {
        if (profileSnap[pk]) {
          val = String(profileSnap[pk]);
          source = "profile";
          status = f.sensitive ? "approval_required" : "ready";
          verified = true;
          break;
        }
      }
    }

    const revealed = Boolean(decision.revealed);
    const displayValue = val
      ? (revealed ? val : maskDisplayValue(f.canonical_key, val))
      : (status === "vault_approval_needed" ? "Vault consent needed" : "Not available");

    let defaultAction = "skip";
    if (val && status === "ready") defaultAction = "approve";
    if (decision.action) defaultAction = decision.action;

    rows.push({
      ...f,
      resolvedValue: val,
      displayValue,
      resolvedSource: source,
      resolvedStatus: status,
      verified,
      canApprove: Boolean(val) && !f.hard_blocked,
      decision: defaultAction,
      revealed,
    });
  }
  return rows;
}

export function buildApprovedFillPayload(previewRows) {
  return (previewRows || [])
    .filter((r) => r.canApprove && r.decision === "approve" && String(r.resolvedValue || "").trim() !== "" && !r.hard_blocked)
    .map((r) => ({
      ref: r.ref,
      value: String(r.resolvedValue),
      source: r.resolvedSource === "profile" || r.resolvedSource === "vault" || r.resolvedSource === "conversation"
        ? r.resolvedSource
        : "user_edit",
      label: r.label,
    }));
}
