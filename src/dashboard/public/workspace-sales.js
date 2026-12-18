import { aud, el, get, link, localTime, primary, supplierUploads } from "./workspace-ui.js";
import { downloadJob, reportFormats } from "./job-export.js";
import { action as button, allocation, card, disclosure, field as inputField, grow, meta, metric, notice, row as inline, status } from "./workspace-library.js";
import { braveConnectionPanel, gmailConnectionPanel, gmailReturnNotice, gmailStatusLabel } from "./workspace-connectors.js";

const $ = id => document.getElementById(id);
const stylesheet = el("link");
stylesheet.rel = "stylesheet";
stylesheet.href = "/work.css";
document.head.append(stylesheet);

const demandSection = el("div", "ws-stack-small");
demandSection.id = "sales-demand";
$("sales-pipeline").after(demandSection, $("sales-connections"));

let busy = false;
let salesOffset = 0;
let gmailNotice = gmailReturnNotice();
let sharedPanels;
const connectorRevision = { brave: 0, gmail: 0 };
addEventListener("pagehide", () => {
  for (const input of document.querySelectorAll("[data-connector-secret]")) input.value = "";
});
const post = body => get("/api/sales", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  signal: AbortSignal.timeout(120000),
});

function field(label, name, options = {}) {
  if (options.type === "checkbox") return el("label", "payment-check",
    Object.assign(el("input"), { type: "checkbox", name, required: options.required !== false, checked: options.checked ?? false,
      value: options.value ?? "", autocomplete: "off" }), label);
  const wrapper = inputField(label, { type: options.multiline ? "textarea" : options.type, value: options.value ?? "" });
  const control = wrapper.querySelector("input, textarea");
  control.name = name;
  control.required = options.required !== false;
  control.autocomplete = "off";
  if (options.max) control.maxLength = options.max;
  if (options.type === "datetime-local") control.step = "any";
  if (options.type === "file") control.accept = ".csv,text/csv";
  return wrapper;
}

function form(label, children, action, refresh) {
  const node = el("form", "ws-stack-small", ...children);
  const submit = el("button", primary, label);
  submit.type = "submit";
  node.append(submit);
  node.addEventListener("submit", event => {
    event.preventDefault();
    const values = new FormData(node);
    void perform(submit, () => action(values), refresh && (control => refresh(control, values)));
  });
  return node;
}

function fieldGroup(title, ...children) {
  return el("fieldset", "sales-field-group ws-stack-small", el("legend", "", title), ...children);
}

async function perform(control, action, refresh) {
  if (busy) return;
  busy = true;
  if (refresh) {
    control.focus({ preventScroll: true });
    control.setAttribute("aria-disabled", "true");
  } else control.disabled = true;
  $("sales-status").textContent = "Working…";
  try {
    const result = await action();
    if (refresh) await refresh(control, result);
    else await load();
    $("sales-status").textContent = "Saved.";
  } catch (error) {
    if (error.message.startsWith("A newer buyer reply arrived.")) await load();
    $("sales-status").textContent = error.message;
    const revision = { ...connectorRevision };
    await get("/api/connectors").then(connections => updateSharedConnections(connections, revision)).catch(() => {});
  } finally {
    if (refresh) control.removeAttribute("aria-disabled");
    else control.disabled = false;
    busy = false;
  }
}

function action(label, payload, style = "quiet") {
  return button(label, event => perform(event.currentTarget, () => post(payload)), style);
}

function external(label, url) {
  const anchor = link(label, url);
  anchor.target = "_blank";
  anchor.rel = "noopener noreferrer";
  return anchor;
}

function reveal(label, target) {
  return button(label, () => {
    const node = $(target);
    if (!node) return;
    for (let ancestor = node; ancestor; ancestor = ancestor.parentElement) {
      if (ancestor.tagName === "DETAILS") ancestor.open = true;
    }
    const focus = node.querySelector("summary, h2, h3") ?? node;
    if (focus.tagName !== "SUMMARY") focus.tabIndex = -1;
    focus.focus();
    focus.scrollIntoView({ block: "nearest" });
  }, "primary");
}

function updateSharedConnections(connections, revision) {
  if (!sharedPanels) return;
  if (revision.brave === connectorRevision.brave) sharedPanels.brave.updateConnection(connections.brave);
  if (revision.gmail === connectorRevision.gmail) {
    sharedPanels.gmail.updateConnection(connections.gmail);
    sharedPanels.mailSummary.textContent = `Gmail · ${gmailStatusLabel(connections.gmail.state)}`;
  }
}

