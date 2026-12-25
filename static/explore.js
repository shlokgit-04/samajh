/* Public discovery from the existing scheme, form and centre directories. */
const page = document.getElementById("panel-explore");
const search = document.getElementById("explore-search");
const filters = document.getElementById("explore-filters");
const status = document.getElementById("explore-status");
const results = document.getElementById("explore-results");
const more = document.getElementById("explore-more");
const retry = document.getElementById("explore-retry");
const t = (key) => window.SAMAJH_T(key);
const esc = (value) => window.SAMAJH_ESC(value);
const pageSize = 6;

// Editorial groupings of known records. New or remotely managed records still
// appear under Schemes or Services and remain searchable by their own fields.
const schemeGroups = {
  education: ["nsp-scholarships", "vidya-lakshmi"],
  farming: ["pm-kisan-scheme", "pmfby-crop-insurance", "kcc-credit-card"],
  employment: ["eshram-benefits-scheme", "ups-pension"],
  business: ["udyam-registration", "pmegp", "pm-svanidhi"],
  welfare: ["cghs", "pmjay-empanelment", "pmjay-general", "ignoaps"],
};
const categories = ["all", ...Object.keys(schemeGroups), "schemes", "services", "centres"];
const sources = [
  { kind: "schemes", path: "/api/schemes" },
  { kind: "forms" },
  { kind: "centres", path: "/api/centres?limit=100" },
];
const directory = new Map();
const unavailable = new Set();
let request;
let category = "all";
let limit = pageSize;
let indexedRecords = [];

function normalize(value) {
  return String(value ?? "").normalize("NFKC").toLocaleLowerCase();
}

function indexDirectory() {
  indexedRecords = sources.flatMap(({ kind }) => (directory.get(kind) || []).map((record) => {
    const group = kind === "schemes"
      ? Object.keys(schemeGroups).find((key) => schemeGroups[key].includes(record.id)) || "schemes"
      : (kind === "forms" ? "services" : "centres");
    const index = normalize([
      record.name, record.summary, record.type, record.address, record.area, record.district, record.state,
      recordLocation(record), record.where_to_go?.note,
      ...(record.profiles || []).map((role) => window.SAMAJH_ROLE_LABEL(role)),
      ...(record.eligibility || []), ...(record.documents || []), ...(record.services || []),
      t("explore." + group), kind === "schemes" ? t("explore.schemes") : "",
    ].join(" "));
    return { record, kind, group, index };
  }));
}

function searchRecords() {
  const words = normalize(search.value).trim().split(/\s+/).filter(Boolean);
  return indexedRecords.filter(({ kind, group, index }) =>
    (category === "all" || category === group || category === kind) &&
    words.every((word) => index.includes(word)));
}

function recordLocation(record) {
  const location = record.where_to_go;
  return typeof location === "string" ? location : location?.office || "";
}

function listDetails(label, values) {
  if (!values?.length) return "";
  return `<details><summary>${esc(t(label))}</summary><ul>${values.map((value) => `<li>${esc(value)}</li>`).join("")}</ul></details>`;
}

function renderCard({ record, kind, group }, index) {
  const centre = kind === "centres";
  const verified = !centre && record.needs_verification === false;
  const address = [record.address, record.district, record.state].filter(Boolean).join(", ");
  const source = /^https?:\/\//i.test(record.official_url || "") ? record.official_url : "";
  const map = "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(`${record.name} ${address}`);
  const location = centre ? address : recordLocation(record);
  return `<article class="explore-card">
    <div class="explore-card-head">
      <span class="dash-kicker">${esc(t("explore." + group))}</span>
      <span class="explore-verify ${verified ? "is-checked" : ""}">${esc(t(verified ? "explore.checked" : "dash.reco.verify"))}</span>
    </div>
    <h2>${esc(record.name)}</h2>
    ${record.summary ? `<p>${esc(record.summary)}</p>` : ""}
    ${location ? `<p>${esc(location)}</p>` : ""}
    ${centre && record.hours ? `<p>${esc(record.hours)}</p>` : ""}
    <div class="explore-card-details">
      ${listDetails("explore.eligibility", record.eligibility)}
      ${listDetails("sheet.compulsory", record.documents)}
      ${listDetails("foryou.warnings", record.warnings)}
    </div>
    <div class="explore-card-actions">
      <button class="dash-link" type="button" data-explore-ask="${index}">${esc(t("explore.ask"))}</button>
      ${source ? `<a class="dash-link" href="${esc(source)}" target="_blank" rel="noopener noreferrer">${esc(t("foryou.official"))}</a>` : ""}
      ${centre ? `<a class="dash-link" href="${esc(map)}" target="_blank" rel="noopener noreferrer">${esc(t("dash.centres.maps"))}</a>` : ""}
    </div>
  </article>`;
}

