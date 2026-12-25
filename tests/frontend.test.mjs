import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP_JS = fs.readFileSync(path.join(ROOT, "static", "app.js"), "utf8");
const AUTOFILL_JS = fs.readFileSync(path.join(ROOT, "static", "autofill.js"), "utf8");

class FakeClassList {
  constructor() { this.values = new Set(); }
  add(...names) { names.forEach((n) => this.values.add(n)); }
  remove(...names) { names.forEach((n) => this.values.delete(n)); }
  toggle(name, force) {
    if (force === undefined) {
      if (this.values.has(name)) { this.values.delete(name); return false; }
      this.values.add(name); return true;
    }
    if (force) { this.values.add(name); return true; }
    this.values.delete(name); return false;
  }
  contains(name) { return this.values.has(name); }
}

class FakeElement {
  constructor(doc, tag = "div", id = "") {
    this.doc = doc;
    this.tagName = tag.toUpperCase();
    this._id = "";
    this.children = [];
    this.listeners = new Map();
    this.dataset = {};
    this.style = {};
    this.attrs = {};
    this.classList = new FakeClassList();
    this.hidden = false;
    this.disabled = false;
    this.value = "";
    this.textContent = "";
    this.innerHTML = "";
    this.checked = false;
    this.readOnly = false;
    this.files = [];
    this.options = [];
    this.src = "";
    this.href = "";
    this.download = "";
    this.title = "";
    this.type = "";
    this.autocomplete = "";
    if (id) this.id = id;
  }
  get id() { return this._id; }
  set id(value) {
    this._id = value;
    if (value) this.doc._byId.set(value, this);
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  setAttribute(name, value) {
    this.attrs[name] = String(value);
    if (name === "id") this.id = String(value);
  }
  getAttribute(name) { return this.attrs[name] ?? null; }
  removeAttribute(name) {
    delete this.attrs[name];
    if (name === "src") this.src = "";
  }
  appendChild(child) { this.children.push(child); return child; }
  append(...children) { children.forEach((c) => this.children.push(c)); }
  remove() { this.removed = true; }
  focus() { this.doc.activeElement = this; }
  click() { return this.dispatch("click", { target: this }); }
  _event(type, init = {}) {
    return {
      type,
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      ...init,
    };
  }
  dispatch(type, init = {}) {
    const event = this._event(type, init);
    const results = [];
    for (const fn of this.listeners.get(type) || []) results.push(fn(event));
    return Promise.all(results).then(() => event);
  }
}

class FakeDocument {
  constructor() {
    this._byId = new Map();
    this.listeners = new Map();
    this.readyState = "complete";
    this.activeElement = null;
    this.hidden = false;
    this.visibilityState = "visible";
    this.documentElement = new FakeElement(this, "html");
    this.body = new FakeElement(this, "body");
  }
  getElementById(id) {
    if (!this._byId.has(id)) this._byId.set(id, new FakeElement(this, "div", id));
    return this._byId.get(id);
  }
  createElement(tag) { return new FakeElement(this, tag); }
  querySelectorAll() { return []; }
  querySelector() { return null; }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
}

class FakeCustomEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.detail = init.detail;
  }
}

class FakeWindow {
  constructor() {
    this.listeners = new Map();
    this.SAMAJH_USER = undefined;
    this.open = () => {};
    this.confirm = () => true;
    this.prompt = () => "";
    this.print = () => {};
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatchEvent(event) {
    const handlers = this.listeners.get(event.type) || [];
    for (const fn of handlers) fn(event);
    return true;
  }
  listenerCount(type) { return (this.listeners.get(type) || []).length; }
}

class FakeStorage {
  constructor() { this.map = new Map(); }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
  setItem(key, value) { this.map.set(key, String(value)); }
  removeItem(key) { this.map.delete(key); }
}

class FakeBroadcastChannelHub {
  constructor() {
    this.channels = new Set();
    this.messages = [];
    this.ChannelClass = class FakeBroadcastChannel {
      constructor(name) {
        this.name = name;
        this.listeners = new Map();
        this.closed = false;
        this.hub = null;
      }
      addEventListener(type, fn) {
        if (!this.listeners.has(type)) this.listeners.set(type, []);
        this.listeners.get(type).push(fn);
      }
      postMessage(data) {
        const cloned = JSON.parse(JSON.stringify(data));
        this.hub.messages.push({ channel: this.name, data: cloned });
        for (const peer of this.hub.channels) {
          if (peer === this || peer.closed || peer.name !== this.name) continue;
          const event = { type: "message", data: JSON.parse(JSON.stringify(data)) };
          for (const fn of peer.listeners.get("message") || []) fn(event);
        }
      }
      close() {
        this.closed = true;
        if (this.hub) this.hub.channels.delete(this);
      }
    };
  }
  createClass() {
    const hub = this;
    return class BoundFakeBroadcastChannel extends hub.ChannelClass {
      constructor(name) {
        super(name);
        this.hub = hub;
        hub.channels.add(this);
      }
    };
  }
}

function jsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return data; },
    async text() { return JSON.stringify(data); },
    async blob() { return new Blob([]); },
  };
}

function makeHarness({ fetchHandler, initialStorage = {}, broadcastHub = null } = {}) {
  const document = new FakeDocument();
  const window = new FakeWindow();
  const localStorage = new FakeStorage();
  if (broadcastHub) {
    const Channel = broadcastHub.createClass();
    window.BroadcastChannel = Channel;
  }
  Object.entries(initialStorage).forEach(([k, v]) => localStorage.setItem(k, v));
  const logs = [];
  const consoleProxy = {
    log: (...args) => logs.push(args.map(String).join(" ")),
    warn: (...args) => logs.push(args.map(String).join(" ")),
    error: (...args) => logs.push(args.map(String).join(" ")),
    info: (...args) => logs.push(args.map(String).join(" ")),
    debug: (...args) => logs.push(args.map(String).join(" ")),
  };
  const fetchCalls = [];
  const fetch = async (url, options = {}) => {
    fetchCalls.push({ url: String(url), options });
    if (fetchHandler) return fetchHandler(String(url), options, fetchCalls);
    if (String(url).startsWith("/api/autofill/templates")) {
      return jsonResponse({ templates: [], count: 0 });
    }
    return jsonResponse({}, 404);
  };
  const sandbox = {
    console: consoleProxy,
    document,
    window,
    localStorage,
    fetch,
    crypto: webcrypto,
    btoa,
    atob,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    CustomEvent: FakeCustomEvent,
    URL: {
      createObjectURL: () => "blob:test",
      revokeObjectURL: () => {},
    },
    Blob,
    FormData,
    navigator: { clipboard: { writeText: async () => {} } },
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
  };
  if (window.BroadcastChannel) sandbox.BroadcastChannel = window.BroadcastChannel;
  sandbox.globalThis = sandbox;
  const context = vm.createContext(sandbox);
  return { context, document, window, localStorage, logs, fetchCalls, sandbox };
}

function runApp(context) {
  const instrumented = APP_JS.replace(/\nboot\(\);\s*$/, "\nglobalThis.__bootPromise = boot();\n") +
    "\n;globalThis.__app = { getState: () => state, setUser, loadMe, revalidateAuth, emitUserState };\n";
  assert.notEqual(instrumented, APP_JS, "app.js boot hook should be present");
  vm.runInContext(`(function(){\n${instrumented}\n})();`, context);
}

function runAutofill(context) {
  const instrumented = AUTOFILL_JS + `
;globalThis.__af = {
  unlock, saveProfile, collectProfileValues, setUnlocked, lockProfile,
  copyValues, printSheet, downloadValues,
  renderProfileFields, renderFillGrid, maskValue, encryptProfile, decryptProfile,
  decryptLegacyBundle, recoverLegacyProfile,
  readVaultRef, clearVaultRef, verifySessionFallback, invalidateIdentity,
  getProfile: () => profile,
  getProfileOwner: () => profileOwnerId,
  getPassphrase: () => passphrase,
  getRevealed: () => revealed,
  getCurrentUser: () => currentUser,
};`;
  vm.runInContext(`(function(){\n${instrumented}\n})();`, context);
}

function profileStorageKey(userId) {
  return "samajh_af_profile_v2:" + String(userId);
}

function vaultRefStorageKey(userId) {
  return "samajh_af_vault_ref_v2:" + String(userId);
}

function signedInUserId(harness) {
  return harness.window.SAMAJH_USER && harness.window.SAMAJH_USER.id !== undefined
    ? String(harness.window.SAMAJH_USER.id)
    : null;
}

function readStoredProfileRecord(harness, ownerId) {
  const raw = harness.localStorage.getItem(profileStorageKey(ownerId));
  return raw ? JSON.parse(raw) : null;
}

async function storeEncryptedProfile(harness, ownerId, values, passphrase = "correct-horse") {
  const af = harness.context.__af;
  const bundle = await af.encryptProfile(passphrase, values, String(ownerId));
  harness.localStorage.setItem(profileStorageKey(ownerId), JSON.stringify({
    version: 2,
    ownerId: String(ownerId),
    bundle,
  }));
  return bundle;
}

async function decryptStoredProfile(harness, ownerId, passphrase = "correct-horse") {
  const record = readStoredProfileRecord(harness, ownerId);
  assert.ok(record, `stored profile record for user ${ownerId} should exist`);
  return harness.context.__af.decryptProfile(passphrase, record.bundle, String(ownerId));
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function decryptV2Independent(passphrase, bundle, ownerId) {
  const [version, saltB64, ivB64, cipherB64] = String(bundle).split(".");
  assert.equal(version, "v2");
  const base = await webcrypto.subtle.importKey(
    "raw", new TextEncoder().encode(passphrase), "PBKDF2", false, ["deriveKey"]
  );
  const key = await webcrypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: Buffer.from(saltB64, "base64"),
      iterations: 250000,
      hash: "SHA-256",
    },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"]
  );
  const plain = await webcrypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: Buffer.from(ivB64, "base64"),
      additionalData: new TextEncoder().encode(`samajh-autofill|v2|owner:${ownerId}`),
    },
    key,
    Buffer.from(cipherB64, "base64")
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

async function encryptLegacyProfile(passphrase, values) {
  const salt = webcrypto.getRandomValues(new Uint8Array(16));
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const base = await webcrypto.subtle.importKey(
    "raw", new TextEncoder().encode(passphrase), "PBKDF2", false, ["deriveKey"]
  );
  const key = await webcrypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 250000, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"]
  );
  const cipher = await webcrypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(JSON.stringify(values))
  );
  return [
    "v1",
    Buffer.from(salt).toString("base64"),
    Buffer.from(iv).toString("base64"),
    Buffer.from(new Uint8Array(cipher)).toString("base64"),
  ].join(".");
}

function findProfileInput(document, id) {
  return document.getElementById("af-f-" + id);
}

function findEye(document, id) {
  const input = findProfileInput(document, id);
  const wrap = document.getElementById("af-fields-grid").children.find((child) =>
    child.children.includes(input));
  return wrap ? wrap.children.find((child) => String(child.className).includes("af-eye")) : null;
}

async function flush(turns = 30) {
  for (let i = 0; i < turns; i++) await Promise.resolve();
}

async function waitFor(predicate, tries = 1000) {
  for (let i = 0; i < tries; i++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  assert.ok(predicate(), "condition was not met before timeout");
}

async function unlockSavedProfile(harness, values, passphrase = "correct-horse", ownerId = null) {
  const af = harness.context.__af;
  const owner = ownerId || signedInUserId(harness);
  assert.ok(owner, "unlockSavedProfile requires a signed-in owner");
  await storeEncryptedProfile(harness, owner, values, passphrase);
  harness.document.getElementById("af-passphrase").value = passphrase;
  await af.unlock();
}

/* ---------------------------------------------------------------- tests */

test("app.js and autofill.js synchronise the flat /api/auth/me user on initial load", async () => {
  const user = {
    id: 42, name: "Asha", email: "asha@example.com", role: "citizen",
    lang: "en", area: "Pune", phone: "", consented: true,
  };
  const h = makeHarness({
    fetchHandler(url, options) {
      if (url === "/api/health") {
        return jsonResponse({
          ok: true, model: "gemma-test",
          langs: { en: "English" }, roles: { citizen: "Citizen" },
        });
      }
      if (url === "/api/auth/me" && (!options.method || options.method === "GET")) {
        // The real endpoint returns the user fields at the top level, not {user: ...}.
        return jsonResponse(user);
      }
      if (url === "/api/scans") return jsonResponse({ scans: [] });
      if (url === "/api/alerts") return jsonResponse({ alerts: [] });
      if (url === "/api/forms") return jsonResponse({ forms: [] });
      if (url === "/api/privacy") return jsonResponse({ notes: [] });
      if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
      return jsonResponse({}, 404);
    },
  });
  runApp(h.context);
  runAutofill(h.context);
  await h.context.__bootPromise;
  await flush();

  assert.equal(h.window.SAMAJH_USER.id, 42);
  assert.equal(h.window.SAMAJH_USER.email, "asha@example.com");
  assert.equal(h.window.listenerCount("samajh:user"), 1);
});

test("initial signed-out load, login, and logout keep app and autofill in sync without duplicate listeners", async () => {
  let meUser = null;
  let loginUser = {
    id: 7, name: "Ravi", email: "ravi@example.com", role: "farmer",
    lang: "en", area: "Nashik", phone: "",
  };
  const h = makeHarness({
    fetchHandler(url, options = {}) {
      const method = (options.method || "GET").toUpperCase();
      if (url === "/api/health") {
        return jsonResponse({
          ok: true, model: "gemma-test",
          langs: { en: "English" }, roles: { citizen: "Citizen", farmer: "Farmer" },
        });
      }
      if (url === "/api/auth/me" && method === "GET") {
        return meUser ? jsonResponse(meUser) : jsonResponse({ detail: "Sign in" }, 401);
      }
      if (url === "/api/auth/login" && method === "POST") {
        meUser = loginUser;
        return jsonResponse({ user: loginUser });
      }
      if (url === "/api/auth/logout" && method === "POST") {
        meUser = null;
        return jsonResponse({ ok: true });
      }
      if (url === "/api/scans") return jsonResponse({ scans: [] });
      if (url === "/api/alerts") return jsonResponse({ alerts: [] });
      if (url === "/api/forms") return jsonResponse({ forms: [] });
      if (url === "/api/privacy") return jsonResponse({ notes: [] });
      if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
      return jsonResponse({}, 404);
    },
  });
  runApp(h.context);
  runAutofill(h.context);
  await h.context.__bootPromise;
  await flush();

  assert.equal(h.window.SAMAJH_USER, null);
  assert.equal(h.window.listenerCount("samajh:user"), 1);

  // A signed-out visitor cannot create or unlock an account-owned profile.
  h.document.getElementById("af-passphrase").value = "correct-horse";
  await h.context.__af.unlock();
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(h.context.__af.getProfile(), null);

  // Login via the real app.js form handler.
  h.document.getElementById("login-email").value = "ravi@example.com";
  h.document.getElementById("login-password").value = "strongpassword1";
  await h.document.getElementById("login-form").dispatch("submit");
  await flush();

  assert.equal(h.window.SAMAJH_USER.id, 7);
  assert.equal(h.context.__app.getState().user.id, 7);
  assert.equal(h.window.listenerCount("samajh:user"), 1);

  await unlockSavedProfile(h, {
    full_name: "Ravi", mobile: "9822012345", aadhaar_no: "123412341234",
  });
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "false");

  // Ordinary logout must clear the cached server reference, relock, but keep
  // the locally encrypted profile on the device.
  h.localStorage.setItem(vaultRefStorageKey(7), JSON.stringify({ userId: "7", id: 77 }));
  assert.ok(h.localStorage.getItem(profileStorageKey(7)));

  // Logout via the real app.js button handler.
  await h.document.getElementById("logout-btn").dispatch("click");
  await flush();

  assert.equal(h.window.SAMAJH_USER, null);
  assert.equal(h.context.__app.getState().user, null);
  assert.equal(h.window.listenerCount("samajh:user"), 1);
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(h.localStorage.getItem(vaultRefStorageKey(7)), null);
  assert.ok(h.localStorage.getItem(profileStorageKey(7)));
});

test("masked sensitive values are displayed but never persisted as originals", async () => {
  const originals = {
    full_name: "Meera Patil",
    mobile: "9822012345",
    email: "meera@example.com",
    aadhaar_no: "432187651111",
    pan_no: "ABCDE1234F",
    city: "Pune",
  };
  const h = makeHarness();
  runAutofill(h.context);
  const af = h.context.__af;

  // Auth state event is applied once; repeated events do not add listeners.
  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 5 } }));
  assert.equal(h.window.SAMAJH_USER.id, 5);
  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 5, name: "Updated" } }));
  assert.equal(h.window.SAMAJH_USER.id, 5);
  assert.equal(h.window.listenerCount("samajh:user"), 1);

  await unlockSavedProfile(h, originals);

  const aadhaarInput = findProfileInput(h.document, "aadhaar_no");
  const panInput = findProfileInput(h.document, "pan_no");
  const emailInput = findProfileInput(h.document, "email");
  assert.match(aadhaarInput.value, /•/);
  assert.notEqual(aadhaarInput.value, originals.aadhaar_no);
  assert.equal(aadhaarInput.readOnly, true);
  assert.match(panInput.value, /•/);
  assert.match(emailInput.value, /•/);

  // Even if the displayed mask is blurred (or tampered with), the original stays in profile.
  aadhaarInput.value = af.maskValue(originals.aadhaar_no);
  await aadhaarInput.dispatch("blur");
  panInput.value = af.maskValue(originals.pan_no);
  await panInput.dispatch("blur");
  assert.equal(af.getProfile().aadhaar_no, originals.aadhaar_no);
  assert.equal(af.getProfile().pan_no, originals.pan_no);

  // Saving after blur must store the original values, not the masked display strings.
  await af.saveProfile();
  const saved = await decryptStoredProfile(h, 5);
  assert.equal(saved.aadhaar_no, originals.aadhaar_no);
  assert.equal(saved.pan_no, originals.pan_no);
  assert.equal(saved.mobile, originals.mobile);
  assert.equal(saved.email, originals.email);
  assert.equal(saved.full_name, originals.full_name);
  for (const value of Object.values(saved)) assert.ok(!String(value).includes("•"));

  // No operation may log sensitive profile values.
  const logged = h.logs.join("\n");
  for (const value of Object.values(originals)) {
    if (value === "Pune") continue;
    assert.ok(!logged.includes(value), `sensitive value logged: ${value}`);
  }
});

