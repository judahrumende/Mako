import { receiptLine, financeCalendar } from "./workspace-receipt-chart.js";
import { agentIdFromLocation } from "./workspace-agent-id.js";
import { agentSetupEmpty, aud, comparisonBar, el, get, link, row, rowList } from "./workspace-ui.js";
import { action, card, grow, meta, navigation, row as inline, status as state } from "./workspace-library.js";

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

function recordedMoney({ grossCents, spentCents, netCents }, pending) {
  const money = amount => amount === null ? "Unavailable" : aud(amount);
  const scale = grossCents !== null && spentCents !== null ? Math.max(grossCents, spentCents) : 0;
  const entry = (label, amount, compare = true) => el("div", "ws-finance-ledger-entry",
    el("dt", "", label), el("dd", "", money(amount)),
    compare && scale > 0 ? comparisonBar(amount, scale) : null);
  const ledger = card(
    inline(grow(el("h2", "", "Recorded to date")), meta("AUD")),
    grossCents === 0 && spentCents === 0 && netCents === 0
      ? el("p", "", "No confirmed deposits or paid purchases recorded yet.")
      : el("dl", "ws-finance-ledger-values",
        entry("Confirmed deposits", grossCents), entry("Paid purchases", spentCents),
        entry("Receipts less purchases", netCents, false)),
    meta("Receipts less purchases is not a bank balance or profit. USD model costs are tracked separately."),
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
        const pending = await get("/api/purchase-notifications").then(result => result.pending, () => null);
        pane.classList.add("ws-finance-overview");
        pane.replaceChildren(moneyReceivedTrend(), recordedMoney(finances, pending), financeCalendar());
        if (!agents.length) pane.append(agentSetupEmpty());
        pane.hidden = false;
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
           if (usageReviews.length) unconfirmed.push(row({ title, subtitle: "Charges need review", href: "/inbox?group=charges" }));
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
          el("p", "ws-muted", "Model costs this month (UTC), in USD. API estimates and unconfirmed subscription charges are not confirmed bank spending."),
          maximum > 0 ? meta(`Bar scale: USD 0 to ${modelAmount(maximum)}.`) : null,
          rows.length ? el("ul", "ws-list ws-cost-list", ...rows) : null,
          unconfirmed.length ? el("section", "", el("h2", "", "Costs to check"), rowList(unconfirmed, "")) : null,
          empty.length ? rowList(empty, "") : null,
          !rows.length && !unconfirmed.length && !empty.length ? el("p", "ws-empty", "Model costs appear here after jobs use a provider.") : null].filter(Boolean));
      } else if (current === "invoices" && !selected) {
        $("finance-controls").append(el("p", "ws-empty", "Choose an agent to see its invoices and deposit details."));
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