function connectionPanels(state, revision) {
  const business = state.business;
  const demand = state.search.demandTest;
  const usd = mills => `US$${(mills / 1000).toFixed(mills % 10 ? 3 : 2)}`;
  const managed = card(
    inline(grow(el("h2", "", "Business tools")), business.connected ? status("Connected", "success") : status("Not connected")),
    el("p", "", "One MCP connection for your entire workspace. Chief of Staff can research businesses and manage approved customer conversations through a dedicated inbox."),
    !business.connected ? el("div", "ws-stack-small",
      el("p", "ws-meta", "Connect a Composio project with Instant Tools enabled. You won't need a Brave Search key, Gmail account or Google Cloud project."),
      external("Open Composio", "https://dashboard.composio.dev/"),
      form("Connect business tools", [
        field("Composio project API key", "key", { type: "password", max: 512 }),
      ], values => post({ action: "connect-business", key: values.get("key") }))) : null,
    business.connected ? el("div", "ws-stack-small",
      el("p", "ws-meta", `Published rates: ${usd(business.costs.inbox)} per month for one inbox, ${usd(business.costs.search)} per search and ${usd(business.costs.send)} per email. Provider billing is separate from inference. The allowance below does not automatically renew.`),
      allocation(business.allowanceMills, [["Reserved at published rates", business.reservedMills]], "approved", usd),
      meta("Check actual charges in Composio."),
      el("p", "ws-meta", `${usd(business.reportedMills)} reported by the provider. ${business.unreportedCalls} completed paid calls did not include a charge.`),
      disclosure("Reconnect project",
        form("Reconnect business tools", [field("Composio project API key", "key", { type: "password", max: 512 })],
          values => post({ action: "connect-business", key: values.get("key") }))),
      (() => {
        const settings = disclosure("Market and spending allowance",
          form("Save business tool allowance", [
            field("Target market or region", "market", { value: business.market, max: 80 }),
            field("Total approved business tool allowance (USD)", "allowance", { value: (business.allowanceMills / 1000).toFixed(2), max: 6 }),
            field("Enable one public search per UTC day", "enabled", { type: "checkbox", checked: business.enabled, required: false }),
            field("I approve the allowance and published tool rates.", "approved", { type: "checkbox", required: false }),
          ], values => post({ action: "configure-business", market: values.get("market"), allowance: values.get("allowance"),
            enabled: values.has("enabled"), approved: values.has("approved") })));
        settings.open = !business.allowanceMills;
        return settings;
      })(),
      state.search.last ? el("p", "ws-meta", `${state.search.last.day} · ${state.search.last.message} ${state.search.last.found} new sources.`) : null,
        business.enabled && demand && !demand.blocker ? action("Research market now", { action: "discover" }) : null,
      el("div", "sales-message ws-stack-small",
        el("h3", "", "Dedicated business inbox"),
        business.email ? el("p", "", business.email) : el("p", "ws-meta", "Create one address for customer-initiated enquiries and approved correspondence."),
        business.expiresAt ? el("p", "ws-meta", `${business.mailboxActive ? "Active until" : "Expired or disconnected ·"} ${localTime(business.expiresAt)}. Renewal requires approval.`) : null,
        business.mailboxPending || business.pending?.operation === "Renew inbox"
          ? action("Check inbox request", { action: "recover-business-inbox" })
          : form(business.email ? "Renew inbox for US$2" : "Create inbox for US$2", [
            field("I approve the one-month inbox charge.", "approved", { type: "checkbox" }),
          ], values => post({ action: business.email ? "renew-business-inbox" : "provision-business-inbox", approved: values.has("approved") })),
        business.pollError ? el("p", "ws-meta", "The latest inbox check failed. Check your connection and try again.") : null,
        business.mailboxActive ? action("Check enquiries and replies", { action: "check-replies" }) : null),
      business.pending ? el("div", "sales-message ws-stack-small",
        el("strong", "", "Business tool operation needs review"),
        el("p", "ws-meta", `${business.pending.operation}. The reserved cost remains allocated. Check your Composio usage before approving further spending.`),
        business.mailboxPending || business.pending.operation === "Renew inbox" ? null : form("Acknowledge reserved cost", [
          field("I checked the provider's usage records.", "approved", { type: "checkbox" }),
        ], values => post({ action: "acknowledge-business-cost", approved: values.has("approved") }))) : null) : null);
  const search = state.search;
  const previousDiscovery = $("legacy-sales-connections")?.querySelector("[data-brave-discovery]");
  const searchSection = disclosure(`Business discovery · ${search.enabled && !business.connected ? "Enabled" : "Not enabled"}`,
    el("p", "ws-meta", "Find public company websites with one Brave Search request per UTC day. Search results are potential leads, not consent or confirmed sales. Brave billing is separate; set a usage limit in your account."),
    form("Save discovery settings", [
      field("Target market or region", "market", { value: search.market, max: 80 }),
      field("Enable automatic daily discovery", "enabled", { type: "checkbox", checked: search.enabled, required: false }),
    ], values => post({ action: "save-search", market: values.get("market"), enabled: values.has("enabled") })),
    search.last ? el("p", "ws-meta", `${search.last.day} · ${search.last.message} ${search.last.found} new sources.`) : null,
      search.enabled && demand && !demand.blocker ? action("Research market now", { action: "discover" }, "primary") : null);
  searchSection.open = previousDiscovery?.open ?? !state.brave.configured;
  searchSection.dataset.braveDiscovery = "";
  const container = $("sales-connections");
  if (!sharedPanels) {
    const brave = braveConnectionPanel(state.brave, () => { connectorRevision.brave++; });
    brave.id = "brave-connection";
    const mailSummary = el("summary", "", `Gmail · ${gmailStatusLabel(state.gmailConnection.state)}`);
    const gmail = gmailConnectionPanel(state.gmailConnection, { destination: "sales", notice: gmailNotice,
      onUpdate: connection => {
        connectorRevision.gmail++;
        mailSummary.textContent = `Gmail · ${gmailStatusLabel(connection.state)}`;
      } });
    const replies = action("Check replies now", { action: "check-replies" });
    const mail = el("details", "ws-panel", mailSummary, gmail, replies);
    gmailNotice = "";
    mail.id = "gmail-connection";
    mail.open = location.hash === "#gmail-connection" || !state.gmail.connected && search.configured;
    const legacy = disclosure("Existing Brave and Gmail connections",
      el("p", "ws-meta", "Manage the fleet's shared Brave Search connection separately from sales discovery. Existing Gmail mailboxes remain available for their sales conversations."),
      brave, business.connected ? null : searchSection, mail);
    legacy.id = "legacy-sales-connections";
    legacy.open = ["#brave-connection", "#gmail-connection"].includes(location.hash) || state.brave.configured || state.gmail.connected;
    container.replaceChildren(el("h2", "", "Tools and connections"), managed, legacy);
    container.className = "ws-stack-small";
    sharedPanels = { brave, gmail, mail, mailSummary, replies, managed, searchConfigured: search.configured };
  } else {
    sharedPanels.managed.replaceWith(managed);
    sharedPanels.managed = managed;
    if (business.connected) previousDiscovery?.remove();
    else if (previousDiscovery) previousDiscovery.replaceWith(searchSection);
    else sharedPanels.mail.before(searchSection);
    if (!state.gmail.connected && search.configured && !sharedPanels.searchConfigured) sharedPanels.mail.open = true;
    sharedPanels.searchConfigured = search.configured;
    updateSharedConnections({ brave: state.brave, gmail: state.gmailConnection }, revision);
  }
  sharedPanels.replies.hidden = !state.gmail.connected;
}

function demandPanel(state) {
  const test = state.experiments[0];
  const comparison = disclosure("Compare the three candidate offers",
    ...state.experimentComparison.map(candidate => el("div", "ws-stack-small",
      el("strong", "", `${candidate.name} · ${candidate.decision === "selected" ? "Selected candidate" : "Not selected"}`),
      el("p", "", `Buyer: ${candidate.buyer}`),
      el("p", "", candidate.rationale),
      el("div", "ws-inline", ...candidate.evidence.map(source => link(source.label, source.url))))));
  comparison.open = true;
  const channel = el("select");
  channel.name = "channel";
  for (const [value, label] of [
    ["introductions", "Introductions"], ["partners", "Partners"], ["buyer-requests", "Buyer requests"], ["inbound", "Inbound enquiries"],
  ]) channel.append(new Option(label, value));
  const start = form(test ? "Approve changed test" : "Start demand test", [
    field("Hypothesis", "hypothesis", { max: 500 }),
    field("Market", "market", { value: state.search.market, max: 80 }),
    el("label", "ws-stack-small", "Acquisition channel", channel),
    (() => {
      const offer = el("select");
      offer.name = "offerVersion";
      for (const [version, terms] of Object.entries(state.auditOfferVersions)) {
        offer.append(new Option(`${aud(terms.amountCents)} · Up to ${terms.rowLimit} rows`, version));
      }
      return el("label", "ws-stack-small", "Audit scope", offer);
    })(),
    field("Owner time limit (minutes)", "timeLimitMinutes", { type: "number", value: "360" }),
    field("Maximum business tool loss (AUD)", "lossLimitAud", { value: "10.00" }),
    el("p", "ws-meta", `Current total business tool allowance: US$${(state.business.allowanceMills / 1000).toFixed(2)}. This test keeps that ceiling.`),
    ...(state.business.connected && state.business.allowanceMills > state.business.reservedMills ? [
      field("Conservative AUD cents per USD 1", "usdRateCents", { type: "number", required: false }),
      field("Dated exchange-rate evidence", "fxEvidence", { required: false, max: 500 }),
      field("Run this test without new paid business tool calls.", "freeOnly", { type: "checkbox", required: false }),
    ] : []),
    field("I approve this 14-day test and the existing spending allowance.", "approved", { type: "checkbox" }),
  ], values => post({ action: "restart-demand-test", ...Object.fromEntries(values), approved: values.has("approved"), freeOnly: values.has("freeOnly") }));
  const panel = card(
    el("div", "ws-section-head", el("h3", "", "First customers"), el("strong", "", `${state.customers} / 10`)),
    comparison,
    test ? el("p", "", `${test.hypothesis} · ${aud(state.auditOfferVersions[test.offerVersion].amountCents)}`) : el("p", "", "No active demand test. Choose a reachable buyer and an offer."),
    el("p", "ws-meta", "Reachable buyer denominator: unknown. Counts below are raw unique organizations by stage; no conversion rate is inferred."),
    test ? el("div", "sales-counts",
      ...[[test.conversations, "Recorded conversations"], [test.offers, "Sent quotes"], [test.accepted, "Accepted quotes"], [test.paidCustomers, "Paid and accepted"]]
        .map(([value, label]) => metric(String(value), label))) : null,
    test ? el("p", "ws-meta", `${test.minutes} of ${test.timeLimitMinutes} owner minutes · ${test.channel}`) : null,
    test ? el("p", "ws-meta", `Business-tool ceiling: US$${(test.businessCeilingMills / 1000).toFixed(2)} · loss cap: AUD $${(test.lossLimitCents / 100).toFixed(2)} · owner time: ${test.minutes} / ${test.timeLimitMinutes} minutes`) : null,
    test ? el("p", "ws-meta", `Deadline: ${new Date(test.deadlineAt).toISOString()} · no automatic renewal`) : null,
    test ? el("p", "ws-meta", `${test.pending} pending quotes · ${test.expired} expired`) : null,
    test?.blocker ? el("p", "", test.blocker) : null);
  if (!test || test.blocker) panel.append(start);
  else panel.append(disclosure("Test details",
    form("Record owner time", [
      field("Minutes spent", "minutes", { type: "number" }),
      field("What you worked on", "evidence", { max: 1200 }),
    ], values => post({ action: "record-demand-time", ...Object.fromEntries(values), requestId: crypto.randomUUID(), approved: true })),
    form("Record public evidence", [
      field("Source URL", "sourceUrl", { type: "url" }),
      (() => {
        const type = el("select");
        type.name = "researchType";
        type.append(new Option("Market fact", "market"), new Option("Competitor", "competitor"), new Option("Partner", "partner"));
        return el("label", "ws-stack-small", "Research type", type);
      })(),
      field("What the source establishes", "evidence", { multiline: true, max: 1200 }),
    ], values => post({ action: "record-demand-evidence", kind: "research", ...Object.fromEntries(values), approved: true })),
    form("Record buyer request", [
      field("Original request URL", "sourceUrl", { type: "url" }),
      field("Requested work and buyer evidence", "evidence", { multiline: true, max: 1200 }),
      field("Permitted response route", "responseRoute", { max: 300 }),
      field("Stated budget (include currency)", "budget", { required: false, max: 80 }),
      field("Buyer deadline", "deadline", { type: "date", required: false }),
      (() => {
        const fit = el("select");
        fit.name = "fit";
        fit.append(new Option("Needs review", "unknown"), new Option("Supported scope", "supported"), new Option("Out of scope", "unsupported"));
        return el("label", "ws-stack-small", "Capability", fit);
      })(),
      field("I checked the buyer's request and its permitted response route.", "approved", { type: "checkbox" }),
    ], values => post({ action: "record-demand-evidence", kind: "buyer-request", ...Object.fromEntries(values), approved: values.has("approved") })),
    form("Close test", [field("Reason", "evidence", { max: 600 })],
      values => post({ action: "close-demand-test", evidence: values.get("evidence"), approved: true }))));
  if (test?.observations.length) panel.append(disclosure("Evidence",
    ...test.observations.map(row => {
      const details = row.details ? JSON.parse(row.details) : null;
      return el("div", "ws-stack-small", el("strong", "", row.kind),
        el("p", "", row.evidence), row.sourceUrl ? external("Source", row.sourceUrl) : null,
        details ? el("p", "ws-meta", row.kind === "research" ? `${details.type} · ${details.verified ? "Source checked" : "Public search result · needs review"}` :
          [details.fit, details.budget ?? "Budget unknown", details.deadline ?? "Deadline unknown", details.responseRoute].join(" · ")) : null);
    })));
  if (state.experiments.length > 1) panel.append(disclosure("Previous tests",
    ...state.experiments.slice(1).map(row => el("p", "", `${row.hypothesis} · ${row.offers} quotes · ${row.paidCustomers} paid and accepted · ${row.blocker}`))));
  const packet = el("pre", "sales-message-text");
  const prepare = button("Prepare offer and sample", async event => {
    const control = event.currentTarget;
    control.disabled = true;
    try {
      const sample = await get("/api/work/sample");
      const offer = state.auditOfferVersions[test?.offerVersion ?? "standard"];
      const values = sample.changes.map(item => `${item.sku}: ${item.beforeCents === null ? "Added" : (item.beforeCents / 100).toFixed(2)} → ${item.afterCents === null ? "Missing" : (item.afterCents / 100).toFixed(2)}`);
      packet.textContent = [
        "Supplier price-change review", `Fixed price: AUD $${offer.amountAud}`,
        `Two matching supplier exports, up to ${offer.rowLimit} rows each. Confirm AUD or USD and matching units before work.`,
        "We provide a verified report of changed, added and missing items. Agree the delivery date and correction terms before payment.",
        "Synthetic example (USD unit prices):", ...values,
        ...(state.business.email && state.business.mailboxActive ? [`Request a quote: ${state.business.email}`] : ["Reply through the agreed introduction or buyer-request channel."]),
      ].join("\n");
    } catch (error) { packet.textContent = error.message; }
    finally { control.disabled = false; }
  }, "quiet");
  panel.append(disclosure("Share an offer",
    el("p", "ws-meta", "Review the sample and share it only through an authorized channel."),
    prepare, packet, button("Copy prepared offer", async () => {
      if (!packet.textContent.startsWith("Supplier price-change review")) return;
      try { await navigator.clipboard.writeText(packet.textContent); $("sales-status").textContent = "Offer copied."; }
      catch { $("sales-status").textContent = "Select and copy the offer text."; }
    }, "quiet")));
  return panel;
}

