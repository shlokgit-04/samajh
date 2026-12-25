/* Samajh homepage: editorial view switching, scroll story, reveals and
   profile destination. CSP-safe: no inline handlers, no external dependencies. */

const home = document.getElementById("home");
const pages = Array.from(document.querySelectorAll("#app-shell > [data-page]"));
const header = document.getElementById("site-header");
const skipLink = document.getElementById("skip-link");
const primaryButtons = Array.from(document.querySelectorAll("[data-primary]"));
const workBody = document.getElementById("work-sarthi-body");
const headerProgress = header.querySelector(".masthead-progress");

function t(key) {
  return typeof window.SAMAJH_T === "function" ? window.SAMAJH_T(key) : key;
}

function tf(key, vars) {
  return String(t(key)).replace(/\{([a-zA-Z0-9_]+)\}/g, (m, name) =>
    Object.prototype.hasOwnProperty.call(vars || {}, name) ? String(vars[name]) : m);
}

const pageHashes = { home: "", explore: "#explore", sarthi: "#app", docs: "#docs", profile: "#profile" };
const sectionLinks = Array.from(document.querySelectorAll("[data-docs-nav]"));
const docsSections = Array.from(document.querySelectorAll("[data-docs-section]"));
const tabPanels = new Map(Array.from(document.querySelectorAll("#sarthi-page > .panel"),
  (panel) => [panel.id.slice("panel-".length), panel]));
const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
const pinQuery = window.matchMedia("(min-width: 900px) and (min-height: 580px) and (prefers-reduced-motion: no-preference)");

/* ============================== header ============================== */

function updateHeaderHeight() {
  if (!header) return;
  const h = Math.ceil(header.getBoundingClientRect().height || header.offsetHeight || 0);
  if (h > 0) document.documentElement.style.setProperty("--header-h", h + "px");
}

function scrollToInstant(top) {
  window.scrollTo({ top, behavior: "instant" });
}

window.addEventListener("samajh:user", (event) => {
  syncProfile(event.detail || null);
});
window.addEventListener("samajh:auth-invalidated", () => syncProfile(null));
window.addEventListener("samajh:i18n", () => {
  syncProfile(window.SAMAJH_USER || null);
  renderWorkSummary(lastSummary);
});
window.addEventListener("samajh:comfort", (event) => {
  syncComfort(event.detail || null);
});
window.addEventListener("samajh:alerts-updated", () => {
  refreshProfileReminders();
});

/* ============================== notifications ============================== */

function notify(message) {
  if (typeof window.SAMAJH_TOAST === "function") window.SAMAJH_TOAST(message);
}

function setProfileStatus(id, message, isError = false) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = message || "";
  el.classList.toggle("is-error", Boolean(isError && message));
}

/* ============================== profile destination ============================== */

function roleLabelFor(user) {
  const code = (user && user.role) || "citizen";
  const key = "roles." + code;
  const value = t(key);
  return value && value !== key ? value : code;
}

const profileState = {
  wired: false,
  dirty: false,
  renderedUserId: null,
  reminderSeq: 0,
  generation: 0,
};

function setFieldValue(id, value) {
  const field = document.getElementById(id);
  if (field) field.value = value === undefined || value === null ? "" : String(value);
}

function currentAppLanguage() {
  if (typeof window.SAMAJH_GET_LANG === "function") return window.SAMAJH_GET_LANG();
  const source = document.getElementById("lang-select");
  return source ? source.value : "en";
}

function syncProfileLanguage() {
  const source = document.getElementById("lang-select");
  const target = document.getElementById("profile-language");
  if (!target) return;
  if (source && source.options && source.options.length) {
    const sourceKey = Array.from(source.options).map((opt) => opt.value).join("|");
    if (target.dataset.sourceKey !== sourceKey) {
      target.textContent = "";
      Array.from(source.options).forEach((opt) => {
        const option = document.createElement("option");
        option.value = opt.value;
        option.textContent = opt.textContent;
        target.appendChild(option);
      });
      target.dataset.sourceKey = sourceKey;
    }
  }
  target.value = currentAppLanguage();
}

function syncComfort(detail) {
  const current = detail || (typeof window.SAMAJH_GET_COMFORT === "function"
    ? window.SAMAJH_GET_COMFORT()
    : null);
  if (!current) return;
  const size = document.getElementById("profile-comfort-size");
  const output = document.getElementById("profile-comfort-size-value");
  const contrast = document.getElementById("profile-comfort-contrast");
  const spacing = document.getElementById("profile-comfort-spacing");
  const autospeak = document.getElementById("profile-comfort-autospeak");
  const sizeValue = Number(current.size) || 100;
  if (size) size.value = String(sizeValue);
  if (output) output.textContent = sizeValue + "%";
  if (contrast) contrast.checked = Boolean(current.contrast);
  if (spacing) spacing.checked = Boolean(current.spacing);
  if (autospeak) autospeak.checked = Boolean(current.autospeak);
}

function alertWhenText(a) {
  const days = a.days_left;
  if (days !== undefined && days !== null) {
    if (days < 0) return `${Math.abs(days)} ${t("days.past")}`;
    if (days === 0) return t("days.today");
    return `${days} ${t("days.left")}`;
  }
  if (a.due_date && typeof window.SAMAJH_FMT_DATE === "function") {
    return window.SAMAJH_FMT_DATE(a.due_date);
  }
  return "";
}

