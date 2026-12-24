/* Samajh front-end shell — Dashboard, Explore, Sarthi, Vault, Profile & Admin.
   Zero build step, strict CSP (no inline handlers), ES modules, safe DOM escaping. */

import { initAdminUI, refreshAdminOverview } from "./admin.js";
import { escHtml, safeUrl } from "./safe_md.js";
import { initSarthi, onSarthiLanguageChange, openUrlInBrowser, refreshSarthiCatalogLinks, setSarthiUser, switchSarthiSideTab } from "./sarthi.js";
import { getZkDocStats, initZkVault, refreshZkVault } from "./vault_zk.js";

const $ = (id) => document.getElementById(id);

const state = {
  lang: localStorage.getItem("samajh_lang") || "en",
  langs: { en: "English", hi: "हिंदी", mr: "मराठी" },
  locales: {
    en: "en-IN", hi: "hi-IN", mr: "mr-IN", ta: "ta-IN", te: "te-IN",
    bn: "bn-IN", gu: "gu-IN", kn: "kn-IN", ml: "ml-IN", pa: "pa-IN",
  },
  roles: {
    citizen: "General citizen",
    farmer: "Farmer",
    govt_employee: "Government service employee",
    doctor: "Doctor",
    student: "Student",
    senior_citizen: "Senior citizen",
    entrepreneur: "Business owner / entrepreneur",
    worker: "Worker (unorganised sector)",
  },
  categories: [],
  formsList: [],
  schemesList: [],
  vaultDocs: [],
  imageFile: null,
  lastAnalysis: null,
  busy: false,
  user: null,
  alerts: [],
  retentionDays: 30,
  currentPreviewUrl: null,
  comfort: {
    size: Number(localStorage.getItem("samajh_size") || 100),
    contrast: localStorage.getItem("samajh_contrast") === "1",
    spacing: localStorage.getItem("samajh_spacing") === "1",
    autospeak: localStorage.getItem("samajh_autospeak") === "1",
  },
};

/* ============================== i18n (EN / HI / MR chrome) ============================== */

const I18N = {
  en: {
    "brand.note": "Independent citizen assistant — not a government portal",
    "nav.dashboard": "Dashboard",
    "nav.explore": "Explore",
    "nav.sarthi": "Sarthi",
    "nav.vault": "Vault",
    "nav.signin": "Sign in",
    "dash.kicker": "Citizen overview",
    "dash.title": "Your paperwork desk",
    "dash.askSarthi": "Ask Sarthi",
    "dash.readDoc": "Explain a notice",
    "explore.kicker": "Public directory",
    "explore.title": "Explore schemes, forms & services",
    "explore.search": "Search",
    "track.gate": "Sign in to track your applications, view deadlines and alerts, store encrypted documents in Vault, and get scheme recommendations tailored to your profile.",
    "track.empty": "No applications tracked yet. Click Track application to start.",
    "track.title": "Applications in progress",
    "track.add": "Track application",
    "track.formLabel": "What are you applying for?",
    "track.custom": "Something else (type below)",
    "track.nameLabel": "Application name (if not listed)",
    "track.officeLabel": "Office / portal",
    "track.refLabel": "Reference / ARN number",
    "track.dateLabel": "Target date",
    "track.remindLabel": "Remind days before",
    "track.notesLabel": "Notes",
    "track.save": "Start tracking",
    "common.cancel": "Cancel",
    "foryou.title": "Recommended for you",
    "foryou.iam": "I am a",
    "foryou.also": "Also useful for everyone",
    "centres.title": "Find an office or centre",
    "centres.lede": "Sample office directory — confirm addresses and hours on the official portal before travelling.",
    "centres.service": "Service",
    "centres.area": "Area, district or state",
    "centres.search": "Search centres",
    "centres.any": "Any service",
    "centres.none": "No centres found for that search.",
    "centres.maps": "Open in Maps",
    "vault.kicker": "Encrypted storage",
    "vault.title": "Document Vault",
    "vault.deleteAll": "Delete all",
    "vault.empty": "No documents saved yet. Upload a PDF or photo above.",
    "af.title": "Auto-fill profile (End-to-End Encrypted)",
    "af.subtitle": "Encrypted inside your browser with your passphrase (AES-256-GCM, PBKDF2 250k rounds). Plaintext values never touch the server.",
    "af.profileTitle": "Your encrypted profile",
    "af.formTitle": "Pick a form template",
    "af.fillTitle": "Fill & export",
    "doc.dropTitle": "Drop a document photo here",
    "doc.dropHint": "Bill, notice, agreement, letter or circular. Drag, click, paste, or",
    "doc.camera": "use camera",
    "doc.change": "Choose different",
    "doc.saveVault": "Save to Vault",
    "doc.pdf": "Download PDF",
    "doc.saveToggle": "Keep encrypted copy in Vault",
    "doc.loading": "Reading the document…",
    "auth.title": "Your Samajh account",
    "auth.signin": "Sign in",
    "auth.register": "Create account",
    "auth.email": "Email",
    "auth.password": "Password",
    "auth.name": "Your name",
    "auth.role": "I am a",
    "auth.area": "Area / district",
    "auth.phone": "Phone (optional)",
    "auth.consent": "I understand Vault uses server-side per-user encryption (not E2EE) and I can export or delete my account anytime.",
    "account.title": "Profile & privacy",
    "account.saveProfile": "Save profile",
    "account.changePassword": "Change password",
    "account.currentPassword": "Current password",
    "account.newPassword": "New password (8+ chars)",
    "account.privacyTitle": "Privacy & security",
    "account.export": "Download my data (JSON)",
    "account.logout": "Sign out",
    "account.delete": "Delete account and all data",
    "account.deleteConfirm": "This permanently deletes your account, Vault documents, chats, applications, and alerts. Continue?",
    "alerts.title": "Alerts and warnings",
    "alerts.empty": "Nothing needs attention right now.",
    "alerts.add": "Set a reminder",
    "alerts.what": "What should we remind you about?",
    "alerts.when": "Date",
    "alerts.save": "Save reminder",
    "alerts.dismiss": "Done",
    "alerts.delete": "Delete",
    "comfort.title": "Comfort settings",
    "comfort.size": "Text size",
    "comfort.contrast": "High contrast",
    "comfort.spacing": "Easy-reading spacing",
    "comfort.autospeak": "Read answers aloud automatically",
    "comfort.ttsNote": "Uses your device voices via Web Speech API.",
    "status.started": "Started",
    "status.documents_gathered": "Documents gathered",
    "status.submitted": "Submitted",
    "status.under_review": "Under review",
    "status.action_needed": "Action needed",
    "status.approved": "Approved",
    "status.rejected": "Rejected",
    "status.completed": "Completed",
    "urgency.now": "do now",
    "urgency.soon": "do soon",
    "urgency.later": "when you can",
    "days.past": "days past",
    "days.today": "today",
    "days.left": "days left",
    "btn.read": "Read aloud",
    "btn.stop": "Stop reading",
    "btn.pdf": "Checklist PDF",
    "btn.delete": "Delete",
    "toast.saved": "Saved.",
    "toast.deleted": "Deleted.",
    "err.reach": "Could not reach the service. Check your connection.",
    "err.generic": "Something went wrong. Please try again.",
  },
  hi: {
    "brand.note": "स्वतंत्र नागरिक सहायक — सरकारी पोर्टल नहीं",
    "nav.dashboard": "डैशबोर्ड",
    "nav.explore": "खोजें",
    "nav.sarthi": "सारथी",
    "nav.vault": "वॉल्ट",
    "nav.signin": "साइन इन",
    "dash.kicker": "नागरिक सारांश",
    "dash.title": "आपका कागज़ी कार्य डेस्क",
    "dash.askSarthi": "सारथी से पूछें",
    "dash.readDoc": "नोटिस समझाएँ",
    "explore.kicker": "सार्वजनिक सूची",
    "explore.title": "योजनाएँ, फ़ॉर्म और सेवाएँ खोजें",
    "explore.search": "खोजें",
    "track.title": "चल रहे आवेदन",
    "track.add": "नया आवेदन ट्रैक करें",
    "track.empty": "अभी कोई आवेदन ट्रैक नहीं हो रहा है।",
    "foryou.title": "आपके लिए सुझाव",
    "foryou.iam": "मैं हूँ",
    "foryou.also": "सबके लिए उपयोगी",
    "centres.title": "दफ़्तर या केंद्र खोजें",
    "centres.search": "केंद्र खोजें",
    "centres.any": "कोई भी सेवा",
    "vault.kicker": "एन्क्रिप्टेड स्टोरेज",
    "vault.title": "दस्तावेज़ वॉल्ट",
    "vault.deleteAll": "सभी हटाएँ",
    "vault.empty": "अभी कोई दस्तावेज़ सहेजा नहीं है।",
    "doc.dropTitle": "दस्तावेज़ की फ़ोटो यहाँ डालें",
    "doc.loading": "दस्तावेज़ पढ़ा जा रहा है…",
    "account.title": "प्रोफ़ाइल और निजता",
    "alerts.title": "अलर्ट और समय-सीमाएँ",
    "comfort.title": "पढ़ने की सुविधा",
    "status.started": "शुरू",
    "status.documents_gathered": "दस्तावेज़ जुटाए",
    "status.submitted": "जमा",
    "status.under_review": "समीक्षा में",
    "status.action_needed": "कार्रवाई आवश्यक",
    "status.approved": "स्वीकृत",
    "status.rejected": "अस्वीकृत",
    "status.completed": "पूरा",
    "toast.saved": "सहेजा गया।",
    "toast.deleted": "हटा दिया गया।",
  },
  mr: {
    "brand.note": "स्वतंत्र नागरिक सहाय्यक — सरकारी पोर्टल नाही",
    "nav.dashboard": "डॅशबोर्ड",
    "nav.explore": "शोधा",
    "nav.sarthi": "सारथी",
    "nav.vault": "व्हॉल्ट",
    "nav.signin": "साइन इन",
    "dash.kicker": "नागरिक सारांश",
    "dash.title": "तुमचे कागदपत्र डेस्क",
    "dash.askSarthi": "सारथीला विचारा",
    "dash.readDoc": "नोटीस समजून घ्या",
    "explore.kicker": "सार्वजनिक सूची",
    "explore.title": "योजना, फॉर्म आणि सेवा शोधा",
    "explore.search": "शोधा",
    "track.title": "चालू अर्ज",
    "track.add": "नवा अर्ज ट्रॅक करा",
    "track.empty": "सध्या कोणताही अर्ज ट्रॅक केलेला नाही.",
    "foryou.title": "तुमच्यासाठी शिफारसी",
    "foryou.iam": "मी आहे",
    "foryou.also": "सर्वांसाठी उपयुक्त",
    "centres.title": "कार्यालय किंवा केंद्र शोधा",
    "centres.search": "केंद्र शोधा",
    "centres.any": "कोणतीही सेवा",
    "vault.kicker": "एन्क्रिप्टेड साठवणूक",
    "vault.title": "कागदपत्र व्हॉल्ट",
    "vault.deleteAll": "सर्व हटवा",
    "vault.empty": "अजून कोणतेही कागदपत्र जतन नाही.",
    "doc.dropTitle": "कागदपत्राचा फोटो इथे टाका",
    "doc.loading": "कागदपत्र वाचले जात आहे…",
    "account.title": "प्रोफाइल आणि गोपनीयता",
    "alerts.title": "सूचना आणि मुदती",
    "comfort.title": "वाचन सोय सेटिंग्ज",
    "status.started": "सुरू",
    "status.documents_gathered": "कागदपत्रे जमा",
    "status.submitted": "सादर",
    "status.under_review": "तपासणीत",
    "status.action_needed": "कृती आवश्यक",
    "status.approved": "मंजूर",
    "status.rejected": "नामंजूर",
    "status.completed": "पूर्ण",
    "toast.saved": "जतन केले.",
    "toast.deleted": "हटवले.",
  },
};

