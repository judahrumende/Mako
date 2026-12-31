const endpoint = "/api/business-asset-research";
const form = document.querySelector("#ba-grant-form");
const sourceList = document.querySelector("#ba-sources");
const recordList = document.querySelector("#ba-records");
const role = document.querySelector("#ba-role");
const expiry = document.querySelector("#ba-expiry");
const independentRow = document.querySelector("#ba-independent-row");
const status = document.querySelector("#ba-status");
const error = document.querySelector("#ba-error");
const formError = document.querySelector("#ba-form-error");
const grantButton = document.querySelector("#ba-grant");
const pauseButton = document.querySelector("#ba-pause");
const dateTimeLocal = date => {
  const pad = value => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};
expiry.value = dateTimeLocal(new Date(Date.now() + 30 * 86_400_000));

let overview;
let saving = false;

function node(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined && value !== null) element.textContent = String(value);
  return element;
}

function safeUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function publicLink(value, label = value) {
  const url = safeUrl(value);
  if (!url) return node("span", "", label);
  const link = node("a", "ba-card-url", label);
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer nofollow";
  return link;
}

function sourceRole(value) { return value === "independent-evidence" ? "Independent public evidence" : "Public listing page"; }
function sourceState(value) {
  return ({ watching: "Watching within limits", scanning: "Scanning public page", unavailable: "Source unavailable", "uncertain-read": "Read needs resolution", revoked: "Source revoked", expired: "Expired", paused: "Paused" })[value] ?? "Status unavailable";
}
function recordState(value) {
  return ({ assessed: "Evidence assessed", excluded: "Excluded from comparison", "source-revoked": "Source revoked", unavailable: "Unavailable", "uncertain-read": "Read needs resolution", paused: "Paused", expired: "Expired" })[value] ?? "Status unavailable";
}
function localDate(value) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "Unknown date";
}
function money(amount, currency) {
  if (amount === null || amount === undefined || !currency) return "Amount unavailable";
  const value = Number(amount);
  if (!Number.isFinite(value)) return `${amount} ${currency}`;
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency, maximumFractionDigits: 2 }).format(value); }
  catch { return `${amount} ${currency}`; }
}
function appendClaims(parent, title, values) {
  if (!Array.isArray(values) || !values.length) return;
  const section = node("section", "ba-card-section");
  section.append(node("h3", "", title));
  const list = node("ul", "ba-card-list");
  for (const item of values.slice(0, title.startsWith("Seasonality") ? 24 : 12)) {
    if (!item || typeof item !== "object") continue;
    const details = [item.amount !== undefined ? money(item.amount, item.currency ?? "AUD") : null,
      item.periodStart && item.periodEnd ? `${item.periodStart} to ${item.periodEnd}` : item.period,
      item.claim].filter(Boolean).join(" · ");
    if (details) list.append(node("li", "", details));
  }
  if (list.childElementCount) { section.append(list); parent.append(section); }
}