async function refreshProfileReminders() {
  const body = document.getElementById("profile-reminders-body");
  if (!body) return;
  const user = window.SAMAJH_USER || null;
  const owner = user && user.id !== undefined && user.id !== null ? String(user.id) : null;
  const seq = ++profileState.reminderSeq;
  if (!owner || profileState.renderedUserId !== owner) {
    body.textContent = "";
    const note = document.createElement("p");
    note.className = "profile-muted";
    note.textContent = t("alerts.signin");
    body.appendChild(note);
    return;
  }
  if (document.getElementById("panel-profile").hidden) return;
  if (typeof window.SAMAJH_API !== "function") return;
  try {
    const data = await window.SAMAJH_API("/api/alerts");
    if (seq !== profileState.reminderSeq) return;
    const current = window.SAMAJH_USER || null;
    const currentOwner = current && current.id !== undefined && current.id !== null ? String(current.id) : null;
    if (currentOwner !== owner) return;
    const rawAlerts = data && Array.isArray(data.alerts) ? data.alerts : [];
    const alerts = rawAlerts.map((alert) => (
      typeof window.SAMAJH_LOCALIZE_ALERT === "function"
        ? window.SAMAJH_LOCALIZE_ALERT(alert)
        : alert
    ));
    const active = alerts.filter((alert) => alert && !alert.read);
    body.textContent = "";
    const summary = document.createElement("p");
    summary.className = "profile-reminder-summary";
    summary.textContent = tf("profile.reminders.summary", { n: active.length });
    body.appendChild(summary);
    if (!active.length) {
      const none = document.createElement("p");
      none.className = "profile-muted";
      none.textContent = t("profile.reminders.none");
      body.appendChild(none);
      return;
    }
    const list = document.createElement("ul");
    list.className = "profile-reminder-list";
    active.slice(0, 2).forEach((a) => {
      const item = document.createElement("li");
      const title = document.createElement("span");
      title.textContent = String(a.title || "");
      item.appendChild(title);
      const when = alertWhenText(a);
      if (when) {
        const meta = document.createElement("span");
        meta.className = "profile-reminder-when";
        meta.textContent = when;
        item.appendChild(meta);
      }
      list.appendChild(item);
    });
    body.appendChild(list);
    if (active.length > 2) {
      const more = document.createElement("p");
      more.className = "profile-muted";
      more.textContent = tf("dash.alerts.more", { n: active.length - 2 });
      body.appendChild(more);
    }
  } catch (err) {
    if (seq !== profileState.reminderSeq) return;
    body.textContent = "";
    const failed = document.createElement("p");
    failed.className = "profile-muted";
    failed.textContent = t("profile.reminders.error");
    body.appendChild(failed);
  }
}

function syncProfile(user) {
  const guest = document.getElementById("profile-guest");
  const signed = document.getElementById("profile-signed");
  const dataActions = document.getElementById("profile-data-actions");
  const actionsGuest = document.getElementById("profile-actions-guest");
  const actionsSigned = document.getElementById("profile-actions-signed");
  const passwordFields = document.getElementById("profile-password-fields");
  const passwordGuest = document.getElementById("profile-password-guest");
  const signedIn = Boolean(user);
  const userId = signedIn ? String(user.id) : null;
  const userChanged = profileState.renderedUserId !== userId;
  const name = document.getElementById("profile-name");
  const email = document.getElementById("profile-email");
  const role = document.getElementById("profile-role");
  const area = document.getElementById("profile-area");
  if (guest) guest.hidden = signedIn;
  if (signed) signed.hidden = !signedIn;
  if (dataActions) dataActions.hidden = !signedIn;
  if (actionsGuest) actionsGuest.hidden = signedIn;
  if (actionsSigned) actionsSigned.hidden = !signedIn;
  if (passwordFields) passwordFields.hidden = !signedIn;
  if (passwordGuest) passwordGuest.hidden = signedIn;

  if (userChanged) {
    profileState.generation += 1;
    profileState.dirty = false;
    setFieldValue("profile-pw-current", "");
    setFieldValue("profile-pw-new", "");
    setProfileStatus("profile-info-status", "");
    setProfileStatus("profile-pw-status", "");
    document.getElementById("profile-reminders-body").textContent = "";
  }
  profileState.renderedUserId = userId;
  if (signedIn) {
    if (name) name.textContent = user.name || "—";
    if (email) email.textContent = user.email || "";
    if (role) role.textContent = roleLabelFor(user);
    if (area) area.textContent = user.area ? String(user.area) : t("profile.areaUnset");
    if (!profileState.dirty) {
      setFieldValue("profile-info-name", user.name || "");
      setFieldValue("profile-info-email", user.email || "");
      setFieldValue("profile-info-role", user.role || "citizen");
      setFieldValue("profile-info-area", user.area || "");
      setFieldValue("profile-info-phone", user.phone || "");
      profileState.dirty = false;
    }
  } else {
    [name, email, role, area].forEach((el) => { if (el) el.textContent = ""; });
    setFieldValue("profile-info-name", "");
    setFieldValue("profile-info-email", "");
    setFieldValue("profile-info-role", "citizen");
    setFieldValue("profile-info-area", "");
    setFieldValue("profile-info-phone", "");
  }
  syncProfileLanguage();
  syncComfort();
  refreshProfileReminders();
}

