/* Samajh front-end: documents, forms, tracking, recommendations, centres.
   No framework, no inline handlers (CSP-safe), delegated events throughout. */

const $ = (id) => document.getElementById(id);

const LANG_NATIVE = {
  en: "English", hi: "हिंदी", mr: "मराठी", ta: "தமிழ்", te: "తెలుగు",
  bn: "বাংলা", gu: "ગુજરાતી", kn: "ಕನ್ನಡ", ml: "മലയാളം", pa: "ਪੰਜਾਬੀ",
};
const LANG_LOCALES = {
  en: "en-IN", hi: "hi-IN", mr: "mr-IN", ta: "ta-IN", te: "te-IN",
  bn: "bn-IN", gu: "gu-IN", kn: "kn-IN", ml: "ml-IN", pa: "pa-IN",
};

const state = {
  lang: localStorage.getItem("samajh_lang") || "en",
  langs: { ...LANG_NATIVE },
  locales: { ...LANG_LOCALES },
  retentionDays: 30,
  lastCentres: null,
  imageFile: null,
  lastAnalysis: null,
  lastSheet: null,
  busy: false,
  user: null,
  alerts: [],
  comfort: {
    size: Number(localStorage.getItem("samajh_size") || 100),
    contrast: localStorage.getItem("samajh_contrast") === "1",
    spacing: localStorage.getItem("samajh_spacing") === "1",
    autospeak: localStorage.getItem("samajh_autospeak") === "1",
  },
};

/* ============================== i18n ============================== */

