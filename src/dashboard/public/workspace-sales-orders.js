import { aud, el, link, localTime, primary, supplierUploads } from "./workspace-ui.js";
import { downloadJob, reportFormats } from "./job-export.js";
import { action as button, disclosure } from "./workspace-library.js";
import { post, field, form, perform, action } from "./workspace-sales-controls.js";
import { orderStage, agreementControls, requestedAt } from "./workspace-sales-history.js";

export function appendOrderHistory(body, lead, orders, outcomes, sender) {
  const history = lead.orderHistory;
  const available = lead.available;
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
        agreementControls(row, lead, accepted, available.orders[accepted.orderId] ?? []);
        if (available.orders[accepted.orderId]?.includes("cancel")) row.append(disclosure("Record cancellation",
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
        if (available.orders[accepted.orderId]?.includes("download")) {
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
            if (!available.orders[accepted.orderId]?.includes("manual-correction")) {
              row.append(el("p", "ws-meta", "Review the original order and recipient before delivery."));
              return;
            }
            row.append(el("p", "ws-meta", `Too large for email. Download the files for manual delivery to ${lead.email}. A download does not send or confirm delivery.`));
            downloads(`${title}: `, revision);
          });
        }
        const latestCorrection = outcomes.filter(item => item.orderId === accepted.orderId &&
          ["correction", "resolved"].includes(item.kind)).at(-1);
        if (available.orders[accepted.orderId]?.includes("correct") && latestCorrection) row.append(disclosure("Prepare verified correction",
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
        if (available.orders[accepted.orderId]?.includes("outcome")) row.append(disclosure("Record customer outcome",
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
      if (available.orders[accepted.orderId]?.includes("delivery")) {
        row.append(action("Prepare verified report email", { action: "draft-delivery", id: lead.id, orderId: accepted.orderId }, "primary"));
      }
      body.append(row);
    }
  }
}