test("unlock and relock preserve ORIGINAL profile values across display masking", async () => {
  const originals = {
    full_name: "Kiran Rao",
    mobile: "9123456780",
    aadhaar_no: "123412341234",
    pan_no: "AAAAA1111A",
  };
  const h = makeHarness();
  runAutofill(h.context);
  const af = h.context.__af;
  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 6 } }));
  await unlockSavedProfile(h, originals);

  assert.deepEqual(
    { aadhaar_no: af.getProfile().aadhaar_no, mobile: af.getProfile().mobile },
    { aadhaar_no: originals.aadhaar_no, mobile: originals.mobile },
  );

  // Relock, then unlock again from the encrypted bundle.
  af.lockProfile();
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(af.getProfile(), null);
  assert.equal(h.document.getElementById("af-profile-fields").hidden, true);

  h.document.getElementById("af-passphrase").value = "correct-horse";
  await af.unlock();
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "false");
  assert.equal(af.getProfile().aadhaar_no, originals.aadhaar_no);
  assert.notEqual(findProfileInput(h.document, "aadhaar_no").value, originals.aadhaar_no);
  assert.match(findProfileInput(h.document, "aadhaar_no").value, /•/);

  await af.saveProfile();
  const saved = await decryptStoredProfile(h, 6);
  assert.equal(saved.aadhaar_no, originals.aadhaar_no);
  assert.equal(saved.mobile, originals.mobile);
  for (const value of Object.values(saved)) assert.ok(!String(value).includes("•"));
});

test("editing and updating an existing profile keeps untouched originals and syncs one vault record", async () => {
  const originals = {
    full_name: "Sana Shaikh",
    mobile: "9822012345",
    aadhaar_no: "432187651111",
    pan_no: "ABCDE1234F",
    city: "Pune",
  };
  const vaultCalls = [];
  const h = makeHarness({
    fetchHandler(url, options = {}) {
      const method = (options.method || "GET").toUpperCase();
      if (url === "/api/vault/profiles" && method === "GET") {
        vaultCalls.push({ method, url });
        return jsonResponse({ owner_id: 9, profiles: [], encrypted: true });
      }
      if (url === "/api/vault/profiles" && method === "POST") {
        vaultCalls.push({ method, url, body: options.body });
        return jsonResponse({ id: 77, owner_id: 9, encrypted: true, size: 100 });
      }
      if (url === "/api/vault/profiles/77" && method === "PUT") {
        vaultCalls.push({ method, url, body: options.body });
        return jsonResponse({ id: 77, owner_id: 9, encrypted: true, size: 100 });
      }
      if (url === "/api/auth/me" && method === "GET") {
        return jsonResponse({ id: 9, email: "sana@example.com" });
      }
      if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
      return jsonResponse({}, 404);
    },
  });
  runAutofill(h.context);
  const af = h.context.__af;
  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 9, email: "sana@example.com" } }));
  await unlockSavedProfile(h, originals);

  // Reveal mobile, edit it, then blur. The edit is real data, not a masked string.
  const eye = findEye(h.document, "mobile");
  assert.ok(eye, "reveal control should exist");
  await eye.click();
  const mobileInput = findProfileInput(h.document, "mobile");
  assert.equal(mobileInput.value, originals.mobile);
  assert.equal(mobileInput.readOnly, false);
  mobileInput.value = "9988776655";
  await mobileInput.dispatch("blur");
  assert.equal(af.getProfile().mobile, "9988776655");
  assert.equal(mobileInput.readOnly, true);
  assert.match(mobileInput.value, /•/);
  assert.ok(!mobileInput.value.includes("9988776655"));
  assert.equal(af.getRevealed().has("mobile"), false);

  // Edit a normal field and save the existing profile.
  const cityInput = findProfileInput(h.document, "city");
  cityInput.value = "Mumbai";
  await af.saveProfile();

  const saved = await decryptStoredProfile(h, 9);
  assert.equal(saved.mobile, "9988776655");
  assert.equal(saved.city, "Mumbai");
  assert.equal(saved.aadhaar_no, originals.aadhaar_no);
  assert.equal(saved.pan_no, originals.pan_no);
  for (const value of Object.values(saved)) assert.ok(!String(value).includes("•"));

  // First save creates one server record; the second updates it instead of duplicating.
  await af.saveProfile();
  const posts = vaultCalls.filter((c) => c.method === "POST");
  const puts = vaultCalls.filter((c) => c.method === "PUT");
  assert.equal(posts.length, 1);
  assert.equal(puts.length, 1);
  assert.equal(puts[0].url, "/api/vault/profiles/77");
  assert.equal(JSON.parse(puts[0].body).name, "Main profile");
  assert.ok(JSON.parse(puts[0].body).blob.startsWith("v2."));
  assert.ok(!JSON.parse(puts[0].body).blob.includes(originals.aadhaar_no));
  assert.ok(!String(posts[0].body).includes(originals.aadhaar_no));
  assert.equal(JSON.parse(h.localStorage.getItem(vaultRefStorageKey(9))).id, 77);

  const logged = h.logs.join("\n");
  assert.ok(!logged.includes(originals.aadhaar_no));
  assert.ok(!logged.includes("9988776655"));
});

test("blur re-masks revealed sensitive fields while reveal, hide and save keep originals", async () => {
  const h = makeHarness();
  runAutofill(h.context);
  const af = h.context.__af;
  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 8 } }));
  await unlockSavedProfile(h, {
    full_name: "Neha Kulkarni",
    mobile: "9822012345",
    aadhaar_no: "123412341234",
    pan_no: "ABCDE1234F",
  });

  const eye = findEye(h.document, "mobile");
  const mobileInput = findProfileInput(h.document, "mobile");
  assert.match(mobileInput.value, /•/);
  assert.equal(mobileInput.readOnly, true);

  // Eye mousedown must not blur the input before the hide click runs.
  const mouseDown = await eye.dispatch("mousedown");
  assert.equal(mouseDown.defaultPrevented, true);

  await eye.click();
  assert.equal(mobileInput.value, "9822012345");
  assert.equal(mobileInput.readOnly, false);
  assert.equal(eye.textContent, "👁");

  mobileInput.value = "9988776655";
  await mobileInput.dispatch("blur");

  assert.equal(af.getProfile().mobile, "9988776655");
  assert.equal(af.getRevealed().has("mobile"), false);
  assert.equal(mobileInput.readOnly, true);
  assert.ok(!mobileInput.value.includes("9988776655"));
  assert.match(mobileInput.value, /•/);
  assert.equal(eye.textContent, "🙈");

  // Reveal again shows the edited original; explicit hide re-masks it.
  await eye.click();
  assert.equal(mobileInput.value, "9988776655");
  assert.equal(mobileInput.readOnly, false);
  await eye.click();
  assert.equal(mobileInput.readOnly, true);
  assert.match(mobileInput.value, /•/);
  assert.ok(!mobileInput.value.includes("9988776655"));
  assert.equal(af.getRevealed().has("mobile"), false);
  assert.equal(af.getProfile().mobile, "9988776655");

  await af.saveProfile();
  const saved = await decryptStoredProfile(h, 8);
  assert.equal(saved.mobile, "9988776655");
  assert.equal(saved.aadhaar_no, "123412341234");
  assert.equal(saved.pan_no, "ABCDE1234F");
  for (const value of Object.values(saved)) assert.ok(!String(value).includes("•"));
});

test("switching authenticated user locks the unlocked profile and clears in-memory state", async () => {
  const h = makeHarness();
  runAutofill(h.context);
  const af = h.context.__af;
  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 1, name: "A" } }));
  await unlockSavedProfile(h, {
    full_name: "Ravi", mobile: "9822012345", aadhaar_no: "123412341234",
  });
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "false");

  // A profile update for the same user must not lock or clear the profile.
  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 1, name: "A renamed" } }));
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "false");
  assert.ok(af.getProfile());

  h.localStorage.setItem(vaultRefStorageKey(1), JSON.stringify({ userId: "1", id: 55 }));
  const localBlob = h.localStorage.getItem(profileStorageKey(1));
  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 2, name: "B" } }));

  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(af.getProfile(), null);
  assert.equal(af.getPassphrase(), null);
  assert.equal(af.getRevealed().size, 0);
  assert.equal(h.document.getElementById("af-profile-fields").hidden, true);
  assert.equal(h.document.getElementById("af-passphrase").value, "");
  assert.equal(h.localStorage.getItem(vaultRefStorageKey(1)), null);
  assert.equal(h.localStorage.getItem(profileStorageKey(1)), localBlob);
});

test("stale tab does not upload to another user's vault when the server session switched", async () => {
  const vaultCalls = [];
  const h = makeHarness({
    fetchHandler(url, options = {}) {
      const method = (options.method || "GET").toUpperCase();
      if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
      if (url === "/api/auth/me" && method === "GET") {
        return jsonResponse({ id: 202, email: "userb@example.com" });
      }
      if (url.startsWith("/api/vault/profiles")) {
        vaultCalls.push({ method, url });
        return jsonResponse({}, 500);
      }
      return jsonResponse({}, 404);
    },
  });
  runAutofill(h.context);
  const af = h.context.__af;
  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 101 } }));
  await unlockSavedProfile(h, { mobile: "9822012345", aadhaar_no: "123412341234" });
  h.localStorage.setItem(vaultRefStorageKey(101), JSON.stringify({ userId: "101", id: 77 }));

  await af.saveProfile();

  assert.equal(vaultCalls.length, 0);
  assert.ok(h.fetchCalls.some((c) => c.url === "/api/auth/me"));
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(af.getProfile(), null);
  assert.equal(h.localStorage.getItem(vaultRefStorageKey(101)), null);
  assert.ok(h.localStorage.getItem(profileStorageKey(101)));
});

test("expired session aborts vault sync and locks the profile safely", async () => {
  const vaultCalls = [];
  const h = makeHarness({
    fetchHandler(url, options = {}) {
      const method = (options.method || "GET").toUpperCase();
      if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
      if (url === "/api/auth/me" && method === "GET") {
        return jsonResponse({ detail: "Your session has expired." }, 401);
      }
      if (url.startsWith("/api/vault/profiles")) vaultCalls.push({ method, url });
      return jsonResponse({}, 404);
    },
  });
  runAutofill(h.context);
  const af = h.context.__af;
  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 303 } }));
  await unlockSavedProfile(h, { mobile: "9822012345" });
  h.localStorage.setItem(vaultRefStorageKey(303), JSON.stringify({ userId: "303", id: 88 }));

  await af.saveProfile();

  assert.equal(vaultCalls.length, 0);
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(af.getProfile(), null);
  assert.ok(h.localStorage.getItem(profileStorageKey(303)));
});

function appWithAccountDelete(deleteResponse, broadcastHub = null) {
  const user = {
    id: 7, name: "Asha", email: "asha@example.com", role: "citizen",
    lang: "en", area: "Pune", phone: "", consented: true,
  };
  const h = makeHarness({
    broadcastHub,
    fetchHandler(url, options = {}) {
      const method = (options.method || "GET").toUpperCase();
      if (url === "/api/health") {
        return jsonResponse({
          ok: true, model: "gemma-test",
          langs: { en: "English" }, roles: { citizen: "Citizen" },
        });
      }
      if (url === "/api/auth/me" && method === "GET") return jsonResponse(user);
      if (url.startsWith("/api/auth/me?") && method === "DELETE") return deleteResponse(url);
      if (url === "/api/scans") return jsonResponse({ scans: [] });
      if (url === "/api/alerts") return jsonResponse({ alerts: [] });
      if (url === "/api/forms") return jsonResponse({ forms: [] });
      if (url === "/api/privacy") return jsonResponse({ notes: [] });
      if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
      return jsonResponse({}, 404);
    },
  });
  return h;
}

test("successful account deletion clears local autofill profile and vault reference", async () => {
  let deleteCalled = false;
  const h = appWithAccountDelete(() => {
    deleteCalled = true;
    return jsonResponse({ ok: true, deleted_user_id: 7 });
  });
  runApp(h.context);
  runAutofill(h.context);
  await h.context.__bootPromise;
  await flush();

  await unlockSavedProfile(h, { mobile: "9822012345", aadhaar_no: "123412341234" });
  h.localStorage.setItem(vaultRefStorageKey(7), JSON.stringify({ userId: "7", id: 77 }));
  assert.ok(h.localStorage.getItem(profileStorageKey(7)));

  await h.document.getElementById("delete-account-btn").dispatch("click");
  await flush();

  assert.equal(deleteCalled, true);
  assert.equal(h.window.SAMAJH_USER, null);
  assert.equal(h.localStorage.getItem(profileStorageKey(7)), null);
  assert.equal(h.localStorage.getItem(vaultRefStorageKey(7)), null);
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(h.context.__af.getProfile(), null);
});

test("failed account deletion preserves local autofill profile and vault reference", async () => {
  let deleteCalled = false;
  const h = appWithAccountDelete(() => {
    deleteCalled = true;
    return jsonResponse({ detail: "Deletion failed." }, 500);
  });
  runApp(h.context);
  runAutofill(h.context);
  await h.context.__bootPromise;
  await flush();

  await unlockSavedProfile(h, { mobile: "9822012345", aadhaar_no: "123412341234" });
  h.localStorage.setItem(vaultRefStorageKey(7), JSON.stringify({ userId: "7", id: 77 }));
  const localBlob = h.localStorage.getItem(profileStorageKey(7));

  await h.document.getElementById("delete-account-btn").dispatch("click");
  await flush();

  assert.equal(deleteCalled, true);
  assert.equal(h.window.SAMAJH_USER.id, 7);
  assert.equal(h.localStorage.getItem(profileStorageKey(7)), localBlob);
  assert.equal(h.localStorage.getItem(vaultRefStorageKey(7)), JSON.stringify({ userId: "7", id: 77 }));
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "false");
  assert.ok(h.context.__af.getProfile());
});

test("malformed cached vault references are cleared and profiles are discovered without duplicates or deletes", async () => {
  const badRefs = [
    "{not-json",
    JSON.stringify({ userId: "9", id: "abc" }),
    JSON.stringify({ userId: "9", id: 0 }),
    JSON.stringify({ userId: "9", id: { bad: true } }),
    JSON.stringify({ id: 55 }),
  ];
  for (const badRef of badRefs) {
    const calls = [];
    const h = makeHarness({
      fetchHandler(url, options = {}) {
        const method = (options.method || "GET").toUpperCase();
        if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
        if (url === "/api/auth/me" && method === "GET") {
          return jsonResponse({ id: 9, email: "sana@example.com" });
        }
        if (url === "/api/vault/profiles" && method === "GET") {
          calls.push({ method, url });
          return jsonResponse({
            owner_id: 9,
            profiles: [
              { id: 55, name: "Main profile" },
              { id: 56, name: "Main profile" },
            ],
          });
        }
        if (url === "/api/vault/profiles/55" && method === "PUT") {
          calls.push({ method, url, body: options.body });
          return jsonResponse({ id: 55, owner_id: 9, encrypted: true, size: 100 });
        }
        if (url === "/api/vault/profiles" && method === "POST") {
          calls.push({ method, url });
          return jsonResponse({ id: 99, owner_id: 9 });
        }
        if (method === "DELETE") {
          calls.push({ method, url });
          return jsonResponse({ deleted: true });
        }
        return jsonResponse({}, 404);
      },
    });
    runAutofill(h.context);
    const af = h.context.__af;
    h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 9 } }));
    await unlockSavedProfile(h, { mobile: "9822012345", aadhaar_no: "123412341234" });
    h.localStorage.setItem(vaultRefStorageKey(9), badRef);

    await af.saveProfile();

    const puts = calls.filter((c) => c.method === "PUT");
    assert.equal(puts.length, 1, badRef);
    assert.equal(puts[0].url, "/api/vault/profiles/55", badRef);
    assert.equal(calls.filter((c) => c.method === "POST").length, 0, badRef);
    assert.equal(calls.filter((c) => c.method === "DELETE").length, 0, badRef);
    assert.deepEqual(JSON.parse(h.localStorage.getItem(vaultRefStorageKey(9))), { userId: "9", id: 55 });
  }
});