function t(key) {
  return (I18N[state.lang] && I18N[state.lang][key]) || I18N.en[key] || key;
}

function applyI18n() {
  document.documentElement.lang = state.lang;
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    if (el.id === "account-label" && state.user) return;
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll("[data-i18n-title]").forEach((el) => {
    el.title = t(el.dataset.i18nTitle);
  });
  if ($("account-label")) {
    $("account-label").textContent = state.user ? (state.user.name || state.user.email) : t("nav.signin");
  }
  if ($("save-toggle-text")) {
    $("save-toggle-text").textContent = `Keep encrypted copy in Vault (auto-deletes after ${state.retentionDays} days by default)`;
  }
  onSarthiLanguageChange(state.lang);
}

/* ============================== helpers ============================== */

const esc = escHtml;

function clip(s, n = 400) {
  const txt = String(s ?? "");
  return txt.length > n ? txt.slice(0, n - 1) + "…" : txt;
}

function toast(msg) {
  const el = $("toast");
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, 3200);
}

async function api(path, options = {}) {
  const opts = { credentials: "same-origin", ...options };
  if (opts.body && typeof opts.body === "object" && !(opts.body instanceof FormData)) {
    opts.headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
    opts.body = JSON.stringify(opts.body);
  }
  const res = await fetch(path, opts);
  let data = null;
  try { data = await res.json(); } catch { /* binary */ }
  if (!res.ok) {
    const msg = (data && (data.detail || data.error)) || t("err.generic");
    const err = new Error(typeof msg === "string" ? msg : t("err.generic"));
    err.status = res.status;
    throw err;
  }
  return data;
}

async function downloadFile(path, options = {}, fallbackName = "samajh-file") {
  try {
    const res = await fetch(path, { credentials: "same-origin", ...options });
    if (!res.ok) {
      let msg = t("err.generic");
      try { const d = await res.json(); msg = d.detail || d.error || msg; } catch { /* ignore */ }
      toast(msg);
      return;
    }
    const blob = await res.blob();
    const disp = res.headers.get("content-disposition") || "";
    const match = disp.match(/filename="([^"]+)"/);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = match ? match[1] : fallbackName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  } catch {
    toast(t("err.reach"));
  }
}

function fmtDate(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso.length <= 10 ? iso + "T00:00:00" : iso)
      .toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  } catch { return String(iso); }
}

function fmtBytes(n) {
  if (!n) return "0 KB";
  return n > 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + " MB" : Math.round(n / 1024) + " KB";
}

/* ============================== TTS ============================== */

let activeBtn = null;

function speak(text, triggerBtn = null) {
  if (!("speechSynthesis" in window) || !text) return;
  window.speechSynthesis.cancel();
  if (activeBtn) activeBtn.textContent = t("btn.read");
  const u = new SpeechSynthesisUtterance(clip(text, 1200));
  u.lang = state.locales[state.lang] || "en-IN";
  const voices = window.speechSynthesis.getVoices();
  const match = voices.find((v) => v.lang === u.lang) || voices.find((v) => v.lang.startsWith(u.lang.slice(0, 2)));
  if (match) u.voice = match;
  u.rate = 0.95;
  activeBtn = triggerBtn;
  if (triggerBtn) triggerBtn.textContent = t("btn.stop");
  u.onend = () => { if (activeBtn) activeBtn.textContent = t("btn.read"); activeBtn = null; };
  u.onerror = () => { if (activeBtn) activeBtn.textContent = t("btn.read"); activeBtn = null; };
  window.speechSynthesis.speak(u);
}