const I18N = {
  en: {
    "tab.dash": "SARTHI",
    "tab.doc": "Read a document",
    "tab.forms": "Forms & guide",
    "tab.track": "My paperwork",
    "tab.foryou": "For you",
    "tab.centres": "Find a centre",
    "tab.autofill": "Auto-fill",
    "af.title": "Auto-fill your forms",
    "af.subtitle": "Your details stay in your browser, encrypted with your own passphrase. Fill any government form in one click without sending your documents anywhere.",
    "af.profileTitle": "Your secure profile",
    "af.formTitle": "Pick a form",
    "af.fillTitle": "Fill & use",
    "nav.signin": "Sign in",
    "doc.dropTitle": "Drop the document here",
    "doc.dropHint": "A bill, notice, agreement, letter or circular. Drag and drop, click, paste, or",
    "doc.camera": "use your phone camera",
    "doc.change": "Choose a different document",
    "doc.saveVault": "Save to my vault",
    "doc.pdf": "Download checklist PDF",
    "doc.saveToggle": "Keep this scan in my encrypted vault (auto-deletes after 30 days)",
    "doc.privacy": "Processed in memory. If you sign in and save, the scan is encrypted with a key only your account can open.",
    "doc.kicker": "The reading desk",
    "doc.lede": "Upload a document on the left. Samajh reads it with Gemma 4 and explains what it says, what it asks of you, and by when — in your language.",
    "doc.loading": "Reading the document…",
    "vault.title": "My vault",
    "vault.deleteAll": "Delete all stored scans",
    "forms.intro": "Ask about a government form, scheme or office. Samajh answers only from a verified knowledge base, tells you which documents are compulsory and which are optional, what extra costs to expect, where to go, and warns you about scams. It says honestly when it does not have verified information.",
    "forms.ask": "Your question",
    "forms.send": "Ask",
    "forms.checking": "Checking the records…",
    "track.gate": "Sign in to track your applications — the status of the process, deadlines, warnings and what to do next, so the paperwork keeps moving.",
    "track.title": "Applications in progress",
    "track.add": "Track new paperwork",
    "track.formLabel": "What are you applying for?",
    "track.custom": "Something else (type below)",
    "track.nameLabel": "Name (if not in the list)",
    "track.officeLabel": "Office / centre involved",
    "track.refLabel": "Reference / acknowledgement number",
    "track.dateLabel": "Target date (YYYY-MM-DD)",
    "track.remindLabel": "Warn me this many days before",
    "track.notesLabel": "Notes for yourself",
    "track.save": "Start tracking",
    "common.cancel": "Cancel",
    "foryou.gate": "Sign in to get recommendations for your situation — farmer, government employee, doctor, student, senior, worker or business owner. Schemes, benefits, extra costs and the forms to fill.",
    "foryou.title": "Schemes and benefits for you",
    "foryou.iam": "I am a",
    "foryou.also": "Also useful for everyone",
    "centres.title": "Where do I have to go?",
    "centres.lede": "Search the office directory by service and area. This is a sample directory — always confirm the address and hours on the official portal before travelling.",
    "centres.service": "Service",
    "centres.area": "Area, district or state",
    "centres.search": "Search centres",
    "centres.any": "Any service",
    "centres.none": "No centre found for that search. Try a different district or service.",
    "centres.maps": "Open in Maps",
    "centres.services": "Services",
    "privacy.link": "Privacy & security",
    "auth.title": "Your Samajh account",
    "auth.signin": "Sign in",
    "auth.register": "Create account",
    "auth.email": "Email",
    "auth.password": "Password",
    "auth.name": "Your name",
    "auth.role": "I am a",
    "auth.area": "Area / district (for centres and recommendations)",
    "auth.phone": "Phone (optional)",
    "auth.consent": "I understand Samajh stores only what I choose to save, encrypted, and that I can delete my account and data at any time.",
    "auth.note": "Your scans are encrypted with a key only your account can open. You can export or erase everything from the Account panel.",
    "account.title": "Account & privacy",
    "account.signedOut": "You are browsing as a guest. Nothing is stored unless you create an account. Sign in to keep an encrypted vault, track applications and get recommendations.",
    "account.saveProfile": "Save profile",
    "account.changePassword": "Change password",
    "account.currentPassword": "Current password",
    "account.newPassword": "New password (8+ characters)",
    "account.privacyTitle": "Privacy & security",
    "account.export": "Download my data (JSON)",
    "account.logout": "Sign out",
    "account.delete": "Delete account and all data",
    "account.deleteConfirm": "This deletes your account, every stored scan, application and alert. This cannot be undone. Continue?",
    "alerts.title": "Alerts and warnings",
    "alerts.empty": "Nothing needs attention right now. Deadlines from your scans and tracked applications appear here.",
    "alerts.add": "Set a reminder",
    "alerts.what": "What should we remind you about?",
    "alerts.when": "Date (YYYY-MM-DD)",
    "alerts.save": "Save reminder",
    "alerts.dismiss": "Done",
    "alerts.delete": "Delete",
    "comfort.title": "Comfort settings",
    "comfort.size": "Text size",
    "comfort.contrast": "High contrast",
    "comfort.spacing": "Easy-reading spacing",
    "comfort.autospeak": "Read answers aloud automatically (text to speech)",
    "comfort.ttsNote": "Text to speech uses your device's voices. You can also press \"Read aloud\" on any answer.",
    "btn.read": "Read aloud",
    "btn.stop": "Stop reading",
    "btn.view": "Open",
    "btn.reread": "Read again",
    "btn.download": "Download",
    "btn.delete": "Delete",
    "btn.pdf": "Checklist PDF",
    "btn.track": "Track this process",
    "status.started": "Started",
    "status.documents_gathered": "Documents gathered",
    "status.submitted": "Submitted",
    "status.under_review": "Under review",
    "status.action_needed": "Action needed from you",
    "status.approved": "Approved",
    "status.rejected": "Rejected",
    "status.completed": "Completed",
    "sheet.compulsory": "Compulsory documents",
    "sheet.optional": "Optional / extra documents",
    "sheet.costs": "Costs involved",
    "sheet.where": "Where to go",
    "sheet.processing": "How long it takes",
    "sheet.warnings": "Warnings — stay safe",
    "sheet.steps": "Steps in order",
    "sheet.verify": "Always verify on the official portal before you act.",
    "analysis.actions": "What to do",
    "analysis.deadlines": "Deadlines",
    "analysis.flags": "Watch out for",
    "analysis.verdicts": "Two honest verdicts",
    "analysis.canIgnore": "You can set this aside:",
    "analysis.needsAttention": "This needs attention:",
    "analysis.pro": "A professional may help:",
    "analysis.noPro": "No professional needed:",
    "analysis.facts": "Key facts",
    "analysis.saved": "Encrypted copy saved to your vault.",
    "analysis.overdue": "OVERDUE",
    "analysis.actby": "ACT BY",
    "analysis.actsoon": "ACT SOON",
    "analysis.ignore": "CAN BE IGNORED",
    "analysis.onfile": "ON FILE",
    "urgency.now": "do now",
    "urgency.soon": "do soon",
    "urgency.later": "when you can",
    "days.past": "days past",
    "days.today": "today",
    "days.left": "days left",
    "vault.empty": "No saved scans yet. Toggle \"Keep this scan\" before uploading.",
    "vault.expires": "auto-deletes",
    "err.reach": "Could not reach the service. Check your connection and try again.",
    "err.generic": "Something went wrong. Please try again.",
    "toast.saved": "Saved.",
    "toast.deleted": "Deleted.",
    "foryou.benefits": "What you get",
    "foryou.eligibility": "Who can apply",
    "foryou.documents": "Documents to keep ready",
    "foryou.costs": "Extra costs to plan for",
    "foryou.where": "Where to go",
    "foryou.forms": "Forms to fill in Samajh",
    "foryou.steps": "Steps in order",
    "foryou.warnings": "Warnings",
    "foryou.official": "Official portal",
    "roles.citizen": "General citizen",
    "roles.farmer": "Farmer",
    "roles.govt_employee": "Government service employee",
    "roles.doctor": "Doctor",
    "roles.student": "Student",
    "roles.senior_citizen": "Senior citizen",
    "roles.entrepreneur": "Business owner / entrepreneur",
    "roles.worker": "Worker (unorganised sector)",

    /* homepage */
    "home.workspace.label": "SARTHI workspace",
    "home.workspace.back": "Back to homepage",
    "home.eyebrow": "Citizen paperwork, without the fog",
    "home.titleA": "Government processes,",
    "home.titleB": "made understandable.",
    "home.lede": "Understand documents, find the right guidance and take your next step with confidence.",
    "home.ctaOpen": "Open SARTHI",
    "home.ctaHow": "Discover how it works",
    "home.promise1": "Ten languages",
    "home.promise2": "Private by design",
    "home.promise3": "Plain-language guidance",
    "home.note": "No account needed to read a document or ask a question. Sign in only when you want to save, track or personalise.",
    "home.story.eyebrow": "One notice, four states of mind",
    "home.story.titleA": "From confusion",
    "home.story.titleB": "to confidence.",
    "home.ch1.word": "Confusion",
    "home.ch1.lede": "A notice arrives with dense clauses, a reference number and a date you almost missed.",
    "home.ch1.detail": "You are not sure what it asks, whether it is urgent, or where to begin.",
    "home.ch2.word": "Understanding",
    "home.ch2.lede": "The same notice, laid out plainly: what it says, what it asks of you and by when.",
    "home.ch2.detail": "Key facts, deadlines, actions and red flags — in the language you read best.",
    "home.ch3.word": "Guidance",
    "home.ch3.lede": "One clear next step, then another. Documents to gather, forms to fill, costs to expect.",
    "home.ch3.detail": "Compulsory and optional documents are kept separate, with warnings about scams and extra fees.",
    "home.ch4.word": "Confidence",
    "home.ch4.lede": "You know what to do, by when, and where to go. Keep the process tracked and move on.",
    "home.ch4.detail": "Samajh explains and helps you prepare. Official decisions always stay with the government.",
    "home.cap.eyebrow": "Six ways Samajh helps",
    "home.cap.title": "One calm desk for the paperwork that usually scares people.",
    "home.cap.lede": "Read, plan, track and act — without guessing what an official document means.",
    "home.cap1.title": "Read a document",
    "home.cap1.desc": "Upload or photograph a bill, notice, letter, agreement or circular. Get a plain-language explanation, key facts, deadlines, next actions and scam warnings — with read-aloud and a printable checklist PDF.",
    "home.cap1.link": "Open the reading desk",
    "home.cap2.title": "Forms & guide",
    "home.cap2.desc": "Ask about a government form, scheme or office. See compulsory and optional documents, costs to plan for, where to go, how long it takes, warnings and step-by-step guidance from a verified knowledge base.",
    "home.cap2.link": "Ask about a form",
    "home.cap3.title": "My paperwork",
    "home.cap3.desc": "Keep every application in one place with its status, reference number, office, target date and timeline. Reminders and alerts show what needs attention.",
    "home.cap3.link": "Open my paperwork",
    "home.cap4.title": "For you",
    "home.cap4.desc": "Tell Samajh who you are — student, farmer, worker, business owner and more — and see schemes, benefits, extra costs, documents and forms that fit your situation.",
    "home.cap4.link": "See what fits you",
    "home.cap5.title": "Auto-fill",
    "home.cap5.desc": "Store your details once in a profile encrypted in your browser with your passphrase. Map them onto supported form templates, then copy, print or download locally.",
    "home.cap5.link": "Open auto-fill",
    "home.cap6.title": "Find a centre",
    "home.cap6.desc": "Search the office directory by service and area for Passport Seva Kendras, Aadhaar centres, RTOs, CSCs, tehsil offices and more. Open a result in Maps and confirm details before travelling.",
    "home.cap6.link": "Find a centre",
    "home.aud.eyebrow": "Who Samajh is for",
    "home.aud.title": "Made for people, not paperwork.",
    "home.aud.lede": "Samajh is for anyone who has ever stared at an official letter and wondered what it actually means. You do not need to be good with computers or speak English to use it.",
    "home.aud1.name": "Students",
    "home.aud1.line": "Scholarships, admissions and college circulars.",
    "home.aud1.desc": "Know what a notice asks for, which documents to keep ready and what to do before the deadline.",
    "home.aud2.name": "Farmers",
    "home.aud2.line": "Scheme letters, land papers and application forms.",
    "home.aud2.desc": "Understand what a letter says and see the schemes, costs and offices connected to your situation.",
    "home.aud3.name": "Workers",
    "home.aud3.line": "Registration, wages and benefit notices.",
    "home.aud3.desc": "Read confusing paperwork in your language and keep track of the steps that follow.",
    "home.aud4.name": "Small business owners",
    "home.aud4.line": "Licences, registrations and everyday notices.",
    "home.aud4.desc": "Prepare the right documents, understand where to go and keep each application moving.",
    "home.aud5.name": "Everyday citizens",
    "home.aud5.line": "Bills, public services and official letters.",
    "home.aud5.desc": "Turn dense official language into clear facts, dates and a next step you can take.",
    "home.how.eyebrow": "How it works",
    "home.how.title": "Three steps from “I don’t understand” to “I know what to do.”",
    "home.how.step1.k": "Step one",
    "home.how.step1.title": "Bring your document or question.",
    "home.how.step1.desc": "Photograph or upload a bill, notice, letter, agreement or circular. Or type a question about a government form, scheme or office.",
    "home.how.step2.k": "Step two",
    "home.how.step2.title": "Understand the guidance in your language.",
    "home.how.step2.desc": "Samajh reads it with Gemma 4 and lays it out plainly: what it says, what it asks of you, what it may cost and by when — in any of ten languages.",
    "home.how.step3.k": "Step three",
    "home.how.step3.title": "Take your next step with confidence.",
    "home.how.step3.desc": "Follow numbered actions, keep an application timeline, prepare supported forms with auto-fill or find which office to visit. Always verify on the official portal before acting.",
    "home.trust.eyebrow": "Trust & transparency",
    "home.trust.title": "Clarity comes with honesty.",
    "home.trust.lede": "Samajh is here to explain, prepare and point you in the right direction — never to pretend it is the government.",
    "home.trust1.title": "Multilingual assistance",
    "home.trust1.desc": "Ask in any of ten languages: English, Hindi, Marathi, Tamil, Telugu, Bengali, Gujarati, Kannada, Malayalam or Punjabi. Answers, read-aloud and checklist PDFs follow your language.",
    "home.trust2.title": "Privacy-conscious handling",
    "home.trust2.desc": "Documents are processed in memory and nothing is saved unless you choose. Saved scans are encrypted with a key only your account can open and auto-delete after 30 days.",
    "home.trust3.title": "Understandable explanations",
    "home.trust3.desc": "Key facts, deadlines, warnings and next actions are laid out in order. Form guidance separates compulsory documents, optional documents, costs and processing time.",
    "home.trust4.title": "Clear about AI",
    "home.trust4.desc": "Samajh uses AI to help explain documents and answer questions. It can be incomplete or wrong, so always confirm fees, documents, addresses and deadlines on the official government portal before you act.",
    "home.trust.boundaryTitle": "What Samajh does — and doesn't do",
    "home.trust.does": "What it does",
    "home.trust.doesnt": "What it doesn't do",
    "home.trust.do1": "Explains documents in plain language and flags deadlines or scam warnings.",
    "home.trust.do2": "Guides you through forms using a verified knowledge base.",
    "home.trust.do3": "Tracks applications you add yourself.",
    "home.trust.do4": "Suggests schemes for your profile and finds offices in a sample directory.",
    "home.trust.do5": "Auto-fills supported form templates locally, in your browser.",
    "home.trust.dont1": "Submit government applications on your behalf.",
    "home.trust.dont2": "Process government payments.",
    "home.trust.dont3": "Retrieve live government application statuses.",
    "home.trust.dont4": "Replace official portals, offices or decisions.",
    "home.trust.note": "AI guidance is a starting point, not an official decision. Verify every fee, document and deadline on the official government portal before you act.",
    "home.close.eyebrow": "Start with one document or one question",
    "home.close.titleA": "Your next step starts with",
    "home.close.titleB": "understanding.",
    "home.close.desc": "Open SARTHI and bring the letter, form or question that has been sitting on your desk. We will help you make sense of it.",
    "home.close.cta": "Open SARTHI",
    "home.close.secondary": "See all six tools",
    "home.close.note": "No account needed to read a document or ask a question. Sign in only when you want to save, track or personalise.",

    /* SARTHI dashboard */
    "dash.eyebrow": "Your citizen assistance desk",
    "dash.greetGuest": "Good to have you here.",
    "dash.greetNamed": "Good to have you here, {name}.",
    "dash.question": "What would you like help with?",
    "dash.ledeGuest": "Bring the letter, form or question that has been waiting on your desk. Start anywhere — nothing is saved unless you choose.",
    "dash.ledeSignedIn": "Your desk is ready, {name}. Pick up where you left off, or start something new.",
    "dash.account.guest": "Guest",
    "dash.account.signedIn": "Signed in",
    "dash.meta.language": "Language",
    "dash.meta.account": "Account",
    "dash.meta.privacy": "Privacy",
    "dash.meta.privacyValue": "Encrypted when saved",
    "dash.pass.label": "SARTHI · CITIZEN DESK",
    "dash.pass.file": "FILE 01",
    "dash.pass.line1": "Read · Ask · Track",
    "dash.pass.line2": "Prepare · Fill · Find",
    "dash.pass.stamp": "Ready when you are",
    "dash.pass.guest": "Guest desk",
    "dash.actions.kicker": "Start here",
    "dash.actions.title": "Six ways to move your paperwork forward.",
    "dash.actions.lede": "Choose the door that fits the task in front of you. Every tool opens in the same desk.",
    "dash.action.doc.title": "Read a document",
    "dash.action.doc.desc": "Upload a bill, notice or letter and get a plain-language reading.",
    "dash.action.forms.title": "Find forms and guidance",
    "dash.action.forms.desc": "Ask about a form, scheme or office and see what to prepare.",
    "dash.action.track.title": "Track paperwork",
    "dash.action.track.desc": "Keep applications, deadlines and references in one place.",
    "dash.action.foryou.title": "Explore recommendations",
    "dash.action.foryou.desc": "See schemes and benefits that fit your situation.",
    "dash.action.autofill.title": "Open Auto-fill",
    "dash.action.autofill.desc": "Fill supported forms locally, with details encrypted in your browser.",
    "dash.action.centres.title": "Find a centre",
    "dash.action.centres.desc": "Search the office directory and plan where to go.",
    "dash.loading": "Gathering your desk…",
    "dash.loading.alerts": "Checking reminders…",
    "dash.loading.paperwork": "Opening your paperwork…",
    "dash.loading.docs": "Opening your saved documents…",
    "dash.loading.activity": "Looking back over your records…",
    "dash.loading.reco": "Reading recommendations…",
    "dash.loading.centres": "Opening the centre directory…",
    "dash.retry": "Try again",
    "dash.error": "This part of the desk could not be loaded just now.",
    "dash.gate.signin": "Sign in",
    "dash.alerts.kicker": "Alerts & reminders",
    "dash.alerts.title": "What needs attention",
    "dash.alerts.note": "Reminders come from your own tracked paperwork and saved scans. They are not official government notices.",
    "dash.alerts.gate": "Sign in to see reminders and deadlines from your own paperwork.",
    "dash.alerts.empty": "Nothing needs attention right now.",
    "dash.alerts.emptyNote": "When a target date or saved deadline approaches, it will appear here.",
    "dash.alerts.open": "Open all alerts",
    "dash.alerts.more": "{n} more in Alerts.",
    "dash.paperwork.kicker": "My paperwork",
    "dash.paperwork.title": "Applications in progress",
    "dash.paperwork.note": "Tracking is maintained by you in Samajh. It is not an official government status.",
    "dash.paperwork.gate": "Sign in to keep and track your applications.",
    "dash.paperwork.empty": "No applications tracked yet.",
    "dash.paperwork.emptyNote": "Add the paperwork you are waiting on so its status and dates stay in one place.",
    "dash.paperwork.open": "Open my paperwork",
    "dash.paperwork.add": "Track new paperwork",
    "dash.paperwork.more": "{n} more in My paperwork.",
    "dash.paperwork.events": "{n} events",
    "dash.docs.kicker": "Saved documents",
    "dash.docs.title": "Your encrypted vault",
    "dash.docs.note": "Only document details are shown here. The files themselves stay encrypted in your vault.",
    "dash.docs.retention": "Saved scans auto-delete after {days} days, or the moment you delete them.",
    "dash.docs.retentionGeneric": "Saved scans auto-delete after the retention period, or the moment you delete them.",
    "dash.docs.gate": "Sign in to see the documents you have saved.",
    "dash.docs.empty": "No saved documents yet.",
    "dash.docs.emptyNote": "Turn on “Keep this scan” before uploading a document and it will appear here.",
    "dash.docs.open": "Open the reading desk",
    "dash.docs.more": "{n} more in your vault.",
    "dash.docs.untitled": "Untitled scan",
    "dash.docs.read": "Reading saved",
    "dash.docs.unread": "Not read yet",
    "dash.activity.kicker": "Recent activity",
    "dash.activity.title": "What has moved",
    "dash.activity.note": "Built only from your tracked applications and saved documents.",
    "dash.activity.gate": "Sign in to see recent activity from your own records.",
    "dash.activity.empty": "Nothing has moved yet.",
    "dash.activity.emptyNote": "Read a document or start tracking an application and the next real step will appear here.",
    "dash.activity.scanSaved": "Saved to your encrypted vault",
    "dash.activity.partial": "Some records could not be loaded, so this list may be incomplete.",
    "dash.reco.kicker": "For you",
    "dash.reco.title": "Schemes worth a look",
    "dash.reco.note": "Suggestions come from Samajh's local knowledge base. They are a starting point, not verified official information.",
    "dash.reco.gate": "Sign in to see schemes and benefits for your profile.",
    "dash.reco.empty": "No recommendations for this profile yet.",
    "dash.reco.emptyNote": "Choose a different role in For you to see other schemes.",
    "dash.reco.open": "Explore all recommendations",
    "dash.reco.local": "Local knowledge base",
    "dash.reco.verify": "Verify on the official portal",
    "dash.reco.forRole": "For {role}",
    "dash.centres.kicker": "Find a centre",
    "dash.centres.title": "Where to go next",
    "dash.centres.note": "A sample from the office directory — not a live nearby search. Confirm the address and hours on the official portal before travelling.",
    "dash.centres.empty": "No sample centres to show right now.",
    "dash.centres.emptyNote": "Open the full directory to search by service and area.",
    "dash.centres.open": "Open the centre directory",
    "dash.centres.maps": "Open in Maps",
    "dash.centres.sample": "Sample directory",
    "dash.privacy.title": "Your desk, your data",
    "dash.privacy.body": "Nothing personal is saved unless you choose. Saved scans are encrypted with a key only your account can open. Signing out clears this dashboard.",
    "dash.privacy.link": "Read the privacy note",
  },
  hi: {
    "tab.dash": "SARTHI",
    "tab.doc": "दस्तावेज़ पढ़ें",
    "tab.forms": "फ़ॉर्म और मार्गदर्शन",
    "tab.track": "मेरा कागज़ी काम",
    "tab.foryou": "आपके लिए",
    "tab.centres": "केंद्र खोजें",
    "tab.autofill": "ऑटो-फिल",
    "nav.signin": "साइन इन",
    "doc.dropTitle": "दस्तावेज़ यहाँ छोड़ें",
    "doc.dropHint": "बिल, नोटिस, एग्रीमेंट, चिट्ठी या सर्कुलर। ड्रैग करें, क्लिक करें, पेस्ट करें, या",
    "doc.camera": "फ़ोन का कैमरा इस्तेमाल करें",
    "doc.change": "दूसरा दस्तावेज़ चुनें",
    "doc.saveVault": "मेरे वॉल्ट में सहेजें",
    "doc.pdf": "चेकलिस्ट PDF डाउनलोड करें",
    "doc.saveToggle": "इस स्कैन को मेरे एन्क्रिप्टेड वॉल्ट में रखें (30 दिन बाद अपने-आप हट जाएगा)",
    "doc.privacy": "प्रोसेसिंग मेमोरी में होती है। साइन इन करके सहेजें तो स्कैन ऐसी चाबी से एन्क्रिप्ट होता है जो सिर्फ़ आपका अकाउंट खोल सकता है।",
    "doc.kicker": "रीडिंग डेस्क",
    "doc.lede": "बाईं ओर दस्तावेज़ अपलोड करें। Samajh उसे Gemma 4 से पढ़कर आपकी भाषा में समझाता है — क्या लिखा है, आपसे क्या चाहता है, और कब तक।",
    "doc.loading": "दस्तावेज़ पढ़ा जा रहा है…",
    "vault.title": "मेरा वॉल्ट",
    "vault.deleteAll": "सभी सहेजे स्कैन हटाएँ",
    "forms.intro": "किसी सरकारी फ़ॉर्म, योजना या दफ़्तर के बारे में पूछें। Samajh सिर्फ़ सत्यापित जानकारी से जवाब देता है — कौन-से दस्तावेज़ ज़रूरी हैं, कौन-से वैकल्पिक, कितना ख़र्च आएगा, कहाँ जाना है, और धोखाधड़ी की चेतावनी।",
    "forms.ask": "आपका सवाल",
    "forms.send": "पूछें",
    "forms.checking": "रिकॉर्ड देखे जा रहे हैं…",
    "track.gate": "साइन इन करें और अपने आवेदन ट्रैक करें — प्रक्रिया की स्थिति, समय-सीमा, चेतावनी और आगे क्या करना है।",
    "track.title": "चल रहे आवेदन",
    "track.add": "नया कागज़ी काम ट्रैक करें",
    "track.formLabel": "आप किस चीज़ के लिए आवेदन कर रहे हैं?",
    "track.custom": "कुछ और (नीचे लिखें)",
    "track.nameLabel": "नाम (अगर सूची में नहीं है)",
    "track.officeLabel": "संबंधित दफ़्तर / केंद्र",
    "track.refLabel": "संदर्भ / पावती नंबर",
    "track.dateLabel": "लक्ष्य तिथि (YYYY-MM-DD)",
    "track.remindLabel": "कितने दिन पहले चेतावनी दें",
    "track.notesLabel": "अपने लिए नोट",
    "track.save": "ट्रैकिंग शुरू करें",
    "common.cancel": "रद्द करें",
    "foryou.gate": "साइन इन करें और अपनी स्थिति के अनुसार सुझाव पाएँ — किसान, सरकारी कर्मचारी, डॉक्टर, छात्र, वरिष्ठ नागरिक, श्रमिक या व्यवसायी। योजनाएँ, लाभ, ख़र्च और भरने वाले फ़ॉर्म।",
    "foryou.title": "आपके लिए योजनाएँ और लाभ",
    "foryou.iam": "मैं हूँ",
    "foryou.also": "सबके लिए उपयोगी",
    "centres.title": "मुझे कहाँ जाना है?",
    "centres.lede": "सेवा और इलाक़े से दफ़्तरों की सूची में खोजें। यह नमूना सूची है — जाने से पहले पते और समय की पुष्टि आधिकारिक पोर्टल पर करें।",
    "centres.service": "सेवा",
    "centres.area": "इलाक़ा, ज़िला या राज्य",
    "centres.search": "केंद्र खोजें",
    "centres.any": "कोई भी सेवा",
    "centres.none": "इस खोज के लिए कोई केंद्र नहीं मिला। दूसरा ज़िला या सेवा आज़माएँ।",
    "centres.maps": "मैप में खोलें",
    "centres.services": "सेवाएँ",
    "privacy.link": "निजता और सुरक्षा",
    "auth.title": "आपका Samajh अकाउंट",
    "auth.signin": "साइन इन",
    "auth.register": "अकाउंट बनाएँ",
    "auth.email": "ईमेल",
    "auth.password": "पासवर्ड",
    "auth.name": "आपका नाम",
    "auth.role": "मैं हूँ",
    "auth.area": "इलाक़ा / ज़िला (केंद्र और सुझाव के लिए)",
    "auth.phone": "फ़ोन (वैकल्पिक)",
    "auth.consent": "मैं समझता/समझती हूँ कि Samajh सिर्फ़ वही सहेजता है जो मैं चुनता/चुनती हूँ, एन्क्रिप्ट करके, और मैं कभी भी अकाउंट और डेटा मिटा सकता/सकती हूँ।",
    "auth.note": "आपके स्कैन ऐसी चाबी से एन्क्रिप्ट हैं जो सिर्फ़ आपका अकाउंट खोल सकता है। अकाउंट पैनल से पूरा डेटा डाउनलोड या मिटाया जा सकता है।",
    "account.title": "अकाउंट और निजता",
    "account.signedOut": "आप मेहमान के रूप में देख रहे हैं। अकाउंट बनाए बिना कुछ भी सहेजा नहीं जाता। साइन इन करें — एन्क्रिप्टेड वॉल्ट, ट्रैकिंग और सुझावों के लिए।",
    "account.saveProfile": "प्रोफ़ाइल सहेजें",
    "account.changePassword": "पासवर्ड बदलें",
    "account.currentPassword": "मौजूदा पासवर्ड",
    "account.newPassword": "नया पासवर्ड (8+ अक्षर)",
    "account.privacyTitle": "निजता और सुरक्षा",
    "account.export": "मेरा डेटा डाउनलोड करें (JSON)",
    "account.logout": "साइन आउट",
    "account.delete": "अकाउंट और सारा डेटा मिटाएँ",
    "account.deleteConfirm": "इससे आपका अकाउंट, हर सहेजा स्कैन, आवेदन और अलर्ट मिट जाएगा। इसे वापस नहीं लाया जा सकता। जारी रखें?",
    "alerts.title": "अलर्ट और चेतावनियाँ",
    "alerts.empty": "अभी किसी चीज़ पर ध्यान देने की ज़रूरत नहीं। आपके स्कैन और आवेदनों की समय-सीमाएँ यहाँ दिखेंगी।",
    "alerts.add": "रिमाइंडर लगाएँ",
    "alerts.what": "किस बात की याद दिलाएँ?",
    "alerts.when": "तारीख़ (YYYY-MM-DD)",
    "alerts.save": "रिमाइंडर सहेजें",
    "alerts.dismiss": "हो गया",
    "alerts.delete": "हटाएँ",
    "comfort.title": "आराम सेटिंग्स",
    "comfort.size": "अक्षर का आकार",
    "comfort.contrast": "हाई कंट्रास्ट",
    "comfort.spacing": "पढ़ने में आसान स्पेसिंग",
    "comfort.autospeak": "जवाब अपने-आप पढ़कर सुनाएँ (टेक्स्ट टू स्पीच)",
    "comfort.ttsNote": "टेक्स्ट टू स्पीच आपके डिवाइस की आवाज़ें इस्तेमाल करता है। किसी भी जवाब पर \"पढ़कर सुनाएँ\" दबा सकते हैं।",
    "btn.read": "पढ़कर सुनाएँ",
    "btn.stop": "पढ़ना रोकें",
    "btn.view": "खोलें",
    "btn.reread": "फिर पढ़ें",
    "btn.download": "डाउनलोड",
    "btn.delete": "हटाएँ",
    "btn.pdf": "चेकलिस्ट PDF",
    "btn.track": "यह काम ट्रैक करें",
    "status.started": "शुरू",
    "status.documents_gathered": "दस्तावेज़ जुटाए",
    "status.submitted": "जमा",
    "status.under_review": "समीक्षा में",
    "status.action_needed": "आपसे कार्रवाई चाहिए",
    "status.approved": "स्वीकृत",
    "status.rejected": "अस्वीकृत",
    "status.completed": "पूरा",
    "sheet.compulsory": "ज़रूरी दस्तावेज़",
    "sheet.optional": "वैकल्पिक / अतिरिक्त दस्तावेज़",
    "sheet.costs": "लगने वाला ख़र्च",
    "sheet.where": "कहाँ जाना है",
    "sheet.processing": "कितना समय लगेगा",
    "sheet.warnings": "चेतावनियाँ — सावधान रहें",
    "sheet.steps": "क्रम में कदम",
    "sheet.verify": "काम करने से पहले आधिकारिक पोर्टल पर ज़रूर पुष्टि करें।",
    "analysis.actions": "क्या करना है",
    "analysis.deadlines": "समय-सीमाएँ",
    "analysis.flags": "इनसे सावधान",
    "analysis.verdicts": "दो साफ़ राय",
    "analysis.canIgnore": "इसे रख सकते हैं:",
    "analysis.needsAttention": "इस पर ध्यान चाहिए:",
    "analysis.pro": "विशेषज्ञ मदद कर सकता है:",
    "analysis.noPro": "किसी विशेषज्ञ की ज़रूरत नहीं:",
    "analysis.facts": "मुख्य तथ्य",
    "analysis.saved": "एन्क्रिप्टेड कॉपी आपके वॉल्ट में सहेज दी गई।",
    "analysis.overdue": "समय बीत गया",
    "analysis.actby": "इस तारीख़ तक",
    "analysis.actsoon": "जल्दी करें",
    "analysis.ignore": "नज़रअंदाज़ कर सकते हैं",
    "analysis.onfile": "फ़ाइल पर",
    "urgency.now": "अभी करें",
    "urgency.soon": "जल्दी करें",
    "urgency.later": "जब मौका मिले",
    "days.past": "दिन पहले",
    "days.today": "आज",
    "days.left": "दिन बाकी",
    "vault.empty": "अभी कोई स्कैन सहेजा नहीं है। अपलोड से पहले \"यह स्कैन रखें\" चुनें।",
    "vault.expires": "अपने-आप हटेगा",
    "err.reach": "सेवा तक नहीं पहुँच सके। कनेक्शन जाँचें और फिर कोशिश करें।",
    "err.generic": "कुछ गड़बड़ हुई। फिर कोशिश करें।",
    "toast.saved": "सहेजा गया।",
    "toast.deleted": "हटा दिया।",
    "foryou.benefits": "आपको क्या मिलेगा",
    "foryou.eligibility": "कौन आवेदन कर सकता है",
    "foryou.documents": "तैयार रखने वाले दस्तावेज़",
    "foryou.costs": "अतिरिक्त ख़र्च",
    "foryou.where": "कहाँ जाना है",
    "foryou.forms": "Samajh में भरने वाले फ़ॉर्म",
    "foryou.steps": "क्रम में कदम",
    "foryou.warnings": "चेतावनियाँ",
    "foryou.official": "आधिकारिक पोर्टल",
    "roles.citizen": "आम नागरिक",
    "roles.farmer": "किसान",
    "roles.govt_employee": "सरकारी कर्मचारी",
    "roles.doctor": "डॉक्टर",
    "roles.student": "छात्र",
    "roles.senior_citizen": "वरिष्ठ नागरिक",
    "roles.entrepreneur": "व्यवसायी / उद्यमी",
    "roles.worker": "श्रमिक (असंगठित)",

    /* homepage */
    "home.workspace.label": "SARTHI कार्यक्षेत्र",
    "home.workspace.back": "होमपेज पर वापस",
    "home.eyebrow": "नागरिकों के कागज़ी काम, बिना उलझन",
    "home.titleA": "सरकारी प्रक्रियाएँ,",
    "home.titleB": "आसान समझ में।",
    "home.lede": "दस्तावेज़ समझें, सही मार्गदर्शन पाएँ और भरोसे के साथ अपना अगला कदम उठाएँ।",
    "home.ctaOpen": "SARTHI खोलें",
    "home.ctaHow": "देखें यह कैसे काम करता है",
    "home.promise1": "दस भाषाएँ",
    "home.promise2": "निजता के साथ बना",
    "home.promise3": "आसान भाषा में मार्गदर्शन",
    "home.note": "दस्तावेज़ पढ़ने या सवाल पूछने के लिए अकाउंट की ज़रूरत नहीं। सहेजने, ट्रैक करने या निजीकृत करने के लिए ही साइन इन करें।",
    "home.story.eyebrow": "एक नोटिस, मन की चार हालतें",
    "home.story.titleA": "उलझन से",
    "home.story.titleB": "भरोसे तक।",
    "home.ch1.word": "उलझन",
    "home.ch1.lede": "एक नोटिस आता है — घने जुमलों, संदर्भ नंबर और एक तारीख़ के साथ जो लगभग छूट ही गई थी।",
    "home.ch1.detail": "समझ नहीं आता कि यह क्या माँगता है, ज़रूरी है या नहीं, और शुरुआत कहाँ से करें।",
    "home.ch2.word": "समझ",
    "home.ch2.lede": "वही नोटिस, साफ़-सुथरे ढंग से: क्या कहता है, आपसे क्या चाहता है और कब तक।",
    "home.ch2.detail": "मुख्य तथ्य, समय-सीमाएँ, कदम और चेतावनियाँ — उसी भाषा में जो आप सबसे अच्छी तरह पढ़ते हैं।",
    "home.ch3.word": "मार्गदर्शन",
    "home.ch3.lede": "एक साफ़ अगला कदम, फिर दूसरा। जुटाने वाले दस्तावेज़, भरने वाले फ़ॉर्म, अपेक्षित ख़र्च।",
    "home.ch3.detail": "ज़रूरी और वैकल्पिक दस्तावेज़ अलग-अलग रखे जाते हैं, साथ में धोखाधड़ी और अतिरिक्त शुल्क की चेतावनियाँ।",
    "home.ch4.word": "भरोसा",
    "home.ch4.lede": "आपको पता है क्या करना है, कब तक और कहाँ जाना है। प्रक्रिया ट्रैक रखें और आगे बढ़ें।",
    "home.ch4.detail": "Samajh समझाता है और तैयारी में मदद करता है। आधिकारिक फ़ैसले हमेशा सरकार के ही होते हैं।",
    "home.cap.eyebrow": "Samajh के छह तरीक़े",
    "home.cap.title": "उस कागज़ी काम के लिए एक शांत मेज़ जो आम तौर पर डराता है।",
    "home.cap.lede": "पढ़ें, योजना बनाएँ, ट्रैक करें और आगे बढ़ें — बिना अंदाज़े के कि सरकारी दस्तावेज़ का मतलब क्या है।",
    "home.cap1.title": "दस्तावेज़ पढ़ें",
    "home.cap1.desc": "बिल, नोटिस, चिट्ठी, एग्रीमेंट या सर्कुलर अपलोड करें या फ़ोटो लें। आसान भाषा में समझ, मुख्य तथ्य, समय-सीमाएँ, अगले कदम और धोखाधड़ी की चेतावनियाँ पाएँ — पढ़कर सुनाने और प्रिंट करने योग्य चेकलिस्ट PDF के साथ।",
    "home.cap1.link": "रीडिंग डेस्क खोलें",
    "home.cap2.title": "फ़ॉर्म और मार्गदर्शन",
    "home.cap2.desc": "सरकारी फ़ॉर्म, योजना या दफ़्तर के बारे में पूछें। सत्यापित जानकारी से ज़रूरी और वैकल्पिक दस्तावेज़, संभावित ख़र्च, कहाँ जाना है, कितना समय लगेगा, चेतावनियाँ और क्रम में कदम देखें।",
    "home.cap2.link": "फ़ॉर्म के बारे में पूछें",
    "home.cap3.title": "मेरा कागज़ी काम",
    "home.cap3.desc": "हर आवेदन को एक जगह रखें — स्थिति, संदर्भ नंबर, दफ़्तर, लक्ष्य तिथि और टाइमलाइन के साथ। रिमाइंडर और अलर्ट बताते हैं किस पर ध्यान चाहिए।",
    "home.cap3.link": "मेरा कागज़ी काम खोलें",
    "home.cap4.title": "आपके लिए",
    "home.cap4.desc": "Samajh को बताएँ आप कौन हैं — छात्र, किसान, श्रमिक, व्यवसायी और भी बहुत कुछ — और अपनी स्थिति के अनुसार योजनाएँ, लाभ, अतिरिक्त ख़र्च, दस्तावेज़ और फ़ॉर्म देखें।",
    "home.cap4.link": "अपने लिए देखें",
    "home.cap5.title": "ऑटो-फिल",
    "home.cap5.desc": "अपनी जानकारी एक बार सुरक्षित प्रोफ़ाइल में रखें, जो आपके ब्राउज़र में आपके पासफ़्रेज़ से एन्क्रिप्ट होती है। उसे समर्थित फ़ॉर्म टेम्पलेट पर लगाएँ, फिर कॉपी करें, प्रिंट करें या स्थानीय रूप से डाउनलोड करें।",
    "home.cap5.link": "ऑटो-फिल खोलें",
    "home.cap6.title": "केंद्र खोजें",
    "home.cap6.desc": "सेवा और इलाक़े के अनुसार दफ़्तरों की सूची में Passport Seva Kendra, आधार केंद्र, RTO, CSC, तहसील दफ़्तर और बहुत कुछ खोजें। नतीजा Maps में खोलें और यात्रा से पहले जानकारी की पुष्टि करें।",
    "home.cap6.link": "केंद्र खोजें",
    "home.aud.eyebrow": "Samajh किसके लिए है",
    "home.aud.title": "कागज़ों के लिए नहीं, लोगों के लिए बना।",
    "home.aud.lede": "Samajh हर उस व्यक्ति के लिए है जिसने कभी किसी सरकारी चिट्ठी को देखकर सोचा हो कि आख़िर इसमें लिखा क्या है। इसके लिए कंप्यूटर में माहिर होना या अंग्रेज़ी आना ज़रूरी नहीं।",
    "home.aud1.name": "छात्र",
    "home.aud1.line": "छात्रवृत्ति, दाख़िले और कॉलेज सर्कुलर।",
    "home.aud1.desc": "जानें नोटिस क्या माँगता है, कौन-से दस्तावेज़ तैयार रखने हैं और समय-सीमा से पहले क्या करना है।",
    "home.aud2.name": "किसान",
    "home.aud2.line": "योजना पत्र, ज़मीन के कागज़ और आवेदन फ़ॉर्म।",
    "home.aud2.desc": "चिट्ठी में क्या लिखा है समझें और अपनी स्थिति से जुड़ी योजनाएँ, ख़र्च और दफ़्तर देखें।",
    "home.aud3.name": "श्रमिक",
    "home.aud3.line": "पंजीकरण, मज़दूरी और लाभ के नोटिस।",
    "home.aud3.desc": "उलझन भरे कागज़ अपनी भाषा में पढ़ें और आगे के कदमों का हिसाब रखें।",
    "home.aud4.name": "छोटे व्यवसायी",
    "home.aud4.line": "लाइसेंस, पंजीकरण और रोज़ के नोटिस।",
    "home.aud4.desc": "सही दस्तावेज़ तैयार करें, समझें कहाँ जाना है और हर आवेदन को आगे बढ़ाते रहें।",
    "home.aud5.name": "आम नागरिक",
    "home.aud5.line": "बिल, सार्वजनिक सेवाएँ और सरकारी चिट्ठियाँ।",
    "home.aud5.desc": "घन भरी सरकारी भाषा को साफ़ तथ्यों, तारीख़ों और अगले कदम में बदलें।",
    "home.how.eyebrow": "यह कैसे काम करता है",
    "home.how.title": "“मुझे समझ नहीं आ रहा” से “मुझे पता है क्या करना है” तक तीन कदम।",
    "home.how.step1.k": "पहला कदम",
    "home.how.step1.title": "अपना दस्तावेज़ या सवाल लाएँ।",
    "home.how.step1.desc": "बिल, नोटिस, चिट्ठी, एग्रीमेंट या सर्कुलर की फ़ोटो लें या अपलोड करें। या सरकारी फ़ॉर्म, योजना या दफ़्तर के बारे में सवाल लिखें।",
    "home.how.step2.k": "दूसरा कदम",
    "home.how.step2.title": "मार्गदर्शन अपनी भाषा में समझें।",
    "home.how.step2.desc": "Samajh इसे Gemma 4 से पढ़कर आसान भाषा में रखता है: क्या लिखा है, आपसे क्या चाहता है, कितना ख़र्च आ सकता है और कब तक — दस भाषाओं में से किसी में भी।",
    "home.how.step3.k": "तीसरा कदम",
    "home.how.step3.title": "भरोसे के साथ अगला कदम उठाएँ।",
    "home.how.step3.desc": "क्रमबद्ध कदमों पर चलें, आवेदन की टाइमलाइन रखें, ऑटो-फिल से समर्थित फ़ॉर्म तैयार करें या जानें किस दफ़्तर जाना है। काम करने से पहले आधिकारिक पोर्टल पर ज़रूर पुष्टि करें।",
    "home.trust.eyebrow": "भरोसा और पारदर्शिता",
    "home.trust.title": "स्पष्टता ईमानदारी के साथ आती है।",
    "home.trust.lede": "Samajh समझाने, तैयारी कराने और सही दिशा दिखाने के लिए है — सरकार होने का दिखावा करने के लिए नहीं।",
    "home.trust1.title": "बहुभाषी सहायता",
    "home.trust1.desc": "दस भाषाओं में से किसी में भी पूछें: अंग्रेज़ी, हिंदी, मराठी, तमिल, तेलुगु, बांग्ला, गुजराती, कन्नड़, मलयालम या पंजाबी। जवाब, पढ़कर सुनाना और चेकलिस्ट PDF आपकी भाषा में होते हैं।",
    "home.trust2.title": "निजता का ध्यान",
    "home.trust2.desc": "दस्तावेज़ मेमोरी में प्रोसेस होते हैं और जब तक आप चुनें कुछ सहेजा नहीं जाता। सहेजे गए स्कैन ऐसी चाबी से एन्क्रिप्ट रहते हैं जो सिर्फ़ आपका अकाउंट खोल सकता है, और 30 दिन बाद अपने-आप हट जाते हैं।",
    "home.trust3.title": "समझने योग्य व्याख्या",
    "home.trust3.desc": "मुख्य तथ्य, समय-सीमाएँ, चेतावनियाँ और अगले कदम क्रम से रखे जाते हैं। फ़ॉर्म मार्गदर्शन ज़रूरी दस्तावेज़, वैकल्पिक दस्तावेज़, ख़र्च और प्रक्रिया का समय अलग-अलग दिखाता है।",
    "home.trust4.title": "AI के बारे में साफ़",
    "home.trust4.desc": "Samajh दस्तावेज़ समझाने और सवालों के जवाब देने में AI का उपयोग करता है। यह अधूरा या ग़लत हो सकता है, इसलिए कोई भी कदम उठाने से पहले शुल्क, दस्तावेज़, पते और समय-सीमा आधिकारिक सरकारी पोर्टल पर ज़रूर जाँचें।",
    "home.trust.boundaryTitle": "Samajh क्या करता है — और क्या नहीं",
    "home.trust.does": "यह क्या करता है",
    "home.trust.doesnt": "यह क्या नहीं करता",
    "home.trust.do1": "दस्तावेज़ों को आसान भाषा में समझाता है और समय-सीमा या धोखाधड़ी की चेतावनी देता है।",
    "home.trust.do2": "सत्यापित जानकारी के आधार पर फ़ॉर्म में मार्गदर्शन करता है।",
    "home.trust.do3": "आपके जोड़े गए आवेदनों को ट्रैक करता है।",
    "home.trust.do4": "आपकी प्रोफ़ाइल के अनुसार योजनाएँ सुझाता है और नमूना सूची में दफ़्तर ढूँढता है।",
    "home.trust.do5": "समर्थित फ़ॉर्म टेम्पलेट आपके ब्राउज़र में ही भरता है।",
    "home.trust.dont1": "आपकी ओर से सरकारी आवेदन जमा करना।",
    "home.trust.dont2": "सरकारी भुगतान प्रोसेस करना।",
    "home.trust.dont3": "सरकारी आवेदन की लाइव स्थिति निकालना।",
    "home.trust.dont4": "आधिकारिक पोर्टल, दफ़्तरों या फ़ैसलों की जगह लेना।",
    "home.trust.note": "AI मार्गदर्शन शुरुआत है, आधिकारिक फ़ैसला नहीं। काम करने से पहले हर शुल्क, दस्तावेज़ और समय-सीमा आधिकारिक सरकारी पोर्टल पर जाँचें।",
    "home.close.eyebrow": "एक दस्तावेज़ या एक सवाल से शुरुआत करें",
    "home.close.titleA": "आपका अगला कदम शुरू होता है",
    "home.close.titleB": "समझ से।",
    "home.close.desc": "SARTHI खोलें और वह चिट्ठी, फ़ॉर्म या सवाल लाएँ जो आपकी मेज़ पर पड़ा है। हम उसे समझने में मदद करेंगे।",
    "home.close.cta": "SARTHI खोलें",
    "home.close.secondary": "सभी छह टूल देखें",
    "home.close.note": "दस्तावेज़ पढ़ने या सवाल पूछने के लिए अकाउंट की ज़रूरत नहीं। सहेजने, ट्रैक करने या निजीकृत करने के लिए ही साइन इन करें।",

    /* SARTHI डैशबोर्ड */
    "dash.eyebrow": "आपका नागरिक सहायता डेस्क",
    "dash.greetGuest": "आपका स्वागत है।",
    "dash.greetNamed": "आपका स्वागत है, {name}।",
    "dash.question": "आप किस काम में मदद चाहेंगे?",
    "dash.ledeGuest": "वह चिट्ठी, फ़ॉर्म या सवाल लाएँ जो आपकी मेज़ पर रुका हुआ है। कहीं से भी शुरू करें — जब तक आप चुनेंगे, कुछ सहेजा नहीं जाता।",
    "dash.ledeSignedIn": "आपका डेस्क तैयार है, {name}। जहाँ छोड़ा था वहीं से आगे बढ़ें, या कुछ नया शुरू करें।",
    "dash.account.guest": "मेहमान",
    "dash.account.signedIn": "साइन इन",
    "dash.meta.language": "भाषा",
    "dash.meta.account": "अकाउंट",
    "dash.meta.privacy": "निजता",
    "dash.meta.privacyValue": "सहेजने पर एन्क्रिप्टेड",
    "dash.pass.label": "SARTHI · नागरिक डेस्क",
    "dash.pass.file": "फ़ाइल 01",
    "dash.pass.line1": "पढ़ें · पूछें · ट्रैक करें",
    "dash.pass.line2": "तैयारी · भरें · खोजें",
    "dash.pass.stamp": "जब आप तैयार हों",
    "dash.pass.guest": "मेहमान डेस्क",
    "dash.actions.kicker": "यहाँ से शुरू करें",
    "dash.actions.title": "अपने कागज़ी काम को आगे बढ़ाने के छह रास्ते।",
    "dash.actions.lede": "जो काम सामने है, उसके लिए सही दरवाज़ा चुनें। हर साधन इसी डेस्क में खुलता है।",
    "dash.action.doc.title": "दस्तावेज़ पढ़ें",
    "dash.action.doc.desc": "बिल, नोटिस या चिट्ठी अपलोड करें और आसान भाषा में उसकी समझ पाएँ।",
    "dash.action.forms.title": "फ़ॉर्म और मार्गदर्शन खोजें",
    "dash.action.forms.desc": "किसी फ़ॉर्म, योजना या दफ़्तर के बारे में पूछें और तैयारी देखें।",
    "dash.action.track.title": "कागज़ी काम ट्रैक करें",
    "dash.action.track.desc": "आवेदन, समय-सीमाएँ और संदर्भ नंबर एक जगह रखें।",
    "dash.action.foryou.title": "सुझाव देखें",
    "dash.action.foryou.desc": "अपनी स्थिति के अनुसार योजनाएँ और लाभ देखें।",
    "dash.action.autofill.title": "ऑटो-फिल खोलें",
    "dash.action.autofill.desc": "समर्थित फ़ॉर्म अपने ब्राउज़र में एन्क्रिप्टेड जानकारी से भरें।",
    "dash.action.centres.title": "केंद्र खोजें",
    "dash.action.centres.desc": "दफ़्तरों की सूची में खोजें और जाने की योजना बनाएँ।",
    "dash.loading": "आपका डेस्क जुटाया जा रहा है…",
    "dash.loading.alerts": "रिमाइंडर देखे जा रहे हैं…",
    "dash.loading.paperwork": "आपका कागज़ी काम खोला जा रहा है…",
    "dash.loading.docs": "आपके सहेजे दस्तावेज़ खोले जा रहे हैं…",
    "dash.loading.activity": "आपके रिकॉर्ड देखे जा रहे हैं…",
    "dash.loading.reco": "सुझाव पढ़े जा रहे हैं…",
    "dash.loading.centres": "केंद्र सूची खोली जा रही है…",
    "dash.retry": "फिर कोशिश करें",
    "dash.error": "डेस्क का यह हिस्सा अभी लोड नहीं हो सका।",
    "dash.gate.signin": "साइन इन",
    "dash.alerts.kicker": "अलर्ट और रिमाइंडर",
    "dash.alerts.title": "किस पर ध्यान चाहिए",
    "dash.alerts.note": "रिमाइंडर आपके अपने ट्रैक किए काम और सहेजे स्कैन से आते हैं। ये सरकारी सूचनाएँ नहीं हैं।",
    "dash.alerts.gate": "अपने कागज़ी काम के रिमाइंडर और समय-सीमाएँ देखने के लिए साइन इन करें।",
    "dash.alerts.empty": "अभी किसी चीज़ पर ध्यान देने की ज़रूरत नहीं।",
    "dash.alerts.emptyNote": "जब कोई लक्ष्य तिथि या सहेजी समय-सीमा पास आएगी, वह यहाँ दिखेगी।",
    "dash.alerts.open": "सभी अलर्ट खोलें",
    "dash.alerts.more": "अलर्ट में {n} और।",
    "dash.paperwork.kicker": "मेरा कागज़ी काम",
    "dash.paperwork.title": "चल रहे आवेदन",
    "dash.paperwork.note": "ट्रैकिंग आप Samajh में खुद रखते हैं। यह सरकारी स्थिति नहीं है।",
    "dash.paperwork.gate": "अपने आवेदन सहेजने और ट्रैक करने के लिए साइन इन करें।",
    "dash.paperwork.empty": "अभी कोई आवेदन ट्रैक नहीं हो रहा।",
    "dash.paperwork.emptyNote": "जिस काम का इंतज़ार है उसे जोड़ें, ताकि स्थिति और तारीख़ें एक जगह रहें।",
    "dash.paperwork.open": "मेरा कागज़ी काम खोलें",
    "dash.paperwork.add": "नया काम ट्रैक करें",
    "dash.paperwork.more": "मेरे कागज़ी काम में {n} और।",
    "dash.paperwork.events": "{n} घटनाएँ",
    "dash.docs.kicker": "सहेजे दस्तावेज़",
    "dash.docs.title": "आपका एन्क्रिप्टेड वॉल्ट",
    "dash.docs.note": "यहाँ सिर्फ़ दस्तावेज़ों की जानकारी दिखती है। फ़ाइलें आपके वॉल्ट में एन्क्रिप्टेड रहती हैं।",
    "dash.docs.retention": "सहेजे स्कैन {days} दिन बाद, या आपके हटाते ही अपने-आप हट जाते हैं।",
    "dash.docs.retentionGeneric": "सहेजे स्कैन तय अवधि के बाद, या आपके हटाते ही अपने-आप हट जाते हैं।",
    "dash.docs.gate": "अपने सहेजे दस्तावेज़ देखने के लिए साइन इन करें।",
    "dash.docs.empty": "अभी कोई दस्तावेज़ सहेजा नहीं है।",
    "dash.docs.emptyNote": "अपलोड से पहले “यह स्कैन रखें” चुनें, फिर वह यहाँ दिखेगा।",
    "dash.docs.open": "रीडिंग डेस्क खोलें",
    "dash.docs.more": "वॉल्ट में {n} और।",
    "dash.docs.untitled": "बिना नाम का स्कैन",
    "dash.docs.read": "रीडिंग सहेजी",
    "dash.docs.unread": "अभी नहीं पढ़ा",
    "dash.activity.kicker": "हाल की गतिविधि",
    "dash.activity.title": "क्या आगे बढ़ा",
    "dash.activity.note": "सिर्फ़ आपके ट्रैक किए आवेदनों और सहेजे दस्तावेज़ों से बनाया गया।",
    "dash.activity.gate": "अपने रिकॉर्ड की हाल की गतिविधि देखने के लिए साइन इन करें।",
    "dash.activity.empty": "अभी कुछ आगे नहीं बढ़ा।",
    "dash.activity.emptyNote": "कोई दस्तावेज़ पढ़ें या आवेदन ट्रैक करना शुरू करें, फिर अगला असली कदम यहाँ दिखेगा।",
    "dash.activity.scanSaved": "आपके एन्क्रिप्टेड वॉल्ट में सहेजा गया",
    "dash.activity.partial": "कुछ रिकॉर्ड लोड नहीं हो सके, इसलिए यह सूची अधूरी हो सकती है।",
    "dash.reco.kicker": "आपके लिए",
    "dash.reco.title": "देखने लायक योजनाएँ",
    "dash.reco.note": "सुझाव Samajh के स्थानीय ज्ञान-आधार से आते हैं। ये शुरुआत हैं, सत्यापित सरकारी जानकारी नहीं।",
    "dash.reco.gate": "अपनी प्रोफ़ाइल के लिए योजनाएँ और लाभ देखने के लिए साइन इन करें।",
    "dash.reco.empty": "इस प्रोफ़ाइल के लिए अभी कोई सुझाव नहीं।",
    "dash.reco.emptyNote": "दूसरी योजनाएँ देखने के लिए “आपके लिए” में दूसरी भूमिका चुनें।",
    "dash.reco.open": "सभी सुझाव देखें",
    "dash.reco.local": "स्थानीय ज्ञान-आधार",
    "dash.reco.verify": "आधिकारिक पोर्टल पर पुष्टि करें",
    "dash.reco.forRole": "{role} के लिए",
    "dash.centres.kicker": "केंद्र खोजें",
    "dash.centres.title": "अगला पड़ाव कहाँ",
    "dash.centres.note": "दफ़्तर सूची से एक नमूना — पास के लाइव नतीजे नहीं। जाने से पहले पता और समय आधिकारिक पोर्टल पर जाँचें।",
    "dash.centres.empty": "अभी दिखाने के लिए कोई नमूना केंद्र नहीं।",
    "dash.centres.emptyNote": "सेवा और इलाक़े से खोजने के लिए पूरी सूची खोलें।",
    "dash.centres.open": "केंद्र सूची खोलें",
    "dash.centres.maps": "मैप में खोलें",
    "dash.centres.sample": "नमूना सूची",
    "dash.privacy.title": "आपका डेस्क, आपका डेटा",
    "dash.privacy.body": "जब तक आप चुनें, कुछ भी निजी सहेजा नहीं जाता। सहेजे स्कैन ऐसी चाबी से एन्क्रिप्ट हैं जो सिर्फ़ आपका अकाउंट खोल सकता है। साइन आउट करते ही यह डैशबोर्ड साफ़ हो जाता है।",
    "dash.privacy.link": "निजता नोट पढ़ें",
  },
  mr: {
    "tab.dash": "SARTHI",
    "tab.doc": "कागदपत्र वाचा",
    "tab.forms": "फॉर्म आणि मार्गदर्शन",
    "tab.track": "माझे काम",
    "tab.foryou": "तुमच्यासाठी",
    "tab.centres": "केंद्र शोधा",
    "tab.autofill": "ऑटो-फिल",
    "nav.signin": "साइन इन",
    "doc.dropTitle": "कागदपत्र इथे टाका",
    "doc.dropHint": "बिल, नोटीस, करार, पत्र किंवा परिपत्रक. ड्रॅग करा, क्लिक करा, पेस्ट करा, किंवा",
    "doc.camera": "फोनचा कॅमेरा वापरा",
    "doc.change": "दुसरे कागदपत्र निवडा",
    "doc.saveVault": "माझ्या व्हॉल्टमध्ये जतन करा",
    "doc.pdf": "चेकलिस्ट PDF डाउनलोड करा",
    "doc.saveToggle": "हा स्कॅन माझ्या एन्क्रिप्टेड व्हॉल्टमध्ये ठेवा (30 दिवसांनी स्वतःहून हटेल)",
    "doc.privacy": "प्रक्रिया मेमरीमध्ये होते. साइन इन करून जतन केल्यास स्कॅन अशा कीने एन्क्रिप्ट होते जी फक्त तुमचे खाते उघडू शकते.",
    "doc.kicker": "वाचन टेबल",
    "doc.lede": "डावीकडे कागदपत्र अपलोड करा. Samajh ते Gemma 4 ने वाचून तुमच्या भाषेत समजावते — काय लिहिले आहे, तुमच्याकडून काय हवे, आणि कधापर्यंत.",
    "doc.loading": "कागदपत्र वाचले जात आहे…",
    "vault.title": "माझे व्हॉल्ट",
    "vault.deleteAll": "सर्व जतन केलेले स्कॅन हटवा",
    "forms.intro": "सरकारी फॉर्म, योजना किंवा कार्यालयाबद्दल विचारा. Samajh फक्त पडताळलेल्या माहितीवरून उत्तर देते — कोणती कागदपत्रे बंधनकारक, कोणती पर्यायी, किती खर्च, कुठे जायचे, आणि फसवणुकीच्या इशारा.",
    "forms.ask": "तुमचा प्रश्न",
    "forms.send": "विचारा",
    "forms.checking": "नोंदी तपासल्या जात आहेत…",
    "track.gate": "साइन इन करा आणि तुमचे अर्ज ट्रॅक करा — प्रक्रियेची स्थिती, मुदती, इशारे आणि पुढे काय करायचे.",
    "track.title": "चालू असलेले अर्ज",
    "track.add": "नवे काम ट्रॅक करा",
    "track.formLabel": "तुम्ही कशासाठी अर्ज करत आहात?",
    "track.custom": "दुसरे काही (खाली लिहा)",
    "track.nameLabel": "नाव (यादीत नसल्यास)",
    "track.officeLabel": "संबंधित कार्यालय / केंद्र",
    "track.refLabel": "संदर्भ / पोच क्रमांक",
    "track.dateLabel": "लक्ष्य तारीख (YYYY-MM-DD)",
    "track.remindLabel": "किती दिवस आधी इशारा द्यावा",
    "track.notesLabel": "स्वतःसाठी टिपा",
    "track.save": "ट्रॅकिंग सुरू करा",
    "common.cancel": "रद्द करा",
    "foryou.gate": "साइन इन करा आणि तुमच्या परिस्थितीनुसार शिफारसी मिळवा — शेतकरी, सरकारी कर्मचारी, डॉक्टर, विद्यार्थी, ज्येष्ठ नागरिक, कामगार किंवा व्यावसायिक.",
    "foryou.title": "तुमच्यासाठी योजना आणि लाभ",
    "foryou.iam": "मी आहे",
    "foryou.also": "सर्वांसाठी उपयुक्त",
    "centres.title": "मला कुठे जायचे आहे?",
    "centres.lede": "सेवा आणि भागानुसार कार्यालयांच्या यादीत शोधा. ही नमुना यादी आहे — जाण्यापूर्वी पत्ता आणि वेळ अधिकृत पोर्टलवर तपासा.",
    "centres.service": "सेवा",
    "centres.area": "भाग, जिल्हा किंवा राज्य",
    "centres.search": "केंद्र शोधा",
    "centres.any": "कोणतीही सेवा",
    "centres.none": "या शोधासाठी केंद्र सापडले नाही. दुसरा जिल्हा किंवा सेवा वापरून पाहा.",
    "centres.maps": "नकाशात उघडा",
    "centres.services": "सेवा",
    "privacy.link": "गोपनीयता आणि सुरक्षा",
    "auth.title": "तुमचे Samajh खाते",
    "auth.signin": "साइन इन",
    "auth.register": "खाते तयार करा",
    "auth.email": "ईमेल",
    "auth.password": "पासवर्ड",
    "auth.name": "तुमचे नाव",
    "auth.role": "मी आहे",
    "auth.area": "भाग / जिल्हा (केंद्र आणि शिफारशींसाठी)",
    "auth.phone": "फोन (पर्यायी)",
    "auth.consent": "मला समजते की Samajh फक्त मी निवडलेले थोडेच, एन्क्रिप्ट करून ठेवते, आणि मी कधीही खाते व डेटा हटवू शकतो/शकते.",
    "auth.note": "तुमचे स्कॅन अशा कीने एन्क्रिप्ट आहेत जी फक्त तुमचे खाते उघडू शकते. खाते पॅनेलमधून सर्व डेटा डाउनलोड किंवा हटवता येतो.",
    "account.title": "खाते आणि गोपनीयता",
    "account.signedOut": "तुम्ही पाहुणे म्हणून पाहत आहात. खाते तयार केल्याशिवाय काहीही जतन होत नाही.",
    "account.saveProfile": "प्रोफाइल जतन करा",
    "account.changePassword": "पासवर्ड बदला",
    "account.currentPassword": "सध्याचा पासवर्ड",
    "account.newPassword": "नवीन पासवर्ड (8+ अक्षरे)",
    "account.privacyTitle": "गोपनीयता आणि सुरक्षा",
    "account.export": "माझा डेटा डाउनलोड करा (JSON)",
    "account.logout": "साइन आउट",
    "account.delete": "खाते आणि सर्व डेटा हटवा",
    "account.deleteConfirm": "यामुळे तुमचे खाते, प्रत्येक स्कॅन, अर्ज आणि सूचना हटतील. हे पुन्हा मिळणार नाही. पुढे जायचे?",
    "alerts.title": "सूचना आणि इशारे",
    "alerts.empty": "सध्या कशाकडेही लक्ष देण्याची गरज नाही. तुमच्या स्कॅन व अर्जांच्या मुदती इथे दिसतील.",
    "alerts.add": "स्मरणपत्र लावा",
    "alerts.what": "कशाची आठवण करून द्यावी?",
    "alerts.when": "तारीख (YYYY-MM-DD)",
    "alerts.save": "स्मरणपत्र जतन करा",
    "alerts.dismiss": "झाले",
    "alerts.delete": "हटवा",
    "comfort.title": "आराम सेटिंग्ज",
    "comfort.size": "अक्षरांचा आकार",
    "comfort.contrast": "हाय कॉन्ट्रास्ट",
    "comfort.spacing": "वाचायला सोपी स्पेसिंग",
    "comfort.autospeak": "उत्तरे स्वतःहून वाचून दाखवा (टेक्स्ट टू स्पीच)",
    "comfort.ttsNote": "टेक्स्ट टू स्पीच तुमच्या डिव्हाइसचे आवाज वापरते. कोणत्याही उत्तरावर \"वाचून दाखवा\" दाबू शकता.",
    "btn.read": "वाचून दाखवा",
    "btn.stop": "वाचणे थांबवा",
    "btn.view": "उघडा",
    "btn.reread": "पुन्हा वाचा",
    "btn.download": "डाउनलोड",
    "btn.delete": "हटवा",
    "btn.pdf": "चेकलिस्ट PDF",
    "btn.track": "हे काम ट्रॅक करा",
    "status.started": "सुरू",
    "status.documents_gathered": "कागदपत्रे जमा",
    "status.submitted": "सादर",
    "status.under_review": "तपासणीत",
    "status.action_needed": "तुमच्याकडून कृती हवी",
    "status.approved": "मंजूर",
    "status.rejected": "नामंजूर",
    "status.completed": "पूर्ण",
    "sheet.compulsory": "बंधनकारक कागदपत्रे",
    "sheet.optional": "पर्यायी / अतिरिक्त कागदपत्रे",
    "sheet.costs": "येणारा खर्च",
    "sheet.where": "कुठे जायचे",
    "sheet.processing": "किती वेळ लागेल",
    "sheet.warnings": "इशारे — सावध राहा",
    "sheet.steps": "क्रमाने पायऱ्या",
    "sheet.verify": "काम करण्यापूर्वी अधिकृत पोर्टलवर नक्की तपासा.",
    "analysis.actions": "काय करायचे",
    "analysis.deadlines": "मुदती",
    "analysis.flags": "यांच्याकडे लक्ष द्या",
    "analysis.verdicts": "दोन स्पष्ट मते",
    "analysis.canIgnore": "हे बाजूला ठेवू शकता:",
    "analysis.needsAttention": "याकडे लक्ष द्या:",
    "analysis.pro": "तज्ज्ञ मदत करू शकतो:",
    "analysis.noPro": "तज्ज्ञाची गरज नाही:",
    "analysis.facts": "मुख्य तथ्ये",
    "analysis.saved": "एन्क्रिप्टेड प्रत तुमच्या व्हॉल्टमध्ये जतन झाली.",
    "analysis.overdue": "मुदत संपली",
    "analysis.actby": "या तारखेपर्यंत",
    "analysis.actsoon": "लवकर करा",
    "analysis.ignore": "दुर्लक्ष करू शकता",
    "analysis.onfile": "फाइलवर",
    "urgency.now": "आत्ता करा",
    "urgency.soon": "लवकर करा",
    "urgency.later": "संधी मिळेल तेव्हा",
    "days.past": "दिवस आधी",
    "days.today": "आज",
    "days.left": "दिवस शिल्लक",
    "vault.empty": "अजून स्कॅन जतन केलेले नाही. अपलोड करण्यापूर्वी \"हा स्कॅन ठेवा\" निवडा.",
    "vault.expires": "स्वतःहून हटेल",
    "err.reach": "सेवेपर्यंत पोहोचलो नाही. कनेक्शन तपासा आणि पुन्हा प्रयत्न करा.",
    "err.generic": "काहीतरी चुकले. पुन्हा प्रयत्न करा.",
    "toast.saved": "जतन झाले.",
    "toast.deleted": "हटवले.",
    "foryou.benefits": "तुम्हाला काय मिळेल",
    "foryou.eligibility": "कोण अर्ज करू शकतो",
    "foryou.documents": "तयार ठेवायची कागदपत्रे",
    "foryou.costs": "अतिरिक्त खर्च",
    "foryou.where": "कुठे जायचे",
    "foryou.forms": "Samajh मधील फॉर्म",
    "foryou.steps": "क्रमाने पायऱ्या",
    "foryou.warnings": "इशारे",
    "foryou.official": "अधिकृत पोर्टल",
    "roles.citizen": "सामान्य नागरिक",
    "roles.farmer": "शेतकरी",
    "roles.govt_employee": "सरकारी कर्मचारी",
    "roles.doctor": "डॉक्टर",
    "roles.student": "विद्यार्थी",
    "roles.senior_citizen": "ज्येष्ठ नागरिक",
    "roles.entrepreneur": "व्यावसायिक / उद्योजक",
    "roles.worker": "कामगार (असंघटित)",

    /* homepage */
    "home.workspace.label": "SARTHI कार्यक्षेत्र",
    "home.workspace.back": "मुख्यपृष्ठावर परत",
    "home.eyebrow": "नागरिकांची कागदपत्रे, गोंधळाशिवाय",
    "home.titleA": "सरकारी प्रक्रिया,",
    "home.titleB": "सोप्या भाषेत.",
    "home.lede": "कागदपत्रे समजून घ्या, योग्य मार्गदर्शन शोधा आणि आत्मविश्वासाने पुढचे पाऊल टाका.",
    "home.ctaOpen": "SARTHI उघडा",
    "home.ctaHow": "हे कसे चालते ते पहा",
    "home.promise1": "दहा भाषा",
    "home.promise2": "गोपनीयतेने बनवलेले",
    "home.promise3": "सोप्या भाषेतील मार्गदर्शन",
    "home.note": "कागदपत्र वाचण्यासाठी किंवा प्रश्न विचारण्यासाठी खात्याची गरज नाही. जतन करणे, मागोवा घेणे किंवा वैयक्तिक करण्यासाठीच साइन इन करा.",
    "home.story.eyebrow": "एक नोटिस, मनाच्या चार अवस्था",
    "home.story.titleA": "गोंधळापासून",
    "home.story.titleB": "आत्मविश्वासापर्यंत.",
    "home.ch1.word": "गोंधळ",
    "home.ch1.lede": "नोटिस येते — अवघड कलमे, संदर्भ क्रमांक आणि जवळजवळ हुकलेली एक तारीख घेऊन.",
    "home.ch1.detail": "हे काय मागते, तातडीचे आहे का, आणि सुरुवात कुठून करायची हे कळत नाही.",
    "home.ch2.word": "समज",
    "home.ch2.lede": "तीच नोटिस, स्पष्ट मांडणीत: काय म्हणते, तुमच्याकडून काय अपेक्षित आहे आणि कधापर्यंत.",
    "home.ch2.detail": "मुख्य तथ्ये, मुदती, पावले आणि सावधानता — तुम्हाला सर्वात सोपी वाटणाऱ्या भाषेत.",
    "home.ch3.word": "मार्गदर्शन",
    "home.ch3.lede": "एक स्पष्ट पुढचे पाऊल, मग दुसरे. जमा करायची कागदपत्रे, भरायचे फॉर्म, अपेक्षित खर्च.",
    "home.ch3.detail": "आवश्यक आणि ऐच्छिक कागदपत्रे वेगळी ठेवली जातात, सोबत फसवणूक आणि अतिरिक्त शुल्काच्या सावधानता.",
    "home.ch4.word": "आत्मविश्वास",
    "home.ch4.lede": "काय करायचे, कधापर्यंत आणि कुठे जायचे हे तुम्हाला ठाऊक आहे. प्रक्रिया मागोव्यात ठेवा आणि पुढे जा.",
    "home.ch4.detail": "Samajh समजावून सांगते आणि तयारीत मदत करते. अधिकृत निर्णय नेहमी सरकारचेच राहतात.",
    "home.cap.eyebrow": "Samajh मदत करते असे सहा मार्ग",
    "home.cap.title": "सहसा भीती वाटणाऱ्या कागदपत्रांच्या कामासाठी एक शांत टेबल.",
    "home.cap.lede": "वाचा, नियोजन करा, मागोवा घ्या आणि कृती करा — सरकारी कागदाचा अर्थ अंदाज न लावता.",
    "home.cap1.title": "कागदपत्र वाचा",
    "home.cap1.desc": "बिल, नोटिस, पत्र, करार किंवा परिपत्रक अपलोड करा किंवा फोटो काढा. सोप्या भाषेतील स्पष्टीकरण, मुख्य तथ्ये, मुदती, पुढची पावले आणि सावधानता मिळवा — मोठ्याने वाचन आणि छापायोग्य चेकलिस्ट PDF सह.",
    "home.cap1.link": "वाचन डेस्क उघडा",
    "home.cap2.title": "फॉर्म आणि मार्गदर्शन",
    "home.cap2.desc": "सरकारी फॉर्म, योजना किंवा कार्यालयाबद्दल विचारा. सत्यापित माहितीतून आवश्यक व ऐच्छिक कागदपत्रे, अपेक्षित खर्च, कुठे जायचे, किती वेळ लागेल, सावधानता आणि टप्प्याटप्प्याचे मार्गदर्शन पहा.",
    "home.cap2.link": "फॉर्मबद्दल विचारा",
    "home.cap3.title": "माझी कागदपत्रे",
    "home.cap3.desc": "प्रत्येक अर्ज एकाच ठिकाणी ठेवा — स्थिती, संदर्भ क्रमांक, कार्यालय, लक्ष्य तारीख आणि टाइमलाइनसह. रिमाइंडर आणि सूचना सांगतात कशाकडे लक्ष द्यायचे.",
    "home.cap3.link": "माझी कागदपत्रे उघडा",
    "home.cap4.title": "तुमच्यासाठी",
    "home.cap4.desc": "Samajh ला सांगा तुम्ही कोण आहात — विद्यार्थी, शेतकरी, कामगार, व्यावसायिक आणि अधिक — आणि तुमच्या परिस्थितीशी जुळणाऱ्या योजना, लाभ, अतिरिक्त खर्च, कागदपत्रे व फॉर्म पहा.",
    "home.cap4.link": "तुमच्यासाठी काय आहे ते पहा",
    "home.cap5.title": "ऑटो-फिल",
    "home.cap5.desc": "तुमची माहिती एकदाच तुमच्या ब्राउझरमध्ये तुमच्या पासफ्रेजने एन्क्रिप्ट केलेल्या प्रोफाइलमध्ये साठवा. समर्थित फॉर्म टेम्पलेटवर ती लावा, मग कॉपी करा, छापा किंवा स्थानिक पातळीवर डाउनलोड करा.",
    "home.cap5.link": "ऑटो-फिल उघडा",
    "home.cap6.title": "केंद्र शोधा",
    "home.cap6.desc": "सेवा आणि भागानुसार कार्यालयांच्या यादीत Passport Seva Kendra, आधार केंद्रे, RTO, CSC, तहसील कार्यालये आणि अधिक शोधा. निकाल Maps मध्ये उघडा आणि प्रवासापूर्वी तपशील खात्री करा.",
    "home.cap6.link": "केंद्र शोधा",
    "home.aud.eyebrow": "Samajh कोणासाठी आहे",
    "home.aud.title": "कागदपत्रांसाठी नाही, माणसांसाठी बनलेले.",
    "home.aud.lede": "Samajh प्रत्येकासाठी आहे ज्याने एखादे सरकारी पत्र पाहून कधी विचार केला असेल की यात नक्की काय लिहिले आहे. यासाठी संगणकात तज्ञ असणे किंवा इंग्रजी येणे आवश्यक नाही.",
    "home.aud1.name": "विद्यार्थी",
    "home.aud1.line": "शिष्यवृत्ती, प्रवेश आणि महाविद्यालयीन परिपत्रके.",
    "home.aud1.desc": "नोटिस काय मागते, कोणती कागदपत्रे तयार ठेवायची आणि मुदत संपण्यापूर्वी काय करायचे ते समजून घ्या.",
    "home.aud2.name": "शेतकरी",
    "home.aud2.line": "योजना पत्रे, जमिनीची कागदपत्रे आणि अर्ज फॉर्म.",
    "home.aud2.desc": "पत्रात काय लिहिले आहे ते समजून घ्या आणि तुमच्या परिस्थितीशी जोडलेल्या योजना, खर्च व कार्यालये पहा.",
    "home.aud3.name": "कामगार",
    "home.aud3.line": "नोंदणी, वेतन आणि लाभांच्या नोटिसा.",
    "home.aud3.desc": "अवघड कागदपत्रे तुमच्या भाषेत वाचा आणि पुढील पावलांचा हिशेब ठेवा.",
    "home.aud4.name": "लहान व्यावसायिक",
    "home.aud4.line": "परवाने, नोंदणी आणि रोजच्या नोटिसा.",
    "home.aud4.desc": "योग्य कागदपत्रे तयार करा, कुठे जायचे ते समजून घ्या आणि प्रत्येक अर्ज पुढे न्या.",
    "home.aud5.name": "सामान्य नागरिक",
    "home.aud5.line": "बिले, सार्वजनिक सेवा आणि सरकारी पत्रे.",
    "home.aud5.desc": "अवघड सरकारी भाषेचे स्पष्ट तथ्ये, तारखा आणि पुढच्या पावलात रूपांतर करा.",
    "home.how.eyebrow": "हे कसे चालते",
    "home.how.title": "“मला समजत नाही” ते “मला काय करायचे ते माहीत आहे” पर्यंत तीन पावले.",
    "home.how.step1.k": "पहिले पाऊल",
    "home.how.step1.title": "तुमचे कागदपत्र किंवा प्रश्न घेऊन या.",
    "home.how.step1.desc": "बिल, नोटिस, पत्र, करार किंवा परिपत्रकाचा फोटो काढा किंवा अपलोड करा. किंवा सरकारी फॉर्म, योजना किंवा कार्यालयाबद्दल प्रश्न लिहा.",
    "home.how.step2.k": "दुसरे पाऊल",
    "home.how.step2.title": "मार्गदर्शन तुमच्या भाषेत समजून घ्या.",
    "home.how.step2.desc": "Samajh ते Gemma 4 ने वाचून सोप्या भाषेत मांडते: काय म्हणते, तुमच्याकडून काय अपेक्षित आहे, किती खर्च येऊ शकतो आणि कधापर्यंत — दहा भाषांपैकी कोणत्याही भाषेत.",
    "home.how.step3.k": "तिसरे पाऊल",
    "home.how.step3.title": "आत्मविश्वासाने पुढचे पाऊल टाका.",
    "home.how.step3.desc": "क्रमांकित पावले पाळा, अर्जाची टाइमलाइन ठेवा, ऑटो-फिलने समर्थित फॉर्म तयार करा किंवा कोणत्या कार्यालयात जायचे ते शोधा. कृती करण्यापूर्वी अधिकृत पोर्टलवर नेहमी खात्री करा.",
    "home.trust.eyebrow": "विश्वास आणि पारदर्शकता",
    "home.trust.title": "स्पष्टता प्रामाणिकपणासोबत येते.",
    "home.trust.lede": "Samajh समजावून सांगण्यासाठी, तयारी करून देण्यासाठी आणि योग्य दिशा दाखवण्यासाठी आहे — सरकार असल्याचे नाटक करण्यासाठी नाही.",
    "home.trust1.title": "बहुभाषिक मदत",
    "home.trust1.desc": "दहा भाषांपैकी कोणत्याही भाषेत विचारा: इंग्रजी, हिंदी, मराठी, तमिळ, तेलुगू, बंगाली, गुजराती, कन्नड, मल्याळम किंवा पंजाबी. उत्तरे, मोठ्याने वाचन आणि चेकलिस्ट PDF तुमच्या भाषेत असतात.",
    "home.trust2.title": "गोपनीयतेची काळजी",
    "home.trust2.desc": "कागदपत्रे मेमरीमध्ये प्रक्रिया होतात आणि तुम्ही निवडल्याशिवाय काहीही जतन होत नाही. जतन केलेले स्कॅन फक्त तुमचे खाते उघडू शकेल अशा कीने एन्क्रिप्ट असतात आणि 30 दिवसांनी स्वतःहून हटतात.",
    "home.trust3.title": "समजण्यासारखी स्पष्टीकरणे",
    "home.trust3.desc": "मुख्य तथ्ये, मुदती, सावधानता आणि पुढची पावले क्रमाने मांडली जातात. फॉर्म मार्गदर्शन आवश्यक कागदपत्रे, ऐच्छिक कागदपत्रे, खर्च आणि प्रक्रियेचा वेळ वेगळे दाखवते.",
    "home.trust4.title": "AI बद्दल स्पष्ट",
    "home.trust4.desc": "Samajh कागदपत्रे समजावण्यासाठी आणि प्रश्नांची उत्तरे देण्यासाठी AI वापरते. ते अपूर्ण किंवा चुकीचे असू शकते, म्हणून कोणतेही पाऊल उचलण्यापूर्वी शुल्क, कागदपत्रे, पत्ते आणि मुदती अधिकृत सरकारी पोर्टलवर नक्की तपासा.",
    "home.trust.boundaryTitle": "Samajh काय करते — आणि काय करत नाही",
    "home.trust.does": "ते काय करते",
    "home.trust.doesnt": "ते काय करत नाही",
    "home.trust.do1": "कागदपत्रे सोप्या भाषेत समजावते आणि मुदती वा फसवणुकीच्या सावधानता नोंदवते.",
    "home.trust.do2": "सत्यापित माहितीच्या आधारे फॉर्ममध्ये मार्गदर्शन करते.",
    "home.trust.do3": "तुम्ही जोडलेल्या अर्जांचा मागोवा घेते.",
    "home.trust.do4": "तुमच्या प्रोफाइलनुसार योजना सुचवते आणि नमुना यादीत कार्यालये शोधते.",
    "home.trust.do5": "समर्थित फॉर्म टेम्पलेट तुमच्या ब्राउझरमध्येच भरते.",
    "home.trust.dont1": "तुमच्यावतीने सरकारी अर्ज जमा करणे.",
    "home.trust.dont2": "सरकारी देयके प्रक्रिया करणे.",
    "home.trust.dont3": "सरकारी अर्जाची थेट स्थिती मिळवणे.",
    "home.trust.dont4": "अधिकृत पोर्टल, कार्यालये किंवा निर्णयांची जागा घेणे.",
    "home.trust.note": "AI मार्गदर्शन ही सुरुवात आहे, अधिकृत निर्णय नाही. कृती करण्यापूर्वी प्रत्येक शुल्क, कागदपत्र आणि मुदत अधिकृत सरकारी पोर्टलवर तपासा.",
    "home.close.eyebrow": "एका कागदपत्राने किंवा एका प्रश्नाने सुरुवात करा",
    "home.close.titleA": "तुमचे पुढचे पाऊल सुरू होते",
    "home.close.titleB": "समजुतीपासून.",
    "home.close.desc": "SARTHI उघडा आणि तुमच्या टेबलावर पडलेले पत्र, फॉर्म किंवा प्रश्न घेऊन या. तो समजून घेण्यासाठी आम्ही मदत करू.",
    "home.close.cta": "SARTHI उघडा",
    "home.close.secondary": "सर्व सहा साधने पहा",
    "home.close.note": "कागदपत्र वाचण्यासाठी किंवा प्रश्न विचारण्यासाठी खात्याची गरज नाही. जतन करणे, मागोवा घेणे किंवा वैयक्तिक करण्यासाठीच साइन इन करा.",

    /* SARTHI डॅशबोर्ड */
    "dash.eyebrow": "तुमचे नागरिक सहाय्य डेस्क",
    "dash.greetGuest": "तुमचे स्वागत आहे.",
    "dash.greetNamed": "तुमचे स्वागत आहे, {name}.",
    "dash.question": "तुम्हाला कशात मदत हवी आहे?",
    "dash.ledeGuest": "तुमच्या टेबलावर थांबलेले पत्र, फॉर्म किंवा प्रश्न घेऊन या. कुठूनही सुरुवात करा — तुम्ही निवडल्याशिवाय काहीही जतन होत नाही.",
    "dash.ledeSignedIn": "तुमचा डेस्क तयार आहे, {name}. जिथे सोडले होते तिथून पुढे जा, किंवा नवीन सुरुवात करा.",
    "dash.account.guest": "पाहुणे",
    "dash.account.signedIn": "साइन इन",
    "dash.meta.language": "भाषा",
    "dash.meta.account": "खाते",
    "dash.meta.privacy": "गोपनीयता",
    "dash.meta.privacyValue": "जतन केल्यावर एन्क्रिप्टेड",
    "dash.pass.label": "SARTHI · नागरिक डेस्क",
    "dash.pass.file": "फाइल 01",
    "dash.pass.line1": "वाचा · विचारा · मागोवा घ्या",
    "dash.pass.line2": "तयारी · भरा · शोधा",
    "dash.pass.stamp": "तुम्ही तयार असाल तेव्हा",
    "dash.pass.guest": "पाहुणे डेस्क",
    "dash.actions.kicker": "इथून सुरुवात करा",
    "dash.actions.title": "तुमची कागदपत्रे पुढे नेण्याचे सहा मार्ग.",
    "dash.actions.lede": "समोरच्या कामाला योग्य दरवाजा निवडा. प्रत्येक साधन याच डेस्कमध्ये उघडते.",
    "dash.action.doc.title": "कागदपत्र वाचा",
    "dash.action.doc.desc": "बिल, नोटीस किंवा पत्र अपलोड करा आणि सोप्या भाषेत त्याचा अर्थ समजून घ्या.",
    "dash.action.forms.title": "फॉर्म आणि मार्गदर्शन शोधा",
    "dash.action.forms.desc": "फॉर्म, योजना किंवा कार्यालयाबद्दल विचारा आणि तयारी पहा.",
    "dash.action.track.title": "कागदपत्रांचा मागोवा घ्या",
    "dash.action.track.desc": "अर्ज, मुदती आणि संदर्भ क्रमांक एकाच ठिकाणी ठेवा.",
    "dash.action.foryou.title": "शिफारसी पहा",
    "dash.action.foryou.desc": "तुमच्या परिस्थितीनुसार योजना आणि लाभ पहा.",
    "dash.action.autofill.title": "ऑटो-फिल उघडा",
    "dash.action.autofill.desc": "समर्थित फॉर्म तुमच्या ब्राउझरमध्ये एन्क्रिप्टेड माहितीने भरा.",
    "dash.action.centres.title": "केंद्र शोधा",
    "dash.action.centres.desc": "कार्यालयांच्या यादीत शोधा आणि कुठे जायचे याची योजना करा.",
    "dash.loading": "तुमचा डेस्क जमवला जात आहे…",
    "dash.loading.alerts": "स्मरणपत्रे तपासली जात आहेत…",
    "dash.loading.paperwork": "तुमची कागदपत्रे उघडली जात आहेत…",
    "dash.loading.docs": "तुमची जतन केलेली कागदपत्रे उघडली जात आहेत…",
    "dash.loading.activity": "तुमच्या नोंदी पाहिल्या जात आहेत…",
    "dash.loading.reco": "शिफारसी वाचल्या जात आहेत…",
    "dash.loading.centres": "केंद्र यादी उघडली जात आहे…",
    "dash.retry": "पुन्हा प्रयत्न करा",
    "dash.error": "डेस्कचा हा भाग आत्ता उघडू शकला नाही.",
    "dash.gate.signin": "साइन इन",
    "dash.alerts.kicker": "सूचना आणि स्मरणपत्रे",
    "dash.alerts.title": "कशाकडे लक्ष द्यायचे",
    "dash.alerts.note": "स्मरणपत्रे तुमच्या स्वतःच्या ट्रॅक केलेल्या कामांतून आणि जतन केलेल्या स्कॅनमधून येतात. ही सरकारी सूचना नाहीत.",
    "dash.alerts.gate": "तुमच्या कागदपत्रांतील स्मरणपत्रे आणि मुदती पाहण्यासाठी साइन इन करा.",
    "dash.alerts.empty": "सध्या कशाकडेही लक्ष देण्याची गरज नाही.",
    "dash.alerts.emptyNote": "लक्ष्य तारीख किंवा जतन केलेली मुदत जवळ आल्यावर ती इथे दिसेल.",
    "dash.alerts.open": "सर्व सूचना उघडा",
    "dash.alerts.more": "सूचनांमध्ये आणखी {n}.",
    "dash.paperwork.kicker": "माझी कागदपत्रे",
    "dash.paperwork.title": "चालू असलेले अर्ज",
    "dash.paperwork.note": "मागोवा तुम्ही Samajh मध्ये स्वतः ठेवता. ही सरकारी स्थिती नाही.",
    "dash.paperwork.gate": "तुमचे अर्ज जतन करण्यासाठी आणि मागोवा घेण्यासाठी साइन इन करा.",
    "dash.paperwork.empty": "अजून कोणताही अर्ज ट्रॅक होत नाही.",
    "dash.paperwork.emptyNote": "ज्या कामाची वाट पाहत आहात ते जोडा, म्हणजे स्थिती आणि तारखा एकाच ठिकाणी राहतील.",
    "dash.paperwork.open": "माझी कागदपत्रे उघडा",
    "dash.paperwork.add": "नवे काम ट्रॅक करा",
    "dash.paperwork.more": "माझ्या कागदपत्रांमध्ये आणखी {n}.",
    "dash.paperwork.events": "{n} घटना",
    "dash.docs.kicker": "जतन केलेली कागदपत्रे",
    "dash.docs.title": "तुमचे एन्क्रिप्टेड व्हॉल्ट",
    "dash.docs.note": "इथे फक्त कागदपत्रांची माहिती दिसते. फाइली तुमच्या व्हॉल्टमध्ये एन्क्रिप्टेड राहतात.",
    "dash.docs.retention": "जतन केलेले स्कॅन {days} दिवसांनी, किंवा तुम्ही हटवताच स्वतःहून हटतात.",
    "dash.docs.retentionGeneric": "जतन केलेले स्कॅन ठरलेल्या कालावधीनंतर, किंवा तुम्ही हटवताच स्वतःहून हटतात.",
    "dash.docs.gate": "तुमची जतन केलेली कागदपत्रे पाहण्यासाठी साइन इन करा.",
    "dash.docs.empty": "अजून कोणतेही कागदपत्र जतन केलेले नाही.",
    "dash.docs.emptyNote": "अपलोड करण्यापूर्वी “हा स्कॅन ठेवा” निवडा, मग तो इथे दिसेल.",
    "dash.docs.open": "वाचन डेस्क उघडा",
    "dash.docs.more": "व्हॉल्टमध्ये आणखी {n}.",
    "dash.docs.untitled": "नाव नसलेला स्कॅन",
    "dash.docs.read": "वाचन जतन झाले",
    "dash.docs.unread": "अजून वाचले नाही",
    "dash.activity.kicker": "अलीकडील हालचाल",
    "dash.activity.title": "काय पुढे सरकले",
    "dash.activity.note": "फक्त तुमच्या ट्रॅक केलेल्या अर्जांतून आणि जतन केलेल्या कागदपत्रांतून तयार केलेले.",
    "dash.activity.gate": "तुमच्या नोंदींतील अलीकडील हालचाल पाहण्यासाठी साइन इन करा.",
    "dash.activity.empty": "अजून काही पुढे सरकले नाही.",
    "dash.activity.emptyNote": "कागदपत्र वाचा किंवा अर्जाचा मागोवा सुरू करा, मग पुढचे खरे पाऊल इथे दिसेल.",
    "dash.activity.scanSaved": "तुमच्या एन्क्रिप्टेड व्हॉल्टमध्ये जतन झाले",
    "dash.activity.partial": "काही नोंदी उघडू शकल्या नाहीत, त्यामुळे ही यादी अपूर्ण असू शकते.",
    "dash.reco.kicker": "तुमच्यासाठी",
    "dash.reco.title": "पाहण्यासारख्या योजना",
    "dash.reco.note": "शिफारसी Samajhच्या स्थानिक ज्ञान-आधारातून येतात. त्या सुरुवात आहेत, पडताळलेली सरकारी माहिती नाही.",
    "dash.reco.gate": "तुमच्या प्रोफाइलसाठी योजना आणि लाभ पाहण्यासाठी साइन इन करा.",
    "dash.reco.empty": "या प्रोफाइलसाठी अजून शिफारसी नाहीत.",
    "dash.reco.emptyNote": "इतर योजना पाहण्यासाठी “तुमच्यासाठी” मध्ये दुसरी भूमिका निवडा.",
    "dash.reco.open": "सर्व शिफारसी पहा",
    "dash.reco.local": "स्थानिक ज्ञान-आधार",
    "dash.reco.verify": "अधिकृत पोर्टलवर पडताळा",
    "dash.reco.forRole": "{role} साठी",
    "dash.centres.kicker": "केंद्र शोधा",
    "dash.centres.title": "पुढे कुठे जायचे",
    "dash.centres.note": "कार्यालय यादीतील नमुना — जवळचे थेट निकाल नाहीत. जाण्यापूर्वी पत्ता आणि वेळ अधिकृत पोर्टलवर तपासा.",
    "dash.centres.empty": "आत्ता दाखवण्यासाठी नमुना केंद्र नाही.",
    "dash.centres.emptyNote": "सेवा आणि भागानुसार शोधण्यासाठी पूर्ण यादी उघडा.",
    "dash.centres.open": "केंद्र यादी उघडा",
    "dash.centres.maps": "नकाशात उघडा",
    "dash.centres.sample": "नमुना यादी",
    "dash.privacy.title": "तुमचा डेस्क, तुमचा डेटा",
    "dash.privacy.body": "तुम्ही निवडल्याशिवाय काहीही वैयक्तिक जतन होत नाही. जतन केलेले स्कॅन फक्त तुमचे खाते उघडू शकेल अशा कीने एन्क्रिप्ट असतात. साइन आउट केल्यावर हा डॅशबोर्ड साफ होतो.",
    "dash.privacy.link": "गोपनीयता नोट वाचा",
  },
};

