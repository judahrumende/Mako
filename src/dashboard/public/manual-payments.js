import { askDecision } from "./command-entry.js";
import { metricText } from "./workspace-dom.js";
import { watchVisible, get } from "./workspace-ui.js";
import { agentIdFromLocation } from "./workspace-agent-id.js";
import { action as button, disclosure, field as inputField, label, row as inline, status as badge } from "./workspace-library.js";

const $ = selector => document.querySelector(selector);
const agent = agentIdFromLocation();
const endpoint = agent ? `/api/payments/${encodeURIComponent(agent)}` : "/api/payments";
const status = $("#payment-status");
const dollars = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", currencyDisplay: "code" });
const money = cents => dollars.format(cents / 100);
let draftId = crypto.randomUUID();
let saving = false;
let savedBudget;

function element(tag, text) {
  const result = document.createElement(tag);
  if (text !== undefined) result.textContent = text;
  return result;
}

function formField(label, name, attributes = {}) {
  if (attributes.type === "checkbox") {
    const checkbox = element("label", label);
    checkbox.append(Object.assign(element("input"), { name, required: true, ...attributes }));
    return checkbox;
  }
  const field = inputField(label, attributes);
  const input = field.querySelector("input");
  Object.assign(input, { name, required: true, ...attributes });
  return field;
}

function control(label, action, primary = false) {
  if (action) return button(label, action, primary ? "primary" : "quiet");
  const submit = element("button", label);
  submit.type = "submit";
  submit.className = primary ? "button button-primary" : "button button-quiet";
  return submit;
}