function evidenceCard(parent, record) {
  const rows = Array.isArray(record.evidence) ? record.evidence : [];
  if (!rows.length) {
    const section = node("section", "ba-card-section");
    section.append(node("h3", "", "Independent evidence"));
    section.append(node("p", "ba-card-description", "Seller authority, trailing-year net earnings, material liabilities, rights and transfer costs are not independently evidenced by a current granted source."));
    parent.append(section);
    return;
  }
  const section = node("section", "ba-card-section");
  section.append(node("h3", "", "Independent evidence and operating limits"));
  for (const row of rows) {
    const evidence = row.data?.evidence && typeof row.data.evidence === "object" ? row.data.evidence : {};
    const details = node("ul", "ba-card-list");
    details.append(node("li", "", `Seller authority: ${evidence.sellerAuthorityStatus === "verified" ? "verified in the granted independent public evidence" : "unverified"}`));
    details.append(node("li", "", `Trailing-year financials: ${record.data?.assessment?.financials ?? "not independently verified"}`));
    if (record.data?.assessment?.financials === "verified trailing-12-month AUD net owner earnings" && Array.isArray(evidence.verifiedNetOwnerEarningsHistory)) {
      for (const item of evidence.verifiedNetOwnerEarningsHistory.slice(0, 1)) {
        if (!item || typeof item !== "object") continue;
        const period = item.periodStart && item.periodEnd ? ` · ${item.periodStart} to ${item.periodEnd}` : "";
        details.append(node("li", "", `Verified net owner earnings: ${money(item.amount, item.currency)}${period}`));
      }
    } else details.append(node("li", "", "Independent net owner earnings were incomplete or outside the trailing-year window; they are not used for a ceiling."));
    const liabilities = evidence.liabilities;
    details.append(node("li", "", liabilities?.status === "known" && liabilities.amount !== null
      ? `Known liabilities: ${money(liabilities.amount, liabilities.currency)}` : "Material liabilities: unknown; no zero amount is assumed."));
    const transfer = evidence.transferCosts;
    details.append(node("li", "", transfer?.status === "known" && transfer.amount !== null
      ? `Transfer costs: ${money(transfer.amount, transfer.currency)}` : "Transfer costs: unknown."));
    const risks = evidence.materialRisks && typeof evidence.materialRisks === "object" ? evidence.materialRisks : {};
    const riskLabels = {
      requiresStaff: "Staff required", debt: "Debt", physicalInventory: "Physical inventory", regulated: "Regulated activity",
      materialContracts: "Material contracts", materialObligations: "Other material obligations",
      customerDataTransfer: "Customer data transfer", permissionTransfer: "Customer permission transfer",
    };
    for (const [key, label] of Object.entries(riskLabels)) {
      details.append(node("li", "", `${label}: ${typeof risks[key] === "boolean" ? risks[key] ? "identified" : "not identified in this evidence" : "unknown"}`));
    }
    details.append(node("li", "", `Licence transfer: ${typeof evidence.licenceTransferable === "boolean" ? evidence.licenceTransferable ? "stated transferable" : "not transferable" : "unknown"}`));
    details.append(node("li", "", `Contracts transfer: ${typeof evidence.contractsTransferable === "boolean" ? evidence.contractsTransferable ? "stated transferable" : "not transferable" : "unknown"}`));
    details.append(node("li", "", `Maintenance: ${typeof evidence.maintenanceHoursPerWeek === "number" ? `${evidence.maintenanceHoursPerWeek} hours per week` : "unknown"}`));
    details.append(node("li", "", `Dependencies: ${Array.isArray(evidence.dependencies) ? evidence.dependencies.join(", ") || "None listed" : "unknown"}`));
    details.append(node("li", "", `Runbook: ${typeof evidence.runbookAvailable === "boolean" ? evidence.runbookAvailable ? "stated available" : "not stated" : "unknown"}`));
    details.append(node("li", "", `Support expectations: ${evidence.supportExpectations || "unknown"}`));
    section.append(details);
    const source = overview.sources.find(candidate => candidate.id === row.sourceId);
    if (source) {
      const link = publicLink(source.url, `${source.domain} · captured ${localDate(row.capturedAt)} · expires ${localDate(row.expiresAt)}`);
      link.className = "ba-evidence-source";
      section.append(link);
    }
  }
  parent.append(section);
}

function sourceCard(source) {
  const article = node("article", "ba-source");
  const head = node("div", "ba-source-head");
  const copy = node("div", "");
  copy.append(node("p", "ba-source-role", sourceRole(source.role)), node("p", "ba-source-domain", source.domain));
  const badge = node("span", "ba-source-state", sourceState(source.state));
  badge.dataset.state = source.state;
  head.append(copy, badge);
  article.append(head);
  article.append(publicLink(source.url));
  const meta = node("p", "ba-source-meta");
  meta.append(node("span", "", `Expires ${localDate(source.expiresAt)}`));
  meta.append(node("span", "", `Observed ${source.lastSuccessAt ? localDate(source.lastSuccessAt) : "not yet"}`));
  meta.append(node("span", "", `Source spend cap ${money((source.spendCapAudCents ?? 0) / 100, "AUD")}`));
  article.append(meta);
  if (source.lastErrorCode) article.append(node("p", "ba-card-reason", `Latest read status: ${source.lastErrorCode.replaceAll("_", " ")}. This source remains isolated.`));
  if (source.state !== "revoked") {
    const revoke = node("button", "ba-source-revoke", "Revoke source");
    revoke.type = "button";
    revoke.dataset.sourceId = source.id;
    revoke.dataset.sourceRevision = String(source.revision);
    revoke.disabled = saving;
    revoke.addEventListener("click", () => revokeSource(source));
    article.append(revoke);
  }
  return article;
}