function bouncedEmail(lead) {
  return lead.notices.findLast(item => item.kind === "bounce");
}

function stage(lead, order) {
  if (lead.notices.some(item => item.kind === "complaint")) return "Complaint · contact stopped";
  if (lead.stage === "declined") return "Closed";
  if (lead.messages.some(message => ["sending", "unconfirmed"].includes(message.state))) return "Send outcome unconfirmed";
  if (bouncedEmail(lead)) return "Email bounced";
  if (permissionExpired(lead)) return "Permission expired";
  if (lead.stage === "invoiced" && order?.state === "reversed") return "Payment reversed";
  if (lead.messages.some(message => message.state === "draft")) return "Draft to review";
  if (lead.orderId) return orderStage(order);
  if (lead.stage === "found") return "Needs qualification";
  const latest = lead.messages.at(-1);
  if (lead.replies.length) return "Buyer replied";
  if (latest?.state === "sent") return "Awaiting reply";
  return "Contact approved";
}

function orderStage(order) {
  return ({ awaiting_payment: "Awaiting bank payment", paid: "Paid · report pending", queued: "Paid · report queued",
    delivering: "Delivery prepared", delivered: "Delivered", reversed: "Payment reversed" })[order?.state] ?? "Invoice issued";
}

function permissionExpired(lead) {
  return lead.stage === "qualified" && (lead.consentExpiresAt ?? (lead.consentAt ?? 0) + 30 * 86400000) <= Date.now();
}

function leadAttention(lead, order) {
  if (lead.stage === "declined") return null;
  if (lead.messages.some(message => ["sending", "unconfirmed"].includes(message.state))) {
    return [0, "Check unconfirmed email", "Check the original mailbox. Don’t resend this message."];
  }
  if (bouncedEmail(lead)) return [1, "Review bounced email", "Check the delivery failure in the original mailbox. Further email is blocked."];
  if (permissionExpired(lead)) return [1, "Renew recipient permission", "Record current permission before further outreach."];
  if (order?.state === "reversed") return [1, "Review reversed payment", "Check the invoice before releasing any report."];
  if (lead.messages.some(message => message.state === "draft")) return [2, "Review email draft", "Check the exact message and recipient. Sending requires your approval."];
  if (lead.stage === "qualified" && lead.replies.length) return [3, "Review buyer reply", "Confirm any acceptance and comparable files before creating an invoice."];
  if (order?.state === "awaiting_payment") return [4, "Check bank settlement", "Work starts only after the matching bank receipt is confirmed."];
  if (lead.stage === "invoiced" && ["queued", "delivering"].includes(order?.state)) {
    return [5, "Review report delivery", "Check verified report availability and the active bank receipt."];
  }
  if (lead.stage === "found") return [6, "Qualify prospect", "Public information isn’t consent to contact."];
  if (lead.stage === "qualified" && !lead.messages.length) return [7, "Prepare offer", "Review the approved scope and the recipient’s permission."];
  return null;
}

function offerFields() {
  const choice = el("select");
  choice.name = "offer";
  choice.append(new Option("Repeat audit · AUD $299", "audit"), new Option("Prepaid monitoring · AUD $249", "monitoring"));
  const month = field("Monitoring month (UTC)", "period", { type: "month", required: false });
  const control = month.querySelector("input");
  month.hidden = true;
  choice.addEventListener("change", () => {
    control.required = choice.value === "monitoring";
    month.hidden = !control.required;
  });
  return [el("label", "ws-stack-small", "Offer", choice), month];
}

function offerValues(values) {
  const offer = values.get("offer") ?? "audit";
  return { offer, period: offer === "monitoring" ? values.get("period") : null };
}

function currencyField(value = "USD") {
  const choice = el("select");
  choice.name = "currency";
  choice.append(new Option("USD", "USD"), new Option("AUD", "AUD"));
  choice.value = value;
  return el("label", "ws-stack-small", "Price list currency", choice);
}