function stopSpeaking() {
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  if (activeBtn) activeBtn.textContent = t("btn.read");
  activeBtn = null;
}

/* ============================== 4-section navigation ============================== */

const TABS = {
  dashboard: "panel-dashboard",
  explore: "panel-explore",
  sarthi: "panel-sarthi",
  vault: "panel-vault",
};

function selectTab(which) {
  if (!TABS[which]) return;
  Object.entries(TABS).forEach(([key, panelId]) => {
    const tab = $("tab-" + key);
    const panel = $(panelId);
    const active = key === which;
    tab?.classList.toggle("is-active", active);
    tab?.setAttribute("aria-selected", String(active));
    if (panel) {
      panel.classList.toggle("is-active", active);
      panel.hidden = !active;
    }
  });
  if (which === "dashboard") { refreshTracker(); refreshForYou(); }
  if (which === "explore") { loadExplore(); loadCentres(); }
  if (which === "vault") { refreshZkVault(); refreshVault(); }
}

Object.keys(TABS).forEach((key) => {
  $("tab-" + key)?.addEventListener("click", () => selectTab(key));
});

$("dash-ask-sarthi")?.addEventListener("click", () => selectTab("sarthi"));
$("dash-read-doc")?.addEventListener("click", () => {
  selectTab("sarthi");
  switchSarthiSideTab("reader");
});
$("dash-go-vault")?.addEventListener("click", () => selectTab("vault"));

/* ============================== overlays ============================== */

function openOverlay(id) {
  document.querySelectorAll(".overlay").forEach((o) => { o.hidden = true; });
  const target = $(id);
  if (target) {
    target.hidden = false;
    document.body.classList.add("overlay-open");
  }
}

function closeOverlay(id) {
  const target = $(id);
  if (target) target.hidden = true;
  document.body.classList.remove("overlay-open");
  if (id === "vault-doc-overlay" && state.currentPreviewUrl) {
    URL.revokeObjectURL(state.currentPreviewUrl);
    state.currentPreviewUrl = null;
  }
}

document.querySelectorAll(".overlay").forEach((overlay) => {
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closeOverlay(overlay.id);
  });
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    document.querySelectorAll(".overlay").forEach((o) => { if (!o.hidden) closeOverlay(o.id); });
  }
});

/* ============================== auth & profile ============================== */

function openAuth(tab = "login") {
  $("auth-error").hidden = true;
  const isLogin = tab === "login";
  $("auth-tab-login").classList.toggle("is-active", isLogin);
  $("auth-tab-register").classList.toggle("is-active", !isLogin);
  $("login-form").hidden = !isLogin;
  $("register-form").hidden = isLogin;
  openOverlay("auth-overlay");
}

function setUser(user) {
  state.user = user;
  const signedIn = Boolean(user);
  $("account-label").textContent = signedIn ? (user.name || user.email) : t("nav.signin");
  $("track-gate").hidden = signedIn;
  $("track-body").hidden = !signedIn;
  $("vault-gate").hidden = signedIn;
  $("vault-body").hidden = !signedIn;
  $("account-signed-out").hidden = signedIn;
  $("account-signed-in").hidden = !signedIn;
  $("alerts-btn").hidden = !signedIn;
  $("save-toggle-wrap").hidden = !signedIn;
  $("paper-save").hidden = !signedIn;

  const isAdmin = Boolean(user && user.is_admin);
  $("account-admin-badge").hidden = !isAdmin;
  $("open-admin-btn").hidden = !isAdmin;

  // Broadcast user state so autofill.js syncs properly.
  window.SAMAJH_USER = user || null;
  window.dispatchEvent(new CustomEvent("samajh:user", { detail: user || null }));
  setSarthiUser(user || null);

  if (signedIn) {
    $("account-name").textContent = user.name || "";
    $("account-email").textContent = user.email || "";
    $("pf-name").value = user.name || "";
    $("pf-area").value = user.area || "";
    $("pf-phone").value = user.phone || "";
    $("pf-role").value = user.role || "citizen";
    $("pf-ai-consent").checked = Boolean(user.ai_consent);
    $("reader-ai-consent").checked = Boolean(user.ai_consent);
    $("role-select").value = user.role || "citizen";
    if (user.area && !$("centre-area").value) $("centre-area").value = user.area;
    refreshVault();
    refreshZkVault();
    refreshTracker();
    refreshForYou();
    refreshAlertsBadge();
  } else {
    state.vaultDocs = [];
    refreshZkVault();
    $("alerts-badge").hidden = true;
    $("kpi-apps").textContent = "—";
    $("kpi-alerts").textContent = "—";
    $("kpi-docs").textContent = "—";
    $("kpi-expiring").textContent = "—";
    if ($("vault-list")) $("vault-list").innerHTML = "";
  }
}

async function loadMe() {
  try {
    const mePromise = window.__samajhMePromise || (window.__samajhMePromise = fetch("/api/auth/me", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null));
    const user = await mePromise;
    setUser(user && user.id ? user : null);
  } catch {
    setUser(null);
  }
}

$("account-btn").addEventListener("click", () => {
  if (state.user) openOverlay("account-overlay");
  else openAuth("login");
});
$("track-signin")?.addEventListener("click", () => openAuth("login"));
$("vault-signin")?.addEventListener("click", () => openAuth("login"));
$("account-signin")?.addEventListener("click", () => openAuth("login"));
$("auth-tab-login")?.addEventListener("click", () => openAuth("login"));
$("auth-tab-register")?.addEventListener("click", () => openAuth("register"));
$("auth-close")?.addEventListener("click", () => closeOverlay("auth-overlay"));
$("account-close")?.addEventListener("click", () => closeOverlay("account-overlay"));
$("open-admin-btn")?.addEventListener("click", () => {
  openOverlay("admin-overlay");
  refreshAdminOverview();
});

$("login-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  $("auth-error").hidden = true;
  try {
    const data = await api("/api/auth/login", {
      method: "POST",
      body: { email: $("login-email").value.trim(), password: $("login-password").value },
    });
    setUser(data.user);
    closeOverlay("auth-overlay");
    $("login-password").value = "";
    toast("Signed in.");
  } catch (err) {
    $("auth-error").textContent = err.message;
    $("auth-error").hidden = false;
  }
});

$("register-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  $("auth-error").hidden = true;
  try {
    const data = await api("/api/auth/register", {
      method: "POST",
      body: {
        name: $("reg-name").value.trim(),
        email: $("reg-email").value.trim(),
        password: $("reg-password").value,
        role: $("reg-role").value,
        lang: state.lang,
        area: $("reg-area").value.trim(),
        consent: $("reg-consent").checked,
      },
    });
    setUser(data.user);
    closeOverlay("auth-overlay");
    $("reg-password").value = "";
    toast("Account created.");
  } catch (err) {
    $("auth-error").textContent = err.message;
    $("auth-error").hidden = false;
  }
});

$("profile-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const user = await api("/api/auth/me", {
      method: "PATCH",
      body: {
        name: $("pf-name").value.trim(),
        role: $("pf-role").value,
        area: $("pf-area").value.trim(),
        phone: $("pf-phone").value.trim(),
        ai_consent: $("pf-ai-consent").checked,
      },
    });
    setUser(user);
    toast(t("toast.saved"));
  } catch (err) { toast(err.message); }
});

$("password-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await api("/api/auth/password", {
      method: "POST",
      body: { current_password: $("pw-current").value, new_password: $("pw-new").value },
    });
    $("pw-current").value = "";
    $("pw-new").value = "";
    toast("Password updated; older sessions revoked.");
  } catch (err) { toast(err.message); }
});

$("logout-btn")?.addEventListener("click", async () => {
  try { await api("/api/auth/logout", { method: "POST" }); } catch { /* ignore */ }
  setUser(null);
  closeOverlay("account-overlay");
  toast("Signed out.");
});

