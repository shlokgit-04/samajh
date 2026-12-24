/* Samajh Service Worker — caches ONLY the public static app shell.
   NEVER caches /api/*, vault downloads, browser frames, or authenticated data. */

const CACHE_NAME = "samajh-shell-v8";
const SHELL_ASSETS = [
  "/",
  "/index.html",
  "/download.html",
  "/download.js",
  "/styles.css",
  "/sarthi.css",
  "/app.js",
  "/i18n.js",
  "/voice.js",
  "/diagnostics.js",
  "/updates.js",
  "/safe_md.js",
  "/sarthi.js",
  "/sarthi_copy.js",
  "/sarthi_bridge.js",
  "/vault_crypto.js",
  "/vault_extract.js",
  "/vault_zk.js",
  "/autofill.js",
  "/about.html",
  "/privacy.html",
  "/manifest.webmanifest",
  "/icons/samajh-icon.svg",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Strictly bypass API and authenticated endpoints.
  if (url.pathname.startsWith("/api/")) return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200 && res.type === "basic") {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req).then((cached) => cached || caches.match("/index.html")))
  );
});