if (typeof window !== "undefined" && window.SAMAJH_I18N) {
  Object.keys(window.SAMAJH_I18N).forEach((code) => {
    I18N[code] = Object.assign({}, I18N[code] || {}, window.SAMAJH_I18N[code]);
  });
}

function t(key) {
  const dict = I18N[state.lang];
  if (dict && Object.prototype.hasOwnProperty.call(dict, key)) return dict[key];
  if (state.lang !== "en" && typeof console !== "undefined" && console.warn) {
    console.warn("Missing translation", state.lang, key);
  }
  return (I18N.en && I18N.en[key]) || key;
}

function tf(key, vars = {}) {
  return String(t(key)).replace(/\{([a-zA-Z0-9_]+)\}/g, (m, name) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name] ?? "") : m);
}

/* Server responses keep their English detail strings (the API contract is
   unchanged), so map every known detail to a translated message before it
   reaches a toast, an auth form or the dashboard error panel. */
const SERVER_ERROR_MESSAGES = {
  "Please sign in to use this feature.": "err.api.signin",
  "Your session has expired. Please sign in again.": "err.api.sessionExpired",
  "This account no longer exists.": "err.api.accountGone",
  "This action needs an administrator account.": "err.api.admin",
  "Too many attempts. Please wait a few minutes and try again.": "err.api.tooManyAttempts",
  "Request blocked (origin check failed).": "err.api.origin",
  "That email address does not look right.": "err.api.badEmail",
  "Use a password of at least 8 characters.": "err.api.passwordShort",
  "Unknown occupation selected.": "err.api.unknownRole",
  "Unknown language selected.": "err.api.unknownLang",
  "Please accept the privacy note to create an account.": "err.api.consent",
  "An account with this email already exists. Sign in instead.": "err.api.emailExists",
  "Email or password is incorrect.": "err.api.badCredentials",
  "Current password is incorrect.": "err.api.currentPassword",
  "Use a new password of at least 8 characters.": "err.api.newPasswordShort",
  "Confirm which account you want to delete before continuing.": "err.api.confirmDelete",
  "The signed-in account changed. Nothing was deleted.": "err.api.accountChangedDelete",
  "Templates are unavailable right now.": "err.api.templates",
  "The model returned something unreadable. Please try again.": "err.api.modelUnreadable",
  "We could not read this image as a document. Try a brighter, straight-on photo where the text is sharp.": "err.api.imageUnreadable",
  "The model returned an unreadable reading. Please try again.": "err.api.modelReading",
  "No image received. Choose or photograph a document.": "err.api.noImageChoose",
  "That file is over 8 MB. Use a smaller photo or scan.": "err.api.fileTooLarge",
  "That file could not be read as an image. Upload a JPG, PNG or WebP photo of the document.": "err.api.fileNotImage",
  "Too many requests just now. Please wait a minute and try again.": "err.api.tooManyRequestsRetry",
  "That form is not in the verified knowledge base.": "err.api.formNotVerified",
  "That scheme is not in the verified knowledge base.": "err.api.schemeNotVerified",
  "Too many downloads just now. Please wait a minute.": "err.api.tooManyDownloads",
  "Too many requests just now. Please wait a minute.": "err.api.tooManyRequestsMinute",
  "Too many uploads just now. Please wait a minute and try again.": "err.api.tooManyUploads",
  "No image received.": "err.api.noImage",
  "Scan not found in your vault.": "err.api.scanNotFound",
  "Stored scan could not be decrypted.": "err.api.scanDecrypt",
  "The expected profile owner values disagree. Request rejected.": "err.api.ownerMismatch",
  "Identify the profile owner before accessing the vault.": "err.api.ownerMissing",
  "The signed-in account changed. Request rejected.": "err.api.accountChangedRequest",
  "Too many requests just now.": "err.api.tooManyRequests",
  "Profile not found.": "err.api.profileNotFound",
  "That profile is too large to store.": "err.api.profileTooLarge",
  "Profile limit reached. Delete one first.": "err.api.profileLimit",
  "Give the paperwork a name so you can recognise it later.": "err.api.formName",
  "The target date must look like YYYY-MM-DD.": "err.api.targetDate",
  "Application not found.": "err.api.applicationNotFound",
  "Nothing to update.": "err.api.nothingToUpdate",
  "The date must look like YYYY-MM-DD.": "err.api.dateFormat",
  "Alert not found.": "err.api.alertNotFound",
  "The service is briefly overloaded. Please try again in a minute.": "err.api.overloaded",
  "Reading documents needs a Gemini API key. Add GEMINI_API_KEYS in .env and restart; everything else on the site works without it.": "err.api.noGeminiKey",
  "Something went wrong on our side. Please try again.": "err.api.server",
};

