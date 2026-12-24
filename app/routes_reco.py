"""Per-profile recommendations (farmer / government employee / doctor / ...) and
the area centre directory ("where do I have to go to get this done?").

Recommendations are served from the verified knowledge base (schemes.json).
The user's occupation and area come from their profile, so the same endpoint
answers differently for a farmer and a doctor.
"""
from fastapi import APIRouter, Depends, HTTPException, Query, Request

from . import config, db, security, tools, url_guard
from .routes_auth import get_current_user

router = APIRouter(prefix="/api", tags=["recommendations"])

# Verified official directories for Jobs / Internships / Admissions (never fabricates deadlines or listings).
OFFICIAL_OPPORTUNITY_PORTALS = [
    {
        "id": "portal-nsp",
        "kind": "scholarships",
        "name": "National Scholarship Portal (NSP)",
        "summary": "Central and state government scholarships for school, college, and postgraduate students.",
        "official_url": "https://scholarships.gov.in/",
        "profiles": ["student"],
        "verification_status": "official_directory",
        "warning": "Check scheme-specific deadlines on NSP each academic year; Samajh does not mirror live closing dates.",
    },
    {
        "id": "portal-ncs",
        "kind": "jobs",
        "name": "National Career Service (NCS)",
        "summary": "Official Ministry of Labour & Employment portal for public and private job listings and career guidance.",
        "official_url": "https://www.ncs.gov.in/",
        "profiles": ["citizen", "student", "worker"],
        "verification_status": "official_directory",
        "warning": "Government job applications never require payment to personal UPI accounts.",
    },
    {
        "id": "portal-aicte-intern",
        "kind": "internships",
        "name": "AICTE National Internship Portal",
        "summary": "Verified internship listings across ministries, PSUs, urban local bodies, and partner organisations.",
        "official_url": "https://internship.aicte-india.org/",
        "profiles": ["student"],
        "verification_status": "official_directory",
        "warning": "Verify stipend and eligibility directly on the listing page.",
    },
    {
        "id": "portal-myscheme",
        "kind": "schemes",
        "name": "myScheme — Government of India",
        "summary": "Official national platform to search Central and State government schemes by eligibility.",
        "official_url": "https://www.myscheme.gov.in/",
        "profiles": ["citizen", "farmer", "student", "senior_citizen", "worker", "entrepreneur", "doctor", "govt_employee"],
        "verification_status": "official_directory",
        "warning": "Always confirm latest eligibility rules and documents on the ministry portal linked from myScheme.",
    },
    {
        "id": "portal-swayam",
        "kind": "admissions",
        "name": "SWAYAM / NTA Official Portals",
        "summary": "Official online courses, certifications, and national entrance exam portals.",
        "official_url": "https://swayam.gov.in/",
        "profiles": ["student"],
        "verification_status": "official_directory",
        "warning": "Verify exam dates solely on the official NTA/SWAYAM notice.",
    },
]

SERVICE_LABELS = {
    "aadhaar": "Aadhaar seva kendra",
    "passport": "Passport Seva Kendra",
    "rto": "RTO / Parivahan office",
    "csc": "Common Service Centre (CSC)",
    "tehsil": "Tehsil / block office",
    "bank": "Bank branch",
    "post": "Post office",
    "hospital": "Government hospital / PHC",
    "agriculture": "Agriculture office / KVK",
    "municipal": "Municipal / nagar palika office",
    "court": "Court / registrar office",
    "electricity": "Electricity board office",
}


def _public_scheme(scheme):
    return {
        "id": scheme.get("id"),
        "name": scheme.get("name"),
        "profiles": scheme.get("profiles", []),
        "summary": scheme.get("summary", ""),
        "benefits": scheme.get("benefits", []),
        "eligibility": scheme.get("eligibility", []),
        "extra_costs": scheme.get("extra_costs", []),
        "where_to_go": scheme.get("where_to_go", {}),
        "forms": scheme.get("forms", []),
        "steps": scheme.get("steps", []),
        "documents": scheme.get("documents", []),
        "warnings": scheme.get("warnings", []),
        "official_url": url_guard.sanitize_display_url(scheme.get("official_url", "")),
        "needs_verification": scheme.get("needs_verification", True),
        "last_verified": scheme.get("last_verified") or None,
    }


