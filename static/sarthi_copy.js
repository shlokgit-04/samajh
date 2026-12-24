/* ============================================================
   Samajh Sarthi — Plain-Language Copy, Error Explanations &
   i18n Starter Layer (EN default, HI & MR ready).

   Security rule: Never weaken security warnings when simplifying
   or translating copy. Keep technical diagnostics for Advanced Mode.
   ============================================================ */

export const SARTHI_COPY = {
  en: {
    "mode.simple": "Simple Mode",
    "mode.advanced": "Advanced Mode",
    "mode.simpleHint": "Plain language with fewer technical details.",
    "mode.advancedHint": "Shows technical status, session IDs, field table, and timing metrics.",
    "settings.title": "Workspace settings",
    "settings.mode": "Display mode",
    "settings.permissions": "What Sarthi may check",
    "settings.permProfile": "Use my unlocked profile details",
    "settings.permVault": "Check which document types I may need",
    "settings.permAi": "Use AI to explain websites (optional)",
    "settings.help": "Show quick guide",
    "settings.metrics": "Performance metrics",

    "start.title": "Where would you like to go?",
    "start.subtitle": "Open a website to read it or get help filling a form. You always review details and submit yourself.",
    "start.placeholder": "Enter a website address, e.g. scholarships.gov.in",
    "start.open": "Open website",
    "start.continue": "Continue recent website",
    "start.recent": "Recently visited",
    "start.official": "Official public services",
    "start.officialNote": "Always confirm current fees, eligibility, and deadlines on the official portal.",
    "start.tasks": "Popular tasks",
    "task.scholarship": "Apply for a scholarship",
    "task.scheme": "Find a government scheme",
    "task.eligibility": "Check eligibility",
    "task.fill": "Fill an application",
    "task.service": "Find an official service",
    "task.document": "Understand a document",
    "task.track": "Track an application",

    "agent.greeting": "Hi! What would you like to do?",
    "agent.sub": "I can explain pages, compare two open tabs, and help prepare approved form fields. I never enter passwords, OTPs, payments, or submit forms.",
    "agent.placeholder": "Ask Sarthi for help with this website…",
    "agent.send": "Ask",
    "agent.stop": "Stop",
    "agent.chip.fill": "Help me fill a form",
    "agent.chip.scholarship": "Find a scholarship",
    "agent.chip.explain": "Explain this website",
    "agent.chip.eligibility": "Check my eligibility",
    "agent.chip.compare": "Compare two pages",

    "status.ready": "Ready",
    "status.readySub": "Open a website or ask Sarthi what you need.",
    "status.running": "Working on your request…",
    "status.waiting": "Waiting for your review",
    "status.stopped": "You stopped the task. No further actions will be performed.",

    "group.ready": "Ready to fill",
    "group.readySub": "Information available from your profile.",
    "group.vault": "Needs your permission",
    "group.vaultSub": "Information from selected Vault documents. Nothing is shared until you approve.",
    "group.missing": "Needs your answer",
    "group.missingSub": "Information that is missing or needs checking.",
    "group.blocked": "Not supported",
    "group.blockedSub": "Fields Sarthi cannot safely fill (passwords, OTPs, CAPTCHA, or payments). Enter these yourself on the website.",

    "btn.reviewAll": "Review all",
    "btn.approveSelected": "Approve safe fields",
    "btn.fillApproved": "Fill approved fields",
    "btn.edit": "Edit",
    "btn.skip": "Skip",
    "btn.show": "Show",
    "btn.hide": "Hide",
    "btn.backToSite": "Back to site",

    "src.profile": "Your profile",
    "src.vault": "Document Vault",
    "src.user_edit": "Your entry",
    "src.missing": "Not saved yet",
    "src.blocked": "Enter manually",
    "src.manual": "Manual check",
    "src.official_public": "Public info",

    "onb.kicker": "Quick guide",
    "onb.skip": "Skip",
    "onb.back": "Back",
    "onb.next": "Next",
    "onb.done": "Start using Sarthi",
    "onb.1.title": "Open a website",
    "onb.1.body": "You can browse any supported website here.",
    "onb.2.title": "Ask Sarthi",
    "onb.2.body": "Tell Sarthi what you want to accomplish.",
    "onb.3.title": "Review information",
    "onb.3.body": "Sarthi identifies the information required.",
    "onb.4.title": "Approve",
    "onb.4.body": "You decide which information can be used.",
    "onb.5.title": "Verify",
    "onb.5.body": "Sarthi checks the completed fields. You remain in control.",

    "stage.understand": "Understanding your request.",
    "stage.plan": "Planning the steps.",
    "stage.inspect": "Checking the form fields.",
    "stage.compare_tabs": "Reading the other open page to compare.",
    "stage.identify": "Checking what information is needed.",
    "stage.match": "Matching your saved details to the form.",
    "stage.request_data": "May I use your selected document details?",
    "stage.report": "Ready for you to review.",
    "stage.execute": "Filling the fields you approved.",
    "stage.verify": "Checking the completed fields.",
    "stage.browser": "Browser is ready.",
    "stage.tab": "New tab opened.",
    "stage.navigate": "Website opened.",
    "stage.control": "Control switched.",
    "stage.vault_bridge": "Selected document details are ready to review.",
    "stage.revoked": "Permission removed and details cleared.",
    "stage.stopped": "You stopped the task. No further actions will be performed.",
    "stage.cancelled": "You stopped the task. No further actions will be performed.",

    "vault.askTitle": "May I use your selected document details?",
    "vault.askBody": "Your {doc} may contain the details this website asks for. Share only the ticked fields with {origin}? AI permission stays separate.",
    "vault.locked": "Your Document Vault is locked. Open the Vault tab and unlock it to use document details.",
    "vault.signedOut": "Sign in and unlock your Document Vault to use saved document details.",
    "vault.noDocs": "No matching document is unlocked yet. You can still type values yourself below.",
    "vault.approveBtn": "Allow selected details",
  },
  hi: {
    "mode.simple": "सरल मोड",
    "mode.advanced": "उन्नत मोड",
    "settings.title": "सेटिंग्स",
    "settings.mode": "दिखने का तरीका",
    "settings.help": "त्वरित मार्गदर्शिका दिखाएँ",
    "start.title": "आप कहाँ जाना चाहते हैं?",
    "start.subtitle": "कोई वेबसाइट खोलें या फ़ॉर्म भरने में मदद लें। आप हमेशा स्वयं जाँचते और जमा करते हैं।",
    "start.placeholder": "वेबसाइट का पता लिखें, जैसे scholarships.gov.in",
    "start.open": "वेबसाइट खोलें",
    "start.official": "आधिकारिक सार्वजनिक सेवाएँ",
    "start.tasks": "प्रमुख कार्य",
    "agent.greeting": "नमस्ते! आप क्या करना चाहते हैं?",
    "agent.placeholder": "इस वेबसाइट के बारे में सारथी से पूछें…",
    "agent.send": "पूछें",
    "agent.stop": "रोकें",
    "agent.chip.fill": "फ़ॉर्म भरने में मदद करें",
    "agent.chip.scholarship": "छात्रवृत्ति खोजें",
    "agent.chip.explain": "यह वेबसाइट समझाएँ",
    "agent.chip.eligibility": "मेरी पात्रता जाँचें",
    "agent.chip.compare": "दो पेज की तुलना करें",
    "status.ready": "तैयार",
    "status.stopped": "आपने कार्य रोक दिया है। आगे कोई कार्रवाई नहीं होगी।",
    "group.ready": "भरने के लिए तैयार",
    "group.vault": "आपकी अनुमति चाहिए",
    "group.missing": "आपका उत्तर चाहिए",
    "group.blocked": "समर्थित नहीं",
    "group.blockedSub": "सुरक्षा कारणों से पासवर्ड, OTP, CAPTCHA या भुगतान फ़ील्ड सारथी नहीं भरता। इन्हें स्वयं वेबसाइट पर भरें।",
    "btn.reviewAll": "सभी देखें",
    "btn.approveSelected": "सुरक्षित फ़ील्ड चुनें",
    "btn.fillApproved": "स्वीकृत फ़ील्ड भरें",
    "btn.edit": "बदलें",
    "btn.skip": "छोड़ें",
    "btn.backToSite": "वेबसाइट पर लौटें",
    "onb.skip": "छोड़ें",
    "onb.back": "पीछे",
    "onb.next": "आगे",
    "onb.done": "शुरू करें",
    "onb.1.title": "वेबसाइट खोलें",
    "onb.1.body": "आप यहाँ कोई भी समर्थित वेबसाइट खोल सकते हैं।",
    "onb.2.title": "सारथी से पूछें",
    "onb.2.body": "बताएँ कि आप क्या करना चाहते हैं।",
    "onb.3.title": "जानकारी जाँचें",
    "onb.3.body": "सारथी जरूरी जानकारी की पहचान करता है।",
    "onb.4.title": "मंज़ूरी दें",
    "onb.4.body": "आप तय करते हैं कि कौन-सी जानकारी उपयोग हो।",
    "onb.5.title": "सत्यापित करें",
    "onb.5.body": "सारथी भरी गई जानकारी जाँचता है। नियंत्रण हमेशा आपके हाथ में है।",
    "stage.inspect": "फ़ॉर्म के खाने जाँचे जा रहे हैं।",
    "stage.request_data": "क्या मैं आपके चुने हुए दस्तावेज़ का विवरण उपयोग करूँ?",
    "vault.askTitle": "क्या मैं आपके चुने हुए दस्तावेज़ का विवरण उपयोग करूँ?",
  },
  mr: {
    "mode.simple": "सोपा मोड",
    "mode.advanced": "प्रगत मोड",
    "settings.title": "सेटिंग्ज",
    "settings.mode": "दृश्य मोड",
    "settings.help": "द्रुत मार्गदर्शक दाखवा",
    "start.title": "तुम्हाला कुठे जायचे आहे?",
    "start.subtitle": "वेबसाइट उघडा किंवा फॉर्म भरण्यास मदत घ्या. अंतिम तपासणी आणि सादरीकरण तुम्ही स्वतः करता.",
    "start.placeholder": "वेबसाइट पत्ता लिहा, उदा. scholarships.gov.in",
    "start.open": "वेबसाइट उघडा",
    "start.official": "अधिकृत सार्वजनिक सेवा",
    "start.tasks": "लोकप्रिय कामे",
    "agent.greeting": "नमस्कार! तुम्हाला काय करायचे आहे?",
    "agent.placeholder": "या वेबसाइटबद्दल सारथीला विचारा…",
    "agent.send": "विचारा",
    "agent.stop": "थांबवा",
    "agent.chip.fill": "फॉर्म भरण्यास मदत करा",
    "agent.chip.scholarship": "शिष्यवृत्ती शोधा",
    "agent.chip.explain": "ही वेबसाइट समजावून सांगा",
    "agent.chip.eligibility": "माझी पात्रता तपासा",
    "agent.chip.compare": "दोन पानांची तुलना करा",
    "status.ready": "तयार",
    "status.stopped": "तुम्ही काम थांबवले आहे. पुढे कोणतीही कृती होणार नाही.",
    "group.ready": "भरण्यासाठी तयार",
    "group.vault": "तुमची परवानगी हवी",
    "group.missing": "तुमचे उत्तर हवे",
    "group.blocked": "समर्थित नाही",
    "group.blockedSub": "सुरक्षेसाठी पासवर्ड, OTP, CAPTCHA किंवा पेमेंट फील्ड सारथी भरत नाही. ती स्वतः वेबसाइटवर भरा.",
    "btn.reviewAll": "सर्व पहा",
    "btn.approveSelected": "सुरक्षित फील्ड निवडा",
    "btn.fillApproved": "मंजूर फील्ड भरा",
    "btn.edit": "बदला",
    "btn.skip": "वगळा",
    "btn.backToSite": "वेबसाइटवर जा",
    "onb.skip": "वगळा",
    "onb.back": "मागे",
    "onb.next": "पुढे",
    "onb.done": "सुरू करा",
    "onb.1.title": "वेबसाइट उघडा",
    "onb.1.body": "तुम्ही इथे कोणतीही समर्थित वेबसाइट उघडू शकता.",
    "onb.2.title": "सारथीला विचारा",
    "onb.2.body": "तुम्हाला काय करायचे आहे ते सांगा.",
    "onb.3.title": "माहिती तपासा",
    "onb.3.body": "सारथी आवश्यक माहिती ओळखतो.",
    "onb.4.title": "मंजुरी द्या",
    "onb.4.body": "कोणती माहिती वापरायची हे तुम्ही ठरवता.",
    "onb.5.title": "खात्री करा",
    "onb.5.body": "सारथी भरलेली माहिती तपासतो. नियंत्रण नेहमी तुमच्याकडेच राहते.",
    "stage.inspect": "फॉर्ममधील फील्ड तपासले जात आहेत.",
    "stage.request_data": "मी तुमच्या निवडलेल्या कागदपत्रातील तपशील वापरू का?",
    "vault.askTitle": "मी तुमच्या निवडलेल्या कागदपत्रातील तपशील वापरू का?",
  },
};