function contactHistory(contact) {
  const seen = new Set();
  const rows = contact.opportunities.map(update => {
    const previous = seen.has(update.opportunityId);
    seen.add(update.opportunityId);
    const outcome = update.lossReason ? `Lost: ${update.lossReason}`
      : `${update.nextAction} · due ${update.dueOn}`;
    return el("div", "sales-message ws-stack-small",
      el("strong", "", update.opportunity), meta(`${previous ? "Earlier update · " : ""}${localTime(update.recordedAt)} · #${update.opportunityId.slice(0, 8)}`),
      el("p", "", update.requirement), update.objection ? el("p", "", `Objection: ${update.objection}`) : null,
      el("p", previous || contact.stage === "declined" ? "ws-meta" : "", outcome));
  });
  return el("section", "ws-stack-small", el("strong", "", contact.email ?? contact.organization),
    meta(`${contact.organization} · ${contact.stage === "declined" ? "Closed" : contact.stage}`),
    el("p", "", contact.evidence), ...rows,
    ...contact.observations.map(item => el("p", "", `${item.kind === "loss" ? "Lost" : item.kind.replace("-", " ")} · ${localTime(item.recordedAt)} · ${item.evidence}`,
      item.deadline ? ` · deadline ${item.deadline}` : null)),
    ...contact.quotes.map(quote => el("p", "", `Quote · ${quote.state} · ${localTime(quote.sentAt ?? quote.createdAt)} · ${quote.subject}`,
      quote.quoteExpiresAt ? ` · expires ${localTime(quote.quoteExpiresAt)}` : null)),
    ...contact.orders.map(order => {
      const details = disclosure(`${order.offer === "audit" ? "Audit" : `Monitoring · ${order.period}`} · ${aud(order.amountCents)}`,
        meta(`Agreed ${localTime(order.acceptedAt)} · ${order.issuedAt ? "Invoice issued" : "Invoice pending"}`),
        el("p", "", order.scope), meta(order.orderId));
      details.dataset.orderId = order.orderId;
      return details;
    }));
}

const historyReaders = new WeakMap();

function organizationHistory(lead) {
  const prior = $(`history-${lead.id}`);
  if (prior && prior.dataset.stage === lead.stage) return prior;
  const notice = meta("");
  notice.setAttribute("role", "status");
  const contacts = el("div", "ws-stack-small");
  const panel = disclosure("Organization history", notice, contacts);
  panel.id = `history-${lead.id}`;
  panel.dataset.stage = lead.stage;
  const choice = el("select");
  choice.name = "opportunityId";
  choice.append(new Option("New opportunity", ""));
  let requestId = crypto.randomUUID();
  if (lead.stage !== "declined") {
    const editor = form("Save opportunity", [
      el("label", "", "Create or update", choice),
      field("Opportunity name", "opportunity", { max: 160 }),
      field("Buyer requirement", "requirement", { multiline: true, max: 1200 }),
      field("Objection (optional)", "objection", { required: false, max: 600 }),
      meta("Record a next action and date, or a reason the opportunity was lost. This does not send a message."),
      field("Next action", "nextAction", { required: false, max: 600 }),
      field("Action due", "dueOn", { type: "date", required: false }),
      field("Reason lost", "lossReason", { required: false, max: 600 }),
    ], async values => {
      await post({ action: "record-opportunity", id: lead.id, requestId, ...Object.fromEntries(values), approved: true });
      requestId = crypto.randomUUID();
    }, async (submit, submitted) => {
      await Promise.all([...document.querySelectorAll(".sales-lead details[id^=history-][open]")]
        .map(node => historyReaders.get(node)()));
      const draft = new FormData(editor);
      if (document.activeElement === submit && [...submitted].every(([key, value]) => draft.get(key) === value)) {
        editor.reset();
        editor.closest("details").open = false;
        panel.querySelector("summary").focus({ preventScroll: true });
      }
    });
    panel.append(disclosure("Record opportunity", editor));
  }
  let revision = 0;
  async function read() {
    const currentRevision = ++revision;
    notice.textContent = "Checking history…";
    try {
      const history = await get(`/api/sales?history=${encodeURIComponent(lead.id)}`);
      if (revision !== currentRevision) return;
      const current = new Map();
      for (const update of history.contacts.find(item => item.id === lead.id).opportunities) {
        if (!current.has(update.opportunityId)) current.set(update.opportunityId, update);
      }
      const selected = choice.value;
      choice.length = 1;
      for (const [id, update] of current) choice.append(new Option(`${update.opportunity} · #${id.slice(0, 8)}`, id));
      choice.value = selected;
      choice.onchange = () => {
        const update = current.get(choice.value);
        for (const field of choice.form.querySelectorAll("input, textarea")) field.value = update?.[field.name] ?? "";
      };
      const openOrders = new Set([...contacts.querySelectorAll("details[open]")].map(node => node.dataset.orderId));
      const focusedOrder = contacts.querySelector("summary:focus")?.parentElement.dataset.orderId;
      contacts.replaceChildren(el("h3", "", history.organization), ...history.contacts.map(contactHistory));
      for (const details of contacts.querySelectorAll("details[data-order-id]")) {
        details.open = openOrders.has(details.dataset.orderId);
        if (details.dataset.orderId === focusedOrder) details.querySelector("summary").focus({ preventScroll: true });
      }
      notice.textContent = "";
    } catch (error) {
      if (revision !== currentRevision) return;
      if (error.status === 400 || error.status === 403) contacts.replaceChildren();
      notice.textContent = `${contacts.childElementCount ? "History may be out of date." : "History unavailable."} ${error.message}`;
    }
  }
  historyReaders.set(panel, read);
  panel.addEventListener("toggle", () => { if (panel.open) void read(); });
  return panel;
}

function organizationLink(lead, page) {
  const organization = el("select");
  organization.name = "organizationId";
  organization.required = true;
  const notice = meta("");
  notice.setAttribute("role", "status");
  const previous = button("Previous organizations", () => changePage(-100), "quiet");
  const next = button("Next organizations", () => changePage(100), "quiet");
  const editor = form("Confirm organization identity", [
    el("label", "", "Existing organization", organization),
    page.summary.total > 100 ? el("div", "ws-actions", previous, next, notice) : null,
    field("Evidence these contacts belong to the same buyer", "evidence", { max: 1200 }),
    field("I verified the organization identity.", "approved", { type: "checkbox" }),
  ], values => post({ action: "link-demand-organization", leadId: lead.id, ...Object.fromEntries(values), approved: values.has("approved") }));
  function show() {
    const { leads, summary, offset } = page;
    organization.replaceChildren(new Option("Choose an organization", ""));
    for (const other of leads) {
      if (other.id !== lead.id) organization.append(new Option(`${other.organization} · ${other.email ?? other.enquiry?.from ?? other.sourceUrl}`, other.id));
    }
    previous.disabled = offset === 0;
    next.disabled = offset + 100 >= summary.total;
    notice.textContent = `Page ${offset / 100 + 1} of ${Math.ceil(summary.total / 100)}`;
  }
  async function changePage(delta) {
    previous.disabled = next.disabled = true;
    organization.disabled = true;
    editor.querySelector("[type=submit]").disabled = true;
    editor.elements.approved.checked = false;
    try {
      page = await get(`/api/sales?offset=${page.offset + delta}`);
      show();
    } catch (error) {
      show();
      notice.textContent = error.message;
    } finally {
      organization.disabled = false;
      editor.querySelector("[type=submit]").disabled = false;
    }
  }
  organization.addEventListener("change", () => { editor.elements.approved.checked = false; });
  show();
  return disclosure("Link same organization", editor);
}