function wireProfileActions() {
  if (profileState.wired) return;
  profileState.wired = true;
  const signin = document.getElementById("profile-signin");
  if (signin) {
    signin.addEventListener("click", () => {
      if (typeof window.SAMAJH_OPEN_AUTH === "function") window.SAMAJH_OPEN_AUTH("login");
    });
  }
  const signout = document.getElementById("profile-signout");
  if (signout) {
    signout.addEventListener("click", () => {
      const button = document.getElementById("logout-btn");
      if (button && typeof button.click === "function") button.click();
    });
  }
  const alertsBtn = document.getElementById("profile-alerts-btn");
  if (alertsBtn) {
    alertsBtn.addEventListener("click", () => {
      if (typeof window.SAMAJH_OPEN_ALERTS === "function") window.SAMAJH_OPEN_ALERTS();
      else {
        const button = document.getElementById("alerts-btn");
        if (button && typeof button.click === "function") button.click();
      }
    });
  }
  const exportBtn = document.getElementById("profile-export");
  if (exportBtn) {
    exportBtn.addEventListener("click", () => {
      const button = document.getElementById("export-btn");
      if (button && typeof button.click === "function") button.click();
    });
  }
  const deleteBtn = document.getElementById("profile-delete");
  if (deleteBtn) {
    deleteBtn.addEventListener("click", () => {
      const button = document.getElementById("delete-account-btn");
      if (button && typeof button.click === "function") button.click();
    });
  }

  const infoForm = document.getElementById("profile-info-form");
  if (infoForm) {
    infoForm.addEventListener("input", () => { profileState.dirty = true; });
    infoForm.addEventListener("change", () => { profileState.dirty = true; });
    infoForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!window.SAMAJH_USER || typeof window.SAMAJH_UPDATE_PROFILE !== "function") return;
      const button = document.getElementById("profile-info-save");
      const generation = profileState.generation;
      if (button) button.disabled = true;
      setProfileStatus("profile-info-status", t("profile.saving"));
      try {
        const updated = await window.SAMAJH_UPDATE_PROFILE({
          name: (document.getElementById("profile-info-name") || {}).value
            ? document.getElementById("profile-info-name").value.trim() : "",
          role: (document.getElementById("profile-info-role") || {}).value || "citizen",
          area: (document.getElementById("profile-info-area") || {}).value
            ? document.getElementById("profile-info-area").value.trim() : "",
          phone: (document.getElementById("profile-info-phone") || {}).value
            ? document.getElementById("profile-info-phone").value.trim() : "",
        });
        if (generation !== profileState.generation) return;
        profileState.dirty = false;
        syncProfile(updated || window.SAMAJH_USER || null);
        setProfileStatus("profile-info-status", t("toast.saved"));
        notify(t("toast.saved"));
      } catch (err) {
        if (generation !== profileState.generation) return;
        const message = err && err.message ? err.message : t("err.generic");
        setProfileStatus("profile-info-status", message, true);
        notify(message);
      } finally {
        if (button) button.disabled = false;
      }
    });
  }

  const language = document.getElementById("profile-language");
  if (language) {
    language.addEventListener("change", async () => {
      const code = language.value;
      if (typeof window.SAMAJH_SET_LANG === "function") {
        await window.SAMAJH_SET_LANG(code);
      } else {
        const globalSelect = document.getElementById("lang-select");
        if (globalSelect) {
          globalSelect.value = code;
          globalSelect.dispatchEvent(new Event("change", { bubbles: true }));
        }
      }
      syncProfileLanguage();
    });
  }

  const comfortSize = document.getElementById("profile-comfort-size");
  if (comfortSize) {
    comfortSize.addEventListener("input", () => {
      const value = Number(comfortSize.value);
      const output = document.getElementById("profile-comfort-size-value");
      if (output) output.textContent = value + "%";
      if (typeof window.SAMAJH_SET_COMFORT === "function") window.SAMAJH_SET_COMFORT({ size: value });
    });
  }
  [
    ["profile-comfort-contrast", "contrast"],
    ["profile-comfort-spacing", "spacing"],
    ["profile-comfort-autospeak", "autospeak"],
  ].forEach(([id, key]) => {
    const input = document.getElementById(id);
    if (!input) return;
    input.addEventListener("change", () => {
      if (typeof window.SAMAJH_SET_COMFORT === "function") {
        window.SAMAJH_SET_COMFORT({ [key]: input.checked });
      }
    });
  });
  const comfortReset = document.getElementById("profile-comfort-reset");
  if (comfortReset) {
    comfortReset.addEventListener("click", () => {
      if (typeof window.SAMAJH_RESET_COMFORT === "function") window.SAMAJH_RESET_COMFORT();
      syncComfort();
    });
  }

  const passwordForm = document.getElementById("profile-password-form");
  if (passwordForm) {
    passwordForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!window.SAMAJH_USER || typeof window.SAMAJH_CHANGE_PASSWORD !== "function") return;
      const button = document.getElementById("profile-pw-save");
      const current = document.getElementById("profile-pw-current");
      const next = document.getElementById("profile-pw-new");
      const generation = profileState.generation;
      if (button) button.disabled = true;
      setProfileStatus("profile-pw-status", t("profile.saving"));
      try {
        await window.SAMAJH_CHANGE_PASSWORD(current ? current.value : "", next ? next.value : "");
        if (generation !== profileState.generation) return;
        if (current) current.value = "";
        if (next) next.value = "";
        setProfileStatus("profile-pw-status", t("toast.saved"));
        notify(t("toast.saved"));
      } catch (err) {
        if (generation !== profileState.generation) return;
        const message = err && err.message ? err.message : t("err.generic");
        setProfileStatus("profile-pw-status", message, true);
        notify(message);
      } finally {
        if (button) button.disabled = false;
      }
    });
  }
}

