/* Samajh — SARTHI voice input (browser-native speech recognition)
 *
 * Uses the browser's own SpeechRecognition / webkitSpeechRecognition when
 * available. No audio is recorded, stored, uploaded or sent to a Samajh
 * server. The transcript is written into the existing message box for the
 * person to edit, and is never sent automatically. Typing always works.
 * CSP-safe, guarded for test harnesses without full DOM APIs.
 */
(function (global) {
  "use strict";

  const doc = global.document;
  const button = doc && typeof doc.getElementById === "function" ? doc.getElementById("sarthi-mic") : null;
  const status = doc && typeof doc.getElementById === "function" ? doc.getElementById("sarthi-voice-status") : null;
  const input = doc && typeof doc.getElementById === "function" ? doc.getElementById("sarthi-input") : null;
  if (!button || !status || !input) return;

  const Recognition = global.SpeechRecognition || global.webkitSpeechRecognition || null;
  const LOCALES = {
    en: "en-IN",
    hi: "hi-IN",
    mr: "mr-IN",
    ta: "ta-IN",
    te: "te-IN",
    bn: "bn-IN",
    gu: "gu-IN",
    kn: "kn-IN",
    ml: "ml-IN",
    pa: "pa-IN",
  };
  const STATE_KEYS = {
    listening: "sarthi.voice.listening",
    processing: "sarthi.voice.processing",
    transcript: "sarthi.voice.transcript",
    "permission-denied": "sarthi.voice.permissionDenied",
    unsupported: "sarthi.voice.unsupported",
    error: "sarthi.voice.error",
    cancelled: "sarthi.voice.cancelled",
  };

  let state = "idle";
  let stateKey = "";
  let recognition = null;
  let baseText = "";
  let lastApplied = "";
  let prefix = "";
  let collectedFinal = "";
  let lastSpoken = "";
  let cancelled = false;
  let stoppedByUser = false;
  let terminalError = false;

  function t(key) {
    if (typeof global.SAMAJH_T === "function") {
      const value = global.SAMAJH_T(key);
      if (value && value !== key) return value;
    }
    return key;
  }

  function currentLocale() {
    let code = null;
    if (typeof global.SAMAJH_GET_LANG === "function") {
      try { code = global.SAMAJH_GET_LANG(); } catch (_) { code = null; }
    }
    if (!code) {
      try {
        code = global.localStorage ? global.localStorage.getItem("samajh_lang") : null;
      } catch (_) { code = null; }
    }
    return LOCALES[code] || LOCALES.en;
  }

  function setState(next, options) {
    const opts = options || {};
    state = next;
    stateKey = opts.key || STATE_KEYS[next] || "";
    button.dataset.voiceState = next;
    status.dataset.voiceState = next;
    status.hidden = next === "idle";
    status.textContent = stateKey ? t(stateKey) : "";
    const busy = next === "listening" || next === "processing";
    button.setAttribute("aria-pressed", next === "listening" ? "true" : "false");
    button.setAttribute("aria-label", t(busy ? "sarthi.voice.stop" : "sarthi.voice.buttonAria"));
    button.setAttribute("title", t(busy ? "sarthi.voice.stop" : "sarthi.voice.button"));
    if (button.classList && typeof button.classList.toggle === "function") {
      button.classList.toggle("is-listening", next === "listening");
    }
  }

  function syncInput(text) {
    try {
      if (input.value !== lastApplied) return;
      input.value = text;
      lastApplied = text;
      if (typeof input.dispatchEvent === "function" && typeof global.Event === "function") {
        input.dispatchEvent(new global.Event("input", { bubbles: true }));
      } else if (typeof input.dispatchEvent === "function" && typeof global.CustomEvent === "function") {
        input.dispatchEvent(new global.CustomEvent("input", { bubbles: true }));
      }
    } catch (_) { /* input updates are best-effort */ }
  }

  function restoreForCancel() {
    if (input.value === lastApplied) syncInput(baseText);
  }

  function clearRecognition() {
    const active = recognition;
    recognition = null;
    if (!active) return;
    active.onstart = null;
    active.onresult = null;
    active.onerror = null;
    active.onend = null;
  }

  function finishUnsupported() {
    clearRecognition();
    setState("unsupported");
  }

  function startListening() {
    if (!Recognition) {
      finishUnsupported();
      return;
    }
    if (state === "listening" || state === "processing") return;

    let engine = null;
    try {
      engine = new Recognition();
    } catch (_) {
      setState("error");
      return;
    }

    recognition = engine;
    try {
      engine.lang = currentLocale();
      engine.continuous = true;
      engine.interimResults = true;
      engine.maxAlternatives = 1;
    } catch (_) { /* optional settings */ }

    baseText = String(input.value || "");
    prefix = baseText && !/\s$/.test(baseText) ? baseText + " " : baseText;
    lastApplied = baseText;
    collectedFinal = "";
    lastSpoken = "";
    cancelled = false;
    stoppedByUser = false;
    terminalError = false;

    const stillActive = () => recognition === engine;

    engine.onstart = function () {
      if (!stillActive() || cancelled) return;
      setState("listening");
    };

    engine.onresult = function (event) {
      if (!stillActive() || cancelled) return;
      let finalPart = "";
      let interimPart = "";
      try {
        const results = event && event.results;
        if (results) {
          const start = event.resultIndex || 0;
          for (let i = start; i < results.length; i += 1) {
            const result = results[i];
            if (!result) continue;
            const alternative = result[0] || (typeof result.item === "function" ? result.item(0) : null);
            const transcript = alternative && alternative.transcript ? String(alternative.transcript) : "";
            if (!transcript) continue;
            if (result.isFinal) finalPart += transcript;
            else interimPart += transcript;
          }
        }
      } catch (_) { return; }
      if (finalPart) collectedFinal += finalPart;
      const spoken = (collectedFinal + interimPart).trim();
      if (!spoken) return;
      lastSpoken = spoken;
      syncInput(prefix + spoken);
      if (state !== "listening") setState("listening");
    };

    engine.onerror = function (event) {
      if (!stillActive()) return;
      const code = event && event.error ? String(event.error) : "error";
      if (code === "aborted") {
        cancelled = true;
        return;
      }
      if (code === "not-allowed" || code === "service-not-allowed") {
        terminalError = true;
        clearRecognition();
        restoreForCancel();
        setState("permission-denied");
        return;
      }
      if (code === "no-speech") {
        terminalError = true;
        clearRecognition();
        restoreForCancel();
        setState("error", { key: "sarthi.voice.noSpeech" });
        return;
      }
      if (code === "audio-capture") {
        terminalError = true;
        clearRecognition();
        restoreForCancel();
        setState("error", { key: "sarthi.voice.audioCapture" });
        return;
      }
      if (code === "network") {
        terminalError = true;
        clearRecognition();
        restoreForCancel();
        setState("error", { key: "sarthi.voice.network" });
        return;
      }
      if (code === "language-not-supported") {
        terminalError = true;
        clearRecognition();
        restoreForCancel();
        setState("unsupported");
        return;
      }
      terminalError = true;
      clearRecognition();
      restoreForCancel();
      setState("error");
    };

    engine.onend = function () {
      if (!stillActive()) return;
      recognition = null;
      if (cancelled) {
        restoreForCancel();
        setState("cancelled");
        return;
      }
      if (terminalError) return;
      if (lastSpoken.trim()) {
        // Keep the transcript in the editable message box; never auto-send.
        setState("transcript");
        return;
      }
      if (stoppedByUser) {
        restoreForCancel();
        setState("cancelled");
        return;
      }
      restoreForCancel();
      setState("error", { key: "sarthi.voice.noSpeech" });
    };

    setState("listening");
    try {
      engine.start();
    } catch (_) {
      clearRecognition();
      restoreForCancel();
      setState("error");
    }
  }

  function stopListening() {
    if (!recognition) {
      setState("cancelled");
      return;
    }
    stoppedByUser = true;
    setState("processing");
    try {
      recognition.stop();
    } catch (_) {
      clearRecognition();
      if (lastSpoken.trim()) setState("transcript");
      else {
        restoreForCancel();
        setState("cancelled");
      }
    }
  }

  function cancelListening({ keepDraft = false } = {}) {
    if (!recognition) {
      if (state === "processing" || state === "listening") setState("cancelled");
      return;
    }
    cancelled = true;
    const active = recognition;
    clearRecognition();
    try { active.abort(); } catch (_) { /* ignore */ }
    if (!keepDraft) restoreForCancel();
    setState("cancelled");
  }

  button.dataset.voiceState = "idle";
  button.dataset.voiceSupported = Recognition ? "true" : "false";

  button.addEventListener("click", function (event) {
    if (event && typeof event.preventDefault === "function") event.preventDefault();
    if (state === "listening") {
      stopListening();
      return;
    }
    if (state === "processing") return;
    startListening();
  });

  if (doc && typeof doc.addEventListener === "function") {
    doc.addEventListener("keydown", function (event) {
      if (!event || event.key !== "Escape") return;
      if (state !== "listening" && state !== "processing") return;
      if (event.preventDefault) event.preventDefault();
      cancelListening();
    });
  }

  if (typeof global.addEventListener === "function") {
    global.addEventListener("samajh:i18n", function () {
      if (state === "idle") return;
      setState(state, { key: stateKey });
    });
    function stopWhenLeavingChat() {
      if (recognition) cancelListening({ keepDraft: true });
    }
    global.addEventListener("samajh:destination", function (event) {
      if (event.detail.view !== "sarthi") stopWhenLeavingChat();
    });
    global.addEventListener("samajh:tab", function (event) {
      if (event.detail.tab !== "dash") stopWhenLeavingChat();
    });
    global.addEventListener("pagehide", stopWhenLeavingChat);
    global.addEventListener("samajh:sarthi-reset", function () {
      stopWhenLeavingChat();
      baseText = lastApplied = prefix = collectedFinal = lastSpoken = "";
      setState("idle");
    });
  }

  // Initial accessible label / title, localized.
  setState("idle");
})(typeof window !== "undefined" ? window : globalThis);