test("invalid cached vault references recover from 404 and validation errors via discovery", async () => {
  for (const badStatus of [404, 400, 422]) {
    const calls = [];
    const h = makeHarness({
      fetchHandler(url, options = {}) {
        const method = (options.method || "GET").toUpperCase();
        if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
        if (url === "/api/auth/me" && method === "GET") {
          return jsonResponse({ id: 9, email: "sana@example.com" });
        }
        if (url === "/api/vault/profiles/999" && method === "PUT") {
          calls.push({ method, url });
          return jsonResponse({ detail: "Invalid reference." }, badStatus);
        }
        if (url === "/api/vault/profiles" && method === "GET") {
          calls.push({ method, url });
          return jsonResponse({ owner_id: 9, profiles: [{ id: 55, name: "Main profile" }] });
        }
        if (url === "/api/vault/profiles/55" && method === "PUT") {
          calls.push({ method, url, body: options.body });
          return jsonResponse({ id: 55, owner_id: 9, encrypted: true, size: 100 });
        }
        if (url === "/api/vault/profiles" && method === "POST") {
          calls.push({ method, url });
          return jsonResponse({ id: 99, owner_id: 9 });
        }
        return jsonResponse({}, 404);
      },
    });
    runAutofill(h.context);
    const af = h.context.__af;
    h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 9 } }));
    await unlockSavedProfile(h, { mobile: "9822012345", aadhaar_no: "123412341234" });
    h.localStorage.setItem(vaultRefStorageKey(9), JSON.stringify({ userId: "9", id: 999 }));

    await af.saveProfile();

    const putUrls = calls.filter((c) => c.method === "PUT").map((c) => c.url);
    assert.deepEqual(putUrls, ["/api/vault/profiles/999", "/api/vault/profiles/55"], String(badStatus));
    assert.equal(calls.filter((c) => c.method === "POST").length, 0, String(badStatus));
    assert.deepEqual(JSON.parse(h.localStorage.getItem(vaultRefStorageKey(9))), { userId: "9", id: 55 });
  }
});

test("cached vault reference from another user is ignored in favour of discovery", async () => {
  const calls = [];
  const h = makeHarness({
    fetchHandler(url, options = {}) {
      const method = (options.method || "GET").toUpperCase();
      if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
      if (url === "/api/auth/me" && method === "GET") {
        return jsonResponse({ id: 9, email: "sana@example.com" });
      }
      if (url === "/api/vault/profiles" && method === "GET") {
        calls.push({ method, url });
        return jsonResponse({ owner_id: 9, profiles: [{ id: 55, name: "Main profile" }] });
      }
      if (url === "/api/vault/profiles/55" && method === "PUT") {
        calls.push({ method, url, body: options.body });
        return jsonResponse({ id: 55, owner_id: 9, encrypted: true, size: 100 });
      }
      if (method === "PUT" || method === "POST") {
        calls.push({ method, url });
        return jsonResponse({}, 500);
      }
      return jsonResponse({}, 404);
    },
  });
  runAutofill(h.context);
  const af = h.context.__af;
  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 9 } }));
  await unlockSavedProfile(h, { mobile: "9822012345", aadhaar_no: "123412341234" });
  h.localStorage.setItem(vaultRefStorageKey(9), JSON.stringify({ userId: "8", id: 88 }));

  await af.saveProfile();

  assert.deepEqual(calls.filter((c) => c.method === "PUT").map((c) => c.url), ["/api/vault/profiles/55"]);
  assert.equal(calls.filter((c) => c.method === "POST").length, 0);
  assert.deepEqual(JSON.parse(h.localStorage.getItem(vaultRefStorageKey(9))), { userId: "9", id: 55 });
});

/* ---------------------------------------------------------------- cross-tab auth */

const TAB_USER_A = {
  id: 101, name: "Asha Rao", email: "a@example.com", role: "citizen",
  lang: "en", area: "Pune", phone: "", consented: true,
};
const TAB_USER_B = {
  id: 202, name: "Bhavna Shah", email: "b@example.com", role: "farmer",
  lang: "en", area: "Nashik", phone: "", consented: true,
};

function makeSharedAuthServer(initialUser) {
  const server = {
    user: initialUser,
    meCalls: 0,
    deleteStatus: 200,
    lastLoginPassword: null,
  };
  function handler(url, options = {}) {
    const method = (options.method || "GET").toUpperCase();
    if (url === "/api/health") {
      return jsonResponse({
        ok: true, model: "gemma-test",
        langs: { en: "English" }, roles: { citizen: "Citizen", farmer: "Farmer" },
      });
    }
    if (url === "/api/auth/me" && method === "GET") {
      server.meCalls += 1;
      return server.user
        ? jsonResponse(server.user)
        : jsonResponse({ detail: "Please sign in." }, 401);
    }
    if (url === "/api/auth/login" && method === "POST") {
      const body = JSON.parse(options.body || "{}");
      server.lastLoginPassword = body.password;
      if (body.email === TAB_USER_B.email) server.user = TAB_USER_B;
      else if (body.email === TAB_USER_A.email) server.user = TAB_USER_A;
      else return jsonResponse({ detail: "Email or password is incorrect." }, 401);
      return jsonResponse({ user: server.user });
    }
    if (url === "/api/auth/logout" && method === "POST") {
      server.user = null;
      return jsonResponse({ ok: true });
    }
    if (url.startsWith("/api/auth/me?") && method === "DELETE") {
      if (server.deleteStatus !== 200) {
        return jsonResponse({ detail: "Deletion failed." }, server.deleteStatus);
      }
      const match = /[?&]expected_user_id=([^&]+)/.exec(url);
      const expected = match ? decodeURIComponent(match[1]) : null;
      if (!server.user || String(server.user.id) !== expected) {
        return jsonResponse({ detail: "The signed-in account changed. Nothing was deleted." }, 409);
      }
      const deletedId = server.user.id;
      server.user = null;
      return jsonResponse({ ok: true, deleted_user_id: deletedId });
    }
    if (url === "/api/scans") return jsonResponse({ scans: [] });
    if (url === "/api/alerts") return jsonResponse({ alerts: [] });
    if (url === "/api/forms") return jsonResponse({ forms: [] });
    if (url === "/api/privacy") return jsonResponse({ notes: [] });
    if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
    if (url === "/api/applications") return jsonResponse({ applications: [] });
    if (url.startsWith("/api/recommendations")) return jsonResponse({ for_you: [], also_useful: [] });
    if (url === "/api/vault/profiles" && method === "GET") {
      return jsonResponse({ owner_id: server.user && server.user.id, profiles: [] });
    }
    if (url === "/api/vault/profiles" && method === "POST") {
      return jsonResponse({ id: 77, owner_id: server.user && server.user.id });
    }
    return jsonResponse({}, 404);
  }
  return { server, handler };
}

function bootTab(sharedHandler, broadcastHub = null) {
  const h = makeHarness({ fetchHandler: sharedHandler, broadcastHub });
  runApp(h.context);
  runAutofill(h.context);
  return h;
}

async function dispatchDocumentEvent(document, type) {
  const event = { type, target: document };
  const results = [];
  for (const fn of document.listeners.get(type) || []) results.push(fn(event));
  await Promise.all(results);
}

const CROSS_TAB_SECRETS = {
  password: "super-secret-pass-123",
  mobile: "9822012345",
  aadhaar: "123412341234",
  pan: "ABCDE1234F",
  email: "a@example.com",
  name: "Asha Rao",
};

test("BroadcastChannel account switch in another tab locks immediately, clears decrypted state, and revalidates", async () => {
  const hub = new FakeBroadcastChannelHub();
  const { server, handler } = makeSharedAuthServer(TAB_USER_A);

  const tab1 = bootTab(handler, hub);
  await tab1.context.__bootPromise;
  await flush();
  await unlockSavedProfile(tab1, {
    full_name: CROSS_TAB_SECRETS.name,
    mobile: CROSS_TAB_SECRETS.mobile,
    aadhaar_no: CROSS_TAB_SECRETS.aadhaar,
    pan_no: CROSS_TAB_SECRETS.pan,
    email: CROSS_TAB_SECRETS.email,
  });
  tab1.localStorage.setItem(vaultRefStorageKey(101), JSON.stringify({ userId: "101", id: 77 }));
  const localBlob = tab1.localStorage.getItem(profileStorageKey(101));
  assert.equal(tab1.document.getElementById("af-lock-badge").dataset.locked, "false");

  const tab2 = bootTab(handler, hub);
  await tab2.context.__bootPromise;
  await flush();
  assert.equal(tab2.window.SAMAJH_USER.id, 101);

  // Tab 2 switches from user A to user B through the real login form.
  tab2.document.getElementById("login-email").value = TAB_USER_B.email;
  tab2.document.getElementById("login-password").value = CROSS_TAB_SECRETS.password;
  await tab2.document.getElementById("login-form").dispatch("submit");

  // Verification is still in flight, but tab 1 must already be locked.
  assert.equal(tab1.context.__app.getState().user, null);
  assert.equal(tab1.window.SAMAJH_USER, null);
  assert.equal(tab1.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(tab1.context.__af.getProfile(), null);
  assert.equal(tab1.context.__af.getPassphrase(), null);
  assert.equal(tab1.context.__af.getRevealed().size, 0);
  assert.equal(tab1.document.getElementById("af-profile-fields").hidden, true);
  assert.equal(tab1.localStorage.getItem(vaultRefStorageKey(101)), null);
  assert.equal(tab1.localStorage.getItem(profileStorageKey(101)), localBlob);

  await flush();
  assert.equal(tab1.context.__app.getState().user.id, 202);
  assert.equal(tab1.window.SAMAJH_USER.id, 202);
  assert.equal(tab1.document.getElementById("af-lock-badge").dataset.locked, "true");

  // Old decrypted data is gone from memory and from the rendered fields.
  const values = tab1.context.__af.collectProfileValues();
  assert.ok(Object.values(values).every((v) => v === ""));
  for (const field of ["aadhaar_no", "pan_no", "mobile", "email"]) {
    const input = findProfileInput(tab1.document, field);
    assert.ok(!String(input.value).includes(CROSS_TAB_SECRETS[field === "aadhaar_no" ? "aadhaar" : field === "pan_no" ? "pan" : field]));
  }

  // Cross-tab messages are minimal: no names, emails, passwords, keys or values.
  assert.ok(hub.messages.length >= 1);
  const serialized = JSON.stringify(hub.messages);
  for (const secret of [
    CROSS_TAB_SECRETS.password, CROSS_TAB_SECRETS.mobile, CROSS_TAB_SECRETS.aadhaar,
    CROSS_TAB_SECRETS.pan, CROSS_TAB_SECRETS.email, CROSS_TAB_SECRETS.name,
    localBlob, "b@example.com", "Bhavna Shah",
  ]) {
    assert.ok(!serialized.includes(secret), `cross-tab message leaked ${secret}`);
  }
  for (const message of hub.messages) {
    assert.deepEqual(Object.keys(message.data).sort(), ["event", "type", "userId"]);
    assert.equal(message.data.type, "samajh:auth");
  }
});

test("BroadcastChannel logout in another tab locks profile and keeps the local encrypted blob", async () => {
  const hub = new FakeBroadcastChannelHub();
  const { handler } = makeSharedAuthServer(TAB_USER_A);

  const tab1 = bootTab(handler, hub);
  await tab1.context.__bootPromise;
  await flush();
  await unlockSavedProfile(tab1, {
    full_name: CROSS_TAB_SECRETS.name,
    mobile: CROSS_TAB_SECRETS.mobile,
    aadhaar_no: CROSS_TAB_SECRETS.aadhaar,
  });
  tab1.localStorage.setItem(vaultRefStorageKey(101), JSON.stringify({ userId: "101", id: 77 }));
  const localBlob = tab1.localStorage.getItem(profileStorageKey(101));

  const tab2 = bootTab(handler, hub);
  await tab2.context.__bootPromise;
  await flush();

  await tab2.document.getElementById("logout-btn").dispatch("click");

  assert.equal(tab1.context.__app.getState().user, null);
  assert.equal(tab1.window.SAMAJH_USER, null);
  assert.equal(tab1.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(tab1.context.__af.getProfile(), null);
  assert.equal(tab1.context.__af.getPassphrase(), null);
  assert.equal(tab1.context.__af.getRevealed().size, 0);
  assert.equal(tab1.document.getElementById("af-fields-grid").innerHTML, "");
  assert.equal(tab1.localStorage.getItem(vaultRefStorageKey(101)), null);
  assert.equal(tab1.localStorage.getItem(profileStorageKey(101)), localBlob);
  assert.ok(Object.values(tab1.context.__af.collectProfileValues()).every((v) => v === ""));
  const message = hub.messages.find((m) => m.data.event === "logout");
  assert.ok(message);
  assert.deepEqual(message.data, { type: "samajh:auth", event: "logout", userId: null });
});

test("BroadcastChannel successful account deletion in another tab clears local encrypted data", async () => {
  const hub = new FakeBroadcastChannelHub();
  const { handler } = makeSharedAuthServer(TAB_USER_A);

  const tab1 = bootTab(handler, hub);
  await tab1.context.__bootPromise;
  await flush();
  await unlockSavedProfile(tab1, {
    mobile: CROSS_TAB_SECRETS.mobile,
    aadhaar_no: CROSS_TAB_SECRETS.aadhaar,
  });
  tab1.localStorage.setItem(vaultRefStorageKey(101), JSON.stringify({ userId: "101", id: 77 }));
  assert.ok(tab1.localStorage.getItem(profileStorageKey(101)));

  const tab2 = bootTab(handler, hub);
  await tab2.context.__bootPromise;
  await flush();

  await tab2.document.getElementById("delete-account-btn").dispatch("click");

  assert.equal(tab1.context.__app.getState().user, null);
  assert.equal(tab1.window.SAMAJH_USER, null);
  assert.equal(tab1.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(tab1.context.__af.getProfile(), null);
  assert.equal(tab1.context.__af.getPassphrase(), null);
  assert.equal(tab1.localStorage.getItem(profileStorageKey(101)), null);
  assert.equal(tab1.localStorage.getItem(vaultRefStorageKey(101)), null);
  assert.ok(Object.values(tab1.context.__af.collectProfileValues()).every((v) => v === ""));
  const message = hub.messages.find((m) => m.data.event === "delete");
  assert.ok(message);
  assert.deepEqual(message.data, { type: "samajh:auth", event: "delete", userId: "101" });
});

test("failed account deletion in another tab does not erase this tab's unlocked data", async () => {
  const hub = new FakeBroadcastChannelHub();
  const { server, handler } = makeSharedAuthServer(TAB_USER_A);
  server.deleteStatus = 500;

  const tab1 = bootTab(handler, hub);
  await tab1.context.__bootPromise;
  await flush();
  await unlockSavedProfile(tab1, {
    mobile: CROSS_TAB_SECRETS.mobile,
    aadhaar_no: CROSS_TAB_SECRETS.aadhaar,
  });
  const localBlob = tab1.localStorage.getItem(profileStorageKey(101));

  const tab2 = bootTab(handler, hub);
  await tab2.context.__bootPromise;
  await flush();

  await tab2.document.getElementById("delete-account-btn").dispatch("click");

  assert.equal(tab2.context.__app.getState().user.id, 101);
  assert.equal(tab1.context.__app.getState().user.id, 101);
  assert.equal(tab1.document.getElementById("af-lock-badge").dataset.locked, "false");
  assert.ok(tab1.context.__af.getProfile());
  assert.equal(tab1.localStorage.getItem(profileStorageKey(101)), localBlob);
  assert.equal(hub.messages.length, 0);
});

test("focus revalidation verifies /api/auth/me and locks access when the session switched", async () => {
  const { server, handler } = makeSharedAuthServer(TAB_USER_A);
  const h = bootTab(handler);
  await h.context.__bootPromise;
  await flush();
  await unlockSavedProfile(h, {
    full_name: CROSS_TAB_SECRETS.name,
    mobile: CROSS_TAB_SECRETS.mobile,
    aadhaar_no: CROSS_TAB_SECRETS.aadhaar,
  });

  // Same user on focus: verification happens, unlocked profile stays usable.
  const beforeSame = server.meCalls;
  h.window.dispatchEvent(new FakeCustomEvent("focus"));
  await flush();
  assert.ok(server.meCalls > beforeSame);
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "false");
  assert.ok(h.context.__af.getProfile());

  // Different user on focus: verification must lock and clear old data.
  server.user = TAB_USER_B;
  const beforeSwitch = server.meCalls;
  h.window.dispatchEvent(new FakeCustomEvent("focus"));
  // A sensitive operation started before verification resolves must wait, not leak.
  await h.context.__af.copyValues();
  await flush();

  assert.ok(server.meCalls > beforeSwitch);
  assert.equal(h.context.__app.getState().user.id, 202);
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(h.context.__af.getProfile(), null);
  assert.equal(h.context.__af.getPassphrase(), null);
  assert.ok(Object.values(h.context.__af.collectProfileValues()).every((v) => v === ""));
  assert.ok(!h.document.getElementById("af-fields-grid").innerHTML);
});

test("visibilitychange revalidation verifies /api/auth/me and locks on expired session", async () => {
  const { server, handler } = makeSharedAuthServer(TAB_USER_A);
  const h = bootTab(handler);
  await h.context.__bootPromise;
  await flush();
  await unlockSavedProfile(h, {
    mobile: CROSS_TAB_SECRETS.mobile,
    aadhaar_no: CROSS_TAB_SECRETS.aadhaar,
  });
  const localBlob = h.localStorage.getItem(profileStorageKey(101));
  h.localStorage.setItem(vaultRefStorageKey(101), JSON.stringify({ userId: "101", id: 77 }));

  h.document.hidden = true;
  h.document.visibilityState = "hidden";
  await dispatchDocumentEvent(h.document, "visibilitychange");
  assert.equal(h.window.SAMAJH_AUTH_STALE, true);

  server.user = null;
  const before = server.meCalls;
  h.document.hidden = false;
  h.document.visibilityState = "visible";
  await dispatchDocumentEvent(h.document, "visibilitychange");
  await h.context.__af.copyValues();
  await flush();

  assert.ok(server.meCalls > before);
  assert.equal(h.window.SAMAJH_AUTH_STALE, false);
  assert.equal(h.context.__app.getState().user, null);
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(h.context.__af.getProfile(), null);
  assert.equal(h.localStorage.getItem(vaultRefStorageKey(101)), null);
  assert.equal(h.localStorage.getItem(profileStorageKey(101)), localBlob);
});

test("storage-event fallback relays minimal auth messages when BroadcastChannel is unavailable", async () => {
  const { server, handler } = makeSharedAuthServer(TAB_USER_A);
  const tab1 = bootTab(handler);
  const tab2 = bootTab(handler);
  await tab1.context.__bootPromise;
  await tab2.context.__bootPromise;
  await flush();
  await unlockSavedProfile(tab1, {
    full_name: CROSS_TAB_SECRETS.name,
    mobile: CROSS_TAB_SECRETS.mobile,
    aadhaar_no: CROSS_TAB_SECRETS.aadhaar,
  });
  const localBlob = tab1.localStorage.getItem(profileStorageKey(101));

  assert.equal(server.user.id, 101);
  await tab2.document.getElementById("logout-btn").dispatch("click");

  const raw = tab2.localStorage.getItem("samajh_auth_sync_v1");
  assert.ok(raw, "storage fallback should write a sync payload");
  const payload = JSON.parse(raw);
  assert.deepEqual(Object.keys(payload).sort(), ["event", "type", "userId"]);
  assert.deepEqual(payload, { type: "samajh:auth", event: "logout", userId: null });
  assert.ok(!raw.includes(CROSS_TAB_SECRETS.mobile));
  assert.ok(!raw.includes(CROSS_TAB_SECRETS.aadhaar));
  assert.ok(!raw.includes(CROSS_TAB_SECRETS.password));

  // Tab 1 is still showing the old unlocked state until the storage event arrives.
  assert.equal(tab1.document.getElementById("af-lock-badge").dataset.locked, "false");
  tab1.window.dispatchEvent({ type: "storage", key: "samajh_auth_sync_v1", newValue: raw });

  assert.equal(tab1.context.__app.getState().user, null);
  assert.equal(tab1.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(tab1.context.__af.getProfile(), null);
  assert.equal(tab1.localStorage.getItem(vaultRefStorageKey(101)), null);
  assert.equal(tab1.localStorage.getItem(profileStorageKey(101)), localBlob);
});

/* ---------------------------------------------------------------- Phase 1 C1 regressions A–K */

test("A. encrypted profiles are per-account v2 records with owner-bound AES-GCM AAD and no plaintext in storage", async () => {
  const h = makeHarness({
    fetchHandler(url, options = {}) {
      const method = (options.method || "GET").toUpperCase();
      if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
      if (url === "/api/auth/me" && method === "GET") return jsonResponse({ id: 11 });
      if (url.startsWith("/api/vault/profiles")) return jsonResponse({ detail: "skip" }, 500);
      return jsonResponse({}, 404);
    },
  });
  runAutofill(h.context);
  const af = h.context.__af;
  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 11 } }));

  const pass = "correct-horse";
  h.document.getElementById("af-passphrase").value = pass;
  await af.unlock();
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "false");

  findProfileInput(h.document, "full_name").value = "Secret Name";
  findProfileInput(h.document, "city").value = "Secret City";
  await findEye(h.document, "mobile").click();
  findProfileInput(h.document, "mobile").value = "9822012345";
  await af.saveProfile();

  const rawRecord = h.localStorage.getItem(profileStorageKey(11));
  assert.ok(rawRecord);
  const record = JSON.parse(rawRecord);
  assert.deepEqual(Object.keys(record).sort(), ["bundle", "ownerId", "version"]);
  assert.equal(record.version, 2);
  assert.equal(record.ownerId, "11");
  assert.ok(record.bundle.startsWith("v2."));
  assert.equal(record.bundle.split(".").length, 4);

  const storedDump = JSON.stringify(Array.from(h.localStorage.map.entries()));
  for (const forbidden of [pass, "Secret Name", "Secret City", "9822012345"]) {
    assert.ok(!storedDump.includes(forbidden), `storage leaked ${forbidden}`);
    assert.ok(!record.bundle.includes(forbidden), `bundle leaked ${forbidden}`);
  }

  const decrypted = await decryptStoredProfile(h, 11, pass);
  assert.equal(decrypted.full_name, "Secret Name");
  assert.equal(decrypted.mobile, "9822012345");
  assert.equal(decrypted.city, "Secret City");

  // Independently verify the format AAD + PBKDF2 parameters (250k, SHA-256).
  const independent = await decryptV2Independent(pass, record.bundle, "11");
  assert.equal(independent.full_name, decrypted.full_name);
  assert.equal(independent.mobile, decrypted.mobile);
  assert.equal(independent.city, decrypted.city);

  // The same passphrase+bundle cannot be decrypted for another owner.
  await assert.rejects(() => af.decryptProfile(pass, record.bundle, "12"));
  await assert.rejects(() => af.decryptProfile(pass, record.bundle));

  // A copy re-labelled for user 12 still fails because the AAD binds owner 11.
  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 12 } }));
  h.localStorage.setItem(profileStorageKey(12), JSON.stringify({
    version: 2, ownerId: "12", bundle: record.bundle,
  }));
  h.document.getElementById("af-passphrase").value = pass;
  await af.unlock();
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(af.getProfile(), null);
});