let visible = [];

function render() {
  const matches = searchRecords();
  const valid = categories.filter((key) => key === "all" || key === category ||
    indexedRecords.some(({ kind, group }) => key === group || key === kind));
  if (filters.children.length !== valid.length ||
      valid.some((key, index) => filters.children[index]?.dataset.category !== key)) {
    filters.innerHTML = valid.map((key) =>
      `<button type="button" data-category="${key}">${esc(t("explore." + key))}</button>`).join("");
  }
  for (const button of filters.children) {
    button.textContent = t("explore." + button.dataset.category);
    button.setAttribute("aria-pressed", String(button.dataset.category === category));
  }
  visible = matches.slice(0, limit);
  results.innerHTML = visible.map(renderCard).join("");
  more.hidden = limit >= matches.length;
  retry.hidden = !unavailable.size || Boolean(request);
  const count = t("explore.results").replace("{n}", new Intl.NumberFormat(document.documentElement.lang).format(matches.length));
  status.textContent = request ? t("dash.loading")
    : unavailable.size ? (matches.length ? `${count} · ${t("explore.partial")}` : t("explore.partial"))
      : matches.length ? count : t("explore.empty");
}

function loadDirectory() {
  if (request) return;
  const wanted = sources.filter(({ kind }) => !directory.has(kind));
  if (!wanted.length) return;
  unavailable.clear();
  request = Promise.all(wanted.map(async ({ kind, path }) => {
    try {
      const data = kind === "forms" ? { forms: await window.SAMAJH_GET_FORMS() } : await window.SAMAJH_API(path);
      directory.set(kind, data[kind]);
      if (kind === "centres") window.dispatchEvent(new CustomEvent("samajh:directory-centres", { detail: { data } }));
    } catch (error) {
      unavailable.add(kind);
      if (kind === "centres") window.dispatchEvent(new CustomEvent("samajh:directory-centres", { detail: { error } }));
    }
  })).finally(() => {
    request = null;
    indexDirectory();
    render();
  });
  render();
}

search.addEventListener("input", () => {
  limit = pageSize;
  render();
});
filters.addEventListener("click", (event) => {
  const button = event.target.closest("[data-category]");
  if (!button) return;
  category = button.dataset.category;
  limit = pageSize;
  render();
});
more.addEventListener("click", () => {
  const first = visible.length;
  limit += pageSize;
  render();
  results.querySelector(`[data-explore-ask="${first}"]`)?.focus();
});
retry.addEventListener("click", loadDirectory);
results.addEventListener("click", (event) => {
  const button = event.target.closest("[data-explore-ask]");
  if (!button) return;
  const { record, kind } = visible[Number(button.dataset.exploreAsk)];
  const question = t("explore.prompt").replace("{name}", () => record.name);
  const location = kind === "centres" ? [record.address, record.district, record.state].filter(Boolean).join(", ")
    : recordLocation(record);
  const context = [question, location, record.official_url].filter(Boolean).join("\n");
  window.SAMAJH_DRAFT_SARTHI(context);
});
document.getElementById("panel-work").addEventListener("click", (event) => {
  const link = event.target.closest("[data-explore-category]");
  if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  category = link.dataset.exploreCategory;
  search.value = "";
  limit = pageSize;
  render();
});
window.addEventListener("samajh:directory-retry", loadDirectory);
window.addEventListener("samajh:i18n", () => {
  indexDirectory();
  if (!page.hidden) render();
});
window.addEventListener("samajh:destination", (event) => {
  if (event.detail.view !== "explore") return;
  loadDirectory();
  render();
});
