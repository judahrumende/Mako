import { aud, el, localTime, supplierUploads } from "./workspace-ui.js";
import { action as button, disclosure, grow, notice, row as inline, status } from "./workspace-library.js";
import { post, field, form, perform, action } from "./workspace-sales-controls.js";
import { currencyField, requestedAt } from "./workspace-sales-history.js";

export function createMessagePanel(lead, orders, sender, demand, versions) {
  const available = lead.available;
  return function messagePanel(message, replacementFlags) {
    const item = el("div", "sales-message ws-stack-small",
      inline(grow(el("strong", "", message.subject)), message.state === "sending" ? status("Unconfirmed", "waiting") : status(message.state)),
      el("p", "sales-message-text", message.body));
    const flags = replacementFlags ?? available.messages[message.id] ?? [];
    const includes = flag => flags.includes(flag);
    const delivery = message.kind === "delivery";
    const correction = message.kind === "correction";
    const messageOrder = orders.get(message.orderId);
    if (message.orderId) item.prepend(el("p", "ws-meta", `Order ${message.orderId}`));
    if (includes("set-due-date")) {
      item.append(form("Save quote payment due date", [
        field("Proposed payment due date (UTC)", "dueDate", { type: "date", value: message.quoteDueDate ?? "" }),
      ], values => post({ action: "set-quote-due-date", id: lead.id, draftId: message.id, dueDate: values.get("dueDate") })));
    }
    if (includes("blocked")) {
      item.append(status("Sending blocked", "attention"));
      return item;
    }
    if (includes("card-checkout")) {
      item.append(form(messageOrder.cardReference ? "Check linked card payment" : "Use card checkout", [
        field("I approve live card checkout for this exact invoice.", "approved", { type: "checkbox" }),
      ], values => post({ action: "card-checkout", id: message.id, approved: values.has("approved") })));
    }
    if (includes("regenerate") || includes("review-correction")) {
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
    } else if (includes("replace")) {
      const replace = () => post({ action: "replace-draft", id: lead.id, draftId: message.id });
      const showReplacement = (control, { id, body }) => {
        const replacement = messagePanel({ ...message, id, body, staleOffer: false, staleReplyAnchor: false }, flags.filter(flag => flag !== "replace"));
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
    } else if (includes("obsolete-terms")) {
      item.append(el("p", "ws-meta", "These terms are no longer current."));
    } else if (includes("send")) {
      const purpose = message.kind === "quote" ? "renewal" : message.kind;
      const needsRequest = includes("request-proof");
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
    } else if (includes("mailbox-needed")) {
      item.append(el("p", "ws-meta", "Connect the original business mailbox to send this message."));
    }
    if (message.state === "unconfirmed" || message.state === "sending") {
      item.append(el("p", "ws-meta", "Check your sent mail. Archipelago will not automatically resend an unconfirmed message."));
      if (includes("check-sent")) item.append(action("Check sent mail", { action: "check-sent", id: message.id }));
    }
    return item;
  };
}
