/* Translation coverage and language-switch regression tests.
   Loads the same CSP-safe scripts the browser loads (classic i18n files,
   then app.js with boot() held back) into a VM with a small DOM mock. */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STATIC = path.join(ROOT, "static");
const LANGS = ["en", "hi", "mr", "ta", "te", "bn", "gu", "kn", "ml", "pa"];
const NON_EN = LANGS.filter((l) => l !== "en");
const SCRIPT_RANGES = {
  hi: /[\u0900-\u097F]/,
  mr: /[\u0900-\u097F]/,
  ta: /[\u0B80-\u0BFF]/,
  te: /[\u0C00-\u0C7F]/,
  bn: /[\u0980-\u09FF]/,
  gu: /[\u0A80-\u0AFF]/,
  kn: /[\u0C80-\u0CFF]/,
  ml: /[\u0D00-\u0D7F]/,
  pa: /[\u0A00-\u0A7F]/,
};
// Keys whose natural localized value may legitimately match the English
// brand name or technical acronym exactly.
const ALLOW_SAME_AS_ENGLISH = new Set(["tab.dash", "foryou.pdfLabel", "af.field.pan_no"]);
const PLACEHOLDER_RE = /\{[a-zA-Z0-9_]+\}/g;

function placeholderSignature(value) {
  return [...String(value).matchAll(PLACEHOLDER_RE)].map((m) => m[0]).sort().join(",");
}

function makeEl(doc, id = "") {
  const listeners = new Map();
  const el = {
    id,
    tagName: "DIV",
    children: [],
    options: [],
    dataset: {},
    style: {},
    attrs: {},
    listeners,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    textContent: "",
    innerHTML: "",
    value: "",
    checked: false,
    hidden: false,
    disabled: false,
    readOnly: false,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener() {},
    setAttribute(name, value) { this.attrs[name] = String(value); },
    getAttribute(name) { return this.attrs[name] ?? null; },
    appendChild(child) {
      this.children.push(child);
      if (this.tagName === "SELECT" && child && child.tagName === "OPTION") {
        this.options.push(child);
        if (child.selected) this.value = child.value;
      }
      return child;
    },
    append(...children) { children.forEach((c) => this.appendChild(c)); },
    remove() {},
    focus() {},
    click() {},
    scrollIntoView() {},
    querySelectorAll() { return []; },
    querySelector() { return null; },
    closest() { return null; },
    getBoundingClientRect() { return { height: 80 }; },
  };
  return el;
}

