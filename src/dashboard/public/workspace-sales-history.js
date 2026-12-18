import { aud, el, get, localTime } from "./workspace-ui.js";
import { action as button, disclosure, meta } from "./workspace-library.js";
import { $, post, field, form, action } from "./workspace-sales-controls.js";
export function orderStage(order) {
  return ({ awaiting_payment: "Awaiting bank payment", paid: "Paid · report pending", queued: "Paid · report queued",
    delivering: "Delivery prepared", delivered: "Delivered", reversed: "Payment reversed" })[order?.state] ?? "Invoice issued";
}

export function offerFields() {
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

export function offerValues(values) {
  const offer = values.get("offer") ?? "audit";
  return { offer, period: offer === "monitoring" ? values.get("period") : null };
}

export function currencyField(value = "USD") {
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

export const historyReaders = new WeakMap();

export function organizationHistory(lead) {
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

export function organizationLink(lead, page) {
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

export function agreementControls(row, lead, order, flags) {
  if (order.agreementText) row.append(disclosure("Accepted terms", el("p", "sales-message-text", order.agreementText)));
  else row.append(el("p", "ws-meta", "No terms revision recorded. Review the original agreement."));
  for (const renewal of order.renewals) {
    row.append(disclosure(`Renewed terms · ${localTime(renewal.acceptedAt)}`, el("p", "sales-message-text", renewal.agreementText)));
  }
  if (!flags.includes("prepare-renewal") && !flags.includes("wait-renewal") && !flags.includes("record-renewal")) return;
  const key = { id: lead.id, orderId: order.orderId };
  row.append(el("p", "ws-meta", order.agreementStatus === "revised" ? "Terms changed. Obtain renewed agreement before further work."
    : "Confirm updated terms for this order before further work. The files, price and payment stay the same."));
  const quote = lead.messages.find(message => message.id === order.renewalQuoteId && message.quoteExpiresAt > Date.now());
  const reply = quote && lead.replies.find(item => item.id === order.renewalReplyId);
  if (flags.includes("record-renewal") && reply) {
    row.append(form("Record renewed agreement", [
      el("p", "sales-message-text", reply.text),
      field("The buyer accepted these updated terms for this order.", "approved", { type: "checkbox" }),
    ], values => post({ action: "renew-agreement", ...key, replyId: reply.id, approved: values.has("approved") })));
  } else if (flags.includes("wait-renewal") && quote) {
    row.append(el("p", "ws-meta", quote.state === "sent" ? "Waiting for the buyer to reply with the acceptance line." : "Review the updated terms email above."));
  } else row.append(action("Prepare updated terms", { action: "draft-renewal", ...key }));
}

export function requestedAt(values, name = "requestedAt") {
  const value = values.get(name);
  return value ? Date.parse(value) : undefined;
}