const SERVER_ERROR_PATTERNS = [
  [/^lang must be one of (.+)$/, (m) => ["err.api.langList", { list: m[1] }]],
  [/^Your vault holds the maximum of (\d+) scans\. Delete one to save more\.$/, (m) => ["err.api.scanLimit", { max: m[1] }]],
  [/^Unknown status\. Use one of: (.+)$/, (m) => ["err.api.unknownStatus", { list: m[1] }]],
  [/^The (query|header) profile owner is invalid\.$/, (m) => ["err.api.ownerInvalid", { which: t("err.api.owner" + m[1].charAt(0).toUpperCase() + m[1].slice(1)) }]],
];

function localizeServerMessage(raw) {
  if (typeof raw !== "string" || !raw) return raw;
  if (state.lang === "en") return raw;
  const key = SERVER_ERROR_MESSAGES[raw];
  if (key) return t(key);
  for (const [pattern, build] of SERVER_ERROR_PATTERNS) {
    const match = raw.match(pattern);
    if (match) {
      const [mappedKey, vars] = build(match);
      return tf(mappedKey, vars);
    }
  }
  return t("err.generic");
}

const STATUS_LABEL_TO_CODE = (() => {
  const map = new Map();
  Object.keys((I18N.en && I18N.en) || {}).forEach((key) => {
    if (key.indexOf("status.") === 0) map.set(I18N.en[key], key.slice(7));
  });
  return map;
})();