function recordCard(record) {
  const article = node("article", "ba-record-card");
  const data = record.data && typeof record.data === "object" ? record.data : {};
  const facts = data.facts && typeof data.facts === "object" ? data.facts : {};
  const head = node("div", "ba-card-head");
  const heading = node("div", "");
  heading.append(node("h3", "ba-card-title", data.title || "Untitled public listing"));
  const price = data.askingPrice;
  if (price && typeof price === "object") heading.append(node("p", "ba-card-price", `Asking price · ${money(price.amount, price.currency)}`));
  head.append(heading);
  const badge = node("span", "ba-record-state", recordState(record.state));
  badge.dataset.state = record.state;
  head.append(badge);
  article.append(head, publicLink(record.canonicalUrl, "Open the public listing"));
  if (record.sellerIdentity) article.append(node("p", "ba-card-seller", `Public seller identity · ${record.sellerIdentity}`));
  article.append(node("p", "ba-card-reason", record.reason));
  if (data.description) article.append(node("p", "ba-card-description", data.description));
  const ceiling = data.screeningCeiling;
  if (record.state === "assessed" && ceiling?.status === "available") {
    const section = node("section", "ba-card-section");
    section.append(node("h3", "", "Indicative screening ceiling"));
    section.append(node("p", "ba-card-price", money(Number(ceiling.amountAudCents) / 100, "AUD")));
    section.append(node("p", "ba-card-description", "Internal comparison only. This is not authority to contact, bid, reserve, sign, pay or purchase."));
    article.append(section);
  }
  appendClaims(article, "Seller stated revenue · not verified profit", facts.revenueHistory);
  appendClaims(article, "Seller stated profit · not verified", facts.statedProfitHistory);
  appendClaims(article, "Traffic claims · not independently verified", facts.trafficClaims);
  appendClaims(article, "Seasonality claims · up to 24 months", facts.seasonality);
  appendClaims(article, "Transfer terms and stated risks", [...(facts.transferTerms ?? []), ...(facts.transferRisks ?? [])]);
  evidenceCard(article, record);
  if (data.confidenceByCategory && typeof data.confidenceByCategory === "object") {
    const section = node("section", "ba-card-section");
    section.append(node("h3", "", "Evidence quality"));
    const list = node("ul", "ba-card-list");
    for (const [category, confidence] of Object.entries(data.confidenceByCategory)) list.append(node("li", "", `${category}: ${confidence}`));
    section.append(list);
    article.append(section);
  }
  const meta = node("p", "ba-card-meta");
  meta.append(node("span", "", `Observed ${localDate(record.capturedAt)}`));
  meta.append(node("span", "", `Expires ${localDate(record.expiresAt)}`));
  article.append(meta);
  return article;
}

function render(data) {
  overview = data;
  error.hidden = true;
  pauseButton.disabled = saving;
  pauseButton.textContent = data.paused ? "Resume research" : "Pause research";
  const stateMessage = data.paused ? "Paused. Saved source grants remain visible; no new page reads will start." : data.sources.some(source => source.state === "scanning")
    ? "Scanning an exact public page. The result will be stored only if the source grant and pause state remain current."
    : data.enabled ? "Enabled only for the exact public sources listed below. Each source is read within its saved expiry and rate limits."
    : "Off. Research starts only after you grant an exact public source.";
  status.textContent = data.fixture ? `Fixture workspace · records and source responses are isolated test data, not live research. ${stateMessage}` : stateMessage;
  document.querySelector("#ba-domain-count").textContent = `${data.capacity.domains} of ${data.capacity.domainLimit} domains · ${data.capacity.retainedRecords} of ${data.capacity.retainedLimit} records · ${data.capacity.retainedEvidence} of ${data.capacity.evidenceLimit} evidence items`;
  sourceList.replaceChildren(...(data.sources.length ? data.sources.map(sourceCard) : [node("p", "ba-empty", "No public sources are granted. Nothing is being scanned.")]));
  recordList.replaceChildren(...(data.records.length ? data.records.map(recordCard) : [node("p", "ba-empty", data.enabled
    ? "No listing observations are stored yet. New records appear only after an allowed source read succeeds."
    : "No records are stored. Research stays off until an exact public source is granted.")]));
  updateForm();
}

