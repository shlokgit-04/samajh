"""Intelligent multi-signal form field inspection and matching engine.

Analyzes extracted browser form field descriptors using multiple signals:
label text, associated labels, aria-label, placeholder, nearby helper text,
section/fieldset heading, input type, autocomplete, name/id, select options,
and validation constraints.

Security & privacy rules:
- Never invents missing values or infers sensitive personal information.
- Never treats public website text as the user's personal information.
- Hard-blocks passwords, OTP/MFA codes, CAPTCHAs, payment cards, CVVs, ATM/UPI
  PINs, and digital signatures even when disguised with misleading `name` attrs.
- Disambiguates duplicate fields (e.g. Applicant Name vs Guardian Name) using
  section/fieldset context and nearby text.
- Suggests matching Zero-Knowledge Vault document types from the PUBLIC
  `data/document_catalogue.json` taxonomy ONLY — never reads user Vault data.
"""
from __future__ import annotations

import json
import os
import re
from typing import Any

from . import config, url_guard

# Canonical field specifications:
#   synonyms: phrases matched against normalized signals
#   label: human-readable requested info
#   format: expected format string
#   default_source: "profile" | "vault" | "manual"
#   sensitive: whether explicit review/redaction applies
#   vault_docs: candidate document_type_ids from data/document_catalogue.json
FIELD_SPECS: dict[str, dict[str, Any]] = {
    "full_name": {
        "label": "Applicant full name",
        "format": "text",
        "default_source": "profile",
        "sensitive": False,
        "synonyms": ("full name", "applicant name", "applicant full name", "student name", "candidate name", "your name", "holder name", "name as per aadhaar", "full_name", "name"),
        "vault_docs": ("aadhaar-card", "pan-card", "income-certificate", "marksheet-10"),
        "profile_keys": ("full_name", "name"),
    },
    "guardian_name": {
        "label": "Father's / mother's / guardian's name",
        "format": "text",
        "default_source": "profile",
        "sensitive": False,
        "synonyms": ("father name", "fathers name", "father's name", "mother name", "guardian name", "guardian full name", "parent name", "spouse name", "father_name", "guardian_name"),
        "vault_docs": ("pan-card", "marksheet-10", "birth-certificate"),
        "profile_keys": ("guardian_name", "father_name"),
    },
    "dob": {
        "label": "Date of birth",
        "format": "date:YYYY-MM-DD",
        "default_source": "profile",
        "sensitive": False,
        "synonyms": ("date of birth", "birth date", "dob", "d.o.b", "birthday", "born on"),
        "vault_docs": ("aadhaar-card", "pan-card", "birth-certificate", "marksheet-10"),
        "profile_keys": ("dob",),
    },
    "gender": {
        "label": "Gender",
        "format": "choice",
        "default_source": "profile",
        "sensitive": False,
        "synonyms": ("gender", "sex"),
        "vault_docs": ("aadhaar-card", "birth-certificate"),
        "profile_keys": ("gender",),
    },
    "email": {
        "label": "Email address",
        "format": "email",
        "default_source": "profile",
        "sensitive": True,
        "synonyms": ("email address", "email id", "e-mail", "email"),
        "vault_docs": (),
        "profile_keys": ("email",),
    },
    "mobile": {
        "label": "Mobile / phone number",
        "format": "mobile:10-digit",
        "default_source": "profile",
        "sensitive": True,
        "synonyms": ("mobile number", "mobile no", "phone number", "contact number", "phone", "mobile", "whatsapp"),
        "vault_docs": (),
        "profile_keys": ("mobile", "phone"),
    },
    "address": {
        "label": "Residential address",
        "format": "text",
        "default_source": "profile",
        "sensitive": False,
        "synonyms": ("residential address", "permanent address", "present address", "correspondence address", "full address", "street address", "address"),
        "vault_docs": ("aadhaar-card", "domicile-certificate", "ration-card"),
        "profile_keys": ("address",),
    },
    "city": {
        "label": "City / town / village",
        "format": "text",
        "default_source": "profile",
        "sensitive": False,
        "synonyms": ("city", "town", "village", "taluka", "tehsil", "municipality"),
        "vault_docs": ("domicile-certificate",),
        "profile_keys": ("city", "area"),
    },
    "district": {
        "label": "District",
        "format": "text",
        "default_source": "profile",
        "sensitive": False,
        "synonyms": ("district", "dist", "zila"),
        "vault_docs": ("domicile-certificate", "caste-certificate", "income-certificate"),
        "profile_keys": ("district", "area"),
    },
    "state": {
        "label": "State / UT",
        "format": "choice_or_text",
        "default_source": "profile",
        "sensitive": False,
        "synonyms": ("domicile state", "state / ut", "state/ut", "state"),
        "vault_docs": ("domicile-certificate",),
        "profile_keys": ("state",),
    },
    "pincode": {
        "label": "Postal PIN code",
        "format": "pincode:6-digit",
        "default_source": "profile",
        "sensitive": False,
        "synonyms": ("pin code", "pincode", "postal code", "zip code", "postal pin", "zip"),
        "vault_docs": ("aadhaar-card",),
        "profile_keys": ("pincode",),
    },
    "occupation": {
        "label": "Occupation",
        "format": "text",
        "default_source": "profile",
        "sensitive": False,
        "synonyms": ("occupation", "profession", "employment status"),
        "vault_docs": (),
        "profile_keys": ("occupation",),
    },
    "certificate_no": {
        "label": "Certificate / registration number",
        "format": "identifier",
        "default_source": "vault",
        "sensitive": True,
        "synonyms": ("income certificate number", "income certificate no", "certificate number", "certificate no", "cert no", "caste certificate no", "domicile certificate no", "registration number", "registration no", "reg no"),
        "vault_docs": ("income-certificate", "caste-certificate", "domicile-certificate", "non-creamy-layer"),
        "profile_keys": ("certificate_no",),
    },
    "annual_income": {
        "label": "Annual family income",
        "format": "currency_inr",
        "default_source": "vault",
        "sensitive": True,
        "synonyms": ("annual family income", "family annual income", "annual income", "total family income", "family income", "yearly income", "income"),
        "vault_docs": ("income-certificate", "itr-acknowledgement", "salary-slip"),
        "profile_keys": ("annual_income",),
    },
    "issuing_authority": {
        "label": "Issuing authority",
        "format": "text",
        "default_source": "vault",
        "sensitive": False,
        "synonyms": ("issuing authority", "issued by", "certificate issuer", "authority", "tehsildar", "issuer"),
        "vault_docs": ("income-certificate", "caste-certificate", "domicile-certificate"),
        "profile_keys": ("issuing_authority",),
    },
    "issue_date": {
        "label": "Certificate issue date",
        "format": "date:YYYY-MM-DD",
        "default_source": "vault",
        "sensitive": False,
        "synonyms": ("date of issue", "issue date", "issued on"),
        "vault_docs": ("income-certificate", "caste-certificate", "domicile-certificate"),
        "profile_keys": ("issue_date",),
    },
    "expiry_date": {
        "label": "Certificate validity / expiry date",
        "format": "date:YYYY-MM-DD",
        "default_source": "vault",
        "sensitive": False,
        "synonyms": ("expiry date", "valid till", "valid up to", "valid upto", "validity date"),
        "vault_docs": ("income-certificate", "non-creamy-layer", "passport"),
        "profile_keys": ("expiry_date",),
    },
    "category": {
        "label": "Social / reservation category",
        "format": "choice_or_text",
        "default_source": "vault",
        "sensitive": True,
        "synonyms": ("caste category", "reservation category", "social category", "community", "caste", "category"),
        "vault_docs": ("caste-certificate", "non-creamy-layer"),
        "profile_keys": ("category",),
    },
    "institution": {
        "label": "College / school / institution name",
        "format": "text",
        "default_source": "vault",
        "sensitive": False,
        "synonyms": ("college / school name", "college name", "school name", "institution name", "institute name", "university name", "institution", "college", "school", "institute", "university"),
        "vault_docs": ("bonafide-certificate", "marksheet-10", "marksheet-12", "degree-certificate"),
        "profile_keys": ("institution",),
    },
    "board": {
        "label": "Education board / university",
        "format": "text",
        "default_source": "vault",
        "sensitive": False,
        "synonyms": ("board / university", "education board", "university board", "exam board", "board"),
        "vault_docs": ("marksheet-10", "marksheet-12", "degree-certificate"),
        "profile_keys": ("board",),
    },
    "qualification": {
        "label": "Course / degree / qualification",
        "format": "choice_or_text",
        "default_source": "vault",
        "sensitive": False,
        "synonyms": ("course / program", "course name", "degree", "qualification", "programme", "branch", "stream", "course"),
        "vault_docs": ("bonafide-certificate", "degree-certificate", "marksheet-12"),
        "profile_keys": ("qualification", "course"),
    },
    "year": {
        "label": "Passing / academic year",
        "format": "year:4-digit",
        "default_source": "vault",
        "sensitive": False,
        "synonyms": ("passing year", "year of passing", "graduation year", "academic year", "completion year", "passing_year"),
        "vault_docs": ("marksheet-10", "marksheet-12", "degree-certificate"),
        "profile_keys": ("passing_year", "year"),
    },
    "percentage": {
        "label": "Percentage / CGPA / marks",
        "format": "percentage",
        "default_source": "vault",
        "sensitive": False,
        "synonyms": ("marks percentage", "percentage", "cgpa", "gpa", "marks obtained", "score", "aggregate"),
        "vault_docs": ("marksheet-10", "marksheet-12", "degree-certificate"),
        "profile_keys": ("percentage", "cgpa"),
    },
    "hostel_status": {
        "label": "Hosteller / Day scholar status",
        "format": "choice",
        "default_source": "manual",
        "sensitive": False,
        "synonyms": ("hostel status", "hosteller", "day scholar", "accommodation type", "residency type"),
        "vault_docs": ("hostel-certificate",),
        "profile_keys": ("hostel_status",),
    },
    "hostel_name": {
        "label": "Hostel name / address",
        "format": "text",
        "default_source": "manual",
        "sensitive": False,
        "synonyms": ("hostel name", "hostel address", "wardens name"),
        "vault_docs": (),
        "profile_keys": ("hostel_name",),
    },
    "aadhaar_masked": {
        "label": "Aadhaar number (masked / approval required)",
        "format": "id:aadhaar_12",
        "default_source": "vault",
        "sensitive": True,
        "synonyms": ("aadhaar number", "aadhaar no", "aadhar number", "aadhar", "aadhaar", "uidai"),
        "vault_docs": ("aadhaar-card",),
        "profile_keys": ("aadhaar_no",),
    },
    "pan_masked": {
        "label": "PAN number",
        "format": "id:pan_10",
        "default_source": "vault",
        "sensitive": True,
        "synonyms": ("pan number", "pan no", "pan card number", "permanent account number"),
        "vault_docs": ("pan-card",),
        "profile_keys": ("pan_no",),
    },
    "bank_name": {
        "label": "Bank name",
        "format": "text",
        "default_source": "vault",
        "sensitive": True,
        "synonyms": ("bank name", "name of bank"),
        "vault_docs": ("bank-passbook", "cancelled-cheque"),
        "profile_keys": ("bank_name",),
    },
    "ifsc_masked": {
        "label": "IFSC code",
        "format": "id:ifsc_11",
        "default_source": "vault",
        "sensitive": True,
        "synonyms": ("ifsc code", "ifsc"),
        "vault_docs": ("bank-passbook", "cancelled-cheque"),
        "profile_keys": ("ifsc",),
    },
    "account_masked": {
        "label": "Bank account number",
        "format": "id:bank_account",
        "default_source": "vault",
        "sensitive": True,
        "synonyms": ("bank account number", "account number", "account no", "a/c no"),
        "vault_docs": ("bank-passbook", "cancelled-cheque"),
        "profile_keys": ("account_no",),
    },
    "declaration_confirm": {
        "label": "Legal declaration / agreement checkbox",
        "format": "checkbox_confirm",
        "default_source": "manual",
        "sensitive": True,
        "synonyms": ("i hereby declare", "i confirm", "i agree", "terms and conditions", "undertaking", "solemnly affirm", "certify that"),
        "vault_docs": (),
        "profile_keys": (),
    },
    "document_upload": {
        "label": "Document file upload",
        "format": "file_upload",
        "default_source": "vault",
        "sensitive": True,
        "synonyms": ("upload", "attach", "certificate copy", "marksheet copy", "photograph", "signature copy", "document file"),
        "vault_docs": ("income-certificate", "caste-certificate", "domicile-certificate", "marksheet-10", "marksheet-12", "bonafide-certificate", "passport-photo", "signature-scan"),
        "profile_keys": (),
    },
}

