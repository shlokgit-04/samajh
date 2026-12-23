/* Samajh MV3 Extension on-demand content script.
 * Only injected into the activeTab after user clicks the extension icon.
 * - Re-verifies exact window.location.origin before every write (redirect defence).
 * - Never touches passwords, OTPs, CAPTCHAs, payment fields, or submit buttons.
 * - Never sends DOM contents or form values back to Samajh servers. */

(() => {
  if (globalThis.__samajhZkBridgeInstalled) return;
  globalThis.__samajhZkBridgeInstalled = true;

  const BLOCKED_TYPES = new Set(["password", "hidden", "file", "submit", "button", "image", "reset", "checkbox", "radio"]);
  const BLOCKED_AC = /(current-password|new-password|one-time-code|cc-number|cc-exp|cc-csc|cc-name|cc-type|webauthn)/i;
  const BLOCKED_TOK = /(\bpassword\b|\bpasswd\b|\bpasscode\b|\botp\b|one[\s_-]*time|\bcaptcha\b|recaptcha|hcaptcha|turnstile|\bcvv\b|\bcvc\b|\bcsc\b|card[\s_-]*no|card[\s_-]*num|cc[\s_-]*num|debit[\s_-]*card|credit[\s_-]*card|auth[\s_-]*code|mfa[\s_-]*code|atm[\s_-]*pin|upi[\s_-]*pin)/i;

  let lastFilledElements = [];

  function findLabelText(el) {
    if (el.id) {
      const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (lbl && lbl.textContent) return lbl.textContent.trim().slice(0, 120);
    }
    const parentLabel = el.closest("label");
    if (parentLabel && parentLabel.textContent) return parentLabel.textContent.trim().slice(0, 120);
    return "";
  }

  function describeElement(el, idx) {
    el.dataset.samajhZkIdx = String(idx);
    return {
      domKey: String(idx),
      id: el.id || "",
      name: el.getAttribute("name") || "",
      type: el.tagName === "TEXTAREA" ? "textarea" : (el.getAttribute("type") || "text").toLowerCase(),
      autocomplete: el.getAttribute("autocomplete") || "",
      ariaLabel: el.getAttribute("aria-label") || "",
      placeholder: el.getAttribute("placeholder") || "",
      labelText: findLabelText(el),
    };
  }

  function isHardBlocked(desc) {
    if (BLOCKED_TYPES.has(desc.type)) return true;
    if (BLOCKED_AC.test(desc.autocomplete)) return true;
    const hay = `${desc.name} ${desc.id} ${desc.labelText} ${desc.ariaLabel} ${desc.placeholder}`.toLowerCase();
    return BLOCKED_TOK.test(hay);
  }

  function showToast(text) {
    let box = document.getElementById("samajh-zk-toast");
    if (!box) {
      box = document.createElement("div");
      box.id = "samajh-zk-toast";
      box.style.cssText = "position:fixed;top:14px;right:14px;z-index:2147483647;background:#1C1A17;color:#F3EEE3;font:12px/1.4 ui-monospace,monospace;padding:10px 14px;border-radius:8px;box-shadow:0 6px 20px rgba(0,0,0,.22);display:flex;gap:10px;align-items:center;";
      document.body.appendChild(box);
    }
    box.textContent = "";
    const span = document.createElement("span");
    span.textContent = text;
    const clr = document.createElement("button");
    clr.type = "button";
    clr.textContent = "Stop & Clear";
    clr.style.cssText = "background:#B8371F;color:#fff;border:none;border-radius:4px;padding:4px 8px;cursor:pointer;font:inherit;";
    clr.addEventListener("click", () => {
      for (const item of lastFilledElements) {
        try {
          item.el.value = item.prevValue;
          item.el.dispatchEvent(new Event("input", { bubbles: true }));
          item.el.dispatchEvent(new Event("change", { bubbles: true }));
        } catch { /* ignore */ }
      }
      lastFilledElements = [];
      box.remove();
    });
    box.appendChild(span);
    box.appendChild(clr);
  }

  function setNativeValue(el, val) {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, "value");
    if (desc && desc.set) desc.set.call(el, val);
    else el.value = val;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "SAMAJH_SCAN_FIELDS") {
      const nodes = [...document.querySelectorAll("input, textarea")].filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && !el.disabled && !el.readOnly;
      });
      const descriptors = nodes.slice(0, 120).map((el, i) => describeElement(el, i));
      sendResponse({ ok: true, origin: window.location.origin.toLowerCase(), descriptors });
      return true;
    }

    if (msg.type === "SAMAJH_FILL_APPROVED") {
      const expected = String(msg.expectedOrigin || "").toLowerCase();
      if (!expected || window.location.origin.toLowerCase() !== expected) {
        sendResponse({ ok: false, error: `Origin changed or mismatch (${window.location.origin}). Aborted without filling.` });
        return true;
      }
      const filled = [];
      const skipped = [];
      lastFilledElements = [];

      for (const item of msg.assignments || []) {
        // Re-check origin before EVERY single field write to defend against mid-fill redirects.
        if (window.location.origin.toLowerCase() !== expected) {
          sendResponse({ ok: false, error: "Page origin changed during fill. Stopped immediately.", filled });
          return true;
        }
        const el = document.querySelector(`[data-samajh-zk-idx="${CSS.escape(String(item.domKey))}"]`);
        if (!el) { skipped.push(item.fieldKey); continue; }
        const liveDesc = describeElement(el, item.domKey);
        if (isHardBlocked(liveDesc)) { skipped.push(item.fieldKey); continue; }
        lastFilledElements.push({ el, prevValue: el.value });
        setNativeValue(el, String(item.value));
        filled.push(item.fieldKey);
      }

      if (filled.length) {
        showToast(`Samajh filled ${filled.length} approved field(s). Submit manually.`);
      }
      sendResponse({ ok: true, filled, skipped });
      return true;
    }

    if (msg.type === "SAMAJH_CLEAR_FILLED") {
      for (const item of lastFilledElements) {
        try {
          item.el.value = item.prevValue;
          item.el.dispatchEvent(new Event("input", { bubbles: true }));
          item.el.dispatchEvent(new Event("change", { bubbles: true }));
        } catch { /* ignore */ }
      }
      lastFilledElements = [];
      document.getElementById("samajh-zk-toast")?.remove();
      sendResponse({ ok: true });
      return true;
    }
  });
})();