function makeHarness({ initialStorage = {}, loadExtensions = true } = {}) {
  const storage = new Map(Object.entries(initialStorage));
  const localStorage = {
    getItem(k) { return storage.has(k) ? storage.get(k) : null; },
    setItem(k, v) { storage.set(k, String(v)); },
    removeItem(k) { storage.delete(k); },
  };
  const byId = new Map();
  const make = (tag, id) => {
    const e = makeEl(null, id);
    e.tagName = tag;
    if (id) byId.set(id, e);
    return e;
  };
  const warnings = [];
  const document = {
    documentElement: { lang: "en", dir: "ltr", style: { fontSize: "", setProperty() {} } },
    body: { classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, appendChild() {}, removeChild() {} },
    hidden: false,
    visibilityState: "visible",
    getElementById(id) {
      if (!byId.has(id)) {
        const tag = id === "lang-select" || id.endsWith("-role") || id === "role-select" || id === "centre-service" || id.startsWith("app-")
          ? "SELECT"
          : "DIV";
        byId.set(id, makeEl(document, id));
        byId.get(id).tagName = tag;
      }
      return byId.get(id);
    },
    querySelectorAll(sel) {
      if (["[data-i18n]", "[data-i18n-title]", "[data-i18n-placeholder]", "[data-i18n-aria-label]", "[data-i18n-alt]"].includes(sel)) {
        return i18nEls[sel] || [];
      }
      return [];
    },
    querySelector(sel) { return sel === 'meta[name="description"]' ? metaDesc : null; },
    createElement(tag) {
      const el = makeEl(document, "");
      el.tagName = String(tag || "DIV").toUpperCase();
      return el;
    },
    addEventListener() {},
    removeEventListener() {},
  };
  const i18nEls = {
    "[data-i18n]": [makeEl(document)],
    "[data-i18n-title]": [makeEl(document)],
    "[data-i18n-placeholder]": [makeEl(document)],
    "[data-i18n-aria-label]": [makeEl(document)],
    "[data-i18n-alt]": [makeEl(document)],
  };
  i18nEls["[data-i18n]"][0].dataset.i18n = "nav.signin";
  i18nEls["[data-i18n-title]"][0].dataset.i18nTitle = "comfort.title";
  i18nEls["[data-i18n-placeholder]"][0].dataset.i18nPlaceholder = "forms.placeholder";
  i18nEls["[data-i18n-aria-label]"][0].dataset.i18nAriaLabel = "nav.accountAria";
  i18nEls["[data-i18n-alt]"][0].dataset.i18nAlt = "doc.imgAlt";
  const metaDesc = makeEl(document);
  metaDesc.attrs.content = "x";

  const windowListeners = new Map();
  const windowObj = {
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    removeEventListener() {},
    dispatchEvent(ev) {
      for (const fn of windowListeners.get(ev.type) || []) fn(ev);
    },
    location: { hash: "", pathname: "/" },
    history: { replaceState() {} },
    matchMedia() { return { matches: false, addEventListener() {}, addListener() {} }; },
    scrollTo() {},
    SAMAJH_USER: null,
    localStorage,
    windowListeners,
  };
  windowObj.window = windowObj;

  const fetch = async (url) => {
    if (String(url).startsWith("/api/health")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          langs: {
            en: "English", hi: "हिंदी", mr: "मराठी", ta: "தமிழ்", te: "తెలుగు",
            bn: "বাংলা", gu: "ગુજરાતી", kn: "ಕನ್ನಡ", ml: "മലയാളം", pa: "ਪੰਜਾਬੀ",
          },
          roles: {
            citizen: "General citizen", farmer: "Farmer", govt_employee: "Government service employee",
            doctor: "Doctor", student: "Student", senior_citizen: "Senior citizen",
            entrepreneur: "Business owner / entrepreneur", worker: "Worker (unorganised sector)",
          },
          model: "gemma-4-31b-it",
          retention_days: 30,
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({ detail: "not found" }) };
  };

  const ctx = {
    console: { log() {}, warn(...args) { warnings.push(args.join(" ")); }, error() {}, info() {} },
    window: windowObj,
    document,
    localStorage,
    fetch,
    crypto: globalThis.crypto,
    btoa: globalThis.btoa,
    atob: globalThis.atob,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    CustomEvent: class { constructor(type, opts) { this.type = type; this.detail = opts && opts.detail; } },
    URL,
    Blob,
    FormData,
    navigator: { clipboard: { writeText: async () => {} } },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);

  const index = fs.readFileSync(path.join(STATIC, "index.html"), "utf8");
  const i18nFiles = [...index.matchAll(/<script src="\/(i18n-[a-z]+\.js)"><\/script>/g)].map((match) => match[1]);
  if (loadExtensions) {
    for (const name of i18nFiles) {
      vm.runInContext(fs.readFileSync(path.join(STATIC, name), "utf8"), ctx, { filename: name });
    }
  }
  const app = fs.readFileSync(path.join(STATIC, "app.js"), "utf8")
    .replace(/\nboot\(\);\s*$/, "\nglobalThis.__i18n = { I18N, t, tf, roleLabel, serviceLabel, state, LANG_NATIVE, LANG_LOCALES, applyI18n, initLanguages, populateRoleSelects, localizeServerMessage, localizeAlert, localizeServerNote, SERVER_ERROR_MESSAGES };\n");
  assert.notEqual(app, fs.readFileSync(path.join(STATIC, "app.js"), "utf8"), "app.js boot hook should be present");
  vm.runInContext(app, ctx, { filename: "app.js" });
  return { ctx, api: ctx.__i18n, document, windowObj, localStorage, byId, i18nEls, metaDesc, i18nFiles, warnings };
}

const harness = makeHarness();
const { api } = harness;
const en = api.I18N.en;
const enKeys = Object.keys(en);
const html = fs.readFileSync(path.join(STATIC, "index.html"), "utf8");

