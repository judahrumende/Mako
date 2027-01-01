import { askChief } from "./command-entry.js";
import { metricText } from "./workspace-dom.js";
import { receiptLine, receiptTrend, financeCalendar } from "./workspace-receipt-chart.js";
import { audNumber } from "./workspace-numbers.js";
import { agentIdFromLocation } from "./workspace-agent-id.js";
import { watchVisible as watch, agentSetupEmpty, comparisonBar, el, get, link, row, rowList } from "./workspace-ui.js";
import { action, card, expandable, grow, meta, navigation, row as inline, status as state } from "./workspace-library.js";

export function mountFinance(main, params = new URLSearchParams(location.search)) {
  const $ = id => main.querySelector("#" + id);
  const watchVisible = read => watch(read, main);
  const groups = [
    ["Money", [["overview", "Overview", "squares-four"], ["invoices", "Invoices", "file-text"], ["checkout", "Billing", "link-simple"], ["purchases", "Purchases", "list-checks"]]],
    ["Planning & history", [["model-costs", "Model costs", "lightning"], ["growth", "Growth", "kanban"], ["goals", "Goals", "crosshair"]]],
  ];
  const views = groups.flatMap(([, items]) => items);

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

  const tabs = $("finance-tabs");
  const compact = matchMedia("(max-width: 650px)");
  const picker = expandable(views.find(([id]) => id === current)[1]);
  picker.classList.add("finance-picker");
  function arrangeTabs() {
    if (compact.matches === picker.isConnected) return;
    const focused = tabs.contains(document.activeElement) ? document.activeElement : null;
    if (compact.matches) {
      tabs.before(picker);
      picker.querySelector("ui-collapsible-panel").append(tabs);
      if (focused) picker.querySelector("button").focus();
    } else {
      const restore = picker.contains(document.activeElement);
      picker.replaceWith(tabs);
      if (restore) (focused || tabs.querySelector("[aria-current]"))?.focus();
    }
  }
  compact.addEventListener("change", arrangeTabs);
  arrangeTabs();

  function recordedMoney({ grossCents, spentCents, netCents }, pending, amounts) {
    const scale = grossCents !== null && spentCents !== null ? Math.max(grossCents, spentCents) : 0;
    const entry = (label, amount, compare = true) => el("div", "ws-finance-ledger-entry",
      el("dt", "", label), el("dd", "", audNumber(amount, amounts[label] ??= el("span"))),
      compare && scale > 0 ? comparisonBar(amount, scale) : null);
    const ledger = card(
      inline(grow(el("h2", "", "Recorded to date")), meta("AUD"), askChief("budget", "operating")),
      grossCents === 0 && spentCents === 0 && netCents === 0
        ? el("p", "", "No confirmed deposits or paid purchases yet.")
        : el("dl", "ws-finance-ledger-values",
          entry("Confirmed deposits", grossCents), entry("Paid purchases", spentCents),
          entry("Receipts less purchases", netCents, false)),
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

  function paymentMoney(currency, cents) {
    if (cents === null || !Number.isSafeInteger(cents)) return "Amount unavailable";
    const symbol = currency === "AUD" ? "A$" : currency === "USD" ? "US$" : `${currency} `;
    return symbol + new Intl.NumberFormat("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100);
  }

  function paymentTime(at) {
    if (!Number.isSafeInteger(at)) return "Not recorded";
    return new Intl.DateTimeFormat(undefined, {
      year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
    }).format(new Date(at));
  }

  function paymentTone(text) {
    if (/conflict|review|unavailable|held|unmatched|not matched|no matching|does not match|reversed/i.test(text)) return "attention";
    if (/confirmed|matched/i.test(text)) return "success";
    return "neutral";
  }

  const paymentKinds = {
    capture: "Customer capture",
    "capture-correction": "Capture correction",
    "provider-fee": "Provider fee",
    "provider-fee-correction": "Provider fee correction",
    "provider-settlement": "Provider settlement",
    "customer-refund": "Customer refund",
    "customer-refund-correction": "Customer refund correction",
    "customer-reversal": "Customer reversal",
    "customer-reversal-correction": "Customer reversal correction",
    "bank-receipt": "Matching bank receipt",
    "bank-refund": "Bank refund",
    "bank-reversal": "Bank reversal",
    "bank-fee": "Bank fee",
    conflict: "Conflicting provider evidence",
  };

  function paymentFact(labelText, value) {
    return el("div", "ws-payment-evidence-fact", el("dt", "", labelText), el("dd", "", value));
  }

  function paymentRecord(record) {
    const amount = record.amountCents === null ? "Amount unavailable" :
      `${record.amountCents < 0 ? "−" : "+"}${paymentMoney(record.currency, Math.abs(record.amountCents))}`;
    const effective = el("time", "", paymentTime(record.effectiveAt));
    const observed = el("time", "", paymentTime(record.observedAt));
    if (Number.isSafeInteger(record.effectiveAt)) effective.dateTime = new Date(record.effectiveAt).toISOString();
    if (Number.isSafeInteger(record.observedAt)) observed.dateTime = new Date(record.observedAt).toISOString();
    return el("li", "ws-payment-evidence-record",
      el("div", "ws-payment-evidence-record-head",
        grow(el("h3", "", paymentKinds[record.kind] ?? "Payment evidence"),
          meta(`${record.source} · ${record.reference}`)), state(record.status, paymentTone(record.status))),
      el("dl", "ws-payment-evidence-facts",
        paymentFact("Business", record.business), paymentFact("Currency", record.currency),
        paymentFact("Amount", amount), paymentFact("Effective", effective), paymentFact("Observed", observed)));
  }

  function paymentTrail(trail) {
    const bankMovement = trail.bankNetCents === null ? trail.bankStatus : paymentMoney(trail.currency, trail.bankNetCents);
    const bankValue = el("span", "ws-payment-evidence-bank-value", bankMovement, state(trail.bankStatus, paymentTone(trail.bankStatus)));
    return inline(
      el("dl", "ws-payment-evidence-totals",
        paymentFact("Net customer receipts", paymentMoney(trail.currency, trail.customerNetCents)),
        paymentFact("Provider fee", trail.feeCents === null ? "Unavailable" : paymentMoney(trail.currency, trail.feeCents)),
        paymentFact("Net bank movement", bankValue)),
      trail.records.length ? el("ol", "ws-payment-evidence-records", ...trail.records.map(paymentRecord)) :
        el("p", "ws-empty", "No payment source records are available."),
      trail.review.length ? el("ul", "ws-payment-evidence-review", ...trail.review.map(reason => el("li", "", reason))) : null,
      meta(trail.ownerPayoutLabel));
  }

  function customerPaymentEvidence() {
    const host = el("div", "ws-customer-payment-evidence");
    const list = el("div", "ws-customer-payment-list");
    const nodes = new Map();
    let signature;

    function itemFor(payment) {
      const summary = el("summary", "ws-customer-payment-summary");
      const panel = el("div", "ws-customer-payment-detail");
      const details = el("details", "ar-details", summary, el("div", "ar-stack", panel));
      details.dataset.paymentId = payment.id;
      const item = { details, summary, panel, loading: false, loaded: false, signature: "" };
      details.addEventListener("toggle", () => { if (details.open) void loadDetail(item, true); });
      return item;
    }

    async function loadDetail(item, retry = false) {
      if (item.loading || (item.loaded && !retry)) return;
      item.loading = true;
      item.panel.setAttribute("aria-busy", "true");
      item.panel.replaceChildren(meta("Loading payment evidence…"));
      try {
        const { trail } = await get(`/api/customer-payment-trail?id=${encodeURIComponent(item.details.dataset.paymentId)}`);
        item.panel.replaceChildren(paymentTrail(trail));
        item.loaded = true;
      } catch {
        item.loaded = false;
        item.panel.replaceChildren(state("Payment evidence is unavailable.", "failed"), action("Try again", () => void loadDetail(item, true)));
      } finally {
        item.loading = false;
        item.panel.removeAttribute("aria-busy");
      }
    }

    function render(payments) {
      const next = JSON.stringify(payments);
      if (next === signature) return;
      signature = next;
      host.setAttribute("aria-busy", "false");
      let section = host.querySelector(".ws-customer-payment-card");
      if (!section) {
        section = card(
          inline(grow(el("h2", "", "Customer payment evidence"),
            meta("Customer receipts and bank movement")), meta("Read only")),
          el("p", "ws-payment-evidence-intro", "Customer receipts, provider settlement, and bank movement are separate records. Owner payout needs its own verified evidence."),
          list);
        section.classList.add("ws-customer-payment-card");
        host.replaceChildren(section);
      }
      if (payments.length) list.querySelector(":scope > .ws-empty")?.remove();
      const keep = new Set();
      const nextNodes = new Map();
      payments.forEach((payment, index) => {
        let item = nodes.get(payment.id);
        if (!item) item = itemFor(payment);
        const itemSignature = JSON.stringify(payment);
        if (item.signature !== itemSignature) {
          item.summary.replaceChildren(
            grow(el("strong", "", payment.business), meta(`${payment.reference} · ${payment.currency}`)),
            grow(el("strong", "", `${paymentMoney(payment.currency, payment.netCents)} net customer receipts`),
              meta(`Bank evidence · ${payment.bankStatus}`)),
            state(payment.status, paymentTone(payment.status)));
          item.signature = itemSignature;
          if (item.details.open && item.loaded) void loadDetail(item, true);
        }
        const at = list.children[index];
        if (at !== item.details) list.insertBefore(item.details, at ?? null);
        keep.add(payment.id);
        nextNodes.set(payment.id, item);
      });
      for (const [id, item] of nodes) if (!keep.has(id)) item.details.remove();
      nodes.clear();
      for (const [id, item] of nextNodes) nodes.set(id, item);
      if (!payments.length) list.replaceChildren(el("p", "ws-empty", "No customer payment evidence is recorded."));
    }

    let loading = false;
    async function refresh() {
      if (loading) return;
      loading = true;
      host.setAttribute("aria-busy", "true");
      try {
        const result = await get("/api/customer-payment-trail");
        render(Array.isArray(result.payments) ? result.payments : []);
      } catch {
        signature = undefined;
        host.setAttribute("aria-busy", "false");
        host.replaceChildren(card(
          el("h2", "", "Customer payment evidence"),
          state("Customer payment evidence is unavailable.", "failed"),
          action("Try again", () => void refresh())));
      } finally {
        loading = false;
      }
    }

    void refresh();
    return { host, refresh };
  }

  function moneyReceivedTrend() {
    const result = el("div", "");
    result.setAttribute("aria-busy", "true");
    const period = el("select", "", new Option("Last 7 days", "7"), new Option("Last 30 days", "30"));
    let request = 0;
    let signature;
    let points;
    async function update(background = false) {
      if (background && result.getAttribute("aria-busy") === "true") return;
      const revision = ++request;
      result.setAttribute("aria-busy", "true");
      if (!background) result.replaceChildren(meta("Loading confirmed receipts…"));
      try {
        const { points: next } = await receiptTrend(period.value, main);
        if (revision !== request) return;
        const snapshot = JSON.stringify(next);
        if (background && snapshot === signature) return;
        const plot = result.querySelector("receipt-graph");
        const index = plot?.querySelector("input[type=range]")?.valueAsNumber;
        const graph = receiptLine(next, points?.[index]?.date, plot ?? undefined);
        if (!plot) result.replaceChildren(graph);
        points = next;
        signature = snapshot;
      } catch {
        if (revision !== request) return;
        signature = undefined;
        result.replaceChildren(inline(state("The daily amounts couldn’t be loaded.", "failed"),
          action("Try again", () => update())));
      } finally {
        if (revision === request) result.setAttribute("aria-busy", "false");
      }
    }
    period.addEventListener("change", () => update());
    watchVisible(() => update(true));
    void update();
    const trend = card(
      inline(grow(el("h2", "", "Confirmed receipts · AUD")),
        el("label", "ws-receipt-period", el("span","visually-hidden","Period"), period)), result);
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
        watchVisible(loadRevenueGoals);
      } else {
        const pendingRead = current === "overview" ? get("/api/purchase-notifications").then(result => result.pending, () => null) : null;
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
          const pending = await pendingRead;
          pane.classList.add("ws-finance-overview");
          const amounts = {};
          let ledger = recordedMoney(finances, pending, amounts);
          const evidence = customerPaymentEvidence();
          const setup = agentSetupEmpty();
          setup.hidden = !!agents.length;
          pane.replaceChildren(moneyReceivedTrend(), ledger, evidence.host, financeCalendar(main), setup);
          let signature = JSON.stringify([finances, pending?.length]);
          watchVisible(async () => {
            try {
              const [next, requests] = await Promise.all([get("/api/agents"), get("/api/purchase-notifications")]);
              setup.hidden = !!next.agents.length;
              void evidence.refresh();
              const snapshot = JSON.stringify([next.finances, requests.pending.length]);
              if (snapshot !== signature) {
                const focus = ledger.contains(document.activeElement) ? document.activeElement.href : null;
                const replacement = recordedMoney(next.finances, requests.pending, amounts);
                ledger.replaceWith(replacement);
                ledger = replacement;
                signature = snapshot;
                if (focus) [...ledger.querySelectorAll("a")].find(a => a.href === focus)?.focus({preventScroll:true});
              }
              status.textContent = "";
            } catch { status.textContent = "Showing last confirmed totals. Retrying…"; }
          });
          pane.hidden = false;
        } else if (current === "model-costs") {
          const pane = $("finance-model-costs");
          pane.hidden = false;
          let signature;
          async function renderCosts(agents) {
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
            const next = JSON.stringify([reported, unconfirmed.map(node => node.textContent), empty.map(node => node.textContent)]);
            if (signature === next || pane.contains(document.activeElement)) return;
            signature = next;
            const maximum = reported[0]?.value ?? 0;
            const rows = reported.map(record => el("li", "ws-cost-entry", el("div", "ws-cost-label", el("strong", "", record.title),
              metricText(modelAmount(record.value))), el("span", "ar-meta", metricText(record.calls), record.calls === 1 ? " call" : " calls"),
              maximum > 0 ? comparisonBar(record.value, maximum) : null));
            pane.replaceChildren(...[
              el("p", "ws-muted", "This month (UTC), in USD. API estimates and unconfirmed subscription charges aren’t confirmed bank spending."),
              maximum > 0 ? meta(`Bar scale: USD 0 to ${modelAmount(maximum)}.`) : null,
              rows.length ? el("ul", "ws-list ws-cost-list", ...rows) : null,
              unconfirmed.length ? el("section", "", el("h2", "", "Costs to check"), rowList(unconfirmed, "")) : null,
              empty.length ? rowList(empty, "") : null,
              !rows.length && !unconfirmed.length && !empty.length ? el("p", "ws-empty", "No model costs reported this month.") : null].filter(Boolean));
          }
          await renderCosts(agents);
          watchVisible(async () => {
            try {
              await renderCosts((await get("/api/agents")).agents);
              status.textContent = "";
            } catch { status.textContent = "Showing last confirmed costs. Retrying…"; }
          });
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
    } finally {
      status.removeAttribute("data-screen-starting");
    }
  }

  return load();
}

if (document.querySelector('script[src="/workspace-finance.js"]')) {
  void mountFinance(document.getElementById("main-content"));
}
