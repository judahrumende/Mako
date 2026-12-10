import { agentIdFromLocation } from "./workspace-agent-id.js";
import { agentSetupEmpty, aud, button, comparisonBar, el, get, link, localTime, row, rowList, setCurrent, warning } from "./workspace-ui.js";

const $ = id => document.getElementById(id);
const groups = [
  ["Money", [["overview", "Overview"], ["invoices", "Invoices"], ["checkout", "Billing"], ["purchases", "Purchases"]]],
  ["Planning & history", [["model-costs", "Model costs"], ["growth", "Growth"], ["goals", "Goals"], ["calendar", "Calendar"]]],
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

$("finance-tabs").replaceChildren(...groups.map(([label, items]) => {
  const group = el("div", "ws-finance-nav-group",
    el("span", "ws-meta", label),
    el("div", "ws-tabs", ...items.map(([id, name]) => {
      const item = link(name, target(id, selected));
      return current === id ? setCurrent(item) : item;
    })));
  return group;
}));

function recordedMoney({ grossCents, spentCents, netCents }, pending) {
  const money = amount => amount === null ? "Unavailable" : aud(amount);
  const scale = grossCents !== null && spentCents !== null ? Math.max(grossCents, spentCents) : 0;
  const entry = (label, amount, compare = true) => el("div", "ws-finance-ledger-entry",
    el("dt", "", label), el("dd", "", money(amount)),
    compare && scale > 0 ? comparisonBar(amount, scale) : null);
  return el("section", "ws-stack-small ws-finance-ledger",
    el("div", "ws-section-head", el("h2", "", "Recorded to date"), el("span", "ws-meta", "AUD")),
    grossCents === 0 && spentCents === 0 && netCents === 0
      ? el("p", "", "No confirmed deposits or paid purchases recorded yet.")
      : el("dl", "ws-finance-ledger-values",
        entry("Confirmed deposits", grossCents), entry("Paid purchases", spentCents),
        entry("Receipts less purchases", netCents, false)),
    el("p", "ws-meta", "Receipts less purchases is not a bank balance or profit. USD model costs are tracked separately."),
    pending === null ? el("p", "ws-meta", "Couldn’t check pending purchase requests.") :
      pending.length ? el("div", "ws-section-head",
        el("p", "", `${pending.length} ${pending.length === 1 ? "purchase needs" : "purchases need"} approval`),
        link("Review requests", target("purchases"), "button button-primary")) : null,
    el("div", "ws-actions",
      link("Review invoices", target("invoices"), "button button-quiet"),
      !pending?.length ? link("Review purchases", target("purchases"), "button button-quiet") : null,
      link("Model costs", target("model-costs"), "button button-quiet")));
}

const trendDate = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", month: "short", day: "numeric" });

function receiptLine(points) {
  const max = Math.max(0, ...points.map(point => point.cents));
  const total = points.reduce((sum, point) => sum + point.cents, 0);
  const period = el("p", "ws-meta", `${trendDate.format(points[0].date)} to ${trendDate.format(points.at(-1).date)} (UTC)`);
  const dailyAmounts = el("details", "", el("summary", "", "View daily amounts"),
    el("p", "ws-meta", "Reversed deposits are excluded."),
    el("ul", "ws-receipt-days", ...points.map(point => el("li", "", el("span", "", trendDate.format(point.date)), el("span", "", aud(point.cents))))));
  if (max === 0) return el("div", "ws-receipt-plot",
    el("p", "ws-money-value", aud(total)), period,
    el("p", "ws-meta", "No confirmed deposits in this period."), dailyAmounts);
  const chart = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  chart.setAttribute("viewBox", "0 0 640 140");
  chart.setAttribute("preserveAspectRatio", "none");
  chart.setAttribute("aria-hidden", "true");
  const shape = (name, className) => {
    const item = document.createElementNS(chart.namespaceURI, name);
    item.setAttribute("class", className);
    chart.append(item);
    return item;
  };
  const x = index => 8 + index / Math.max(1, points.length - 1) * 624;
  const y = index => 130 - points[index].cents / max * 120;
  shape("path", "ws-chart-guide").setAttribute("d", "M8 130 H632");
  const line = shape("polyline", "ws-receipt-line");
  line.setAttribute("points", points.map((_, index) => `${x(index)},${y(index)}`).join(" "));
  const cursor = shape("path", "ws-receipt-cursor");
  const marker = shape("circle", "ws-receipt-marker");
  marker.setAttribute("r", "4");
  const selector = el("input");
  selector.type = "range";
  selector.min = "0";
  selector.max = String(points.length - 1);
  selector.setAttribute("aria-label", "Day on the money received chart");
  const amount = el("output", "ws-receipt-value");
  function pick(index) {
    const point = points[index];
    selector.value = String(index);
    const label = `${trendDate.format(point.date)} · ${aud(point.cents)}`;
    selector.setAttribute("aria-valuetext", label);
    amount.textContent = label;
    cursor.setAttribute("d", `M${x(index)} 8 V130`);
    marker.setAttribute("cx", String(x(index)));
    marker.setAttribute("cy", String(y(index)));
  }
  selector.addEventListener("input", () => pick(selector.valueAsNumber));
  function scrub(event) {
    const box = chart.getBoundingClientRect();
    const position = (event.clientX - box.left) / box.width * 640;
    pick(Math.max(0, Math.min(points.length - 1, Math.round((position - 8) / 624 * (points.length - 1)))));
  }
  chart.addEventListener("pointerdown", scrub);
  chart.addEventListener("pointermove", event => {
    if (event.pointerType === "mouse" || event.buttons === 1) scrub(event);
  });
  const lastDeposit = points.findLastIndex(point => point.cents > 0);
  pick(lastDeposit < 0 ? points.length - 1 : lastDeposit);
  return el("div", "ws-receipt-plot",
    el("p", "ws-money-value", aud(total)),
    period,
    el("div", "ws-chart-axes", el("div", "ws-chart-scale", el("span", "", aud(max)), el("span", "", aud(0))),
      el("div", "", chart, el("div", "ws-chart-dates",
        el("span", "", trendDate.format(points[0].date)), el("span", "", trendDate.format(points.at(-1).date))))),
    el("label", "ws-receipt-picker", "Explore by day", selector, amount),
    dailyAmounts);
}

function moneyReceivedTrend() {
  const result = el("div", "");
  result.setAttribute("aria-busy", "true");
  const period = el("select", "", new Option("Last 7 days", "7"), new Option("Last 30 days", "30"));
  let request = 0;
  async function update() {
    const revision = ++request;
    result.setAttribute("aria-busy", "true");
    result.replaceChildren(el("p", "ws-meta", "Loading confirmed receipts…"));
    try {
      const { points } = await get(`/api/finance-receipts-trend?days=${period.value}`);
      if (revision === request) result.replaceChildren(receiptLine(points));
    } catch {
      if (revision === request) result.replaceChildren(el("p", "", "The daily amounts couldn’t be loaded. "),
        button("Try again", update));
    } finally {
      if (revision === request) result.setAttribute("aria-busy", "false");
    }
  }
  period.addEventListener("change", update);
  void update();
  return el("section", "ws-panel ws-receipt-trend",
    el("div", "ws-section-head", el("h2", "", "Money received over time"),
      el("label", "ws-receipt-period", "Period", period)), result);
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
    } else if (current === "calendar") {
      $("finance-calendar").hidden = false;
      showCalendar();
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
        pane.replaceChildren(moneyReceivedTrend(), recordedMoney(finances, pending));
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
          el("span", "", modelAmount(record.value))), el("p", "ws-meta", `${record.calls} ${record.calls === 1 ? "call" : "calls"}`),
          maximum > 0 ? comparisonBar(record.value, maximum) : null));
        pane.replaceChildren(...[
          el("p", "ws-muted", "Model costs this month (UTC), in USD. API estimates and unconfirmed subscription charges are not confirmed bank spending."),
          maximum > 0 ? el("p", "ws-meta", `Bar scale: USD 0 to ${modelAmount(maximum)}.`) : null,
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
    status.replaceChildren(warning("Couldn’t check this finance view."), button("Try again", load));
  }
}