/* The tracker and scan vault compute alert text on the server. Rebuild the
   known templates from their structured fields so alerts follow the UI
   language too; user-entered manual alerts and knowledge-base names are left
   exactly as supplied. */
function localizeAlert(alert) {
  if (!alert || state.lang === "en") return alert;
  const out = Object.assign({}, alert);
  let match;
  if (alert.source === "application") {
    const title = String(alert.title || "");
    if ((match = title.match(/^(.+): target date passed (\d+) days ago$/))) {
      out.title = tf("alert.app.passed", { name: match[1], n: match[2] });
    } else if ((match = title.match(/^(.+): target date is today$/))) {
      out.title = tf("alert.app.today", { name: match[1] });
    } else if ((match = title.match(/^(.+): target date is tomorrow$/))) {
      out.title = tf("alert.app.tomorrow", { name: match[1] });
    } else if ((match = title.match(/^(.+): target date in (\d+) days$/))) {
      out.title = tf("alert.app.inDays", { name: match[1], n: match[2] });
    }
    const body = String(alert.body || "");
    if ((match = body.match(/^Status is [“"](.+?)[”"](?:, office: (.+?))?\.$/))) {
      const code = STATUS_LABEL_TO_CODE.get(match[1]);
      const status = code ? t("status." + code) : match[1];
      out.body = match[2]
        ? tf("alert.app.statusOffice", { status, office: match[2] })
        : tf("alert.app.status", { status });
    }
  } else if (alert.source === "scan") {
    const title = String(alert.title || "");
    if ((match = title.match(/^(.+): deadline passed$/))) {
      out.title = tf("alert.scan.passed", { label: match[1] });
    } else if ((match = title.match(/^(.+): warning found$/))) {
      out.title = tf("alert.scan.warning", { label: match[1] });
    } else if ((match = title.match(/^(.+): (.+) is today$/))) {
      out.title = tf("alert.scan.today", { label: match[1], what: match[2] });
    } else if ((match = title.match(/^(.+): (.+) in (\d+) days$/))) {
      out.title = tf("alert.scan.inDays", { label: match[1], what: match[2], n: match[3] });
    }
    const body = String(alert.body || "");
    if ((match = body.match(/^(.+) was (\d+) days ago \((.+)\)\.$/))) {
      out.body = tf("alert.scan.whatWas", { what: match[1], n: match[2], date: match[3] });
    } else if ((match = body.match(/^Date: (.+)\. Open the scan reading for details\.$/))) {
      out.body = tf("alert.scan.open", { date: match[1] });
    }
  }
  return out;
}

function localizeServerNote(note) {
  if (note === "Status updated in Samajh.") return t("track.statusUpdated");
  return note;
}

function roleLabel(code) {
  const key = "roles." + code;
  const value = t(key);
  if (value && value !== key) return value;
  return (state.roles && state.roles[code]) || code;
}

function serviceLabel(id, fallback = "") {
  const key = "services." + id;
  const value = t(key);
  if (value && value !== key) return value;
  return fallback || id;
}

let lastI18nLang = null;

function applyI18n() {
  document.documentElement.lang = state.lang;
  document.documentElement.dir = "ltr";
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll("[data-i18n-title]").forEach((el) => {
    el.title = t(el.dataset.i18nTitle);
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  });
  document.querySelectorAll("[data-i18n-aria-label]").forEach((el) => {
    el.setAttribute("aria-label", t(el.dataset.i18nAriaLabel));
  });
  document.querySelectorAll("[data-i18n-alt]").forEach((el) => {
    el.setAttribute("alt", t(el.dataset.i18nAlt));
  });
  document.title = t("page.title");
  const desc = document.querySelector('meta[name="description"]');
  if (desc) desc.setAttribute("content", t("page.description"));
  const accountLabel = $("account-label");
  if (accountLabel) accountLabel.textContent = state.user
    ? (state.user.name || state.user.email || t("account.signedInLabel") || "Account")
    : t("nav.signin");
  const accountBtn = $("account-btn");
  if (accountBtn) {
    const label = state.user
      ? t("nav.accountAria").replace("{name}", state.user.name || state.user.email || "")
      : t("nav.signin");
    accountBtn.setAttribute("aria-label", label);
  }
  if (lastI18nLang !== state.lang) {
    lastI18nLang = state.lang;
    window.dispatchEvent(new CustomEvent("samajh:i18n", { detail: { lang: state.lang } }));
  }
}

/* ============================== utilities ============================== */

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

const MAX_LEN = 400;

function clip(s, n = MAX_LEN) {
  s = String(s ?? "");
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

function toast(message) {
  const el = $("toast");
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => { el.hidden = true; }, 3200);
}

async function api(path, options = {}) {
  const opts = { credentials: "same-origin", ...options };
  if (opts.body && typeof opts.body === "object" && !(opts.body instanceof FormData)) {
    opts.headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
    opts.body = JSON.stringify(opts.body);
  }
  let res;
  try {
    res = await fetch(path, opts);
  } catch (cause) {
    if (cause && cause.name === "AbortError") throw cause;
    const err = new Error(t("err.reach"));
    err.status = 0;
    err.cause = cause;
    throw err;
  }
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON (e.g. PDF) */ }
  if (!res.ok) {
    const raw = data && (data.detail || data.error);
    const msg = typeof raw === "string" ? localizeServerMessage(raw) : t("err.generic");
    const err = new Error(msg);
    err.status = res.status;
    err.raw = raw;
    throw err;
  }
  return data;
}

async function downloadPdf(path, options = {}) {
  try {
    const res = await fetch(path, { credentials: "same-origin", ...options });
    if (!res.ok) {
      let msg = t("err.generic");
      try {
        const d = await res.json();
        const raw = d.detail || d.error;
        if (typeof raw === "string") msg = localizeServerMessage(raw);
      } catch { /* ignore */ }
      toast(msg);
      return;
    }
    const blob = await res.blob();
    const disposition = res.headers.get("content-disposition") || "";
    const match = disposition.match(/filename="([^"]+)"/);
    const name = match ? match[1] : "samajh.pdf";
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  } catch {
    toast(t("err.reach"));
  }
}

function fmtDate(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso.length <= 10 ? iso + "T00:00:00" : iso)
      .toLocaleDateString(state.locales[state.lang] || "en-IN", { day: "numeric", month: "short", year: "numeric" });
  } catch { return iso; }
}

function fmtBytes(n) {
  if (!n) return "0 KB";
  return n > 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + " MB" : Math.round(n / 1024) + " KB";
}

/* ============================== text to speech ============================== */

let currentUtterance = null;

function ttsSupported() {
  return "speechSynthesis" in window;
}

function speak(text, lang = state.lang) {
  if (!ttsSupported() || !text) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(clip(text, 1200));
  u.lang = state.locales[lang] || "en-IN";
  const voices = window.speechSynthesis.getVoices();
  const match = voices.find((v) => v.lang === u.lang) || voices.find((v) => v.lang.startsWith((u.lang || "").slice(0, 2)));
  if (match) u.voice = match;
  u.rate = 0.95;
  currentUtterance = u;
  window.speechSynthesis.speak(u);
}

function stopSpeaking() {
  if (ttsSupported()) window.speechSynthesis.cancel();
  currentUtterance = null;
}

function speakButton(label, text) {
  return `<button class="link-btn speak-btn" type="button" data-speak="${esc(clip(text, 1200))}">${esc(label || t("btn.read"))}</button>`;
}

/* ============================== tabs ============================== */

window.addEventListener("samajh:tab", (event) => {
  const which = event.detail.tab;
  if (which === "track") refreshTracker();
  if (which === "foryou") refreshForYou();
  if (which === "centres") loadCentres();
  if (which === "doc") refreshVault();
});

/* ============================== language ============================== */

async function setAppLanguage(code, options = {}) {
  if (!state.langs || !state.langs[code]) return false;
  state.lang = code;
  try { localStorage.setItem("samajh_lang", state.lang); } catch { /* storage unavailable */ }
  const select = $("lang-select");
  if (select) select.value = state.lang;
  applyI18n();
  refreshDynamicTexts();
  if (options.persistUser !== false && state.user && userIdOf(state.user)) {
    const owner = userIdOf(state.user);
    try {
      const user = await api("/api/auth/me", { method: "PATCH", body: { lang: state.lang } });
      if (userIdOf(state.user) === owner && state.lang === code) setUser(user);
      return true;
    } catch (err) {
      toast(err && err.message ? err.message : t("err.generic"));
      return false;
    }
  }
  return true;
}

function initLanguages() {
  state.roles = state.roles || {
    citizen: "General citizen", farmer: "Farmer", govt_employee: "Government service employee",
    doctor: "Doctor", student: "Student", senior_citizen: "Senior citizen",
    entrepreneur: "Business owner / entrepreneur", worker: "Worker (unorganised sector)",
  };
  const select = $("lang-select");
  select.innerHTML = "";
  Object.keys(state.langs).forEach((code) => {
    const opt = document.createElement("option");
    opt.value = code;
    opt.textContent = LANG_NATIVE[code] || state.langs[code] || code;
    if (code === state.lang) opt.selected = true;
    select.appendChild(opt);
  });
  if (!state.langs[state.lang]) {
    // A stale or unsupported value in localStorage must not leave the UI in a
    // half-English state: reset to English and persist the valid choice.
    state.lang = "en";
    try { localStorage.setItem("samajh_lang", state.lang); } catch { /* storage unavailable */ }
    select.value = "en";
  }
  select.addEventListener("change", () => {
    setAppLanguage(select.value).catch(() => {});
  });
  populateRoleSelects();
  populateServiceSelect();
  applyI18n();
}