test("B. user B cannot unlock, reveal, overwrite, print, download or sync user A's profile and can create a separate one", async () => {
  const TEMPLATE = {
    id: "tpl1",
    name: "Test form",
    office: "Test office",
    proofs: [],
    fields: [
      { label: "Full name", profile: "full_name", required: true },
      { label: "Mobile", profile: "mobile", required: true, sensitive: true },
      { label: "City", profile: "city" },
    ],
  };
  const serverUser = { id: 101, email: "a@example.com" };
  const vaultCalls = [];
  const h = makeHarness({
    fetchHandler(url, options = {}) {
      const method = (options.method || "GET").toUpperCase();
      if (url === "/api/autofill/templates") return jsonResponse({ templates: [TEMPLATE], count: 1 });
      if (url === "/api/auth/me" && method === "GET") return jsonResponse(serverUser);
      if (url === "/api/vault/profiles" && method === "GET") {
        vaultCalls.push({ method, url });
        return jsonResponse({ owner_id: serverUser.id, profiles: [] });
      }
      if (url === "/api/vault/profiles" && method === "POST") {
        vaultCalls.push({ method, url, body: options.body });
        return jsonResponse({ id: 900, owner_id: serverUser.id });
      }
      if (url.startsWith("/api/vault/profiles")) {
        vaultCalls.push({ method, url, body: options.body });
        return jsonResponse({ id: 900, owner_id: serverUser.id });
      }
      return jsonResponse({}, 404);
    },
  });
  runAutofill(h.context);
  await flush();
  const af = h.context.__af;
  h.document.getElementById("af-template-select").value = "tpl1";

  const aValues = {
    full_name: "Asha Secret", mobile: "9822012345", aadhaar_no: "123412341234", city: "Pune",
  };
  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 101 } }));
  await unlockSavedProfile(h, aValues);
  const aRecordBefore = h.localStorage.getItem(profileStorageKey(101));
  af.renderFillGrid();
  assert.ok(h.localStorage.getItem(profileStorageKey(101)));

  const copied = [];
  const blobs = [];
  let printCalls = 0;
  h.sandbox.navigator.clipboard.writeText = async (text) => { copied.push(String(text)); };
  h.sandbox.URL.createObjectURL = (blob) => { blobs.push(blob); return "blob:test"; };
  h.window.print = () => { printCalls += 1; };

  // Switch to B: A's decrypted data must be cleared immediately.
  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 202 } }));
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(af.getProfile(), null);
  assert.equal(af.getRevealed().size, 0);
  assert.equal(findProfileInput(h.document, "aadhaar_no").value, "");

  await af.copyValues();
  await af.printSheet();
  await af.downloadValues();
  assert.equal(copied.length, 0);
  assert.equal(printCalls, 0);
  assert.equal(blobs.length, 0);
  assert.equal(h.document.getElementById("af-print-host").innerHTML, "");

  // B can unlock/create their own empty profile; A's data is never shown.
  h.document.getElementById("af-passphrase").value = "correct-horse";
  await af.unlock();
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "false");
  assert.equal(Object.keys(af.getProfile()).length, 0);
  assert.equal(af.getProfileOwner(), "202");
  assert.equal(findProfileInput(h.document, "full_name").value, "");

  findProfileInput(h.document, "full_name").value = "Bhavna Separate";
  findProfileInput(h.document, "city").value = "Nashik";
  await findEye(h.document, "mobile").click();
  findProfileInput(h.document, "mobile").value = "9000011111";
  await findProfileInput(h.document, "mobile").dispatch("blur");

  // B's save can sync only B's ciphertext under B's authenticated account.
  serverUser.id = 202;
  serverUser.email = "b@example.com";
  await af.saveProfile();

  const bRecordRaw = h.localStorage.getItem(profileStorageKey(202));
  assert.ok(bRecordRaw);
  const bRecord = JSON.parse(bRecordRaw);
  assert.equal(bRecord.ownerId, "202");
  assert.ok(bRecord.bundle.startsWith("v2."));
  assert.equal(h.localStorage.getItem(profileStorageKey(101)), aRecordBefore);
  const bDecrypted = await decryptStoredProfile(h, 202);
  assert.equal(bDecrypted.full_name, "Bhavna Separate");
  assert.equal(bDecrypted.mobile, "9000011111");
  const aDecrypted = await decryptStoredProfile(h, 101);
  assert.equal(aDecrypted.full_name, "Asha Secret");
  assert.equal(aDecrypted.mobile, "9822012345");

  const posts = vaultCalls.filter((c) => c.method === "POST");
  assert.equal(posts.length, 1);
  const postedBody = JSON.parse(posts[0].body);
  assert.ok(postedBody.blob.startsWith("v2."));
  assert.ok(!posts[0].body.includes("Asha Secret"));
  assert.ok(!posts[0].body.includes("9822012345"));
  assert.ok(!posts[0].body.includes("Bhavna Separate"));
  assert.ok(!posts[0].body.includes("9000011111"));
  assert.deepEqual(JSON.parse(h.localStorage.getItem(vaultRefStorageKey(202))), { userId: "202", id: 900 });
  assert.equal(h.localStorage.getItem(vaultRefStorageKey(101)), null);

  // B's reveal/copy/print/download contain only B's data, never A's.
  af.renderFillGrid();
  await findEye(h.document, "mobile").click();
  assert.equal(findProfileInput(h.document, "mobile").value, "9000011111");
  await af.copyValues();
  await af.printSheet();
  await af.downloadValues();
  assert.equal(copied.length, 1);
  assert.ok(copied[0].includes("9000011111"));
  assert.ok(!copied[0].includes("9822012345"));
  assert.ok(!copied[0].includes("Asha Secret"));
  assert.equal(printCalls, 1);
  assert.ok(h.document.getElementById("af-print-host").innerHTML.includes("9000011111"));
  assert.ok(!h.document.getElementById("af-print-host").innerHTML.includes("9822012345"));
  assert.equal(blobs.length, 1);
  const downloaded = JSON.parse(await blobs[0].text());
  assert.equal(downloaded.values.Mobile, "9000011111");
  const downloadedText = JSON.stringify(downloaded);
  assert.ok(!downloadedText.includes("9822012345"));
  assert.ok(!downloadedText.includes("Asha Secret"));
  await assert.rejects(() => af.decryptProfile("correct-horse", JSON.parse(aRecordBefore).bundle, "202"));
});

test("C. legacy unowned profile is never silently adopted and only explicit confirmed recovery migrates it", async () => {
  const LEGACY_PASS = "legacy-pass-123";
  const legacyValues = { full_name: "Legacy Person", mobile: "9000099999" };
  const legacyBundle = await encryptLegacyProfile(LEGACY_PASS, legacyValues);
  const LEGACY_KEY = "samajh_af_local_v1";

  // Unlock never reads the legacy key; the recovery button requires sign-in.
  const h = makeHarness({ initialStorage: { [LEGACY_KEY]: legacyBundle } });
  runAutofill(h.context);
  const af = h.context.__af;
  const recoverBtn = h.document.getElementById("af-legacy-recover-btn");
  assert.equal(recoverBtn.hidden, true);
  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 31 } }));
  assert.equal(recoverBtn.hidden, false);

  h.document.getElementById("af-passphrase").value = LEGACY_PASS;
  await af.unlock();
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "false");
  assert.equal(Object.keys(af.getProfile()).length, 0);
  assert.equal(h.localStorage.getItem(LEGACY_KEY), legacyBundle);
  assert.equal(h.localStorage.getItem(profileStorageKey(31)), null);
  const legacyDecrypted = await af.decryptLegacyBundle(LEGACY_PASS, legacyBundle);
  assert.equal(legacyDecrypted.full_name, legacyValues.full_name);
  assert.equal(legacyDecrypted.mobile, legacyValues.mobile);
  await assert.rejects(() => af.decryptProfile(LEGACY_PASS, legacyBundle, "31"));

  // Declining confirmation and a wrong passphrase both leave the legacy data untouched.
  af.lockProfile();
  h.document.getElementById("af-passphrase").value = LEGACY_PASS;
  h.window.confirm = () => false;
  await af.recoverLegacyProfile();
  assert.equal(h.localStorage.getItem(profileStorageKey(31)), null);
  assert.equal(h.localStorage.getItem(LEGACY_KEY), legacyBundle);
  assert.equal(af.getProfile(), null);

  h.window.confirm = () => true;
  h.document.getElementById("af-passphrase").value = "wrong-passphrase";
  await af.recoverLegacyProfile();
  assert.equal(h.localStorage.getItem(profileStorageKey(31)), null);
  assert.equal(h.localStorage.getItem(LEGACY_KEY), legacyBundle);
  assert.equal(af.getProfile(), null);
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true");

  // An existing owner-bound profile is never overwritten by legacy recovery.
  const h2 = makeHarness({ initialStorage: { [LEGACY_KEY]: legacyBundle } });
  runAutofill(h2.context);
  const af2 = h2.context.__af;
  h2.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 32 } }));
  await storeEncryptedProfile(h2, 32, { full_name: "Existing Own" });
  const ownBefore = h2.localStorage.getItem(profileStorageKey(32));
  h2.document.getElementById("af-passphrase").value = LEGACY_PASS;
  h2.window.confirm = () => true;
  await af2.recoverLegacyProfile();
  assert.equal(h2.localStorage.getItem(profileStorageKey(32)), ownBefore);
  assert.equal(h2.localStorage.getItem(LEGACY_KEY), legacyBundle);
  assert.equal(af2.getProfile(), null);
  assert.equal((await decryptStoredProfile(h2, 32)).full_name, "Existing Own");

  // Explicit verified recovery writes an owner-bound v2 record, then removes legacy.
  const h3 = makeHarness({ initialStorage: { [LEGACY_KEY]: legacyBundle } });
  runAutofill(h3.context);
  const af3 = h3.context.__af;
  h3.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 33 } }));
  h3.document.getElementById("af-passphrase").value = LEGACY_PASS;
  h3.window.confirm = () => true;
  await af3.recoverLegacyProfile();
  assert.equal(h3.document.getElementById("af-lock-badge").dataset.locked, "false");
  assert.equal(af3.getProfile().full_name, legacyValues.full_name);
  assert.equal(af3.getProfile().mobile, legacyValues.mobile);
  const recovered = readStoredProfileRecord(h3, 33);
  assert.equal(recovered.version, 2);
  assert.equal(recovered.ownerId, "33");
  assert.ok(recovered.bundle.startsWith("v2."));
  const recoveredDecrypted = await decryptStoredProfile(h3, 33, LEGACY_PASS);
  assert.equal(recoveredDecrypted.full_name, legacyValues.full_name);
  assert.equal(recoveredDecrypted.mobile, legacyValues.mobile);
  assert.equal(h3.localStorage.getItem(LEGACY_KEY), null);
  assert.equal(h3.document.getElementById("af-legacy-recover-btn").hidden, true);
  await assert.rejects(() => af3.decryptProfile(LEGACY_PASS, recovered.bundle, "34"));
  const dump = JSON.stringify(Array.from(h3.localStorage.map.entries()));
  assert.ok(!dump.includes("Legacy Person"));
  assert.ok(!dump.includes("9000099999"));
  assert.ok(!dump.includes(LEGACY_PASS));
});

test("D. ordinary logout preserves every account's encrypted profile, clears only the cached vault ref and locks memory", async () => {
  const h = makeHarness();
  runAutofill(h.context);
  const af = h.context.__af;
  await storeEncryptedProfile(h, 41, { full_name: "User A", mobile: "9000000041" });
  await storeEncryptedProfile(h, 42, { full_name: "User B", mobile: "9000000042" });
  h.localStorage.setItem(vaultRefStorageKey(41), JSON.stringify({ userId: "41", id: 77 }));
  h.localStorage.setItem(vaultRefStorageKey(42), JSON.stringify({ userId: "42", id: 88 }));
  const blobA = h.localStorage.getItem(profileStorageKey(41));
  const blobB = h.localStorage.getItem(profileStorageKey(42));

  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 41 } }));
  h.document.getElementById("af-passphrase").value = "correct-horse";
  await af.unlock();
  assert.equal(af.getProfileOwner(), "41");
  assert.equal(af.getProfile().full_name, "User A");

  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: null }));
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(af.getProfile(), null);
  assert.equal(af.getPassphrase(), null);
  assert.equal(af.getRevealed().size, 0);
  assert.equal(h.context.__af.collectProfileValues().full_name, "");
  assert.equal(h.localStorage.getItem(vaultRefStorageKey(41)), null);
  assert.equal(h.localStorage.getItem(profileStorageKey(41)), blobA);
  assert.equal(h.localStorage.getItem(profileStorageKey(42)), blobB);
  assert.equal(h.localStorage.getItem(vaultRefStorageKey(42)), JSON.stringify({ userId: "42", id: 88 }));

  // Account B can still unlock independently after A's logout.
  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 42 } }));
  h.document.getElementById("af-passphrase").value = "correct-horse";
  await af.unlock();
  assert.equal(af.getProfileOwner(), "42");
  assert.equal(af.getProfile().full_name, "User B");
});