/* ============================== My Work session summary ============================== */

let lastSummary = null;

function renderWorkSummary(detail) {
  if (!workBody) return;
  lastSummary = detail || null;
  const payload = detail || {};
  const conversations = Array.isArray(payload.conversations) ? payload.conversations : [];
  const messages = Number(payload.messages) || 0;
  const drafts = Number(payload.drafts) || 0;
  const approvals = Number(payload.pendingApprovals) || 0;
  const pending = Boolean(payload.pending);
  const task = payload.task && typeof payload.task === "object" ? payload.task : null;
  const hasError = Boolean(payload.hasError);

  workBody.textContent = "";
  if (!conversations.length && !messages && !drafts && !approvals && !pending && !task && !hasError) {
    const empty = document.createElement("p");
    empty.className = "dash-state-empty";
    empty.textContent = t("work.sarthi.empty");
    workBody.appendChild(empty);
    return;
  }

  if (conversations.length) {
    const list = document.createElement("ul");
    list.className = "work-sarthi-list";
    conversations.forEach((conversation) => {
      const item = document.createElement("li");
      item.className = "work-sarthi-item";
      const title = document.createElement("span");
      title.textContent = String((conversation && conversation.title) || t("sarthi.history.untitled"));
      const tag = document.createElement("span");
      tag.textContent = t(payload.sample ? "sarthi.chat.sample" : "work.sarthi.sessionLabel");
      item.appendChild(title);
      item.appendChild(tag);
      list.appendChild(item);
    });
    workBody.appendChild(list);
  }

  const addMeta = (className, text) => {
    const line = document.createElement("p");
    line.className = className;
    line.textContent = text;
    workBody.appendChild(line);
  };
  if (messages) addMeta("work-sarthi-meta", tf("work.sarthi.messages", { n: messages }));
  if (drafts) addMeta("work-sarthi-meta", tf("work.sarthi.drafts", { n: drafts }));
  if (approvals) addMeta("work-sarthi-meta", tf("work.sarthi.approvals", { n: approvals }));
  if (pending) addMeta("work-sarthi-meta", t("work.sarthi.pending"));
  if (task) {
    const statusKey = "sarthi.activity." + String(task.status || "pending");
    let status = t(statusKey);
    if (!status || status === statusKey) status = t("sarthi.activity.pending");
    addMeta("work-sarthi-task", tf("work.sarthi.task", { status }));
  }
  if (hasError) addMeta("work-sarthi-meta", t("work.sarthi.error"));
}

/* ============================== destination routing ============================== */

function tabHash(tab) {
  return tabPanels.has(tab) && tab !== "dash" ? "#app-" + tab : pageHashes.sarthi;
}

