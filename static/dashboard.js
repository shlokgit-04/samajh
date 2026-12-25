/* Samajh — My Docs and Explore modules
   Personal modules only
   call protected endpoints while signed in, every response is bound to the
   current auth generation, and logout / account switch / deletion clears the
   rendered data immediately. No personal dashboard data is written to
   localStorage, BroadcastChannel or any other storage. */

(() => {
  const $ = (id) => document.getElementById(id);
  const t = (key) => (typeof window.SAMAJH_T === "function" ? window.SAMAJH_T(key) : key);
  const tf = (key, vars) => String(t(key)).replace(/\{([a-zA-Z0-9_]+)\}/g, (m, name) =>
    Object.prototype.hasOwnProperty.call(vars || {}, name) ? String(vars[name]) : m);
  const esc = (value) => (typeof window.SAMAJH_ESC === "function"
    ? window.SAMAJH_ESC(value)
    : String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])));
  const api = (path, options) => window.SAMAJH_API(path, options || {});
  const fmtDate = (iso) => {
    if (typeof window.SAMAJH_FMT_DATE === "function") return window.SAMAJH_FMT_DATE(iso);
    if (!iso) return "—";
    try {
      return new Date(String(iso).length <= 10 ? iso + "T00:00:00" : iso)
        .toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
    } catch { return String(iso); }
  };
  const fmtBytes = (n) => {
    if (typeof window.SAMAJH_FMT_BYTES === "function") return window.SAMAJH_FMT_BYTES(n);
    if (!n) return "0 KB";
    return n > 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + " MB" : Math.round(n / 1024) + " KB";
  };
  const clip = (value, n = 160) => {
    const s = String(value ?? "");
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
  };
  const langName = () => {
    const code = typeof window.SAMAJH_GET_LANG === "function" ? window.SAMAJH_GET_LANG() : "en";
    const langs = typeof window.SAMAJH_LANGS === "function" ? window.SAMAJH_LANGS() : null;
    return (langs && langs[code]) || ({ en: "English", hi: "हिंदी", mr: "मराठी" }[code]) || code;
  };
  const safeUrl = (url) => {
    const s = String(url || "").trim();
    return /^https?:\/\//i.test(s) ? s : "";
  };

  const state = {
    user: null,
    generation: 0,
    controllers: new Set(),
    data: {
      alerts: null,
      applications: null,
      scans: null,
      activity: null,
      recommendations: null,
      centres: null,
    },
    errors: {},
    summary: {
      sarthi: null,
      autofill: null,
    },
    token: null,
    authRecoveryGeneration: -1,
  };

  const panel = () => $("panel-work");
  const isExploreActive = () => !$("panel-explore").hidden;
  const moduleState = (id) => {
    const el = $(id);
    return el ? (el.dataset.state || "") : "";
  };
  const currentUserId = () => {
    if (!state.user || state.user.id === undefined || state.user.id === null) return null;
    return String(state.user.id);
  };
  const isPanelActive = () => Boolean(panel() && !panel().hidden);
  const sarthiSummary = () => state.summary.sarthi || window.SAMAJH_WORK_SUMMARY || null;
  const autofillSummary = () => {
    if (typeof window.SAMAJH_GET_AUTOFILL_SUMMARY === "function") {
      try { return window.SAMAJH_GET_AUTOFILL_SUMMARY() || state.summary.autofill; } catch { /* ignore */ }
    }
    return state.summary.autofill || null;
  };

  /* ---------- request lifecycle ---------- */

  function abortAll() {
    state.controllers.forEach((ctrl) => {
      try { ctrl.abort(); } catch { /* ignore */ }
    });
    state.controllers.clear();
  }

  function makeController() {
    if (typeof AbortController !== "function") return null;
    const ctrl = new AbortController();
    state.controllers.add(ctrl);
    return ctrl;
  }

  function release(ctrl) {
    if (ctrl) state.controllers.delete(ctrl);
  }

  function nextToken() {
    return { generation: ++state.generation, userId: currentUserId() };
  }

  function tokenCurrent(token, requireUser = true) {
    if (!token || token.generation !== state.generation) return false;
    if (requireUser && token.userId === null) return false;
    return token.userId === currentUserId();
  }

  function isAbort(err) {
    return Boolean(err && (err.name === "AbortError" || err.code === 20));
  }

  function noteAuthError(err) {
    const status = err && err.status;
    if (status !== 401 && status !== 403) return;
    const generation = state.generation;
    if (state.authRecoveryGeneration === generation) return;
    state.authRecoveryGeneration = generation;
    const sync = window.SAMAJH_AUTH_SYNC;
    if (sync && typeof sync.revalidate === "function") {
      sync.revalidate().catch(() => {});
    }
  }

  /* ---------- small render helpers ---------- */

  function setBody(id, html, kind) {
    const el = $(id);
    if (!el) return;
    el.innerHTML = html;
    el.dataset.state = kind || "";
  }

  function setCount(id, count) {
    const el = $(id);
    if (!el) return;
    if (count === null || count === undefined || count <= 0) {
      el.hidden = true;
      el.textContent = "";
      return;
    }
    el.hidden = false;
    el.textContent = String(count);
  }

  function loadingHTML(key) {
    return `<div class="dash-state dash-state-loading" role="status"><span class="dash-state-rule" aria-hidden="true"></span><p>${esc(t(key || "dash.loading"))}</p></div>`;
  }

  function errorHTML(moduleName, err) {
    const reason = err && err.message ? err.message : t("dash.error");
    return `<div class="dash-state dash-state-error">
      <p class="dash-state-title">${esc(t("dash.error"))}</p>
      <p>${esc(clip(reason, 180))}</p>
      <button class="dash-link" type="button" data-dash-retry="${esc(moduleName)}">${esc(t("dash.retry"))}</button>
    </div>`;
  }

  function gateHTML(messageKey) {
    return `<div class="dash-state dash-state-gate">
      <p>${esc(t(messageKey))}</p>
      <button class="dash-link" type="button" data-dash-signin>${esc(t("dash.gate.signin"))}</button>
    </div>`;
  }

  function emptyHTML(titleKey, noteKey, tab, ctaKey) {
    return `<div class="dash-state dash-state-empty">
      <p class="dash-state-title">${esc(t(titleKey))}</p>
      <p>${esc(t(noteKey))}</p>
      ${tab && ctaKey ? `<button class="dash-link" type="button" data-dash-tab="${esc(tab)}">${esc(t(ctaKey))}</button>` : ""}
    </div>`;
  }

  function statusLabel(status) {
    const key = "status." + String(status || "");
    const label = t(key);
    return label === key ? String(status || "") : label;
  }

  function daysLabel(days) {
    if (days === undefined || days === null) return "";
    if (days < 0) return `${Math.abs(days)} ${t("days.past")}`;
    if (days === 0) return t("days.today");
    return `${days} ${t("days.left")}`;
  }

  function dateValue(value) {
    if (!value) return 0;
    const s = String(value);
    const ms = Date.parse(s.length <= 10 ? s + "T00:00:00" : s);
    return Number.isFinite(ms) ? ms : 0;
  }

  /* ---------- work overview, pending work and drafts ---------- */

  function setStat(id, value) {
    const el = $(id);
    if (!el) return;
    el.textContent = value === null || value === undefined ? "—" : String(value);
  }

  function renderOverview() {
    const signedIn = Boolean(state.user);
    const appsData = state.data.applications;
    const scansData = state.data.scans;
    const alertsData = state.data.alerts;
    const apps = appsData && Array.isArray(appsData.applications) ? appsData.applications : null;
    const scans = scansData && Array.isArray(scansData.scans) ? scansData.scans : null;
    const alerts = alertsData && Array.isArray(alertsData.alerts) ? alertsData.alerts : null;
    const sarthi = sarthiSummary() || {};
    setStat("work-stat-apps", apps ? apps.length : (signedIn ? "—" : 0));
    setStat("work-stat-docs", scans ? scans.length : (signedIn ? "—" : 0));
    setStat("work-stat-alerts", alerts ? alerts.filter((a) => !a.read).length : (signedIn ? "—" : 0));
    setStat("work-stat-drafts", sarthi.sample ? 0 : Number(sarthi.drafts) || 0);
    setStat("work-stat-approvals", sarthi.sample ? 0 : Number(sarthi.pendingApprovals) || 0);
    setStat("work-stat-scholarships", apps ? apps.filter(isScholarship).length : (signedIn ? "—" : 0));
  }

  function pendingItems() {
    const items = [];
    const summary = sarthiSummary();
    const sarthi = summary && !summary.sample ? summary : {};
    const approvals = Number(sarthi.pendingApprovals) || 0;
    if (approvals > 0) {
      items.push({
        kind: "sarthi",
        text: tf("work.sarthi.approvals", { n: approvals }),
        action: "dash",
        cta: t("work.pending.open"),
      });
    }
    if (sarthi.missingInformation > 0) {
      items.push({ kind: "sarthi", text: t("sarthi.missing.title"), action: "dash", cta: t("work.pending.open") });
    }
    if (sarthi.pending) {
      items.push({
        kind: "sarthi",
        text: t("work.sarthi.pending"),
        action: "dash",
        cta: t("work.pending.open"),
      });
    }
    if (sarthi.task && sarthi.task.taskId && !["completed", "submitted", "rejected", "failed", "cancelled"].includes(sarthi.task.status)) {
      const statusKey = "sarthi.activity." + String(sarthi.task.status || "pending");
      let status = t(statusKey);
      if (!status || status === statusKey) status = t("sarthi.activity.pending");
      items.push({
        kind: "sarthi",
        text: tf("work.sarthi.task", { status }),
        action: "dash",
        cta: t("work.pending.open"),
      });
    }
    if (sarthi.hasError) {
      items.push({
        kind: "sarthi",
        text: t("work.sarthi.error"),
        action: "dash",
        cta: t("work.pending.open"),
      });
    }
    const alerts = state.data.alerts && Array.isArray(state.data.alerts.alerts)
      ? state.data.alerts.alerts.filter((a) => !a.read)
      : [];
    if (alerts.length) {
      items.push({
        kind: "alerts",
        text: tf("work.pending.reminders", { n: alerts.length }),
        action: "alerts",
        cta: t("dash.alerts.open"),
      });
    }
    const apps = state.data.applications && Array.isArray(state.data.applications.applications)
      ? state.data.applications.applications.filter((app) => String(app.status || "") === "action_needed")
      : [];
    apps.forEach((app) => {
      items.push({
        kind: "application",
        text: clip(app.form_name || "", 120) + " · " + statusLabel(app.status),
        action: "track",
        cta: t("dash.paperwork.open"),
      });
    });
    return items;
  }

  function renderPending() {
    const body = $("work-pending-body");
    if (!body) return;
    const items = pendingItems();
    setCount("work-pending-count", items.length);
    if (!items.length) {
      if (!state.user) {
        setBody("work-pending-body", gateHTML("work.pending.signin"), "gate");
        return;
      }
      const alertsPending = !state.data.alerts && !state.errors.alerts;
      const appsPending = !state.data.applications && !state.errors.paperwork;
      if (moduleState("work-pending-body") === "loading" && (alertsPending || appsPending)) return;
      if (state.errors.alerts || state.errors.paperwork) {
        setBody("work-pending-body", errorHTML("pending"), "error");
        return;
      }
      setBody(
        "work-pending-body",
        emptyHTML("work.pending.empty", "work.pending.emptyNote", "dash", "home.ctaOpen"),
        "empty",
      );
      return;
    }
    const html = `<ul class="work-pending-list">${items.map((item) => {
      const actionAttr = item.action === "alerts"
        ? "data-dash-open-alerts"
        : `data-dash-tab="${esc(item.action)}"`;
      return `<li class="work-pending-item is-${esc(item.kind)}">
        <span class="work-pending-dot" aria-hidden="true"></span>
        <p>${esc(item.text)}</p>
        <button class="dash-link" type="button" ${actionAttr}>${esc(item.cta)}</button>
      </li>`;
    }).join("")}</ul>`;
    setBody("work-pending-body", html, "ready");
  }

  function renderDrafts() {
    const body = $("work-drafts-body");
    if (!body) return;
    const sarthi = sarthiSummary() || {};
    const draftCount = Number(sarthi.drafts) || 0;
    const af = autofillSummary() || {};
    const signedIn = Boolean(state.user);
    const sessionText = draftCount > 0
      ? tf("work.sarthi.drafts", { n: draftCount })
      : t("work.drafts.noDrafts");
    const profileText = !signedIn
      ? t("work.drafts.signin")
      : (af.hasProfile ? t("work.drafts.hasProfile") : t("work.drafts.noProfile"));
    const meta = [];
    if (signedIn) {
      meta.push(t(af.unlocked ? "work.drafts.unlocked" : "work.drafts.locked"));
      meta.push(tf("work.drafts.templates", { n: Number(af.templateCount) || 0 }));
    }
    const prepared = signedIn && af.prepared;
    const html = `<div class="work-draft-grid">
      <article class="work-draft-card">
        <p class="work-draft-badge is-session">${esc(t(sarthi.sample ? "sarthi.chat.sample" : "work.drafts.sessionBadge"))}</p>
        <h3>${esc(t("work.drafts.sessionTitle"))}</h3>
        <p>${esc(sessionText)}</p>
      </article>
      <article class="work-draft-card">
        <p class="work-draft-badge is-persisted">${esc(t("work.drafts.persistedBadge"))}</p>
        <h3>${esc(t("work.drafts.persistedTitle"))}</h3>
        <p>${esc(profileText)}</p>
        ${meta.length ? `<p class="work-draft-meta">${esc(meta.join(" · "))}</p>` : ""}
      </article>
      ${prepared ? `<article class="work-draft-card">
        <p class="work-draft-badge is-session">${esc(t("work.drafts.sessionBadge"))}</p>
        <h3>${esc(prepared.name)}</h3>
        ${prepared.missing ? `<p>${esc(tf("af.missingMany", { n: prepared.missing }))}</p>` : ""}
        <button class="dash-link" type="button" data-dash-tab="autofill">${esc(t("dash.action.autofill.title"))}</button>
      </article>` : ""}
    </div>`;
    setBody("work-drafts-body", html, "ready");
  }

  /* ---------- hero ---------- */

  function updateHero() {
    const user = state.user;
    const name = user && user.name ? String(user.name).trim() : "";
    const greeting = $("dash-greeting");
    if (greeting) {
      greeting.textContent = t(name ? "dash.greetNamed" : "dash.greetGuest").replace("{name}", name || "");
    }
    const lede = $("dash-lede");
    if (lede) {
      lede.textContent = user
        ? t("dash.ledeSignedIn").replace("{name}", name || (user.email || ""))
        : t("dash.ledeGuest");
    }
    const account = $("dash-meta-account");
    if (account) {
      account.textContent = user
        ? (name || user.email || t("dash.account.signedIn"))
        : t("dash.account.guest");
    }
    const lang = $("dash-meta-lang");
    if (lang) lang.textContent = langName();
    const passName = $("dash-pass-name");
    if (passName) passName.textContent = user && name ? name : t("dash.pass.guest");
  }

  function setDocsRetention(text) {
    const el = $("dash-docs-retention");
    if (el) el.textContent = text;
  }

  /* ---------- signed-out / cleared states ---------- */

  function renderSignedOut() {
    state.data.alerts = null;
    state.data.applications = null;
    state.data.scans = null;
    state.data.activity = null;
    state.data.recommendations = null;
    state.errors = {};
    setCount("dash-alerts-count", null);
    setCount("dash-paperwork-count", null);
    setCount("dash-docs-count", null);
    setCount("dash-reco-count", null);
    setBody("dash-alerts-body", gateHTML("dash.alerts.gate"), "gate");
    setBody("dash-paperwork-body", gateHTML("dash.paperwork.gate"), "gate");
    setBody("docs-scholarships-body", gateHTML("dash.paperwork.gate"), "gate");
    setBody("dash-docs-body", gateHTML("dash.docs.gate"), "gate");
    setBody("dash-activity-body", gateHTML("dash.activity.gate"), "gate");
    setBody("dash-reco-body", gateHTML("dash.reco.gate"), "gate");
    setDocsRetention(t("dash.docs.retentionGeneric"));
    renderOverview();
    renderPending();
    renderDrafts();
  }

  function showPersonalLoading() {
    state.errors = {};
    setBody("dash-alerts-body", loadingHTML("dash.loading.alerts"), "loading");
    setBody("dash-paperwork-body", loadingHTML("dash.loading.paperwork"), "loading");
    setBody("docs-scholarships-body", loadingHTML("dash.loading.paperwork"), "loading");
    setBody("dash-docs-body", loadingHTML("dash.loading.docs"), "loading");
    setBody("dash-activity-body", loadingHTML("dash.loading.activity"), "loading");
    setBody("dash-reco-body", loadingHTML("dash.loading.reco"), "loading");
    setCount("dash-alerts-count", null);
    setCount("dash-paperwork-count", null);
    setCount("dash-docs-count", null);
    setCount("dash-reco-count", null);
    setBody("work-pending-body", loadingHTML("dash.loading"), "loading");
    setCount("work-pending-count", null);
    renderOverview();
    renderDrafts();
  }

  /* ---------- alerts ---------- */

  function alertWhen(a) {
    if (a.days_left !== undefined && a.days_left !== null) return daysLabel(a.days_left);
    if (a.due_date) return fmtDate(a.due_date);
    return "";
  }

  function alertItem(sourceAlert) {
    const a = typeof window.SAMAJH_LOCALIZE_ALERT === "function"
      ? window.SAMAJH_LOCALIZE_ALERT(sourceAlert)
      : sourceAlert;
    const manual = a.source === "manual";
    const warning = a.kind === "warning";
    const read = Boolean(a.read);
    const when = alertWhen(a);
    return `<li class="dash-alert-item ${warning ? "is-warning" : ""} ${read ? "is-read" : ""}">
      <p class="dash-alert-title">${esc(clip(a.title, 160))}</p>
      ${a.body ? `<p class="dash-alert-body">${esc(clip(a.body, 260))}</p>` : ""}
      ${when ? `<p class="dash-alert-when">${esc(when)}</p>` : ""}
      ${manual ? `<div class="dash-alert-actions">
        ${!read ? `<button class="dash-link" type="button" data-dash-alert-done="${esc(a.alert_id)}">${esc(t("alerts.dismiss"))}</button>` : ""}
        <button class="dash-link" type="button" data-dash-alert-del="${esc(a.alert_id)}">${esc(t("alerts.delete"))}</button>
      </div>` : ""}
    </li>`;
  }

  function renderAlerts(data) {
    const alerts = (data && data.alerts) || [];
    const active = alerts.filter((a) => !a.read).length;
    setCount("dash-alerts-count", active);
    if (!alerts.length) {
      setBody(
        "dash-alerts-body",
        emptyHTML("dash.alerts.empty", "dash.alerts.emptyNote", "track", "dash.paperwork.open"),
        "empty",
      );
      renderOverview();
      renderPending();
      return;
    }
    const shown = alerts.slice(0, 4);
    const more = alerts.length - shown.length;
    const html = `<ul class="dash-alert-list">${shown.map(alertItem).join("")}</ul>` +
      (more > 0 ? `<p class="dash-more">${esc(t("dash.alerts.more").replace("{n}", String(more)))}</p>` : "");
    setBody("dash-alerts-body", html, "ready");
    renderOverview();
    renderPending();
  }

  async function loadAlerts(token) {
    delete state.errors.alerts;
    setBody("dash-alerts-body", loadingHTML("dash.loading.alerts"), "loading");
    setCount("dash-alerts-count", null);
    const ctrl = makeController();
    try {
      const data = await api("/api/alerts", { signal: ctrl ? ctrl.signal : undefined });
      if (!tokenCurrent(token)) return;
      state.data.alerts = data;
      renderAlerts(data);
    } catch (err) {
      if (!tokenCurrent(token) || isAbort(err)) return;
      state.data.alerts = null;
      state.errors.alerts = err;
      noteAuthError(err);
      setBody("dash-alerts-body", errorHTML("alerts", err), "error");
      renderOverview();
      renderPending();
    } finally {
      release(ctrl);
    }
  }

  /* ---------- paperwork ---------- */

  function isScholarship(app) {
    return /scholarship|\bnsp\b|छात्रवृत्ति|शिष्यवृत्ती|உதவித்தொகை|ఉపకార వేతన|বৃত্তি|શિષ્યવૃત્તિ|ವಿದ್ಯಾರ್ಥಿವೇತನ|സ്കോളർഷിപ്പ്|ਵਜ਼ੀਫ਼ਾ/i
      .test(`${app.form_id || ""} ${app.form_name || ""}`);
  }

  function isNationalScholarshipPortal(app) {
    return app.form_id === "nsp-scholarships" || /\bnational scholarship portal\b|\bnsp\b/i.test(app.form_name || "");
  }

  let nationalScholarship;
  let scholarshipRequest;
  let formsById;
  let formsRequest;

  function renderScholarships(apps) {
    const scholarships = apps.filter(isScholarship);
    if (scholarships.some(isNationalScholarshipPortal) && !nationalScholarship && !scholarshipRequest) {
      scholarshipRequest = api("/api/schemes/nsp-scholarships").then((scheme) => {
        nationalScholarship = scheme;
        if (state.user && state.data.applications) renderScholarships(state.data.applications.applications);
      }).catch(() => {
        // The tracker remains usable; the public directory link is still available.
      }).finally(() => { scholarshipRequest = null; });
    }
    setBody("docs-scholarships-body", scholarships.length
      ? `<ul class="dash-app-list">${scholarships.map((app) => appItem(app, true)).join("")}</ul>`
      : emptyHTML("docs.noScholarships", "docs.scholarshipNote", "track", "dash.paperwork.add"),
    scholarships.length ? "ready" : "empty");
  }

  function appItem(app, scholarship = false) {
    const status = statusLabel(app.status) || app.status_label || app.status;
    const when = app.target_date ? fmtDate(app.target_date) : "";
    const due = daysLabel(app.days_left);
    const events = (app.events || []).length;
    const guide = (isNationalScholarshipPortal(app) ? nationalScholarship : null) || formsById?.get(app.form_id);
    const requirements = guide?.documents;
    const official = safeUrl(guide?.official_url);
    return `<li class="dash-app-item">
      <div class="dash-app-top">
        <p class="dash-app-name">${esc(clip(app.form_name, 120))}</p>
        <span class="dash-status">${esc(status)}</span>
      </div>
      <p class="dash-app-meta">
        ${app.office ? `<span>${esc(clip(app.office, 90))}</span>` : ""}
        ${app.reference_no ? `<span>${esc(clip(app.reference_no, 70))}</span>` : ""}
        ${app.target_date ? `<span>${esc(when)}${due ? " · " + esc(due) : ""}</span>` : ""}
      </p>
      ${app.updated_at ? `<p class="dash-app-events">${esc(tf("docs.updated", { date: fmtDate(app.updated_at) }))}</p>` : ""}
      ${events ? `<p class="dash-app-events">${esc(t("dash.paperwork.events").replace("{n}", String(events)))}</p>` : ""}
      ${requirements?.length ? `<details>
        <summary>${esc(t("sheet.compulsory"))} · ${esc(t("dash.reco.verify"))}</summary>
        <ul class="work-scholarship-list">${requirements.map((item) => `<li>${esc(item)}</li>`).join("")}</ul>
      </details>` : ""}
      ${official ? `<a class="dash-link" href="${esc(official)}" target="_blank" rel="noopener noreferrer">${esc(t("foryou.official"))}</a>` : ""}
      ${scholarship ? `<a class="dash-link" href="#explore" data-explore-category="education">${esc(t("docs.findScholarships"))}</a>` : ""}
    </li>`;
  }

  function renderPaperwork(data) {
    delete state.errors.paperwork;
    const apps = (data && data.applications) || [];
    if (apps.some(app => app.form_id) && !formsById && !formsRequest) {
      formsRequest = window.SAMAJH_GET_FORMS().then((forms) => {
        formsById = new Map(forms.map(form => [form.id, form]));
        if (state.data.applications) renderPaperwork(state.data.applications);
      }).catch(() => {
        // The tracker is available even if the public form directory is down.
      }).finally(() => { formsRequest = null; });
    }
    renderScholarships(apps);
    setCount("dash-paperwork-count", apps.length);
    if (!apps.length) {
      setBody(
        "dash-paperwork-body",
        emptyHTML("dash.paperwork.empty", "dash.paperwork.emptyNote", "track", "dash.paperwork.add"),
        "empty",
      );
      renderOverview();
      renderPending();
      return;
    }
    const html = `<ul class="dash-app-list">${apps.map((app) => appItem(app)).join("")}</ul>`;
    setBody("dash-paperwork-body", html, "ready");
    renderOverview();
    renderPending();
  }

  /* ---------- saved documents ---------- */

  function docItem(scan) {
    const label = scan.label || t("dash.docs.untitled");
    const meta = [fmtDate(scan.created_at), fmtBytes(scan.size), scan.doc_type].filter(Boolean).join(" · ");
    const read = Boolean(scan.has_analysis);
    const id = esc(scan.id);
    return `<li class="dash-doc-item">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6"/></svg>
      <details>
        <summary class="dash-doc-label">${esc(clip(label, 90))}</summary>
        <p class="dash-doc-meta">${esc(meta)}</p>
        <span class="dash-doc-badge ${read ? "" : "is-unread"}">${esc(t(read ? "dash.docs.read" : "dash.docs.unread"))}</span>
        ${scan.summary ? `<p class="dash-doc-meta">${esc(clip(scan.summary, 300))}</p>` : ""}
        <div class="dash-module-foot">
          <button class="dash-link" type="button" data-scan-view="${id}">${esc(t("btn.view"))}</button>
          <button class="dash-link" type="button" data-scan-analyze="${id}">${esc(t("btn.reread"))}</button>
          <button class="dash-link" type="button" data-scan-download="${id}">${esc(t("btn.download"))}</button>
          <button class="dash-link danger" type="button" data-scan-del="${id}">${esc(t("btn.delete"))}</button>
        </div>
      </details>
    </li>`;
  }

  function renderDocuments(data) {
    delete state.errors.documents;
    const scans = (data && data.scans) || [];
    const retention = (data && data.retention_days) || 30;
    setDocsRetention(t("dash.docs.retention").replace("{days}", String(retention)));
    setCount("dash-docs-count", scans.length);
    if (!scans.length) {
      setBody(
        "dash-docs-body",
        emptyHTML("dash.docs.empty", "dash.docs.emptyNote", "doc", "dash.docs.open"),
        "empty",
      );
      renderOverview();
      return;
    }
    const html = `<ul class="dash-doc-list">${scans.map(docItem).join("")}</ul>`;
    setBody("dash-docs-body", html, "ready");
    renderOverview();
  }

  /* ---------- recent activity ---------- */

  function activityItem(item) {
    return `<li class="dash-activity-item ${item.kind === "scan" ? "is-scan" : ""}">
      <span class="dash-activity-dot" aria-hidden="true"></span>
      <div>
        <p class="dash-activity-title">${esc(clip(item.title, 110))}</p>
        <p class="dash-activity-text">${esc(clip(item.text, 180))}</p>
      </div>
      <time class="dash-activity-time" datetime="${esc(item.at || "")}">${esc(fmtDate(item.at))}</time>
    </li>`;
  }

  function renderActivity(activity) {
    if (!activity) {
      setBody("dash-activity-body", loadingHTML("dash.loading.activity"), "loading");
      return;
    }
    const appsResult = activity.apps;
    const scansResult = activity.scans;
    const appsOk = appsResult && appsResult.status === "fulfilled";
    const scansOk = scansResult && scansResult.status === "fulfilled";
    if (!appsOk && !scansOk) {
      const reason = (appsResult && appsResult.reason) || (scansResult && scansResult.reason);
      state.errors.activity = reason;
      setBody("dash-activity-body", errorHTML("activity", reason), "error");
      return;
    }
    delete state.errors.activity;
    const items = [];
    if (appsOk) {
      for (const app of (appsResult.value.applications || [])) {
        for (const ev of (app.events || [])) {
          const noteText = typeof window.SAMAJH_LOCALIZE_NOTE === "function"
            ? window.SAMAJH_LOCALIZE_NOTE(ev.note)
            : ev.note;
          const note = noteText ? " · " + noteText : "";
          items.push({
            at: ev.at,
            kind: "application",
            title: app.form_name,
            text: statusLabel(ev.status) + note,
          });
        }
      }
    }
    if (scansOk) {
      for (const scan of (scansResult.value.scans || [])) {
        items.push({
          at: scan.created_at,
          kind: "scan",
          title: scan.label || t("dash.docs.untitled"),
          text: t("dash.activity.scanSaved"),
        });
      }
    }
    items.sort((a, b) => dateValue(b.at) - dateValue(a.at));
    if (!items.length) {
      setBody(
        "dash-activity-body",
        emptyHTML("dash.activity.empty", "dash.activity.emptyNote", "doc", "dash.docs.open"),
        "empty",
      );
      return;
    }
    const shown = items.slice(0, 5);
    const partial = (!appsOk || !scansOk)
      ? `<p class="dash-more">${esc(t("dash.activity.partial"))}</p>`
      : "";
    setBody(
      "dash-activity-body",
      `<ul class="dash-activity-list">${shown.map(activityItem).join("")}</ul>${partial}`,
      "ready",
    );
  }

  async function loadWork(token) {
    delete state.errors.paperwork;
    delete state.errors.documents;
    delete state.errors.activity;
    setBody("dash-paperwork-body", loadingHTML("dash.loading.paperwork"), "loading");
    setBody("docs-scholarships-body", loadingHTML("dash.loading.paperwork"), "loading");
    setBody("dash-docs-body", loadingHTML("dash.loading.docs"), "loading");
    setBody("dash-activity-body", loadingHTML("dash.loading.activity"), "loading");
    setCount("dash-paperwork-count", null);
    setCount("dash-docs-count", null);
    const ctrl = makeController();
    const signal = ctrl ? ctrl.signal : undefined;
    try {
      const results = await Promise.allSettled([
        api("/api/applications", { signal }),
        api("/api/scans", { signal }),
      ]);
      if (!tokenCurrent(token)) return;
      const apps = results[0];
      const scans = results[1];
      if (apps.status === "fulfilled") {
        state.data.applications = apps.value;
        renderPaperwork(apps.value);
      } else {
        state.data.applications = null;
        state.errors.paperwork = apps.reason;
        noteAuthError(apps.reason);
        setBody("dash-paperwork-body", errorHTML("paperwork", apps.reason), "error");
        setBody("docs-scholarships-body", errorHTML("paperwork", apps.reason), "error");
        setCount("dash-paperwork-count", null);
        renderOverview();
        renderPending();
      }
      if (scans.status === "fulfilled") {
        state.data.scans = scans.value;
        renderDocuments(scans.value);
      } else {
        state.data.scans = null;
        state.errors.documents = scans.reason;
        noteAuthError(scans.reason);
        setBody("dash-docs-body", errorHTML("documents", scans.reason), "error");
        setDocsRetention(t("dash.docs.retentionGeneric"));
        setCount("dash-docs-count", null);
        renderOverview();
      }
      state.data.activity = { apps, scans };
      renderActivity(state.data.activity);
    } catch (err) {
      if (!tokenCurrent(token) || isAbort(err)) return;
      state.errors.paperwork = err;
      state.errors.documents = err;
      state.errors.activity = err;
      noteAuthError(err);
      setBody("dash-paperwork-body", errorHTML("paperwork", err), "error");
      setBody("docs-scholarships-body", errorHTML("paperwork", err), "error");
      setBody("dash-docs-body", errorHTML("documents", err), "error");
      setBody("dash-activity-body", errorHTML("activity", err), "error");
      renderOverview();
      renderPending();
    } finally {
      release(ctrl);
    }
  }

  /* ---------- recommendations ---------- */

  function recoItem(scheme) {
    const url = safeUrl(scheme.official_url);
    return `<article class="dash-reco">
      <p class="dash-reco-kicker">${esc(t("dash.reco.local"))}</p>
      <h3>${esc(clip(scheme.name, 120))}</h3>
      <p>${esc(clip(scheme.summary, 180))}</p>
      <div class="dash-reco-foot">
        ${url ? `<a class="dash-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(t("foryou.official"))}</a>` : ""}
        <span class="dash-verify">${esc(t("dash.reco.verify"))}</span>
      </div>
    </article>`;
  }

  function renderRecommendations(data) {
    delete state.errors.recommendations;
    const mine = (data && data.for_you) || [];
    const also = (data && data.also_useful) || [];
    const shown = (mine.length ? mine : also).slice(0, 2);
    setCount("dash-reco-count", mine.length ? mine.length : shown.length);
    if (!shown.length) {
      setBody(
        "dash-reco-body",
        emptyHTML("dash.reco.empty", "dash.reco.emptyNote", "foryou", "dash.reco.open"),
        "empty",
      );
      return;
    }
    const role = (data && data.role_name) || t("dash.reco.kicker");
    const html = `<p class="dash-source">${esc(t("dash.reco.forRole").replace("{role}", role))}</p>
      <div class="dash-reco-list">${shown.map(recoItem).join("")}</div>`;
    setBody("dash-reco-body", html, "ready");
  }

  async function loadRecommendations(token) {
    delete state.errors.recommendations;
    setBody("dash-reco-body", loadingHTML("dash.loading.reco"), "loading");
    setCount("dash-reco-count", null);
    const role = (state.user && state.user.role) || "citizen";
    const ctrl = makeController();
    try {
      const data = await api(`/api/recommendations?role=${encodeURIComponent(role)}`, {
        signal: ctrl ? ctrl.signal : undefined,
      });
      if (!tokenCurrent(token)) return;
      state.data.recommendations = data;
      renderRecommendations(data);
    } catch (err) {
      if (!tokenCurrent(token) || isAbort(err)) return;
      state.data.recommendations = null;
      state.errors.recommendations = err;
      noteAuthError(err);
      setBody("dash-reco-body", errorHTML("recommendations", err), "error");
    } finally {
      release(ctrl);
    }
  }

  /* ---------- centre directory ---------- */

  function centreItem(c) {
    const maps = "https://www.google.com/maps/search/?api=1&query=" +
      encodeURIComponent(`${c.name} ${c.address} ${c.district || ""} ${c.state || ""}`);
    const address = [c.address, c.district, c.state].filter(Boolean).join(", ");
    return `<li class="dash-centre-item">
      <p class="dash-centre-type">${esc(clip(c.type, 60))}</p>
      <p class="dash-centre-name">${esc(clip(c.name, 120))}</p>
      <p class="dash-centre-addr">${esc(clip(address, 180))}</p>
      <a class="dash-link" href="${esc(maps)}" target="_blank" rel="noopener noreferrer">${esc(t("dash.centres.maps"))}</a>
    </li>`;
  }

  function renderCentres(data) {
    delete state.errors.centres;
    const centres = (data && data.centres) || [];
    const shown = centres.slice(0, 3);
    setCount("dash-centres-count", centres.length);
    if (!shown.length) {
      setBody(
        "dash-centres-body",
        emptyHTML("dash.centres.empty", "dash.centres.emptyNote", "centres", "dash.centres.open"),
        "empty",
      );
      return;
    }
    const html = `<p class="dash-source">${esc(t("dash.centres.sample"))}</p>
      <ul class="dash-centre-list">${shown.map(centreItem).join("")}</ul>`;
    setBody("dash-centres-body", html, "ready");
  }

  /* ---------- refresh and auth transitions ---------- */

  function refreshDashboard() {
    updateHero();
    abortAll();
    const token = nextToken();
    state.token = token;
    if (!state.user) {
      renderSignedOut();
      return;
    }
    if (isExploreActive()) {
      loadRecommendations(token);
      return;
    }
    state.data.alerts = null;
    state.data.applications = null;
    state.data.scans = null;
    state.data.activity = null;
    state.data.recommendations = null;
    state.errors = {};
    setBody("work-pending-body", loadingHTML("dash.loading"), "loading");
    setCount("work-pending-count", null);
    renderOverview();
    renderDrafts();
    loadAlerts(token);
    loadWork(token);
  }

  function retryModule(name) {
    if (name === "centres") {
      window.dispatchEvent(new CustomEvent("samajh:directory-retry"));
      return;
    }
    if (!state.user) {
      renderSignedOut();
      return;
    }
    const token = state.token;
    if (!token || !tokenCurrent(token)) {
      refreshDashboard();
      return;
    }
    if (name === "alerts") loadAlerts(token);
    else if (name === "pending") refreshDashboard();
    else if (name === "recommendations") loadRecommendations(token);
    else if (name === "paperwork" || name === "documents" || name === "activity") loadWork(token);
    else refreshDashboard();
  }

  function rerenderModules() {
    if (state.data.centres) renderCentres(state.data.centres);
    else if (state.errors.centres) setBody("dash-centres-body", errorHTML("centres"), "error");
    if (!state.user) {
      renderSignedOut();
      return;
    }
    const maybeError = (bodyId, name) => {
      if (moduleState(bodyId) === "error") {
        setBody(bodyId, errorHTML(name, state.errors[name]), "error");
      }
    };
    if (state.data.alerts) renderAlerts(state.data.alerts);
    else if (moduleState("dash-alerts-body") === "loading") setBody("dash-alerts-body", loadingHTML("dash.loading.alerts"), "loading");
    else maybeError("dash-alerts-body", "alerts");
    if (state.data.applications) renderPaperwork(state.data.applications);
    else if (moduleState("dash-paperwork-body") === "loading") setBody("dash-paperwork-body", loadingHTML("dash.loading.paperwork"), "loading");
    else maybeError("dash-paperwork-body", "paperwork");
    if (!state.data.applications) {
      if (state.errors.paperwork) setBody("docs-scholarships-body", errorHTML("paperwork"), "error");
      else setBody("docs-scholarships-body", loadingHTML("dash.loading.paperwork"), "loading");
    }
    if (state.data.scans) renderDocuments(state.data.scans);
    else if (moduleState("dash-docs-body") === "loading") setBody("dash-docs-body", loadingHTML("dash.loading.docs"), "loading");
    else maybeError("dash-docs-body", "documents");
    if (state.data.activity) renderActivity(state.data.activity);
    else if (moduleState("dash-activity-body") === "loading") setBody("dash-activity-body", loadingHTML("dash.loading.activity"), "loading");
    else maybeError("dash-activity-body", "activity");
    if (state.data.recommendations) renderRecommendations(state.data.recommendations);
    else if (moduleState("dash-reco-body") === "loading") setBody("dash-reco-body", loadingHTML("dash.loading.reco"), "loading");
    else maybeError("dash-reco-body", "recommendations");
    renderOverview();
    renderPending();
    renderDrafts();
  }

  function handleUser(user) {
    const previous = currentUserId();
    const previousRole = state.user?.role;
    state.user = user || null;
    const next = currentUserId();
    if (previous && previous === next && (!isExploreActive() || previousRole === user.role)) return;
    state.token = null;
    abortAll();
    state.generation += 1;
    if (previous !== next || !state.user) {
      if (!state.user) {
        renderSignedOut();
      } else {
        state.data.alerts = null;
        state.data.applications = null;
        state.data.scans = null;
        state.data.activity = null;
        state.data.recommendations = null;
        showPersonalLoading();
        setDocsRetention(t("dash.docs.retentionGeneric"));
      }
    }
    updateHero();
    if (isPanelActive() || isExploreActive()) {
      refreshDashboard();
    } else if (!state.user) {
      renderSignedOut();
    }
  }

  function handleInvalidation() {
    // Fail closed: clear personal dashboard content immediately and wait for
    // the next /api/auth/me result to repopulate it.
    abortAll();
    state.generation += 1;
    state.token = null;
    state.user = null;
    updateHero();
    renderSignedOut();
  }

  function handleAccountDeleted(event) {
    const detail = (event && event.detail) || {};
    const deletedId = detail.userId !== undefined && detail.userId !== null ? String(detail.userId) : null;
    const localId = currentUserId();
    if (deletedId !== null && localId !== null && deletedId !== localId) return;
    handleInvalidation();
  }

  function handleI18n() {
    updateHero();
    rerenderModules();
    renderDrafts();
    renderOverview();
    renderPending();
  }

  /* ---------- events ---------- */

  function openTab(tab) {
    if (!tab) return;
    if (typeof window.SAMAJH_OPEN_TAB === "function") {
      window.SAMAJH_OPEN_TAB(tab);
      return;
    }
    if (typeof window.SAMAJH_SELECT_TAB === "function") {
      window.SAMAJH_SELECT_TAB(tab, { userInitiated: true });
    }
  }

  async function actOnAlert(action, id, token) {
    if (!id) return;
    try {
      if (action === "done") {
        await api(`/api/alerts/${encodeURIComponent(id)}`, { method: "PATCH", body: { read: true } });
      } else {
        await api(`/api/alerts/${encodeURIComponent(id)}`, { method: "DELETE" });
      }
      if (!tokenCurrent(token)) return;
      if (typeof window.SAMAJH_REFRESH_ALERTS_BADGE === "function") {
        window.SAMAJH_REFRESH_ALERTS_BADGE();
      }
      refreshDashboard();
    } catch (err) {
      if (!tokenCurrent(token) || isAbort(err)) return;
      noteAuthError(err);
      if (typeof window.SAMAJH_TOAST === "function") {
        window.SAMAJH_TOAST(err && err.message ? err.message : t("err.generic"));
      }
    }
  }

  for (const dashRoot of [panel(), $("panel-explore")]) {
    dashRoot.addEventListener("click", (event) => {
      const target = event.target;
      if (!target || typeof target.closest !== "function") return;
      const jumpBtn = target.closest("[data-dash-jump]");
      if (jumpBtn) {
        const target = jumpBtn.dataset.dashJump.slice("work-".length);
        const section = target === "reminders" ? "pending" : target;
        document.querySelector(`[data-docs-nav="${section}"]`)?.click();
        return;
      }
      const tabBtn = target.closest("[data-dash-tab]");
      if (tabBtn) {
        openTab(tabBtn.dataset.dashTab);
        return;
      }
      if (target.closest("[data-dash-signin]")) {
        if (typeof window.SAMAJH_OPEN_AUTH === "function") window.SAMAJH_OPEN_AUTH("login");
        return;
      }
      if (target.closest("[data-dash-open-alerts]")) {
        if (typeof window.SAMAJH_OPEN_ALERTS === "function") window.SAMAJH_OPEN_ALERTS();
        return;
      }
      const retry = target.closest("[data-dash-retry]");
      if (retry) {
        retryModule(retry.dataset.dashRetry);
        return;
      }
      const done = target.closest("[data-dash-alert-done]");
      if (done) {
        const token = { generation: state.generation, userId: currentUserId() };
        actOnAlert("done", done.dataset.dashAlertDone, token);
        return;
      }
      const del = target.closest("[data-dash-alert-del]");
      if (del) {
        const token = { generation: state.generation, userId: currentUserId() };
        actOnAlert("delete", del.dataset.dashAlertDel, token);
      }
    });

  }
  $("dash-privacy-link").addEventListener("click", () => $("footer-privacy").click());

  window.addEventListener("samajh:sarthi-summary", (event) => {
    const detail = event.detail || null;
    state.summary.sarthi = detail;
    window.SAMAJH_WORK_SUMMARY = detail;
    renderOverview();
    renderPending();
    renderDrafts();
  });
  window.addEventListener("samajh:autofill-summary", (event) => {
    state.summary.autofill = event.detail || null;
    renderDrafts();
  });
  window.addEventListener("samajh:user", (event) => handleUser(event.detail || null));
  window.addEventListener("samajh:auth-invalidated", handleInvalidation);
  window.addEventListener("samajh:account-deleted", handleAccountDeleted);
  window.addEventListener("samajh:i18n", handleI18n);
  window.addEventListener("samajh:scans-updated", () => {
    if (isPanelActive() && tokenCurrent(state.token)) refreshDashboard();
  });
  window.addEventListener("samajh:alerts-updated", () => {
    if (isPanelActive() && tokenCurrent(state.token)) loadAlerts(state.token);
  });
  window.addEventListener("samajh:applications-updated", () => {
    if (isPanelActive() && tokenCurrent(state.token)) refreshDashboard();
  });
  window.addEventListener("samajh:directory-centres", (event) => {
    const { data, error } = event.detail;
    if (data) {
      state.data.centres = data;
      renderCentres(data);
    } else {
      state.errors.centres = error;
      setBody("dash-centres-body", errorHTML("centres"), "error");
    }
  });
  window.addEventListener("samajh:destination", (event) => {
    const view = event && event.detail ? event.detail.view : "";
    if (view === "docs" || view === "explore") {
      refreshDashboard();
      return;
    }
    if (state.token) {
      abortAll();
      state.token = null;
    }
  });

  /* ---------- boot ---------- */

  state.user = window.SAMAJH_USER || null;
  state.summary.sarthi = window.SAMAJH_WORK_SUMMARY || null;
  if (typeof window.SAMAJH_GET_AUTOFILL_SUMMARY === "function") {
    try { state.summary.autofill = window.SAMAJH_GET_AUTOFILL_SUMMARY(); } catch { /* ignore */ }
  }
  updateHero();
  if (!state.user) {
    renderSignedOut();
  } else {
    showPersonalLoading();
    setDocsRetention(t("dash.docs.retentionGeneric"));
  }
  if (isPanelActive()) refreshDashboard();
})();