test("E. successful account deletion removes only the deleted account's encrypted profile and cached vault ref", async () => {
  const h = appWithAccountDelete(() => jsonResponse({ ok: true, deleted_user_id: 7 }));
  runApp(h.context);
  runAutofill(h.context);
  await h.context.__bootPromise;
  await flush();

  await storeEncryptedProfile(h, 8, { full_name: "Other Account", mobile: "9000000008" });
  const otherBlob = h.localStorage.getItem(profileStorageKey(8));
  h.localStorage.setItem(vaultRefStorageKey(8), JSON.stringify({ userId: "8", id: 88 }));

  await unlockSavedProfile(h, { full_name: "Delete Me", mobile: "9000000007" });
  h.localStorage.setItem(vaultRefStorageKey(7), JSON.stringify({ userId: "7", id: 77 }));

  const deleteDetails = [];
  h.window.addEventListener("samajh:account-deleted", (e) => deleteDetails.push(e.detail));
  await h.document.getElementById("delete-account-btn").dispatch("click");
  await flush();

  assert.equal(deleteDetails.length, 1);
  assert.equal(deleteDetails[0].userId, "7");
  assert.equal(h.window.SAMAJH_USER, null);
  assert.equal(h.localStorage.getItem(profileStorageKey(7)), null);
  assert.equal(h.localStorage.getItem(vaultRefStorageKey(7)), null);
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(h.context.__af.getProfile(), null);
  assert.equal(h.localStorage.getItem(profileStorageKey(8)), otherBlob);
  assert.equal(h.localStorage.getItem(vaultRefStorageKey(8)), JSON.stringify({ userId: "8", id: 88 }));
});

test("F. failed or mismatched account deletion preserves local data and broadcasts nothing", async () => {
  const hub = new FakeBroadcastChannelHub();
  const h = appWithAccountDelete(() => jsonResponse({ detail: "Deletion failed." }, 500), hub);
  runApp(h.context);
  runAutofill(h.context);
  await h.context.__bootPromise;
  await flush();

  await unlockSavedProfile(h, { mobile: "9822012345", aadhaar_no: "123412341234" });
  h.localStorage.setItem(vaultRefStorageKey(7), JSON.stringify({ userId: "7", id: 77 }));
  const blob = h.localStorage.getItem(profileStorageKey(7));
  const deleteDetails = [];
  h.window.addEventListener("samajh:account-deleted", (e) => deleteDetails.push(e.detail));

  await h.document.getElementById("delete-account-btn").dispatch("click");
  await flush();

  assert.equal(h.window.SAMAJH_USER.id, 7);
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "false");
  assert.ok(h.context.__af.getProfile());
  assert.equal(h.localStorage.getItem(profileStorageKey(7)), blob);
  assert.equal(h.localStorage.getItem(vaultRefStorageKey(7)), JSON.stringify({ userId: "7", id: 77 }));
  assert.deepEqual(deleteDetails, []);
  assert.equal(hub.messages.length, 0);

  // If the server session switched before deletion, DELETE is never called.
  let serverUser = {
    id: 7, name: "Asha", email: "asha@example.com", role: "citizen",
    lang: "en", area: "Pune", phone: "", consented: true,
  };
  let deleteCalls = 0;
  const h2 = makeHarness({
    fetchHandler(url, options = {}) {
      const method = (options.method || "GET").toUpperCase();
      if (url === "/api/health") {
        return jsonResponse({
          ok: true, model: "gemma-test",
          langs: { en: "English" }, roles: { citizen: "Citizen" },
        });
      }
      if (url === "/api/auth/me" && method === "GET") return jsonResponse(serverUser);
      if (url.startsWith("/api/auth/me?") && method === "DELETE") {
        deleteCalls += 1;
        return jsonResponse({ ok: true, deleted_user_id: serverUser.id });
      }
      if (url === "/api/scans") return jsonResponse({ scans: [] });
      if (url === "/api/alerts") return jsonResponse({ alerts: [] });
      if (url === "/api/privacy") return jsonResponse({ notes: [] });
      if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
      return jsonResponse({}, 404);
    },
  });
  runApp(h2.context);
  runAutofill(h2.context);
  await h2.context.__bootPromise;
  await flush();
  await unlockSavedProfile(h2, { mobile: "9822012345" });
  h2.localStorage.setItem(vaultRefStorageKey(7), JSON.stringify({ userId: "7", id: 77 }));
  const blob2 = h2.localStorage.getItem(profileStorageKey(7));
  serverUser = {
    id: 8, name: "Other", email: "other@example.com", role: "citizen",
    lang: "en", area: "Pune", phone: "", consented: true,
  };
  await h2.document.getElementById("delete-account-btn").dispatch("click");
  await flush();
  assert.equal(deleteCalls, 0);
  assert.equal(h2.context.__app.getState().user.id, 7);
  assert.equal(h2.document.getElementById("af-lock-badge").dataset.locked, "false");
  assert.equal(h2.localStorage.getItem(profileStorageKey(7)), blob2);
  assert.equal(h2.localStorage.getItem(vaultRefStorageKey(7)), JSON.stringify({ userId: "7", id: 77 }));
});

test("G. cross-tab delete carries the deleted user id and receivers delete only that user's data", async () => {
  const hub = new FakeBroadcastChannelHub();
  const { handler } = makeSharedAuthServer(TAB_USER_A);
  const tab1 = bootTab(handler, hub);
  const tab2 = bootTab(handler, hub);
  await tab1.context.__bootPromise;
  await tab2.context.__bootPromise;
  await flush();

  // Tab 1 locally views user B and has B unlocked plus A's stored data present.
  tab1.context.__app.setUser(TAB_USER_B);
  await storeEncryptedProfile(tab1, 101, { full_name: "Asha Stored", mobile: "9822012345" });
  tab1.localStorage.setItem(vaultRefStorageKey(101), JSON.stringify({ userId: "101", id: 77 }));
  await unlockSavedProfile(tab1, { full_name: "Bhavna Live", mobile: "9000011111" });
  tab1.localStorage.setItem(vaultRefStorageKey(202), JSON.stringify({ userId: "202", id: 88 }));
  const bBlob = tab1.localStorage.getItem(profileStorageKey(202));
  const aBlob = tab1.localStorage.getItem(profileStorageKey(101));

  // A delete message without a valid owner id is ignored.
  tab1.window.dispatchEvent({
    type: "storage",
    key: "samajh_auth_sync_v1",
    newValue: JSON.stringify({ type: "samajh:auth", event: "delete", userId: null }),
  });
  tab1.window.dispatchEvent({
    type: "storage",
    key: "samajh_auth_sync_v1",
    newValue: JSON.stringify({ type: "samajh:auth", event: "delete", userId: "not-an-id" }),
  });
  assert.equal(tab1.localStorage.getItem(profileStorageKey(101)), aBlob);
  assert.equal(tab1.localStorage.getItem(profileStorageKey(202)), bBlob);
  assert.equal(tab1.document.getElementById("af-lock-badge").dataset.locked, "false");

  await tab2.document.getElementById("delete-account-btn").dispatch("click");
  await flush();

  const message = hub.messages.find((m) => m.data.event === "delete");
  assert.ok(message);
  assert.deepEqual(message.data, { type: "samajh:auth", event: "delete", userId: "101" });

  // Tab 1 was signed in as B: A's local profile/ref are gone, B stays untouched and unlocked.
  assert.equal(tab1.context.__app.getState().user.id, 202);
  assert.equal(tab1.window.SAMAJH_USER.id, 202);
  assert.equal(tab1.document.getElementById("af-lock-badge").dataset.locked, "false");
  assert.equal(tab1.context.__af.getProfile().full_name, "Bhavna Live");
  assert.equal(tab1.localStorage.getItem(profileStorageKey(202)), bBlob);
  assert.equal(tab1.localStorage.getItem(vaultRefStorageKey(202)), JSON.stringify({ userId: "202", id: 88 }));
  assert.equal(tab1.localStorage.getItem(profileStorageKey(101)), null);
  assert.equal(tab1.localStorage.getItem(vaultRefStorageKey(101)), null);

  // Tab 2 deleted A and is signed out/locked.
  assert.equal(tab2.context.__app.getState().user, null);
  assert.equal(tab2.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(tab2.localStorage.getItem(profileStorageKey(101)), null);
  assert.equal(tab2.localStorage.getItem(vaultRefStorageKey(101)), null);
});

test("H. stale /api/auth/me responses cannot overwrite a newer login, logout or account switch", async () => {
  const userA = {
    id: 71, name: "A", email: "a@example.com", role: "citizen",
    lang: "en", area: "Pune", phone: "", consented: true,
  };
  const userB = {
    id: 72, name: "B", email: "b@example.com", role: "citizen",
    lang: "en", area: "Nashik", phone: "", consented: true,
  };
  const meRequests = [];
  const h = makeHarness({
    fetchHandler(url, options = {}) {
      const method = (options.method || "GET").toUpperCase();
      if (url === "/api/health") {
        return jsonResponse({
          ok: true, model: "gemma-test",
          langs: { en: "English" }, roles: { citizen: "Citizen" },
        });
      }
      if (url === "/api/auth/me" && method === "GET") {
        const d = deferred();
        meRequests.push(d);
        return d.promise;
      }
      if (url === "/api/auth/login" && method === "POST") return jsonResponse({ user: userB });
      if (url === "/api/scans") return jsonResponse({ scans: [] });
      if (url === "/api/alerts") return jsonResponse({ alerts: [] });
      if (url === "/api/privacy") return jsonResponse({ notes: [] });
      if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
      return jsonResponse({}, 404);
    },
  });
  runApp(h.context);
  await waitFor(() => meRequests.length === 1);

  // Login B while boot's /api/auth/me is still pending.
  h.document.getElementById("login-email").value = "b@example.com";
  h.document.getElementById("login-password").value = "strongpassword1";
  await h.document.getElementById("login-form").dispatch("submit");
  await flush();
  assert.equal(h.context.__app.getState().user.id, 72);
  assert.equal(h.window.SAMAJH_USER.id, 72);

  // The stale /api/auth/me response for A must be discarded.
  meRequests[0].resolve(jsonResponse(userA));
  await flush();
  assert.equal(h.context.__app.getState().user.id, 72);
  assert.equal(h.window.SAMAJH_USER.id, 72);

  // A stale revalidation 401 must not log out the newer local session.
  const revalidatePromise = h.context.__app.revalidateAuth();
  await waitFor(() => meRequests.length === 2);
  h.context.__app.setUser(userA);
  meRequests[1].resolve(jsonResponse({ detail: "expired" }, 401));
  const revalidateResult = await revalidatePromise;
  await flush();
  assert.equal(revalidateResult.stale, true);
  assert.equal(h.context.__app.getState().user.id, 71);
  assert.equal(h.window.SAMAJH_USER.id, 71);

  // A stale loadMe response must not overwrite a newer local account switch.
  const loadPromise = h.context.__app.loadMe();
  await waitFor(() => meRequests.length === 3);
  h.context.__app.setUser(userB);
  meRequests[2].resolve(jsonResponse(userA));
  await loadPromise;
  await flush();
  assert.equal(h.context.__app.getState().user.id, 72);
  assert.equal(h.window.SAMAJH_USER.id, 72);
});

test("I. vault sync migrates only matching legacy refs and aborts when identity changes before a write", async () => {
  // Matching legacy cached ref is migrated to the per-user key before PUT.
  const matchingCalls = [];
  const h = makeHarness({
    fetchHandler(url, options = {}) {
      const method = (options.method || "GET").toUpperCase();
      if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
      if (url === "/api/auth/me" && method === "GET") return jsonResponse({ id: 61 });
      if (url.startsWith("/api/vault/profiles")) {
        matchingCalls.push({ method, url });
        if (method === "PUT") return jsonResponse({ id: 77, owner_id: 61 });
        return jsonResponse({ owner_id: 61, profiles: [] });
      }
      return jsonResponse({}, 404);
    },
  });
  runAutofill(h.context);
  const af = h.context.__af;
  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 61 } }));
  await unlockSavedProfile(h, { mobile: "9822012345" });
  h.localStorage.setItem("samajh_af_vault_ref_v1", JSON.stringify({ userId: "61", id: 77 }));
  await af.saveProfile();
  assert.deepEqual(matchingCalls.filter((c) => c.method === "PUT").map((c) => c.url), ["/api/vault/profiles/77"]);
  assert.equal(matchingCalls.filter((c) => c.method === "POST").length, 0);
  assert.equal(h.localStorage.getItem("samajh_af_vault_ref_v1"), null);
  assert.deepEqual(JSON.parse(h.localStorage.getItem(vaultRefStorageKey(61))), { userId: "61", id: 77 });

  // A legacy ref owned by someone else is ignored and preserved.
  const mismatchCalls = [];
  const h2 = makeHarness({
    fetchHandler(url, options = {}) {
      const method = (options.method || "GET").toUpperCase();
      if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
      if (url === "/api/auth/me" && method === "GET") return jsonResponse({ id: 62 });
      if (url === "/api/vault/profiles" && method === "GET") {
        mismatchCalls.push({ method, url });
        return jsonResponse({ owner_id: 62, profiles: [] });
      }
      if (url === "/api/vault/profiles" && method === "POST") {
        mismatchCalls.push({ method, url });
        return jsonResponse({ id: 91, owner_id: 62 });
      }
      if (url.startsWith("/api/vault/profiles")) {
        mismatchCalls.push({ method, url });
        return jsonResponse({ id: 88, owner_id: 62 });
      }
      return jsonResponse({}, 404);
    },
  });
  runAutofill(h2.context);
  const af2 = h2.context.__af;
  h2.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 62 } }));
  await unlockSavedProfile(h2, { mobile: "9822012345" });
  h2.localStorage.setItem("samajh_af_vault_ref_v1", JSON.stringify({ userId: "63", id: 88 }));
  await af2.saveProfile();
  assert.equal(mismatchCalls.filter((c) => c.method === "PUT").length, 0);
  assert.equal(mismatchCalls.filter((c) => c.method === "POST").length, 1);
  assert.equal(h2.localStorage.getItem("samajh_af_vault_ref_v1"), JSON.stringify({ userId: "63", id: 88 }));
  assert.deepEqual(JSON.parse(h2.localStorage.getItem(vaultRefStorageKey(62))), { userId: "62", id: 91 });

  // Account switch while the pre-write session check is in flight aborts all vault writes.
  let meDeferred = null;
  const vaultCalls = [];
  const h3 = makeHarness({
    fetchHandler(url, options = {}) {
      const method = (options.method || "GET").toUpperCase();
      if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
      if (url === "/api/auth/me" && method === "GET") {
        const d = deferred();
        meDeferred = d;
        return d.promise;
      }
      if (url.startsWith("/api/vault/profiles")) {
        vaultCalls.push({ method, url });
        return jsonResponse({ owner_id: 63, profiles: [] });
      }
      return jsonResponse({}, 404);
    },
  });
  runAutofill(h3.context);
  const af3 = h3.context.__af;
  h3.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 63 } }));
  await unlockSavedProfile(h3, { mobile: "9822012345" });
  h3.localStorage.setItem(vaultRefStorageKey(63), JSON.stringify({ userId: "63", id: 55 }));
  const saving = af3.saveProfile();
  await waitFor(() => Boolean(meDeferred));
  // Switch accounts in this tab while /api/auth/me is still pending.
  h3.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 64 } }));
  meDeferred.resolve(jsonResponse({ id: 63 }));
  await saving;
  await flush();
  assert.equal(vaultCalls.length, 0);
  assert.equal(h3.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(af3.getProfile(), null);
  assert.equal(h3.localStorage.getItem(vaultRefStorageKey(63)), null);
  assert.ok(h3.localStorage.getItem(profileStorageKey(63)));
});

test("J. an async eye reveal does not resume after the profile is locked or the account switches", async () => {
  let meDeferred = null;
  const h = makeHarness({
    fetchHandler(url, options = {}) {
      const method = (options.method || "GET").toUpperCase();
      if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
      if (url === "/api/auth/me" && method === "GET") {
        const d = deferred();
        meDeferred = d;
        return d.promise;
      }
      return jsonResponse({}, 404);
    },
  });
  runAutofill(h.context);
  const af = h.context.__af;
  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 81 } }));
  await unlockSavedProfile(h, { mobile: "9822012345", aadhaar_no: "123412341234" });

  const eye = findEye(h.document, "mobile");
  const mobileInput = findProfileInput(h.document, "mobile");
  assert.match(mobileInput.value, /•/);
  assert.equal(mobileInput.readOnly, true);

  // Lock while session revalidation is pending.
  h.window.SAMAJH_AUTH_STALE = true;
  meDeferred = null;
  const revealOne = eye.click();
  await waitFor(() => Boolean(meDeferred));
  af.lockProfile();
  meDeferred.resolve(jsonResponse({ id: 81 }));
  await revealOne;
  await flush();
  assert.equal(af.getRevealed().has("mobile"), false);
  assert.equal(mobileInput.readOnly, true);
  assert.ok(!mobileInput.value.includes("9822012345"));
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(af.getProfile(), null);

  // Account switch while revalidation is pending must also block the reveal.
  h.window.SAMAJH_AUTH_STALE = false;
  h.document.getElementById("af-passphrase").value = "correct-horse";
  await af.unlock();
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "false");
  const eye2 = findEye(h.document, "mobile");
  const mobileInput2 = findProfileInput(h.document, "mobile");
  h.window.SAMAJH_AUTH_STALE = true;
  meDeferred = null;
  const revealTwo = eye2.click();
  await waitFor(() => Boolean(meDeferred));
  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 82 } }));
  meDeferred.resolve(jsonResponse({ id: 81 }));
  await revealTwo;
  await flush();
  assert.equal(af.getRevealed().has("mobile"), false);
  assert.equal(af.getProfile(), null);
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(mobileInput2.readOnly, true);
  assert.ok(!mobileInput2.value.includes("9822012345"));
});

