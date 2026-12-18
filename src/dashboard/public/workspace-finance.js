import { operatingFinance } from "./workspace-operating-finance.js";
import { receiptLine, financeCalendar } from "./workspace-receipt-chart.js";
import { audNumber } from "./workspace-numbers.js";
import { agentIdFromLocation } from "./workspace-agent-id.js";
import { agentSetupEmpty, comparisonBar, el, get, link, row, rowList } from "./workspace-ui.js";
import { action, card, disclosure, field, toggle, grow, meta, navigation, row as inline, status as state } from "./workspace-library.js";

const $ = id => document.getElementById(id);
const groups = [
  ["Money", [["overview", "Overview", "squares-four"], ["invoices", "Invoices", "file-text"], ["checkout", "Billing", "link-simple"], ["purchases", "Purchases", "list-checks"]]],
  ["Planning & history", [["model-costs", "Model costs", "lightning"], ["growth", "Growth", "kanban"], ["goals", "Goals", "crosshair"]]],
];
const views = groups.flatMap(([, items]) => items);
const params = new URLSearchParams(location.search);
const current = views.some(([id]) => id === params.get("tab")) ? params.get("tab") : "overview";
const selected = agentIdFromLocation();
const target = (tab, agent = null) => {
  const query = new URLSearchParams({ tab });
  if (agent && ["invoices", "purchases", "model-costs"].includes(tab)) query.set("agent", agent);
  return `/finance?${query}`;
};

$("finance-tabs").replaceChildren(...groups.map(([label, items]) =>
  el("div", "ws-finance-nav-group", meta(label),
    navigation(label, items.map(([id, name, glyph]) => [name, target(id, selected), glyph]), target(current, selected)))));

function ledgerEntry(label, cents, scale = 0) {
  return el("div", "ws-finance-ledger-entry",
    el("dt", "", label), el("dd", "", audNumber(cents)),
    scale > 0 ? comparisonBar(cents, scale) : null);
}

function costReview(title, endpoint, payload, { decimals, reported, detail, legacy } = {}) {
  const notice = meta("");
  notice.role = "status";
  const form = el("form", "ar-stack", meta(detail));
  function input(label, value = "") {
    const wrapper = field(label, { value });
    const control = wrapper.querySelector("input");
    Object.assign(control, { required: true, autocomplete: "off", maxLength: 256 });
    form.append(wrapper);
    return control;
  }
  let values = () => payload;
  if (decimals) {
    if (legacy) form.append(meta("This older reservation has no saved account. Check the original provider statement for this operation. Leave it unmatched if you cannot verify the account and exact UTC second."));
    const time = legacy ? input("Statement time (UTC)") : null;
    if (time) time.placeholder = "YYYY-MM-DDTHH:mm:ssZ";
    const line = input("Statement line ID");
    const gross = input("Gross charge (USD)", reported === undefined ? "" : (reported / (10 ** decimals)).toFixed(decimals));
    gross.readOnly = reported !== undefined;
    const credit = input("Credit (USD)", "0");
    for (const control of [gross, credit]) {
      control.inputMode = "decimal";
      control.pattern = `[0-9]+([.][0-9]{1,${decimals}})?`;
    }
    const approval = legacy ? "I verified the original account, operation, charge and credit on the provider statement."
      : "I checked this charge and credit on the provider statement.";
    const approved = toggle(approval, false, checked => {
      submit.disabled = !checked;
    });
    approved.querySelector("input").required = true;
    form.append(approved);
    const units = value => {
      const [whole, fraction = ""] = value.split(".");
      return Number(whole + fraction.padEnd(decimals, "0"));
    };
    values = () => ({ ...payload, statementTime: time?.value, statementLine: line.value, approved: true, currency: "USD", ...(decimals === 9
      ? { costNanos: units(gross.value), creditNanos: units(credit.value) }
      : { actualMills: units(gross.value), creditMills: units(credit.value) }) });
  }
  const submit = action(decimals ? "Confirm charge" : "Check provider log", () => form.requestSubmit());
  submit.disabled = Boolean(decimals);
  form.append(submit, notice);
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const body = values();
    for (const control of form.elements) control.disabled = true;
    try {
      await get(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const position = await get("/api/finance-position").catch(() => null);
      const updated = financialPosition(position);
      $("provider-expenses").closest("section").replaceWith(updated);
      const expenses = $("provider-expenses");
      if (expenses) {
        expenses.open = true;
        expenses.querySelector("summary").focus();
        expenses.append(state("Charge saved.", "success"));
      }
    } catch (error) {
      notice.textContent = error.status === 400 ? error.message : "Couldn’t verify this save. Reload Finance before trying again.";
      if (error.status === 400) for (const control of form.elements) control.disabled = false;
    }
  };
  const panel = disclosure(title, form);
  panel.open = !!payload.attemptId && params.get("charge") === payload.attemptId;
  return panel;
}