test("language selector scripts cover every supported language in config and HTML", () => {
  const config = fs.readFileSync(path.join(ROOT, "app", "config.py"), "utf8");
  const match = config.match(/SUPPORTED_LANGS\s*=\s*\(([^)]*)\)/);
  assert.ok(match, "SUPPORTED_LANGS tuple should exist in app/config.py");
  const configured = [...match[1].matchAll(/"([a-z]{2})"/g)].map((m) => m[1]);
  assert.deepEqual(configured, LANGS);
  for (const lang of LANGS) {
    assert.ok(harness.i18nFiles.includes(`i18n-${lang}.js`), `static/i18n-${lang}.js should exist`);
    const tag = `<script src="/i18n-${lang}.js"></script>`;
    assert.ok(html.includes(tag), `index.html should load ${tag}`);
  }
  const appTagIndex = html.indexOf('<script type="module" src="/app.js"></script>');
  assert.ok(appTagIndex > 0, "app.js module tag should exist");
  for (const lang of LANGS) {
    assert.ok(html.indexOf(`/i18n-${lang}.js`) < appTagIndex, `i18n-${lang}.js must load before app.js`);
  }
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/.test(html), "CSP: no inline script blocks in index.html");
  assert.deepEqual(Object.keys(api.LANG_NATIVE), LANGS);
  assert.deepEqual(Object.keys(api.LANG_LOCALES), LANGS);
  assert.deepEqual(Object.keys(api.I18N).sort(), [...LANGS].sort());

  // The static About and Privacy pages must inherit the selected language too.
  assert.ok(fs.existsSync(path.join(STATIC, "pages-i18n.js")), "static/pages-i18n.js should exist");
  const pagesCheck = spawnNodeCheck(path.join(STATIC, "pages-i18n.js"));
  assert.equal(pagesCheck.status, 0, `node --check failed for pages-i18n.js: ${pagesCheck.stderr}`);
  for (const page of ["about.html", "privacy.html"]) {
    const source = fs.readFileSync(path.join(STATIC, page), "utf8");
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/.test(source), `CSP: no inline script blocks in ${page}`);
    for (const lang of LANGS) {
      assert.ok(source.includes(`<script src="/i18n-${lang}.js"></script>`), `${page} should load i18n-${lang}.js`);
    }
    const pageScript = source.indexOf('<script src="/pages-i18n.js"></script>');
    assert.ok(pageScript > source.lastIndexOf("/i18n-pa.js"), `${page} pages-i18n.js must load after dictionaries`);
  }
});

test("English canonical dictionary is complete and non-empty", () => {
  assert.ok(enKeys.length >= 600, `expected at least 600 English keys, got ${enKeys.length}`);
  for (const key of enKeys) {
    assert.equal(typeof en[key], "string", `${key} should be a string`);
    assert.ok(en[key].trim().length > 0, `${key} should not be empty`);
  }
});

test("all ten dictionaries have exact key parity, placeholders and native script", () => {
  const minimumNativeValues = Math.floor(enKeys.length * 0.9);
  for (const lang of NON_EN) {
    const dict = api.I18N[lang];
    assert.ok(dict && typeof dict === "object", `dictionary for ${lang} should be loaded`);
    const keys = Object.keys(dict);
    const missing = enKeys.filter((k) => !(k in dict));
    const extra = keys.filter((k) => !(k in en));
    assert.deepEqual(missing, [], `${lang} is missing keys`);
    assert.deepEqual(extra, [], `${lang} has extra keys`);

    let nativeValues = 0;
    const sameAsEnglish = [];
    const placeholderMismatch = [];
    for (const key of enKeys) {
      const value = dict[key];
      assert.equal(typeof value, "string", `${lang}.${key} should be a string`);
      assert.ok(value.trim().length > 0, `${lang}.${key} should not be empty`);
      if (placeholderSignature(value) !== placeholderSignature(en[key])) placeholderMismatch.push(key);
      if (value.trim() === String(en[key]).trim() && !ALLOW_SAME_AS_ENGLISH.has(key)) {
        sameAsEnglish.push(key);
      }
      if (SCRIPT_RANGES[lang].test(value)) nativeValues += 1;
    }
    assert.deepEqual(placeholderMismatch, [], `${lang} placeholder mismatches`);
    assert.deepEqual(sameAsEnglish, [], `${lang} has untranslated English fallback values`);
    assert.ok(
      nativeValues >= minimumNativeValues,
      `${lang} has only ${nativeValues}/${enKeys.length} values in native script`,
    );
  }
});