_GUARDIAN_CONTEXT_RE = re.compile(r"\b(?:father|mother|parent|guardian|spouse|nominee|husband|wife)\b", re.I)
_APPLICANT_CONTEXT_RE = re.compile(r"\b(?:applicant|student|candidate|beneficiary|personal|self)\b", re.I)
_INSTITUTION_CONTEXT_RE = re.compile(r"\b(?:college|school|institute|university|academic|education)\b", re.I)
_CERT_INCOME_RE = re.compile(r"\b(?:income|annual)\b", re.I)
_CERT_CASTE_RE = re.compile(r"\b(?:caste|category|obc|sc|st|ncl|non[\s_-]*creamy)\b", re.I)
_CERT_DOMICILE_RE = re.compile(r"\b(?:domicile|residence)\b", re.I)


def _norm(s: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9/ ]+", " ", str(s or "").lower().replace("_", " ").replace("-", " "))).strip()


# Pre-compile every synonym pattern once at module import (~25x faster field matching).
_COMPILED_SYNONYMS: dict[str, tuple[tuple[str, re.Pattern[str], float, float], ...]] = {}
for _ckey, _cspec in FIELD_SPECS.items():
    _entries = []
    for _raw_syn in _cspec["synonyms"]:
        _sn = _norm(_raw_syn)
        if not _sn:
            continue
        _pat = re.compile(rf"\b{re.escape(_sn)}\b")
        _lbl_w = 0.88 if len(_sn) >= 5 else 0.72
        _entries.append((_sn, _pat, _lbl_w, float(len(_sn))))
    _COMPILED_SYNONYMS[_ckey] = tuple(_entries)


