/* Tiny XSS-safe Markdown renderer for Sarthi responses.
   All input is HTML-escaped BEFORE any Markdown formatting runs, and links
   only allow https:// or http:// schemes (never javascript: or data:). */

export function escHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[c]));
}

export function safeUrl(url) {
  const raw = String(url ?? "").trim();
  if (!raw) return "";
  try {
    const parsed = new URL(raw, window.location.origin);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    if (parsed.username || parsed.password) return "";
    return parsed.href;
  } catch {
    return "";
  }
}

function inlineMd(escaped) {
  let out = escaped;
  // Inline code first
  out = out.replace(/`([^`\n]+)`/g, "<code>$1</code>");
  // Markdown links [label](url) — url is already escaped, unescape &amp; to validate
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, rawUrl) => {
    const clean = safeUrl(rawUrl.replace(/&amp;/g, "&"));
    if (!clean) return label;
    return `<a href="${escHtml(clean)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });
  // Bold
  out = out.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  // Bare URLs (not already inside href="...")
  out = out.replace(/(?<!["'>=])(https?:\/\/[^\s<)]+)/g, (match) => {
    const trimmed = match.replace(/[.,;:]+$/, "");
    const punct = match.slice(trimmed.length);
    const clean = safeUrl(trimmed.replace(/&amp;/g, "&"));
    if (!clean) return match;
    return `<a href="${escHtml(clean)}" target="_blank" rel="noopener noreferrer">${escHtml(trimmed)}</a>${punct}`;
  });
  return out;
}

export function renderMarkdown(source) {
  const text = String(source ?? "").replace(/\r\n/g, "\n");
  if (!text.trim()) return "";

  const lines = text.split("\n");
  const out = [];
  let inCode = false;
  let codeBuf = [];
  let listType = null; // "ul" | "ol"
  let paraBuf = [];

  const flushPara = () => {
    if (!paraBuf.length) return;
    out.push(`<p>${inlineMd(escHtml(paraBuf.join(" ")))}</p>`);
    paraBuf = [];
  };
  const closeList = () => {
    if (!listType) return;
    out.push(`</${listType}>`);
    listType = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (raw.trim().startsWith("```")) {
      flushPara();
      closeList();
      if (inCode) {
        out.push(`<pre class="md-code"><code>${escHtml(codeBuf.join("\n"))}</code></pre>`);
        codeBuf = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeBuf.push(raw);
      continue;
    }

    const line = raw.trim();
    if (!line) {
      flushPara();
      closeList();
      continue;
    }

    const hMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      flushPara();
      closeList();
      const lvl = Math.min(4, Math.max(2, hMatch[1].length + 1));
      out.push(`<h${lvl} class="md-h">${inlineMd(escHtml(hMatch[2]))}</h${lvl}>`);
      continue;
    }

    const ulMatch = line.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      flushPara();
      if (listType !== "ul") {
        closeList();
        out.push('<ul class="md-list">');
        listType = "ul";
      }
      out.push(`<li>${inlineMd(escHtml(ulMatch[1]))}</li>`);
      continue;
    }

    const olMatch = line.match(/^\d+[.)]\s+(.+)$/);
    if (olMatch) {
      flushPara();
      if (listType !== "ol") {
        closeList();
        out.push('<ol class="md-list">');
        listType = "ol";
      }
      out.push(`<li>${inlineMd(escHtml(olMatch[1]))}</li>`);
      continue;
    }

    const bqMatch = line.match(/^>\s*(.+)$/);
    if (bqMatch) {
      flushPara();
      closeList();
      out.push(`<blockquote class="md-quote">${inlineMd(escHtml(bqMatch[1]))}</blockquote>`);
      continue;
    }

    closeList();
    paraBuf.push(line);
  }

  if (inCode) {
    out.push(`<pre class="md-code"><code>${escHtml(codeBuf.join("\n"))}</code></pre>`);
  }
  flushPara();
  closeList();
  return out.join("");
}
