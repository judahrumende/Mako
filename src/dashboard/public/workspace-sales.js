import { metricText } from "./workspace-dom.js";
import { watchVisible, aud, el, get, link, localTime, primary } from "./workspace-ui.js";
import { action as button, allocation, card, expandable, disclosure, field as inputField, grow, meta, metric, row as inline, status } from "./workspace-library.js";
import { braveConnectionPanel, gmailConnectionPanel, gmailReturnNotice, gmailStatusLabel } from "./workspace-connectors.js";

const $ = id => document.getElementById(id);
const stylesheet = el("link");
stylesheet.rel = "stylesheet";
stylesheet.href = "/work.css";
document.head.append(stylesheet);

const demandSection = el("div", "ws-stack-small");
demandSection.id = "sales-demand";
const mandateSection = el("section", "ws-stack cloud-glass");
mandateSection.id = "sales-communication-mandate";
$("sales-pipeline").after(demandSection, mandateSection, $("sales-connections"));

let busy = false;
let salesOffset = 0;
let gmailNotice = gmailReturnNotice();
let sharedPanels;
const connectorRevision = { brave: 0, gmail: 0 };
addEventListener("pagehide", () => {
  for (const input of document.querySelectorAll("[data-connector-secret]")) input.value = "";
});
// WebKit needs a same-origin referrer policy for POST Origin verification.
// This fixed local endpoint never needs to follow a redirect.
const post = body => get("/api/sales", {
  mode: "cors", referrerPolicy: "same-origin", redirect: "error",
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
  if (options.type === "file") control.accept = ".csv,text/csv";
  return wrapper;
}

function form(label, children, action) {
  const node = el("form", "ws-stack-small", ...children);
  const submit = el("button", primary, label);
  submit.type = "submit";
  node.append(submit);
  node.addEventListener("submit", event => {
    event.preventDefault();
    const values = new FormData(node);
    void perform(submit, () => action(values));
  });
  return node;
}

function renderCommunicationMandate(state, channels = []) {
  const scopes = state.scopes;
  const classes = ["introduction", "reply", "follow-up", "sample"];
  function scopeForm(prior) {
    const s = prior?.scope;
    const date = s ? new Date(s.expiresAt) : null;
    const localDate = date ? new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16) : "";
    const read = values => ({
      businessId: String(values.get("businessId")).trim(),
      seller: String(values.get("seller")).trim().toLowerCase(),
      offerId: String(values.get("offerId")).trim(),
      recipients: String(values.get("recipients")).split(/[\s,]+/).filter(Boolean).map(x => x.toLowerCase()),
      channel: "email",
      classes: classes.filter(c => values.has(c)),
      maxPerRecipient: Number(values.get("maxPerRecipient")),
      maxPerWindow: Number(values.get("maxPerWindow")),
      windowHours: Number(values.get("windowHours")),
      expiresAt: new Date(String(values.get("expiresAt"))).getTime(),
    });
    const preview = el("div", "ws-stack-small");
    const node = form("Enable this scope", [
      field("Business ID", "businessId", { value: s?.businessId }),
      field("Seller email", "seller", { type: "email", value: s?.seller }),
      field("Offer ID", "offerId", { value: s?.offerId }),
      field("Permitted recipient emails, separated by commas", "recipients", { multiline: true, value: s?.recipients.join(", ") }),
      fieldGroup("Permitted email classes", ...classes.map(c => field(c, c, {
        type: "checkbox", required: false, checked: s?.classes.includes(c) ?? false,
      }))),
      field("Maximum messages per recipient in the window", "maxPerRecipient", { type: "number", value: s?.maxPerRecipient ?? 1 }),
      field("Maximum messages in the window", "maxPerWindow", { type: "number", value: s?.maxPerWindow ?? 1 }),
      field("Window in hours", "windowHours", { type: "number", value: s?.windowHours ?? 24 }),
      field("Authority expires", "expiresAt", { type: "datetime-local", value: localDate }),
      preview,
      field("I approve this standing scope and its limits.", "approved", { type: "checkbox" }),
    ], values => post({ action: "communication-mandate", scope: read(values),
      revision: prior?.revision ?? 0, approved: values.has("approved") }));
    const inspect = el("button", "button button-quiet", "Preview eligibility");
    inspect.type = "button";
    inspect.addEventListener("click", () => {
      const values = new FormData(node);
      void perform(inspect, () => post({ action: "preview-communication-mandate", scope: read(values) }), result => {
        const labels = { permitted: "Permitted example", unknownPermission: "Unknown permission",
          revoked: "Revoked scope", paused: "Fleet paused", lockdown: "Emergency lockdown", expired: "Expired authority" };
        preview.replaceChildren(el("p", "ws-meta", "Illustrative checks only. No message is sent."),
          el("p", "", `${result.example.messageClass} to ${result.example.recipient} from ${result.example.seller}`),
          el("strong", "", result.example.subject), el("p", "", result.example.body),
          ...Object.entries(labels).map(([key, label]) => el("p", "", `${label} · ${result[key].allowed ? "Eligible" : result[key].reasons.join(" ")}`)));
      });
    });
    node.insertBefore(inspect, node.lastElementChild);
    return node;
  }
  function channelForm(r) {
    const previous = channels.filter(c => c.businessId === r.businessId && c.seller === r.seller).at(-1);
    const current = previous?.enabled && previous.revision === r.revision;
    const date = new Date(current ? previous.expiresAt : r.scope.expiresAt);
    const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    return disclosure(el("span", "", "Legal and platform review"),
      el("p", "ws-meta", current ? "Review recorded · " + localTime(previous.expiresAt) : "Current review required before automatic sending."),
      current ? el("p", "", previous.lawfulBasis + " · " + previous.platformBasis) : null,
      form("Save channel review", [
        field("Jurisdiction and lawful basis", "lawfulBasis", { multiline: true, value: current ? previous.lawfulBasis : "", max: 600 }),
        field("Provider rules and supporting evidence", "platformBasis", { multiline: true, value: current ? previous.platformBasis : "", max: 600 }),
        field("Review expires", "expiresAt", { type: "datetime-local", value: localDate }),
        field("I reviewed the applicable law and provider rules for this scope.", "approved", { type: "checkbox" }),
      ], values => post({ action: "communication-channel", businessId: r.businessId, seller: r.seller,
        offerId: r.scope.offerId, revision: r.revision, lawfulBasis: values.get("lawfulBasis"),
        platformBasis: values.get("platformBasis"), expiresAt: new Date(String(values.get("expiresAt"))).getTime(),
        approved: values.has("approved") })),
      current ? action("Revoke channel review", { action: "revoke-communication-channel", businessId: r.businessId, seller: r.seller }) : null);
  }
  mandateSection.replaceChildren(el("h2", "", "Standing communication authority"),
    el("p", "ws-meta", "Existing messages continue to require approval until a scoped mandate is enabled. Recipient permission and all dispatch checks still apply."),
    ...scopes.map(r => disclosure(el("span", "", `${r.businessId} · ${r.seller} · revision ${r.revision}`),
      status(r.enabled ? "Enabled" : "Revoked", r.enabled ? "neutral" : "waiting"),
      scopeForm(r), r.enabled ? channelForm(r) : null, r.enabled ? action("Revoke authority", { action: "revoke-communication-mandate",
        businessId: r.businessId, seller: r.seller, revision: r.revision }) : null)),
    disclosure(el("span", "", "Set up a standing scope"), scopeForm(null)),
    disclosure(el("span", "", "Authority history"), ...state.history.map(r => el("p", "ws-meta",
      `${r.businessId} · ${r.seller} · revision ${r.revision} · ${r.enabled ? "Enabled" : "Revoked"} · ${localTime(r.at)}`))));
}