export function tSarthi(lang, key, fallback = "") {
  const dict = SARTHI_COPY[lang] || SARTHI_COPY.en;
  return dict[key] || SARTHI_COPY.en[key] || fallback || key;
}

export function formatStageLabel(stage, rawLabel, mode, lang = "en") {
  if (mode === "advanced") return rawLabel || stage || "Event";
  const mapped = tSarthi(lang, `stage.${stage}`, "");
  if (mapped && mapped !== `stage.${stage}`) return mapped;
  // Soften fallback technical phrases cleanly.
  const low = String(rawLabel || "").toLowerCase();
  if (low.includes("dom") || low.includes("inspect")) return tSarthi(lang, "stage.inspect");
  if (low.includes("grant") || low.includes("vault")) return tSarthi(lang, "stage.request_data");
  if (low.includes("origin")) return "This website has changed. Please review before continuing.";
  if (low.includes("confidence")) return "I couldn't confidently identify this field. Please check it.";
  return rawLabel || "Working…";
}

export function formatStageDetail(stage, rawDetail, mode) {
  if (mode === "advanced") return rawDetail || "";
  if (stage === "stopped" || stage === "cancelled") return "";
  // Keep details concise and free of internal IDs/regex terms in Simple Mode.
  const txt = String(rawDetail || "");
  if (!txt) return "";
  if (/(tab_[0-9a-f]+|tsk_[0-9a-f]+|session\s+[0-9a-f]+|ssrf|dns-rebinding|dom|regex|ttl|idempotency|policy|vault\s+(?:bridge|consent)|deterministic|profile\s+permission|document\s+type\(s\)|ready\s*·)/i.test(txt)) {
    return "";
  }
  return txt;
}