test("dictionary scripts are valid standalone JS with no duplicate keys", () => {
  for (const lang of NON_EN) {
    const file = path.join(STATIC, `i18n-${lang}.js`);
    const result = spawnNodeCheck(file);
    assert.equal(result.status, 0, `node --check failed for ${file}: ${result.stderr}`);
    const source = fs.readFileSync(file, "utf8");
    const seen = new Set();
    const duplicates = [];
    for (const line of source.split(/\r?\n/)) {
      const m = line.match(/^\s*"([^"]+)"\s*:/);
      if (!m) continue;
      if (seen.has(m[1])) duplicates.push(m[1]);
      seen.add(m[1]);
    }
    assert.deepEqual(duplicates, [], `${lang} dictionary has duplicate keys`);
  }
});

test("every data-i18n hook in index, about and privacy resolves in every language", () => {
  const keys = new Set();
  for (const name of ["index.html", "about.html", "privacy.html"]) {
    const source = fs.readFileSync(path.join(STATIC, name), "utf8");
    for (const m of source.matchAll(/data-i18n(?:-placeholder|-aria-label|-title|-alt)?="([^"]+)"/g)) {
      keys.add(m[1]);
    }
  }
  assert.ok(keys.size >= 400, `expected at least 400 HTML translation hooks, got ${keys.size}`);
  for (const lang of LANGS) {
    const dict = api.I18N[lang];
    const missing = [...keys].filter((k) => !(k in dict));
    assert.deepEqual(missing, [], `${lang} is missing keys used by index.html`);
  }
});

test("dynamic translation prefixes used by app/autofill exist in all languages", () => {
  const prefixes = [
    "status.", "urgency.", "sheet.mode.", "af.field.", "roles.", "services.",
    "privacy.note.", "days.",
  ];
  for (const lang of LANGS) {
    const dict = api.I18N[lang];
    for (const prefix of prefixes) {
      const family = enKeys.filter((k) => k.startsWith(prefix));
      assert.ok(family.length > 0, `expected English keys for ${prefix}`);
      for (const key of family) {
        assert.ok(key in dict, `${lang} missing dynamic key ${key}`);
      }
    }
  }
  // The app builds `af.field.<id>` from the Auto-fill field list.
  const autofill = fs.readFileSync(path.join(STATIC, "autofill.js"), "utf8");
  const fieldIds = [...autofill.matchAll(/id:\s*"([a-z_]+)"/g)].map((m) => m[1]);
  assert.ok(fieldIds.length >= 12, "expected Auto-fill profile field ids");
  for (const id of fieldIds) {
    for (const lang of LANGS) {
      assert.ok(`af.field.${id}` in api.I18N[lang], `${lang} missing af.field.${id}`);
    }
  }
});

test("applyI18n updates text, attributes, metadata and language state in every language", () => {
  const { document, i18nEls, metaDesc } = harness;
  for (const lang of LANGS) {
    api.state.lang = lang;
    api.applyI18n();
    assert.equal(document.documentElement.lang, lang);
    assert.equal(document.documentElement.dir, "ltr");
    assert.equal(i18nEls["[data-i18n]"][0].textContent, api.I18N[lang]["nav.signin"]);
    assert.equal(i18nEls["[data-i18n-title]"][0].title, api.I18N[lang]["comfort.title"]);
    assert.equal(i18nEls["[data-i18n-aria-label]"][0].attrs["aria-label"].replace("{name}", ""), api.I18N[lang]["nav.accountAria"].replace("{name}", ""));
    assert.equal(i18nEls["[data-i18n-alt]"][0].attrs.alt, api.I18N[lang]["doc.imgAlt"]);
    assert.equal(document.title, api.I18N[lang]["page.title"]);
    assert.equal(metaDesc.attrs.content, api.I18N[lang]["page.description"]);
    assert.equal(harness.byId.get("account-btn").attrs["aria-label"], api.I18N[lang]["nav.signin"]);
  }
});