test("K. focus/visibility revalidation listeners are not duplicated when app auth sync is present", async () => {
  const { handler } = makeSharedAuthServer(TAB_USER_A);
  const h = bootTab(handler);
  await h.context.__bootPromise;
  await flush();
  assert.equal(h.window.listenerCount("focus"), 1);
  assert.equal(h.window.listenerCount("blur"), 1);
  assert.equal((h.document.listeners.get("visibilitychange") || []).length, 1);
  assert.equal(h.window.listenerCount("samajh:user"), 1);

  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 1 } }));
  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 2 } }));
  assert.equal(h.window.listenerCount("focus"), 1);
  assert.equal(h.window.listenerCount("blur"), 1);
  assert.equal((h.document.listeners.get("visibilitychange") || []).length, 1);
  assert.equal(h.window.listenerCount("samajh:user"), 1);

  // Standalone autofill installs its own single fallback set without app.js.
  const standalone = makeHarness();
  runAutofill(standalone.context);
  assert.equal(standalone.window.listenerCount("focus"), 1);
  assert.equal(standalone.window.listenerCount("blur"), 1);
  assert.equal((standalone.document.listeners.get("visibilitychange") || []).length, 1);
});

/* ---------------------------------------------------------------- F1–F5 regressions */

test("F1. deletion sends the confirmed id and keeps local data when the server session switched or the response is ambiguous", async () => {
  const hub = new FakeBroadcastChannelHub();
  const userA = {
    id: 7, name: "Asha", email: "asha@example.com", role: "citizen",
    lang: "en", area: "Pune", phone: "", consented: true,
  };
  const userB = {
    id: 8, name: "Bhavna", email: "bhavna@example.com", role: "citizen",
    lang: "en", area: "Nashik", phone: "", consented: true,
  };
  let serverUser = userA;
  let deleteMode = "mismatch";
  const deleteUrls = [];
  const h = makeHarness({
    broadcastHub: hub,
    fetchHandler(url, options = {}) {
      const method = (options.method || "GET").toUpperCase();
      if (url === "/api/health") {
        return jsonResponse({
          ok: true, model: "gemma-test",
          langs: { en: "English" }, roles: { citizen: "Citizen" },
        });
      }
      if (url === "/api/auth/me" && method === "GET") return jsonResponse(serverUser);
      if (url.startsWith("/api/auth/me?") && method === "DELETE") {
        deleteUrls.push(url);
        if (deleteMode === "mismatch") {
          // The shared cookie switched to B before this request was processed.
          serverUser = userB;
          return jsonResponse({ detail: "The signed-in account changed. Nothing was deleted." }, 409);
        }
        if (deleteMode === "ambiguous") return jsonResponse({ ok: true });
        return jsonResponse({ ok: true, deleted_user_id: 7 });
      }
      if (url === "/api/scans") return jsonResponse({ scans: [] });
      if (url === "/api/alerts") return jsonResponse({ alerts: [] });
      if (url === "/api/forms") return jsonResponse({ forms: [] });
      if (url === "/api/privacy") return jsonResponse({ notes: [] });
      if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
      return jsonResponse({}, 404);
    },
  });
  runApp(h.context);
  runAutofill(h.context);
  await h.context.__bootPromise;
  await flush();

  await storeEncryptedProfile(h, 8, { full_name: "Bhavna Local", mobile: "9000000008" });
  await unlockSavedProfile(h, { full_name: "Asha Local", mobile: "9000000007" });
  h.localStorage.setItem(vaultRefStorageKey(7), JSON.stringify({ userId: "7", id: 77 }));
  h.localStorage.setItem(vaultRefStorageKey(8), JSON.stringify({ userId: "8", id: 88 }));
  const blobA = h.localStorage.getItem(profileStorageKey(7));
  const blobB = h.localStorage.getItem(profileStorageKey(8));
  const deletedEvents = [];
  h.window.addEventListener("samajh:account-deleted", (e) => deletedEvents.push(e.detail));

  await h.document.getElementById("delete-account-btn").dispatch("click");
  await flush();

  assert.equal(deleteUrls.length, 1);
  assert.match(deleteUrls[0], /[?&]expected_user_id=7(?:&|$)/);
  assert.equal(h.context.__app.getState().user.id, 7);
  assert.equal(h.localStorage.getItem(profileStorageKey(7)), blobA);
  assert.equal(h.localStorage.getItem(profileStorageKey(8)), blobB);
  assert.equal(h.localStorage.getItem(vaultRefStorageKey(7)), JSON.stringify({ userId: "7", id: 77 }));
  assert.equal(h.localStorage.getItem(vaultRefStorageKey(8)), JSON.stringify({ userId: "8", id: 88 }));
  assert.deepEqual(deletedEvents, []);
  assert.equal(hub.messages.length, 0);

  // An ambiguous success response (no deleted_user_id) must also be ignored.
  serverUser = userA;
  deleteMode = "ambiguous";
  await h.document.getElementById("delete-account-btn").dispatch("click");
  await flush();
  assert.equal(deleteUrls.length, 2);
  assert.equal(h.context.__app.getState().user.id, 7);
  assert.equal(h.localStorage.getItem(profileStorageKey(7)), blobA);
  assert.equal(h.localStorage.getItem(profileStorageKey(8)), blobB);
  assert.equal(h.localStorage.getItem(vaultRefStorageKey(7)), JSON.stringify({ userId: "7", id: 77 }));
  assert.deepEqual(deletedEvents, []);
  assert.equal(hub.messages.length, 0);
});

test("F2. vault requests send the expected owner and abort without writing references when the server rejects the owner", async () => {
  // Normal path: both POST and PUT carry the expected owner header.
  const successCalls = [];
  const h = makeHarness({
    fetchHandler(url, options = {}) {
      const method = (options.method || "GET").toUpperCase();
      if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
      if (url === "/api/auth/me" && method === "GET") return jsonResponse({ id: 9, email: "sana@example.com" });
      if (url.startsWith("/api/vault/profiles")) {
        successCalls.push({ method, url, headers: options.headers || {} });
        if (url === "/api/vault/profiles" && method === "GET") {
          return jsonResponse({ owner_id: 9, profiles: [] });
        }
        if (url === "/api/vault/profiles" && method === "POST") {
          return jsonResponse({ id: 99, owner_id: 9, encrypted: true, size: 100 });
        }
        if (url === "/api/vault/profiles/99" && method === "PUT") {
          return jsonResponse({ id: 99, owner_id: 9, encrypted: true, size: 100 });
        }
      }
      return jsonResponse({}, 404);
    },
  });
  runAutofill(h.context);
  const af = h.context.__af;
  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 9 } }));
  await unlockSavedProfile(h, { mobile: "9822012345" });
  await af.saveProfile();
  await af.saveProfile();
  assert.ok(successCalls.some((c) => c.method === "POST"));
  assert.ok(successCalls.some((c) => c.method === "PUT"));
  for (const call of successCalls) {
    assert.equal(call.headers["X-Samajh-Expected-User"], "9", `${call.method} ${call.url}`);
  }
  assert.deepEqual(JSON.parse(h.localStorage.getItem(vaultRefStorageKey(9))), { userId: "9", id: 99 });

  for (const scenario of ["post", "put"]) {
    const calls = [];
    const hr = makeHarness({
      fetchHandler(url, options = {}) {
        const method = (options.method || "GET").toUpperCase();
        if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
        if (url === "/api/auth/me" && method === "GET") return jsonResponse({ id: 9, email: "sana@example.com" });
        if (url.startsWith("/api/vault/profiles")) {
          calls.push({ method, url, headers: options.headers || {} });
          // Client preflight passed as A, but the cookie is B when the write lands.
          if (url === "/api/vault/profiles" && method === "GET") {
            return jsonResponse({ owner_id: 9, profiles: [] });
          }
          if (method === "POST" || method === "PUT") {
            return jsonResponse({ detail: "The signed-in account changed. Request rejected." }, 403);
          }
        }
        return jsonResponse({}, 404);
      },
    });
    runAutofill(hr.context);
    const afr = hr.context.__af;
    hr.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 9 } }));
    await unlockSavedProfile(hr, { mobile: "9822012345", aadhaar_no: "123412341234" });
    if (scenario === "put") {
      hr.localStorage.setItem(vaultRefStorageKey(9), JSON.stringify({ userId: "9", id: 77 }));
    }
    await afr.saveProfile();
    await flush();

    const writes = calls.filter((c) => c.method === "POST" || c.method === "PUT");
    assert.equal(writes.length, 1, scenario);
    assert.equal(writes[0].headers["X-Samajh-Expected-User"], "9", scenario);
    if (scenario === "put") assert.equal(writes[0].url, "/api/vault/profiles/77");
    assert.equal(hr.localStorage.getItem(vaultRefStorageKey(9)), null, scenario);
    const kept = await decryptStoredProfile(hr, 9);
    assert.equal(kept.mobile, "9822012345", scenario);
    assert.equal(kept.aadhaar_no, "123412341234", scenario);
    assert.equal(hr.document.getElementById("af-lock-badge").dataset.locked, "true", scenario);
    assert.equal(afr.getProfile(), null, scenario);
  }
});

test("F3. a cross-tab switch during an in-flight revalidation queues a fresh request and resolves to the new account", async () => {
  const userA = {
    id: 71, name: "A", email: "a@example.com", role: "citizen",
    lang: "en", area: "Pune", phone: "", consented: true,
  };
  const userB = {
    id: 72, name: "B", email: "b@example.com", role: "citizen",
    lang: "en", area: "Nashik", phone: "", consented: true,
  };
  const meRequests = [];
  const h = makeHarness({
    fetchHandler(url, options = {}) {
      const method = (options.method || "GET").toUpperCase();
      if (url === "/api/health") {
        return jsonResponse({
          ok: true, model: "gemma-test",
          langs: { en: "English" }, roles: { citizen: "Citizen" },
        });
      }
      if (url === "/api/auth/me" && method === "GET") {
        const d = deferred();
        meRequests.push(d);
        return d.promise;
      }
      if (url === "/api/scans") return jsonResponse({ scans: [] });
      if (url === "/api/alerts") return jsonResponse({ alerts: [] });
      if (url === "/api/forms") return jsonResponse({ forms: [] });
      if (url === "/api/privacy") return jsonResponse({ privacy: [] });
      if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
      return jsonResponse({}, 404);
    },
  });
  runApp(h.context);
  await waitFor(() => meRequests.length === 1);
  meRequests[0].resolve(jsonResponse(userA));
  await h.context.__bootPromise;
  await flush();
  assert.equal(h.context.__app.getState().user.id, 71);

  const revalidating = h.context.__app.revalidateAuth();
  await waitFor(() => meRequests.length === 2);

  // Cross-tab switch to B arrives while the request for A is still pending.
  h.window.dispatchEvent({
    type: "storage",
    key: "samajh_auth_sync_v1",
    newValue: JSON.stringify({ type: "samajh:auth", event: "switch", userId: "72" }),
  });
  await flush();
  assert.equal(h.context.__app.getState().user, null);

  // The stale A response settles; a fresh request must follow automatically.
  meRequests[1].resolve(jsonResponse(userA));
  await waitFor(() => meRequests.length === 3);
  meRequests[2].resolve(jsonResponse(userB));
  const result = await revalidating;
  await flush();

  assert.equal(meRequests.length, 3);
  assert.equal(result.ok, true);
  assert.equal(result.user.id, 72);
  assert.equal(h.context.__app.getState().user.id, 72);
  assert.equal(h.window.SAMAJH_USER.id, 72);
  assert.equal(h.window.SAMAJH_AUTH_STALE, false);
});

test("F4. the standalone fallback fails closed when /api/auth/me returns a different account", async () => {
  const h = makeHarness({
    fetchHandler(url) {
      if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
      if (url === "/api/auth/me") return jsonResponse({ id: 42, email: "b@example.com" });
      return jsonResponse({}, 404);
    },
  });
  runAutofill(h.context);
  const af = h.context.__af;
  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", {
    detail: { id: 41, name: "A", email: "a@example.com" },
  }));
  await unlockSavedProfile(h, { full_name: "A Secret Name", mobile: "9822012345" });
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "false");
  assert.equal(af.getProfile().full_name, "A Secret Name");
  const aBlob = h.localStorage.getItem(profileStorageKey(41));

  // A stale unlock attempt revalidates; the server says the account is B.
  h.window.SAMAJH_AUTH_STALE = true;
  h.document.getElementById("af-passphrase").value = "correct-horse";
  await af.unlock();
  await flush();

  assert.equal(af.getProfile(), null);
  assert.equal(af.getPassphrase(), null);
  assert.equal(af.getProfileOwner(), null);
  assert.equal(af.getCurrentUser(), null);
  assert.equal(h.window.SAMAJH_USER, null);
  assert.equal(h.window.SAMAJH_AUTH_STALE, true);
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(h.document.getElementById("af-profile-fields").hidden, true);
  assert.equal(h.document.getElementById("af-fields-grid").innerHTML, "");
  assert.equal(h.document.getElementById("af-print-host").innerHTML, "");
  assert.ok(Object.values(af.collectProfileValues()).every((v) => v === ""));
  for (const field of ["full_name", "mobile"]) {
    const input = findProfileInput(h.document, field);
    assert.ok(!String(input.value).includes(field === "full_name" ? "A Secret Name" : "9822012345"));
  }
  // The encrypted record stays on disk for the correct account to reopen later.
  assert.equal(h.localStorage.getItem(profileStorageKey(41)), aBlob);

  // Any further unlock with A's passphrase stays rejected until identity resolves.
  h.document.getElementById("af-passphrase").value = "correct-horse";
  await af.unlock();
  await flush();
  assert.equal(af.getProfile(), null);
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(h.window.SAMAJH_AUTH_STALE, true);
});

test("F5. malformed legacy vault references are preserved on cleanup while valid matching refs still migrate", async () => {
  const legacyKey = "samajh_af_vault_ref_v1";
  const preserved = [
    JSON.stringify({ userId: "51", id: "abc" }),
    JSON.stringify({ userId: "51", id: 0 }),
    JSON.stringify({ userId: "51" }),
    JSON.stringify({ userId: "51", id: { bad: true } }),
    JSON.stringify({ userId: "52", id: 77 }),
    "{not-json",
  ];
  for (const raw of preserved) {
    const h = makeHarness({ initialStorage: { [legacyKey]: raw } });
    runAutofill(h.context);
    const af = h.context.__af;
    h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 51 } }));
    h.localStorage.setItem(vaultRefStorageKey(51), JSON.stringify({ userId: "51", id: 77 }));

    af.clearVaultRef(51);
    assert.equal(h.localStorage.getItem(vaultRefStorageKey(51)), null);
    assert.equal(h.localStorage.getItem(legacyKey), raw, `clear: ${raw}`);

    h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: null }));
    assert.equal(h.localStorage.getItem(legacyKey), raw, `logout: ${raw}`);

    h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 51 } }));
    h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 52 } }));
    assert.equal(h.localStorage.getItem(legacyKey), raw, `switch: ${raw}`);

    assert.equal(af.readVaultRef(51), null, `read: ${raw}`);
    assert.equal(h.localStorage.getItem(legacyKey), raw, `read preserved: ${raw}`);
  }

  // Valid matching legacy reference still migrates to the v2 per-owner key.
  const h2 = makeHarness({
    initialStorage: { [legacyKey]: JSON.stringify({ userId: "53", id: 88 }) },
  });
  runAutofill(h2.context);
  const af2 = h2.context.__af;
  h2.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 53 } }));
  const migrated = af2.readVaultRef(53);
  assert.equal(migrated.userId, "53");
  assert.equal(migrated.id, 88);
  assert.equal(h2.localStorage.getItem(legacyKey), null);
  assert.deepEqual(JSON.parse(h2.localStorage.getItem(vaultRefStorageKey(53))), { userId: "53", id: 88 });

  // A valid matching legacy reference is still cleaned up by logout.
  const h3 = makeHarness({
    initialStorage: { [legacyKey]: JSON.stringify({ userId: "54", id: 89 }) },
  });
  runAutofill(h3.context);
  h3.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 54 } }));
  h3.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: null }));
  assert.equal(h3.localStorage.getItem(legacyKey), null);
});

/* ---------------------------------------------------------------- Review 2 regressions */