function resolveRoute(hash) {
  if (hash === "#work") hash = pageHashes.docs;
  const docsMatch = hash.match(/^#docs\/(documents|scholarships|applications|drafts|pending)$/);
  if (docsMatch) return { view: "docs", section: docsMatch[1], hash };
  for (const [view, pageHash] of Object.entries(pageHashes)) {
    if (hash === pageHash) return { view, tab: view === "sarthi" ? "dash" : null, hash };
  }
  const match = hash.match(/^#(?:app|sarthi)[-_/]([a-z]+)$/);
  if (match && tabPanels.has(match[1])) {
    return { view: "sarthi", tab: match[1], hash: tabHash(match[1]) };
  }
  if (hash === "#sarthi" || hash === "#dash") {
    return { view: "sarthi", tab: "dash", hash: pageHashes.sarthi };
  }
  const anchor = document.getElementById(hash.slice(1));
  if (anchor && home.contains(anchor)) return { view: "home", hash, anchor };
  return { view: "home", hash: pageHashes.home };
}

function setPrimaryDestination(destination) {
  primaryButtons.forEach((button) => {
    const active = button.dataset.primary === destination;
    button.classList.toggle("is-active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
}

function focusContent(el) {
  if (!el.hasAttribute("tabindex") && el.tabIndex < 0) el.tabIndex = -1;
  el.focus({ preventScroll: true });
}

function setActive(el, active) {
  el.hidden = !active;
  el.inert = !active;
  el.classList.toggle("is-active", active);
}

let currentRoute;
let visitCount = 0;
const scrollPositions = new Map();
history.scrollRestoration = "manual";

function newVisit() {
  return `${performance.timeOrigin}:${++visitCount}`;
}

function syncFromLocation({ focus = false, restore = false } = {}) {
  const route = resolveRoute(window.location.hash);
  const { view, tab, hash, anchor, section = "overview" } = route;
  const savedVisit = history.state?.samajhVisit;
  route.visit = savedVisit || newVisit();
  if (!savedVisit || hash !== window.location.hash) {
    history.replaceState({ ...history.state, samajhVisit: route.visit }, "", location.pathname + location.search + hash);
  }
  // A history traversal can fire both popstate and hashchange.
  if (currentRoute?.visit === route.visit && currentRoute.hash === hash) {
    if (focus) {
      focusContent(currentRoute.target);
      scrollToInstant(0);
    }
    return;
  }
  const previous = currentRoute;
  if (previous) scrollPositions.set(previous.visit, window.scrollY);
  const focusWasInPage = pages.some((page) => page.contains(document.activeElement));
  currentRoute = route;

  pages.forEach((page) => {
    const active = page.dataset.page === view;
    setActive(page, active);
    document.body.classList.toggle("view-" + page.dataset.page, active);
  });
  tabPanels.forEach((panel, key) => setActive(panel, key === tab));
  document.getElementById("work-view").dataset.docsActive = section;
  docsSections.forEach((panel) => setActive(panel, panel.dataset.docsSection === section));
  sectionLinks.forEach((link) => {
    if (link.dataset.docsNav === section) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  });
  document.body.classList.toggle("view-app", view !== "home");
  document.body.classList.toggle("view-chat", view === "sarthi" && tab === "dash");
  setPrimaryDestination(view);

  const sectionHeading = docsSections.find((panel) => panel.dataset.docsSection === section)?.getAttribute("aria-labelledby");
  const targetId = tab ? tabPanels.get(tab).getAttribute("aria-labelledby")
    : { home: "home-main", explore: "explore-title", docs: section === "overview" ? "work-title" : sectionHeading, profile: "profile-title" }[view];
  skipLink.hash = targetId;
  route.target = document.getElementById(targetId);
  if (view === "profile") syncProfile(window.SAMAJH_USER || null);
  if (tab && tab !== previous?.tab) {
    window.dispatchEvent(new CustomEvent("samajh:tab", { detail: { tab, userInitiated: focus } }));
  }
  if (view !== previous?.view) window.dispatchEvent(new CustomEvent("samajh:destination", { detail: { view, tab } }));

  if (focus || focusWasInPage) focusContent(anchor || route.target);
  if (restore && scrollPositions.has(route.visit)) scrollToInstant(scrollPositions.get(route.visit));
  else if (anchor) anchor.scrollIntoView({ behavior: "instant" });
  else scrollToInstant(0);
  queueMeasure();
}

function navigate(hash) {
  if (location.hash !== hash) {
    history.pushState({ samajhVisit: newVisit() }, "", location.pathname + location.search + hash);
  }
  syncFromLocation({ focus: true });
}

[...primaryButtons, ...sectionLinks, ...document.querySelectorAll(".hero-destinations a")].forEach((link) => {
  link.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button > 0) return;
    event.preventDefault();
    navigate(link.dataset.primary ? pageHashes[link.dataset.primary] : link.hash);
  });
});

// A skip link moves focus within the current page; it isn't a route change.
skipLink.addEventListener("click", (event) => {
  event.preventDefault();
  const target = document.getElementById(skipLink.hash.slice(1));
  focusContent(target);
  target.scrollIntoView();
});

document.querySelectorAll("[data-open-tab]").forEach((link) => {
  if (typeof link.closest === "function" && link.closest("#sarthi-workspace")) return;
  link.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button > 0) return;
    event.preventDefault();
    navigate(tabHash(link.dataset.openTab));
  });
});

window.addEventListener("samajh:sarthi-summary", (event) => {
  renderWorkSummary(event.detail || null);
});

wireProfileActions();
syncProfile(window.SAMAJH_USER || null);

window.SAMAJH_OPEN_TAB = (tab) => navigate(tabHash(tab));
window.SAMAJH_SELECT_TAB = window.SAMAJH_OPEN_TAB;

if (typeof ResizeObserver === "function") {
  const nav = document.getElementById("primary-nav");
  const navSize = new ResizeObserver(([entry]) => {
    const height = entry.borderBoxSize?.[0]?.blockSize ?? nav.offsetHeight;
    document.documentElement.style.setProperty("--primary-nav-h", `${height}px`);
  });
  navSize.observe(nav);
}

// On browsers that overlay the soft keyboard, free the bottom edge while a
// text field has focus. Keep the navigation available otherwise, including zoom.
if (window.visualViewport) {
  const viewport = window.visualViewport;
  const updateKeyboard = () => {
    const input = document.activeElement;
    const editing = input?.matches("textarea, input:not([type]), input[type=text], input[type=search], input[type=email], input[type=password], input[type=tel], input[type=number]");
    const keyboard = editing && Math.abs(viewport.scale - 1) < 0.01 && window.innerHeight - viewport.height > 140;
    document.body.classList.toggle("has-soft-keyboard", Boolean(keyboard));
    if (keyboard) document.documentElement.style.setProperty("--keyboard-viewport", `${viewport.height}px`);
    else document.documentElement.style.removeProperty("--keyboard-viewport");
  };
  viewport.addEventListener("resize", updateKeyboard);
  document.addEventListener("focusin", updateKeyboard);
  document.addEventListener("focusout", () => requestAnimationFrame(updateKeyboard));
}

window.addEventListener("popstate", () => syncFromLocation({ restore: true }));
window.addEventListener("hashchange", () => syncFromLocation());

/* ============================== reveal on scroll ============================== */

const revealEls = Array.from(document.querySelectorAll(".reveal"));

function revealAll() {
  revealEls.forEach((el) => el.classList.add("is-visible"));
}