function showCalendar() {
  let request = 0;
  const now = new Date();
  const monthFormat = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" });
  const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "full" });
  const localDay = date => date.toDateString();
  let month = new Date(now.getFullYear(), now.getMonth(), 1);
  const days = $("finance-calendar-days");
  const status = $("finance-calendar-status");
  const list = $("finance-calendar-records");
  const title = $("finance-calendar-selection");
  const clear = $("finance-calendar-clear");
  const draw = async () => {
    const revision = ++request;
    $("finance-month").textContent = monthFormat.format(month);
    const start = (month.getDay() + 6) % 7;
    const dates = Array.from({ length: 42 }, (_, index) => new Date(month.getFullYear(), month.getMonth(), index - start + 1));
    function renderDays(byDay = new Map(), choose) {
      days.replaceChildren(...dates.map(date => {
        const key = localDay(date);
        const counts = byDay.get(key) ?? { deposit: 0, purchase: 0 };
        const dot = (kind, count) => count ? el("span", `ws-calendar-count ws-calendar-${kind}`, String(count)) : null;
        const marks = el("span", "ws-calendar-marks", dot("deposit", counts.deposit), dot("purchase", counts.purchase));
        marks.setAttribute("aria-hidden", "true");
        const dateNumber = el("span", "ws-calendar-number", String(date.getDate()));
        const cell = counts.deposit || counts.purchase ? button("", event => choose(date, event.currentTarget), "finance-calendar-day ws-calendar-trigger")
          : el("span", "finance-calendar-day");
        cell.append(dateNumber, marks);
        if (date.getMonth() !== month.getMonth()) cell.classList.add("outside");
        if (key === localDay(now)) cell.setAttribute("aria-current", "date");
        if (cell.tagName === "BUTTON") {
          cell.setAttribute("aria-pressed", "false");
          const descriptions = [
            counts.deposit ? `${counts.deposit} confirmed ${counts.deposit === 1 ? "deposit" : "deposits"}` : "",
            counts.purchase ? `${counts.purchase} purchase ${counts.purchase === 1 ? "request" : "requests"}` : "",
          ].filter(Boolean);
          cell.setAttribute("aria-label", `${dayFormat.format(date)}, ${descriptions.join(", ")}`);
        }
        return cell;
      }));
    }
    renderDays();
    status.textContent = "Loading dated records…";
    title.textContent = "";
    title.hidden = true;
    list.replaceChildren();
    clear.hidden = true;
    const nextMonth = new Date(month.getFullYear(), month.getMonth() + 1, 1);
    try {
      const { records, more } = await get(`/api/finance-calendar?start=${month.getTime()}&end=${nextMonth.getTime()}`);
      if (revision !== request) return;
      status.textContent = records.length ? (more ? "Showing the first 300 records. Counts cover these records only." : "Dates shown in your local time.") : "No dated records this month.";
      if (!records.length) return;
      const byDay = new Map();
      for (const item of records) {
        const key = localDay(new Date(item.date));
        if (!byDay.has(key)) byDay.set(key, { deposit: 0, purchase: 0, items: [] });
        const day = byDay.get(key);
        day[item.kind]++;
        day.items.push(item);
      }
      let picked;
      function showRecords(date) {
        title.textContent = date ? dayFormat.format(date) : "This month";
        title.hidden = false;
        clear.hidden = !date;
        const visible = date ? byDay.get(localDay(date)).items : records;
        list.replaceChildren(rowList(visible.map(item => row({
          title: item.kind === "deposit" ? "Confirmed deposit" : "Purchase requested",
          subtitle: `${localTime(item.date)} · ${item.agent}`,
          href: target(item.kind === "deposit" ? "invoices" : "purchases", item.agent),
          end: el("span", "ws-meta", aud(item.amountCents)),
        })), ""));
      }
      renderDays(byDay, (date, control) => {
        picked?.setAttribute("aria-pressed", "false");
        picked = control;
        picked.setAttribute("aria-pressed", "true");
        showRecords(date);
      });
      clear.onclick = () => {
        picked?.setAttribute("aria-pressed", "false");
        picked?.focus({ preventScroll: true });
        picked = undefined;
        showRecords();
      };
      showRecords();
    } catch {
      if (revision !== request) return;
      status.replaceChildren("Couldn’t check this month. ", button("Try again", draw));
    }
  };
  for (const [id, direction] of [["finance-prev", -1], ["finance-next", 1]]) {
    $(id).addEventListener("click", () => {
      month = new Date(month.getFullYear(), month.getMonth() + direction, 1);
      draw();
    });
  }
  draw();
}

void load();