test("language switching through the selector updates UI and persists without losing input", async () => {
  const h = makeHarness({ initialStorage: { samajh_lang: "ta" } });
  assert.equal(h.api.state.lang, "ta");
  await h.api.initLanguages();
  const select = h.byId.get("lang-select");
  assert.equal(select.children.length, LANGS.length);
  assert.equal(select.value, "ta");

  // Simulate typed form fields, an unsaved tracker form, a chosen role and
  // another tab selection. Switching language must not clear any of them.
  const preserved = {
    "chat-input": "मेरा आवेदन कहाँ है?",
    "app-name": "Passport (fresh application)",
    "app-office": "Passport Seva Kendra, Pune",
    "app-ref": "PN-2026-0042",
    "login-email": "asha@example.com",
    "reg-name": "Asha Rao",
    "centre-area": "Pune",
    "af-passphrase": "correct horse battery staple",
  };
  for (const [id, value] of Object.entries(preserved)) {
    h.document.getElementById(id).value = value;
  }
  const roleSelect = h.byId.get("role-select");
  roleSelect.value = "farmer";
  select.value = "hi";
  const change = select.listeners.get("change")[0];
  await change();
  assert.equal(h.api.state.lang, "hi");
  assert.equal(h.localStorage.getItem("samajh_lang"), "hi");
  assert.equal(h.i18nEls["[data-i18n]"][0].textContent, h.api.I18N.hi["nav.signin"]);
  for (const [id, value] of Object.entries(preserved)) {
    assert.equal(h.document.getElementById(id).value, value, `${id} should survive a language switch`);
  }
  assert.equal(roleSelect.value, "farmer", "chosen role should survive a language switch");
  assert.equal(h.document.documentElement.lang, "hi");

  // tf interpolation and dynamic labels use the active language.
  const vars = { name: "Aadhaar" };
  assert.equal(
    h.api.tf("forms.askTemplate", vars),
    h.api.I18N.hi["forms.askTemplate"].replace("{name}", "Aadhaar"),
  );
  assert.equal(h.api.roleLabel("farmer"), h.api.I18N.hi["roles.farmer"]);
  assert.equal(h.api.serviceLabel("passport", "Passport"), h.api.I18N.hi["services.passport"]);
});

test("an unsupported stored language resets to English instead of leaving a half-English UI", async () => {
  const h = makeHarness({ initialStorage: { samajh_lang: "zz" } });
  await h.api.initLanguages();
  assert.equal(h.api.state.lang, "en");
  assert.equal(h.localStorage.getItem("samajh_lang"), "en");
  assert.equal(h.byId.get("lang-select").value, "en");
  assert.equal(h.document.documentElement.lang, "en");
});

test("no non-English UI value silently falls back to English", () => {
  // Representative set of visible UI and metadata keys across every language.
  const sampleKeys = [
    "page.title", "page.description", "tab.doc", "tab.forms", "tab.track",
    "nav.signin", "auth.title", "account.title", "alerts.title", "comfort.title",
    "footer.privacyPolicy", "forms.placeholder", "doc.dropAria", "home.eyebrow",
    "dash.question", "page.doc.title", "page.forms.title", "page.track.title",
    "page.foryou.title", "page.af.title", "page.centres.title", "af.title",
  ];
  for (const lang of NON_EN) {
    for (const key of sampleKeys) {
      assert.notEqual(api.I18N[lang][key], api.I18N.en[key], `${lang}.${key} should be translated`);
    }
  }
});