if (revealEls.length) {
  if (!("IntersectionObserver" in window) || motionQuery.matches) {
    revealAll();
  } else {
    document.documentElement.classList.add("reveal-ready");
    const revealObserver = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          revealObserver.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12, rootMargin: "0px 0px -6% 0px" });
    revealEls.forEach((el) => revealObserver.observe(el));
  }
}

/* ============================== scroll story ============================== */

const story = document.getElementById("story");
const storyTrack = document.getElementById("story-track");
const storyStage = story ? story.querySelector(".story-stage") : null;
const storyRail = story ? story.querySelector(".story-rail") : null;
const storyProgress = storyRail?.querySelector(".story-progress > span");
const chapters = story ? Array.from(story.querySelectorAll(".story-chapter")) : [];
const railButtons = story ? Array.from(story.querySelectorAll("[data-story-target]")) : [];
const wordGroups = Array.from(document.querySelectorAll("[data-scroll-words]"));
const railVerticalQuery = window.matchMedia("(min-width: 1120px)");
const rootEl = document.documentElement;

const clamp01 = (value) => Math.min(1, Math.max(0, value));
const smoothstep = (min, max, value) => {
  const t = clamp01((value - min) / Math.max(0.0001, max - min));
  return t * t * (3 - 2 * t);
};

const scrollState = {
  active: -1,
  titleWords: [],
  trackTop: 0,
  storyStart: 0,
  storyRange: 1,
  maxScroll: 1,
  pageProgress: -1,
  storyProgress: -1,
  scrolled: null,
};
let railPositions = [];
const chapterProgress = new WeakMap();

let scrollFrame = 0;
let measurePending = false;
let headerMeasureFrame = 0;

/* ---------- scroll-linked word lighting ---------- */

function splitWords(group) {
  const walker = document.createTreeWalker(group, NodeFilter.SHOW_TEXT, null);
  const textNodes = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.nodeValue || !node.nodeValue.trim()) continue;
    if (node.parentElement && node.parentElement.closest(".scroll-word")) continue;
    textNodes.push(node);
  }
  textNodes.forEach((node) => {
    const parts = node.nodeValue.split(/(\s+)/);
    const fragment = document.createDocumentFragment();
    parts.forEach((part) => {
      if (!part) return;
      if (/^\s+$/.test(part)) {
        fragment.appendChild(document.createTextNode(part));
        return;
      }
      const word = document.createElement("span");
      word.className = "scroll-word";
      word.textContent = part;
      fragment.appendChild(word);
    });
    node.parentNode.replaceChild(fragment, node);
  });
}

function prepareWords() {
  wordGroups.forEach((group) => {
    splitWords(group);
    group._words = Array.from(group.querySelectorAll(".scroll-word"));
    group._words.forEach((word, index) => {
      word._wt = -1;
      word.style.setProperty("--wi", String(index));
    });
  });
  chapters.forEach((chapter) => {
    const heading = chapter.querySelector(".chapter-word");
    chapter._words = heading ? Array.from(heading.querySelectorAll(".scroll-word")) : [];
  });
  const title = story ? story.querySelector(".story-title") : null;
  scrollState.titleWords = title ? Array.from(title.querySelectorAll(".scroll-word")) : [];
}

function setWordLight(words, lit) {
  for (let i = 0; i < words.length; i += 1) {
    const value = Math.round(clamp01(lit - i) * 100) / 100;
    const word = words[i];
    if (word._wt !== value) {
      word._wt = value;
      word.style.setProperty("--wt", value.toFixed(2));
    }
  }
}

function updateWordLighting(scrollY, viewportH) {
  if (motionQuery.matches) return;
  const live = story && story.classList.contains("is-live");

  // Headings in normal flow (and mobile chapters) light up as they cross the
  // upper-middle band of the viewport.
  const start = viewportH * 0.9;
  const end = viewportH * 0.36;
  wordGroups.forEach((group) => {
    const words = group._words;
    if (!words || !words.length) return;
    if (live && story.contains(group)) return;
    const top = group._top - scrollY;
    if (top > viewportH + 160 || top + group._height < -160) return;
    const progress = clamp01((start - top) / Math.max(1, start - end));
    setWordLight(words, progress * (words.length + 1.8));
  });

  if (live) {
    if (scrollState.titleWords.length) {
      const len = scrollState.titleWords.length;
      if (scrollY < scrollState.storyStart) {
        const stageViewTop = scrollState.trackTop - scrollY;
        const approach = clamp01((viewportH * 0.86 - stageViewTop) / (viewportH * 0.5));
        setWordLight(scrollState.titleWords, approach * (len + 1.8));
      } else {
        setWordLight(scrollState.titleWords, len + 2);
      }
    }
  }
}

/* ---------- chapter rail ---------- */

function positionRailIndicator() {
  if (!storyRail || !story || !story.classList.contains("is-live")) return;
  const position = railPositions[Math.max(0, scrollState.active)];
  if (!position) return;
  ["--rail-x", "--rail-y", "--rail-w", "--rail-h"].forEach((key, i) => {
    storyRail.style.setProperty(key, `${position[i].toFixed(1)}px`);
  });
}

function setStoryActive(index) {
  if (index === scrollState.active) return;
  scrollState.active = index;
  chapters.forEach((chapter, i) => {
    const active = i === index;
    chapter.classList.toggle("is-active", active);
    chapter.setAttribute("aria-hidden", active ? "false" : "true");
    if ("inert" in chapter) chapter.inert = !active;
  });
  railButtons.forEach((button, i) => {
    const active = i === index;
    button.classList.toggle("is-active", active);
    if (active) button.setAttribute("aria-current", "step");
    else button.removeAttribute("aria-current");
  });
  positionRailIndicator();
}