def _load_catalogue_names() -> dict[str, str]:
    path = os.path.join(config.DATA_DIR, "document_catalogue.json")
    try:
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        return {d["document_type_id"]: d["canonical_name"] for d in data.get("document_types", [])}
    except (OSError, json.JSONDecodeError, KeyError):
        return {}


_CAT_NAMES: dict[str, str] | None = None


def _catalogue_name(doc_type_id: str) -> str:
    global _CAT_NAMES
    if _CAT_NAMES is None:
        _CAT_NAMES = _load_catalogue_names()
    return _CAT_NAMES.get(doc_type_id, doc_type_id.replace("-", " ").title())


def _infer_format(field: dict[str, Any], canonical_key: str) -> str:
    tag = (field.get("tag") or "").lower()
    itype = (field.get("type") or "").lower()
    if itype == "file":
        return "file_upload"
    if tag == "select":
        return "select_option"
    if itype == "radio":
        return "radio_choice"
    if itype == "checkbox":
        return "checkbox_confirm"
    if itype == "date":
        return "date:YYYY-MM-DD"
    if itype == "email":
        return "email"
    if itype == "tel":
        return "mobile:10-digit"
    if itype == "number":
        return "number"
    if canonical_key in FIELD_SPECS:
        return FIELD_SPECS[canonical_key]["format"]
    return "text"