function agreementControls(row, lead, order) {
  if (order.agreementText) row.append(disclosure("Accepted terms", el("p", "sales-message-text", order.agreementText)));
  else row.append(el("p", "ws-meta", "No terms revision recorded. Review the original agreement."));
  for (const renewal of order.renewals) {
    row.append(disclosure(`Renewed terms · ${localTime(renewal.acceptedAt)}`, el("p", "sales-message-text", renewal.agreementText)));
  }
  if (order.activeTerms || lead.stage === "declined") return;
  const key = { id: lead.id, orderId: order.orderId };
  row.append(el("p", "ws-meta", order.agreementStatus === "revised" ? "Terms changed. Obtain renewed agreement before further work."
    : "Confirm updated terms for this order before further work. The files, price and payment stay the same."));
  const quote = lead.messages.find(message => message.id === order.renewalQuoteId && message.quoteExpiresAt > Date.now());
  const reply = quote && lead.replies.find(item => item.id === order.renewalReplyId);
  if (reply) {
    row.append(form("Record renewed agreement", [
      el("p", "sales-message-text", reply.text),
      field("The buyer accepted these updated terms for this order.", "approved", { type: "checkbox" }),
    ], values => post({ action: "renew-agreement", ...key, replyId: reply.id, approved: values.has("approved") })));
  } else if (quote) {
    row.append(el("p", "ws-meta", quote.state === "sent" ? "Waiting for the buyer to reply with the acceptance line." : "Review the updated terms email above."));
  } else row.append(action("Prepare updated terms", { action: "draft-renewal", ...key }));
}

function requestedAt(values, name = "requestedAt") {
  const value = values.get(name);
  return value ? Date.parse(value) : undefined;
}