function resetStoryChapters() {
  chapters.forEach((chapter) => {
    chapterProgress.delete(chapter);
    chapter.classList.add("is-active");
    chapter.classList.remove("is-before", "is-after", "is-visible");
    ["--chapter-t", "--ch-t", "--ch-in", "--ch-out", "--ch-op"].forEach((prop) => {
      chapter.style.removeProperty(prop);
    });
    chapter.removeAttribute("aria-hidden");
    if ("inert" in chapter) chapter.inert = false;
  });
  railButtons.forEach((button) => {
    button.classList.remove("is-active");
    button.removeAttribute("aria-current");
  });
  scrollState.active = -1;
}

/* ---------- layout measurements ---------- */

function measureLayout() {
  const viewportH = window.innerHeight || 1;
  if (home.hidden) {
    scrollState.maxScroll = Math.max(1, document.documentElement.scrollHeight - viewportH);
    return;
  }
  const scrollY = window.scrollY || 0;
  if (story && storyTrack && storyStage && chapters.length && story.classList.contains("is-live")) {
    // Dynamic scene sizing: each of the six chapters gets roughly a 230vh
    // scroll track while the stage stays pinned at ~100vh.
    const stageHeight = storyStage.offsetHeight;
    const perChapter = viewportH * 2.3;
    const targetHeight = Math.round(stageHeight + chapters.length * perChapter);
    if (Math.abs(storyTrack.offsetHeight - targetHeight) > 2) {
      storyTrack.style.height = `${targetHeight}px`;
    }
    const trackTop = storyTrack.getBoundingClientRect().top + scrollY;
    const stageTop = parseFloat(window.getComputedStyle(storyStage).top) || 0;
    scrollState.trackTop = trackTop;
    scrollState.storyStart = trackTop - stageTop;
    scrollState.storyRange = Math.max(1, storyTrack.offsetHeight - stageHeight);
    if (storyRail) {
      const rail = storyRail.getBoundingClientRect();
      railPositions = railButtons.map((button) => {
        const rect = button.getBoundingClientRect();
        return railVerticalQuery.matches
          ? [0, rect.top - rail.top, 2, rect.height]
          : [rect.left - rail.left, rect.bottom - rail.top - 2, rect.width, 2];
      });
    }
  }
  wordGroups.forEach((group) => {
    const rect = group.getBoundingClientRect();
    group._top = rect.top + scrollY;
    group._height = rect.height;
  });
  scrollState.maxScroll = Math.max(1, document.documentElement.scrollHeight - viewportH);
  positionRailIndicator();
}

/* ---------- single coordinated scroll frame ---------- */

function applyScrollState() {
  const scrollY = window.scrollY || 0;
  const viewportH = window.innerHeight || 1;
  const pageProgress = Math.round(clamp01(scrollY / scrollState.maxScroll) * 1000) / 1000;
  if (Math.abs(pageProgress - scrollState.pageProgress) > 0.0005) {
    scrollState.pageProgress = pageProgress;
    headerProgress.style.transform = `scaleX(${pageProgress})`;
  }
  const scrolled = scrollY > 8;
  if (scrolled !== scrollState.scrolled) {
    scrollState.scrolled = scrolled;
    document.body.classList.toggle("is-scrolled", scrolled);
  }

  if (home.hidden) return;
  const live = story && story.classList.contains("is-live") && chapters.length > 0;
  if (live) {
    const progress = clamp01((scrollY - scrollState.storyStart) / scrollState.storyRange);
    if (progress !== scrollState.storyProgress) {
      scrollState.storyProgress = progress;
      storyProgress?.style.setProperty("--story-progress", progress.toFixed(4));
    }
    const count = chapters.length;
    const scaled = progress * count;
    const index = Math.min(count - 1, Math.max(0, Math.floor(scaled)));
    setStoryActive(index);

    chapters.forEach((chapter, i) => {
      const s = scaled - i;
      let opacity = 0;
      if (i === 0) {
        opacity = s <= 0.84 ? 1 : 1 - smoothstep(0.84, 1, s);
      } else if (i === count - 1) {
        opacity = s < 0 ? smoothstep(-0.16, 0, s) : 1;
      } else {
        opacity = s < 0 ? smoothstep(-0.16, 0, s) : (s <= 0.84 ? 1 : 1 - smoothstep(0.84, 1, s));
      }
      if (s < -0.16 || (i < count - 1 && s >= 1)) opacity = 0;
      const visible = opacity > 0.002;
      chapter.classList.toggle("is-visible", visible);
      chapter.classList.toggle("is-before", i < index);
      chapter.classList.toggle("is-after", i > index);

      const chapterT = clamp01(s);
      const enterOff = s < 0 ? 1 - smoothstep(-0.16, 0, s) : 0;
      const exitOff = s > 0.84 ? smoothstep(0.84, 1, s) : 0;
      // Static or fully hidden scenes don't need new inherited styles.
      const frame = `${chapterT.toFixed(3)} ${enterOff.toFixed(3)} ${exitOff.toFixed(3)} ${opacity.toFixed(3)}`;
      if (chapterProgress.get(chapter) === frame) return;
      chapterProgress.set(chapter, frame);
      chapter.style.setProperty("--ch-t", chapterT.toFixed(3));
      chapter.style.setProperty("--ch-in", enterOff.toFixed(3));
      chapter.style.setProperty("--ch-out", exitOff.toFixed(3));
      chapter.style.setProperty("--ch-op", opacity.toFixed(3));

      if (chapter._words && chapter._words.length) {
        const lit = smoothstep(0.06, 0.68, chapterT) * (chapter._words.length + 1.05);
        setWordLight(chapter._words, lit);
      }
    });
  }

  updateWordLighting(scrollY, viewportH);
}