$("export-btn")?.addEventListener("click", () => {
  downloadFile("/api/auth/export", {}, "samajh-data.json");
});

$("delete-account-btn")?.addEventListener("click", async () => {
  if (!window.confirm(t("account.deleteConfirm"))) return;
  try {
    await api("/api/auth/me", { method: "DELETE" });
    setUser(null);
    closeOverlay("account-overlay");
    toast(t("toast.deleted"));
  } catch (err) { toast(err.message); }
});

/* ============================== dashboard: tracker & alerts ============================== */

async function refreshAlertsBadge() {
  if (!state.user) return;
  try {
    const data = await api("/api/alerts");
    state.alerts = data.alerts || [];
    const unread = state.alerts.filter((a) => !a.read).length;
    const badge = $("alerts-badge");
    badge.textContent = unread > 99 ? "99+" : String(unread);
    badge.hidden = unread === 0;
    $("kpi-alerts").textContent = String(state.alerts.length);
  } catch { /* ignore */ }
}

async function refreshTracker() {
  if (!state.user) return;
  try {
    const data = await api("/api/applications");
    const apps = data.applications || [];
    $("kpi-apps").textContent = String(apps.length);
    $("app-list").innerHTML = apps.length
      ? apps.map(appCard).join("")
      : `<p class="muted">${esc(t("track.empty"))}</p>`;
    const alerts = await api("/api/alerts");
    state.alerts = alerts.alerts || [];
    $("kpi-alerts").textContent = String(state.alerts.length);
    $("alerts-strip").innerHTML = state.alerts
      .filter((a) => a.kind === "warning")
      .slice(0, 4)
      .map((a) => `<p class="strip-alert">${esc(clip(a.title, 160))}</p>`)
      .join("");
  } catch { /* ignore */ }
}

function appCard(app) {
  const days = app.days_left;
  let due = "";
  if (days !== null && days !== undefined) {
    due = days < 0 ? `${Math.abs(days)} ${t("days.past")}` : days === 0 ? t("days.today") : `${days} ${t("days.left")}`;
  }
  const statuses = ["started", "documents_gathered", "submitted", "under_review", "action_needed", "approved", "rejected", "completed"];
  const statusOpts = statuses.map((s) => `<option value="${s}" ${s === app.status ? "selected" : ""}>${esc(t("status." + s))}</option>`).join("");
  const events = (app.events || []).map((ev) =>
    `<div class="event-row"><span class="event-dot"></span><strong>${esc(t("status." + ev.status) || ev.status)}</strong> <span class="muted small">${esc(fmtDate(ev.at))}${ev.note ? " · " + esc(clip(ev.note, 120)) : ""}</span></div>`
  ).join("");
  return `
    <div class="app-card" data-app="${app.id}">
      <div class="app-head">
        <h3>${esc(clip(app.form_name, 120))}</h3>
        <span class="status-pill ${esc(app.status)}">${esc(t("status." + app.status))}</span>
      </div>
      <div class="app-meta">
        ${app.office ? `<span>${esc(clip(app.office, 100))}</span>` : ""}
        ${app.reference_no ? `<span class="mono">${esc(app.reference_no)}</span>` : ""}
        ${app.target_date ? `<span class="mono">${esc(fmtDate(app.target_date))} · ${esc(due)}</span>` : ""}
      </div>
      <div class="app-controls">
        <select data-status-select="${app.id}" aria-label="Application status">${statusOpts}</select>
        <button class="link-btn" type="button" data-app-note="${app.id}">+ Note</button>
        ${app.form_id ? `<button class="link-btn" type="button" data-pdf-form="${esc(app.form_id)}">${esc(t("btn.pdf"))}</button>` : ""}
        <button class="link-btn danger" type="button" data-app-del="${app.id}">${esc(t("btn.delete"))}</button>
      </div>
      <details class="app-events"><summary>${(app.events || []).length} timeline event(s)</summary>${events}</details>
    </div>`;
}

$("app-new-btn")?.addEventListener("click", () => { $("app-form").hidden = !$("app-form").hidden; });
$("app-cancel")?.addEventListener("click", () => { $("app-form").hidden = true; });
$("app-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await api("/api/applications", {
      method: "POST",
      body: {
        form_id: $("app-form-select").value,
        form_name: $("app-name").value.trim(),
        office: $("app-office").value.trim(),
        reference_no: $("app-ref").value.trim(),
        target_date: $("app-date").value || null,
        notes: $("app-notes").value.trim(),
        remind_days: Number($("app-remind").value) || 3,
      },
    });
    $("app-form").hidden = true;
    $("app-form").reset();
    toast(t("toast.saved"));
    refreshTracker();
  } catch (err) { toast(err.message); }
});

$("app-list")?.addEventListener("change", async (e) => {
  const sel = e.target.closest("[data-status-select]");
  if (!sel) return;
  try {
    await api(`/api/applications/${sel.dataset.statusSelect}`, { method: "PATCH", body: { status: sel.value } });
    toast(t("toast.saved"));
    refreshTracker();
    refreshAlertsBadge();
  } catch (err) { toast(err.message); }
});

$("app-list")?.addEventListener("click", async (e) => {
  const noteBtn = e.target.closest("[data-app-note]");
  const delBtn = e.target.closest("[data-app-del]");
  try {
    if (noteBtn) {
      const note = window.prompt("Timeline note:");
      if (!note) return;
      const app = await api(`/api/applications/${noteBtn.dataset.appNote}`);
      await api(`/api/applications/${noteBtn.dataset.appNote}/events`, { method: "POST", body: { status: app.status, note } });
      refreshTracker();
    } else if (delBtn) {
      if (!window.confirm("Remove this tracked application?")) return;
      await api(`/api/applications/${delBtn.dataset.appDel}`, { method: "DELETE" });
      toast(t("toast.deleted"));
      refreshTracker();
    }
  } catch (err) { toast(err.message); }
});

/* Alerts drawer */
$("alerts-btn")?.addEventListener("click", () => { openOverlay("alerts-overlay"); refreshAlerts(); });
$("alerts-close")?.addEventListener("click", () => closeOverlay("alerts-overlay"));

async function refreshAlerts() {
  if (!state.user) return;
  try {
    const data = await api("/api/alerts");
    state.alerts = data.alerts || [];
    $("alerts-list").innerHTML = state.alerts.length
      ? state.alerts.map((a) => `
        <div class="alert-item ${a.kind === "warning" ? "warn" : ""} ${a.read ? "read" : ""}">
          <p class="alert-title">${esc(clip(a.title, 160))}</p>
          ${a.body ? `<p class="alert-body">${esc(clip(a.body, 300))}</p>` : ""}
          ${a.due_date ? `<p class="alert-when mono">${esc(fmtDate(a.due_date))}</p>` : ""}
          ${a.source === "manual" ? `<div class="alert-actions">
            <button class="link-btn" type="button" data-alert-done="${a.alert_id}">${esc(t("alerts.dismiss"))}</button>
            <button class="link-btn danger" type="button" data-alert-del="${a.alert_id}">${esc(t("alerts.delete"))}</button>
          </div>` : ""}
        </div>`).join("")
      : `<p class="muted">${esc(t("alerts.empty"))}</p>`;
    refreshAlertsBadge();
  } catch (err) {
    $("alerts-list").innerHTML = `<p class="muted">${esc(err.message)}</p>`;
  }
}

$("alerts-list")?.addEventListener("click", async (e) => {
  const done = e.target.closest("[data-alert-done]");
  const del = e.target.closest("[data-alert-del]");
  try {
    if (done) {
      await api(`/api/alerts/${done.dataset.alertDone}`, { method: "PATCH", body: { read: true } });
      refreshAlerts();
    } else if (del) {
      await api(`/api/alerts/${del.dataset.alertDel}`, { method: "DELETE" });
      refreshAlerts();
    }
  } catch (err) { toast(err.message); }
});