def _narrow_vault_docs(canonical_key: str, context_text: str) -> list[dict[str, str]]:
    spec = FIELD_SPECS.get(canonical_key)
    if not spec or not spec["vault_docs"]:
        return []
    candidates = list(spec["vault_docs"])
    low = context_text.lower()
    if canonical_key in ("certificate_no", "issue_date", "expiry_date", "issuing_authority", "document_upload"):
        if _CERT_INCOME_RE.search(low):
            candidates = ["income-certificate"]
        elif _CERT_CASTE_RE.search(low):
            candidates = ["caste-certificate", "non-creamy-layer"]
        elif _CERT_DOMICILE_RE.search(low):
            candidates = ["domicile-certificate"]
        elif "10th" in low or "ssc" in low:
            candidates = ["marksheet-10"]
        elif "12th" in low or "hsc" in low:
            candidates = ["marksheet-12"]
        elif "bonafide" in low:
            candidates = ["bonafide-certificate"]
    return [{"document_type_id": tid, "name": _catalogue_name(tid)} for tid in candidates[:3]]


def _score_canonical(key: str, spec: dict[str, Any], signals: dict[str, str], field: dict[str, Any]) -> float:
    label_n = signals["label"]
    id_name_n = signals["id_name"]
    placeholder_n = signals["placeholder"]
    nearby_n = signals["nearby"]
    section_n = signals["section"]
    full_ctx = f"{label_n} {id_name_n} {nearby_n} {section_n}"
    itype = (field.get("type") or "").lower()

    if itype == "file" and key == "document_upload":
        return 0.96
    if itype == "checkbox" and key == "declaration_confirm":
        if any(s in full_ctx for s in spec["synonyms"]):
            return 0.95
    if key == "document_upload" and itype != "file":
        return 0.0

    best = 0.0
    id_name_parts = id_name_n.split(" | ") if id_name_n else ()
    for sn, pat, lbl_w, sn_len in _COMPILED_SYNONYMS.get(key, ()):
        # Label matches carry highest weight (beats misleading HTML name attrs!).
        if label_n == sn:
            best = max(best, 0.96)
        elif label_n and pat.search(label_n):
            best = max(best, lbl_w)
        # Exact name/id match
        if id_name_parts:
            if sn in id_name_parts:
                best = max(best, 0.90)
            elif sn_len >= 5 and pat.search(id_name_n):
                best = max(best, 0.78)
        # Placeholder / nearby helper text
        if placeholder_n and sn_len >= 5 and pat.search(placeholder_n):
            best = max(best, 0.68)
        if nearby_n and sn_len >= 6 and pat.search(nearby_n):
            best = max(best, 0.62)

    # Disambiguate duplicate "Full Name" / "Name" using section heading!
    if key == "full_name":
        if _GUARDIAN_CONTEXT_RE.search(f"{label_n} {section_n} {id_name_n}"):
            return 0.15
        if _INSTITUTION_CONTEXT_RE.search(f"{label_n} {id_name_n}") and "student" not in label_n and "applicant" not in label_n:
            return 0.15
        if _APPLICANT_CONTEXT_RE.search(f"{label_n} {section_n}") and best >= 0.7:
            best = min(0.99, best + 0.06)

    if key == "guardian_name":
        if _GUARDIAN_CONTEXT_RE.search(section_n) and re.search(r"\bname\b", label_n):
            best = max(best, 0.93)

    if key == "pincode" and re.search(r"\b(?:atm|upi|mpin|tpin|card)\b", full_ctx):
        return 0.0
    if key == "pan_masked" and re.search(r"\b(?:company|panel|participant|span)\b", full_ctx) and "pan card" not in full_ctx and "pan no" not in full_ctx and "pan number" not in full_ctx:
        return 0.0
    if key == "dob" and itype == "date" and best >= 0.7:
        best = min(0.99, best + 0.05)
    if key == "email" and itype == "email":
        best = max(best, 0.96)
    if key == "mobile" and itype == "tel":
        best = max(best, 0.90)
    if key == "category" and "income" in label_n:
        return 0.0
    return best