function runScrollFrame() {
  scrollFrame = 0;
  if (measurePending) {
    measurePending = false;
    measureLayout();
  }
  applyScrollState();
}

function requestScrollUpdate() {
  if (scrollFrame) return;
  scrollFrame = requestAnimationFrame(runScrollFrame);
}

function queueMeasure() {
  measurePending = true;
  requestScrollUpdate();
}

function measureAndApplyNow() {
  if (scrollFrame) {
    cancelAnimationFrame(scrollFrame);
    scrollFrame = 0;
  }
  measurePending = false;
  measureLayout();
  applyScrollState();
}

function layoutStory() {
  if (!story || !storyTrack || !storyStage || !chapters.length) return;
  if (!pinQuery.matches) {
    story.classList.remove("is-live");
    storyTrack.style.removeProperty("height");
    storyProgress?.style.removeProperty("--story-progress");
    scrollState.storyProgress = -1;
    resetStoryChapters();
    queueMeasure();
    return;
  }
  story.classList.add("is-live");
  if (scrollState.active === -1) resetStoryChapters();
  queueMeasure();
}

railButtons.forEach((button) => {
  button.addEventListener("click", () => {
    const index = Number(button.dataset.storyTarget || 0);
    if (!story || !story.classList.contains("is-live")) {
      if (chapters[index]) chapters[index].scrollIntoView({ behavior: motionQuery.matches ? "auto" : "smooth", block: "start" });
      return;
    }
    measureLayout();
    const targetProgress = (index + 0.5) / chapters.length;
    const targetTop = scrollState.storyStart + targetProgress * scrollState.storyRange;
    window.scrollTo({
      top: Math.round(targetTop),
      behavior: motionQuery.matches ? "auto" : "smooth",
    });
  });
});

window.addEventListener("scroll", requestScrollUpdate, { passive: true });
window.addEventListener("resize", () => {
  updateHeaderHeight();
  queueMeasure();
}, { passive: true });

if (typeof pinQuery.addEventListener === "function") {
  pinQuery.addEventListener("change", layoutStory);
} else if (typeof pinQuery.addListener === "function") {
  pinQuery.addListener(layoutStory);
}
if (typeof railVerticalQuery.addEventListener === "function") {
  railVerticalQuery.addEventListener("change", queueMeasure);
} else if (typeof railVerticalQuery.addListener === "function") {
  railVerticalQuery.addListener(queueMeasure);
}
function onMotionChange() {
  if (motionQuery.matches) {
    revealAll();
    rootEl.classList.remove("word-ready");
    resetStoryChapters();
  } else {
    prepareWords();
    rootEl.classList.add("word-ready");
  }
  layoutStory();
  queueMeasure();
}
if (typeof motionQuery.addEventListener === "function") {
  motionQuery.addEventListener("change", onMotionChange);
} else if (typeof motionQuery.addListener === "function") {
  motionQuery.addListener(onMotionChange);
}

window.addEventListener("samajh:i18n", () => {
  prepareWords();
  queueMeasure();
});

// Some app boot paths rewrite [data-i18n] text without changing language.
// Observe the major headings so their word spans are repaired automatically.
if ("MutationObserver" in window && wordGroups.length) {
  let wordRepairFrame = 0;
  const wordObserver = new MutationObserver(() => {
    if (wordRepairFrame) return;
    wordRepairFrame = requestAnimationFrame(() => {
      wordRepairFrame = 0;
      let repair = false;
      wordGroups.forEach((group) => {
        const walker = document.createTreeWalker(group, NodeFilter.SHOW_TEXT, null);
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (!node.nodeValue || !node.nodeValue.trim()) continue;
          if (node.parentElement && node.parentElement.closest(".scroll-word")) continue;
          repair = true;
          break;
        }
      });
      if (!repair) return;
      prepareWords();
      queueMeasure();
    });
  });
  wordGroups.forEach((group) => {
    wordObserver.observe(group, { childList: true, subtree: true, characterData: true });
  });
}

if (header && "ResizeObserver" in window) {
  new ResizeObserver(() => {
    if (headerMeasureFrame) return;
    headerMeasureFrame = requestAnimationFrame(() => {
      headerMeasureFrame = 0;
      updateHeaderHeight();
      queueMeasure();
    });
  }).observe(header);
  new ResizeObserver(queueMeasure).observe(document.getElementById("app-shell"));
}

/* ============================== boot homepage ============================== */

prepareWords();
if (!motionQuery.matches) rootEl.classList.add("word-ready");
updateHeaderHeight();
syncFromLocation();
layoutStory();
measureAndApplyNow();

if (document.fonts && document.fonts.ready) {
  document.fonts.ready.then(() => {
    updateHeaderHeight();
    queueMeasure();
  }).catch(() => {});
}