$("alert-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await api("/api/alerts", {
      method: "POST",
      body: { title: $("alert-title").value.trim(), due_date: $("alert-date").value || null, kind: "reminder" },
    });
    $("alert-form").reset();
    refreshAlerts();
    toast(t("toast.saved"));
  } catch (err) { toast(err.message); }
});

/* Recommendations */
$("role-select")?.addEventListener("change", refreshForYou);

async function refreshForYou() {
  if (!state.user) return;
  try {
    const role = $("role-select").value || state.user.role || "citizen";
    const data = await api(`/api/recommendations?role=${encodeURIComponent(role)}`);
    $("foryou-list").innerHTML = (data.for_you || []).map(schemeCard).join("") || '<p class="muted">No specific recommendations found.</p>';
    const also = data.also_useful || [];
    $("foryou-also-title").hidden = !also.length;
    $("foryou-also").innerHTML = also.map(schemeCard).join("");
  } catch { /* ignore */ }
}

function schemeCard(s) {
  const url = safeUrl(s.official_url);
  const docs = (s.documents || []).slice(0, 4).map((d) => `<li>${esc(d)}</li>`).join("");
  const verifyTag = s.needs_verification ? '<span class="adm-pill cooldown">Verify on portal</span>' : '<span class="adm-pill active">Official</span>';
  return `
    <article class="scheme-card">
      <div class="card-top">
        <span class="mono small muted">${esc((s.profiles || []).join(" · "))}</span>
        ${verifyTag}
      </div>
      <h3>${esc(s.name)}</h3>
      <p class="scheme-summary">${esc(clip(s.summary, 240))}</p>
      ${docs ? `<ul class="mini-docs">${docs}</ul>` : ""}
      <div class="result-tools">
        <button class="link-btn" type="button" data-pdf-scheme="${esc(s.id)}">Checklist PDF</button>
        ${url ? `<a class="link-btn" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Official site</a>` : ""}
        ${url ? `<button class="link-btn" type="button" data-open-sarthi-url="${esc(url)}">Open in Sarthi</button>` : ""}
        ${state.user ? `<button class="link-btn" type="button" data-match-scheme="${esc(s.id)}">Match Vault</button>` : ""}
      </div>
    </article>`;
}

/* ============================== explore ============================== */

async function loadExplore() {
  const q = $("explore-q")?.value.trim() || "";
  const kind = $("explore-kind")?.value || "all";
  const role = $("explore-role")?.value || "";
  const host = $("explore-results");
  if (!host) return;
  try {
    const data = await api(`/api/explore?q=${encodeURIComponent(q)}&kind=${encodeURIComponent(kind)}&role=${encodeURIComponent(role)}`);
    const items = data.items || [];
    if (!items.length) {
      host.innerHTML = '<p class="muted">No matching schemes, forms, or services found.</p>';
      return;
    }
    host.innerHTML = items.map((it) => {
      const url = safeUrl(it.official_url);
      const badge = it.needs_verification
        ? '<span class="adm-pill cooldown">Verify on official portal</span>'
        : '<span class="adm-pill active">Official directory</span>';
      const docs = (it.required_documents || []).slice(0, 4).map((d) => `<li>${esc(d)}</li>`).join("");
      const warns = (it.warnings || []).slice(0, 1).map((w) => `<p class="redflag small">${esc(w)}</p>`).join("");
      return `
        <article class="scheme-card">
          <div class="card-top">
            <span class="mono small muted">${esc(it.category)} · ${esc(it.item_type)}</span>
            ${badge}
          </div>
          <h3>${esc(it.name)}</h3>
          <p class="scheme-summary">${esc(clip(it.summary, 240))}</p>
          ${it.where_to_go ? `<p class="muted small">Where: ${esc(it.where_to_go)}</p>` : ""}
          ${docs ? `<ul class="mini-docs">${docs}</ul>` : ""}
          ${warns}
          <div class="result-tools">
            ${it.pdf_url ? `<button class="link-btn" type="button" data-dl-pdf="${esc(it.pdf_url)}">PDF</button>` : ""}
            ${url ? `<a class="link-btn" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Official source</a>` : ""}
            ${url ? `<button class="link-btn" type="button" data-open-sarthi-url="${esc(url)}">Open in Sarthi</button>` : ""}
            ${it.item_type === "form" && state.user ? `<button class="link-btn" type="button" data-track-form="${esc(it.id)}">Track</button>` : ""}
            ${it.item_type === "form" && state.user ? `<button class="link-btn" type="button" data-match-form="${esc(it.id)}">Match Vault</button>` : ""}
            ${it.item_type === "scheme" && state.user ? `<button class="link-btn" type="button" data-match-scheme="${esc(it.id)}">Match Vault</button>` : ""}
          </div>
        </article>`;
    }).join("");
  } catch (err) {
    host.innerHTML = `<p class="muted">${esc(err.message)}</p>`;
  }
}

$("explore-form")?.addEventListener("submit", (e) => { e.preventDefault(); loadExplore(); });
$("explore-kind")?.addEventListener("change", loadExplore);
$("explore-role")?.addEventListener("change", loadExplore);

let centresLoaded = false;
async function loadCentres(force = false) {
  if (centresLoaded && !force) return;
  try {
    const service = $("centre-service")?.value || "";
    const area = $("centre-area")?.value.trim() || "";
    const data = await api(`/api/centres?service=${encodeURIComponent(service)}&area=${encodeURIComponent(area)}&limit=30`);
    const select = $("centre-service");
    if (select && !select.options.length) {
      select.innerHTML = `<option value="">${esc(t("centres.any"))}</option>` +
        (data.services || []).map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("");
    }
    const list = data.centres || [];
    $("centre-list").innerHTML = list.length
      ? list.map((c) => {
        const maps = "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(`${c.name} ${c.address} ${c.district} ${c.state}`);
        return `<div class="centre-card">
          <p class="centre-type">${esc(clip(c.type, 60))}</p>
          <h3>${esc(clip(c.name, 120))}</h3>
          <p class="centre-address">${esc(c.address)}${c.district ? ", " + esc(c.district) : ""}${c.state ? ", " + esc(c.state) : ""}</p>
          ${c.hours ? `<p class="muted small">${esc(c.hours)}</p>` : ""}
          ${c.services?.length ? `<p class="muted small">${esc(c.services.join(", "))}</p>` : ""}
          <a class="link-btn" href="${esc(maps)}" target="_blank" rel="noopener noreferrer">${esc(t("centres.maps"))}</a>
        </div>`;
      }).join("")
      : `<p class="muted">${esc(t("centres.none"))}</p>`;
    centresLoaded = true;
  } catch { /* ignore */ }
}

$("centres-filters")?.addEventListener("submit", (e) => { e.preventDefault(); loadCentres(true); });

/* ============================== document reader (Sarthi side tab) ============================== */

const tray = $("drop-tray");
const fileInput = $("file-input");

function acceptReaderFile(file) {
  if (!file || !file.type.startsWith("image/")) {
    $("doc-error").textContent = "Choose a JPG, PNG, or WebP document image.";
    $("doc-error").hidden = false;
    return;
  }
  if (!$("reader-ai-consent")?.checked) {
    $("doc-error").textContent = "Tick the consent checkbox above before sending an image to cloud AI.";
    $("doc-error").hidden = false;
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    $("doc-error").textContent = "File exceeds 10 MB.";
    $("doc-error").hidden = false;
    return;
  }
  $("doc-error").hidden = true;
  state.imageFile = file;
  $("paper-img").src = URL.createObjectURL(file);
  tray.hidden = true;
  $("paper-frame").hidden = false;
  analyzeImage(file);
}