test("every Auto-fill tr() key and field label exists in every language", () => {
  const src = fs.readFileSync(path.join(STATIC, "autofill.js"), "utf8");
  const keys = new Set();
  for (const m of src.matchAll(/\btr\(\s*"([a-zA-Z0-9_.]+)"/g)) {
    if (!m[1].endsWith(".")) keys.add(m[1]);
  }
  for (const m of src.matchAll(/setSyncNote\(\s*"([^"]+)"/g)) keys.add(m[1]);
  for (const m of src.matchAll(/id:\s*"([a-z_]+)"/g)) keys.add(`af.field.${m[1]}`);
  assert.ok(keys.size >= 50, `expected Auto-fill translation keys, got ${keys.size}`);
  for (const lang of LANGS) {
    const missing = [...keys].filter((k) => !(k in api.I18N[lang]));
    assert.deepEqual(missing, [], `${lang} missing Auto-fill keys`);
  }
});

test("all canonical keys resolve in every language without console warnings", () => {
  for (const lang of NON_EN) {
    const dict = api.I18N[lang];
    harness.warnings.length = 0;
    api.state.lang = lang;
    for (const key of enKeys) {
      const value = api.t(key);
      assert.equal(value, dict[key], `${lang}.${key} should come from its own dictionary`);
      assert.ok(value.trim().length > 0, `${lang}.${key} should not be empty`);
    }
    assert.deepEqual(harness.warnings, [], `${lang} should never hit the missing-translation fallback`);
  }
});

test("static About and Privacy pages apply the stored language via pages-i18n.js", () => {
  const files = fs.readdirSync(STATIC).filter((name) => /^i18n-[a-z]+\.js$/.test(name)).sort();
  const dictCtx = { window: {}, localStorage: { getItem: () => "ta" } };
  dictCtx.window.window = dictCtx.window;
  dictCtx.window.localStorage = dictCtx.localStorage;
  vm.createContext(dictCtx);
  for (const name of files) {
    vm.runInContext(fs.readFileSync(path.join(STATIC, name), "utf8"), dictCtx, { filename: name });
  }
  const nodes = [
    { dataset: { i18n: "about.title" }, textContent: "" },
    { dataset: { i18n: "privacy.title" }, textContent: "" },
    { dataset: { i18n: "privacy.short.2" }, textContent: "" },
    { dataset: { i18n: "footer.madeBy" }, textContent: "" },
  ];
  const pageCtx = {
    window: dictCtx.window,
    document: {
      readyState: "complete",
      documentElement: { lang: "en", dir: "ltr" },
      body: { dataset: { titleKey: "privacy.pageTitle" } },
      title: "",
      querySelectorAll(sel) {
        if (sel === "[data-i18n]") return nodes;
        return [];
      },
    },
    localStorage: dictCtx.localStorage,
  };
  pageCtx.window.document = pageCtx.document;
  vm.createContext(pageCtx);
  vm.runInContext(fs.readFileSync(path.join(STATIC, "pages-i18n.js"), "utf8"), pageCtx, { filename: "pages-i18n.js" });
  assert.equal(pageCtx.document.documentElement.lang, "ta");
  assert.equal(nodes[0].textContent, api.I18N.ta["about.title"]);
  assert.equal(nodes[1].textContent, api.I18N.ta["privacy.title"]);
  assert.equal(nodes[2].textContent, api.I18N.ta["privacy.short.2"]);
  assert.equal(nodes[3].textContent, api.I18N.ta["footer.madeBy"]);
  assert.equal(pageCtx.document.title, api.I18N.ta["privacy.pageTitle"]);
});

test("rendered DOM has no raw translation keys in any of the ten languages", () => {
  const hookRe = /data-i18n(-placeholder|-aria-label|-title|-alt)?="([^"]+)"/g;
  const rawKeyRe = /^[a-z][a-zA-Z0-9]*(\.[a-zA-Z0-9_]+)+$/;
  const datasetName = {
    "": "i18n",
    "-placeholder": "i18nPlaceholder",
    "-aria-label": "i18nAriaLabel",
    "-title": "i18nTitle",
    "-alt": "i18nAlt",
  };
  const isRawKey = (value, key) => {
    const text = String(value === undefined || value === null ? "" : value).trim();
    return !text || text === key || rawKeyRe.test(text);
  };

  const pageHooks = {};
  for (const page of ["index.html", "about.html", "privacy.html"]) {
    const source = fs.readFileSync(path.join(STATIC, page), "utf8");
    pageHooks[page] = [...source.matchAll(hookRe)].map((m) => ({
      attr: m[1] || "",
      key: m[2],
    }));
  }

  // App pages translate through app.js's merged dictionary and applyI18n().
  for (const lang of LANGS) {
    api.state.lang = lang;
    api.applyI18n();
    assert.ok(!isRawKey(harness.i18nEls["[data-i18n]"][0].textContent, "nav.signin"), `${lang} rendered a raw key for nav.signin`);
    assert.ok(!isRawKey(harness.i18nEls["[data-i18n-title]"][0].title, "comfort.title"), `${lang} rendered a raw key for comfort.title`);
    assert.ok(!isRawKey(harness.i18nEls["[data-i18n-aria-label]"][0].attrs["aria-label"], "nav.accountAria"), `${lang} rendered a raw key for nav.accountAria`);
    assert.ok(!isRawKey(harness.i18nEls["[data-i18n-placeholder]"][0].placeholder, "forms.placeholder"), `${lang} rendered a raw key for forms.placeholder`);
    assert.ok(!isRawKey(harness.i18nEls["[data-i18n-alt]"][0].attrs.alt, "doc.imgAlt"), `${lang} rendered a raw key for doc.imgAlt`);
    for (const { attr, key } of pageHooks["index.html"]) {
      const rendered = api.t(key);
      assert.ok(!isRawKey(rendered, key), `${lang} index.html rendered raw key ${key} (${attr || "text"})`);
    }
  }

  // Static About and Privacy pages render through pages-i18n.js with only the
  // extension dictionaries loaded, so missing keys would visibly leak here.
  const files = fs.readdirSync(STATIC).filter((name) => /^i18n-[a-z]+\.js$/.test(name)).sort();
  for (const lang of LANGS) {
    const dictCtx = { window: {}, localStorage: { getItem: () => lang } };
    dictCtx.window.window = dictCtx.window;
    dictCtx.window.localStorage = dictCtx.localStorage;
    vm.createContext(dictCtx);
    for (const name of files) {
      vm.runInContext(fs.readFileSync(path.join(STATIC, name), "utf8"), dictCtx, { filename: name });
    }
    for (const page of ["about.html", "privacy.html"]) {
      const nodes = pageHooks[page].map(({ attr, key }) => ({
        attr,
        key,
        dataset: { [datasetName[attr]]: key },
        textContent: "",
        title: "",
        attrs: {},
        setAttribute(name, value) { this.attrs[name] = String(value); },
      }));
      const pageCtx = {
        window: dictCtx.window,
        document: {
          readyState: "complete",
          documentElement: { lang: "en", dir: "ltr" },
          body: { dataset: { titleKey: page === "about.html" ? "about.pageTitle" : "privacy.pageTitle" } },
          title: "",
          querySelectorAll(sel) {
            if (sel === "[data-i18n]") return nodes.filter((n) => n.attr === "");
            if (sel === "[data-i18n-title]") return nodes.filter((n) => n.attr === "-title");
            if (sel === "[data-i18n-aria-label]") return nodes.filter((n) => n.attr === "-aria-label");
            return [];
          },
        },
        localStorage: dictCtx.localStorage,
      };
      pageCtx.window.document = pageCtx.document;
      vm.createContext(pageCtx);
      vm.runInContext(fs.readFileSync(path.join(STATIC, "pages-i18n.js"), "utf8"), pageCtx, { filename: "pages-i18n.js" });
      for (const node of nodes) {
        const rendered = node.attr === "" ? node.textContent : node.attr === "-title" ? node.title : node.attrs["aria-label"];
        assert.ok(!isRawKey(rendered, node.key), `${lang} ${page} rendered raw key ${node.key}`);
      }
      assert.ok(!isRawKey(pageCtx.document.title, page === "about.html" ? "about.pageTitle" : "privacy.pageTitle"), `${lang} ${page} rendered raw page title`);
    }
  }
  api.state.lang = "en";
});