function leadPanel(lead, connected, orders, demand, outcomes, cardCheckoutEnabled, page, versions) {
  const history = lead.orderHistory;
  const order = orders.get(lead.orderId);
  const attention = leadAttention(lead, order);
  const bounce = bouncedEmail(lead);
  const body = el("div", "ws-stack-small sales-lead-body",
    bounce ? notice("Email bounced", `Check the original mailbox at ${bounce.account} for the delivery failure. Further email is blocked.`, "attention") : null,
    el("p", "", lead.evidence),
    lead.enquiry ? el("div", "sales-message ws-stack-small",
      el("strong", "", lead.enquiry.subject), el("p", "ws-meta", `From ${lead.enquiry.from}`),
      el("p", "sales-message-text", lead.enquiry.text)) : lead.sourceUrl.startsWith("mailto:")
        ? el("p", "ws-meta", "Requested address: ", lead.sourceUrl.slice(7))
        : el("p", "ws-meta", "Public source: ", external(lead.sourceUrl, lead.sourceUrl)),
    el("p", "ws-meta", `Found ${localTime(lead.discoveredAt)}`),
    organizationHistory(lead));
  const expiredPermission = permissionExpired(lead);
  const sender = lead.enquiry?.account ?? lead.messages.find(message => message.account)?.account ?? lead.consentSender ?? page.mailbox.email;
  const sentQuote = lead.stage === "qualified" && lead.messages.some(message => message.state === "sent");
  if (lead.stage === "found" || expiredPermission || sentQuote || lead.stage === "qualified" && !lead.consentSender) {
    body.append(form(expiredPermission ? "Renew permission" : sentQuote ? "Record revised quote request" : "Record permission", [
      el("p", "ws-meta", sender ? `Quote by email from ${sender}` : "Connect a business mailbox before recording permission."),
      field("Buyer request time (local)", "requestedAt", { type: "datetime-local" }),
      field("Approved recipient email", "email", { type: "email", max: 254, value: lead.email ?? lead.enquiry?.from }),
      field("Evidence of recipient permission", "consent", { multiline: true, max: 600 }),
      field("Permission expiry date (optional, UTC)", "expiry", { type: "date", required: false }),
      field("The recipient agreed to receive this offer.", "approved", { type: "checkbox" }),
    ], values => post({ action: "qualify", id: lead.id, sender, requestedAt: requestedAt(values), email: values.get("email"), consent: values.get("consent"), expiry: values.get("expiry"), approved: values.has("approved") })));
  }
  if (lead.email && lead.consentAt) body.append(el("p", "ws-meta", `Approved recipient: ${lead.email}`), el("p", "ws-meta", lead.consent));
  if (demand && !demand.blocker) body.append(disclosure("Record buyer evidence",
    form("Record conversation", [field("Recent problem, current solution, budget and deadline", "evidence", { multiline: true, max: 1200 })],
      values => post({ action: "record-demand-evidence", kind: "conversation", leadId: lead.id, evidence: values.get("evidence"), approved: true })),
    form("Record reason lost", [field("Actual objection or reason", "evidence", { multiline: true, max: 1200 })],
      values => post({ action: "record-demand-evidence", kind: "loss", leadId: lead.id, evidence: values.get("evidence"), approved: true }))));
  if (page.summary.total > 1) body.append(organizationLink(lead, page));
  const last = lead.messages.at(-1);
  const revised = last?.id === lead.consentAfter && lead.replies.some(reply => reply.receivedAt >= last.sentAt && reply.id !== last.replyId);
  if (!bounce && lead.stage === "qualified" && !expiredPermission && (!last || revised)) {
    body.append(el("p", "ws-meta", "Chief of Staff can draft an offer automatically. You can also use the standard offer."),
      action("Prepare standard offer", { action: "draft", id: lead.id }, "primary"),
      action("Prepare AUD price list offer", { action: "draft", id: lead.id, currency: "AUD" }));
  }
  function messagePanel(message) {
    const item = el("div", "sales-message ws-stack-small",
      inline(grow(el("strong", "", message.subject)), message.state === "sending" ? status("Unconfirmed", "waiting") : status(message.state)),
      el("p", "sales-message-text", message.body));
    const delivery = message.id.startsWith("delivery-");
    const correction = message.id.startsWith("correction-");
    const messageOrder = orders.get(message.orderId);
    if (message.orderId) item.prepend(el("p", "ws-meta", `Order ${message.orderId}`));
    if (message.state === "draft" && !message.orderId && (message.kind === "quote" || message.kind === "repeat")) {
      item.append(form("Save quote payment due date", [
        field("Proposed payment due date (UTC)", "dueDate", { type: "date", value: message.quoteDueDate ?? "" }),
      ], values => post({ action: "set-quote-due-date", id: lead.id, draftId: message.id, dueDate: values.get("dueDate") })));
    }
    if (bounce && message.state === "draft") {
      item.append(status("Sending blocked", "attention"));
      return item;
    }
    if (cardCheckoutEnabled && message.state === "draft" && message.id.startsWith("invoice-") && messageOrder?.state === "awaiting_payment") {
      item.append(form(messageOrder.cardReference ? "Check linked card payment" : "Use card checkout", [
        field("I approve live card checkout for this exact invoice.", "approved", { type: "checkbox" }),
      ], values => post({ action: "card-checkout", id: message.id, approved: values.has("approved") })));
    }
    const allowed = lead.stage === "qualified" || lead.stage === "invoiced" &&
      (message.kind === "quote" && message.orderId || message.repeatOffer || message.id.startsWith("invoice-") && messageOrder ||
        delivery && ["queued", "delivering"].includes(messageOrder?.state) ||
        correction && messageOrder?.state === "delivered");
    if (message.state === "draft" && (delivery || correction) && (message.reportNeedsReview || !message.reportDigest) && allowed) {
      if (delivery) {
        item.append(el("p", "ws-meta", "This draft could not be verified. Regenerate it and review the new report before sending."),
          action("Regenerate verified report", { action: "draft-delivery", id: lead.id, orderId: message.orderId }),
          disclosure("Restore original files",
            el("p", "ws-meta", "If the original prices are missing, upload both approved CSV files with their original names."),
            form("Restore and regenerate", [
              field("Original old price list", "before", { type: "file" }),
              field("Original new price list", "after", { type: "file" }),
              field("These are the original buyer-approved files.", "approvedFiles", { type: "checkbox" }),
            ], async values => post({ action: "draft-delivery", id: lead.id, orderId: message.orderId, restoreFiles: true,
              approved: values.has("approvedFiles"), approvedFiles: values.has("approvedFiles"), ...await supplierUploads(values) }))));
      } else {
        item.append(el("p", "ws-meta", "Use Prepare verified correction in Order history with the same approved files and evidence. Review the new draft before sending."));
      }
    } else if ((message.staleOffer || message.staleReplyAnchor) && allowed) {
      const replace = () => post({ action: "replace-draft", id: lead.id, draftId: message.id });
      const showReplacement = (control, { id, body }) => {
        const replacement = messagePanel({ ...message, id, body, staleOffer: false, staleReplyAnchor: false });
        const restoreFocus = document.activeElement === control;
        item.replaceWith(replacement);
        if (!restoreFocus) return;
        const terms = replacement.querySelector(".sales-message-text");
        terms.tabIndex = -1;
        terms.focus();
      };
      item.append(el("p", "ws-meta", message.staleReplyAnchor
        ? "A buyer replied after this draft. Review the new reply and approve the replacement before sending."
        : "These terms are out of date. Review and approve the replacement before sending."),
        button(message.staleReplyAnchor ? "Refresh buyer reply" : "Replace outdated draft",
          event => perform(event.currentTarget, replace, showReplacement), "quiet"));
    } else if (message.state === "draft" && message.kind === "quote" && message.orderId &&
        !history.some(order => order.renewalQuoteId === message.id)) {
      item.append(el("p", "ws-meta", "These terms are no longer current."));
    } else if (message.state === "draft" && connected && allowed) {
      const purpose = message.kind === "quote" ? "renewal" : message.kind;
      const needsRequest = message.orderId && (!lead.consentSender || lead.consentExpiresAt <= Date.now());
      item.append(form("Approve and send email", [
        ...(needsRequest ? [
          el("p", "ws-meta", `Record a new request for this ${purpose} from ${sender} only.`),
          field(`${purpose[0].toUpperCase()}${purpose.slice(1)} request time (local)`, "requestedAt", { type: "datetime-local" }),
          field(`Evidence for this ${purpose} email`, "proof", { multiline: true, max: 600 }),
        ] : []),
        field(`I approve this exact message to ${lead.email}.`, "approved", { type: "checkbox" }),
        ...(demand && !demand.blocker && !message.orderId && !message.repeatOffer ? [
          field(`This is a qualified quote for the exact ${aud(versions[demand.offerVersion].amountCents)} audit scope.`, "qualifiedQuote", { type: "checkbox", required: false }),
          currencyField(message.body.includes("AUD currency") ? "AUD" : "USD"),
        ] : []),
      ], values => post({ action: "send", id: message.id,
        request: needsRequest ? { purpose, channel: "email", recipient: lead.email, sender,
          requestedAt: requestedAt(values), proof: values.get("proof") } : undefined,
        approved: values.has("approved"), qualifiedQuote: values.has("qualifiedQuote"),
        currency: values.get("currency") ?? undefined })));
    } else if (message.state === "draft" && !connected) {
      item.append(el("p", "ws-meta", "Connect the original business mailbox to send this message."));
    }
    if (message.state === "unconfirmed" || message.state === "sending") {
      item.append(el("p", "ws-meta", "Check your sent mail. Archipelago will not automatically resend an unconfirmed message."));
      if (connected) item.append(action("Check sent mail", { action: "check-sent", id: message.id }));
    }
    return item;
  }
  for (const message of lead.messages) body.append(messagePanel(message));
  for (const reply of lead.replies) {
    body.append(el("div", "sales-message ws-stack-small", el("strong", "", `Reply · ${localTime(reply.receivedAt)}`),
      el("p", "sales-message-text", reply.text)));
  }
  const previous = history.at(-1);
  const pending = previous && previous.issuedAt === null;
  const priorReply = lead.replies.find(reply => reply.id === previous?.replyId);
  const freshReplies = lead.replies.filter(reply => !previous ||
    (pending ? reply.id === previous.replyId : reply.receivedAt >= previous.acceptedAt && reply.receivedAt > priorReply?.receivedAt));
  const latest = lead.messages.at(-1);
  const freshRequest = latest?.state === "sent" && freshReplies.some(reply => reply.receivedAt >= latest.sentAt && reply.id !== latest.replyId);
  if (lead.stage === "invoiced" && !pending && freshRequest) {
    body.append(disclosure("Prepare a repeat offer",
      el("p", "ws-meta", "Use the original conversation only when the buyer requests another comparison. Monitoring covers one comparison in one prepaid UTC month. No automatic renewal."),
      form("Prepare repeat offer draft", [...offerFields(), currencyField(previous.scope.includes("AUD currency") ? "AUD" : "USD"),
        field("The buyer requested another offer.", "approved", { type: "checkbox" }),
      ], values => post({ action: "draft-repeat", id: lead.id, approved: values.has("approved"), currency: values.get("currency"), ...offerValues(values) }))));
  }
  if (["qualified", "invoiced"].includes(lead.stage) && freshReplies.length && (!pending || previous.activeTerms)) {
    const choices = el("select");
    choices.name = "replyId";
    for (const reply of freshReplies) choices.append(new Option(`${localTime(reply.receivedAt)} · ${reply.text.slice(0, 70)}`, reply.id));
    choices.value = freshReplies.at(-1).id;
    const repeat = lead.stage === "invoiced";
    const pinnedContract = previous?.contractJson ? JSON.parse(previous.contractJson) : null;
    const version = pending ? Object.keys(versions).find(key => versions[key].amountCents === previous.amountCents) ?? "standard"
      : repeat ? "standard" : demand?.offerVersion ?? "standard";
    const versionChoice = el("select");
    versionChoice.name = "offerVersion";
    for (const [key, terms] of Object.entries(versions)) versionChoice.append(new Option(`${aud(terms.amountCents)} · Up to ${terms.rowLimit} rows`, key));
    versionChoice.value = version;
    const create = disclosure(repeat ? pending ? "Finish pending repeat invoice" : "Customer accepted a repeat offer" : "Customer accepted the offer",
      el("p", "ws-meta", `${repeat ? "Verify the fresh reply explicitly accepts the chosen price, period and exact scope. Monitoring covers one comparison per prepaid UTC month only." : `Verify the reply explicitly accepts ${aud(versions[version].amountCents)} and the exact scope.`} Attach two approved price lists in the same currency. Work starts only after the matching bank receipt is confirmed.`),
      pending ? el("p", "", `Retry the original accepted ${previous.offer} offer${previous.period ? ` for ${previous.period}` : ""} using the same files.`) : null,
      form("Create invoice and payment email draft", [
        fieldGroup("Accepted offer", el("label", "ws-stack-small", "Acceptance reply", choices),
        ...(repeat && !pending ? offerFields() : []),
        ...(!repeat ? [el("label", "ws-stack-small", "Accepted audit scope", versionChoice)] : [])),
        fieldGroup("Comparable price lists",
        currencyField(previous?.scope.includes("AUD currency") || latest?.body.includes("AUD currency") ? "AUD" : "USD"),
        ...(pending && !pinnedContract ? [] : [
          field("Supplier", "supplier", { value: pinnedContract?.supplier ?? "", max: 120 }),
          field("Price unit", "unit", { value: pinnedContract?.unit ?? "each", max: 120 }),
          disclosure("Approved CSV columns",
            field("Old SKU column", "beforeSku", { value: pinnedContract?.before.sku ?? "sku", max: 120 }),
            field("Old price column", "beforePrice", { value: pinnedContract?.before.price ?? "unit_price", max: 120 }),
            field("New SKU column", "afterSku", { value: pinnedContract?.after.sku ?? "sku", max: 120 }),
            field("New price column", "afterPrice", { value: pinnedContract?.after.price ?? "unit_price", max: 120 })),
        ]),
        field("Old price list", "before", { type: "file" }),
        field("New price list", "after", { type: "file" })),
        fieldGroup("Confirm customer approval",
        field("The buyer explicitly accepted the quoted scope, price and terms.", "approved", { type: "checkbox" }),
        field("Both exports use identical supplier, selected currency, and unit sizes.", "approvedFiles", { type: "checkbox" })),
      ], async values => {
        const selectedVersion = values.get("offerVersion") ?? version;
        return post({ action: "invoice", id: lead.id, replyId: values.get("replyId"),
          ...(pending ? { offer: previous.offer, period: previous.period } : offerValues(values)),
           currency: values.get("currency"), offerVersion: selectedVersion, approved: values.has("approved"), approvedFiles: values.has("approvedFiles"), ...await supplierUploads(values),
           ...(values.has("supplier") ? { contract: { version: 2, supplier: values.get("supplier"), unit: values.get("unit"),
             currency: values.get("currency"), rowLimit: pending ? pinnedContract?.rowLimit ?? versions[selectedVersion].rowLimit : versions[selectedVersion].rowLimit,
             before: { sku: values.get("beforeSku"), price: values.get("beforePrice") },
             after: { sku: values.get("afterSku"), price: values.get("afterPrice") } } } : {}) });
      }));
    create.classList.add("sales-invoice");
    body.append(create);
  }
  if (history.length) {
    if (lead.orderId) body.append(link("Open invoice and confirm payment", "/finance?tab=invoices&agent=chief-of-staff", primary));
    body.append(el("h3", "", "Order history"));
    for (const accepted of [...history].reverse()) {
      const report = orders.get(accepted.orderId);
      const row = el("div", "sales-message ws-stack-small",
        el("div", "ws-section-head", el("strong", "", accepted.offer === "monitoring" ? `Monitoring · ${accepted.period} (UTC)` : "Supplier audit"), el("strong", "", aud(accepted.amountCents))),
        el("p", "ws-meta", `${accepted.orderId} · ${accepted.issuedAt === null ? "Invoice pending" : orderStage(report)}`));
      if (accepted.cancellation) {
        row.append(el("p", "ws-meta", `Cancelled · ${accepted.cancellation.evidence}`));
      } else {
        agreementControls(row, lead, accepted);
        if (accepted.issuedAt !== null) row.append(disclosure("Record cancellation",
          form("Save cancellation", [
            field("Buyer cancellation evidence", "evidence", { multiline: true, max: 1200 }),
            field("I confirm the buyer requested cancellation. Any refund requires separate review.", "approved", { type: "checkbox" }),
          ], values => post({ action: "cancel-order", id: lead.id, orderId: accepted.orderId,
            evidence: values.get("evidence"), approved: values.has("approved"), requestId: crypto.randomUUID() }))));
      }
      for (const correction of accepted.correctionHistory ?? []) {
        row.append(el("p", "ws-meta",
          `Correction ${correction.revision} · deadline ${correction.deadline ?? "not recorded"} · predecessor ${correction.predecessorRevision ?? "original or legacy unknown"}`),
        correction.agreementText ? el("p", "ws-meta", `Agreed scope: ${correction.agreementText}`) : null,
        correction.agreementEvidence ? el("p", "ws-meta", `Buyer agreement evidence: ${correction.agreementEvidence}`) : null);
      }
      for (const outcome of outcomes.filter(item => item.orderId === accepted.orderId)) {
        row.append(el("p", "ws-meta", `${outcome.kind} · ${outcome.minutes} min · ${outcome.evidence}`),
          outcome.satisfaction ? el("p", "ws-meta", `Buyer satisfaction · ${outcome.satisfaction}`) : null,
          outcome.reportedSavingsCents != null ? el("p", "ws-meta", `Buyer-reported savings · ${aud(outcome.reportedSavingsCents)}`) : null,
          outcome.correctionDeadline ? el("p", "ws-meta", `Agreed correction deadline ${outcome.correctionDeadline}`) : null,
          outcome.correctionRevision ? el("p", "ws-meta", `Correction version ${outcome.correctionRevision}`) : null,
          outcome.agreementEvidence ? el("p", "ws-meta", `Agreement evidence · ${outcome.agreementEvidence}`) : null,
          outcome.nextUpdateOn ? el("p", "ws-meta", `Next update ${outcome.nextUpdateOn}${outcome.followUpPermission ? " · Follow-up requested" : ""}`) : null);
      }
      if (report?.state === "delivered") {
        if (accepted.inputFingerprint) {
          row.append(el("p", "ws-meta", "Original report. Import the CSV’s SKU column as text to keep leading zeros."));
          function downloads(prefix, revision) {
            const name = revision ? `${accepted.orderId}-correction-${revision}` : accepted.orderId;
            for (const { label, format, extension, type } of reportFormats) {
              row.append(button(prefix + label, event => perform(event.currentTarget, () => post({
                action: "export-report", id: lead.id, orderId: accepted.orderId, inputFingerprint: accepted.inputFingerprint, revision, format,
              }), (_, { content }) => downloadJob(content, `${name}.${extension}`, type)), "quiet"));
            }
          }
          downloads("");
          accepted.manualCorrections.forEach(({ revision, evidence }, index) => {
            const title = `Correction ${index + 1}`;
            row.append(el("strong", "", title), el("p", "ws-meta", evidence));
            const buyer = lead.replies.find(reply => reply.id === accepted.replyId);
            if (lead.stage !== "invoiced" || buyer?.from.toLowerCase() !== lead.email) {
              row.append(el("p", "ws-meta", "Review the original order and recipient before delivery."));
              return;
            }
            row.append(el("p", "ws-meta", `Too large for email. Download the files for manual delivery to ${lead.email}. A download does not send or confirm delivery.`));
            downloads(`${title}: `, revision);
          });
        }
        const latestCorrection = outcomes.filter(item => item.orderId === accepted.orderId &&
          ["correction", "resolved"].includes(item.kind)).at(-1);
        if (latestCorrection?.kind === "correction") row.append(disclosure("Prepare verified correction",
          form("Prepare correction draft", [
            field("Correction evidence", "evidence", { value: latestCorrection.evidence, max: 1200 }),
            el("p", "ws-meta", `Recorded correction deadline: ${latestCorrection.correctionDeadline ?? "not recorded"}`),
            latestCorrection.agreementEvidence
              ? el("p", "ws-meta", `Recorded buyer agreement evidence: ${latestCorrection.agreementEvidence}`) : null,
            field("Corrected old price list", "before", { type: "file" }),
            field("Corrected new price list", "after", { type: "file" }),
            field("The buyer approved these corrected files for the original scope.", "approvedFiles", { type: "checkbox" }),
            field("I approve the requested correction.", "approved", { type: "checkbox" }),
          ], async values => {
            return post({ action: "draft-correction", id: lead.id, orderId: accepted.orderId, evidence: values.get("evidence"),
              approved: values.has("approved"), approvedFiles: values.has("approvedFiles"), ...await supplierUploads(values) });
          })));
        const kind = el("select");
        kind.name = "kind";
        kind.append(new Option("Feedback", "feedback"), new Option("Correction requested", "correction"), new Option("Correction resolved", "resolved"));
        const satisfaction = el("select");
        satisfaction.name = "satisfaction";
        satisfaction.append(new Option("Not reported", ""), new Option("Satisfied", "satisfied"),
          new Option("Neutral", "neutral"), new Option("Dissatisfied", "dissatisfied"));
        const latestCorrectionMessage = lead.messages.filter(message => message.orderId === accepted.orderId &&
          message.kind === "correction" && message.state === "sent").at(-1);
        row.append(disclosure("Record customer outcome",
          form("Save outcome", [
            el("label", "ws-stack-small", "Outcome", kind),
            field("Buyer feedback or correction evidence", "evidence", { multiline: true, max: 1200 }),
            el("label", "ws-stack-small", "Buyer-reported satisfaction", satisfaction),
            field("Buyer-reported savings in AUD (optional)", "reportedSavingsAud", { required: false }),
            field("Agreed correction deadline", "correctionDeadline", { type: "date", required: false }),
            field("Buyer evidence agreeing to deadline and original scope", "agreementEvidence", { max: 1200, required: false }),
            field("Exact correction version accepted", "correctionRevision", { value: latestCorrectionMessage?.correctionVersion ?? "", required: false }),
            field("Actual support minutes", "minutes", { type: "number", value: "0" }),
            field("Next supplier update", "nextUpdateOn", { type: "date", required: false }),
            field("Follow-up request time (local)", "followUpRequestedAt", { type: "datetime-local", required: false }),
            field(`Evidence of permission for this follow-up by email from ${sender}`, "followUpPermission", { required: false, max: 600 }),
            field("I confirm the actual customer outcome.", "approved", { type: "checkbox" }),
          ], values => post({ action: "record-outcome", id: lead.id, orderId: accepted.orderId,
            ...Object.fromEntries(values), followUpRequestedAt: requestedAt(values, "followUpRequestedAt"), approved: values.has("approved"), requestId: crypto.randomUUID() }))));
      }
      if (lead.stage === "invoiced" && ["queued", "delivering"].includes(report?.state) &&
          !lead.messages.some(message => message.orderId === accepted.orderId && message.id.startsWith("delivery-"))) {
        row.append(action("Prepare verified report email", { action: "draft-delivery", id: lead.id, orderId: accepted.orderId }, "primary"));
      }
      body.append(row);
    }
  }
  if (lead.stage !== "declined") body.append(action(lead.orderId ? "Stop contact" : "Close prospect", { action: "decline", id: lead.id }));
  const details = disclosure(el("span", "", lead.organization), body);
  details.classList.add("sales-lead");
  details.querySelector("summary").append(status(stage(lead, order), attention ? "attention" : "neutral"));
  details.id = `sales-${lead.id}`;
  details.dataset.leadId = lead.id;
  return details;
}