@router.get("/recommendations")
async def recommendations(request: Request, role: str = Query(default=""), user=Depends(get_current_user)):
    """Schemes and next steps for the signed-in user's occupation (or ?role=)."""
    role = (role or user.get("role") or "citizen").strip()
    if role not in config.SUPPORTED_ROLES:
        role = "citizen"
    schemes = db.get_schemes()
    mine = [s for s in schemes if role in s.get("profiles", [])]
    general = [s for s in schemes if role not in s.get("profiles", []) and "citizen" in s.get("profiles", [])]
    forms = {f["id"]: f["name"] for f in db.get_forms()}

    def with_form_names(items):
        out = []
        for s in items:
            pub = _public_scheme(s)
            pub["form_names"] = [forms.get(fid, fid) for fid in pub["forms"]]
            out.append(pub)
        return out

    return {
        "role": role,
        "role_name": config.ROLE_NAMES.get(role, role),
        "area": user.get("area", ""),
        "for_you": with_form_names(mine),
        "also_useful": with_form_names(general),
        "role_options": [{"id": r, "name": config.ROLE_NAMES[r]} for r in config.SUPPORTED_ROLES],
    }


@router.get("/forms")
async def list_forms():
    """The verified form list, for suggestions and the tracker dropdown."""
    return {
        "forms": [
            {
                "id": f["id"],
                "name": f["name"],
                "mode": f.get("mode", "partly_home"),
                "where_to_go": (f.get("where_to_go") or {}).get("office", "")
                if isinstance(f.get("where_to_go"), dict) else "",
                "processing_time": f.get("processing_time", ""),
                "official_url": url_guard.sanitize_display_url(f.get("official_url", "")),
            }
            for f in db.get_forms()
        ]
    }


@router.get("/schemes")
async def list_schemes():
    return {
        "schemes": [
            {"id": s["id"], "name": s["name"], "profiles": s.get("profiles", []), "summary": s.get("summary", ""), "official_url": url_guard.sanitize_display_url(s.get("official_url", ""))}
            for s in db.get_schemes()
        ]
    }


@router.get("/schemes/{scheme_id}")
async def get_scheme(scheme_id: str):
    scheme = db.find_scheme(scheme_id)
    if not scheme:
        raise HTTPException(status_code=404, detail="That scheme is not in the verified knowledge base.")
    pub = _public_scheme(scheme)
    pub["profile_names"] = [config.ROLE_NAMES.get(p, p) for p in pub["profiles"]]
    return pub