function populateRoleSelects() {
  ["reg-role", "pf-role", "profile-info-role", "role-select"].forEach((id) => {
    const el = $(id);
    if (!el) return;
    const current = el.value;
    el.innerHTML = "";
    Object.entries(state.roles).forEach(([code]) => {
      const opt = document.createElement("option");
      opt.value = code;
      opt.textContent = roleLabel(code);
      el.appendChild(opt);
    });
    if (current) el.value = current;
    else if (state.user && el.id !== "reg-role") el.value = state.user.role || "citizen";
  });
}

function refreshDynamicTexts() {
  populateRoleSelects();
  const serviceSelect = $("centre-service");
  if (serviceSelect && serviceSelect.options.length) {
    const value = serviceSelect.value;
    populateServiceSelect();
    serviceSelect.value = value;
  }
  if (state.lastAnalysis) renderAnalysis(state.lastAnalysis);
  if (state.lastSheet) {
    const holder = document.querySelector(".chat-sheet-live");
    if (holder && holder.dataset.sheet) {
      const checked = new Set();
      holder.querySelectorAll('input[type="checkbox"]').forEach((box, index) => {
        if (box.checked) checked.add(index);
      });
      try {
        holder.innerHTML = renderFormSheet(JSON.parse(holder.dataset.sheet));
        if (checked.size) {
          holder.querySelectorAll('input[type="checkbox"]').forEach((box, index) => {
            if (checked.has(index)) box.checked = true;
          });
        }
      } catch { /* ignore */ }
    }
  }
  if (!$("panel-doc").hidden) refreshVault();
  if (!$("panel-track").hidden) refreshTracker();
  if (!$("panel-foryou").hidden) refreshForYou();
  if (state.lastCentres) renderCentres(state.lastCentres);
  loadPrivacyNote();
  if (!$("alerts-overlay").hidden) refreshAlerts();
}

/* ============================== comfort ============================== */

function emitComfortState() {
  const detail = {
    size: state.comfort.size,
    contrast: state.comfort.contrast,
    spacing: state.comfort.spacing,
    autospeak: state.comfort.autospeak,
  };
  try {
    window.dispatchEvent(new CustomEvent("samajh:comfort", { detail }));
  } catch { /* ignore */ }
}

function applyComfort() {
  state.comfort.size = Math.min(140, Math.max(90, Number(state.comfort.size) || 100));
  document.documentElement.style.fontSize = state.comfort.size + "%";
  document.body.classList.toggle("high-contrast", state.comfort.contrast);
  document.body.classList.toggle("easy-reading", state.comfort.spacing);
  const size = $("comfort-size");
  if (size) size.value = state.comfort.size;
  const contrast = $("comfort-contrast");
  if (contrast) contrast.checked = Boolean(state.comfort.contrast);
  const spacing = $("comfort-spacing");
  if (spacing) spacing.checked = Boolean(state.comfort.spacing);
  const autospeak = $("comfort-autospeak");
  if (autospeak) autospeak.checked = Boolean(state.comfort.autospeak);
  emitComfortState();
}

function setComfort(patch = {}) {
  if (Object.prototype.hasOwnProperty.call(patch, "size")) {
    const size = Number(patch.size);
    if (Number.isFinite(size)) {
      state.comfort.size = Math.min(140, Math.max(90, Math.round(size / 5) * 5));
      try { localStorage.setItem("samajh_size", state.comfort.size); } catch { /* ignore */ }
    }
  }
  if (Object.prototype.hasOwnProperty.call(patch, "contrast")) {
    state.comfort.contrast = Boolean(patch.contrast);
    try { localStorage.setItem("samajh_contrast", state.comfort.contrast ? "1" : "0"); } catch { /* ignore */ }
  }
  if (Object.prototype.hasOwnProperty.call(patch, "spacing")) {
    state.comfort.spacing = Boolean(patch.spacing);
    try { localStorage.setItem("samajh_spacing", state.comfort.spacing ? "1" : "0"); } catch { /* ignore */ }
  }
  if (Object.prototype.hasOwnProperty.call(patch, "autospeak")) {
    state.comfort.autospeak = Boolean(patch.autospeak);
    try { localStorage.setItem("samajh_autospeak", state.comfort.autospeak ? "1" : "0"); } catch { /* ignore */ }
  }
  applyComfort();
  return { ...state.comfort };
}

function resetComfort() {
  return setComfort({ size: 100, contrast: false, spacing: false, autospeak: false });
}

function bindComfort() {
  $("comfort-size").addEventListener("input", (e) => setComfort({ size: Number(e.target.value) }));
  $("comfort-contrast").addEventListener("change", (e) => setComfort({ contrast: e.target.checked }));
  $("comfort-spacing").addEventListener("change", (e) => setComfort({ spacing: e.target.checked }));
  $("comfort-autospeak").addEventListener("change", (e) => setComfort({ autospeak: e.target.checked }));
  $("comfort-btn").addEventListener("click", () => openOverlay("comfort-overlay"));
  $("comfort-close").addEventListener("click", () => closeOverlay("comfort-overlay"));
}

/* ============================== overlays ============================== */

let overlayReturnFocus = null;

function overlayFocusable(root) {
  if (!root || typeof root.querySelectorAll !== "function") return [];
  const selector = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  return Array.from(root.querySelectorAll(selector)).filter((el) => !el.hidden && el.offsetParent !== null);
}

function focusOverlayDialog(overlay) {
  if (!overlay || overlay.hidden) return;
  const controls = overlayFocusable(overlay);
  const fields = controls.filter((el) => /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName));
  const target = fields[0] || controls[0] || (typeof overlay.querySelector === "function" ? overlay.querySelector(".dialog, .drawer") : null);
  if (!target || typeof target.focus !== "function") return;
  if (typeof target.hasAttribute === "function" && !target.hasAttribute("tabindex") && !/^(A|BUTTON|INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) {
    target.setAttribute("tabindex", "-1");
  }
  target.focus({ preventScroll: true });
}

function restoreOverlayFocus() {
  const target = overlayReturnFocus;
  overlayReturnFocus = null;
  if (!target || typeof target.focus !== "function") return;
  const connected = typeof document.contains === "function" ? document.contains(target) : true;
  if (connected) target.focus({ preventScroll: true });
}

function openOverlay(id) {
  const target = $(id);
  if (!target) return;
  if (target.hidden) {
    const active = document.activeElement;
    if (!document.body.classList.contains("overlay-open") && active && active !== document.body) {
      overlayReturnFocus = active;
    }
  }
  document.querySelectorAll(".overlay").forEach((o) => { o.hidden = true; });
  target.hidden = false;
  document.body.classList.add("overlay-open");
  setTimeout(() => focusOverlayDialog(target), 0);
}

function closeOverlay(id) {
  const target = $(id);
  const wasOpen = Boolean(target && !target.hidden);
  if (target) target.hidden = true;
  document.body.classList.remove("overlay-open");
  if (wasOpen) restoreOverlayFocus();
}

document.querySelectorAll(".overlay").forEach((overlay) => {
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closeOverlay(overlay.id);
  });
});
document.addEventListener("keydown", (e) => {
  const openOverlays = Array.from(document.querySelectorAll(".overlay")).filter((o) => !o.hidden);
  if (e.key === "Escape") {
    if (openOverlays.length) {
      e.preventDefault();
      closeOverlay(openOverlays[openOverlays.length - 1].id);
    }
    return;
  }
  if (e.key !== "Tab" || !openOverlays.length) return;
  const open = openOverlays[openOverlays.length - 1];
  const controls = overlayFocusable(open);
  if (!controls.length) { e.preventDefault(); return; }
  const first = controls[0];
  const last = controls[controls.length - 1];
  const active = document.activeElement;
  if (typeof open.contains === "function" && !open.contains(active)) {
    e.preventDefault();
    first.focus({ preventScroll: true });
  } else if (e.shiftKey && active === first) {
    e.preventDefault();
    last.focus({ preventScroll: true });
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus({ preventScroll: true });
  }
});

/* ============================== cross-tab auth sync ============================== */

const AUTH_SYNC_CHANNEL = "samajh-auth-v1";
const AUTH_SYNC_STORAGE_KEY = "samajh_auth_sync_v1";
const AUTH_SYNC_EVENTS = new Set(["login", "switch", "logout", "delete"]);

let authChannel = null;
let authRevalidating = null;
let authSyncNonce = 0;
let authVersion = 0;
let authInvalidationPending = false;
let documentOwnerGeneration = 0;

function userIdOf(user) {
  if (!user || user.id === undefined || user.id === null) return null;
  return String(user.id);
}

function authBroadcastCtor() {
  try {
    if (typeof window !== "undefined" && typeof window.BroadcastChannel === "function") {
      return window.BroadcastChannel;
    }
    if (typeof globalThis !== "undefined" && typeof globalThis.BroadcastChannel === "function") {
      return globalThis.BroadcastChannel;
    }
  } catch { /* ignore */ }
  return null;
}

function publishStorageAuthSync(msg) {
  try {
    // Trailing whitespace makes repeated identical events look like a storage
    // change without adding any extra field to the minimal payload.
    const padding = " ".repeat(1 + (++authSyncNonce % 16));
    localStorage.setItem(AUTH_SYNC_STORAGE_KEY, JSON.stringify(msg) + padding);
  } catch { /* storage unavailable */ }
}

function getAuthChannel() {
  if (authChannel) return authChannel;
  const Ctor = authBroadcastCtor();
  if (!Ctor) return null;
  try {
    authChannel = new Ctor(AUTH_SYNC_CHANNEL);
    const handler = (e) => handleAuthSyncMessage(e && e.data);
    if (typeof authChannel.addEventListener === "function") {
      authChannel.addEventListener("message", handler);
    } else {
      authChannel.onmessage = handler;
    }
  } catch {
    authChannel = null;
  }
  return authChannel;
}

function broadcastAuthEvent(event, user) {
  if (!AUTH_SYNC_EVENTS.has(event)) return;
  // Only the event kind and a user id cross the boundary. No email, name,
  // password, token, key, ciphertext or decrypted profile value is included.
  const msg = {
    type: "samajh:auth",
    event,
    userId: userIdOf(user),
  };
  const channel = getAuthChannel();
  if (channel) {
    try {
      channel.postMessage(msg);
    } catch { /* fall through to storage */ }
  }
  // Also publish the minimal event through storage. BroadcastChannel is the
  // primary channel; this keeps older browsers/tabs in sync and is harmless
  // (receivers treat duplicate events idempotently).
  publishStorageAuthSync(msg);
}

function invalidateSensitiveState(reason) {
  window.dispatchEvent(new CustomEvent("samajh:auth-invalidated", { detail: { reason } }));
}

function handleAuthSyncMessage(data) {
  if (!data || typeof data !== "object") return;
  if (data.type !== "samajh:auth") return;
  const event = data.event;
  if (!AUTH_SYNC_EVENTS.has(event)) return;
  let remoteId = null;
  if (data.userId !== null && data.userId !== undefined && data.userId !== "") {
    remoteId = String(data.userId);
    if (!/^[1-9]\d*$/.test(remoteId)) return;
  }
  const localId = userIdOf(state.user);

  if (event === "delete") {
    // Account deletion is irreversible, but it may only erase the data that
    // belongs to the deleted account. Without an exact owner id, do nothing.
    if (remoteId === null) return;
    if (localId === remoteId) {
      invalidateSensitiveState("remote-delete");
      setUser(null);
    }
    window.dispatchEvent(new CustomEvent("samajh:account-deleted", { detail: { userId: remoteId } }));
    return;
  }
  if (event === "logout") {
    // Ordinary logout locks and clears decrypted state but keeps the local blob.
    invalidateSensitiveState("remote-logout");
    setUser(null);
    return;
  }
  if (remoteId === null || localId === remoteId) return;

  // Another tab signed in as a different account (or changed from/to guest).
  invalidateSensitiveState("remote-auth-change");
  setUser(null);
  revalidateAuth({ broadcast: false }).catch(() => {});
}

async function runAuthRevalidation({ broadcast = false } = {}) {
  const startedVersion = authVersion;
  try {
    const user = await api("/api/auth/me");
    if (startedVersion !== authVersion) {
      // A newer local login/logout/delete/invalidation already won. Discard
      // this stale response without mutating the newer authentication state.
      return { ok: false, changed: true, expired: false, stale: true, user: state.user };
    }
    const prevId = userIdOf(state.user);
    const nextId = userIdOf(user);
    const changed = prevId !== nextId;
    if (changed) invalidateSensitiveState("session-changed");
    setUser(user);
    if (user && user.area) $("centre-area").value = user.area;
    window.SAMAJH_AUTH_STALE = false;
    authInvalidationPending = false;
    if (changed && broadcast) {
      broadcastAuthEvent(user ? "switch" : "logout", user);
    }
    return { ok: true, changed, expired: false, user };
  } catch (err) {
    if (startedVersion !== authVersion) {
      return { ok: false, changed: true, expired: false, stale: true, user: state.user };
    }
    const status = err && err.status;
    const prevId = userIdOf(state.user);
    if (status === 401 || status === 403) {
      const wasSignedIn = prevId !== null;
      if (wasSignedIn) {
        invalidateSensitiveState("session-expired");
        setUser(null);
        // After an autofill-driven identity invalidation, an expired fresh
        // verification must stay fail-closed rather than marking the cleared
        // state "fresh".
        window.SAMAJH_AUTH_STALE = authInvalidationPending;
        if (broadcast) broadcastAuthEvent("logout", null);
        return { ok: false, changed: true, expired: true, user: null };
      }
      if (authInvalidationPending) {
        window.SAMAJH_AUTH_STALE = true;
        return { ok: false, changed: false, expired: true, user: null };
      }
      window.SAMAJH_AUTH_STALE = false;
      return { ok: true, changed: false, expired: false, user: null };
    }
    // Fail closed for sensitive profile access until the server can be reached.
    invalidateSensitiveState("session-unverified");
    setUser(null);
    window.SAMAJH_AUTH_STALE = true;
    return { ok: false, changed: false, expired: false, user: null };
  }
}

let authRevalidateQueued = false;
let authRevalidateBroadcast = false;

function revalidateAuth({ broadcast = false } = {}) {
  if (authRevalidating) {
    // A cross-tab event arrived while an older request is in flight. Never
    // drop it: queue exactly one follow-up and let the in-flight caller await
    // the final, current result.
    authRevalidateQueued = true;
    authRevalidateBroadcast = authRevalidateBroadcast || Boolean(broadcast);
    return authRevalidating;
  }
  authRevalidateBroadcast = Boolean(broadcast);
  const run = (async () => {
    let result;
    do {
      authRevalidateQueued = false;
      const useBroadcast = authRevalidateBroadcast;
      authRevalidateBroadcast = false;
      result = await runAuthRevalidation({ broadcast: useBroadcast });
    } while (authRevalidateQueued);
    return result;
  })();
  authRevalidating = run;
  const clear = () => {
    if (authRevalidating === run) authRevalidating = null;
  };
  run.then(clear, clear);
  return run;
}

function invalidateHostIdentity() {
  // Auto-fill confirmed an identity mismatch. Synchronously advance the auth
  // generation so every older in-flight /api/auth/me (loadMe or revalidation)
  // is discarded before its response can restore the previous account.
  authInvalidationPending = true;
  setUser(null);
  window.SAMAJH_AUTH_STALE = true;
  // Resolve who is actually signed in now, without waiting for focus/visibility.
  // The existing queued-revalidation loop coalesces repeated invalidations.
  revalidateAuth({ broadcast: false }).catch(() => {});
}

function initAuthSync() {
  getAuthChannel();
  window.addEventListener("storage", (e) => {
    if (!e || e.key !== AUTH_SYNC_STORAGE_KEY || !e.newValue) return;
    let data;
    try { data = JSON.parse(e.newValue); } catch { return; }
    handleAuthSyncMessage(data);
  });
  window.addEventListener("blur", () => { window.SAMAJH_AUTH_STALE = true; });
  window.addEventListener("focus", () => {
    window.SAMAJH_AUTH_STALE = true;
    revalidateAuth({ broadcast: true }).catch(() => {});
  });
  document.addEventListener("visibilitychange", () => {
    const hidden = Boolean(document.hidden || document.visibilityState === "hidden");
    if (hidden) {
      window.SAMAJH_AUTH_STALE = true;
      return;
    }
    window.SAMAJH_AUTH_STALE = true;
    revalidateAuth({ broadcast: true }).catch(() => {});
  });
}

window.SAMAJH_AUTH_STALE = false;
window.SAMAJH_AUTH_SYNC = {
  revalidate: () => revalidateAuth({ broadcast: true }),
  broadcast: broadcastAuthEvent,
  invalidate: invalidateSensitiveState,
  invalidateIdentity: () => invalidateHostIdentity(),
};

/* ============================== auth ============================== */

function showAuthError(message) {
  const el = $("auth-error");
  el.textContent = message;
  el.hidden = false;
}

function clearAuthError() { $("auth-error").hidden = true; }

function openAuth(tab = "login") {
  clearAuthError();
  const login = tab === "login";
  $("auth-tab-login").classList.toggle("is-active", login);
  $("auth-tab-register").classList.toggle("is-active", !login);
  $("login-form").hidden = !login;
  $("register-form").hidden = login;
  openOverlay("auth-overlay");
}

function emitUserState(user) {
  const detail = user || null;
  window.SAMAJH_USER = detail;
  window.dispatchEvent(new CustomEvent("samajh:user", { detail }));
}

function setUser(user) {
  // Every applied auth-state change bumps the version so any older
  // /api/auth/me request still in flight cannot overwrite it.
  authVersion += 1;
  const previousOwner = userIdOf(state.user);
  if (previousOwner !== userIdOf(user)) {
    documentOwnerGeneration += 1;
    state.alerts = [];
    ["vault-list", "app-list", "alerts-list", "alerts-strip", "foryou-list", "foryou-also", "account-name", "account-email"]
      .forEach((id) => { $(id).textContent = ""; });
    ["app-name", "app-office", "app-ref", "app-date", "app-notes", "app-form-select",
      "alert-title", "alert-date", "pw-current", "pw-new", "pf-name", "pf-area", "pf-phone",
      "login-password", "reg-password"].forEach((id) => { $(id).value = ""; });
    ["app-form", "alert-form", "alerts-badge", "foryou-also-title"].forEach((id) => { $(id).hidden = true; });
    if (previousOwner) $("centre-area").value = "";
    $("docs-file").value = "";
    $("docs-upload-status").textContent = "";
    if (previousOwner) clearDocumentReading();
  }
  state.user = user || null;
  user = state.user;
  emitUserState(user);
  const signedIn = Boolean(user);
  const accountLabel = $("account-label");
  if (accountLabel) accountLabel.textContent = signedIn ? (user.name || user.email) : t("nav.signin");
  $("track-gate").hidden = signedIn;
  $("track-body").hidden = !signedIn;
  $("foryou-gate").hidden = signedIn;
  $("foryou-body").hidden = !signedIn;
  $("account-signed-out").hidden = signedIn;
  $("account-signed-in").hidden = !signedIn;
  $("save-toggle-wrap").hidden = !signedIn;
  $("vault").hidden = !signedIn;
  $("docs-upload").hidden = !signedIn;
  $("alerts-btn").hidden = !signedIn;
  if (signedIn) {
    $("account-name").textContent = user.name || "";
    $("account-email").textContent = user.email || "";
    $("pf-name").value = user.name || "";
    $("pf-area").value = user.area || "";
    $("pf-phone").value = user.phone || "";
    $("pf-role").value = user.role || "citizen";
    $("role-select").value = user.role || "citizen";
    if (user.lang && state.langs[user.lang] && user.lang !== state.lang) {
      state.lang = user.lang;
      try { localStorage.setItem("samajh_lang", state.lang); } catch { /* storage unavailable */ }
      $("lang-select").value = state.lang;
      applyI18n();
      refreshDynamicTexts();
    }
    if (!$("panel-doc").hidden) refreshVault();
    if (!$("panel-track").hidden) refreshTracker();
    if (!$("panel-foryou").hidden) refreshForYou();
    refreshAlertsBadge();
  } else {
    $("alerts-badge").hidden = true;
    $("vault-list").innerHTML = "";
  }
}

async function loadMe() {
  const startedVersion = authVersion;
  try {
    const user = await api("/api/auth/me");
    if (startedVersion !== authVersion) return;
    setUser(user);
    if (user.area) $("centre-area").value = user.area;
  } catch {
    if (startedVersion !== authVersion) return;
    setUser(null);
  }
}

function openAccountPanel() {
  if (state.user) openOverlay("account-overlay");
  else openAuth("login");
}

const accountButton = $("account-btn");
if (accountButton) accountButton.addEventListener("click", openAccountPanel);

$("auth-tab-login").addEventListener("click", () => openAuth("login"));
$("auth-tab-register").addEventListener("click", () => openAuth("register"));
$("auth-close").addEventListener("click", () => closeOverlay("auth-overlay"));

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAuthError();
  try {
    const data = await api("/api/auth/login", {
      method: "POST",
      body: { email: $("login-email").value.trim(), password: $("login-password").value },
    });
    authInvalidationPending = false;
    window.SAMAJH_AUTH_STALE = false;
    setUser(data.user);
    broadcastAuthEvent("login", data.user);
    closeOverlay("auth-overlay");
    toast(t("toast.saved"));
  } catch (err) {
    showAuthError(err.message);
  }
});

$("register-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAuthError();
  try {
    const data = await api("/api/auth/register", {
      method: "POST",
      body: {
        name: $("reg-name").value.trim(),
        email: $("reg-email").value.trim(),
        password: $("reg-password").value,
        role: $("reg-role").value,
        lang: state.lang,
        area: $("reg-area").value.trim(),
        consent: $("reg-consent").checked,
      },
    });
    authInvalidationPending = false;
    window.SAMAJH_AUTH_STALE = false;
    setUser(data.user);
    broadcastAuthEvent("login", data.user);
    closeOverlay("auth-overlay");
  } catch (err) {
    showAuthError(err.message);
  }
});

$("track-signin").addEventListener("click", () => openAuth("login"));
$("foryou-signin").addEventListener("click", () => openAuth("login"));
$("account-signin").addEventListener("click", () => { closeOverlay("account-overlay"); openAuth("login"); });
$("account-close").addEventListener("click", () => closeOverlay("account-overlay"));