async function load() {
  const revision = { ...connectorRevision };
  const params = new URLSearchParams({ offset: String(salesOffset) });
  const selected = new URLSearchParams(location.search).get("lead");
  if (selected) params.set("lead", selected);
  const state = await get(`/api/sales?${params}`);
  const open = new Set([...document.querySelectorAll(".sales-lead[open]")].map(node => node.dataset.leadId));
  if (!document.querySelector(".sales-lead")) open.add(selected);
  const { leads, offer } = state;
  const qualified = state.summary.qualified;
  const invoices = state.orders.length;
  const orderMap = new Map(state.orders.map(order => [order.id, order]));
  const retention = state.retention;
  const drafts = state.summary.drafts;
  const next = leads.flatMap(lead => {
    const attention = leadAttention(lead, orderMap.get(lead.orderId));
    return attention ? [{ lead, attention }] : [];
  }).sort((a, b) => a.attention[0] - b.attention[0])[0];
  let nextTitle, nextDetail, nextControl;
  const toolReview = state.business.pending && (!next || next.attention[0] > 2);
  if (toolReview) {
    nextTitle = "Review business tool operation";
    nextDetail = `${state.business.pending.operation}. The reserved cost remains allocated until reviewed.`;
    nextControl = reveal("View connections", "sales-connections");
  } else if (next) {
    const [, title, detail] = next.attention;
    nextTitle = title;
    nextDetail = detail;
    nextControl = reveal("Open prospect", `sales-${next.lead.id}`);
  } else if (!state.summary.total) {
    nextTitle = "Add your first prospect";
    nextDetail = "Start with a referral or known business. Record permission before contact.";
    nextControl = reveal("Add a prospect", "sales-add");
  } else if (state.summary.total > leads.length) {
    nextTitle = "Continue reviewing the pipeline";
    nextDetail = "No immediate review item on this page. Check the other recorded prospects.";
    nextControl = reveal("View prospects", "sales-pipeline");
  } else if (state.mailbox.connected) {
    nextTitle = "Check customer conversations";
    nextDetail = "No immediate review item in the recorded pipeline. You can check for enquiries and replies using your connected mailbox.";
    nextControl = reveal("View connections", "sales-connections");
  } else {
    nextTitle = "Review business tools";
    nextDetail = "No immediate review item in the recorded pipeline. Connect a mailbox when you are ready.";
    nextControl = reveal("View connections", "sales-connections");
  }
  $("sales-overview").replaceChildren(card(
    el("h2", "", "Pipeline overview"),
    el("section", "sales-next",
      el("div", "ws-stack-small", meta("Next action"), el("h3", "", nextTitle),
        next && !toolReview ? el("strong", "", next.lead.organization) : null, el("p", "", nextDetail)),
      nextControl),
    el("div", "sales-counts",
      metric(String(state.summary.total), "Prospects recorded"),
      metric(String(qualified), "Qualified contacts"),
      metric(String(drafts), "Prospects with drafts"),
      metric(String(invoices), "Invoices issued")),
    el("h3", "", "Repeat business"),
    el("div", "sales-counts",
      metric(String(retention?.firstBuyers ?? "Unavailable"), "First buyers"),
      metric(String(retention?.repeatBuyers ?? "Unavailable"), "Repeat buyers"),
      metric(String(retention?.due ?? "Unavailable"), "Due for permitted follow-up"),
      metric(String(retention?.renewed ?? "Unavailable"), "Renewed"),
      metric(String(retention?.lapsed ?? "Unavailable"), "Lapsed"),
      metric(String(retention?.cancelled ?? "Unavailable"), "Cancelled"),
      metric(String(retention?.refunded ?? "Unavailable"), "Refunded or reversed")),
    meta(retention?.collectedCents == null ? "Collected receipts unavailable." : `${aud(retention.collectedCents)} in active confirmed receipts.`),
    meta(`${aud(retention?.contractedRecurringCents ?? 0)} in accepted current or future monitoring periods. Each period requires fresh acceptance, files and settlement.`)));
  const offerOpen = $("sales-offer")?.open;
  const offerPanel = disclosure(el("span", "", "Supplier price-change audit"),
    el("p", "", offer.scope),
    !state.businessIdentityConfigured ? el("p", "ws-meta", "Confirm the business identity and current signed register and adviser evidence before issuing invoices. ", link("Billing settings", "/finance?tab=checkout")) : null);
  offerPanel.id = "sales-offer";
  offerPanel.querySelector("summary").append(el("strong", "", aud(offer.amountCents)));
  offerPanel.open = offerOpen ?? false;
  $("sales-demand").replaceChildren(el("h2", "", "Demand and offer"),
    demandPanel(state),
    offerPanel,
    !state.chiefConfigured ? el("div", "ws-actions", link("Set up Chief of Staff", "/agents/new/chief-of-staff", primary))
      : el("p", "ws-meta", state.automatic ? "Chief of Staff is configured for unattended reviews of new prospects and replies." : "Chief of Staff is not scheduled for automatic work."));
  connectionPanels(state, revision);
  const focused = document.activeElement;
  const histories = [...document.querySelectorAll(".sales-lead details[id^=history-][open]")];
  $("sales-leads").replaceChildren(...(leads.length ? leads.map(lead => {
    const account = lead.messages.find(message => message.account)?.account ?? lead.enquiry?.account;
    const canSend = account ? [state.mailbox.connected ? state.mailbox.email : null, state.gmail.connected ? state.gmail.email : null].includes(account)
      : state.mailbox.connected;
    const panel = leadPanel(lead, canSend, orderMap, state.experiments[0], state.outcomes, state.cardCheckoutEnabled, state, state.auditOfferVersions);
    panel.open = open.has(lead.id);
    return panel;
  }) : [el("p", "ws-empty", "No prospects yet. Enable business discovery or add an opt-in referral.")]));
  for (const history of histories) {
    if (history.isConnected) void historyReaders.get(history)();
    else if ($(history.id)) $(history.id).open = true;
  }
  if (focused.isConnected && focused.closest("details[id^=history-]")) focused.focus({ preventScroll: true });
  if (state.summary.total > 100) $("sales-leads").append(el("div", "ws-actions",
    salesOffset > 0 ? button("Previous prospects", event => perform(event.currentTarget, async () => { salesOffset -= 100; }), "quiet") : null,
    salesOffset + 100 < state.summary.total ? button("Next prospects", event => perform(event.currentTarget, async () => { salesOffset += 100; }), "quiet") : null));
  $("sales-add-form").replaceChildren(form("Add prospect", [
    field("Organization name", "organization", { max: 240 }),
    field("Public source URL", "sourceUrl", { type: "url", max: 1500 }),
    field("Reason this business may be relevant", "evidence", { multiline: true, max: 1200 }),
    field("This source is a buyer's specific request for work.", "buyerRequest", { type: "checkbox", required: false }),
  ], values => post({ action: "add-lead", ...Object.fromEntries(values), buyerRequest: values.has("buyerRequest") })));
  $("sales-page").setAttribute("aria-busy", "false");
}

$("sales-reload").addEventListener("click", () => perform($("sales-reload"), async () => {}));
addEventListener("pagehide", () => {
  for (const input of document.querySelectorAll("#sales-page input[type=password]")) input.value = "";
});
load().then(() => {
  $("sales-status").textContent = "";
  if (location.hash === "#brave-connection") $("brave-connection")?.scrollIntoView({ block: "start" });
}).catch(error => {
  $("sales-status").textContent = error.message;
  $("sales-page").setAttribute("aria-busy", "false");
});
