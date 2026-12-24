/* ============================================================
   Samajh — Optional Consented Voice Control (TTS + STT)
   Security rules:
   - Strictly optional; requires explicit disclosure & user tap.
   - Zero microphone recordings uploaded to Samajh servers.
   - NEVER approves sensitive actions, Vault grants, or form submits!
   ============================================================ */

import { getLocale, t } from "./i18n.js";

const RECOGNITION_CTOR = () => window.SpeechRecognition || window.webkitSpeechRecognition || null;
let activeRec = null;

export function isVoiceSupported() {
  return Boolean(RECOGNITION_CTOR());
}

/** Map simple EN/HI/MR spoken phrases to SAFE navigation/helper intents ONLY. */
export function parseVoiceCommand(transcript) {
  const low = String(transcript || "").toLowerCase().trim();
  if (!low) return { kind: "empty" };
  if (/(^|\b)(stop|cancel|halt|रोको|रोकें|थांबवा|थांब)(\b|$)/i.test(low)) {
    return { kind: "stop" };
  }
  // Security invariant: sensitive-action check MUST run BEFORE any navigation intent!
  // Never map voice to "approve", "submit", "pay", "share", or "allow vault"!
  if (/(approve|submit|pay now|send money|allow|share document|consent|मंज़ूर|मंजूर|जमा करो|सबमिट|परवानगी|सामायिक)/i.test(low)) {
    return { kind: "blocked_sensitive", text: transcript };
  }
  if (/(open sarthi|sarthi|सारथी खोल|सारथी उघडा)/i.test(low)) {
    return { kind: "open_sarthi" };
  }
  if (/(open my documents|my docs|my documents|vault|कागज़ात खोल|कागदपत्रे उघडा)/i.test(low)) {
    return { kind: "open_vault" };
  }
  if (/(read this page|read aloud|पढ़कर सुनाओ|वाचून दाखवा)/i.test(low)) {
    return { kind: "read_page" };
  }
  if (/(help me fill|fill this form|फॉर्म भर|फॉर्म भरायला)/i.test(low)) {
    return { kind: "fill_help", text: transcript };
  }
  return { kind: "prompt", text: transcript };
}

export function startVoiceCapture({ lang = "en", onCommand, onState, onError }) {
  const Ctor = RECOGNITION_CTOR();
  if (!Ctor) {
    onError?.(t(lang, "voice.unsupported"));
    return false;
  }
  stopVoiceCapture();
  const rec = new Ctor();
  rec.lang = getLocale(lang);
  rec.interimResults = false;
  rec.maxAlternatives = 1;
  activeRec = rec;

  rec.onstart = () => onState?.("listening");
  rec.onresult = (ev) => {
    const transcript = ev?.results?.[0]?.[0]?.transcript || "";
    onCommand?.(parseVoiceCommand(transcript), transcript);
  };
  rec.onerror = (ev) => {
    onError?.(ev?.error === "not-allowed" ? "Microphone permission was denied." : "Could not capture speech.");
  };
  rec.onend = () => {
    activeRec = null;
    onState?.("idle");
  };
  rec.start();
  return true;
}

export function stopVoiceCapture() {
  if (activeRec) {
    try { activeRec.stop(); } catch { /* ignore */ }
    activeRec = null;
  }
}