function fieldGroup(title, ...children) {
  return el("fieldset", "sales-field-group ws-stack-small", el("legend", "", title), ...children);
}

async function perform(control, action, onSuccess) {
  if (busy) return;
  busy = control.disabled = true;
  $("sales-status").textContent = "Working…";
  try {
    const result = await action();
    if (onSuccess) onSuccess(result);
    else await load();
    $("sales-status").textContent = "Saved.";
  } catch (error) {
    $("sales-status").textContent = error.message;
    const revision = { ...connectorRevision };
    await get("/api/connectors").then(connections => updateSharedConnections(connections, revision)).catch(() => {});
  } finally {
    busy = control.disabled = false;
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
        ], values => post({ action: "acknowledge-business-cost", approved: values.has("approved") }))) : null,
      business.mailboxReadPending ? el("div", "sales-message ws-stack-small",
        el("strong", "", "Mailbox read outcome needs review"),
        el("p", "ws-meta", `The ${business.mailboxReadPending.tool} request (${business.mailboxReadPending.operationId}) was not confirmed. No automatic repeat will be sent. Check its charge in Composio; the remaining allowance is held until you record the exact amount.`),
        form("Reconcile mailbox read", [
          field("Confirmed USD charge", "charge", { type: "number", min: "0", step: "0.001", value: "0" }),
          field("I checked Composio usage for this original read.", "approved", { type: "checkbox" }),
        ], values => post({ action: "reconcile-business-mail-read", operationId: business.mailboxReadPending.operationId,
          charge: values.get("charge"), approved: values.has("approved") }))) : null) : null);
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
  const services = Boolean(test?.serviceId);
  const channel = el("select");
  channel.name = "channel";
  for (const [value, label] of [
    ["introductions", "Introductions"], ["partners", "Partners"], ["buyer-requests", "Buyer requests"], ["inbound", "Inbound enquiries"],
  ]) channel.append(new Option(label, value));
  if (services) channel.value = test.channel;
  const start = form(test ? "Approve changed test" : "Start demand test", [
    field("Hypothesis", "hypothesis", { max: 500 }),
    field("Market", "market", { value: state.search.market, max: 80 }),
    el("label", "ws-stack-small", "Acquisition channel", channel),
    services ? el("p", "ws-meta", "Use the digital services approved in Settings.") : (() => {
      const offer = el("select");
      offer.name = "offerVersion";
      for (const [version, terms] of Object.entries(state.auditOfferVersions)) {
        offer.append(new Option(`${aud(terms.amountCents)} · Up to ${terms.rowLimit} rows`, version));
      }
      return el("label", "ws-stack-small", "Audit scope", offer);
    })(),
    field("Owner time limit (minutes)", "timeLimitMinutes", { type: "number", value: "360" }),
    field("Maximum business tool loss (AUD)", "lossLimitAud", { value: services ? "0.00" : "10.00" }),
    el("p", "ws-meta", `Current total business tool allowance: US$${(state.business.allowanceMills / 1000).toFixed(2)}. This test keeps that ceiling.`),
    ...(state.business.connected && state.business.allowanceMills > state.business.reservedMills ? [
      field("Conservative AUD cents per USD 1", "usdRateCents", { type: "number", required: false }),
      field("Dated exchange-rate evidence", "fxEvidence", { required: false, max: 500 }),
      field("Run this test without new paid business tool calls.", "freeOnly", { type: "checkbox", required: false, checked: services }),
    ] : []),
    field("I approve this 14-day test and the existing spending allowance.", "approved", { type: "checkbox" }),
  ], values => post({ action: "restart-demand-test", ...Object.fromEntries(values),
    ...(services ? { serviceOnly: true, offerVersion: "standard" } : {}),
    approved: values.has("approved"), freeOnly: values.has("freeOnly") }));
  const panel = card(
    services ? el("h3", "", "Digital services") : el("div", "ws-section-head", el("h3", "", "First customers"), el("strong", "", `${state.customers} / 10`)),
    services ? el("p", "", test.hypothesis) : test ? el("p", "", `${test.hypothesis} · ${aud(state.auditOfferVersions[test.offerVersion].amountCents)}`) : el("p", "", "No active demand test. Choose a reachable buyer and an offer."),
    test && !services ? el("div", "sales-counts",
      ...[[test.conversations, "Conversations"], [test.offers, "Quotes"], [test.accepted, "Accepted quotes"], [test.paidCustomers, "Paid and accepted"]]
        .map(([value, label]) => metric(String(value), label))) : null,
    test ? el("p", "ws-meta", `${test.minutes} of ${test.timeLimitMinutes} owner minutes · ${test.channel}`) : null,
    test?.offers ? el("p", "ws-meta", `${test.pending} pending quotes · ${test.expired} expired`) : null,
    test?.blocker ? el("p", "", test.blocker) : null);
  if (!test) {
    const setup = disclosure("Set up a demand test", start);
    setup.open = state.business.connected && state.business.allowanceMills > state.business.reservedMills;
    panel.append(setup);
  } else if (test.blocker) panel.append(start);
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
  if (services) return panel;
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