async function updateProfile(payload = {}) {
  const body = {};
  ["name", "role", "area", "phone", "lang"].forEach((field) => {
    if (Object.prototype.hasOwnProperty.call(payload, field)) body[field] = payload[field];
  });
  const generation = documentOwnerGeneration;
  const user = await api("/api/auth/me", { method: "PATCH", body });
  if (generation !== documentOwnerGeneration || userIdOf(state.user) !== userIdOf(user)) return null;
  setUser(user);
  return user;
}

async function changePassword(currentPassword, newPassword) {
  await api("/api/auth/password", {
    method: "POST",
    body: { current_password: String(currentPassword || ""), new_password: String(newPassword || "") },
  });
  return true;
}

$("profile-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await updateProfile({
      name: $("pf-name").value.trim(),
      role: $("pf-role").value,
      area: $("pf-area").value.trim(),
      phone: $("pf-phone").value.trim(),
    });
    toast(t("toast.saved"));
  } catch (err) { toast(err.message); }
});

$("password-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await changePassword($("pw-current").value, $("pw-new").value);
    $("pw-current").value = "";
    $("pw-new").value = "";
    toast(t("toast.saved"));
  } catch (err) { toast(err.message); }
});

$("logout-btn").addEventListener("click", async () => {
  const generation = documentOwnerGeneration;
  try {
    await api("/api/auth/logout", { method: "POST" });
    if (generation !== documentOwnerGeneration) return;
    setUser(null);
    broadcastAuthEvent("logout", null);
    closeOverlay("account-overlay");
  } catch (err) {
    if (generation === documentOwnerGeneration) toast(err.message);
  }
});

$("export-btn").addEventListener("click", () => {
  window.open("/api/auth/export", "_blank");
});

$("delete-account-btn").addEventListener("click", async () => {
  if (!window.confirm(t("account.deleteConfirm"))) return;
  const deletingUser = state.user;
  const deletingId = userIdOf(deletingUser);
  if (!deletingId) return;
  const startedVersion = authVersion;
  try {
    // Revalidate the server identity before an irreversible delete so a
    // session that switched accounts in another tab is not deleted by mistake.
    const me = await api("/api/auth/me");
    if (startedVersion !== authVersion || userIdOf(state.user) !== deletingId) return;
    if (userIdOf(me) !== deletingId) {
      toast(t("account.deleteChanged"));
      return;
    }
    // Bind the request to the exact confirmed account. The server compares this
    // expectation with the authenticated session and deletes nothing on a
    // mismatch, so a cookie that switched to B cannot delete B.
    const result = await api(
      `/api/auth/me?expected_user_id=${encodeURIComponent(deletingId)}`,
      { method: "DELETE" },
    );
    const confirmedId = result && result.deleted_user_id !== undefined && result.deleted_user_id !== null
      ? String(result.deleted_user_id)
      : null;
    if (!result || result.ok !== true || confirmedId !== deletingId) {
      // Ambiguous or unexpected response: keep all local data and stay quiet.
      toast(t("account.deleteUnconfirmed"));
      return;
    }
    // Only clear the account that was actually deleted; if the tab changed
    // account while the request was in flight, leave the newer account intact.
    if (userIdOf(state.user) === deletingId) {
      setUser(null);
      closeOverlay("account-overlay");
    }
    // The server confirmed deletion of exactly this account, so the scoped
    // local cleanup and cross-tab notification are now safe.
    window.dispatchEvent(new CustomEvent("samajh:account-deleted", {
      detail: { userId: deletingId },
    }));
    broadcastAuthEvent("delete", deletingUser);
    toast(t("toast.deleted"));
  } catch (err) { toast(err.message); }
});

function privacyNotesHTML(apiNotes) {
  const days = state.retentionDays || 30;
  const localized = [];
  for (let i = 0; i < 7; i += 1) {
    const key = "privacy.note." + i;
    const value = t(key);
    if (value && value !== key) localized.push(tf(key, { days }));
  }
  if (localized.length === 7) return localized.map((n) => `<li>${esc(n)}</li>`).join("");
  return (apiNotes || []).map((n) => `<li>${esc(n)}</li>`).join("");
}

$("footer-privacy").addEventListener("click", async () => {
  try {
    const p = await api("/api/privacy");
    $("privacy-list").innerHTML = privacyNotesHTML(p.notes);
  } catch { /* ignore */ }
  openOverlay("account-overlay");
});

async function loadPrivacyNote() {
  try {
    const p = await api("/api/privacy");
    $("privacy-list").innerHTML = privacyNotesHTML(p.notes);
  } catch { /* ignore */ }
}

/* ============================== alerts ============================== */

function emitAlertsUpdated() {
  try {
    window.dispatchEvent(new CustomEvent("samajh:alerts-updated"));
  } catch { /* ignore */ }
}

async function refreshAlertsBadge() {
  if (!state.user) return;
  const generation = documentOwnerGeneration;
  try {
    const data = await api("/api/alerts");
    if (generation !== documentOwnerGeneration) return;
    state.alerts = data.alerts || [];
    const badge = $("alerts-badge");
    const active = state.alerts.filter((a) => !a.read).length;
    badge.textContent = active > 99 ? "99+" : String(active);
    badge.hidden = active === 0;
    emitAlertsUpdated();
  } catch { /* ignore */ }
}

function alertRow(sourceAlert, i) {
  const a = localizeAlert(sourceAlert);
  const days = a.days_left;
  let when = "";
  if (days !== undefined && days !== null) {
    when = days < 0 ? `${Math.abs(days)} ${t("days.past")}` : days === 0 ? t("days.today") : `${days} ${t("days.left")}`;
  } else if (a.due_date) {
    when = fmtDate(a.due_date);
  }
  const manual = a.source === "manual";
  return `
    <div class="alert-item ${a.kind === "warning" ? "warn" : ""} ${a.read ? "read" : ""}">
      <p class="alert-title">${esc(clip(a.title, 160))}</p>
      ${a.body ? `<p class="alert-body">${esc(clip(a.body, 300))}</p>` : ""}
      ${when ? `<p class="alert-when">${esc(when)}</p>` : ""}
      ${manual ? `<div class="alert-actions">
        <button class="link-btn" type="button" data-alert-done="${a.alert_id}">${esc(t("alerts.dismiss"))}</button>
        <button class="link-btn danger" type="button" data-alert-del="${a.alert_id}">${esc(t("alerts.delete"))}</button>
      </div>` : ""}
    </div>`;
}

async function refreshAlerts() {
  if (!state.user) {
    $("alerts-list").innerHTML = `<p class="muted">${esc(t("alerts.signin"))}</p>`;
    $("alert-form").hidden = true;
    return;
  }
  $("alert-form").hidden = false;
  const generation = documentOwnerGeneration;
  try {
    const data = await api("/api/alerts");
    if (generation !== documentOwnerGeneration) return;
    state.alerts = data.alerts || [];
    const badge = $("alerts-badge");
    const active = state.alerts.filter((a) => !a.read).length;
    badge.textContent = active > 99 ? "99+" : String(active);
    badge.hidden = active === 0;
    $("alerts-list").innerHTML = state.alerts.length
      ? state.alerts.map(alertRow).join("")
      : `<p class="muted">${esc(t("alerts.empty"))}</p>`;
    emitAlertsUpdated();
  } catch (err) {
    if (generation === documentOwnerGeneration) $("alerts-list").innerHTML = `<p class="muted">${esc(err.message)}</p>`;
  }
}

$("alerts-btn").addEventListener("click", () => { openOverlay("alerts-overlay"); refreshAlerts(); });
$("alerts-close").addEventListener("click", () => closeOverlay("alerts-overlay"));

$("alerts-list").addEventListener("click", async (e) => {
  const done = e.target.closest("[data-alert-done]");
  const del = e.target.closest("[data-alert-del]");
  try {
    if (done) {
      await api(`/api/alerts/${done.dataset.alertDone}`, { method: "PATCH", body: { read: true } });
      refreshAlerts();
    } else if (del) {
      await api(`/api/alerts/${del.dataset.alertDel}`, { method: "DELETE" });
      refreshAlerts();
    }
  } catch (err) { toast(err.message); }
});

$("alert-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await api("/api/alerts", {
      method: "POST",
      body: {
        title: $("alert-title").value.trim(),
        due_date: $("alert-date").value || null,
        kind: "reminder",
      },
    });
    $("alert-title").value = "";
    $("alert-date").value = "";
    refreshAlerts();
    toast(t("toast.saved"));
  } catch (err) { toast(err.message); }
});

/* ============================== document reading ============================== */

const tray = $("drop-tray");
const fileInput = $("file-input");

function showDocError(text) {
  const el = $("doc-error");
  el.textContent = text;
  el.hidden = false;
}
function clearDocError() { $("doc-error").hidden = true; }

function imageError(file) {
  if (!file || !file.type.startsWith("image/")) {
    return t("doc.errNotImage");
  }
  if (file.size > 8 * 1024 * 1024) {
    return t("doc.errTooLarge");
  }
  return "";
}

function showPaperImage(blob, scanId = "") {
  const img = $("paper-img");
  if (img.src?.startsWith("blob:")) URL.revokeObjectURL(img.src);
  img.src = URL.createObjectURL(blob);
  img.dataset.scanId = scanId;
  tray.hidden = true;
  $("paper-frame").hidden = false;
}

function clearDocumentReading() {
  const img = $("paper-img");
  if (img.src?.startsWith("blob:")) URL.revokeObjectURL(img.src);
  img.removeAttribute("src");
  img.dataset.scanId = "";
  state.imageFile = null;
  state.lastAnalysis = null;
  $("file-input").value = "";
  $("doc-result").textContent = "";
  $("doc-result").hidden = true;
  $("paper-frame").hidden = true;
  tray.hidden = false;
  clearDocError();
}

function acceptFile(file) {
  if (state.busy) return;
  const error = imageError(file);
  if (error) {
    showDocError(error);
    return;
  }
  clearDocError();
  state.imageFile = file;
  showPaperImage(file);
  analyze(file);
}

tray.addEventListener("click", () => fileInput.click());
tray.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInput.click(); }
});
fileInput.addEventListener("change", () => acceptFile(fileInput.files[0]));

["dragover", "dragenter"].forEach((ev) =>
  tray.addEventListener(ev, (e) => { e.preventDefault(); tray.classList.add("is-dragover"); }));
["dragleave", "drop"].forEach((ev) =>
  tray.addEventListener(ev, (e) => { e.preventDefault(); tray.classList.remove("is-dragover"); }));
tray.addEventListener("drop", (e) => acceptFile(e.dataTransfer.files[0]));

document.addEventListener("paste", (e) => {
  if (!e.clipboardData) return;
  const item = [...(e.clipboardData.items || [])].find((i) => i.type.startsWith("image/"));
  if (item) { window.SAMAJH_OPEN_TAB("doc"); acceptFile(item.getAsFile()); }
});

$("paper-change").addEventListener("click", () => fileInput.click());

async function analyze(file) {
  if (state.busy) return;
  state.busy = true;
  $("doc-loading").hidden = false;
  $("doc-result").hidden = true;
  clearDocError();
  const generation = documentOwnerGeneration;
  try {
    const fd = new FormData();
    fd.append("image", file, file.name || "document.jpg");
    fd.append("lang", state.lang);
    const saveWanted = state.user && $("save-toggle").checked;
    fd.append("save", saveWanted ? "1" : "0");
    const data = await api("/api/analyze", { method: "POST", body: fd });
    if (generation !== documentOwnerGeneration) return;
    state.lastAnalysis = data;
    renderAnalysis(data);
    if (data.saved_scan_id) {
      toast(t("analysis.saved"));
      scansUpdated();
      $("paper-img").dataset.scanId = String(data.saved_scan_id);
    }
  } catch (err) {
    if (generation === documentOwnerGeneration) showDocError(err.message);
  } finally {
    $("doc-loading").hidden = true;
    state.busy = false;
  }
}

function stampFor(r) {
  const soon = (r.deadlines || []).some((d) => d.days_left !== null && d.days_left <= 14 && d.days_left >= 0);
  const overdue = (r.deadlines || []).some((d) => d.days_left !== null && d.days_left < 0);
  const urgent = (r.actions || []).some((a) => a.urgency === "now");
  const nextDate = (r.deadlines || []).filter((d) => d.date_iso).map((d) => d.date_iso)[0];
  if (overdue) return { text: t("analysis.overdue"), cls: "" };
  if (urgent || soon) return { text: nextDate ? t("analysis.actby") + " " + fmtDate(nextDate).toUpperCase() : t("analysis.actsoon"), cls: "" };
  if (r.can_ignore && r.can_ignore.value) return { text: t("analysis.ignore"), cls: "green" };
  return { text: t("analysis.onfile"), cls: "green" };
}

function analysisSpeakText(r) {
  return [
    r.document_type, r.issuer, r.summary, r.explanation,
    ...(r.actions || []).map((a) => a.text),
    ...(r.deadlines || []).map((d) => `${d.what} ${d.date_iso || ""}`),
    ...(r.red_flags || []),
  ].filter(Boolean).join(". ");
}

function renderAnalysis(r) {
  const stamp = stampFor(r);
  const facts = [...(r.key_facts || []), ...(r.amounts || [])]
    .slice(0, 8)
    .map((f) => `<div class="fact-cell"><p class="fact-label">${esc(clip(f.label, 60))}</p><p class="fact-value">${esc(clip(f.value, 80))}</p></div>`)
    .join("");

  const actions = (r.actions || []).map((a, i) =>
    `<div class="action-row"><span class="action-num">${i + 1}</span><p class="action-text">${esc(clip(a.text, 300))}</p>
     <span class="action-when ${esc(a.urgency)}">${esc(t("urgency." + a.urgency))}</span></div>`).join("");

  const deadlines = (r.deadlines || []).map((d) => {
    let left = "";
    if (d.days_left !== null && d.days_left !== undefined) {
      if (d.days_left < 0) left = Math.abs(d.days_left) + " " + t("days.past");
      else if (d.days_left === 0) left = t("days.today");
      else left = d.days_left + " " + t("days.left");
    }
    const cls = (d.days_left !== null && d.days_left <= 7) ? (d.days_left < 0 ? "overdue" : "soon") : "";
    return `<div class="deadline-row"><span class="deadline-date">${esc(fmtDate(d.date_iso))}</span>
      <span class="deadline-what">${esc(clip(d.what, 200))}</span>
      <span class="deadline-left ${cls}">${esc(left)}</span></div>`;
  }).join("");

  const redflags = (r.red_flags || []).map((x) => `<p class="redflag">${esc(clip(x, 300))}</p>`).join("");

  $("doc-result").innerHTML = `
    <div class="stamp ${stamp.cls}">${esc(stamp.text)}</div>
    <h2 class="doc-type">${esc(r.document_type || t("doc.unknownType"))}</h2>
    <p class="doc-issuer">${esc(r.issuer || "")}</p>
    <p class="doc-summary">${esc(r.summary)}</p>
    <p class="doc-explanation">${esc(r.explanation)}</p>
    ${facts ? `<div class="fact-strip">${facts}</div>` : ""}
    ${actions ? `<div class="actions"><p class="section-label">${esc(t("analysis.actions"))}</p>${actions}</div>` : ""}
    ${deadlines ? `<div class="deadlines"><p class="section-label">${esc(t("analysis.deadlines"))}</p>${deadlines}</div>` : ""}
    ${redflags ? `<div class="redflags"><p class="section-label">${esc(t("analysis.flags"))}</p>${redflags}</div>` : ""}
    <div class="verdict">
      <p class="section-label">${esc(t("analysis.verdicts"))}</p>
      <p><strong class="${r.can_ignore?.value ? "flag-no" : "flag-yes"}">${esc(r.can_ignore?.value ? t("analysis.canIgnore") : t("analysis.needsAttention"))}</strong> ${esc(r.can_ignore?.reason || "")}</p>
      <p><strong class="${r.needs_professional?.value ? "flag-yes" : "flag-no"}">${esc(r.needs_professional?.value ? t("analysis.pro") : t("analysis.noPro"))}</strong> ${esc(r.needs_professional?.reason || "")}</p>
    </div>
    <div class="result-tools">
      ${speakButton(t("btn.read"), analysisSpeakText(r))}
      <button class="link-btn" id="analysis-pdf" type="button">${esc(t("doc.pdf"))}</button>
    </div>
    ${metaBlock(r.trace)}
  `;
  $("doc-result").hidden = false;
  $("analysis-pdf").addEventListener("click", downloadAnalysisPdf);
  if (state.comfort.autospeak) speak(analysisSpeakText(r));
}

function metaBlock(trace) {
  if (!trace) return "";
  const lines = [];
  lines.push(t("analysis.metaModel") + ": " + (trace.model || "—"));
  lines.push(t("analysis.metaSlot") + ": " + (trace.key_slot !== undefined ? trace.key_slot : "—"));
  lines.push(t("analysis.metaLatency") + ": " + (trace.latency_ms || "—") + " " + t("analysis.metaMs"));
  return `<details class="answer-meta"><summary>${esc(t("analysis.metaSummary"))}</summary><pre>${esc(lines.join("\n"))}</pre></details>`;
}

function downloadAnalysisPdf() {
  const r = state.lastAnalysis;
  if (!r) return;
  const sections = [
    { heading: t("analysis.actions"), items: (r.actions || []).map((a) => `[${t("urgency." + a.urgency)}] ${a.text}`) },
    { heading: t("analysis.deadlines"), items: (r.deadlines || []).map((d) => `${fmtDate(d.date_iso)} — ${d.what}`) },
    { heading: t("analysis.flags"), items: r.red_flags || [] },
    { heading: t("analysis.facts"), items: [...(r.key_facts || []), ...(r.amounts || [])].map((f) => `${f.label}: ${f.value}`) },
  ].filter((s) => s.items && s.items.length);
  downloadPdf("/api/pdf/checklist", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: r.document_type || t("doc.unknownType"),
      subtitle: r.summary || "",
      sections,
      lang: state.lang,
    }),
  });
}

/* ---------- vault ---------- */

async function refreshVault() {
  if (!state.user) return;
  const generation = documentOwnerGeneration;
  try {
    const data = await api("/api/scans");
    if (generation !== documentOwnerGeneration) return;
    const list = $("vault-list");
    if (!data.scans.length) {
      list.innerHTML = `<p class="muted small">${esc(t("vault.empty"))}</p>`;
      return;
    }
    list.innerHTML = data.scans.map((s) => `
      <div class="vault-item" title="${esc(s.doc_type || "")}">
        <div class="vault-info">
          <p class="vault-label">${esc(clip(s.label, 60))}</p>
          <p class="muted small">${esc(fmtDate(s.created_at))} · ${esc(fmtBytes(s.size))}</p>
        </div>
        <div class="vault-actions">
          <button class="link-btn" type="button" data-scan-view="${esc(s.id)}">${esc(t("btn.view"))}</button>
          <button class="link-btn" type="button" data-scan-analyze="${esc(s.id)}">${esc(t("btn.reread"))}</button>
          <button class="link-btn" type="button" data-scan-download="${esc(s.id)}">${esc(t("btn.download"))}</button>
          <button class="link-btn danger" type="button" data-scan-del="${esc(s.id)}">${esc(t("btn.delete"))}</button>
        </div>
      </div>`).join("");
  } catch { /* ignore */ }
}

function scansUpdated() {
  if (!$("panel-doc").hidden) refreshVault();
  window.dispatchEvent(new CustomEvent("samajh:scans-updated"));
}

async function handleScanAction(e) {
  const view = e.target.closest("[data-scan-view]");
  const reanalyze = e.target.closest("[data-scan-analyze]");
  const download = e.target.closest("[data-scan-download]");
  const del = e.target.closest("[data-scan-del]");
  if (!state.user || !(view || reanalyze || download || del)) return;
  const generation = documentOwnerGeneration;
  const reading = Boolean(view || reanalyze);
  if (reading && state.busy) return;
  if (reading) {
    state.busy = true;
    window.SAMAJH_OPEN_TAB("doc");
    clearDocumentReading();
    $("doc-loading").hidden = Boolean(view);
  }
  try {
    if (reading) {
      const id = encodeURIComponent(view ? view.dataset.scanView : reanalyze.dataset.scanAnalyze);
      const res = await fetch(`/api/scans/${id}/image`, { credentials: "same-origin" });
      if (!res.ok) throw new Error(t("err.generic"));
      const blob = await res.blob();
      if (generation !== documentOwnerGeneration) return;
      showPaperImage(blob, id);
      if (reanalyze) {
        const fd = new FormData();
        fd.append("lang", state.lang);
        const data = await api(`/api/scans/${id}/analyze`, { method: "POST", body: fd });
        if (generation !== documentOwnerGeneration) return;
        state.lastAnalysis = data;
        renderAnalysis(data);
        scansUpdated();
      }
    } else if (download) {
      window.open(`/api/scans/${encodeURIComponent(download.dataset.scanDownload)}/download`, "_blank", "noopener");
    } else if (del) {
      await api(`/api/scans/${encodeURIComponent(del.dataset.scanDel)}`, { method: "DELETE" });
      if (generation !== documentOwnerGeneration) return;
      if ($("paper-img").dataset.scanId === del.dataset.scanDel) clearDocumentReading();
      toast(t("toast.deleted"));
      scansUpdated();
    }
  } catch (err) {
    if (generation === documentOwnerGeneration) toast(err.message);
  } finally {
    if (reading) {
      $("doc-loading").hidden = true;
      state.busy = false;
    }
  }
}

$("vault-list").addEventListener("click", handleScanAction);
$("dash-docs-body").addEventListener("click", handleScanAction);

async function saveScan(file) {
  const fd = new FormData();
  fd.append("image", file, file.name || "scan.jpg");
  fd.append("lang", state.lang);
  return api("/api/scans", { method: "POST", body: fd });
}

$("docs-upload").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("button[type=submit]");
  if (!state.user || button.disabled) return;
  const file = $("docs-file").files[0];
  const status = $("docs-upload-status");
  const error = imageError(file);
  status.textContent = error;
  if (error) return;
  const generation = documentOwnerGeneration;
  button.disabled = true;
  status.textContent = t("dash.loading");
  try {
    await saveScan(file);
    if (generation !== documentOwnerGeneration) return;
    form.reset();
    status.textContent = t("analysis.saved");
    scansUpdated();
  } catch (err) {
    if (generation === documentOwnerGeneration) status.textContent = err.message;
  } finally {
    button.disabled = false;
  }
});

