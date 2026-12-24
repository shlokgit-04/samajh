import { escHtml, safeUrl } from "./safe_md.js";

function detectPlatform() {
  const ua = (navigator.userAgent || "").toLowerCase();
  if (ua.includes("android")) return "android";
  if (ua.includes("iphone") || ua.includes("ipad")) return "ios";
  if (ua.includes("windows")) return "windows";
  if (ua.includes("linux")) return "linux";
  if (ua.includes("mac os")) return "macos";
  return "web";
}

function fmtSize(bytes) {
  if (!bytes) return "";
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function loadDownloads() {
  const detected = detectPlatform();
  const chan = document.getElementById("dl-channel")?.value || "stable";
  const detEl = document.getElementById("dl-detected");
  const recEl = document.getElementById("dl-recommended");
  const grid = document.getElementById("dl-platforms");
  const notes = document.getElementById("dl-notes");

  const labelMap = {
    android: "Android phone/tablet",
    windows: "Windows 10/11 x64",
    linux: "Linux desktop",
    ios: "iPhone / iPad (iOS)",
    macos: "macOS",
    web: "Web browser",
  };
  if (detEl) detEl.textContent = `Detected device: ${labelMap[detected] || "Web browser"}`;

  try {
    const res = await fetch(`/api/system/info?channel=${encodeURIComponent(chan)}`);
    const info = await res.json();
    const assets = info.assets || [];
    const byPlat = (key) => assets.find((a) => a.platform === key);
    const sums = byPlat("checksums");
    const relUrl = safeUrl(info.release_url) || "https://github.com/shlokgit-04/samajh/releases";

    const cards = [
      {
        key: "android",
        title: "Android (APK & AAB)",
        asset: byPlat("android_apk") || byPlat("android_aab"),
        extra: byPlat("android_aab") && byPlat("android_apk") ? byPlat("android_aab") : null,
        desc: "Mobile-first Samajh app (com.samajh.app) with restricted WebView bridge, camera/file picker, EN/HI/MR UI, and update checker.",
        fallback: "CI workflow ready in .github/workflows/release-android.yml. Waiting for a verified GitHub Release build.",
      },
      {
        key: "windows",
        title: "Windows 10/11 (x64 Installer)",
        asset: byPlat("windows"),
        desc: "Standalone installer bundling Samajh + local backend + isolated browser support. No Python or Node.js required.",
        fallback: "CI workflow ready in .github/workflows/release-desktop.yml. Waiting for a verified GitHub Release build.",
      },
      {
        key: "linux",
        title: "Linux Desktop (AppImage / .deb)",
        asset: byPlat("linux_appimage") || byPlat("linux_deb"),
        extra: byPlat("linux_deb") && byPlat("linux_appimage") ? byPlat("linux_deb") : null,
        desc: "Portable AppImage and Debian package built cleanly on Ubuntu runners with auto-update discovery.",
        fallback: "CI workflow ready in .github/workflows/release-desktop.yml. Waiting for a verified GitHub Release build.",
      },
      {
        key: "ios",
        title: "iOS (iPhone / iPad)",
        asset: null,
        desc: "Capacitor iOS configuration prepared with WKWebView security rules.",
        fallback: "Pending Apple Developer account & signing certificates — no downloadable signed IPA exists yet.",
      },
    ];

    const best = cards.find((c) => c.key === detected);
    if (recEl) {
      if (best && best.asset && safeUrl(best.asset.download_url)) {
        recEl.innerHTML = `
          <p class="empty-kicker">Recommended for your device · v${escHtml(info.latest_version || info.version)}</p>
          <h2>${escHtml(best.title)}</h2>
          <p class="muted small">${escHtml(best.desc)}</p>
          <div class="head-actions" style="margin-top:12px">
            <a class="primary-btn" href="${escHtml(safeUrl(best.asset.download_url))}" rel="noopener noreferrer">Download ${escHtml(best.asset.name)} (${escHtml(fmtSize(best.asset.size_bytes))})</a>
            ${sums && safeUrl(sums.download_url) ? `<a class="link-btn" href="${escHtml(safeUrl(sums.download_url))}" rel="noopener noreferrer">SHA256SUMS.txt</a>` : ""}
          </div>`;
      } else {
        recEl.innerHTML = `
          <p class="empty-kicker">Current web version · v${escHtml(info.version)}</p>
          <h2>${best ? escHtml(best.title) : "Use Samajh on the web"}</h2>
          <p class="muted small">${best ? escHtml(best.fallback) : "All core citizen tools work right in your browser now."}</p>
          <div class="head-actions" style="margin-top:12px">
            <a class="primary-btn" href="/">Launch Samajh Web App</a>
            <a class="link-btn" href="${escHtml(relUrl)}" target="_blank" rel="noopener noreferrer">Check GitHub Releases</a>
          </div>`;
      }
    }

    if (grid) {
      grid.innerHTML = cards.map((c) => {
        const dl = c.asset && safeUrl(c.asset.download_url)
          ? `<a class="primary-btn btn-sm" href="${escHtml(safeUrl(c.asset.download_url))}" rel="noopener noreferrer">${escHtml(c.asset.name)} (${escHtml(fmtSize(c.asset.size_bytes))})</a>`
          : `<span class="adm-pill">${c.key === "ios" ? "Pending Apple signing" : "Pending verified release"}</span>`;
        const extra = c.extra && safeUrl(c.extra.download_url)
          ? `<a class="link-btn" href="${escHtml(safeUrl(c.extra.download_url))}" rel="noopener noreferrer">${escHtml(c.extra.name)}</a>`
          : "";
        return `
          <article class="scheme-card">
            <h3>${escHtml(c.title)}</h3>
            <p class="muted small">${escHtml(c.desc)}</p>
            <p class="small">${c.asset ? "" : escHtml(c.fallback)}</p>
            <div class="head-actions">${dl}${extra}</div>
          </article>`;
      }).join("");
    }

    if (notes) {
      notes.innerHTML = info.latest_version
        ? `<p><strong>Latest ${escHtml(chan)} release:</strong> v${escHtml(info.latest_version)} (${escHtml(String(info.published_at || "").slice(0, 10))})</p><pre style="white-space:pre-wrap;margin-top:8px;font-family:var(--mono)">${escHtml(info.release_notes || "No release notes provided.")}</pre>${sums && safeUrl(sums.download_url) ? `<p style="margin-top:8px"><a class="link-btn" href="${escHtml(safeUrl(sums.download_url))}">Download SHA256SUMS.txt</a></p>` : ""}`
        : `<p>No published ${escHtml(chan)} release found yet on <code>${escHtml(info.repo)}</code>. Installed version served here: <strong>v${escHtml(info.version)}</strong>.</p>`;
    }
  } catch {
    if (recEl) recEl.innerHTML = `<p class="muted">Could not reach GitHub Releases right now. Use the <a class="link-btn" href="/">Samajh Web App</a> or check <a class="link-btn" href="https://github.com/shlokgit-04/samajh/releases">GitHub Releases</a>.</p>`;
  }
}

document.getElementById("dl-channel")?.addEventListener("change", loadDownloads);
loadDownloads();
