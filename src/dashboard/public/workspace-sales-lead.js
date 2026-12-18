import { createMessagePanel } from "./workspace-sales-message.js";
import { appendAcceptance } from "./workspace-sales-acceptance.js";
import { appendOrderHistory } from "./workspace-sales-orders.js";
import { el, localTime } from "./workspace-ui.js";
import { disclosure, notice, status } from "./workspace-library.js";
import { post, field, form, action, external } from "./workspace-sales-controls.js";
import { organizationHistory, organizationLink, requestedAt } from "./workspace-sales-history.js";
export function leadPanel(lead, orders, demand, outcomes, page, versions) {
  const available = lead.available;
  const has = action => available.actions.includes(action);
  const attention = available.attention;
  const bounce = lead.notices.findLast(item => item.kind === "bounce");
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
  const expiredPermission = available.permissionExpired;
  const sender = lead.enquiry?.account ?? lead.messages.find(message => message.account)?.account ?? lead.consentSender ?? page.mailbox.email;
  const sentQuote = lead.messages.some(message => message.state === "sent");
  if (has("qualify")) {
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
  if (has("demand-evidence")) body.append(disclosure("Record buyer evidence",
    form("Record conversation", [field("Recent problem, current solution, budget and deadline", "evidence", { multiline: true, max: 1200 })],
      values => post({ action: "record-demand-evidence", kind: "conversation", leadId: lead.id, evidence: values.get("evidence"), approved: true })),
    form("Record reason lost", [field("Actual objection or reason", "evidence", { multiline: true, max: 1200 })],
      values => post({ action: "record-demand-evidence", kind: "loss", leadId: lead.id, evidence: values.get("evidence"), approved: true }))));
  if (has("link") && page.summary.total > 1) body.append(organizationLink(lead, page));
  if (has("draft")) {
    body.append(el("p", "ws-meta", "Chief of Staff can draft an offer automatically. You can also use the standard offer."),
      action("Prepare standard offer", { action: "draft", id: lead.id }, "primary"),
      action("Prepare AUD price list offer", { action: "draft", id: lead.id, currency: "AUD" }));
  }
  const messagePanel = createMessagePanel(lead, orders, sender, demand, versions);
  for (const message of lead.messages) body.append(messagePanel(message));
  for (const reply of lead.replies) {
    body.append(el("div", "sales-message ws-stack-small", el("strong", "", `Reply · ${localTime(reply.receivedAt)}`),
      el("p", "sales-message-text", reply.text)));
  }
  appendAcceptance(body, lead, demand, versions);
  appendOrderHistory(body, lead, orders, outcomes, sender);
  if (has("close")) body.append(action(lead.orderId ? "Stop contact" : "Close prospect", { action: "decline", id: lead.id }));
  const details = disclosure(el("span", "", lead.organization), body);
  details.classList.add("sales-lead");
  const summary = details.querySelector("summary");
  summary.append(status(available.stage, attention ? "attention" : "neutral"));
  summary.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    event.preventDefault();
    summary.focus({ preventScroll: true });
  });
  summary.addEventListener("click", event => {
    event.preventDefault();
    details.open = !details.open;
  });
  details.id = `sales-${lead.id}`;
  details.dataset.leadId = lead.id;
  return details;
}