tray?.addEventListener("click", () => fileInput?.click());
tray?.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInput?.click(); } });
fileInput?.addEventListener("change", () => acceptReaderFile(fileInput.files[0]));
$("paper-change")?.addEventListener("click", () => fileInput?.click());

async function analyzeImage(file) {
  if (state.busy) return;
  state.busy = true;
  $("doc-loading").hidden = false;
  $("doc-result").hidden = true;
  $("doc-error").hidden = true;
  try {
    const fd = new FormData();
    fd.append("image", file, file.name || "doc.jpg");
    fd.append("lang", state.lang);
    fd.append("save", state.user && $("save-toggle")?.checked ? "1" : "0");
    const data = await api("/api/analyze", { method: "POST", body: fd });
    state.lastAnalysis = data;
    renderAnalysis(data);
    if (data.saved_scan_id) { toast("Encrypted copy saved to Vault."); refreshVault(); }
  } catch (err) {
    $("doc-error").textContent = err.message;
    $("doc-error").hidden = false;
  } finally {
    $("doc-loading").hidden = true;
    state.busy = false;
  }
}

function renderAnalysis(r) {
  const facts = [...(r.key_facts || []), ...(r.amounts || [])].slice(0, 8)
    .map((f) => `<div class="fact-cell"><p class="fact-label">${esc(f.label)}</p><p class="fact-value">${esc(f.value)}</p></div>`).join("");
  const actions = (r.actions || []).map((a, i) =>
    `<div class="action-row"><span class="action-num">${i + 1}</span><p class="action-text">${esc(a.text)}</p><span class="action-when ${esc(a.urgency)}">${esc(t("urgency." + a.urgency))}</span></div>`).join("");
  const flags = (r.red_flags || []).map((f) => `<p class="redflag">${esc(f)}</p>`).join("");
  $("doc-result").innerHTML = `
    <h3 class="doc-type-sm">${esc(r.document_type || "Document")}</h3>
    <p class="muted mono small">${esc(r.issuer || "")}</p>
    <p class="doc-summary-sm">${esc(r.summary)}</p>
    <p class="doc-explanation-sm">${esc(r.explanation)}</p>
    ${facts ? `<div class="fact-strip">${facts}</div>` : ""}
    ${actions ? `<div class="actions"><p class="section-label">What to do</p>${actions}</div>` : ""}
    ${flags ? `<div class="redflags"><p class="section-label">Warnings</p>${flags}</div>` : ""}
    <div class="result-tools">
      <button class="link-btn" type="button" id="analysis-pdf">Download PDF</button>
    </div>`;
  $("doc-result").hidden = false;
  $("analysis-pdf")?.addEventListener("click", downloadAnalysisPdf);
}

function downloadAnalysisPdf() {
  const r = state.lastAnalysis;
  if (!r) return;
  downloadFile("/api/pdf/checklist", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: r.document_type || "Document reading",
      subtitle: r.summary || "",
      sections: [
        { heading: "Actions", items: (r.actions || []).map((a) => `[${a.urgency}] ${a.text}`) },
        { heading: "Warnings", items: r.red_flags || [] },
      ].filter((s) => s.items.length),
      lang: state.lang,
    }),
  }, "samajh-reading.pdf");
}

$("paper-save")?.addEventListener("click", async () => {
  if (!state.imageFile || !state.user) return;
  const fd = new FormData();
  fd.append("image", state.imageFile, state.imageFile.name || "scan.jpg");
  fd.append("lang", state.lang);
  try {
    await api("/api/scans", { method: "POST", body: fd });
    toast("Saved encrypted in Vault.");
    refreshVault();
  } catch (err) { toast(err.message); }
});
$("paper-pdf")?.addEventListener("click", downloadAnalysisPdf);

/* ============================== vault ============================== */

async function refreshVault() {
  if (!state.user) return;
  const q = $("vault-search")?.value.trim() || "";
  const category = $("vault-filter-cat")?.value || "";
  const expiry = $("vault-filter-exp")?.value || "";
  try {
    const data = await api(`/api/scans?q=${encodeURIComponent(q)}&category=${encodeURIComponent(category)}&expiry=${encodeURIComponent(expiry)}`);
    state.vaultDocs = data.scans || [];
    state.categories = data.categories || [];
    populateCategorySelects();

    const expiring = state.vaultDocs.filter((d) => d.expiry_status === "expired" || d.expiry_status === "expiring_soon").length;
    const zkStats = getZkDocStats();
    const totalDocs = state.vaultDocs.length + zkStats.count;
    const totalExp = expiring + zkStats.expiring;
    $("kpi-docs").textContent = String(totalDocs);
    $("kpi-expiring").textContent = String(totalExp);

    if ($("dash-missing-docs")) {
      $("dash-missing-docs").innerHTML = totalDocs
        ? `<p class="small"><strong>${totalDocs}</strong> encrypted document(s) saved (${zkStats.count} zero-knowledge, ${state.vaultDocs.length} legacy). ${totalExp ? `<span class="adm-err">${totalExp} expired/expiring soon.</span>` : "No expiry issues."}</p>`
        : '<p class="muted small">Upload documents in Vault to check readiness for schemes.</p>';
    }

    const host = $("vault-list");
    if (!host) return;
    if (!state.vaultDocs.length) {
      host.innerHTML = `<p class="muted">${esc(t("vault.empty"))}</p>`;
    } else {
      host.innerHTML = state.vaultDocs.map((d) => {
        const expBadge = d.expiry_status === "expired"
          ? '<span class="adm-pill disabled">Expired</span>'
          : (d.expiry_status === "expiring_soon"
            ? `<span class="adm-pill cooldown">Expires in ${d.days_to_expiry}d</span>`
            : (d.expiry_status === "valid" ? '<span class="adm-pill active">Valid</span>' : ""));
        return `<article class="vault-card">
          <div class="card-top">
            <span class="mono small muted">${esc(d.is_pdf ? "PDF" : "IMAGE")} · ${esc(d.category_label)}</span>
            ${expBadge}
          </div>
          <h3>${esc(clip(d.label, 80))}</h3>
          <p class="muted small">${esc(d.doc_type || "Needs review")} · ${esc(fmtBytes(d.size))}</p>
          ${d.expiry_date ? `<p class="mono small">Expiry: ${esc(fmtDate(d.expiry_date))}</p>` : ""}
          <div class="result-tools">
            <button type="button" class="link-btn" data-vdoc-open="${d.id}">Open / edit</button>
            <button type="button" class="link-btn" data-vdoc-dl="${d.id}">Download</button>
            <button type="button" class="link-btn danger" data-vdoc-del="${d.id}">Delete</button>
          </div>
        </article>`;
      }).join("");
    }
    refreshVaultAudit();
  } catch { /* ignore */ }
}

function populateCategorySelects() {
  ["vault-category", "vault-filter-cat", "vdoc-category"].forEach((id) => {
    const sel = $(id);
    if (!sel || sel.options.length >= state.categories.length) return;
    const prev = sel.value;
    sel.innerHTML = (id === "vault-filter-cat" ? '<option value="">All categories</option>' : "") +
      state.categories.map((c) => `<option value="${esc(c.id)}">${esc(c.label)}</option>`).join("");
    if (prev) sel.value = prev;
  });
}