$("vault-delete-all").addEventListener("click", async () => {
  if (!window.confirm(t("account.deleteConfirm"))) return;
  const generation = documentOwnerGeneration;
  try {
    await api("/api/scans", { method: "DELETE" });
    if (generation !== documentOwnerGeneration) return;
    if ($("paper-img").dataset.scanId) clearDocumentReading();
    toast(t("toast.deleted"));
    scansUpdated();
  } catch (err) { toast(err.message); }
});

$("paper-save").addEventListener("click", async () => {
  if (!state.user || !state.imageFile) return;
  const file = state.imageFile;
  const generation = documentOwnerGeneration;
  try {
    const data = await saveScan(file);
    if (generation !== documentOwnerGeneration) return;
    if (file === state.imageFile) $("paper-img").dataset.scanId = String(data.scan.id);
    toast(t("analysis.saved"));
    scansUpdated();
  } catch (err) { toast(err.message); }
});

$("paper-pdf").addEventListener("click", () => {
  if (state.lastAnalysis) downloadAnalysisPdf();
});

/* ============================== form chat ============================== */

const transcript = $("transcript");

function addLine(speaker, html, isHtml = false) {
  const row = document.createElement("div");
  row.className = "transcript-row" + (speaker === "YOU" ? " you" : "");
  const who = document.createElement("span");
  who.className = "speaker";
  who.textContent = speaker === "YOU" ? t("forms.you") : speaker;
  const body = document.createElement("div");
  body.className = "transcript-text";
  if (isHtml) body.innerHTML = html; else body.textContent = html;
  transcript.appendChild(row);
  row.appendChild(who);
  row.appendChild(body);
  row.scrollIntoView({ behavior: "smooth", block: "end" });
  return body;
}

function listBlock(label, items, box) {
  if (!items || !items.length) return "";
  const lis = items.map((d) => box
    ? `<li><label class="doc-check"><input type="checkbox" /><span>${esc(clip(d, 250))}</span></label></li>`
    : `<li><span>${esc(clip(d, 400))}</span></li>`).join("");
  return `<div class="sheet-block"><p class="section-label">${esc(label)}</p><ul class="sheet-checklist ${box ? "" : "plain"}">${lis}</ul></div>`;
}

function renderFormSheet(sheet) {
  const modeText = sheet.mode ? t("sheet.mode." + sheet.mode) : "";
  const cls = sheet.mode === "in_person" ? "red" : "";
  const steps = (sheet.steps || []).map((s, i) =>
    `<div class="sheet-step"><span class="sheet-step-num">${i + 1}</span><p>${esc(clip(s, 400))}</p></div>`).join("");
  const costs = (sheet.costs || []).length
    ? `<ul class="sheet-checklist plain">${sheet.costs.map((c) => `<li><span>${esc(clip(c.label, 120))}: ${esc(clip(c.value, 200))}</span></li>`).join("")}</ul>`
    : "";
  const warnings = (sheet.warnings || []).map((x) => `<p class="redflag">${esc(clip(x, 300))}</p>`).join("");
  const speakText = [
    sheet.form_name, sheet.mode_reason,
    ...(sheet.compulsory_documents || []),
    ...(sheet.steps || []),
    ...(sheet.warnings || []),
  ].filter(Boolean).join(". ");
  const formId = sheet.form_id || "";
  return `
    <div class="form-sheet">
      <div class="sheet-stamp ${cls}">${esc(modeText)}</div>
      <h2 class="sheet-title">${esc(sheet.form_name)}</h2>
      <p class="sheet-mode-reason">${esc(clip(sheet.mode_reason, 400))}</p>
      ${listBlock(t("sheet.compulsory"), sheet.compulsory_documents?.length ? sheet.compulsory_documents : sheet.documents, true)}
      ${listBlock(t("sheet.optional"), [...(sheet.optional_documents || [])], false)}
      ${costs ? `<div class="sheet-block"><p class="section-label">${esc(t("sheet.costs"))}</p>${costs}</div>` : ""}
      ${sheet.where_to_go ? `<div class="sheet-block"><p class="section-label">${esc(t("sheet.where"))}</p><p>${esc(clip(sheet.where_to_go, 300))}</p></div>` : ""}
      ${sheet.processing_time ? `<div class="sheet-block"><p class="section-label">${esc(t("sheet.processing"))}</p><p>${esc(clip(sheet.processing_time, 200))}</p></div>` : ""}
      ${warnings ? `<div class="sheet-block redflags"><p class="section-label">${esc(t("sheet.warnings"))}</p>${warnings}</div>` : ""}
      ${steps ? `<div class="sheet-steps"><p class="section-label">${esc(t("sheet.steps"))}</p>${steps}</div>` : ""}
      ${sheet.extra_info ? `<p class="sheet-notes">${esc(clip(sheet.extra_info, 400))}</p>` : ""}
      ${sheet.notes ? `<p class="sheet-notes">${esc(clip(sheet.notes, 300))}</p>` : ""}
      ${sheet.official_url ? `<a class="sheet-link" href="${esc(sheet.official_url)}" target="_blank" rel="noopener noreferrer">${esc(sheet.official_url)}</a>` : ""}
      <p class="sheet-verify">${esc(t("sheet.verify"))}</p>
      <div class="result-tools">
        ${speakButton(t("btn.read"), speakText)}
        ${formId ? `<button class="link-btn" type="button" data-pdf-form="${esc(formId)}">${esc(t("btn.pdf"))}</button>` : ""}
        ${state.user && formId ? `<button class="link-btn" type="button" data-track-form="${esc(formId)}" data-track-name="${esc(sheet.form_name)}">${esc(t("btn.track"))}</button>` : ""}
      </div>
      ${metaBlock(sheet.trace)}
    </div>`;
}

async function ask(message) {
  if (state.busy) return;
  state.busy = true;
  addLine("YOU", message);
  $("chat-loading").hidden = false;
  $("chat-send").disabled = true;
  try {
    const data = await api("/api/chat", { method: "POST", body: { message, lang: state.lang } });
    if (!data) return;
    if (data.type === "form_sheet") {
      const toolCalls = (data.trace && data.trace.tool_calls) || [];
      const tool = toolCalls.find((c) => c.tool === "get_form_requirements" && c.args && c.args.form_id);
      data.form_id = tool ? tool.args.form_id : "";
      state.lastSheet = data;
      const holder = addLine("SAMAJH", "", true);
      holder.classList.add("chat-sheet-live");
      holder.dataset.sheet = JSON.stringify(data);
      holder.innerHTML = renderFormSheet(data);
      if (state.comfort.autospeak) speak(data.form_name + ". " + (data.mode_reason || ""));
    } else {
      const text = data.text || "";
      const holder = addLine("SAMAJH", "", true);
      holder.innerHTML = `<p>${esc(text)}</p><div class="result-tools">${speakButton(t("btn.read"), text)}</div>`;
      if (state.comfort.autospeak) speak(text);
    }
  } catch (err) {
    addLine("SAMAJH", err.message);
  } finally {
    $("chat-loading").hidden = true;
    $("chat-send").disabled = false;
    state.busy = false;
  }
}

$("chat-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const value = $("chat-input").value.trim();
  if (!value) return;
  $("chat-input").value = "";
  ask(value);
});

document.addEventListener("click", (e) => {
  const speakBtn = e.target.closest("[data-speak]");
  if (speakBtn) {
    if (currentUtterance && window.speechSynthesis.speaking) {
      stopSpeaking();
      speakBtn.textContent = t("btn.read");
    } else {
      speak(speakBtn.dataset.speak);
      speakBtn.textContent = t("btn.stop");
      setTimeout(() => { speakBtn.textContent = t("btn.read"); }, 1500);
    }
    return;
  }
  const pdfForm = e.target.closest("[data-pdf-form]");
  if (pdfForm) {
    downloadPdf(`/api/pdf/form/${encodeURIComponent(pdfForm.dataset.pdfForm)}?lang=${state.lang}`);
    return;
  }
  const trackForm = e.target.closest("[data-track-form]");
  if (trackForm) {
    window.SAMAJH_OPEN_TAB("track");
    $("app-form").hidden = false;
    $("app-form-select").value = trackForm.dataset.trackForm;
    $("app-name").value = "";
  }
});

let formsDirectory;

function getFormsDirectory() {
  if (!formsDirectory) {
    formsDirectory = api("/api/forms").then(({ forms }) => forms).catch(error => {
      formsDirectory = null;
      throw error;
    });
  }
  return formsDirectory;
}

async function loadSuggestions() {
  try {
    const forms = await getFormsDirectory();
    const holder = $("suggest");
    holder.innerHTML = "";
    forms.slice(0, 8).forEach((f) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = f.name;
      b.addEventListener("click", () => ask(tf("forms.askTemplate", { name: f.name })));
      holder.appendChild(b);
    });
    const select = $("app-form-select");
    select.innerHTML = `<option value="" data-i18n="track.custom">${esc(t("track.custom"))}</option>`;
    forms.forEach((f) => {
      const opt = document.createElement("option");
      opt.value = f.id;
      opt.textContent = f.name;
      select.appendChild(opt);
    });
  } catch { /* ignore */ }
}

/* ============================== tracker ============================== */

async function refreshTracker() {
  if (!state.user) return;
  const generation = documentOwnerGeneration;
  try {
    const data = await api("/api/applications");
    if (generation !== documentOwnerGeneration) return;
    const apps = data.applications || [];
    $("app-list").innerHTML = apps.length
      ? apps.map(appCard).join("")
      : `<p class="muted">${esc(t("track.empty"))}</p>`;
    const alerts = await api("/api/alerts");
    if (generation !== documentOwnerGeneration) return;
    const items = alerts.alerts || [];
    $("alerts-strip").innerHTML = items
      .filter((a) => a.kind === "warning")
      .slice(0, 4)
      .map((a) => `<p class="strip-alert">${esc(clip(localizeAlert(a).title, 160))}</p>`)
      .join("");
  } catch { /* ignore */ }
}

function appCard(app) {
  const days = app.days_left;
  let due = "";
  if (days !== null && days !== undefined) {
    due = days < 0 ? `${Math.abs(days)} ${t("days.past")}` : days === 0 ? t("days.today") : `${days} ${t("days.left")}`;
  }
  const statusOptions = Object.entries(I18N.en)
    .filter(([k]) => k.startsWith("status."))
    .map(([k]) => k.slice(7))
    .map((s) => `<option value="${s}" ${s === app.status ? "selected" : ""}>${esc(t("status." + s))}</option>`)
    .join("");
  const events = (app.events || []).map((ev) =>
    `<div class="event-row"><span class="event-dot"></span><span class="event-status">${esc(t("status." + ev.status) || ev.status)}</span>
     <span class="muted small">${esc(fmtDate(ev.at))}${ev.note ? " · " + esc(clip(localizeServerNote(ev.note), 120)) : ""}</span></div>`).join("");
  const eventCount = (app.events || []).length;
  return `
    <div class="app-card" data-app="${app.id}">
      <div class="app-head">
        <h3>${esc(clip(app.form_name, 120))}</h3>
        <span class="status-pill ${esc(app.status)}">${esc(t("status." + app.status))}</span>
      </div>
      <div class="app-meta">
        ${app.office ? `<span>${esc(clip(app.office, 100))}</span>` : ""}
        ${app.reference_no ? `<span class="mono">${esc(app.reference_no)}</span>` : ""}
        ${app.target_date ? `<span>${esc(fmtDate(app.target_date))} · ${esc(due)}</span>` : ""}
      </div>
      <div class="app-controls">
        <label class="visually-hidden">${esc(t("track.statusLabel"))}</label>
        <select data-status-select="${app.id}" aria-label="${esc(t("track.statusLabel"))}">${statusOptions}</select>
        <button class="link-btn" type="button" data-app-note="${app.id}">${esc(t("track.addNote"))}</button>
        ${app.form_id ? `<button class="link-btn" type="button" data-pdf-form="${esc(app.form_id)}">${esc(t("btn.pdf"))}</button>` : ""}
        <button class="link-btn danger" type="button" data-app-del="${app.id}">${esc(t("btn.delete"))}</button>
      </div>
      <details class="app-events"><summary>${esc(tf("dash.paperwork.events", { n: eventCount }))}</summary>${events}</details>
    </div>`;
}

function applicationsUpdated() {
  if (!$("panel-track").hidden) refreshTracker();
  refreshAlertsBadge();
  window.dispatchEvent(new CustomEvent("samajh:applications-updated"));
}

$("app-new-btn").addEventListener("click", () => {
  $("app-form").hidden = !$("app-form").hidden;
});
$("app-cancel").addEventListener("click", () => { $("app-form").hidden = true; });

$("app-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.user) return;
  const generation = documentOwnerGeneration;
  const submit = e.currentTarget.querySelector('button[type="submit"]');
  if (submit.disabled) return;
  submit.disabled = true;
  try {
    await api("/api/applications", {
      method: "POST",
      body: {
        form_id: $("app-form-select").value,
        form_name: $("app-name").value.trim(),
        office: $("app-office").value.trim(),
        reference_no: $("app-ref").value.trim(),
        target_date: $("app-date").value || null,
        notes: $("app-notes").value.trim(),
        remind_days: Number($("app-remind").value) || 3,
      },
    });
    if (generation !== documentOwnerGeneration) return;
    $("app-form").hidden = true;
    $("app-name").value = "";
    $("app-office").value = "";
    $("app-ref").value = "";
    $("app-date").value = "";
    $("app-notes").value = "";
    toast(t("toast.saved"));
    applicationsUpdated();
  } catch (err) {
    if (generation === documentOwnerGeneration) toast(err.message);
  } finally {
    submit.disabled = false;
  }
});

$("app-list").addEventListener("change", async (e) => {
  const select = e.target.closest("[data-status-select]");
  if (!select || !state.user) return;
  const generation = documentOwnerGeneration;
  try {
    await api(`/api/applications/${select.dataset.statusSelect}`, {
      method: "PATCH",
      body: { status: select.value },
    });
    if (generation !== documentOwnerGeneration) return;
    toast(t("toast.saved"));
    applicationsUpdated();
  } catch (err) {
    if (generation === documentOwnerGeneration) toast(err.message);
  }
});

$("app-list").addEventListener("click", async (e) => {
  const noteBtn = e.target.closest("[data-app-note]");
  const delBtn = e.target.closest("[data-app-del]");
  if (!state.user) return;
  const generation = documentOwnerGeneration;
  try {
    if (noteBtn) {
      const note = window.prompt(t("track.notePrompt"));
      if (!note) return;
      const app = (await api(`/api/applications/${noteBtn.dataset.appNote}`));
      if (generation !== documentOwnerGeneration) return;
      await api(`/api/applications/${noteBtn.dataset.appNote}/events`, {
        method: "POST",
        body: { status: app.status, note },
      });
      if (generation === documentOwnerGeneration) applicationsUpdated();
    } else if (delBtn) {
      await api(`/api/applications/${delBtn.dataset.appDel}`, { method: "DELETE" });
      if (generation !== documentOwnerGeneration) return;
      toast(t("toast.deleted"));
      applicationsUpdated();
    }
  } catch (err) {
    if (generation === documentOwnerGeneration) toast(err.message);
  }
});

/* ============================== for you ============================== */

let foryouLoaded = false;

async function refreshForYou() {
  if (!state.user) return;
  const generation = documentOwnerGeneration;
  try {
    const role = $("role-select").value || state.user.role || "citizen";
    const data = await api(`/api/recommendations?role=${encodeURIComponent(role)}`);
    if (generation !== documentOwnerGeneration) return;
    $("foryou-list").innerHTML = (data.for_you || []).map(schemeCard).join("") ||
      `<p class="muted">${esc(t("dash.reco.empty"))}</p>`;
    const also = data.also_useful || [];
    $("foryou-also-title").hidden = !also.length;
    $("foryou-also").innerHTML = also.map(schemeCard).join("");
    foryouLoaded = true;
  } catch { /* ignore */ }
}

$("role-select").addEventListener("change", refreshForYou);

function schemeCard(s) {
  const block = (label, items) => (items && items.length)
    ? `<div class="scheme-block"><p class="section-label">${esc(label)}</p><ul class="plain-list">${items.map((x) => `<li>${esc(clip(x, 300))}</li>`).join("")}</ul></div>`
    : "";
  const where = typeof s.where_to_go === "object" && s.where_to_go ? s.where_to_go : {};
  const whereText = [where.office, where.note].filter(Boolean).join(" — ");
  const speakText = [s.name, s.summary, ...(s.benefits || [])].filter(Boolean).join(". ");
  return `
    <div class="scheme-card">
      <h3>${esc(s.name)}</h3>
      <p class="scheme-summary">${esc(clip(s.summary, 300))}</p>
      ${block(t("foryou.benefits"), s.benefits)}
      ${block(t("foryou.eligibility"), s.eligibility)}
      ${block(t("foryou.documents"), s.documents)}
      ${block(t("foryou.costs"), s.extra_costs)}
      ${whereText ? `<div class="scheme-block"><p class="section-label">${esc(t("foryou.where"))}</p><p>${esc(clip(whereText, 300))}</p></div>` : ""}
      ${block(t("foryou.forms"), s.form_names || [])}
      ${block(t("foryou.steps"), s.steps)}
      ${block(t("foryou.warnings"), s.warnings)}
      <div class="result-tools">
        ${speakButton(t("btn.read"), speakText)}
        <button class="link-btn" type="button" data-pdf-scheme="${esc(s.id)}">${esc(t("foryou.pdfLabel"))}</button>
        ${s.official_url ? `<a class="link-btn" href="${esc(s.official_url)}" target="_blank" rel="noopener noreferrer">${esc(t("foryou.official"))}</a>` : ""}
      </div>
    </div>`;
}

document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-pdf-scheme]");
  if (btn) downloadPdf(`/api/pdf/scheme/${encodeURIComponent(btn.dataset.pdfScheme)}?lang=${state.lang}`);
});

/* ============================== centres ============================== */

let centresLoaded = false;

let centreServices = null;

function populateServiceSelect() {
  const select = $("centre-service");
  if (!select) return;
  const current = select.value;
  select.innerHTML = "";
  const any = document.createElement("option");
  any.value = "";
  any.textContent = t("centres.any");
  select.appendChild(any);
  (centreServices || []).forEach((s) => {
    const opt = document.createElement("option");
    opt.value = s.id;
    opt.textContent = serviceLabel(s.id, s.name);
    select.appendChild(opt);
  });
  if (current) select.value = current;
}

async function loadCentres(force = false) {
  if (centresLoaded && !force) return;
  try {
    const data = await api("/api/centres");
    centreServices = data.services || [];
    populateServiceSelect();
    renderCentres(data.centres || []);
    centresLoaded = true;
  } catch { /* ignore */ }
}

$("centres-filters").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const service = $("centre-service").value;
    const area = $("centre-area").value.trim();
    const data = await api(`/api/centres?service=${encodeURIComponent(service)}&area=${encodeURIComponent(area)}`);
    renderCentres(data.centres || []);
  } catch (err) { toast(err.message); }
});

function renderCentres(centres) {
  state.lastCentres = centres;
  const holder = $("centre-list");
  if (!centres.length) {
    holder.innerHTML = `<p class="muted">${esc(t("centres.none"))}</p>`;
    return;
  }
  holder.innerHTML = centres.map((c) => {
    const maps = "https://www.google.com/maps/search/?api=1&query=" +
      encodeURIComponent(`${c.name} ${c.address} ${c.district} ${c.state}`);
    const services = (c.services || []).slice(0, 6).join(", ");
    return `
      <div class="centre-card">
        <p class="centre-type">${esc(clip(c.type, 60))}</p>
        <h3>${esc(clip(c.name, 120))}</h3>
        <p class="centre-address">${esc(clip(c.address, 200))}${c.district ? ", " + esc(c.district) : ""}${c.state ? ", " + esc(c.state) : ""}</p>
        ${c.hours ? `<p class="muted small">${esc(c.hours)}</p>` : ""}
        ${c.phone ? `<p class="muted small">${esc(c.phone)}</p>` : ""}
        ${services ? `<p class="muted small">${esc(t("centres.services"))}: ${esc(services)}</p>` : ""}
        <a class="link-btn" href="${esc(maps)}" target="_blank" rel="noopener noreferrer">${esc(t("centres.maps"))}</a>
      </div>`;
  }).join("");
}

/* ============================== shared front-end hooks ============================== */

// Small, read-only hooks used by the SARTHI dashboard module. They keep the
// existing single-page architecture and avoid duplicating API/auth helpers.
window.SAMAJH_API = api;
window.SAMAJH_T = t;
window.SAMAJH_ESC = esc;
window.SAMAJH_FMT_DATE = fmtDate;
window.SAMAJH_FMT_BYTES = fmtBytes;
window.SAMAJH_TOAST = toast;
window.SAMAJH_OPEN_AUTH = openAuth;
window.SAMAJH_OPEN_ACCOUNT = openAccountPanel;
window.SAMAJH_OPEN_ALERTS = () => { openOverlay("alerts-overlay"); refreshAlerts(); };
window.SAMAJH_REFRESH_ALERTS_BADGE = refreshAlertsBadge;
window.SAMAJH_GET_LANG = () => state.lang;
window.SAMAJH_LANGS = () => state.langs;
window.SAMAJH_ROLE_LABEL = roleLabel;
window.SAMAJH_GET_FORMS = getFormsDirectory;
window.SAMAJH_LOCALIZE_ALERT = localizeAlert;
window.SAMAJH_LOCALIZE_NOTE = localizeServerNote;
window.SAMAJH_SET_LANG = (code) => setAppLanguage(code);
window.SAMAJH_GET_COMFORT = () => ({ ...state.comfort });
window.SAMAJH_SET_COMFORT = (patch) => setComfort(patch || {});
window.SAMAJH_RESET_COMFORT = () => resetComfort();
window.SAMAJH_UPDATE_PROFILE = (payload) => updateProfile(payload || {});
window.SAMAJH_CHANGE_PASSWORD = (currentPassword, newPassword) => changePassword(currentPassword, newPassword);

/* ============================== boot ============================== */

async function boot() {
  initAuthSync();
  initLanguages();
  applyComfort();
  bindComfort();
  const startup = Promise.all([loadMe(), loadSuggestions(), loadPrivacyNote()]);
  try {
    const h = await api("/api/health");
    if (h && h.model) $("footer-model").textContent = tf("footer.modelDynamic", { model: h.model });
    if (h && h.retention_days) state.retentionDays = Number(h.retention_days) || 30;
  } catch { /* ignore */ }
  await startup;
  setInterval(() => {
    if (!document.hidden) refreshAlertsBadge();
  }, 60000);
  if (!ttsSupported()) {
    document.querySelectorAll(".speak-btn").forEach((b) => { b.hidden = true; });
  }
}

boot();