/**
 * Turn technical errors into beginner-friendly 3-part messages:
 * What happened? Why? What can you do next?
 * Never leaks stack traces in Simple Mode.
 */
export function formatBeginnerError(err, mode = "simple", _lang = "en") {
  const raw = typeof err === "string" ? err : (err?.message || "Unexpected problem.");
  const status = Number(err?.status || 0);
  if (mode === "advanced") return raw;

  const low = raw.toLowerCase();
  if (low.includes("aborted") || low.includes("stopped by user") || low.includes("cancelled")) {
    return "You stopped the task. No further actions will be performed. Start a new request whenever you are ready.";
  }
  if (low.includes("origin changed") || low.includes("origin mismatch")) {
    return "This website has changed. It may have redirected to another page, so Sarthi paused to protect your details. Please review the page before continuing.";
  }
  if (low.includes("browser") && (low.includes("unavailable") || low.includes("disabled") || low.includes("launch"))) {
    return "Sarthi's browser is currently unavailable. This server does not have browser support running right now. You can still ask questions or use your Document Vault.";
  }
  if (low.includes("unsafe") || low.includes("blocked") || low.includes("private") || low.includes("localhost") || low.includes("scheme") || low.includes("ssrf")) {
    return "This website cannot be opened safely. Only public websites using standard web addresses are allowed. Please check the web address and try an official site.";
  }
  if (status === 401 || low.includes("sign in") || low.includes("authentication")) {
    return "Please sign in first. Opening websites and saving details require your account. Use the Sign in button at the top right.";
  }
  if (status === 429 || low.includes("too many")) {
    return "Too many requests were sent in a short time. Please wait a few seconds and try again.";
  }
  if (low.includes("hard-block") || low.includes("password") || low.includes("otp") || low.includes("captcha") || low.includes("payment")) {
    return "Sarthi cannot fill this sensitive field for your safety. Passwords, OTPs, CAPTCHAs, and payments must always be entered by you directly on the website.";
  }
  if (low.includes("timeout") || low.includes("could not open")) {
    return "The website took too long to respond or could not be reached. Check the web address and your connection, then try again.";
  }
  if (low.includes("expired") || low.includes("not found")) {
    return "Your browsing session ended to keep your data safe. Start again by opening the website from the address bar.";
  }
  return "Something did not work as expected. Please check the page and try again, or switch to Advanced Mode in Settings for technical details.";
}

export function formatFieldExplanation(field, lang = "en") {
  if (field.hard_blocked) {
    return tSarthi(lang, "group.blockedSub");
  }
  if (field.resolvedStatus === "vault_approval_needed") {
    return tSarthi(lang, "stage.request_data");
  }
  if (field.resolvedStatus === "ask_user") {
    return "I couldn't confidently identify this field. Please check it.";
  }
  if (field.resolvedStatus === "missing") {
    return `I couldn't find your ${String(field.label || "detail").toLowerCase()}. Please enter it if you want Sarthi to fill it.`;
  }
  if (field.resolvedStatus === "approval_required") {
    return "Please review this detail before I fill the form.";
  }
  if (field.resolvedSource === "profile") {
    return "Matched from your saved profile.";
  }
  if (field.resolvedSource === "vault") {
    return "From the document details you approved.";
  }
  if (field.resolvedSource === "user_edit") {
    return "You entered this value.";
  }
  return "Please check this field.";
}

export function sourceLabel(src, lang = "en") {
  return tSarthi(lang, `src.${src || "missing"}`, src || "Manual check");
}
