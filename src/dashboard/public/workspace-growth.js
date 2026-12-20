import { watchVisible, aud, el, get, link, primary, proposalPath, quiet } from "./workspace-ui.js";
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
  let revision = 0;
  let signature;
  let edited = false;
  root.addEventListener("input", () => { edited = true; });
  async function refresh(background = false) {
    const id = ++revision;
    const state = await get("/api/growth");
    const key = JSON.stringify(state, (name, value) => name === "checkedAt" ? undefined : value);
    if (id !== revision || (background && (edited || key === signature || root.contains(document.activeElement) || root.querySelector("details[open]")))) return;
    signature = key;
    edited = false;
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
      el("div", "ws-actions", link(state.configured ? "Open sales" : "Set up operating funds", state.configured ? "/jobs/sales" : "/finance?tab=purchases", primary)),
      stage,
      el("div", "ws-growth-funds ws-stack-small",
        metric(state.configured ? aud(state.availableCents) : "Not configured", "Available operating funds"),
        row("Verified profit", state.financial.verifiedProfitCents === null ? "Unconfirmed" : aud(state.financial.verifiedProfitCents)),
        row("Protected reserve", aud(state.reserveCents)),
        state.configured && state.reserveShortfallCents > 0 ? row("Reserve shortfall", aud(state.reserveShortfallCents)) : null,
        row("Reinvestment committed or spent", aud(state.growthCommittedCents)),
        row("Available reinvestment", aud(state.growthAvailableCents))),
      !state.reconciled ? badge("Reconcile costs and obligations to confirm contribution.", "waiting") : null);
    const progress = disclosure("Customer progress and contribution",
      row("Accepted paid work", aud(state.acceptedCents)),
      state.gstCents ? row("GST on accepted work", aud(state.gstCents)) : null,
      state.cardFeesCents ? row("Merchant processing fees", aud(state.cardFeesCents)) : null,
      row("Contribution", state.reconciled ? aud(state.contributionCents) : "Needs reconciliation"),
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
    function purposeSelect(choices) {
      const select = el("select", "ar-input", new Option("Select a purpose", ""));
      select.name = "purpose";
      select.required = true;
      select.setAttribute("aria-label", "Cost purpose");
      select.options[0].disabled = true;
      for (const [value, text] of choices) select.append(new Option(text, value));
      return select;
    }
    const purposes = [["delivery", "Delivery"], ["support", "Support"], ["acquisition", "Acquisition"], ["shared", "Shared"]];
    const purpose = purposeSelect(purposes);
    const target = el("select", "ar-input");
    target.name = "target";
    target.required = true;
    target.setAttribute("aria-label", "Cost target");
    function updateTargets() {
      target.replaceChildren(new Option("Select a target", ""));
      target.options[0].disabled = true;
      if (purpose.value === "shared") target.append(new Option("Shared costs", "shared"));
      if (purpose.value === "acquisition") {
        for (const test of state.experimentEconomics) target.append(new Option(test.hypothesis, `test:${test.id}`));
      }
      if (["delivery", "support"].includes(purpose.value)) {
        const orders = new Set([...state.economics.map(order => order.reference), ...state.pilots.map(pilot => pilot.reference)]);
        for (const order of orders) target.append(new Option(order, order));
      }
      target.disabled = !purpose.value;
      if (target.options.length === 2) target.selectedIndex = 1;
    }
    purpose.addEventListener("change", updateTargets);
    updateTargets();
    const selectField = (name, select) => el("label", "ar-field", label(name), select);
    const costReviews = state.costAllocations.filter(cost => !cost.purpose).map(cost => {
      const classification = purposeSelect(purposes.filter(([value]) =>
        cost.target === "shared" ? value === "shared" : cost.target.startsWith("test:") ? value === "acquisition" :
          ["delivery", "support"].includes(value)));
      return disclosure(`Unclassified cost · ${cost.sourceId}`,
        meta(`${cost.target} · ${cost.category} · ${aud(cost.amountCents)}`),
        el("p", "ws-meta", cost.evidence),
        form("Classify cost", [selectField("Cost purpose", classification)],
          values => ({ action: "allocate-cost", sourceId: cost.sourceId, target: cost.target,
            category: cost.category, amountCents: cost.amountCents, evidence: cost.evidence, purpose: values.get("purpose") })));
    });
    const category = el("select", "ar-input", new Option("Cash expense", "cash"), new Option("Economic labor", "labor"));
    category.name = "category";
    category.setAttribute("aria-label", "Cost type");
    const economics = disclosure("Customer and agent economics",
      el("p", "ws-meta", "Accepted payments and recorded costs don’t show final profit. Shared and unallocated costs are separate."),
      row("Unallocated cash expenses", aud(state.unallocatedCash)),
      row("Unallocated economic labor", aud(state.unallocatedLabor)),
      row("Unallocated purchases", aud(state.unallocatedPurchases)),
      ...state.agentEconomics.map(agent => el("div", "sales-message ws-stack-small", el("strong", "", agent.agentId),
        row("Accepted work", aud(agent.acceptedCents)), row("Contribution before shared costs", aud(agent.contributionBeforeSharedCostsCents)))),
      ...state.customerEconomics.map(customer => el("div", "sales-message ws-stack-small", el("strong", "", customer.customerId),
        row("Accepted work", aud(customer.acceptedCents)), row("Contribution before shared costs", aud(customer.contributionBeforeSharedCostsCents)))),
      ...state.economics.map(order => el("div", "sales-message ws-stack-small", el("strong", "", order.reference),
        row("Accepted payment", aud(order.acceptedCents)), row("Direct cost", aud(order.directCostCents)),
        row("Attributed labor", aud(order.attributedLaborCents)),
        row("Recorded owner minutes", order.ownerMinutes),
        row("Contribution before shared costs", aud(order.contributionBeforeSharedCostsCents)))),
      ...state.experimentEconomics.map(test => el("div", "sales-message ws-stack-small", el("strong", "", test.hypothesis),
        row("Accepted customers", test.customers), row("Acquisition costs attributed", aud(test.acquisitionCents)),
        row("Owner acquisition minutes", test.ownerMinutes),
        row("Cost per new paying customer", test.acquisitionCostPerCustomerCents === null ? "Unconfirmed" : aud(test.acquisitionCostPerCustomerCents)))),
      disclosure("Provider charge sources",
        state.providerCosts === null ? el("p", "ws-meta", "Provider costs unavailable.") :
          el("p", "ws-meta", "USD costs stay separate. Allocate only verified AUD bank conversions."),
        ...((state.providerCosts ?? []).slice(-100).map(source => el("div", "sales-message ws-stack-small",
          el("p", "", `${source.agentId} · ${source.provider} · ${source.costNanos === null ? "Charge unresolved" : `US$${(source.costNanos / 1e9).toFixed(6)}`}`),
          el("p", "ws-meta", source.sourceId), source.target ? el("p", "ws-meta", `Attributed job: ${source.target}`) : null)))),
      state.reconciled ? form("Allocate a reconciled cost", [
        field("Unique transaction or time record ID", "sourceId"), selectField("Cost purpose", purpose),
        selectField("Cost target", target),
        selectField("Cost type", category), field("Actual AUD cents", "amountCents", "number"),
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
        before: await values.get("before").text(), after: await values.get("after").text() })) : null,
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
    root.replaceChildren(status, summary, ...acceptance, ...taxReviews, reconcile, progress, ...costReviews, economics, ...allocations, methods,
      el("h2", "", "Paid pilots"),
      ...(pilotForms.length || pilots.length ? [...pilotForms, ...pilots] :
        [el("p", "ws-empty", "Product and software pilots unlock after verified demand and sufficient funds.")]));
  }
  try {
    await refresh();
    status.textContent = "";
    watchVisible(async () => {
      if (edited || root.contains(document.activeElement) || root.querySelector("form button:disabled")) return;
      const message = "Growth refresh unavailable. Showing last confirmed figures.";
      try {
        await refresh(true);
        if (status.textContent === message) status.textContent = "";
      } catch { if (!status.textContent) status.textContent = message; }
    });
  } catch (error) {
    status.replaceChildren(error.message, " ", action("Try again", () => loadGrowth(root), "quiet"));
  }
}