test("F6. vault 403, owner mismatch and missing owner_id invalidate local identity and block sensitive actions", async () => {
  const scenarios = [
    { name: "list-403", mode: "list403" },
    { name: "put-403", mode: "put403" },
    { name: "list-missing-owner", mode: "listMissingOwner" },
    { name: "post-missing-owner", mode: "postMissingOwner" },
    { name: "put-missing-owner", mode: "putMissingOwner" },
    { name: "put-wrong-owner", mode: "putWrongOwner" },
  ];
  for (const scenario of scenarios) {
    const vaultCalls = [];
    const h = makeHarness({
      fetchHandler(url, options = {}) {
        const method = (options.method || "GET").toUpperCase();
        if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
        if (url === "/api/auth/me" && method === "GET") return jsonResponse({ id: 31 });
        if (url === "/api/vault/profiles" && method === "GET") {
          vaultCalls.push({ method, url });
          if (scenario.mode === "list403") {
            return jsonResponse({ detail: "The signed-in account changed. Request rejected." }, 403);
          }
          if (scenario.mode === "listMissingOwner") {
            return jsonResponse({ profiles: [], encrypted: true });
          }
          return jsonResponse({ owner_id: 31, profiles: [] });
        }
        if (url === "/api/vault/profiles" && method === "POST") {
          vaultCalls.push({ method, url });
          if (scenario.mode === "postMissingOwner") {
            return jsonResponse({ id: 44, encrypted: true, size: 100 });
          }
          return jsonResponse({ id: 44, owner_id: 31, encrypted: true, size: 100 });
        }
        if (url === "/api/vault/profiles/44" && method === "PUT") {
          vaultCalls.push({ method, url });
          if (scenario.mode === "put403") {
            return jsonResponse({ detail: "The signed-in account changed. Request rejected." }, 403);
          }
          if (scenario.mode === "putMissingOwner") {
            return jsonResponse({ id: 44, encrypted: true, size: 100 });
          }
          if (scenario.mode === "putWrongOwner") {
            return jsonResponse({ id: 44, owner_id: 32, encrypted: true, size: 100 });
          }
          return jsonResponse({ id: 44, owner_id: 31, encrypted: true, size: 100 });
        }
        return jsonResponse({}, 404);
      },
    });
    runAutofill(h.context);
    const af = h.context.__af;
    h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 31, name: "Asha" } }));
    await unlockSavedProfile(h, {
      full_name: "Asha Secret", mobile: "9822012345", aadhaar_no: "123412341234",
    });
    if (scenario.mode === "put403" || scenario.mode === "putMissingOwner" || scenario.mode === "putWrongOwner") {
      h.localStorage.setItem(vaultRefStorageKey(31), JSON.stringify({ userId: "31", id: 44 }));
    }
    // Another account's encrypted record and cached reference must survive.
    await storeEncryptedProfile(h, 32, { full_name: "Bhavna Secret", mobile: "9000011111" });
    h.localStorage.setItem(vaultRefStorageKey(32), JSON.stringify({ userId: "32", id: 55 }));
    const aBlob = h.localStorage.getItem(profileStorageKey(31));
    const bBlob = h.localStorage.getItem(profileStorageKey(32));
    const bRef = h.localStorage.getItem(vaultRefStorageKey(32));
    const oldEye = findEye(h.document, "mobile");
    const oldInput = findProfileInput(h.document, "mobile");

    await af.saveProfile();
    await flush();

    assert.equal(af.getCurrentUser(), null, scenario.name);
    assert.equal(h.window.SAMAJH_USER, null, scenario.name);
    assert.equal(h.window.SAMAJH_AUTH_STALE, true, scenario.name);
    assert.equal(af.getProfile(), null, scenario.name);
    assert.equal(af.getPassphrase(), null, scenario.name);
    assert.equal(af.getProfileOwner(), null, scenario.name);
    assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true", scenario.name);
    assert.equal(h.document.getElementById("af-profile-fields").hidden, true, scenario.name);
    assert.equal(h.document.getElementById("af-fields-grid").innerHTML, "", scenario.name);
    assert.equal(h.document.getElementById("af-print-host").innerHTML, "", scenario.name);
    assert.ok(Object.values(af.collectProfileValues()).every((v) => v === ""), scenario.name);
    assert.ok(!String(oldInput.value).includes("9822012345"), scenario.name);
    // Encrypted per-account profiles are preserved; only A's cached vault ref is cleared.
    const storedA = h.localStorage.getItem(profileStorageKey(31));
    assert.ok(storedA, scenario.name);
    assert.equal(h.localStorage.getItem(profileStorageKey(32)), bBlob, scenario.name);
    assert.equal(h.localStorage.getItem(vaultRefStorageKey(31)), null, scenario.name);
    assert.equal(h.localStorage.getItem(vaultRefStorageKey(32)), bRef, scenario.name);
    const keptA = await decryptStoredProfile(h, 31);
    assert.equal(keptA.mobile, "9822012345", scenario.name);

    // Old identity cannot unlock again and every sensitive action stays blocked.
    const beforeVaultCalls = vaultCalls.length;
    const copied = [];
    const blobs = [];
    let prints = 0;
    h.sandbox.navigator.clipboard.writeText = async (text) => { copied.push(String(text)); };
    h.sandbox.URL.createObjectURL = (blob) => { blobs.push(blob); return "blob:test"; };
    h.window.print = () => { prints += 1; };
    h.document.getElementById("af-passphrase").value = "correct-horse";
    await af.unlock();
    await oldEye.click();
    await af.copyValues();
    await af.printSheet();
    await af.downloadValues();
    await af.saveProfile();
    await flush();

    assert.equal(af.getProfile(), null, scenario.name);
    assert.equal(af.getRevealed().size, 0, scenario.name);
    assert.equal(copied.length, 0, scenario.name);
    assert.equal(prints, 0, scenario.name);
    assert.equal(blobs.length, 0, scenario.name);
    assert.equal(vaultCalls.length, beforeVaultCalls, scenario.name);
    assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true", scenario.name);
    assert.equal(h.window.SAMAJH_AUTH_STALE, true, scenario.name);
    assert.equal(h.localStorage.getItem(profileStorageKey(31)), storedA, scenario.name);
    const bStill = await decryptStoredProfile(h, 32);
    assert.equal(bStill.mobile, "9000011111", scenario.name);
  }
});

test("F7. fallback authentication failures keep identity stale/locked and allow fresh host recovery", async () => {
  async function setup(meBehavior) {
    let mode = meBehavior;
    const h = makeHarness({
      fetchHandler(url) {
        if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
        if (url === "/api/auth/me") {
          if (mode === "network") return Promise.reject(new Error("offline"));
          if (mode === "401") return jsonResponse({ detail: "expired" }, 401);
          if (mode === "malformed-json") {
            return {
              ok: true, status: 200,
              async json() { throw new SyntaxError("bad json"); },
            };
          }
          if (mode === "missing-id") return jsonResponse({ email: "a@example.com" });
          if (mode === "invalid-id") return jsonResponse({ id: "0", email: "a@example.com" });
          if (mode === "different-user") return jsonResponse({ id: 42, email: "b@example.com" });
          if (mode === "ok-b") return jsonResponse({ id: 42, email: "b@example.com" });
          return jsonResponse({ id: 41, email: "a@example.com" });
        }
        return jsonResponse({}, 404);
      },
    });
    runAutofill(h.context);
    const af = h.context.__af;
    h.window.dispatchEvent(new FakeCustomEvent("samajh:user", { detail: { id: 41, name: "A" } }));
    await unlockSavedProfile(h, { full_name: "A Secret", mobile: "9822012345" });
    h.localStorage.setItem(vaultRefStorageKey(41), JSON.stringify({ userId: "41", id: 71 }));
    const blobA = h.localStorage.getItem(profileStorageKey(41));
    return { h, af, blobA, setMode: (m) => { mode = m; } };
  }

  for (const failure of ["401", "malformed-json", "missing-id", "invalid-id", "network", "different-user"]) {
    const { h, af, blobA } = await setup(failure);
    h.window.SAMAJH_AUTH_STALE = true;
    h.document.getElementById("af-passphrase").value = "correct-horse";
    await af.unlock();
    await flush();

    assert.equal(h.window.SAMAJH_AUTH_STALE, true, failure);
    assert.equal(af.getProfile(), null, failure);
    assert.equal(af.getPassphrase(), null, failure);
    assert.equal(af.getProfileOwner(), null, failure);
    assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true", failure);
    assert.equal(h.document.getElementById("af-fields-grid").innerHTML, "", failure);
    assert.equal(h.document.getElementById("af-print-host").innerHTML, "", failure);
    assert.ok(Object.values(af.collectProfileValues()).every((v) => v === ""), failure);
    assert.equal(h.localStorage.getItem(profileStorageKey(41)), blobA, failure);
    if (failure === "401" || failure === "different-user") {
      assert.equal(af.getCurrentUser(), null, failure);
      assert.equal(h.window.SAMAJH_USER, null, failure);
      assert.equal(h.localStorage.getItem(vaultRefStorageKey(41)), null, failure);
    } else {
      // Unknown server identity keeps the local identity stored but never fresh.
      assert.equal(af.getCurrentUser().id, 41, failure);
      assert.equal(h.window.SAMAJH_USER.id, 41, failure);
    }

    let copied = 0;
    let blobs = 0;
    let prints = 0;
    h.sandbox.navigator.clipboard.writeText = async () => { copied += 1; };
    h.sandbox.URL.createObjectURL = () => { blobs += 1; return "blob:test"; };
    h.window.print = () => { prints += 1; };
    await af.copyValues();
    await af.printSheet();
    await af.downloadValues();
    await af.saveProfile();
    await flush();
    assert.equal(copied, 0, failure);
    assert.equal(blobs, 0, failure);
    assert.equal(prints, 0, failure);
    assert.equal(af.getProfile(), null, failure);
    assert.equal(h.window.SAMAJH_AUTH_STALE, true, failure);
  }

  // Successful recovery only after the host resolves the actual account and
  // the fallback confirms it. Previous encrypted records remain intact.
  const { h, af, blobA, setMode } = await setup("different-user");
  await storeEncryptedProfile(h, 42, { full_name: "B Secret", mobile: "9000011111" });
  const blobB = h.localStorage.getItem(profileStorageKey(42));
  h.window.SAMAJH_AUTH_STALE = true;
  h.document.getElementById("af-passphrase").value = "correct-horse";
  await af.unlock();
  await flush();
  assert.equal(af.getCurrentUser(), null);
  assert.equal(h.window.SAMAJH_AUTH_STALE, true);
  assert.equal(h.localStorage.getItem(profileStorageKey(41)), blobA);
  assert.equal(h.localStorage.getItem(profileStorageKey(42)), blobB);

  // Host resolves the freshly authenticated account as B, and the server agrees.
  setMode("ok-b");
  h.window.dispatchEvent(new FakeCustomEvent("samajh:user", {
    detail: { id: 42, name: "B", email: "b@example.com" },
  }));
  h.document.getElementById("af-passphrase").value = "correct-horse";
  await af.unlock();
  await flush();
  assert.equal(h.window.SAMAJH_AUTH_STALE, false);
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "false");
  assert.equal(af.getProfileOwner(), "42");
  assert.equal(af.getProfile().full_name, "B Secret");
  assert.equal(h.localStorage.getItem(profileStorageKey(41)), blobA);
  assert.equal(h.localStorage.getItem(profileStorageKey(42)), blobB);
});

test("F3b. multiple cross-tab auth events during one in-flight revalidation coalesce into one follow-up", async () => {
  const userA = {
    id: 71, name: "A", email: "a@example.com", role: "citizen",
    lang: "en", area: "Pune", phone: "", consented: true,
  };
  const userB = {
    id: 72, name: "B", email: "b@example.com", role: "citizen",
    lang: "en", area: "Nashik", phone: "", consented: true,
  };
  const meRequests = [];
  const h = makeHarness({
    fetchHandler(url, options = {}) {
      const method = (options.method || "GET").toUpperCase();
      if (url === "/api/health") {
        return jsonResponse({
          ok: true, model: "gemma-test",
          langs: { en: "English" }, roles: { citizen: "Citizen" },
        });
      }
      if (url === "/api/auth/me" && method === "GET") {
        const d = deferred();
        meRequests.push(d);
        return d.promise;
      }
      if (url === "/api/scans") return jsonResponse({ scans: [] });
      if (url === "/api/alerts") return jsonResponse({ alerts: [] });
      if (url === "/api/forms") return jsonResponse({ forms: [] });
      if (url === "/api/privacy") return jsonResponse({ privacy: [] });
      if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
      return jsonResponse({}, 404);
    },
  });
  runApp(h.context);
  await waitFor(() => meRequests.length === 1);
  meRequests[0].resolve(jsonResponse(userA));
  await h.context.__bootPromise;
  await flush();
  assert.equal(h.context.__app.getState().user.id, 71);

  const revalidating = h.context.__app.revalidateAuth();
  await waitFor(() => meRequests.length === 2);
  // Three cross-tab switch notifications arrive while the first request hangs.
  for (const remoteId of ["72", "72", "73"]) {
    h.window.dispatchEvent({
      type: "storage",
      key: "samajh_auth_sync_v1",
      newValue: JSON.stringify({ type: "samajh:auth", event: "switch", userId: remoteId }),
    });
  }
  await flush();
  assert.equal(h.context.__app.getState().user, null);
  assert.equal(meRequests.length, 2, "extra events must not start parallel requests");

  // The stale response settles and exactly one follow-up request runs.
  meRequests[1].resolve(jsonResponse(userA));
  await waitFor(() => meRequests.length === 3);
  await flush();
  assert.equal(meRequests.length, 3);
  meRequests[2].resolve(jsonResponse(userB));
  const result = await revalidating;
  await flush();

  assert.equal(result.ok, true);
  assert.equal(result.user.id, 72);
  assert.equal(h.context.__app.getState().user.id, 72);
  assert.equal(h.window.SAMAJH_USER.id, 72);
  assert.equal(h.window.SAMAJH_AUTH_STALE, false);
  assert.equal(meRequests.length, 3);
});

test("F1b. malformed, lost, or rejected deletion responses keep local data and emit no deletion event", async () => {
  const userA = {
    id: 7, name: "Asha", email: "asha@example.com", role: "citizen",
    lang: "en", area: "Pune", phone: "", consented: true,
  };
  let deleteMode = "malformed";
  const h = makeHarness({
    fetchHandler(url, options = {}) {
      const method = (options.method || "GET").toUpperCase();
      if (url === "/api/health") {
        return jsonResponse({
          ok: true, model: "gemma-test",
          langs: { en: "English" }, roles: { citizen: "Citizen" },
        });
      }
      if (url === "/api/auth/me" && method === "GET") return jsonResponse(userA);
      if (url.startsWith("/api/auth/me?") && method === "DELETE") {
        if (deleteMode === "malformed") {
          return { ok: true, status: 200, async json() { throw new SyntaxError("bad"); } };
        }
        if (deleteMode === "lost") return Promise.reject(new Error("network lost"));
        if (deleteMode === "rejected") {
          return jsonResponse({ detail: "The signed-in account changed. Nothing was deleted." }, 403);
        }
        return jsonResponse({ ok: true, deleted_user_id: 7 });
      }
      if (url === "/api/scans") return jsonResponse({ scans: [] });
      if (url === "/api/alerts") return jsonResponse({ alerts: [] });
      if (url === "/api/forms") return jsonResponse({ forms: [] });
      if (url === "/api/privacy") return jsonResponse({ notes: [] });
      if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
      return jsonResponse({}, 404);
    },
  });
  runApp(h.context);
  runAutofill(h.context);
  await h.context.__bootPromise;
  await flush();
  await unlockSavedProfile(h, { full_name: "Asha Local", mobile: "9000000007" });
  h.localStorage.setItem(vaultRefStorageKey(7), JSON.stringify({ userId: "7", id: 77 }));
  h.localStorage.setItem("samajh_af_vault_ref_v1", JSON.stringify({ userId: "7", id: 77 }));
  const blob = h.localStorage.getItem(profileStorageKey(7));
  const deletedEvents = [];
  h.window.addEventListener("samajh:account-deleted", (e) => deletedEvents.push(e.detail));

  for (const mode of ["malformed", "lost", "rejected"]) {
    deleteMode = mode;
    await h.document.getElementById("delete-account-btn").dispatch("click");
    await flush();
    assert.equal(h.context.__app.getState().user.id, 7, mode);
    assert.equal(h.window.SAMAJH_USER.id, 7, mode);
    assert.equal(h.localStorage.getItem(profileStorageKey(7)), blob, mode);
    assert.equal(h.localStorage.getItem(vaultRefStorageKey(7)), JSON.stringify({ userId: "7", id: 77 }), mode);
    assert.equal(h.localStorage.getItem("samajh_af_vault_ref_v1"), JSON.stringify({ userId: "7", id: 77 }), mode);
    assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "false", mode);
    assert.deepEqual(deletedEvents, [], mode);
  }
});