def analyze_field(
    field: dict[str, Any],
    *,
    profile_data: dict[str, Any] | None = None,
    conversation_data: dict[str, Any] | None = None,
    official_public_hints: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Analyze a single DOM form descriptor across all 7 required questions."""
    label = str(field.get("label") or "").strip()
    name = str(field.get("name") or "").strip()
    fid = str(field.get("id") or "").strip()
    itype = str(field.get("type") or "text").lower()
    ac = str(field.get("autocomplete") or "").strip()
    nearby = str(field.get("nearby_text") or "").strip()
    section = str(field.get("section_heading") or "").strip()
    placeholder = str(field.get("placeholder") or "").strip()
    aria = str(field.get("aria_label") or "").strip()
    context_text = f"{label} {aria} {placeholder} {nearby} {section} {name} {fid}"

    # 1. Hard-block security check FIRST (catches misleading html `name` attrs too!).
    hard_reason = url_guard.is_hard_blocked_field(label, itype, name, ac, fid)
    if not hard_reason and nearby:
        # Also catch hidden/spoofed OTP/password phrasing in nearby explanatory text!
        hard_reason = url_guard.is_hard_blocked_field(nearby, "", "", "", "")
    if hard_reason:
        return {
            "ref": field.get("ref"),
            "tab_id": field.get("tab_id", ""),
            "label": label or name or fid or f"Field #{field.get('ref')}",
            "section_heading": section,
            "tag": field.get("tag", "input"),
            "type": itype,
            "name": name,
            "required": bool(field.get("required")),
            "options": field.get("options") or [],
            "option_value": field.get("option_value", ""),
            "canonical_key": "blocked",
            "requested_info": "Security-sensitive control (blocked)",
            "expected_format": "manual_only",
            "confidence": 1.0,
            "source": "blocked",
            "availability": "blocked",
            "status": "blocked",
            "verified": False,
            "sensitive": True,
            "hard_blocked": True,
            "requires_approval": False,
            "approval_reason": hard_reason,
            "vault_document_hints": [],
            "proposed_value_present": False,
        }

    # 2. Multi-signal canonical intent scoring.
    signals = {
        "label": _norm(f"{label} {aria}"),
        "id_name": f"{_norm(name)} | {_norm(fid)}",
        "placeholder": _norm(placeholder),
        "nearby": _norm(nearby),
        "section": _norm(section),
    }

    best_key = ""
    best_score = 0.0
    for key, spec in FIELD_SPECS.items():
        sc = _score_canonical(key, spec, signals, field)
        if sc > best_score:
            best_score = sc
            best_key = key

    spec = FIELD_SPECS.get(best_key) if best_score >= 0.65 else None
    canonical_key = best_key if spec else "unknown"
    requested_info = spec["label"] if spec else (label or "Unclassified field")
    expected_format = _infer_format(field, canonical_key)
    sens_kind = url_guard.detect_sensitive_field(label, itype, name, ac, fid)
    is_sensitive = bool(sens_kind) or bool(spec and spec["sensitive"]) or itype == "file"

    vault_hints = _narrow_vault_docs(canonical_key, context_text) if canonical_key != "unknown" else []

    # 3. Check non-ZK data sources explicitly supplied (never invent values!).
    source = "missing"
    availability = "missing"
    status = "missing"
    verified = False
    proposed_value_present = False
    proposed_value_hint = ""  # Only used when non-sensitive caller passes public/profile preview
    requires_approval = is_sensitive or canonical_key in ("declaration_confirm", "document_upload")
    approval_reason = ""

    if canonical_key == "declaration_confirm":
        source = "manual"
        availability = "ask_user"
        status = "approval_required"
        approval_reason = "Legal declarations and terms must be reviewed and checked manually or explicitly approved."
    elif canonical_key == "document_upload":
        source = "vault" if vault_hints else "manual"
        availability = "vault_approval_needed" if vault_hints else "missing"
        status = "approval_required" if vault_hints else "missing"
        approval_reason = "Document uploads require explicit per-file and destination-origin approval."
    elif best_score < 0.65:
        source = "missing"
        availability = "ask_user"
        status = "ask_user"
        approval_reason = "Could not confidently identify what this field requests. Confirm manually."
    else:
        prof = profile_data or {}
        conv = conversation_data or {}
        # Source 1: User Profile (only explicit keys saved by user).
        matched_val = None
        if spec:
            for pk in spec["profile_keys"]:
                if prof.get(pk) not in (None, ""):
                    matched_val = str(prof[pk])
                    source = "profile"
                    verified = True
                    break
        # Source 3: Current conversation (explicitly provided by user for this task).
        if matched_val is None and canonical_key in conv and conv[canonical_key] not in (None, ""):
            matched_val = str(conv[canonical_key])
            source = "conversation"
            verified = False
        if matched_val is not None:
            proposed_value_present = True
            proposed_value_hint = matched_val
            availability = "available"
            status = "approval_required" if requires_approval else "ready"
            if requires_approval:
                approval_reason = f"Sensitive field ({sens_kind or canonical_key}) requires explicit approval before filling."
        elif vault_hints:
            # Point user to the right ZK Vault doc type WITHOUT reading any value!
            source = "vault"
            availability = "vault_approval_needed"
            status = "vault_approval_needed"
            requires_approval = True
            names = ", ".join(h["name"] for h in vault_hints[:2])
            approval_reason = f"Your {names} may contain '{requested_info}'. Approve Vault Bridge access to share selected fields with this origin."
        elif official_public_hints and canonical_key in official_public_hints:
            # Source 4 is strictly for official guidance metadata, NEVER personal info!
            source = "official_public"
            availability = "ask_user"
            status = "ask_user"
            approval_reason = "Public guideline context available (not personal user data)."
        else:
            source = "missing"
            availability = "missing"
            status = "missing"
            approval_reason = f"No saved value for '{requested_info}'."

    return {
        "ref": field.get("ref"),
        "tab_id": field.get("tab_id", ""),
        "label": label or name or fid or f"Field #{field.get('ref')}",
        "section_heading": section,
        "nearby_text": nearby[:120],
        "tag": field.get("tag", "input"),
        "type": itype,
        "name": name,
        "required": bool(field.get("required")),
        "disabled": bool(field.get("disabled")),
        "readonly": bool(field.get("readonly")),
        "options": field.get("options") or [],
        "option_value": field.get("option_value", ""),
        "has_value": bool(field.get("has_value")),
        "canonical_key": canonical_key,
        "requested_info": requested_info,
        "expected_format": expected_format,
        "confidence": round(best_score, 2),
        "source": source,
        "availability": availability,
        "status": status,
        "verified": verified,
        "sensitive": is_sensitive,
        "sensitive_kind": sens_kind or "",
        "hard_blocked": False,
        "requires_approval": requires_approval,
        "approval_reason": approval_reason,
        "vault_document_hints": vault_hints,
        "proposed_value_present": proposed_value_present,
        "proposed_value": proposed_value_hint if (proposed_value_present and not is_sensitive) else "",
    }


def analyze_form_fields(
    form_fields: list[dict[str, Any]],
    *,
    profile_data: dict[str, Any] | None = None,
    conversation_data: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Analyze every extracted field on a page and group Vault Bridge doc requests."""
    analyzed: list[dict[str, Any]] = []
    vault_requests: dict[str, dict[str, Any]] = {}
    counts = {
        "total": 0,
        "ready": 0,
        "approval_required": 0,
        "vault_approval_needed": 0,
        "missing": 0,
        "ask_user": 0,
        "blocked": 0,
    }

    for f in form_fields or []:
        if f.get("disabled") or f.get("readonly"):
            continue
        item = analyze_field(f, profile_data=profile_data, conversation_data=conversation_data)
        analyzed.append(item)
        counts["total"] += 1
        st = item["status"]
        if st in counts:
            counts[st] += 1
        if st == "vault_approval_needed":
            for hint in item.get("vault_document_hints", [])[:1]:
                tid = hint["document_type_id"]
                entry = vault_requests.setdefault(tid, {
                    "document_type_id": tid,
                    "document_name": hint["name"],
                    "requested_fields": [],
                    "field_labels": [],
                })
                if item["canonical_key"] not in entry["requested_fields"] and item["canonical_key"] not in ("document_upload", "unknown", "blocked"):
                    entry["requested_fields"].append(item["canonical_key"])
                    entry["field_labels"].append(item["label"])

    return {
        "fields": analyzed,
        "summary": counts,
        "vault_bridge_suggestions": list(vault_requests.values()),
    }
