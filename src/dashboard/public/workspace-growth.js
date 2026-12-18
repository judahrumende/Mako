import { aud, el, get, link, primary, proposalPath, quiet, supplierUploads } from "./workspace-ui.js";
import { action, card, disclosure, field as inputField, grow, label, meta, metric, row as inline, status as badge } from "./workspace-library.js";

const stages = ["Set up", "First cash", "Repeat paid work", "Digital products", "Recurring software"];
const post = body => get("/api/growth", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

function field(label, name, type = "text", value = "") {
  if (type === "checkbox") return el("label", "payment-check",
    Object.assign(el("input"), { type, name, value, required: true, autocomplete: "off" }), label);
  const wrapper = inputField(label, { type, value });
  const input = wrapper.querySelector("input");
  Object.assign(input, { name, required: true, autocomplete: "off" });
  if (type === "number") Object.assign(input, { min: "0", step: "1" });
  if (type === "file") input.accept = ".csv,text/csv";
  return wrapper;
}

export async function loadGrowth(root) {
  const status = el("p", "ws-meta", "Loading growth evidence…");
  status.setAttribute("role", "status");
  root.replaceChildren(status);
  async function refresh() {
    const state = await get("/api/growth");
    function form(title, fields, makePayload) {
      const control = el("button", primary, title);
      control.type = "submit";
      const node = el("form", "ws-stack-small", ...fields, field("I confirm these records and this exact action.", "approved", "checkbox"), control);
      node.addEventListener("submit", async event => {
        event.preventDefault();
        control.disabled = true;
        status.textContent = "Saving…";
        try {
          const values = new FormData(node);
          const result = await post({ ...await makePayload(values), approved: values.has("approved") });
          await refresh();
          if (result.artifact || result.result) {
            const content = result.artifact ?? JSON.stringify(result.result, null, 2);
            const url = URL.createObjectURL(new Blob([content], { type: "application/json" }));
            const download = link("Download verified result", url, quiet);
            download.download = `${result.order.id}.json`;
            status.replaceChildren("Saved. ", download);
          } else status.textContent = "Saved.";
        } catch (error) {
          status.textContent = error.message;
        } finally {
          control.disabled = false;
        }
      });
      return node;
    }
    const row = (name, value) => inline(grow(name), label(value));
    const stage = el("ol", "ws-growth-stages", ...stages.map((name, index) => {
      const item = el("li", "", el("span", "ws-growth-stage-mark"), el("span", "", name));
      if (index === state.stage) item.setAttribute("aria-current", "step");
      const met = index === 0 && state.configured || index === 1 && state.acceptedCents > 0;
      if (met) item.dataset.met = "true";
      if (met && index !== state.stage) item.append(el("span", "ws-meta", "Verified"));
      return item;
    }));
    stage.setAttribute("aria-label", "Current growth stage");
    const summary = card(
      meta("Next gate"),
      el("h2", "", stages[state.stage]),
      el("p", "", state.nextAction),
      el("div", "ws-actions", link(state.configured ? "Open sales" : "Set up operating funds", state.configured ? "/work?view=sales" : "/finance?tab=purchases", primary)),
      stage,
      el("div", "ws-growth-funds ws-stack-small",
        metric(state.configured ? aud(state.availableCents) : "Not configured", "Available operating funds"),
        row("Protected reserve", aud(state.reserveCents)),
        state.configured && state.reserveShortfallCents > 0 ? row("Reserve shortfall", aud(state.reserveShortfallCents)) : null,
        row("Reinvestment committed or spent", aud(state.growthCommittedCents)),
        row("Available reinvestment", aud(state.growthAvailableCents))),
      !state.reconciled ? badge("Reconcile costs and obligations to confirm contribution.", "waiting") : null);
    const progress = disclosure("Customer progress and contribution",
      row("Accepted paid work", aud(state.acceptedCents)),
      state.gstCents ? row("GST on accepted work", aud(state.gstCents)) : null,
      state.cardFeesCents ? row("Merchant processing fees", aud(state.cardFeesCents)) : null,
      link("Review Profit and order contribution", "/finance", quiet),
      row("First customers", `${state.customers} / 10`),
      state.customerCorrections ? row("Customer corrections", state.customerCorrections) : null,
      state.dueFollowUps ? row("Requested follow-ups due", state.dueFollowUps) : null,
      state.renewalCohort.due ? row("Due renewals paid and accepted", `${state.renewalCohort.renewed} / ${state.renewalCohort.due}`) : null,
      row("Customers with repeat paid periods", state.repeatCustomers));
    const acceptance = state.orders.filter(order => order.paid && order.deliveryReceipt && !order.accepted).map(order =>
      disclosure(`Record acceptance · ${order.invoiceId} · ${aud(order.amountCents)}`,
        form("Record accepted delivery", [
          field("Stable organization identifier", "customerId"),
          field("Customer acceptance evidence", "evidence"),
          field("Actual direct cash cost (AUD cents)", "deliveryCostCents", "number"),
          ...(order.gstCents === null ? [field("Actual GST included in original invoice (AUD cents, 0 if none)", "legacyGstCents", "number"),
            field("Original invoice GST evidence", "taxEvidence")] : []),
        ], values => ({ action: "accept", id: order.id, customerId: values.get("customerId"),
          evidence: values.get("evidence"), deliveryCostCents: Number(values.get("deliveryCostCents")),
          ...(order.gstCents === null ? { legacyGstCents: Number(values.get("legacyGstCents")), taxEvidence: values.get("taxEvidence") } : {}) }))));
    const taxReviews = state.missingTax.map(reference => disclosure(`Review invoice GST · ${reference}`,
      form("Confirm original tax treatment", [field("Actual GST included (AUD cents, 0 if none)", "gstCents", "number"),
        field("Original invoice GST evidence", "evidence")], values => ({ action: "resolve-tax", reference,
          gstCents: Number(values.get("gstCents")), evidence: values.get("evidence") }))));
    const costs = ["cashExpensesCents", "laborCents", "holdsCents", "otherCommitmentsCents"];
    const reconcile = disclosure("Reconcile costs and obligations",
      el("p", "ws-meta", "Enter actual AUD costs to date. Verify USD conversions with your bank. Include economic labor, other tax and refund holds, and unpaid commitments. Exclude recorded purchases, worker costs and separately recorded merchant fees. Invoice GST is already reserved."),
      form("Save reconciliation", [
        field("Verified bank and expense evidence", "evidence", "text", state.review?.evidence),
        ...costs.map((name, index) => field(["Additional cash expenses", "Economic labor", "Tax and refund holds", "Other outstanding commitments"][index] + " (AUD cents)", name, "number", state.review?.[name] ?? "")),
        (() => {
          const rate = field("Conservative AUD cents per USD 1 (optional)", "usdRateCents", "number", state.review?.usdRateCents ?? "");
          rate.querySelector("input").required = false;
          return rate;
        })(),
      ], values => ({ action: "reconcile", evidence: values.get("evidence"),
        usdRateCents: values.get("usdRateCents") ? Number(values.get("usdRateCents")) : null,
        ...Object.fromEntries(costs.map(name => [name, Number(values.get(name))])) })));
    const target = el("select");
    target.name = "target";
    target.append(new Option("Shared costs", "shared"));
    for (const reference of state.costReferences) {
      target.append(new Option(`${reference} · delivery or labour`, reference),
        new Option(`${reference} · acquisition`, `acquisition:${reference}`));
    }
    const assignment = target.cloneNode(true);
    const existing = el("select");
    existing.name = "sourceId";
    for (const cost of state.costSources.filter(cost => !cost.target)) {
      existing.append(new Option(`${cost.sourceId} · ${aud(cost.amountCents)}`, cost.sourceId));
    }
    for (const test of state.experimentEconomics) target.append(new Option(test.hypothesis, `test:${test.id}`));
    const category = el("select", "", new Option("Cash expense", "cash"), new Option("Economic labor", "labor"));
    category.name = "category";
    const economics = disclosure("Customer and agent economics",
      el("p", "ws-meta", "Accepted payments and recorded costs don’t show final profit. Shared and unallocated costs are separate."),
      row("Unallocated cash expenses", aud(state.unallocatedCash)),
      row("Unallocated economic labor", aud(state.unallocatedLabor)),
      row("Paid purchases", aud(state.unallocatedPurchases)),
      state.reconciled && existing.options.length ? form("Assign an existing cost", [
        meta("Link a paid purchase or acquisition test to an order or shared costs without recording another expense."),
        el("label", "", "Existing cost", existing), el("label", "", "Assign to", assignment),
        field("Attribution evidence", "evidence"),
      ], values => ({ action: "assign-cost", ...Object.fromEntries(values) })) : null,
      ...state.agentEconomics.map(agent => el("div", "sales-message ws-stack-small", el("strong", "", agent.agentId),
        row("Accepted work", aud(agent.acceptedCents)))),
      ...state.customerEconomics.map(customer => el("div", "sales-message ws-stack-small", el("strong", "", customer.customerId),
        row("Accepted work", aud(customer.acceptedCents)))),
      ...state.economics.map(order => el("div", "sales-message ws-stack-small", el("strong", "", order.reference),
        row("Accepted payment", aud(order.acceptedCents)), row("Direct cost", aud(order.directCostCents)),
        row("Attributed labor", aud(order.attributedLaborCents)),
        row("Recorded owner minutes", order.ownerMinutes))),
      ...state.experimentEconomics.map(test => el("div", "sales-message ws-stack-small", el("strong", "", test.hypothesis),
        row("Market and channel", `${test.market} · ${test.channel}`),
        row("Funnel", `${test.metrics.research} research · ${test.metrics.buyerRequests} requests · ${test.metrics.permissionedOrganizations} permissioned · ${test.metrics.respondedOrganizations} responses · ${test.metrics.conversations} conversations · ${test.metrics.offers} offers · ${test.metrics.acceptedQuotes} accepted quotes`),
        row("Paid demand", `${test.metrics.acceptedSales} accepted sales · ${test.metrics.repeatBuyers} repeat buyers`),
        row("Refunds", `${test.metrics.refundedOrders} orders · ${test.metrics.refundsCents === null ? "Amount unconfirmed" : aud(test.metrics.refundsCents)}`),
        row("Accepted customers", test.customers), row("Acquisition costs attributed", aud(test.acquisitionCents)),
        row("Owner acquisition minutes", test.ownerMinutes),
        row("Cost per new paying customer", test.acquisitionCostPerCustomerCents === null ? "Unconfirmed" : aud(test.acquisitionCostPerCustomerCents)),
        row("Experiment costs", test.costs.complete ? "Reconciled" : "Incomplete · contribution unconfirmed"),
        row("Contribution before shared costs", test.contributionBeforeSharedCostsCents === null ? "Unconfirmed" : aud(test.contributionBeforeSharedCostsCents)),
        row("Approved limits", `${test.limits.minutes}/${test.limits.timeLimitMinutes} owner minutes · ${test.limits.lossLimitCents === null ? "no separate cash-loss cap" : aud(test.limits.lossLimitCents)} loss cap · Business tools: US$${(test.limits.businessCeilingMills / 1000).toFixed(3)} ceiling (${test.limits.businessToolFunding === "free" ? "free / zero-tool pilot" : test.limits.businessToolFunding === "exhausted" ? "paid allowance exhausted" : test.limits.businessToolFunding === "available" ? "eligible" : test.limits.businessToolFunding === "blocked" ? "blocked" : "eligibility unknown"})`),
        row("Recommendation", `${test.recommendation.action}: ${test.recommendation.reason}`))),
      disclosure("Provider charge sources",
        state.providerCosts === null ? el("p", "ws-meta", "Provider costs unavailable.") :
          el("p", "ws-meta", "Verify the bank rate. Round each net model charge and the net tool total up to the next AUD cent. After credits, reconcile again and reallocate corrected amounts."),
        state.toolCost ? row("PROVIDER:TOOLS", state.toolCost.amountCents === null ? "Unconfirmed" : aud(state.toolCost.amountCents)) : null,
        ...((state.providerCosts ?? []).slice(-100).map(source => el("div", "sales-message ws-stack-small",
          el("p", "", `${source.agentId} · ${source.provider} · ${source.costNanos === null ? "Charge unresolved" : `US$${(source.costNanos / 1e9).toFixed(6)}`}`),
          el("p", "ws-meta", source.sourceId), source.worker ? meta("Already included in Worker costs.") :
            row(source.target, source.amountCents === null ? "Unconfirmed" : aud(source.amountCents)))))),
      state.reconciled && target.options.length ? form("Allocate a reconciled cost", [
        meta("Assign each receipt or time record once. Record acquisition, delivery and Owner labour separately, including verified zero costs. Exclude purchases, Worker costs and processor fees."),
        field("Unique transaction or time record ID", "sourceId"), el("label", "", "Order or acquisition test", target),
        el("label", "", "Cost type", category), field("Actual AUD cents", "amountCents", "number"),
        field("Verified expense or labor evidence", "evidence"),
      ], values => ({ action: "allocate-cost", ...Object.fromEntries(values), amountCents: Number(values.get("amountCents")) })) : null);
    const allocations = state.workers.map(worker => {
      const { agentId, jobId } = worker;
      const proposal = link("View originating proposal", proposalPath(jobId), quiet);
      const amounts = [
        row("Funding reference", worker.reference),
        row("Approved ceiling", aud(worker.amountCents)), row("Confirmed cost", aud(worker.actualCents)),
        row("Remaining commitment", aud(worker.closedAt === null ? Math.max(0, worker.amountCents - worker.actualCents) : 0)),
      ];
      if (worker.releasedAt !== null) return disclosure(`Retired Worker approval · ${agentId}`, ...amounts, proposal);
      return disclosure(`Worker allocation · ${agentId}`, ...amounts, proposal,
        form("Record cumulative worker cost", [field("Verified bank charge evidence", "evidence"),
          field("Confirmed cumulative AUD cost (cents)", "actualCents", "number", worker.actualCents)],
        values => ({ action: "worker-cost", agentId, jobId, evidence: values.get("evidence"),
          actualCents: Number(values.get("actualCents")) })),
        worker.closedAt === null ? form("Close completed worker commitment", [
          field("Verified final charges and fulfillment evidence", "evidence"),
          field("Confirmed final AUD cost (cents)", "actualCents", "number", worker.actualCents),
        ], values => ({ action: "close-worker", agentId, jobId, evidence: values.get("evidence"),
          actualCents: Number(values.get("actualCents")) })) : null);
    });
    const methods = disclosure("All 17 revenue methods", ...state.methods.map(method =>
      el("div", "ws-stack-small", el("div", "ws-section-head", el("strong", "", `${method.priority}. ${method.name}`),
        method.blocker ? badge("Waiting", "waiting") : badge("Eligible")), meta(method.blocker ?? "Review actual demand and approved funding."))));
    const pilotForms = [];
    for (const kind of ["product", "monitoring"]) {
      if (!(kind === "product" ? state.productPreorderReady : state.softwareReady)) continue;
      pilotForms.push(disclosure(kind === "product" ? "Record digital kit preorder · AUD 39" : "Record monitoring period · AUD 249",
        form("Issue agreed invoice", [
          field("Stable order ID", "id"), field("Organization identifier", "customerId"), field("Buyer email", "buyerEmail", "email"),
          field("Independent organization and buyer agreement evidence", "customerEvidence"),
          ...(kind === "product" ? [field("Redistribution rights confirmed", "rightsConfirmed", "checkbox"),
            field("Refundable preorder terms agreed", "refundableTermsAgreed", "checkbox")] :
            [field("UTC billing month", "period", "month"), field("Agreed supplier scope", "scope"), field("Funded design partner evidence", "designPartnerEvidence")]),
        ], values => ({ ...Object.fromEntries(values), action: "issue", kind, ownerConfirmed: true,
          rightsConfirmed: values.has("rightsConfirmed"), refundableTermsAgreed: values.has("refundableTermsAgreed") }))));
    }
    const pilots = state.pilots.map(pilot => disclosure(`${pilot.reference} · ${aud(pilot.amountCents)} · ${pilot.state}`,
      el("p", "ws-meta", `${pilot.kind === "product" ? "Synthetic CSV kit" : `Monitoring · ${pilot.period} · ${pilot.usageCount}/4 comparisons`} · ${pilot.customerId}`),
      !pilot.activePaid && pilot.state === "pending" ? form("Confirm exact bank receipt", [
        field("Bank statement identifier", "statementId"), field("AUD amount", "amountAud", "text", (pilot.amountCents / 100).toFixed(2)),
        field("Bank deposit date", "date", "date"),
      ], values => ({ ...Object.fromEntries(values), action: "settle", id: pilot.id })) : null,
      pilot.activePaid && pilot.cancelledAt === null && pilot.kind === "product" ? form("Release verified kit", [],
        () => ({ action: "fulfill", id: pilot.id })) : null,
      pilot.activePaid && pilot.cancelledAt === null && pilot.kind === "monitoring" ? form("Run authorized comparison", [
        field("Request ID", "requestId"), field("Customer input approval evidence", "inputEvidence"),
        field("Before CSV", "before", "file"), field("After CSV", "after", "file"),
      ], async values => ({ action: "compare", id: pilot.id, requestId: values.get("requestId"),
        customerId: pilot.customerId, scope: pilot.scope, inputsAuthorized: true, inputEvidence: values.get("inputEvidence"),
        ...await supplierUploads(values) })) : null,
      pilot.activePaid && !pilot.accepted && pilot.cancelledAt === null &&
        (pilot.kind === "product" ? pilot.fulfilled : pilot.usageCount && pilot.period < new Date().toISOString().slice(0, 7))
        ? form("Record customer acceptance", [field("Customer acceptance evidence", "evidence"),
            field("Actual direct cash cost (AUD cents)", "deliveryCostCents", "number"),
            field("Actual GST included (AUD cents, 0 if none)", "gstCents", "number")],
        values => ({ action: "accept-pilot", id: pilot.id, evidence: values.get("evidence"),
           deliveryCostCents: Number(values.get("deliveryCostCents")), gstCents: Number(values.get("gstCents")) })) : null,
      pilot.activePaid ? form("Record actual bank reversal or refund", [field("Actual reversal evidence", "reason")],
        values => ({ action: "reverse", id: pilot.id, reason: values.get("reason") })) : null,
      !pilot.fulfilled && pilot.cancelledAt === null ? form("Cancel pilot", [], () => ({ action: "cancel", id: pilot.id })) : null));
    root.replaceChildren(status, summary, ...acceptance, ...taxReviews, reconcile, progress, economics, ...allocations, methods,
      el("h2", "", "Paid pilots"),
      ...(pilotForms.length || pilots.length ? [...pilotForms, ...pilots] :
        [el("p", "ws-empty", "Product and software pilots unlock after verified demand and sufficient funds.")]));
  }
  try {
    await refresh();
    status.textContent = "";
  } catch (error) {
    status.replaceChildren(error.message, " ", action("Try again", () => loadGrowth(root), "quiet"));
  }
}