test("F5b. legacy vault reference is preserved on failed deletion and cleaned only on successful deletion", async () => {
  const userA = {
    id: 7, name: "Asha", email: "asha@example.com", role: "citizen",
    lang: "en", area: "Pune", phone: "", consented: true,
  };
  let deleteStatus = 500;
  const legacyKey = "samajh_af_vault_ref_v1";
  const h = makeHarness({
    initialStorage: { [legacyKey]: JSON.stringify({ userId: "7", id: 77 }) },
    fetchHandler(url, options = {}) {
      const method = (options.method || "GET").toUpperCase();
      if (url === "/api/health") {
        return jsonResponse({
          ok: true, model: "gemma-test",
          langs: { en: "English" }, roles: { citizen: "Citizen" },
        });
      }
      if (url === "/api/auth/me" && method === "GET") return jsonResponse(userA);
      if (url.startsWith("/api/auth/me?") && method === "DELETE") {
        if (deleteStatus !== 200) return jsonResponse({ detail: "Deletion failed." }, deleteStatus);
        return jsonResponse({ ok: true, deleted_user_id: 7 });
      }
      if (url === "/api/scans") return jsonResponse({ scans: [] });
      if (url === "/api/alerts") return jsonResponse({ alerts: [] });
      if (url === "/api/forms") return jsonResponse({ forms: [] });
      if (url === "/api/privacy") return jsonResponse({ notes: [] });
      if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
      return jsonResponse({}, 404);
    },
  });
  runApp(h.context);
  runAutofill(h.context);
  await h.context.__bootPromise;
  await flush();
  await unlockSavedProfile(h, { full_name: "Asha Local", mobile: "9000000007" });
  await storeEncryptedProfile(h, 8, { full_name: "Bhavna Local", mobile: "9000000008" });
  h.localStorage.setItem(vaultRefStorageKey(7), JSON.stringify({ userId: "7", id: 77 }));
  const blob7 = h.localStorage.getItem(profileStorageKey(7));
  const blob8 = h.localStorage.getItem(profileStorageKey(8));
  const deletedEvents = [];
  h.window.addEventListener("samajh:account-deleted", (e) => deletedEvents.push(e.detail));

  // Failed deletion preserves every local record and the legacy reference.
  await h.document.getElementById("delete-account-btn").dispatch("click");
  await flush();
  assert.equal(h.localStorage.getItem(legacyKey), JSON.stringify({ userId: "7", id: 77 }));
  assert.equal(h.localStorage.getItem(vaultRefStorageKey(7)), JSON.stringify({ userId: "7", id: 77 }));
  assert.equal(h.localStorage.getItem(profileStorageKey(7)), blob7);
  assert.equal(h.localStorage.getItem(profileStorageKey(8)), blob8);
  assert.deepEqual(deletedEvents, []);

  // A malformed/wrong-owner legacy reference is preserved even on success.
  h.localStorage.setItem(legacyKey, JSON.stringify({ userId: "8", id: 88 }));
  deleteStatus = 200;
  await h.document.getElementById("delete-account-btn").dispatch("click");
  await flush();
  assert.equal(deletedEvents.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(deletedEvents)), [{ userId: "7" }]);
  assert.equal(h.localStorage.getItem(profileStorageKey(7)), null);
  assert.equal(h.localStorage.getItem(vaultRefStorageKey(7)), null);
  assert.equal(h.localStorage.getItem(profileStorageKey(8)), blob8);
  assert.equal(h.localStorage.getItem(legacyKey), JSON.stringify({ userId: "8", id: 88 }));

  // A valid legacy reference for the deleted account is cleaned on success.
  const h2 = makeHarness({
    initialStorage: { [legacyKey]: JSON.stringify({ userId: "9", id: 99 }) },
    fetchHandler(url, options = {}) {
      const method = (options.method || "GET").toUpperCase();
      if (url === "/api/health") {
        return jsonResponse({
          ok: true, model: "gemma-test",
          langs: { en: "English" }, roles: { citizen: "Citizen" },
        });
      }
      if (url === "/api/auth/me" && method === "GET") {
        return jsonResponse({ ...userA, id: 9, email: "nine@example.com" });
      }
      if (url.startsWith("/api/auth/me?") && method === "DELETE") {
        return jsonResponse({ ok: true, deleted_user_id: 9 });
      }
      if (url === "/api/scans") return jsonResponse({ scans: [] });
      if (url === "/api/alerts") return jsonResponse({ alerts: [] });
      if (url === "/api/forms") return jsonResponse({ forms: [] });
      if (url === "/api/privacy") return jsonResponse({ notes: [] });
      if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
      return jsonResponse({}, 404);
    },
  });
  runApp(h2.context);
  runAutofill(h2.context);
  await h2.context.__bootPromise;
  await flush();
  await unlockSavedProfile(h2, { full_name: "Nine Local", mobile: "9000000009" });
  assert.equal(h2.localStorage.getItem(legacyKey), JSON.stringify({ userId: "9", id: 99 }));
  await h2.document.getElementById("delete-account-btn").dispatch("click");
  await flush();
  assert.equal(h2.localStorage.getItem(legacyKey), null);
  assert.equal(h2.localStorage.getItem(profileStorageKey(9)), null);
});

/* ---------------------------------------------------------------- final host identity handoff regressions */

function makeFinalRepairServer({ initialUser, deferMe = false }) {
  const state = {
    user: initialUser,
    deferNextMe: deferMe,
    meRequests: [],
    meCallCount: 0,
    putDeferred: null,
    putCalls: [],
  };
  function handler(url, options = {}) {
    const method = (options.method || "GET").toUpperCase();
    if (url === "/api/health") {
      return jsonResponse({
        ok: true, model: "gemma-test",
        langs: { en: "English" }, roles: { citizen: "Citizen", farmer: "Farmer" },
      });
    }
    if (url === "/api/auth/me" && method === "GET") {
      state.meCallCount += 1;
      if (state.deferNextMe) {
        state.deferNextMe = false;
        const d = deferred();
        state.meRequests.push(d);
        return d.promise;
      }
      return state.user
        ? jsonResponse(state.user)
        : jsonResponse({ detail: "Please sign in." }, 401);
    }
    if (url === "/api/vault/profiles/77" && method === "PUT") {
      state.putCalls.push({ method, url });
      const d = deferred();
      state.putDeferred = d;
      return d.promise;
    }
    if (url === "/api/scans") return jsonResponse({ scans: [] });
    if (url === "/api/alerts") return jsonResponse({ alerts: [] });
    if (url === "/api/forms") return jsonResponse({ forms: [] });
    if (url === "/api/privacy") return jsonResponse({ notes: [] });
    if (url === "/api/autofill/templates") return jsonResponse({ templates: [], count: 0 });
    if (url === "/api/applications") return jsonResponse({ applications: [] });
    if (url.startsWith("/api/recommendations")) return jsonResponse({ for_you: [], also_useful: [] });
    return jsonResponse({}, 404);
  }
  return { state, handler };
}

test("Test A. stale host revalidation cannot restore the invalidated account", async () => {
  const userA = {
    id: 101, name: "Asha Rao", email: "a@example.com", role: "citizen",
    lang: "en", area: "Pune", phone: "", consented: true,
  };
  const { state, handler } = makeFinalRepairServer({ initialUser: userA, deferMe: true });
  const h = makeHarness({ fetchHandler: handler });
  runApp(h.context);
  runAutofill(h.context);

  await waitFor(() => state.meRequests.length === 1);
  state.meRequests[0].resolve(jsonResponse(userA));
  await h.context.__bootPromise;
  await flush();
  await unlockSavedProfile(h, {
    full_name: "Asha Secret", mobile: "9822012345", aadhaar_no: "123412341234",
  });
  h.localStorage.setItem(vaultRefStorageKey(101), JSON.stringify({ userId: "101", id: 77 }));
  assert.equal(h.context.__app.getState().user.id, 101);
  assert.equal(h.window.SAMAJH_USER.id, 101);

  // Host revalidation is in flight when Auto-fill confirms an identity failure.
  state.deferNextMe = true;
  const revalidating = h.context.__app.revalidateAuth();
  await waitFor(() => state.meRequests.length === 2);
  h.context.__af.invalidateIdentity(101);
  await flush();

  assert.equal(h.context.__app.getState().user, null);
  assert.equal(h.window.SAMAJH_USER, null);
  assert.equal(h.window.SAMAJH_AUTH_STALE, true);
  assert.equal(h.context.__af.getCurrentUser(), null);
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(state.meRequests.length, 2, "follow-up waits for the in-flight request");

  // Every sensitive action remains blocked while identity is stale.
  let copied = 0;
  let blobs = 0;
  let prints = 0;
  h.sandbox.navigator.clipboard.writeText = async () => { copied += 1; };
  h.sandbox.URL.createObjectURL = () => { blobs += 1; return "blob:test"; };
  h.window.print = () => { prints += 1; };
  h.document.getElementById("af-passphrase").value = "correct-horse";
  await h.context.__af.unlock();
  await h.context.__af.copyValues();
  await h.context.__af.printSheet();
  await h.context.__af.downloadValues();
  assert.equal(copied, 0);
  assert.equal(blobs, 0);
  assert.equal(prints, 0);
  assert.equal(h.context.__af.getProfile(), null);
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true");

  // The older request resolves with A. It must be discarded and a fresh
  // verification must follow automatically.
  state.deferNextMe = true;
  state.meRequests[1].resolve(jsonResponse(userA));
  await waitFor(() => state.meRequests.length === 3);
  await flush();
  assert.equal(h.context.__app.getState().user, null);
  assert.equal(h.window.SAMAJH_USER, null);
  assert.equal(h.window.SAMAJH_AUTH_STALE, true);
  assert.equal(h.context.__af.getCurrentUser(), null);
  assert.equal(h.context.__af.getProfile(), null);
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true");

  // Fresh verification fails closed and still never restores A.
  state.meRequests[2].resolve(jsonResponse({ detail: "expired" }, 401));
  const result = await revalidating;
  await flush();
  assert.equal(result.ok, false);
  assert.equal(h.context.__app.getState().user, null);
  assert.equal(h.window.SAMAJH_USER, null);
  assert.equal(h.window.SAMAJH_AUTH_STALE, true);
  assert.equal(h.context.__af.getProfile(), null);
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true");
});

test("Test B. vault 403 immediately triggers fresh host revalidation and restores only B", async () => {
  const userA = {
    id: 101, name: "Asha Rao", email: "a@example.com", role: "citizen",
    lang: "en", area: "Pune", phone: "", consented: true,
  };
  const userB = {
    id: 202, name: "Bhavna Shah", email: "b@example.com", role: "farmer",
    lang: "en", area: "Nashik", phone: "", consented: true,
  };
  const { state, handler } = makeFinalRepairServer({ initialUser: userA });
  const h = makeHarness({ fetchHandler: handler });
  runApp(h.context);
  runAutofill(h.context);
  await h.context.__bootPromise;
  await flush();

  await unlockSavedProfile(h, {
    full_name: "Asha Secret", mobile: "9822012345", aadhaar_no: "123412341234",
  });
  const blobA = h.localStorage.getItem(profileStorageKey(101));
  await storeEncryptedProfile(h, 202, {
    full_name: "Bhavna Secret", mobile: "9000011111", aadhaar_no: "432187651111",
  });
  const blobB = h.localStorage.getItem(profileStorageKey(202));
  h.localStorage.setItem(vaultRefStorageKey(101), JSON.stringify({ userId: "101", id: 77 }));

  const saving = h.context.__af.saveProfile();
  await waitFor(() => Boolean(state.putDeferred));
  assert.equal(state.putCalls.length, 1);
  const focusListeners = h.window.listenerCount("focus");
  const blurListeners = h.window.listenerCount("blur");
  const visibilityListeners = (h.document.listeners.get("visibilitychange") || []).length;

  // The cookie switched to B before this write landed, so the vault rejects it.
  state.user = userB;
  state.deferNextMe = true;
  state.putDeferred.resolve(jsonResponse({ detail: "The signed-in account changed. Request rejected." }, 403));
  await saving;
  await waitFor(() => state.meRequests.length === 1);
  await flush();

  // Host has invalidated A synchronously and started one fresh verification,
  // without any focus/visibility event.
  assert.equal(h.context.__app.getState().user, null);
  assert.equal(h.window.SAMAJH_USER, null);
  assert.equal(h.window.SAMAJH_AUTH_STALE, true);
  assert.equal(h.context.__af.getCurrentUser(), null);
  assert.equal(h.context.__af.getProfile(), null);
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.notEqual(h.document.getElementById("account-label").textContent, "Asha Rao");
  assert.equal(state.meRequests.length, 1);
  assert.equal(h.window.listenerCount("focus"), focusListeners);
  assert.equal(h.window.listenerCount("blur"), blurListeners);
  assert.equal((h.document.listeners.get("visibilitychange") || []).length, visibilityListeners);
  assert.equal(h.localStorage.getItem(vaultRefStorageKey(101)), null);
  const blobAAfterSave = h.localStorage.getItem(profileStorageKey(101));
  assert.ok(blobAAfterSave);
  assert.equal(h.localStorage.getItem(profileStorageKey(202)), blobB);

  // B is restored only when the fresh server response resolves.
  state.meRequests[0].resolve(jsonResponse(userB));
  await waitFor(() => Boolean(h.context.__app.getState().user && h.context.__app.getState().user.id === 202));
  await flush();
  assert.equal(h.context.__app.getState().user.id, 202);
  assert.equal(h.window.SAMAJH_USER.id, 202);
  assert.equal(h.window.SAMAJH_AUTH_STALE, false);
  assert.equal(h.document.getElementById("account-label").textContent, "Bhavna Shah");
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(h.context.__af.getProfile(), null);

  // A's encrypted profile is preserved under A only and remains isolated from B.
  assert.equal(h.localStorage.getItem(profileStorageKey(101)), blobAAfterSave);
  assert.equal(h.localStorage.getItem(profileStorageKey(202)), blobB);
  const decryptedA = await decryptStoredProfile(h, 101);
  const decryptedB = await decryptStoredProfile(h, 202);
  assert.equal(decryptedA.full_name, "Asha Secret");
  assert.equal(decryptedA.mobile, "9822012345");
  assert.equal(decryptedB.full_name, "Bhavna Secret");
  await assert.rejects(() => h.context.__af.decryptProfile(
    "correct-horse", JSON.parse(blobAAfterSave).bundle, "202",
  ));
});

test("Test C. expired fresh verification leaves host and Auto-fill signed out and stale", async () => {
  const userA = {
    id: 101, name: "Asha Rao", email: "a@example.com", role: "citizen",
    lang: "en", area: "Pune", phone: "", consented: true,
  };
  const { state, handler } = makeFinalRepairServer({ initialUser: userA });
  const h = makeHarness({ fetchHandler: handler });
  runApp(h.context);
  runAutofill(h.context);
  await h.context.__bootPromise;
  await flush();

  await unlockSavedProfile(h, {
    full_name: "Asha Secret", mobile: "9822012345",
  });
  const blobA = h.localStorage.getItem(profileStorageKey(101));
  h.localStorage.setItem(vaultRefStorageKey(101), JSON.stringify({ userId: "101", id: 77 }));

  state.user = null;
  state.deferNextMe = true;
  h.context.__af.invalidateIdentity(101);
  await waitFor(() => state.meRequests.length === 1);
  await flush();
  assert.equal(h.context.__app.getState().user, null);
  assert.equal(h.window.SAMAJH_AUTH_STALE, true);

  // Fresh host verification returns 401.
  state.meRequests[0].resolve(jsonResponse({ detail: "Your session has expired." }, 401));
  await flush();
  await flush();

  assert.equal(h.context.__app.getState().user, null);
  assert.equal(h.window.SAMAJH_USER, null);
  assert.equal(h.window.SAMAJH_AUTH_STALE, true);
  assert.equal(h.context.__af.getCurrentUser(), null);
  assert.equal(h.context.__af.getProfile(), null);
  assert.equal(h.context.__af.getPassphrase(), null);
  assert.equal(h.document.getElementById("af-lock-badge").dataset.locked, "true");
  assert.equal(h.document.getElementById("account-label").textContent, "Sign in");
  assert.equal(h.localStorage.getItem(vaultRefStorageKey(101)), null);
  assert.equal(h.localStorage.getItem(profileStorageKey(101)), blobA);
  assert.equal((await decryptStoredProfile(h, 101)).full_name, "Asha Secret");

  // No retry loop and no restoration of the old identity.
  const callsAfterFailure = state.meCallCount;
  await flush();
  assert.equal(state.meCallCount, callsAfterFailure);
  h.document.getElementById("af-passphrase").value = "correct-horse";
  await h.context.__af.unlock();
  await flush();
  assert.equal(h.context.__af.getProfile(), null);
  assert.equal(h.window.SAMAJH_USER, null);
  assert.equal(h.window.SAMAJH_AUTH_STALE, true);
  assert.equal(state.meCallCount, callsAfterFailure);
});

test("Test D. repeated invalidations during in-flight revalidation coalesce and never loop", async () => {
  const userA = {
    id: 101, name: "Asha Rao", email: "a@example.com", role: "citizen",
    lang: "en", area: "Pune", phone: "", consented: true,
  };
  const userB = {
    id: 202, name: "Bhavna Shah", email: "b@example.com", role: "farmer",
    lang: "en", area: "Nashik", phone: "", consented: true,
  };
  const { state, handler } = makeFinalRepairServer({ initialUser: userA, deferMe: true });
  const h = makeHarness({ fetchHandler: handler });
  runApp(h.context);
  runAutofill(h.context);
  await waitFor(() => state.meRequests.length === 1);
  state.meRequests[0].resolve(jsonResponse(userA));
  await h.context.__bootPromise;
  await flush();
  await unlockSavedProfile(h, { full_name: "Asha Secret", mobile: "9822012345" });

  state.deferNextMe = true;
  const revalidating = h.context.__app.revalidateAuth();
  await waitFor(() => state.meRequests.length === 2);

  // A burst of invalidations while the old request is pending must coalesce.
  h.context.__af.invalidateIdentity(101);
  h.context.__af.invalidateIdentity(101);
  h.context.__af.invalidateIdentity(101);
  await flush();
  assert.equal(state.meRequests.length, 2);
  assert.equal(h.context.__app.getState().user, null);
  assert.equal(h.window.SAMAJH_AUTH_STALE, true);

  state.deferNextMe = true;
  state.meRequests[1].resolve(jsonResponse(userA));
  await waitFor(() => state.meRequests.length === 3);
  await flush();
  assert.equal(h.context.__app.getState().user, null);
  assert.equal(h.window.SAMAJH_AUTH_STALE, true);

  // Another burst during the first follow-up coalesces into one more request.
  h.context.__af.invalidateIdentity(101);
  h.context.__af.invalidateIdentity(101);
  await flush();
  assert.equal(state.meRequests.length, 3);

  state.deferNextMe = true;
  state.meRequests[2].resolve(jsonResponse(userA));
  await waitFor(() => state.meRequests.length === 4);
  await flush();
  assert.equal(h.context.__app.getState().user, null);
  assert.equal(h.window.SAMAJH_AUTH_STALE, true);

  state.meRequests[3].resolve(jsonResponse(userB));
  const result = await revalidating;
  await flush();

  assert.equal(result.ok, true);
  assert.equal(result.user.id, 202);
  assert.equal(state.meRequests.length, 4);
  assert.equal(h.context.__app.getState().user.id, 202);
  assert.equal(h.window.SAMAJH_USER.id, 202);
  assert.equal(h.window.SAMAJH_AUTH_STALE, false);
  assert.equal(h.window.listenerCount("focus"), 1);
  assert.equal(h.window.listenerCount("blur"), 1);
  assert.equal((h.document.listeners.get("visibilitychange") || []).length, 1);
  assert.equal(h.window.listenerCount("samajh:user"), 1);
  assert.equal(h.window.listenerCount("samajh:auth-invalidated"), 1);
  await flush();
  assert.equal(state.meRequests.length, 4, "no follow-up loop after fresh success");
});