function updateForm() {
  if (!form || !grantButton) return;
  independentRow.hidden = role.value !== "independent-evidence";
  const url = document.querySelector("#ba-url");
  const expiryValue = new Date(expiry.value).getTime();
  const checked = ["#ba-read-only", "#ba-no-contact", "#ba-no-purchase"].every(selector => document.querySelector(selector).checked);
  const independentOkay = role.value !== "independent-evidence" || document.querySelector("#ba-independent").checked;
  const hasRoom = !overview || overview.capacity.domains < overview.capacity.domainLimit || overview.sources.some(source => source.url === url.value.trim());
  grantButton.disabled = saving || !url.value.trim() || !Number.isFinite(expiryValue) || expiryValue <= Date.now() || !checked || !independentOkay || !hasRoom;
}

async function request(body) {
  const response = await fetch(endpoint, { method: body ? "POST" : "GET", headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined, credentials: "same-origin", cache: "no-store" });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : "The saved research state could not be confirmed.");
  return result;
}

async function refresh() {
  try { render(await request()); }
  catch (problem) {
    error.hidden = false;
    error.textContent = problem instanceof Error ? problem.message : "Saved research state is unavailable.";
    status.textContent = "Saved research state is unavailable. No status is inferred.";
    pauseButton.disabled = true;
    grantButton.disabled = true;
  }
}

async function revokeSource(source) {
  if (saving) return;
  saving = true;
  try { await request({ action: "revoke", id: source.id, revision: source.revision }); }
  catch (problem) {
    formError.hidden = false;
    formError.textContent = problem instanceof Error ? problem.message : "Could not confirm source revocation.";
  } finally { saving = false; await refresh(); }
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  formError.hidden = true;
  if (saving || !form.reportValidity()) return;
  const parsed = safeUrl(document.querySelector("#ba-url").value.trim());
  const expiresAt = new Date(expiry.value).getTime();
  const capValue = document.querySelector("#ba-cap").value.trim();
  const cap = capValue ? Math.round(Number(capValue) * 100) : null;
  if (!parsed || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() || capValue && (!Number.isFinite(Number(capValue)) || cap < 0)) {
    formError.hidden = false;
    formError.textContent = "Enter one exact public HTTPS page, a future expiry and a non-negative AUD comparison cap.";
    return;
  }
  const existing = overview?.sources.find(source => source.url === parsed);
  saving = true;
  grantButton.disabled = true;
  try {
    await request({ action: "grant", url: parsed, role: role.value, expiresAt, comparisonCapAudCents: cap,
      expectedRevision: existing?.revision,
      confirmReadOnly: document.querySelector("#ba-read-only").checked,
      confirmNoSellerContact: document.querySelector("#ba-no-contact").checked,
      confirmNoPurchaseAuthority: document.querySelector("#ba-no-purchase").checked,
      confirmIndependent: document.querySelector("#ba-independent").checked });
    form.reset();
    independentRow.hidden = role.value !== "independent-evidence";
    expiry.value = dateTimeLocal(new Date(Date.now() + 30 * 86_400_000));
  } catch (problem) {
    formError.hidden = false;
    formError.textContent = problem instanceof Error ? problem.message : "Could not confirm this source grant.";
  } finally { saving = false; await refresh(); }
});

pauseButton.addEventListener("click", async () => {
  if (saving || !overview) return;
  saving = true;
  pauseButton.disabled = true;
  try { await request({ action: "pause", paused: !overview.paused, expectedRevision: overview.revision }); }
  catch (problem) {
    error.hidden = false;
    error.textContent = problem instanceof Error ? problem.message : "Could not confirm research control state.";
  } finally { saving = false; await refresh(); }
});

role.addEventListener("change", () => {
  independentRow.hidden = role.value !== "independent-evidence";
  updateForm();
});
form.addEventListener("input", updateForm);
form.addEventListener("change", updateForm);
refresh();
