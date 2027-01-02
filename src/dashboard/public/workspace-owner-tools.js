import { el, get, link, localTime } from "./workspace-ui.js";
import { action as button, disclosure, status as badge } from "./workspace-library.js";
import { braveConnectionPanel, braveStatusLabel, gmailConnectionPanel, gmailStatusLabel } from "./workspace-connectors.js";

const post = (url, body) => get(url, {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body), signal: AbortSignal.timeout(120_000),
});
const usd = mills => `US$${(mills / 1000).toFixed(mills % 10 ? 3 : 2)}`;
const field = (label, control) => el("label", "ws-stack-small", label, control);
const input = (value = "", options = {}) => Object.assign(el("input"), {
  value, autocomplete: "off", required: true, ...options,
});
const check = (label, checked = false) => {
  const control = input("", { type: "checkbox", checked, required: false });
  return { control, label: el("label", "payment-check", control, label) };
};
const external = (label, href) => Object.assign(link(label, href), { target: "_blank", rel: "noopener noreferrer" });

export function ownerCapability(sales, bank) {
  const blockers = [];
  if (!sales) blockers.push("Business tool and mailbox status is unavailable.");
  else {
    const { business, search, brave, gmailConnection } = sales;
    const demand = search.demandTest;
    const managed = business.connected;
    if (!demand || demand.blocker) blockers.push(demand?.blocker ?? "A bounded demand test needs approval.");
    if (managed) {
      if (!business.enabled) blockers.push("Managed business discovery is not enabled.");
      const ceiling = Math.min(business.allowanceMills, demand?.businessCeilingMills ?? business.allowanceMills);
      if (ceiling - business.reservedMills < business.costs.search) blockers.push("An approved business search allowance is needed.");
      if (business.pending || business.mailboxReadPending || business.mailboxPending) blockers.push("A business tool operation needs review.");
      if (!business.mailboxActive) blockers.push("A confirmed active business inbox is needed.");
      if (business.pollError) blockers.push("The last business inbox check failed.");
      if (business.allowanceMills - business.reservedMills < business.costs.send) blockers.push("An approved email allowance is needed.");
    } else {
      if (brave.state !== "connected" || !search.enabled) blockers.push("Sales discovery needs an enabled business or Brave Search connection.");
      if (gmailConnection.state !== "connected") blockers.push("A verified business mailbox is needed.");
    }
    if (!sales.businessIdentityConfigured) blockers.push("Invoice business identity and GST treatment need confirmation.");
  }
  if (!bank) blockers.push("Bank receiving details are not saved.");
  return { ready: blockers.length === 0, blockers };
}