async function refreshVaultAudit() {
  const host = $("vault-audit-list");
  if (!host || !state.user) return;
  try {
    const data = await api("/api/scans/audit");
    const evs = data.events || [];
    host.innerHTML = evs.length
      ? evs.slice(0, 15).map((e) => `<div class="adm-log-row"><span class="mono small">${esc(e.at)}</span> <span>${esc(e.action)}</span>${e.doc_id ? ` <span class="muted small">doc #${e.doc_id}</span>` : ""}</div>`).join("")
      : '<p class="muted small">No Vault activity logged yet.</p>';
  } catch { /* ignore */ }
}

$("vault-upload-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const file = $("vault-file").files[0];
  if (!file) return;
  const status = $("vault-upload-status");
  $("vault-upload-btn").disabled = true;
  status.textContent = "Encrypting & uploading…";
  const fd = new FormData();
  fd.append("image", file, file.name);
  fd.append("label", $("vault-label").value.trim());
  fd.append("category", $("vault-category").value);
  fd.append("issue_date", $("vault-issue").value);
  fd.append("expiry_date", $("vault-expiry").value);
  fd.append("description", $("vault-desc").value.trim());
  fd.append("retention_days", $("vault-ret").value);
  fd.append("lang", state.lang);
  try {
    const res = await api("/api/scans", { method: "POST", body: fd });
    $("vault-upload-form").reset();
    $("vault-ret").value = String(state.retentionDays);
    const warns = res.scan?.extracted_metadata?.injection_warnings || [];
    status.textContent = warns.length
      ? "Uploaded encrypted (security notice: suspicious text flagged as data)."
      : "Uploaded encrypted.";
    toast("Document saved encrypted.");
    refreshVault();
  } catch (err) {
    status.textContent = err.message;
    toast(err.message);
  } finally {
    $("vault-upload-btn").disabled = false;
  }
});

$("vault-search")?.addEventListener("input", () => refreshVault());
$("vault-filter-cat")?.addEventListener("change", () => refreshVault());
$("vault-filter-exp")?.addEventListener("change", () => refreshVault());
$("vault-delete-all")?.addEventListener("click", async () => {
  if (!window.confirm("Delete ALL documents in your Vault permanently?")) return;
  try { await api("/api/scans", { method: "DELETE" }); toast("Vault cleared."); refreshVault(); } catch (err) { toast(err.message); }
});

$("vault-list")?.addEventListener("click", async (e) => {
  const openBtn = e.target.closest("[data-vdoc-open]");
  const dlBtn = e.target.closest("[data-vdoc-dl]");
  const delBtn = e.target.closest("[data-vdoc-del]");
  if (openBtn) openVaultDocModal(Number(openBtn.dataset.vdocOpen));
  else if (dlBtn) downloadFile(`/api/scans/${dlBtn.dataset.vdocDl}/download`, {}, `samajh-doc-${dlBtn.dataset.vdocDl}`);
  else if (delBtn) {
    if (!window.confirm("Delete this document permanently?")) return;
    try { await api(`/api/scans/${delBtn.dataset.vdocDel}`, { method: "DELETE" }); toast(t("toast.deleted")); refreshVault(); } catch (err) { toast(err.message); }
  }
});

async function openVaultDocModal(docId) {
  try {
    const d = await api(`/api/scans/${docId}`);
    $("vdoc-id").value = String(d.id);
    $("vdoc-title").textContent = d.label || `Document #${d.id}`;
    $("vdoc-label").value = d.label || "";
    $("vdoc-category").value = d.category || "other";
    $("vdoc-type").value = d.doc_type || "";
    $("vdoc-issuer").value = d.extracted_metadata?.issuing_authority || "";
    $("vdoc-holder").value = d.extracted_metadata?.holder_name || "";
    $("vdoc-issue").value = d.issue_date || "";
    $("vdoc-expiry").value = d.expiry_date || "";
    $("vdoc-ret").value = String(d.retention_days ?? state.retentionDays);
    $("vdoc-desc").value = d.description || "";

    const meta = d.extracted_metadata || {};
    const notes = [];
    if (meta.detected_language) notes.push(`Detected language: ${meta.detected_language}`);
    if (meta.sensitive_types_detected?.length) notes.push(`Sensitive patterns masked locally: ${meta.sensitive_types_detected.join(", ")}`);
    if (meta.amounts?.length) notes.push(`Amounts found: ${meta.amounts.join(", ")}`);
    if (meta.injection_warnings?.length) notes.push(`Prompt-injection guard triggered (${meta.injection_warnings.length} marker(s)) — treated purely as data.`);
    if (meta.extraction_warnings?.length) notes.push(...meta.extraction_warnings);
    $("vdoc-extracted-note").innerHTML = notes.length
      ? notes.map((n) => `<p>${esc(n)}</p>`).join("")
      : "<p>Verify extracted details manually before relying on them.</p>";

    // Secure authenticated preview via blob URL
    const prev = $("vdoc-preview");
    prev.innerHTML = '<p class="muted small">Loading encrypted preview…</p>';
    const res = await fetch(`/api/scans/${d.id}/image`, { credentials: "same-origin" });
    if (res.ok) {
      if (state.currentPreviewUrl) URL.revokeObjectURL(state.currentPreviewUrl);
      const blob = await res.blob();
      state.currentPreviewUrl = URL.createObjectURL(blob);
      if (d.is_pdf) {
        prev.innerHTML = `<iframe title="PDF preview" class="vdoc-iframe" src="${state.currentPreviewUrl}" sandbox=""></iframe>`;
      } else {
        prev.innerHTML = `<img alt="Document preview" class="vdoc-img" src="${state.currentPreviewUrl}" />`;
      }
    } else {
      prev.innerHTML = '<p class="muted small">Preview unavailable.</p>';
    }
    openOverlay("vault-doc-overlay");
  } catch (err) { toast(err.message); }
}

$("vdoc-close")?.addEventListener("click", () => closeOverlay("vault-doc-overlay"));
$("vdoc-download")?.addEventListener("click", () => {
  const id = $("vdoc-id").value;
  if (id) downloadFile(`/api/scans/${id}/download`, {}, `samajh-doc-${id}`);
});
$("vdoc-edit-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = $("vdoc-id").value;
  try {
    await api(`/api/scans/${id}`, {
      method: "PATCH",
      body: {
        label: $("vdoc-label").value.trim(),
        category: $("vdoc-category").value,
        doc_type: $("vdoc-type").value.trim(),
        issuing_authority: $("vdoc-issuer").value.trim(),
        holder_name: $("vdoc-holder").value.trim(),
        issue_date: $("vdoc-issue").value,
        expiry_date: $("vdoc-expiry").value,
        retention_days: Number($("vdoc-ret").value) || 0,
        description: $("vdoc-desc").value.trim(),
      },
    });
    toast("Metadata saved.");
    refreshVault();
  } catch (err) { toast(err.message); }
});
$("vdoc-ai-read")?.addEventListener("click", async () => {
  const id = $("vdoc-id").value;
  if (!id) return;
  if (!window.confirm("Send this document's masked text or image to the configured cloud AI model for plain-language explanation?")) return;
  const fd = new FormData();
  fd.append("lang", state.lang);
  fd.append("consent", "1");
  try {
    const res = await api(`/api/scans/${id}/analyze`, { method: "POST", body: fd });
    closeOverlay("vault-doc-overlay");
    selectTab("sarthi");
    switchSarthiSideTab("reader");
    state.lastAnalysis = res;
    renderAnalysis(res);
    toast("AI reading complete.");
  } catch (err) { toast(err.message); }
});

/* Smart Document Matcher */
async function runMatcher(targetValue) {
  if (!state.user) { openAuth("login"); return; }
  if (!targetValue) return;
  const [kind, id] = targetValue.split(":");
  const body = kind === "scheme" ? { scheme_id: id } : { form_id: id };
  try {
    const res = await api("/api/scans/match", { method: "POST", body });
    const host = $("match-result");
    const row = (arr, cls, lbl) => arr.map((x) => `<li class="${cls}">${esc(lbl)}: ${esc(x.requirement)}${x.document_label ? ` (${esc(x.document_label)})` : ""}</li>`).join("");
    host.innerHTML = `<div class="vm-inline">
      <p><strong>${esc(res.source_name)}</strong> — ${res.ready ? "All required documents available." : "Attention needed."}</p>
      <ul>
        ${row(res.matched || [], "vm-ok", "Available")}
        ${row(res.needs_attention || [], "vm-warn", "Expiring/Expired")}
        ${row(res.missing || [], "vm-miss", "Missing")}
      </ul>
      <p class="muted small">${esc(res.note)}</p>
    </div>`;
  } catch (err) { toast(err.message); }
}

