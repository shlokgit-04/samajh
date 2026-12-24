/* ============================================================
   Samajh — Safe Release & Automatic Update Discovery
   - Discovers stable or beta releases solely from official GitHub Releases.
   - Never installs automatically during an active Sarthi task.
   - Lets users postpone updates anytime.
   ============================================================ */

import { escHtml, safeUrl } from "./safe_md.js";
import { t } from "./i18n.js";

const LS_POSTPONED = "samajh_update_postponed_ver";
const LS_CHANNEL = "samajh_update_channel";

export function getUpdateChannel() {
  return localStorage.getItem(LS_CHANNEL) === "beta" ? "beta" : "stable";
}

export function setUpdateChannel(ch) {
  localStorage.setItem(LS_CHANNEL, ch === "beta" ? "beta" : "stable");
}

export async function checkAppUpdates({ api, getLang, isSarthiBusy, manual = false }) {
  const box = document.getElementById("upd-status-box");
  const lang = getLang();
  const chan = getUpdateChannel();
  try {
    const info = await api(`/api/system/info?channel=${encodeURIComponent(chan)}`);
    const postponed = localStorage.getItem(LS_POSTPONED);
    const showNotice = info.update_available && (manual || postponed !== info.latest_version);

    if (box) {
      const dlUrl = safeUrl(info.release_url) || "/download.html";
      if (info.update_available) {
        const busyNote = isSarthiBusy()
          ? `<p class="small">${escHtml(t(lang, "diag.installNote"))}</p>`
          : "";
        box.innerHTML = `
          <p><strong>${escHtml(t(lang, "diag.updateReady"))}</strong> v${escHtml(info.latest_version)} (installed: v${escHtml(info.version)})</p>
          ${info.published_at ? `<p class="muted small">Published: ${escHtml(String(info.published_at).slice(0, 10))}</p>` : ""}
          ${info.release_notes ? `<p class="small">${escHtml(info.release_notes.slice(0, 260))}</p>` : ""}
          ${busyNote}
          <div class="head-actions" style="margin-top:8px">
            <a class="primary-btn btn-sm" href="/download.html">Open Downloads</a>
            <a class="link-btn" href="${escHtml(dlUrl)}" target="_blank" rel="noopener noreferrer">GitHub Release</a>
            <button type="button" class="link-btn" id="upd-postpone-btn">${escHtml(t(lang, "diag.postpone"))}</button>
          </div>`;
        document.getElementById("upd-postpone-btn")?.addEventListener("click", () => {
          localStorage.setItem(LS_POSTPONED, info.latest_version || "");
          box.innerHTML = `<p class="muted small">Postponed v${escHtml(info.latest_version)}.</p>`;
        });
      } else {
        box.innerHTML = `<p class="muted small">${escHtml(t(lang, "diag.upToDate"))} (v${escHtml(info.version)}, channel: ${escHtml(chan)})${info.latest_version ? "" : " · No published release found yet."}</p>`;
      }
    }
    return { info, showNotice };
  } catch {
    if (box) box.innerHTML = `<p class="muted small">${escHtml(t(lang, "err.reach"))}</p>`;
    return { info: null, showNotice: false };
  }
}
