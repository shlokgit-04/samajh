/* Deterministic field matcher & hard security blocklist for Samajh MV3 Extension.
 * Pure ES module — tested directly under Node v24. */

const BLOCKED_TYPES = new Set(["password", "hidden", "file", "submit", "button", "image", "reset", "checkbox", "radio"]);

const BLOCKED_AUTOCOMPLETE = /(current-password|new-password|one-time-code|cc-number|cc-exp|cc-csc|cc-name|cc-type|webauthn)/i;

// Note: deliberately avoids blocking Indian postal "pincode" / "pin code".
const BLOCKED_TOKENS = /(\bpassword\b|\bpasswd\b|\bpasscode\b|\botp\b|one[\s_-]*time|\bcaptcha\b|recaptcha|hcaptcha|turnstile|\bcvv\b|\bcvc\b|\bcsc\b|card[\s_-]*no|card[\s_-]*num|cc[\s_-]*num|debit[\s_-]*card|credit[\s_-]*card|\bpan[\s_-]*cvv\b|\bsecret\b|auth[\s_-]*code|mfa[\s_-]*code|atm[\s_-]*pin|upi[\s_-]*pin)/i;

const FIELD_SYNONYMS = {
  full_name: ["full name", "applicant name", "student name", "candidate name", "holder name", "account holder", "your name", "full_name", "name"],
  father_name: ["father name", "father's name", "fathers name", "father_name", "guardian"],
  dob: ["date of birth", "birth date", "dob", "bday", "born"],
  gender: ["gender", "sex"],
  address: ["residential address", "permanent address", "present address", "street address", "address"],
  pincode: ["pin code", "pincode", "postal code", "zip code", "zip", "pin"],
  certificate_no: ["certificate no", "certificate number", "cert no", "certificate_no", "registration number", "roll number", "seat number"],
  annual_income: ["annual income", "family income", "total income", "annual_income", "income"],
  issuing_authority: ["issuing authority", "issued by", "authority", "issuing_authority", "issuer"],
  issue_date: ["issue date", "date of issue", "issue_date"],
  expiry_date: ["expiry date", "valid till", "valid upto", "expiry_date"],
  institution: ["college", "school", "institute", "institution", "university"],
  board: ["board", "university board"],
  qualification: ["qualification", "degree", "branch", "course"],
  year: ["passing year", "year of passing", "graduation year", "passing_year", "year"],
  percentage: ["percentage", "marks", "cgpa", "score"],
  category: ["caste category", "reservation category", "category", "caste"],
  state: ["state", "domicile state"],
  district: ["district", "taluka", "city"],
  bank_name: ["bank name", "bank_name", "bank"],
  ifsc_masked: ["ifsc"],
  account_masked: ["account number", "account no", "bank account"],
  aadhaar_masked: ["aadhaar", "aadhar", "uidai"],
  pan_masked: ["pan number", "pan card", "pan_no", "pan"],
  passport_no: ["passport number", "passport no", "passport"],
  survey_no: ["survey no", "gat no", "khata no", "khasra"],
  village: ["village"],
  area: ["land area", "area"],
  employer: ["employer", "company", "organisation", "organization"],
  registration_no: ["udyam", "gstin", "registration no"],
  amount: ["amount"],
  period: ["period", "financial year"],
};

export function isBlockedInput(desc) {
  if (!desc) return true;
  const type = String(desc.type || "text").toLowerCase();
  if (BLOCKED_TYPES.has(type)) return true;
  const ac = String(desc.autocomplete || "").toLowerCase();
  if (BLOCKED_AUTOCOMPLETE.test(ac)) return true;
  const combined = [desc.name, desc.id, desc.labelText, desc.ariaLabel, desc.placeholder].filter(Boolean).join(" ").toLowerCase();
  if (BLOCKED_TOKENS.test(combined)) return true;
  return false;
}

export function maskPreviewValue(fieldKey, value) {
  const s = String(value || "");
  if (!s) return "";
  if (/aadhaar|pan|account|ifsc|passport|licence|epic|udid|card/i.test(fieldKey)) {
    return s.includes("X") || s.includes("*") ? s : `${"X".repeat(Math.max(4, s.length - 4))}${s.slice(-4)}`;
  }
  return s.length > 48 ? `${s.slice(0, 45)}…` : s;
}

function normalizeText(s) {
  return String(s || "").toLowerCase().replace(/[_-]+/g, " ").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}

function scoreFieldMatch(vaultKey, desc) {
  const synonyms = FIELD_SYNONYMS[vaultKey] || [normalizeText(vaultKey)];
  const exactTargets = [normalizeText(desc.name), normalizeText(desc.id)].filter(Boolean);
  const labelTargets = [normalizeText(desc.labelText), normalizeText(desc.ariaLabel), normalizeText(desc.placeholder)].filter(Boolean);

  let best = 0;
  for (const syn of synonyms) {
    const nSyn = normalizeText(syn);
    if (!nSyn) continue;
    for (const t of exactTargets) {
      if (t === nSyn) best = Math.max(best, 100);
      else if (nSyn.length >= 4 && t.includes(nSyn)) best = Math.max(best, 75);
    }
    for (const t of labelTargets) {
      if (t === nSyn) best = Math.max(best, 95);
      else if (nSyn.length >= 4 && t.includes(nSyn)) best = Math.max(best, 70);
    }
  }
  return best;
}

export function matchApprovedFieldsToDom(approvedFields, domDescriptors) {
  const matched = [];
  const blocked = [];
  const usedDomKeys = new Set();
  const matchedVaultKeys = new Set();

  for (const desc of domDescriptors || []) {
    if (isBlockedInput(desc)) {
      blocked.push({ domKey: desc.domKey, label: desc.labelText || desc.name || desc.id || desc.type });
    }
  }

  for (const [vaultKey, rawVal] of Object.entries(approvedFields || {})) {
    if (!rawVal) continue;
    let bestDesc = null;
    let bestScore = 0;
    for (const desc of domDescriptors || []) {
      if (usedDomKeys.has(desc.domKey) || isBlockedInput(desc)) continue;
      const sc = scoreFieldMatch(vaultKey, desc);
      if (sc > bestScore) {
        bestScore = sc;
        bestDesc = desc;
      }
    }
    if (bestDesc && bestScore >= 70) {
      usedDomKeys.add(bestDesc.domKey);
      matchedVaultKeys.add(vaultKey);
      matched.push({
        domKey: bestDesc.domKey,
        fieldKey: vaultKey,
        targetLabel: bestDesc.labelText || bestDesc.name || bestDesc.id,
        value: String(rawVal),
        maskedPreview: maskPreviewValue(vaultKey, rawVal),
        score: bestScore,
      });
    }
  }

  const unmatchedVaultFields = Object.keys(approvedFields || {}).filter((k) => !matchedVaultKeys.has(k));
  return { matched, blocked, unmatchedVaultFields };
}