export function ownerTools(container, { onUpdate, onBusy, saveDraft, gmailNotice = "" }) {
  let sales;
  let busy = false;
  let revision = 0;
  const status = el("p", "ws-meta");
  status.setAttribute("role", "status");
  status.tabIndex = -1;
  const panels = el("div", "ws-stack-small");
  container.replaceChildren(panels, status);
  container.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.isComposing && event.target.matches("input:not([type=checkbox])")) event.preventDefault();
  });

  function update(next) {
    sales = next;
    onUpdate(next);
  }

  async function refresh({ render = true } = {}) {
    const request = ++revision;
    let next;
    try { next = await get("/api/sales"); } catch {}
    if (request !== revision) return sales;
    update(next);
    if (render) renderPanels();
    return sales;
  }

  async function perform(action) {
    if (busy) return;
    busy = true;
    onBusy(true);
    panels.inert = true;
    status.textContent = "Saving business settings…";
    let error;
    try { await action(); } catch (failure) { error = failure; }
    try {
      await refresh();
      status.textContent = error ? `${error.message} Check the saved state before trying again.`
        : sales ? "Saved. Current state checked." : "Save returned, but the current state is unavailable. Check again before continuing.";
    } finally {
      panels.inert = false;
      busy = false;
      onBusy(false);
    }
    status.focus();
  }

  function action(label, fields, body, url = "/api/sales") {
    return button(label, () => {
      for (const control of fields) {
        if (!control.reportValidity()) {
          const details = control.closest("details");
          if (details) details.open = true;
          control.focus();
          return;
        }
      }
      const payload = body();
      for (const control of fields) if (control.type === "password") control.value = "";
      void perform(() => post(url, payload));
    });
  }

  function businessPanel({ business, search }) {
    const heading = el("h3", "", "Business tools");
    heading.tabIndex = -1;
    const panel = el("section", "ws-panel ws-stack-small",
      el("div", "ws-section-head", heading, badge(business.connected ? "Connected" : "Not connected", business.connected ? "success" : undefined)),
      el("p", "", "One Composio connection enables Tavily public search and a dedicated AgentMail inbox. Contacts and commercial messages still need owner approval."));
    const key = input("", { type: "password", maxLength: 512, spellcheck: false });
    key.dataset.connectorSecret = "";
    const connect = disclosure(business.connected ? "Reconnect project" : "Connect Composio",
      el("p", "ws-meta", "Use a Composio project with Instant Tools enabled. Your credentials stay private on this computer."),
      external("Open Composio", "https://dashboard.composio.dev/"),
      field("Composio project API key", key),
      el("p", "ws-meta", "Connecting checks project access. Reconnecting an existing inbox can check provider access and report charges."),
      action("Connect business tools", [key], () => ({ action: "connect-business", key: key.value })));
    panel.append(connect);
    connect.open = !business.connected;
    if (!business.connected) return panel;

    const market = input(business.market, { maxLength: 80 });
    const allowance = input((Math.max(business.allowanceMills, Math.ceil(business.reservedMills / 10) * 10) / 1000).toFixed(2),
      { inputMode: "decimal", maxLength: 6, pattern: "[0-9]{1,3}(\\.[0-9]{1,2})?" });
    const enabled = check("Enable one public search per UTC day once a demand test is approved.", business.enabled);
    const approved = check("I approve this business tool allowance and the published rates.");
    approved.control.required = true;
    const settings = disclosure("Market and USD allowance",
      el("p", "ws-meta", `Published rates: ${usd(business.costs.inbox)} per month for one inbox, ${usd(business.costs.search)} per search and ${usd(business.costs.send)} per email. No automatic renewal or top-up.`),
      field("Target market or region", market), field("Total business tool allowance (USD)", allowance),
      enabled.label, approved.label,
      action("Save business tool allowance", [market, allowance, approved.control], () => ({
        action: "configure-business", market: market.value, allowance: allowance.value, enabled: enabled.control.checked, approved: approved.control.checked,
      })));
    settings.open = !business.allowanceMills;
    panel.append(el("p", "", `${usd(business.reservedMills)} reserved at published rates of ${usd(business.allowanceMills)} approved.`),
      el("p", "ws-meta", `${usd(business.reportedMills)} reported by the provider. ${business.unreportedCalls} completed paid calls have no reported charge.`),
      settings);

    const inbox = el("div", "owner-tool-group ws-stack-small",
      el("div", "ws-section-head", el("strong", "", "Dedicated inbox"),
        badge(business.mailboxActive ? "Active" : business.mailboxPending || business.pending?.operation === "Renew inbox" ? "Unconfirmed" : "Not active")));
    if (business.email) inbox.append(el("p", "", business.email));
    if (business.expiresAt) inbox.append(el("p", "ws-meta", `${business.mailboxActive ? "Active until" : "Last expiry"} ${localTime(business.expiresAt)}.`));
    if (business.mailboxPending || business.pending?.operation === "Renew inbox") {
      inbox.append(el("p", "ws-meta", "A previous inbox request is unconfirmed. Check it instead of buying another."),
        action("Check inbox request", [], () => ({ action: "recover-business-inbox" })));
    } else if (!business.mailboxActive && !business.pending && (!search.demandTest || search.demandTest.blocker)) {
      inbox.append(el("p", "ws-meta", "Approve an active, funded demand test before purchasing the inbox."),
        link("Review demand test", "#owner-demand-test"));
    } else if (!business.mailboxActive && !business.pending) {
      const charge = check(`I approve the ${usd(business.costs.inbox)} one-month inbox charge.`);
      charge.control.required = true;
      const create = action(business.email ? "Renew business inbox" : "Create business inbox", [charge.control], () => ({
        action: business.email ? "renew-business-inbox" : "provision-business-inbox", approved: charge.control.checked,
      }));
      create.disabled = business.reservedMills + business.costs.inbox > business.allowanceMills;
      inbox.append(el("p", "ws-meta", create.disabled ? "Save a sufficient business tool allowance before buying an inbox."
        : "An inbox receives enquiries and replies. It does not authorize sending messages."),
        charge.label, create);
    }
    if (business.pollError) inbox.append(el("p", "ws-meta", "The last inbox check failed."),
      action("Check enquiries and replies", [], () => ({ action: "check-replies" })));
    panel.append(inbox);
    if (business.pending) panel.append(el("p", "ws-form-error", `${business.pending.operation} is unresolved. Reserved costs remain allocated. Review the provider's usage before approving further spending.`));
    if (business.mailboxReadPending) panel.append(el("p", "ws-form-error",
      `Mailbox read ${business.mailboxReadPending.operationId} is unresolved. It will not be repeated automatically; review its charge in Sales.`),
      link("Review mailbox read", "/work?view=sales"));
    return panel;
  }

  function sharedPanel(state) {
    const refreshState = () => {
      void refresh({ render: false }).then(latest => {
        if (latest) shared.querySelector("summary").textContent =
          `Shared tools · Brave ${braveStatusLabel(latest.brave.state).toLowerCase()} · Gmail ${gmailStatusLabel(latest.gmailConnection.state).toLowerCase()}`;
      });
    };
    const brave = braveConnectionPanel(state.brave, refreshState);
    const gmail = gmailConnectionPanel(state.gmailConnection, { destination: "setup", notice: gmailNotice, onUpdate: refreshState,
      onAuthorize: () => {
        if (container.closest("[hidden]")) return false;
        saveDraft();
        return true;
      },
    });
    gmailNotice = "";
    const shared = el("details", "ws-panel ar-details",
      el("summary", "", `Shared tools · Brave ${braveStatusLabel(state.brave.state).toLowerCase()} · Gmail ${gmailStatusLabel(state.gmailConnection.state).toLowerCase()}`),
      el("div", "ws-stack-small",
        el("p", "ws-meta", "Reuse existing shared connections for ordinary research and authorized email. Existing sales conversations stay in their original mailbox."),
        brave, gmail));
    shared.open = Boolean(state.brave.configured || state.gmailConnection.configured || gmail.querySelector("[role=status]")?.textContent.startsWith("Gmail authorization"));
    if (!state.business.connected) {
      const market = input(state.search.market, { maxLength: 80 });
      const enabled = check("Enable one daily Brave sales discovery request, subject to the approved demand test.", state.search.enabled);
      shared.append(el("div", "owner-tool-group ws-stack-small",
        field("Legacy sales market", market), enabled.label,
        el("p", "ws-meta", "Connect Brave first. Brave billing remains separate from the local request limit."),
        action("Save sales discovery settings", [market], () => ({ action: "save-search", market: market.value, enabled: enabled.control.checked }))));
    }
    return shared;
  }

  function demandPanel(state) {
    const current = state.search.demandTest;
    if (current) return el("section", "ws-panel ws-stack-small", el("div", "ws-section-head", el("h3", "", "Demand test"),
      badge(current.blocker ? "Needs review" : "Approved", current.blocker ? "attention" : "success")),
      el("p", "ws-meta", current.hypothesis),
      current.blocker ? el("div", "ws-stack-small", el("p", "", current.blocker),
        external("Review business costs and approvals", "/finance?tab=growth")) : el("p", "ws-meta", "The existing approved test remains in effect."));
    const { business, search } = state;
    if (!search.enabled) return el("section", "ws-panel ws-stack-small", el("h3", "", "Demand test"),
      el("p", "ws-meta", "Enable business discovery first, then approve an initial bounded test. You can launch with research only instead."));
    const hypothesis = input("Australian suppliers will consider a scoped price-change audit.", { maxLength: 500 });
    const time = input("360", { type: "number", min: "15", max: "360", step: "1" });
    const loss = input("10.00", { inputMode: "decimal", pattern: "[0-9]{1,7}(\\.[0-9]{1,2})?" });
    const approved = check("I approve this 14-day demand test and the existing tool allowance.");
    approved.control.required = true;
    const remaining = business.connected && business.allowanceMills > business.reservedMills;
    const rate = input("", { type: "number", min: "1", max: "100000", step: "1" });
    const evidence = input("", { maxLength: 500 });
    const controls = [hypothesis, time, loss, approved.control, ...(remaining ? [rate, evidence] : [])];
    return el("details", "ws-panel ar-details", el("summary", "", "Approve a bounded demand test"),
      el("div", "ws-stack-small",
        el("p", "ws-meta", `Market: ${search.market}. The standard supplier audit test may begin daily discovery while setup is still open. No recipient permission or sale is inferred. The test stops at its existing time and offer limits.`),
        field("Hypothesis", hypothesis), field("Owner time limit (minutes)", time), field("Maximum tool loss (AUD)", loss),
        ...(remaining ? [
          el("p", "ws-meta", `The remaining ${usd(business.allowanceMills - business.reservedMills)} tool allowance must fit your approved AUD funds and loss limit. Enter a conservative, dated conversion rate.`),
          field("AUD cents per USD 1", rate), field("Dated exchange-rate evidence", evidence),
        ] : []), approved.label,
        action("Approve demand test", controls, () => ({
          action: "restart-demand-test", hypothesis: hypothesis.value, market: search.market,
          channel: "introductions", timeLimitMinutes: time.value, lossLimitAud: loss.value,
          offerVersion: "standard", usdRateCents: rate.value, fxEvidence: evidence.value, approved: approved.control.checked,
        }))));
  }

  function identityPanel(state) {
    if (state.businessIdentityConfigured) return el("section", "ws-panel ws-stack-small",
      el("div", "ws-section-head", el("h3", "", "Invoice identity"), badge("Confirmed", "success")),
      el("p", "ws-meta", "The saved legal business identity and GST treatment will be used for invoices."));
    const name = input("", { maxLength: 120 });
    const abn = input("", { maxLength: 15, inputMode: "numeric" });
    const contact = input("", { maxLength: 240 });
    for (const control of [name, abn, contact]) control.dataset.connectorSecret = "";
    const gst = el("select");
    gst.append(new Option("Select GST treatment", ""), new Option("Not registered for GST", "not-registered"), new Option("Registered · taxable service", "registered-taxable"));
    gst.required = true;
    const approved = check("I confirm the business identity and invoice tax treatment.");
    approved.control.required = true;
    return el("details", "ws-panel ar-details", el("summary", "", "Confirm invoice identity"),
      el("div", "ws-stack-small", el("p", "ws-meta", "Required before issuing real customer invoices. Use your own legal business details."),
        field("Legal business name", name), field("ABN", abn), field("Business contact details", contact),
        field("GST treatment", gst), approved.label,
        action("Save invoice identity", [name, abn, contact, gst, approved.control], () => ({
          action: "save-business-identity", name: name.value, abn: abn.value, contact: contact.value, gst: gst.value, approved: approved.control.checked,
        }), "/api/onlinepay")));
  }

  function renderPanels() {
    if (!sales) {
      panels.replaceChildren(el("div", "ws-panel ws-stack-small",
        el("p", "", "Business tool status could not be checked."),
        button("Check tools again", () => refresh())));
      return;
    }
    const demand = demandPanel(sales);
    demand.id = "owner-demand-test";
    panels.replaceChildren(businessPanel(sales), sharedPanel(sales), demand, identityPanel(sales));
  }

  return { refresh };
}