@router.get("/centres")
async def centres(
    request: Request,
    service: str = Query(default="", max_length=60),
    area: str = Query(default="", max_length=100),
    limit: int = Query(default=30, ge=1, le=100),
):
    """Office/centre directory filtered by service and area keywords."""
    if not security.rate_limiter.allow("chat", security.client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many requests just now. Please wait a minute.")
    all_centres = db.get_centres()
    found = tools.find_centres(all_centres, service=service, area=area, limit=limit)
    return {
        "centres": found,
        "count": len(found),
        "services": [{"id": k, "name": v} for k, v in SERVICE_LABELS.items()],
    }


@router.get("/centres/services")
async def centre_services():
    return {"services": [{"id": k, "name": v} for k, v in SERVICE_LABELS.items()]}


@router.get("/explore")
async def explore(
    q: str = Query(default="", max_length=100),
    kind: str = Query(default="all", max_length=30),
    role: str = Query(default="", max_length=30),
):
    """Unified searchable catalog of forms, schemes, official portals, and unverified labels."""
    needle = q.strip().lower()
    role_filter = role.strip() if role.strip() in config.SUPPORTED_ROLES else ""

    def matches(hay: str) -> bool:
        return not needle or needle in hay.lower()

    results = []
    if kind in ("all", "forms", "services"):
        for f in db.get_forms():
            hay = " ".join([
                f.get("name", ""), f.get("id", ""), f.get("mode_reason", ""),
                " ".join(f.get("compulsory_documents", [])),
            ])
            if not matches(hay):
                continue
            where = f.get("where_to_go") or {}
            results.append({
                "id": f["id"],
                "item_type": "form",
                "category": "services",
                "name": f.get("name", ""),
                "summary": f.get("mode_reason", ""),
                "mode": f.get("mode", "partly_home"),
                "eligibility": ["Indian citizens meeting portal criteria (verify on official site)"],
                "required_documents": f.get("compulsory_documents") or f.get("documents") or [],
                "optional_documents": f.get("optional_documents") or [],
                "warnings": f.get("warnings") or [],
                "where_to_go": where.get("office", "") if isinstance(where, dict) else str(where),
                "processing_time": f.get("processing_time", ""),
                "official_url": url_guard.sanitize_display_url(f.get("official_url", "")),
                "needs_verification": bool(f.get("needs_verification", True)),
                "last_verified": f.get("last_verified") or None,
                "deadline": None,
                "profiles": ["citizen"],
                "pdf_url": f"/api/pdf/form/{f['id']}",
            })

    if kind in ("all", "schemes", "scholarships", "business"):
        for s in db.get_schemes():
            if role_filter and role_filter not in s.get("profiles", []):
                continue
            is_scholarship = "scholarship" in s.get("id", "").lower() or "scholarship" in s.get("name", "").lower()
            is_biz = "entrepreneur" in s.get("profiles", []) and s.get("id") in ("udyam-registration", "pmegp", "pm-svanidhi")
            cat = "scholarships" if is_scholarship else ("business" if is_biz else "schemes")
            if kind in ("scholarships", "business") and cat != kind:
                continue
            hay = " ".join([
                s.get("name", ""), s.get("id", ""), s.get("summary", ""),
                " ".join(s.get("benefits", [])), " ".join(s.get("eligibility", [])),
                " ".join(s.get("profiles", [])),
            ])
            if not matches(hay):
                continue
            where = s.get("where_to_go") or {}
            results.append({
                "id": s["id"],
                "item_type": "scheme",
                "category": cat,
                "name": s.get("name", ""),
                "summary": s.get("summary", ""),
                "eligibility": s.get("eligibility") or [],
                "required_documents": s.get("documents") or [],
                "optional_documents": [],
                "benefits": s.get("benefits") or [],
                "warnings": s.get("warnings") or [],
                "where_to_go": where.get("office", "") if isinstance(where, dict) else str(where),
                "official_url": url_guard.sanitize_display_url(s.get("official_url", "")),
                "needs_verification": bool(s.get("needs_verification", True)),
                "last_verified": s.get("last_verified") or None,
                "deadline": None,
                "profiles": s.get("profiles") or [],
                "pdf_url": f"/api/pdf/scheme/{s['id']}",
            })

    if kind in ("all", "scholarships", "jobs", "internships", "admissions", "schemes"):
        for p in OFFICIAL_OPPORTUNITY_PORTALS:
            if kind != "all" and p["kind"] != kind:
                continue
            if role_filter and role_filter not in p["profiles"]:
                continue
            hay = f"{p['name']} {p['summary']} {p['kind']}"
            if not matches(hay):
                continue
            results.append({
                "id": p["id"],
                "item_type": "portal",
                "category": p["kind"],
                "name": p["name"],
                "summary": p["summary"],
                "eligibility": ["Refer to official portal listing"],
                "required_documents": [],
                "optional_documents": [],
                "warnings": [p["warning"]],
                "official_url": url_guard.sanitize_display_url(p["official_url"]),
                "needs_verification": False,
                "last_verified": None,
                "deadline": None,
                "profiles": p["profiles"],
                "pdf_url": None,
            })

    return {"items": results, "count": len(results), "note": "All fees, deadlines, and eligibility rules marked 'Verify on official portal' must be confirmed on the linked government site."}