test("every backend error detail is localized before it reaches the UI", () => {
  const backend = fs.readdirSync(path.join(ROOT, "app"))
    .filter((name) => name.endsWith(".py"))
    .map((name) => fs.readFileSync(path.join(ROOT, "app", name), "utf8"))
    .join("\n");
  const details = new Set([...backend.matchAll(/detail="([^"]+)"/g)].map((m) => m[1]));
  assert.ok(details.size >= 40, `expected backend error details, got ${details.size}`);
  for (const detail of details) {
    assert.ok(detail in api.SERVER_ERROR_MESSAGES, `backend error is not mapped for translation: ${detail}`);
  }
  // Non-string FastAPI validation details and unknown errors must fall back to
  // a translated generic message, never to raw English.
  for (const lang of NON_EN) {
    api.state.lang = lang;
    harness.warnings.length = 0;
    for (const detail of details) {
      const localized = api.localizeServerMessage(detail);
      assert.notEqual(localized, detail, `${lang} leaked English for: ${detail}`);
      assert.ok(localized.trim().length > 0, `${lang} produced an empty message for: ${detail}`);
    }
    assert.equal(api.localizeServerMessage("An unmapped backend detail."), api.I18N[lang]["err.generic"]);
    assert.deepEqual(api.localizeServerMessage([{ msg: "validation" }]), [{ msg: "validation" }]);
    assert.deepEqual(harness.warnings, [], `${lang} hit a missing translation for a backend error`);
  }
  api.state.lang = "en";
  assert.equal(api.localizeServerMessage("Application not found."), "Application not found.");
});

test("dynamic server errors keep their values and all placeholders", () => {
  const samples = [
    ["lang must be one of en, hi", "err.api.langList", { list: "en, hi" }],
    ["Your vault holds the maximum of 30 scans. Delete one to save more.", "err.api.scanLimit", { max: "30" }],
    ["Unknown status. Use one of: started, submitted", "err.api.unknownStatus", { list: "started, submitted" }],
    ["The query profile owner is invalid.", "err.api.ownerInvalid", { which: api.t("err.api.ownerQuery") }],
    ["The header profile owner is invalid.", "err.api.ownerInvalid", { which: api.t("err.api.ownerHeader") }],
  ];
  for (const lang of NON_EN) {
    api.state.lang = lang;
    harness.warnings.length = 0;
    for (const [raw, key, vars] of samples) {
      const resolved = Object.assign({}, vars);
      if (key === "err.api.ownerInvalid") {
        resolved.which = api.t(raw.includes("query") ? "err.api.ownerQuery" : "err.api.ownerHeader");
      }
      assert.equal(api.localizeServerMessage(raw), api.tf(key, resolved), `${lang} failed to localize: ${raw}`);
    }
    assert.deepEqual(harness.warnings, [], `${lang} hit a missing dynamic error translation`);
  }
});

test("server-generated alerts are rebuilt in the UI language without losing names", () => {
  const appAlert = {
    source: "application",
    title: "Passport: target date in 5 days",
    body: "Status is “Submitted”, office: Passport Seva Kendra.",
    days_left: 5,
    kind: "reminder",
  };
  const scanAlert = {
    source: "scan",
    title: "Electricity bill: payment due in 3 days",
    body: "Payment due was 2 days ago (2026-12-20).",
    days_left: -2,
    kind: "warning",
  };
  const manual = { source: "manual", title: "My own reminder", body: "Call the office." };
  for (const lang of NON_EN) {
    api.state.lang = lang;
    harness.warnings.length = 0;
    const appOut = api.localizeAlert(appAlert);
    assert.equal(appOut.title, api.tf("alert.app.inDays", { name: "Passport", n: "5" }));
    assert.equal(appOut.body, api.tf("alert.app.statusOffice", {
      status: api.t("status.submitted"),
      office: "Passport Seva Kendra",
    }));
    const scanOut = api.localizeAlert(scanAlert);
    assert.equal(scanOut.title, api.tf("alert.scan.inDays", {
      label: "Electricity bill",
      what: "payment due",
      n: "3",
    }));
    assert.equal(scanOut.body, api.tf("alert.scan.whatWas", {
      what: "Payment due",
      n: "2",
      date: "2026-12-20",
    }));
    const manualOut = api.localizeAlert(manual);
    assert.equal(manualOut.source, manual.source, `${lang} must not alter user-written alerts`);
    assert.equal(manualOut.title, manual.title, `${lang} must not alter user-written alerts`);
    assert.equal(manualOut.body, manual.body, `${lang} must not alter user-written alerts`);
    assert.equal(api.localizeServerNote("Status updated in Samajh."), api.t("track.statusUpdated"));
    assert.deepEqual(harness.warnings, [], `${lang} hit a missing alert translation`);
  }
  api.state.lang = "en";
  const englishAlert = api.localizeAlert(appAlert);
  assert.equal(englishAlert.title, appAlert.title);
  assert.equal(englishAlert.body, appAlert.body);
});

function spawnNodeCheck(file) {
  return spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
}