$("match-run-btn")?.addEventListener("click", () => runMatcher($("match-target")?.value));

/* ============================== global delegated clicks ============================== */

document.addEventListener("click", (e) => {
  const pdfForm = e.target.closest("[data-pdf-form]");
  if (pdfForm) {
    downloadFile(`/api/pdf/form/${encodeURIComponent(pdfForm.dataset.pdfForm)}?lang=${state.lang}`, {}, "samajh-checklist.pdf");
    return;
  }
  const pdfScheme = e.target.closest("[data-pdf-scheme]");
  if (pdfScheme) {
    downloadFile(`/api/pdf/scheme/${encodeURIComponent(pdfScheme.dataset.pdfScheme)}?lang=${state.lang}`, {}, "samajh-scheme.pdf");
    return;
  }
  const dlPdf = e.target.closest("[data-dl-pdf]");
  if (dlPdf) {
    downloadFile(`${dlPdf.dataset.dlPdf}?lang=${state.lang}`, {}, "samajh.pdf");
    return;
  }
  const openSarthi = e.target.closest("[data-open-sarthi-url]");
  if (openSarthi) {
    selectTab("sarthi");
    openUrlInBrowser(openSarthi.dataset.openSarthiUrl);
    return;
  }
  const trackForm = e.target.closest("[data-track-form]");
  if (trackForm) {
    selectTab("dashboard");
    $("app-form").hidden = false;
    $("app-form-select").value = trackForm.dataset.trackForm;
    return;
  }
  const matchF = e.target.closest("[data-match-form]");
  if (matchF) {
    selectTab("vault");
    $("match-target").value = `form:${matchF.dataset.matchForm}`;
    runMatcher(`form:${matchF.dataset.matchForm}`);
    return;
  }
  const matchS = e.target.closest("[data-match-scheme]");
  if (matchS) {
    selectTab("vault");
    $("match-target").value = `scheme:${matchS.dataset.matchScheme}`;
    runMatcher(`scheme:${matchS.dataset.matchScheme}`);
    return;
  }
});

/* ============================== comfort & languages ============================== */

function applyComfort() {
  document.documentElement.style.fontSize = state.comfort.size + "%";
  document.body.classList.toggle("high-contrast", state.comfort.contrast);
  document.body.classList.toggle("easy-reading", state.comfort.spacing);
  $("comfort-size").value = state.comfort.size;
  $("comfort-contrast").checked = state.comfort.contrast;
  $("comfort-spacing").checked = state.comfort.spacing;
  $("comfort-autospeak").checked = state.comfort.autospeak;
}

$("comfort-btn")?.addEventListener("click", () => openOverlay("comfort-overlay"));
$("comfort-close")?.addEventListener("click", () => closeOverlay("comfort-overlay"));
$("comfort-size")?.addEventListener("input", (e) => { state.comfort.size = Number(e.target.value); localStorage.setItem("samajh_size", state.comfort.size); applyComfort(); });
$("comfort-contrast")?.addEventListener("change", (e) => { state.comfort.contrast = e.target.checked; localStorage.setItem("samajh_contrast", state.comfort.contrast ? "1" : "0"); applyComfort(); });
$("comfort-spacing")?.addEventListener("change", (e) => { state.comfort.spacing = e.target.checked; localStorage.setItem("samajh_spacing", state.comfort.spacing ? "1" : "0"); applyComfort(); });
$("comfort-autospeak")?.addEventListener("change", (e) => { state.comfort.autospeak = e.target.checked; localStorage.setItem("samajh_autospeak", state.comfort.autospeak ? "1" : "0"); });

function populateSelects() {
  const langSel = $("lang-select");
  if (langSel) {
    langSel.innerHTML = Object.entries(state.langs)
      .map(([code, name]) => `<option value="${esc(code)}" ${code === state.lang ? "selected" : ""}>${esc(name)}</option>`)
      .join("");
    langSel.onchange = () => {
      state.lang = langSel.value;
      localStorage.setItem("samajh_lang", state.lang);
      applyI18n();
    };
  }
  ["reg-role", "pf-role", "role-select"].forEach((id) => {
    const el = $(id);
    if (!el) return;
    const prev = el.value;
    el.innerHTML = Object.entries(state.roles).map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join("");
    if (prev) el.value = prev;
  });
  const exRole = $("explore-role");
  if (exRole) {
    exRole.innerHTML = '<option value="">All citizens</option>' +
      Object.entries(state.roles).map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join("");
  }
}

async function loadCatalogs() {
  try {
    const [fData, sData, pData] = await Promise.all([
      api("/api/forms"),
      api("/api/schemes"),
      api("/api/privacy"),
    ]);
    state.formsList = fData.forms || [];
    state.schemesList = sData.schemes || [];

    const appSel = $("app-form-select");
    if (appSel) {
      appSel.innerHTML = `<option value="">${esc(t("track.custom"))}</option>` +
        state.formsList.map((f) => `<option value="${esc(f.id)}">${esc(f.name)}</option>`).join("");
    }
    const matchSel = $("match-target");
    if (matchSel) {
      matchSel.innerHTML =
        `<optgroup label="Forms">` + state.formsList.map((f) => `<option value="form:${esc(f.id)}">${esc(f.name)}</option>`).join("") + `</optgroup>` +
        `<optgroup label="Schemes">` + state.schemesList.map((s) => `<option value="scheme:${esc(s.id)}">${esc(s.name)}</option>`).join("") + `</optgroup>`;
    }
    if ($("privacy-list") && pData.notes) {
      $("privacy-list").innerHTML = pData.notes.map((n) => `<li>${esc(n)}</li>`).join("");
    }
    refreshSarthiCatalogLinks();
  } catch { /* ignore */ }
}

/* ============================== boot ============================== */

async function boot() {
  applyComfort();
  initAdminUI();
  initZkVault({
    api,
    toast,
    openAuth,
    getUser: () => state.user,
    onZkDocsChanged: (zkCount, zkExpiring) => {
      const legacyCount = state.vaultDocs.length;
      const legacyExp = state.vaultDocs.filter((d) => d.expiry_status === "expired" || d.expiry_status === "expiring_soon").length;
      if ($("kpi-docs")) $("kpi-docs").textContent = String(legacyCount + zkCount);
      if ($("kpi-expiring")) $("kpi-expiring").textContent = String(legacyExp + zkExpiring);
    },
  });
  initSarthi({
    getLang: () => state.lang,
    getUser: () => state.user,
    toast,
    speak,
    openAuth,
    getVaultDocs: () => state.vaultDocs,
    getCatalogItems: () => [...(state.schemesList || []), ...(state.formsList || [])],
    openExplore: () => selectTab("explore"),
    openDashboard: () => selectTab("dashboard"),
  });

  // Fire health, catalogs, and single shared /api/auth/me in parallel (eliminates boot waterfall!).
  const healthPromise = api("/api/health").then((health) => {
    if (health.langs) state.langs = health.langs;
    if (health.roles) state.roles = health.roles;
    if (health.retention_days) state.retentionDays = health.retention_days;
    if ($("footer-model")) {
      $("footer-model").textContent = health.ai_configured
        ? `AI ready (${health.model})`
        : "AI offline — add API key in Admin console";
    }
    populateSelects();
    applyI18n();
  }).catch(() => {
    populateSelects();
    applyI18n();
  });

  await Promise.all([healthPromise, loadCatalogs(), loadMe()]);

  // Register PWA service worker safely
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
}

boot();
