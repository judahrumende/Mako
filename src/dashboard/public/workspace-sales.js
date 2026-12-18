import { $, post, field, form, perform, action, external, reveal, configureSalesControls } from "./workspace-sales-controls.js";
import { historyReaders } from "./workspace-sales-history.js";
import { leadPanel } from "./workspace-sales-lead.js";
import { aud, el, get, link, localTime, primary } from "./workspace-ui.js";
import { action as button, allocation, card, disclosure, field as inputField, grow, meta, metric, notice, row as inline, status } from "./workspace-library.js";
import { braveConnectionPanel, gmailConnectionPanel, gmailReturnNotice, gmailStatusLabel } from "./workspace-connectors.js";

const stylesheet = el("link");
stylesheet.rel = "stylesheet";
stylesheet.href = "/work.css";
document.head.append(stylesheet);

const demandSection = el("div", "ws-stack-small");
demandSection.id = "sales-demand";
$("sales-pipeline").after(demandSection, $("sales-connections"));

let salesOffset = 0;
// The connection targets are rendered after the sales request. Consume the
// fragment before creating them so WebKit cannot scroll to it after a user
// has already moved to another part of the page.
const connectionTargets = ["#brave-connection", "#gmail-connection"];
const connectionFragment = connectionTargets.includes(location.hash) ? location.hash : "";
// Keep the disclosure target on this history entry across reload and back.
const savedTarget = history.state?.salesConnectionTarget;
const connectionTarget = connectionFragment || (!location.hash && connectionTargets.includes(savedTarget) ? savedTarget : "");
let connectionNavigationInterrupted = false;
if (connectionFragment) {
  const url = new URL(location.href);
  url.hash = "";
  history.replaceState({ ...history.state, salesConnectionTarget: connectionFragment }, "", url);
  for (const event of ["pointerdown", "keydown", "wheel", "touchstart", "popstate", "hashchange"]) {
    window.addEventListener(event, () => { connectionNavigationInterrupted = true; }, { once: true, passive: true });
  }
}
let gmailNotice = gmailReturnNotice();
const connectionLocation = location.href;
const connectionScrollY = window.scrollY;
const connectionBodyScrollTop = document.body.scrollTop;
let sharedPanels;
const connectorRevision = { brave: 0, gmail: 0 };
addEventListener("pagehide", () => {
  for (const input of document.querySelectorAll("[data-connector-secret]")) input.value = "";
});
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
    mail.open = connectionTarget === "#gmail-connection" || !state.gmail.connected && search.configured;
    const legacy = disclosure("Existing Brave and Gmail connections",
      el("p", "ws-meta", "Manage the fleet's shared Brave Search connection separately from sales discovery. Existing Gmail mailboxes remain available for their sales conversations."),
      brave, business.connected ? null : searchSection, mail);
    legacy.id = "legacy-sales-connections";
    legacy.open = ["#brave-connection", "#gmail-connection"].includes(connectionTarget) || state.brave.configured || state.gmail.connected;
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
    const attention = lead.available.attention;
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
  const container = $("sales-leads");
  const existing = new Map([...container.querySelectorAll(":scope > .sales-lead")].map(node => [node.dataset.leadId, node]));
  const panels = leads.map(lead => {
    const signature = JSON.stringify([lead, state.experiments[0], state.outcomes, state.auditOfferVersions, state.orders, state.mailbox]);
    const prior = existing.get(lead.id);
    if (prior?.salesSignature === signature) return prior;
    const panel = leadPanel(lead, orderMap, state.experiments[0], state.outcomes, state, state.auditOfferVersions);
    panel.salesSignature = signature;
    panel.open = open.has(lead.id);
    if (prior?.contains(focused) && focused === prior.querySelector("summary")) {
      panel.restoreSummaryFocus = true;
    }
    return panel;
  });
  if (!panels.length) {
    container.replaceChildren(el("p", "ws-empty", "No prospects yet. Enable business discovery or add an opt-in referral."));
  } else {
    // Keep unchanged disclosures mounted while a refresh completes.
    const keep = new Set(panels);
    for (const child of [...container.children]) if (!keep.has(child)) child.remove();
    panels.forEach((panel, index) => {
      if (container.children[index] !== panel) container.insertBefore(panel, container.children[index] ?? null);
      if (panel.restoreSummaryFocus) panel.querySelector("summary").focus({ preventScroll: true });
    });
  }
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

configureSalesControls({ load, updateSharedConnections, connectorRevision });
$("sales-reload").addEventListener("click", () => perform($("sales-reload"), async () => {}));
addEventListener("pagehide", () => {
  for (const input of document.querySelectorAll("#sales-page input[type=password]")) input.value = "";
});
load().then(() => {
  $("sales-status").textContent = "";
  if (connectionFragment && !connectionNavigationInterrupted &&
      location.href === connectionLocation && window.scrollY === connectionScrollY &&
      document.body.scrollTop === connectionBodyScrollTop) {
    $(connectionFragment.slice(1))?.scrollIntoView({ block: "start", behavior: "instant" });
  }
}).catch(error => {
  $("sales-status").textContent = error.message;
  $("sales-page").setAttribute("aria-busy", "false");
});