async function request(payload) {
  if (!payload) return get(endpoint);
  const response = await fetch(endpoint, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

async function save(payload, message, trigger) {
  if (saving) return;
  saving = true;
  if (trigger) trigger.disabled = true;
  try {
    await request(payload);
    if (payload.action === "issue") {
      draftId = crypto.randomUUID();
      $("#payment-invoice-form").reset();
    }
    status.textContent = message;
    await load();
    if (trigger && !trigger.isConnected) {
      status.tabIndex = -1;
      status.focus({ preventScroll: true });
    }
  } catch (error) {
    status.textContent = error.message;
    status.tabIndex = -1;
    status.focus({ preventScroll: true });
  } finally {
    if (trigger) trigger.disabled = false;
    saving = false;
  }
}

function fields(form) {
  return Object.fromEntries(new FormData(form));
}

function onForm(form, action, message, payload = values => values) {
  form.addEventListener("submit", event => {
    event.preventDefault();
    try {
      const values = payload(fields(form));
      const changedBudget = action === "budget" && savedBudget?.configured &&
        Object.entries(values).some(([key,value]) => savedBudget[key] !== value);
      if (changedBudget && !confirm("Change the saved spending limits for the entire workspace?")) return;
      void save({ action, ...values, ...(changedBudget ? { confirmed: true } : {}) }, message, event.submitter);
    } catch (error) {
      status.textContent = error.message;
    }
  });
}

function cents(value) {
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(value)) throw new Error("Enter a dollar amount with at most two decimal places.");
  const [whole, fraction = ""] = value.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

function purchaseRow(row, budget) {
  const article = element("article");
  const labels = { pending: "Needs approval", approved: "Reserved", paid: "Paid", declined: "Closed" };
  const ratio = row.expectedRevenueCents / row.amountCents;
  const tones = { pending: "attention", approved: "waiting", paid: "success", declined: "neutral" };
  article.append(element("h4", row.merchant), inline(label(metricText(money(row.actualCents ?? row.amountCents))), badge(labels[row.status], tones[row.status])),
    element("p", row.reason), element("p", `Agent estimate: ${money(row.expectedRevenueCents)} in new receipts (${ratio.toFixed(2)}× cost).`));
  if (row.status === "paid" && row.actualCents !== row.amountCents) {
    article.append(element("p", `Approved estimate: ${money(row.amountCents)}. The budget uses the actual payment.`));
  }
  const actions = element("div");
  actions.className = "payment-actions";
  article.append(actions);
  if (row.status === "pending") {
    const blocked = budget.revenueCents === null ? "Payment records are incomplete. Available funds could not be checked."
      : row.amountCents > budget.availableCents ? "This costs more than the available budget."
      : row.expectedRevenueCents * 100 < row.amountCents * budget.minimumReturnPercent ? "Estimated return is below your minimum." : "";
    if (blocked) article.append(element("p", blocked));
    const approve = control("Approve and reserve", event =>
      save({ id: row.id, action: "approved" }, "Purchase approved and funds reserved.", event.currentTarget), true);
    approve.disabled = Boolean(blocked);
    const ask = askDecision("purchase", row.id);
    if (ask) actions.append(ask);
    actions.append(approve, control("Decline", event =>
      save({ id: row.id, action: "declined" }, "Purchase declined.", event.currentTarget)));
  }
  if (row.status === "approved") {
    const link = element("a", `Open ${new URL(row.checkout).hostname} checkout`);
    link.href = row.checkout;
    link.className = "button button-quiet";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    actions.append(link);
    article.append(element("p", "Pay yourself by card or Apple Pay if offered. If the total exceeds the approved price, stop before paying."));
    const form = element("form");
    form.append(formField("Actual total paid (AUD)", "actual", { inputMode: "decimal" }), control("Record payment", null, true),
      control("Cancel unpaid purchase", event =>
        save({ id: row.id, action: "declined" }, "Reservation released.", event.currentTarget)));
    onForm(form, "paid", "Purchase recorded as paid.", values => ({ id: row.id, actualCents: cents(values.actual) }));
    article.append(form);
  }
  return article;
}

function invoiceRow(invoice) {
  const recipient = String(invoice.recipient ?? "");
  const at = recipient.lastIndexOf("@");
  const suffix = recipient.includes(".") ? recipient.slice(recipient.lastIndexOf(".")) : "";
  const maskedRecipient = at > 0 ? `${recipient[0]}***@***${suffix}` : `${recipient.slice(0, 1)}***`;
  const uncertainAutomaticDelivery = invoice.state === "delivering" && invoice.connectorId !== "manual";
  const recipientDisplay = uncertainAutomaticDelivery ? maskedRecipient : recipient;
  const labels = { awaiting_payment: "Awaiting payment", reversed: "Payment reversed", paid: "Paid · Work not queued", queued: "Paid · Work queued",
    delivering: invoice.connectorId === "manual" ? "Delivery prepared · receipt missing" : "Delivery outcome unconfirmed", delivered: "Delivered" };
  const { bank, invoiceId } = invoice;
  const copy = invoice.invoiceText?.replaceAll(recipient, recipientDisplay) ?? [
    `Invoice ${invoiceId}`, `To: ${recipientDisplay}`, "Work: Agreed report services", `Amount due: ${money(invoice.amountCents)}`,
    ...(invoice.cardReference ? [`Payment: Order-linked card checkout ${invoice.cardReference}. Open Billing.`] :
      [`Bank: Westpac`, `Account name: ${bank.name}`, `BSB: ${bank.bsb}`, `Account number: ${bank.accountNumber}`, `Payment reference: ${invoiceId}`]),
  ].join("\n");
  const preview = element("pre", copy);
  const details = disclosure(`${recipientDisplay} · ${money(invoice.amountCents)} · ${labels[invoice.state]}`,
    preview, control("Copy invoice", async () => {
    try {
      await navigator.clipboard.writeText(copy);
      status.textContent = "Invoice copied. Send it to your customer.";
    } catch {
      status.textContent = "Select and copy the invoice text.";
    }
  }));
  if (new URLSearchParams(location.search).get("invoice") === invoiceId) details.open = true;
  if (invoice.state === "awaiting_payment" && !invoice.cardReference) {
    const form = element("form");
    const checkbox = formField("I matched the deposit and reference in Westpac", "confirmed", { type: "checkbox" });
    checkbox.className = "payment-check";
    form.append(formField("Westpac transaction identifier", "statementId", { maxLength: 128 }),
      formField("Amount received (AUD)", "amount", { inputMode: "decimal" }),
      formField("Deposit date", "date", { type: "date" }), checkbox, control("Confirm deposit", null, true));
    onForm(form, "confirm", "Deposit confirmed. Report work is queued.", values =>
      ({ ...values, id: invoice.id, confirmed: values.confirmed === "on" }));
    details.append(form);
  }
  if (invoice.state === "queued" || invoice.state === "delivering") {
    const delivery = element("div");
    if (invoice.state === "delivering" && invoice.connectorId !== "manual") {
      delivery.append(element("p", `Order ${invoice.id} may have reached ${recipientDisplay} through ${invoice.connectorId}, but no receipt was recorded. Check that original delivery in the connector before any further send. This screen will not resend it.`));
      details.append(delivery);
      return details;
    }
    if (invoice.state === "delivering") {
      delivery.append(element("p", `The report is prepared for ${recipientDisplay}; no delivery receipt is recorded. Review this report, send it once, then record the sent message receipt.`));
    }
    details.append(control(invoice.state === "delivering" ? "Review prepared report" : "Prepare report for delivery", async event => {
      const trigger = event.currentTarget;
      trigger.disabled = true;
      try {
        const { recipient, artifact } = await request({ action: "prepare-delivery", id: invoice.id });
        const form = element("form");
        form.append(formField("Sent message ID or delivery reference", "receipt", { maxLength: 512 }),
          control("Record delivery", null, true));
        onForm(form, "record-delivery", "Delivery recorded.", values => ({ ...values, id: invoice.id }));
        delivery.replaceChildren(element("p", `Review the report and send it to ${recipient}.`), element("pre", artifact), form);
        form.elements.receipt.focus();
      } catch (error) {
        status.textContent = error.message;
        trigger.disabled = false;
      }
    }), delivery);
  }
  if (invoice.state === "paid") {
    details.append(control("Retry queuing report", event => save({ action: "retry", id: invoice.id },
      "Report work is queued.", event.currentTarget), true));
  }
  if (invoice.state !== "awaiting_payment" && invoice.state !== "reversed" && !invoice.cardReference) {
    const form = element("form");
    const checkbox = formField("Remove this deposit from recorded revenue", "confirmed", { type: "checkbox" });
    checkbox.className = "payment-check";
    form.append(element("p", "Only for full Westpac refunds or mistaken confirmations. Reversing a record won’t move money or undo work."),
      formField("Reason for reversal", "reason", { maxLength: 500 }), checkbox, control("Reverse recorded deposit", null));
    onForm(form, "reverse", "Deposit reversed. Available budget updated.", values =>
      ({ ...values, id: invoice.id, confirmed: values.confirmed === "on" }));
    details.append(disclosure("Reverse a deposit", form));
  }
  return details;
}

let paymentRevision = 0;
let recordsKey;
async function load(background = false) {
  const revision = ++paymentRevision;
  const { bank, budget, orders, purchases } = await request();
  savedBudget = budget;
  if (revision !== paymentRevision || (background && saving)) return;
  const key = JSON.stringify([budget, orders, purchases]);
  if (background && (recordsKey === key || document.querySelector("#purchase-rows :focus, #invoice-rows :focus, #invoice-rows details[open], #purchase-rows details[open]"))) return;
  recordsKey = key;
  if (!background) {
    const bankForm = $("#payment-bank-form").elements;
    bankForm.name.value = bank?.name ?? "";
    bankForm.bsb.value = bank?.bsb ?? "";
    bankForm.accountNumber.value = bank?.accountNumber ?? "";
    const budgetForm = $("#payment-budget-form").elements;
    budgetForm.seed.value = (budget.seedCents / 100).toFixed(2);
    budgetForm.reserve.value = (budget.reserveCents / 100).toFixed(2);
    budgetForm.reinvestPercent.value = budget.reinvestPercent;
    budgetForm.minimumReturnPercent.value = budget.minimumReturnPercent;
  }
  const funds = $("#purchase-budget");
  if (budget.revenueCents === null) {
    funds.textContent = "Available funds could not be checked because payment records are incomplete.";
  } else {
    const [available, reserve] = funds.querySelectorAll(".ws-number");
    funds.replaceChildren(metricText(money(budget.availableCents), available), " available fleet-wide. ",
      budget.reserveShortfallCents ? "Cash is " : "",
      metricText(money(budget.reserveShortfallCents || budget.reserveCents), reserve),
      budget.reserveShortfallCents ? " below the reserve." : " protected.");
  }
  const ranked = [...purchases].sort((a, b) => {
    const priority = { approved: 0, pending: 1, paid: 2, declined: 2 };
    return priority[a.status] - priority[b.status] ||
      (a.status === "pending" && b.status === "pending" ? b.expectedRevenueCents / b.amountCents - a.expectedRevenueCents / a.amountCents : 0);
  });
  $("#purchase-rows").replaceChildren(...(ranked.length ? ranked.map(row => purchaseRow(row, budget)) : [element("p", "No purchase requests yet.")]));
  const purchase = new URLSearchParams(location.search).get("purchase");
  const selected = $("#purchase-rows").children[ranked.findIndex(row => row.id === purchase)];
  if (selected && !background) {
    selected.tabIndex = -1;
    selected.focus();
  }
  $("#invoice-rows").replaceChildren(...(orders.length ? orders.map(invoiceRow) : [element("p", "No invoices yet.")]));
  if (status.textContent === "Loading payment records…") status.textContent = "";
}

if (status && (agent || location.pathname === "/finance")) {
  onForm($("#payment-bank-form"), "bank", "Bank details saved.");
  onForm($("#payment-budget-form"), "budget", "Spending limits saved.", values => ({
    seedCents: cents(values.seed), reserveCents: cents(values.reserve), reinvestPercent: Number(values.reinvestPercent),
    minimumReturnPercent: Number(values.minimumReturnPercent),
  }));
  onForm($("#payment-invoice-form"), "issue", "Invoice created. Open it to copy the payment instructions.", values =>
    ({ ...values, id: draftId, optedIn: values.optedIn === "on" }));
  void load().catch(error => { status.textContent = error.message; });
  watchVisible(async () => {
    if (saving || status.textContent === "Loading payment records…") return;
    const unavailable = "Payment refresh unavailable. Showing last confirmed records.";
    try {
      await load(true);
      if (status.textContent === unavailable) status.textContent = "";
    } catch { if (!status.textContent) status.textContent = unavailable; }
  });
}