function providerExpenses({ models, tools, unmatched, audCents }) {
  if (!models.length && !tools.reservedMills && !tools.reportedMills && !unmatched && !tools.pending) {
    return disclosure("Provider expenses", meta("No provider usage recorded."));
  }
  const usd = new Intl.NumberFormat("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 9 });
  const amount = (label, value) => inline(grow(label), el("span", "", `USD ${usd.format(value)}`));
  const toolCharge = (label, mills, unknown = false) => {
    if (mills === null) return inline(grow(label), el("span", "", "Unavailable"));
    return unknown && !mills ? inline(grow(label), "Unconfirmed") : amount(label, mills / 1000);
  };
  const issues = [...tools.unmatchedReservations, ...tools.outstanding];
  const category = (name, key) => {
    const costs = tools[key];
    const incomplete = issues.some(item => item.category === key);
    if (!costs.reservedMills && costs.reportedMills === 0 && costs.statementMills === 0 && costs.creditMills === 0 && !incomplete) return [];
    return [toolCharge(`${name} charges reported`, costs.reportedMills, incomplete),
      toolCharge(`${name} statement charges`, costs.statementMills), toolCharge(`${name} credits`, costs.creditMills),
      incomplete ? meta(`${name} total unknown until all charges are matched.`) : null];
  };
  const toolDetail = bill => `${new Date(bill.started).toLocaleString()} · ${bill.reference.slice(0, 8)} · ${
    bill.actualMills === undefined ? `Reserved USD ${usd.format(bill.reservedMills / 1000)}` : `Reported USD ${usd.format(bill.actualMills / 1000)}`}`;
  const modelTotal = (label, field) => {
    const values = models.map(model => model[field]).filter(Number.isFinite);
    return values.length ? amount(label, values.reduce((sum, value) => sum + value, 0) / 1e9) : null;
  };
  const providerNames = { openai: "OpenAI API", openrouter: "OpenRouter", chatgpt: "ChatGPT" };
  const modelDetail = model => {
    if (model.reportedNanos !== undefined) {
      return `${model.startedAt} · Reported USD ${usd.format(model.reportedNanos / 1e9)} exceeds the reservation. Match the exact charge to resume paid model work.`;
    }
    return `${model.startedAt} · ${model.estimatedNanos === null ? "No estimate" : `Estimated USD ${usd.format(model.estimatedNanos / 1e9)}`}`;
  };
  const panel = disclosure("Provider expenses",
    unmatched ? state(`${unmatched} unmatched ${unmatched === 1 ? "charge" : "charges"}`, "attention") : null,
    tools.pending ? state("A tool operation needs review.", "attention") : null,
    meta("Recorded to date. Reservations and estimates are not additional expenses."),
    modelTotal("Model reservations", "reservedNanos"),
    modelTotal("Model estimates", "estimatedNanos"),
    modelTotal("Confirmed model charges", "actualNanos"),
    modelTotal("Model credits", "creditNanos"),
    amount("Tool reservations and overruns", tools.reservedMills / 1000),
    toolCharge("Provider-reported tool charges", tools.reportedMills, tools.unreportedCalls || tools.unreportedReadCalls),
    toolCharge("Charges matched by statement", tools.statementMills),
    toolCharge("Tool credits", tools.creditMills),
    ...category("Research", "research"), ...category("Email and inbox", "email"),
    ...models.filter(model => model.actualNanos === null).map(model => costReview(
      `Review ${providerNames[model.provider] ?? model.provider} · ${model.agent} · ${model.attemptId.slice(0, 8)}`,
      `/api/agents/${encodeURIComponent(model.agent)}/reconcile`, { attemptId: model.attemptId },
      { decimals: 9, reported: model.reportedNanos, detail: modelDetail(model) })),
    ...models.filter(model => model.creditable).map(model => costReview(
      `Credit OpenRouter · ${model.agent} · ${model.attemptId.slice(0, 8)}`,
      `/api/agents/${encodeURIComponent(model.agent)}/reconcile`, { attemptId: model.attemptId },
      { decimals: 9, reported: model.actualNanos, detail: model.startedAt })),
    ...tools.outstanding.map(bill => costReview(`Check ${bill.category} log · ${bill.reference.slice(0, 8)}`, "/api/sales",
      { action: "reconcile-inbox-cost", reference: bill.reference }, { detail: toolDetail(bill) })),
    ...tools.unmatchedReservations.map(bill => costReview(`Match ${bill.category} · ${bill.reference.slice(0, 8)}`,
      "/api/sales", { action: "match-business-cost", reference: bill.reference },
      { decimals: 3, detail: toolDetail(bill), legacy: !bill.identifiable })),
    tools.reportedCharges.length ? disclosure("Credits on reported charges", ...tools.reportedCharges.map(bill =>
      costReview(`Credit ${bill.category} · ${bill.reference.slice(0, 8)}`, "/api/sales", { action: "match-business-cost", reference: bill.reference },
        { decimals: 3, reported: bill.actualMills, detail: toolDetail(bill) }))) : null,
    tools.pending ? link("Review the pending operation in Sales", "/work?view=sales") : null,
    audCents === null ? meta("AUD total unknown. Check unmatched charges and the conversion rate in Growth.")
      : inline(grow("After credits, included in expenses"), audNumber(audCents)));
  panel.id = "provider-expenses";
  panel.open = location.hash === "#provider-expenses";
  return panel;
}

function resultDetails(position) {
  const { results, capitalCents, providerExpenses } = position;
  const exportResults = action("Export results", () => {
    const { models, tools, audCents, audCentsPerUsd, unmatched } = providerExpenses;
    const report = { results, capitalCents, providerExpenses: {
      currency: "USD", audCents, audCentsPerUsd, unmatched,
      models: models.map(({ sourceHash, agent, provider, startedAt, actualNanos, creditNanos, costNanos, estimatedNanos, reservedNanos, audCents }) =>
        ({ sourceHash, agent, provider, startedAt, actualNanos, creditNanos, costNanos, estimatedNanos, reservedNanos, audCents })),
      reportedMills: tools.reportedMills, statementMills: tools.statementMills, creditMills: tools.creditMills,
      toolSourceHash: tools.sourceHash, toolAudCents: tools.audCents, reservedMills: tools.reservedMills,
      pending: tools.pending, pendingMills: tools.pendingMills, unreportedCalls: tools.unreportedCalls,
      unreportedReadCalls: tools.unreportedReadCalls, research: tools.research, email: tools.email,
      unmatchedReservations: [...tools.unmatchedReservations, ...tools.outstanding].map(({ category, started, reservedMills }) =>
        ({ category, started, reservedMills })),
    } };
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
    const download = link("Results", url);
    download.download = `finance-${results.through}.json`;
    download.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  return disclosure("Profit and order contribution",
    meta(`All time through ${new Date(results.through).toISOString()}. Capital, reserves and unpaid commitments are separate.`),
    meta(results.thirtyDayBlocker),
    ...results.issues.map(issue => meta(issue)),
    el("dl", "ws-finance-ledger-values",
      ledgerEntry("Accepted payments after reversals", results.acceptedCents),
      ledgerEntry("Less GST", results.gstCents),
      ledgerEntry("Less processor fees", results.feesCents),
      ledgerEntry("Less paid purchases", results.purchasesCents),
      ledgerEntry("Less Worker costs", results.workerCents),
      ledgerEntry("Less other cash expenses", results.cashExpensesCents),
      ledgerEntry("Less labour", results.laborCents),
      results.sharedCents === null ? null : ledgerEntry("Shared costs already included", results.sharedCents)),
    meta("Order contribution excludes shared costs. Delivery includes Worker costs. USD charges need a verified AUD conversion."),
    results.unassignedCents ? meta("Order contribution is unknown. Assign paid purchases and experiment costs in Growth.") : null,
    ...results.orders.map(order => el("div", "ar-stack",
      el("strong", "", `${order.reference} · ${order.accepted ? "Accepted" : "Not an active accepted sale"}`),
      order.missing.length ? meta(`Missing: ${order.missing.join(", ")}`) : null,
      el("dl", "ws-finance-ledger-values",
        ledgerEntry("Payment", order.grossCents), ledgerEntry("Refunds and reversals", order.refundsCents),
        ledgerEntry("GST", order.gstCents), ledgerEntry("Fees", order.feesCents),
        ledgerEntry("Acquisition", order.acquisitionCents), ledgerEntry("Delivery", order.deliveryCents),
        ledgerEntry("Labour", order.laborCents), ledgerEntry("Order contribution", order.contributionCents)))),
    exportResults);
}

function financialPosition(position) {
  const heading = inline(grow(el("h2", "", "Financial position")), meta("AUD"));
  if (!position) return card(heading, state("Couldn’t verify the financial position.", "failed"));
  if (position.status === "unconfigured") return card(heading, meta("No starting funds recorded."), providerExpenses(position.providerExpenses));
  const ready = position.status === "ready";
  return card(heading,
    ready ? inline(grow("Available cash"), audNumber(position.availableCents))
      : state("Available cash unknown. Review costs and tax in Growth.", "attention"),
    meta("Cash after obligations and reserves. Spending limits still apply. This is not profit or a bank balance."),
    disclosure("How cash is calculated",
      el("dl", "ws-finance-ledger-values",
        ledgerEntry("Starting capital", position.openingCents),
        ledgerEntry("Owner deposits", position.depositsCents),
        ledgerEntry("Less withdrawals", position.withdrawalsCents),
        ledgerEntry("Net capital", position.capitalCents),
        ledgerEntry("Settled customer payments", position.grossReceiptsCents),
        ledgerEntry("Less reversals and refunds", position.reversalsCents),
        ledgerEntry("Less card fees", position.feesCents),
        ledgerEntry("Net customer receipts", position.receiptsCents),
        ready ? ledgerEntry("Less purchases, Worker and operating costs", position.expensesCents) : null,
        ready ? ledgerEntry("Recorded cash", position.cashCents) : null,
        ready ? ledgerEntry("Less outstanding commitments", position.commitmentsCents) : null,
        ledgerEntry("Protected reserve", position.reserveCents),
        ready ? ledgerEntry("Tax and other holds", position.liabilitiesCents) : null,
        ready ? ledgerEntry("Receipts held pending acceptance", position.restrictedCents) : null),
      meta("Only accepted sales release cash. Reversed receipts are excluded. USD costs need a verified conversion.")),
    position.results.profitCents === null ? state("Profit unknown", "attention") :
      inline(grow("Profit · all time"), audNumber(position.results.profitCents)),
    resultDetails(position),
    providerExpenses(position.providerExpenses),
    link("Review costs and commitments", target("growth"), "button button-quiet"));
}

function recordedMoney({ grossCents, spentCents, netCents }, pending) {
  const scale = grossCents !== null && spentCents !== null ? Math.max(grossCents, spentCents) : 0;
  const ledger = card(
    inline(grow(el("h2", "", "Recorded to date")), meta("AUD")),
    grossCents === 0 && spentCents === 0 && netCents === 0
      ? el("p", "", "No confirmed deposits or paid purchases yet.")
      : el("dl", "ws-finance-ledger-values",
        ledgerEntry("Customer bank credits", grossCents, scale), ledgerEntry("Paid purchases", spentCents, scale),
        ledgerEntry("Receipts less purchases", netCents)),
    meta("This is not your bank balance or profit. USD model costs are separate."),
    pending === null ? state("Couldn’t check pending purchase requests.", "failed") :
      pending.length ? inline(
        grow(state(`${pending.length} ${pending.length === 1 ? "purchase needs" : "purchases need"} approval`, "attention")),
        link("Review requests", target("purchases"), "button button-primary")) : null,
    inline(
      link("Review invoices", target("invoices"), "button button-quiet"),
      !pending?.length ? link("Review purchases", target("purchases"), "button button-quiet") : null,
      link("Model costs", target("model-costs"), "button button-quiet")));
  ledger.classList.add("ws-finance-ledger");
  return ledger;
}

function moneyReceivedTrend() {
  const result = el("div", "");
  result.setAttribute("aria-busy", "true");
  const period = el("select", "", new Option("Last 7 days", "7"), new Option("Last 30 days", "30"));
  let request = 0;
  async function update() {
    const revision = ++request;
    result.setAttribute("aria-busy", "true");
    result.replaceChildren(meta("Loading confirmed receipts…"));
    try {
      const { points } = await get(`/api/finance-receipts-trend?days=${period.value}`);
      if (revision === request) result.replaceChildren(receiptLine(points));
    } catch {
      if (revision === request) result.replaceChildren(inline(state("The daily amounts couldn’t be loaded.", "failed"),
        action("Try again", update)));
    } finally {
      if (revision === request) result.setAttribute("aria-busy", "false");
    }
  }
  period.addEventListener("change", update);
  void update();
  const trend = card(
    inline(grow(el("h2", "", "Money received over time")),
      el("label", "ws-receipt-period", "Period", period)), result);
  trend.classList.add("ws-receipt-trend");
  return trend;
}

async function load() {
  const status = $("finance-load-status");
  try {
    if (current === "checkout") {
      $("finance-onlinepay").hidden = false;
      const { loadOnlinePay } = await import("./workspace-onlinepay.js");
      await loadOnlinePay($("finance-onlinepay"));
    } else if (current === "growth") {
      $("finance-overview").hidden = false;
      const { loadGrowth } = await import("./workspace-growth.js");
      await loadGrowth($("finance-overview"));
    } else if (current === "goals") {
      $("finance-goals").hidden = false;
      const { loadRevenueGoals } = await import("./revenue-goals.js");
      await loadRevenueGoals();
    } else {
      const fleet = await get("/api/agents");
      const { agents, finances } = fleet;
      if (!agents.length && ["invoices", "model-costs"].includes(current)) {
        $("finance-controls").replaceChildren(agentSetupEmpty());
        status.textContent = "";
        return;
      }
      if (["invoices", "purchases", "model-costs"].includes(current)) {
        const select = el("select", "", new Option(current === "invoices" ? "Choose an agent" : "All agents", ""),
          ...agents.map(agent => new Option(agent.name, agent.id)));
        select.value = selected ?? "";
        select.addEventListener("change", () => location.assign(target(current, select.value)));
        $("finance-controls").replaceChildren(el("div", "ws-toolbar-form", el("label", "", "Agent", select)));
      }
      if (current === "overview") {
        const pane = $("finance-overview");
        const [pending, position] = await Promise.all([
          get("/api/purchase-notifications").then(result => result.pending, () => null),
          get("/api/finance-position").catch(() => null),
        ]);
        pane.classList.add("ws-finance-overview");
        pane.replaceChildren(moneyReceivedTrend(), recordedMoney(finances, pending), financialPosition(position), await operatingFinance(), financeCalendar());
        if (!agents.length) pane.append(agentSetupEmpty());
        pane.hidden = false;
        if (location.hash === "#provider-expenses") {
          const panel = $("provider-expenses");
          (panel?.querySelector("details[open] summary") ?? panel?.querySelector("summary"))?.focus();
        }
      } else if (current === "model-costs") {
        const pane = $("finance-model-costs");
        pane.hidden = false;
        const filtered = selected ? agents.filter(agent => agent.id === selected) : agents;
        const loaded = await Promise.allSettled(filtered.map(agent => get(`/api/agents/${encodeURIComponent(agent.id)}`)));
        const reported = [];
        const unconfirmed = [];
        const empty = [];
        loaded.forEach((item, index) => {
          const agent = filtered[index];
          const title = agent.name;
          const href = `/agents/${encodeURIComponent(agent.id)}?tab=settings#providers`;
          if (item.status === "rejected") {
            unconfirmed.push(row({ title, subtitle: "Costs unavailable", href }));
            return;
          }
          const { providers, unresolvedUsage, usageReviews } = item.value;
          if (usageReviews.length) unconfirmed.push(row({ title, subtitle: "Charges need review", href: "/finance#provider-expenses" }));
          if (!providers.length && !unresolvedUsage) empty.push(row({ title, subtitle: "No reported costs this month" }));
          for (const provider of providers) {
            const providerTitle = `${title} · ${provider.provider === "openrouter" ? "OpenRouter" : provider.provider === "openai" ? "OpenAI API (estimated)" : provider.provider === "chatgpt" ? "ChatGPT plan" : provider.provider}`;
            if (provider.costNanos === null) unconfirmed.push(row({ title: providerTitle,
              subtitle: provider.provider === "chatgpt" ? "Subscription cash charge unconfirmed" : "Cost unavailable", href }));
            else reported.push({ title: providerTitle, value: provider.costNanos, calls: provider.calls });
          }
        });
        const modelAmount = nanos => `USD ${(nanos / 1_000_000_000).toLocaleString(undefined, { maximumFractionDigits: 9 })}`;
        reported.sort((a, b) => b.value - a.value || a.title.localeCompare(b.title));
        const maximum = reported[0]?.value ?? 0;
        const rows = reported.map(record => el("li", "ws-cost-entry", el("div", "ws-cost-label", el("strong", "", record.title),
          el("span", "", modelAmount(record.value))), meta(`${record.calls} ${record.calls === 1 ? "call" : "calls"}`),
          maximum > 0 ? comparisonBar(record.value, maximum) : null));
        pane.replaceChildren(...[
          el("p", "ws-muted", "This month (UTC), in USD. API estimates and unconfirmed subscription charges aren’t confirmed bank spending."),
          maximum > 0 ? meta(`Bar scale: USD 0 to ${modelAmount(maximum)}.`) : null,
          rows.length ? el("ul", "ws-list ws-cost-list", ...rows) : null,
          unconfirmed.length ? el("section", "", el("h2", "", "Costs to check"), rowList(unconfirmed, "")) : null,
          empty.length ? rowList(empty, "") : null,
          !rows.length && !unconfirmed.length && !empty.length ? el("p", "ws-empty", "No model costs reported this month.") : null].filter(Boolean));
      } else if (current === "invoices" && !selected) {
        $("finance-controls").append(el("p", "ws-empty", "Choose an agent for invoices and deposit details."));
      } else {
        $("finance-payments-panel").hidden = false;
        const invoices = $("invoice-title").closest("section");
        const purchases = $("purchase-title").closest("section");
        invoices.hidden = current !== "invoices";
        purchases.hidden = current !== "purchases";
        $("payment-budget-form").closest("details").hidden = current !== "purchases";
        $("payment-bank-form").closest("details").hidden = current !== "invoices";
        await import("./manual-payments.js");
      }
    }
    status.textContent = "";
  } catch {
    status.replaceChildren(state("Couldn’t check this finance view.", "failed"), action("Try again", load));
  }
}

void load();