function stage(lead, order) {
  if (lead.stage === "declined") return "Closed";
  if (lead.messages.some(message => ["sending", "unconfirmed"].includes(message.state))) return "Send outcome unconfirmed";
  if (lead.restriction && !lead.orderId) return lead.restriction.label;
  if (permissionExpired(lead)) return "Permission expired";
  if (lead.stage === "invoiced" && order?.state === "reversed") return "Payment reversed";
  if (uncertainAutomaticDelivery(order)) return "Delivery outcome unconfirmed";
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
    delivering: uncertainAutomaticDelivery(order) ? "Delivery outcome unconfirmed" : "Delivery prepared",
    delivered: "Delivered", reversed: "Payment reversed" })[order?.state] ?? "Invoice issued";
}

function uncertainAutomaticDelivery(order) {
  return order?.state === "delivering" && order.automaticDeliveryUncertain === true;
}

function permissionExpired(lead) {
  return lead.stage === "qualified" && (lead.consentExpiresAt ?? (lead.consentAt ?? 0) + 30 * 86400000) <= Date.now();
}

function serviceScope(lead, demand) {
  if (lead.serviceId !== undefined) return lead.serviceId;
  return lead.orderId || lead.orderHistory.length ? null : demand?.serviceId;
}

function leadAttention(lead, order, demand) {
  if (lead.stage === "declined") return null;
  if (lead.messages.some(message => ["sending", "unconfirmed"].includes(message.state))) {
    return [0, "Check unconfirmed email", "Check the original mailbox. Don’t resend this message."];
  }
  if (lead.restriction && !lead.orderId) return null;
  if (permissionExpired(lead)) return [1, "Renew recipient permission", "Record current permission before further outreach."];
  if (order?.state === "reversed") return [1, "Review reversed payment", "Check the invoice before releasing any report."];
  if (uncertainAutomaticDelivery(order)) return [0, "Check original delivery", "The connector may have accepted this report. Check its original receipt before any further send."];
  if (lead.messages.some(message => message.state === "draft" && (!lead.restriction || message.orderId))) return [2, "Review email draft", "Check the exact message and recipient. Sending requires your approval."];
  if (lead.stage === "qualified" && serviceScope(lead, demand)) {
    if (lead.replies.length) return [3, "Review buyer reply", "Check accepted service orders in Settings."];
    if (!lead.serviceId) return null;
  }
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

function leadPanel(lead, connected, orders, demand, outcomes, cardCheckoutEnabled, leads, versions) {
  const history = lead.orderHistory;
  const order = orders.get(lead.orderId);
  const service = serviceScope(lead, demand);
  const attention = leadAttention(lead, order, demand);
  const body = el("div", "ws-stack-small sales-lead-body",
    el("p", "", lead.evidence),
    lead.enquiry ? el("div", "sales-message ws-stack-small",
      el("strong", "", lead.enquiry.subject), el("p", "ws-meta", `From ${lead.enquiry.from}`),
      el("p", "sales-message-text", lead.enquiry.text)) : el("p", "ws-meta", "Public source: ", external(lead.sourceUrl, lead.sourceUrl)),
    el("p", "ws-meta", `Found ${localTime(lead.discoveredAt)}`));
  const expiredPermission = permissionExpired(lead);
  if (lead.restriction) body.prepend(el("p", "ws-meta", lead.restriction.label+". "+lead.restriction.nextAction+"."));
  if (!lead.restriction && (lead.stage === "found" || expiredPermission)) {
    body.append(form(expiredPermission ? "Renew permission" : "Record permission", [
      field("Approved recipient email", "email", { type: "email", max: 254, value: lead.email ?? lead.enquiry?.from }),
      field("Evidence of recipient permission", "consent", { multiline: true, max: 600 }),
      field("Permission expiry date (optional, UTC)", "expiry", { type: "date", required: false }),
      field("The recipient agreed to receive this offer.", "approved", { type: "checkbox" }),
    ], values => post({ action: "qualify", id: lead.id, email: values.get("email"), consent: values.get("consent"), expiry: values.get("expiry"), approved: values.has("approved") })));
  }
  if (lead.email) body.append(el("p", "ws-meta", `${lead.restriction ? "Recorded" : "Approved"} recipient: ${lead.email}`), el("p", "ws-meta", lead.consent));
  if (demand && !demand.blocker) body.append(disclosure("Record buyer evidence",
    form("Record conversation", [field("Recent problem, current solution, budget and deadline", "evidence", { multiline: true, max: 1200 })],
      values => post({ action: "record-demand-evidence", kind: "conversation", leadId: lead.id, evidence: values.get("evidence"), approved: true })),
    form("Record reason lost", [field("Actual objection or reason", "evidence", { multiline: true, max: 1200 })],
      values => post({ action: "record-demand-evidence", kind: "loss", leadId: lead.id, evidence: values.get("evidence"), approved: true }))));
  if (leads.length > 1) {
    const organization = el("select");
    organization.name = "organizationId";
    for (const other of leads.filter(item => item.id !== lead.id)) organization.append(new Option(other.organization, other.id));
    body.append(disclosure("Link same organization",
      form("Confirm organization identity", [
        el("label", "", "Existing organization", organization),
        field("Evidence these contacts belong to the same buyer", "evidence", { max: 1200 }),
        field("I verified the organization identity.", "approved", { type: "checkbox" }),
      ], values => post({ action: "link-demand-organization", leadId: lead.id, ...Object.fromEntries(values), approved: values.has("approved") }))));
  }
  if (!lead.restriction && lead.stage === "qualified" && lead.messages.length === 0) {
    if (service) {
      body.append(lead.serviceId
        ? action("Prepare service offer", { action: "draft", id: lead.id }, "primary")
        : el("p", "ws-meta", "The Chief can match this enquiry to an approved service using buyer evidence."));
    } else body.append(el("p", "ws-meta", "Chief of Staff can draft an offer automatically. You can also use the standard offer."),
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
    if (delivery && uncertainAutomaticDelivery(messageOrder)) {
      item.append(el("p", "ws-meta", "Automatic report delivery outcome is unconfirmed. Check the original connector. Mako will not prepare or send another delivery email."));
      return item;
    }
    if (cardCheckoutEnabled && message.state === "draft" && message.id.startsWith("invoice-") && messageOrder?.state === "awaiting_payment") {
      item.append(form(messageOrder.cardReference ? "Check linked card payment" : "Use card checkout", [
        field("I approve live card checkout for this exact invoice.", "approved", { type: "checkbox" }),
      ], values => post({ action: "card-checkout", id: message.id, approved: values.has("approved") })));
    }
    const allowed = lead.stage === "qualified" || lead.stage === "invoiced" &&
      (message.repeatOffer || message.id.startsWith("invoice-") && messageOrder ||
        delivery && (messageOrder?.state === "queued" || messageOrder?.state === "delivering" && messageOrder.automaticDeliveryUncertain === false) ||
        correction && messageOrder?.state === "delivered");
    if (lead.restriction && !message.orderId && message.state === "draft") return item;
    if (message.actions?.includes("replace")) {
      const replace = () => post({ action: "replace-draft", id: lead.id, draftId: message.id });
      item.append(button(message.staleReplyAnchor ? "Refresh buyer reply" : "Replace outdated draft", event =>
        perform(event.currentTarget, replace, fresh => {
          const replacement = messagePanel(fresh);
          item.replaceWith(replacement);
          const terms = replacement.querySelector(".sales-message-text");
          terms.tabIndex = -1;
          terms.focus();
        }), "quiet"));
    } else if (message.actions?.includes("blocked")) {
      item.append(el("p", "ws-meta", "Review contact permission and offer terms before sending."));
    } else if (message.actions ? message.actions.includes("send") : message.state === "draft" && connected && allowed) {
      item.append(form("Approve and send email", [
        field(`I approve this exact message to ${lead.email}.`, "approved", { type: "checkbox" }),
        ...(!service && demand && !demand.blocker && !message.orderId && !message.repeatOffer ? [
          field(`This is a qualified quote for the exact ${aud(versions[demand.offerVersion].amountCents)} audit scope.`, "qualifiedQuote", { type: "checkbox", required: false }),
          currencyField(message.body.includes("AUD currency") ? "AUD" : "USD"),
        ] : []),
      ], values => post({ action: "send", id: message.id, approved: values.has("approved"), qualifiedQuote: values.has("qualifiedQuote"),
        currency: values.get("currency") ?? undefined })));
    } else if (message.actions ? message.actions.includes("mailbox-needed") : message.state === "draft" && !connected) {
      item.append(el("p", "ws-meta", "Connect the original business mailbox to send this message."));
    }
    if (message.state === "unconfirmed" || message.state === "sending") {
      item.append(el("p", "ws-meta", "Check your sent mail. Mako will not automatically resend an unconfirmed message."));
      if (connected) item.append(action("Check sent mail", { action: "check-sent", id: message.id }));
    }
    return item;
  }
  for (const message of lead.messages) body.append(messagePanel(message));
  for (const reply of lead.replies) {
    body.append(el("div", "sales-message ws-stack-small", el("strong", "", `Reply · ${localTime(reply.receivedAt)}`),
      el("p", "sales-message-text", reply.text)));
  }
  if (service && lead.replies.length) {
    body.append(el("p", "ws-meta", "Review accepted quotes and issue invoices in Settings. ",
      link("Services and orders", "/settings#commercial")));
  }
  const previous = history.at(-1);
  const pending = previous && previous.issuedAt === null;
  const priorReply = lead.replies.find(reply => reply.id === previous?.replyId);
  const freshReplies = lead.replies.filter(reply => !previous ||
    (pending ? reply.id === previous.replyId : reply.receivedAt >= previous.acceptedAt && reply.receivedAt > priorReply?.receivedAt));
  const latest = lead.messages.at(-1);
  const freshRequest = latest?.state === "sent" && freshReplies.some(reply => reply.receivedAt >= latest.sentAt && reply.id !== latest.replyId);
  if (!lead.restriction && !service && lead.stage === "invoiced" && !pending && freshRequest) {
    body.append(disclosure("Prepare a repeat offer",
      el("p", "ws-meta", "Use the original conversation only when the buyer requests another comparison. Monitoring covers one comparison in one prepaid UTC month. No automatic renewal."),
      form("Prepare repeat offer draft", [...offerFields(), currencyField(previous.scope.includes("AUD currency") ? "AUD" : "USD"),
        field("The buyer requested another offer.", "approved", { type: "checkbox" }),
      ], values => post({ action: "draft-repeat", id: lead.id, approved: values.has("approved"), currency: values.get("currency"), ...offerValues(values) }))));
  }
  if (!service && ["qualified", "invoiced"].includes(lead.stage) && freshReplies.length) {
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
          expandable("Approved CSV columns",
            field("Old SKU column", "beforeSku", { value: pinnedContract?.before.sku ?? "sku", max: 120 }),
            field("Old price column", "beforePrice", { value: pinnedContract?.before.price ?? "unit_price", max: 120 }),
            field("New SKU column", "afterSku", { value: pinnedContract?.after.sku ?? "sku", max: 120 }),
            field("New price column", "afterPrice", { value: pinnedContract?.after.price ?? "unit_price", max: 120 })),
        ]),
        field("Old price list", "before", { type: "file" }),
        field("New price list", "after", { type: "file" })),
        fieldGroup("Confirm customer approval",
        field("The customer accepted the scope and price.", "approved", { type: "checkbox" }),
        field("Both exports use identical supplier, selected currency, and unit sizes.", "approvedFiles", { type: "checkbox" })),
      ], async values => {
        const before = values.get("before"), after = values.get("after");
        const selectedVersion = values.get("offerVersion") ?? version;
        if (before.size > 256 * 1024 || after.size > 256 * 1024) throw new Error("Use CSV files under 256 KB each.");
        return post({ action: "invoice", id: lead.id, replyId: values.get("replyId"),
          ...(pending ? { offer: previous.offer, period: previous.period } : offerValues(values)),
           currency: values.get("currency"), offerVersion: selectedVersion, approved: values.has("approved"), approvedFiles: values.has("approvedFiles"), before: await before.text(), after: await after.text(),
           ...(values.has("supplier") ? { contract: { version: 2, supplier: values.get("supplier"), unit: values.get("unit"),
             currency: values.get("currency"), rowLimit: pending ? pinnedContract?.rowLimit ?? versions[selectedVersion].rowLimit : versions[selectedVersion].rowLimit,
             before: { sku: values.get("beforeSku"), price: values.get("beforePrice") },
             after: { sku: values.get("afterSku"), price: values.get("afterPrice") } } } : {}) });
      }));
    create.classList.add("sales-invoice");
    body.append(create);
  }
  if (lead.orderId) {
    body.append(link("Open invoice and confirm payment", "/finance?tab=invoices&agent=chief-of-staff", primary));
    body.append(el("h3", "", "Order history"));
    for (const accepted of history.filter(item => item.issuedAt !== null).reverse()) {
      const report = orders.get(accepted.orderId);
      const row = el("div", "sales-message ws-stack-small",
        el("div", "ws-section-head", el("strong", "", accepted.offer === "monitoring" ? `Monitoring · ${accepted.period} (UTC)` : "Supplier audit"), el("strong", "", aud(accepted.amountCents))),
        el("p", "ws-meta", `${accepted.orderId} · ${orderStage(report)}`));
      row.append(el("p", "ws-meta", `Accepted scope · ${accepted.scope}`));
      if (report?.jobId) row.append(link(`Open job ${report.jobId}`, `/jobs/chief-of-staff/${encodeURIComponent(report.jobId)}`));
      const evidence = report?.catalogEvidence;
      if (evidence) {
        const objective = evidence.objective;
        row.append(
          objective
            ? el("p", "ws-meta", `Objective · ${objective.supplier} · ${objective.unit} · ${objective.currency} · up to ${objective.rowLimit} rows · ${objective.schema.join(", ")}`)
            : el("p", "ws-meta", evidence.contractStatus === "mismatch"
              ? "Objective · Accepted comparison contract mismatch (not verified)"
              : "Objective · Accepted comparison contract unavailable"),
          el("p", "ws-meta", `Accepted inputs · ${evidence.inputFingerprint} · source hash ${evidence.acceptedInputHash ?? "unavailable"}`),
          el("p", "ws-meta", `Expected artifact SHA-256 · ${evidence.expectedArtifactSha256 ?? "unavailable"}`),
          evidence.artifactSha256 ? el("p", "ws-meta", `Pinned artifact SHA-256 · ${evidence.artifactSha256}`) : el("p", "ws-meta", "Pinned artifact · Not available"),
          el("p", "ws-meta", evidence.artifactStatus === "verified" ? "Artifact check · Verified exact match"
            : evidence.artifactStatus === "mismatch" ? "Artifact check · Mismatch (not verified)"
              : evidence.artifactStatus === "unavailable" ? evidence.contractStatus === "mismatch"
                ? "Artifact check · Accepted contract mismatch (not verified)"
                : "Artifact check · Expected evidence unavailable" : "Artifact check · Pending"),
          el("p", "ws-meta", `Expected comparison changes · ${evidence.expectedChangeCount ?? "unavailable"}`),
        );
      }
      for (const outcome of outcomes.filter(item => item.orderId === accepted.orderId)) {
        row.append(el("p", "ws-meta", `${outcome.kind} · ${outcome.minutes} min · ${outcome.evidence}`),
          outcome.nextUpdateOn ? el("p", "ws-meta", `Next update ${outcome.nextUpdateOn}${outcome.followUpPermission ? " · Follow-up requested" : ""}`) : null);
      }
      if (report?.state === "delivered") {
        const latestCorrection = outcomes.filter(item => item.orderId === accepted.orderId &&
          ["correction", "resolved"].includes(item.kind)).at(-1);
        if (latestCorrection?.kind === "correction") row.append(disclosure("Prepare verified correction",
          form("Prepare correction draft", [
            field("Correction evidence", "evidence", { value: latestCorrection.evidence, max: 1200 }),
            field("Corrected old price list", "before", { type: "file" }),
            field("Corrected new price list", "after", { type: "file" }),
            field("The buyer approved these corrected files for the original scope.", "approvedFiles", { type: "checkbox" }),
            field("I approve the requested correction.", "approved", { type: "checkbox" }),
          ], async values => {
            const before = values.get("before"), after = values.get("after");
            if (before.size > 256 * 1024 || after.size > 256 * 1024) throw new Error("Use CSV files under 256 KB each.");
            return post({ action: "draft-correction", id: lead.id, orderId: accepted.orderId, evidence: values.get("evidence"),
              approved: values.has("approved"), approvedFiles: values.has("approvedFiles"), before: await before.text(), after: await after.text() });
          })));
        const kind = el("select");
        kind.name = "kind";
        kind.append(new Option("Feedback", "feedback"), new Option("Correction requested", "correction"), new Option("Correction resolved", "resolved"));
        row.append(disclosure("Record customer outcome",
          form("Save outcome", [
            el("label", "ws-stack-small", "Outcome", kind),
            field("Buyer feedback or correction evidence", "evidence", { multiline: true, max: 1200 }),
            field("Actual support minutes", "minutes", { type: "number", value: "0" }),
            field("Next supplier update", "nextUpdateOn", { type: "date", required: false }),
            field("Evidence of permission for this follow-up", "followUpPermission", { required: false, max: 600 }),
            field("I confirm the actual customer outcome.", "approved", { type: "checkbox" }),
          ], values => post({ action: "record-outcome", id: lead.id, orderId: accepted.orderId,
            ...Object.fromEntries(values), approved: values.has("approved"), requestId: crypto.randomUUID() }))));
      }
      if (lead.stage === "invoiced" && (report?.state === "queued" || report?.state === "delivering" && report.automaticDeliveryUncertain === false) &&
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

let salesRevision = 0;
async function load(onlyNumbers = false) {
  const read = ++salesRevision;
  const revision = { ...connectorRevision };
  const open = new Set([...document.querySelectorAll(".sales-lead[open]")].map(node => node.dataset.leadId));
  if (!document.querySelector(".sales-lead")) open.add(new URLSearchParams(location.search).get("lead"));
  const params = new URLSearchParams({ offset: String(salesOffset) });
  const selected = new URLSearchParams(location.search).get("lead");
  if (selected) params.set("lead", selected);
  const state = await get(`/api/sales?${params}`);
  const { leads, offer } = state;
  if (!onlyNumbers) {
    renderCommunicationMandate(state.communicationMandate, state.communicationChannels);
    let effects = document.getElementById("sales-communication-effects");
    if (!effects) {
      effects = el("section", "ws-stack cloud-glass");
      effects.id = "sales-communication-effects";
      mandateSection.after(effects);
    }
    effects.replaceChildren(el("h2", "", "Communication activity"),
      el("p", "ws-meta", "Exact drafts, authority and recorded outcomes."),
      ...(state.communicationEffects ?? []).slice(0, 100).map(e => disclosure(
        el("span", "", e.spec.recipient + " · " + e.state),
        el("p", "ws-meta", e.spec.businessId + " · " + e.spec.seller + " · revision " + e.revision + " · " + e.id),
        el("strong", "", e.spec.subject), el("pre", "", e.spec.body),
        el("p", "ws-meta", "Evidence · " + JSON.stringify(e.evidence)),
        e.receipt ? el("p", "ws-meta", "Provider receipt · " + e.receipt.id + " · " + e.receipt.threadId) : null,
        ...(e.reasons ?? []).map(reason => el("p", "ws-meta", reason)))),
      ...(state.scopedInboundReviews ?? []).filter(r => !r.reason.startsWith("Sent")).map(r => disclosure(
        el("span", "", "Enquiry · " + r.from), el("p", "", r.subject), el("pre", "", r.text), el("p", "ws-meta", r.reason))));
  }
  const qualified = state.summary.qualified;
  const invoices = state.orders.length;
  const orderMap = new Map(state.orders.map(order => [order.id, order]));
  const paid = state.orders.reduce((sum, order) =>
    sum + (["paid", "queued", "delivering", "delivered"].includes(order.state) ? order.amountCents : 0), 0);
  const drafts = state.summary.drafts;
  if (onlyNumbers) {
    if (busy || read !== salesRevision) return;
    const counts = $("sales-overview").querySelectorAll(".sales-counts .ws-number");
    [state.summary.total, qualified, drafts, invoices].forEach((value,i) => {
      if (counts[i]) metricText(value, counts[i]);
    });
    const receipts = $("sales-overview").querySelector(".sales-receipts");
    if (receipts) metricText(aud(paid), receipts);
    return;
  }
  const next = leads.flatMap(lead => {
    const attention = leadAttention(lead, orderMap.get(lead.orderId), state.experiments[0]);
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
  const emptyPipeline = !state.summary.total && !toolReview && !invoices && !next;
  $("sales-overview").hidden = emptyPipeline;
  if (!emptyPipeline) $("sales-overview").replaceChildren(card(
    el("h2", "", "Pipeline overview"),
    el("section", "sales-next",
      el("div", "ws-stack-small", el("h3", "", nextTitle),
        next && !toolReview ? el("strong", "", next.lead.organization) : null, el("p", "", nextDetail)),
      nextControl),
    el("div", "sales-counts",
      metric(String(state.summary.total), "Prospects recorded"),
      metric(String(qualified), "Qualified contacts"),
      metric(String(drafts), "Prospects with drafts"),
      metric(String(invoices), "Audit invoices issued")),
    el("span", "ar-meta", metricText(aud(paid), el("span", "sales-receipts")), " in confirmed audit and monitoring receipts. See Settings for service orders.")));
  const offerOpen = $("sales-offer")?.open;
  const offerPanel = disclosure(el("span", "", "Supplier price-change audit"),
    el("p", "", offer.scope),
    !state.businessIdentityConfigured ? el("p", "ws-meta", "Set the business identity before issuing invoices. ", link("Billing settings", "/finance?tab=checkout")) : null);
  offerPanel.id = "sales-offer";
  offerPanel.querySelector("summary").append(el("strong", "", aud(offer.amountCents)));
  offerPanel.open = offerOpen ?? false;
  $("sales-demand").replaceChildren(el("h2", "", "Demand and offer"),
    demandPanel(state),
    state.experiments[0]?.serviceId ? link("Services and orders", "/settings#commercial") : offerPanel,
    !state.chiefConfigured ? el("div", "ws-actions", link("Set up Chief of Staff", "/agents/new/chief-of-staff", primary))
      : el("p", "ws-meta", state.automatic ? "Chief of Staff is configured for unattended reviews of new prospects and replies." : "Chief of Staff is not scheduled for automatic work."));
  connectionPanels(state, revision);
  $("sales-leads").replaceChildren(...(leads.length ? leads.map(lead => {
    const account = lead.messages.find(message => message.account)?.account ?? lead.enquiry?.account;
    const canSend = account ? [state.mailbox.connected ? state.mailbox.email : null, state.gmail.connected ? state.gmail.email : null].includes(account)
      : state.mailbox.connected;
    const panel = leadPanel(lead, canSend, orderMap, state.experiments[0], state.outcomes, state.cardCheckoutEnabled, leads, state.auditOfferVersions);
    panel.open = open.has(lead.id);
    return panel;
  }) : [el("p", "ws-meta", emptyPipeline ? "Record permission before contacting anyone." : "No prospects on this page.")]));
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

$("sales-reload").parentElement.addEventListener("action", event => {
  event.detail.waitUntil(perform($("sales-reload"), async () => {}));
});
addEventListener("pagehide", () => {
  for (const input of document.querySelectorAll("#sales-page input[type=password]")) input.value = "";
});
load().then(() => {
  watchVisible(async () => {
    if (busy || $("sales-overview").hidden) return;
    const message = "Sales refresh unavailable. Showing last confirmed figures.";
    try {
      await load(true);
      if ($("sales-status").textContent === message) $("sales-status").textContent = "";
    } catch { if (!$("sales-status").textContent) $("sales-status").textContent = message; }
  });
  $("sales-status").textContent = "";
  if (location.hash === "#brave-connection") $("brave-connection")?.scrollIntoView({ block: "start" });
}).catch(error => {
  $("sales-status").textContent = error.message;
  $("sales-page").setAttribute("aria-busy", "false");
});
