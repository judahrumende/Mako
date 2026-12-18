import { audNumber, setNumber } from "./workspace-numbers.js";
import { connectivityNotice } from "./workspace-connectivity.js";
import { capacityNotice, observeWorking, workingLabel } from "./workspace-activity.js";
import { receiptLine } from "./workspace-receipt-chart.js";
import { agentPath, agentSetupEmpty, agentStatus, aud, button, el, get, jobPath, jobStatus, jobTime, jobTitle, link, primary, readPendingRun, recordedTime, row, rowList, showWorkspacePage } from "./workspace-ui.js";
import { agent, card, disclosure, grow, icon, label, meta, row as inline, stack } from "./workspace-library.js";
import { screenPath } from "./workspace-screen.js";
import { expenseRequests } from "./workspace-expense-requests.js";

const executionFreshMs = 20_000;
const readInterval = 10_000;
const financeInterval = 30_000;
const countLabel = (count, noun) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const money = cents => Number.isFinite(cents) ? aud(cents) : "Unavailable";
const usdFormat = new Intl.NumberFormat(undefined, {
  style: "currency", currency: "USD", currencyDisplay: "code", maximumFractionDigits: 9,
});
const usd = nanos => Number.isFinite(nanos) ? usdFormat.format(nanos / 1_000_000_000) : "Unavailable";
const status = (label, state, mark) => {
  const node = el("span", "ac-status", el("span", `ac-mark ${mark}`, ""), label);
  node.dataset.state = state;
  node.firstChild.setAttribute("aria-hidden", "true");
  return node;
};
const clock = (label, state = "unavailable") => status(label, state, "ph ph-clock");
const fresh = (at, now = Date.now()) => Number.isFinite(at) && at <= now && now - at < executionFreshMs;

const healthLabels = {
  unconfigured: "Not configured", unverified: "Unverified", expired: "Expired", unavailable: "Unavailable",
  rejected: "Access rejected", stale: "Stale", verified: "Verified",
};
function renderConnections(region, connections) {
  const rows = [];
  if (!connections) rows.push(meta("Connection health unavailable. Home will check again automatically."));
  else for (const item of Object.values(connections)) {
    const last = recordedTime(item.lastSuccessAt);
    const remedy = item.remedy ? link(item.remedy, item.href) : null;
    if (remedy) remedy.dataset.provider = item.id;
    rows.push(stack(
      label(`${item.provider} · ${healthLabels[item.state] ?? "Unavailable"}`),
      meta(`${item.work} · ${last ? `Last success ${last}` : "No confirmed success"}`),
      item.source ? meta(`${item.source} checked ${recordedTime(item.checkedAt)}`) : null,
      remedy,
    ));
  }
  replaceRegion(region, rows);
}

function commercialPanel() {
  const names = { research: "Research", contact: "Contact", invoice: "Invoice", settlement: "Settlement",
    delivery: "Delivery", unattended: "Unattended operation" };
  const states = { ready: "Ready", manual: "Manual", blocked: "Blocked" };
  const sections = Object.entries(names).map(([id, title]) => {
    const body = stack();
    const node = disclosure(title, body);
    return { id, title, body, node, heading: node.querySelector("summary") };
  });
  const notice = meta("Checking commercial readiness…");
  const limits = stack();
  const node = disclosure("Commercial readiness", notice, limits, ...sections.map(section => section.node));
  function render(capabilities) {
    notice.textContent = capabilities
      ? "Manual steps require the Owner. These checks do not authorise spending, contact or delivery."
      : "Commercial readiness unavailable. Home will check again automatically.";
    const spending = capabilities?.research?.spending;
    limits.hidden = !spending;
    if (spending) {
      limits.replaceChildren(
        label(`Fleet remaining this UTC month · ${money(spending.remainingAudCents)} · ${usd(spending.remainingUsdNanos)}`),
        meta(`Available for purchases · ${money(spending.availableAudCents)} · Protected reserve · ${money(spending.protectedAudCents)}`),
        meta(`Chief API remaining · ${usd(spending.chiefRemainingNanos)} · Per request · ${usd(spending.chiefRequestNanos)}`),
      );
    }
    for (const section of sections) {
      const stage = capabilities?.[section.id];
      if (!stage && section.node.contains(document.activeElement)) node.querySelector("summary").focus();
      section.node.hidden = !stage;
      if (!stage) continue;
      const title = `${section.title} · ${states[stage.state] ?? "Unavailable"}`;
      if (section.heading.textContent !== title) section.heading.textContent = title;
      replaceRegion(section, [label(stage.scope), ...stage.checks.map(check => {
        const last = recordedTime(check.lastSuccessAt);
        const remedy = check.reason ? link(check.remedy, check.href) : null;
        if (remedy) remedy.dataset.provider = check.key;
        return stack(meta(`${check.source} · ${check.verification} check · ${check.freshness} · ${last ? `Last confirmed ${last}` : "No confirmed success"}`),
          check.reason ? meta(check.reason) : null, remedy);
      })]);
    }
  }
  return { node, render };
}

function panel(title, action) {
  const heading = el("h2", "", title);
  heading.tabIndex = -1;
  const body = el("div", "owner-home-panel-body", meta("Checking recorded data…"));
  const node = card(el("div", "owner-home-panel-head", heading, action), body);
  node.classList.add("owner-home-panel");
  return { node, heading, body };
}

function replaceRegion(region, content) {
  const focused = region.body.contains(document.activeElement) ? document.activeElement : null;
  const next = el("div", "", ...content);
  if (region.body.innerHTML === next.innerHTML) return;
  region.body.replaceChildren(...next.childNodes);
  if (focused) {
    const links = [...region.body.querySelectorAll("a")].filter(item =>
      focused.dataset.provider ? item.dataset.provider === focused.dataset.provider : item.href === focused.href);
    const replacement = links.find(item => item.querySelector("strong")?.textContent === focused.querySelector("strong")?.textContent) ?? links[0];
    (replacement ?? region.heading).focus({ preventScroll: true });
  }
}

function metric(label, value, description) {
  return el("div", "owner-home-metric", el("dt", "", label),
    el("dd", "", value), el("dd", "ws-meta", description));
}

function modelCosts(growth, fleet) {
  if (!Array.isArray(growth?.providerCosts)) return { usd: null, note: "Couldn’t check recorded model costs." };
  const known = growth.providerCosts.filter(charge => Number.isFinite(charge.costNanos));
  const incomplete = growth.providerCosts.length !== known.length || !fleet || fleet.agents.some(agent => agent.state === "unavailable");
  const total = known.reduce((sum, charge) => sum + charge.costNanos, 0);
  return {
    usd: incomplete && !known.length ? null : total / 1e9,
    unavailable: "Unconfirmed",
    note: incomplete ? "Confirmed amounts only · some charges unconfirmed." : "Confirmed model charges after credits.",
  };
}

function resultRow(job, stale) {
  return row({
    title: jobTitle(job.title ?? ""),
    subtitle: [job.agentName, job.activity, jobTime(job), stale || job.lastConfirmed ? "Last confirmed" : null].filter(Boolean).join(" · "),
    href: jobPath(job.agentId, job.id), end: job.ownerResolved ? clock("Resolved by owner") : jobStatus(job),
  });
}

function businessRow(agent, profile, stale, working) {
  const chief = agent.id === "chief-of-staff";
  const unavailable = stale || agent.state === "unavailable";
  const agentBadge = working ? status("Working", "running", "ac-spinner")
    : unavailable ? clock("Status unavailable")
    : agent.state === "running" ? clock("Execution unconfirmed") : agentStatus(agent);
  return row({
    title: agent.name, identity: agent.id, avatarSelection: chief ? profile?.avatar ?? agent.avatar : agent.avatar,
    subtitle: [chief ? "Chief of Staff" : agent.taskSummary, !chief && !unavailable
      ? agent.earnings === "earning" ? "Confirmed receipts" : agent.earnings === "not-earning" ? "No receipts recorded" : "Receipts unavailable"
      : null].filter(Boolean).join(" · "),
    href: agent.id === "chief-of-staff" ? "/chief" : `/agents?bot=${encodeURIComponent(agent.id)}&view=overview`, end: agentBadge,
  });
}

function islandMark() {
  const pixels = [
    "                  yyyy",
    "      b          yyyyyy       b",
    "     bbb         yyyyyy",
    "      b          pppppp",
    "            v     pppp",
    "           vvv           v",
    "          vvvvv         vvv",
    "      b  bbbbbbb       vvvvv     b",
    "     bbbbbbbbbbbb     bbbbbbb   bbb",
    "   bbbbbbbbbbbbbbb  bbbbbbbbbbbbbbbbb",
    " ccccccccccccccccccppppcccccccccccccccc",
    "     ccccccc   cccyyyyyccc   ccccc",
    "  bbbb     bbbbb   ppp   bbbbb    bbb",
    "        ccccc     yyyy     ccccc",
    "    bb       bbb   pp   bbb      bb",
    "          cc      cccc       cc",
  ];
  const art = el("div", "home-island");
  art.setAttribute("aria-hidden", "true");
  for (const line of pixels) {
    const strip = el("div", "");
    for (const point of line.trimEnd()) strip.append(el("span", point.trim()));
    art.append(strip);
  }
  return art;
}

function setupGuide() {
  const intro = agentSetupEmpty();
  intro.classList.add("home-intro");
  intro.querySelector("h2").after(el("p", "", "Start with a Chief of Staff. It coordinates work, tracks spending and brings decisions back to you."));
  intro.append(islandMark());
  const steps = [
    ["plug", "Connect", "Link ChatGPT and your OpenAI API key."],
    ["crosshair", "Invest", "Set starting funds and a spending limit."],
    ["sliders-horizontal", "Enable", "Choose business tools and permissions."],
    ["lightning", "Launch", "Follow your Chief’s first review."],
  ];
  const guide = card(...steps.map(([glyph, title, detail]) =>
    inline(icon(glyph), grow(label(title), meta(detail)))));
  guide.classList.add("home-steps");
  const shortcuts = [
    ["Agent connections", "Check your AI providers", "coral", "/settings#connections"],
    ["Finance", "Review payments and model costs", "ledger", "/finance"],
    ["Help", "Learn how the workspace runs", "docs", "/help"],
  ];
  const resources = card(...shortcuts.map(([title, detail, art, href]) => {
    const item = link(agent(title, detail, art), href, "home-shortcut");
    item.append(icon("caret-right"));
    return item;
  }));
  resources.classList.add("home-resources");
  return el("div", "home-guide", intro,
    el("section", "", el("h2", "", "Setup guide"), guide),
    el("section", "", el("h2", "", "Workspace shortcuts"), resources));
}

export async function mountHome(root) {
  root.classList.add("owner-home");
  const sources = new Map();
  const value = name => sources.get(name)?.value;
  const stale = name => sources.get(name)?.stale !== false;
  const update = async (name, read) => {
    try {
      let data = await read();
      if (!data) throw new Error("Unavailable");
      if (name === "fleet") {
        const previous = new Map((value(name)?.agents ?? []).map(agent => [agent.id, agent]));
        data = { ...data, agents: data.agents.map(agent => {
          const known = previous.get(agent.id);
          return known && agent.state === "unavailable" ? { ...agent, name: known.name, taskSummary: known.taskSummary } : agent;
        }) };
      }
      sources.set(name, { value: data, stale: data.stale === true, at: Date.now() });
    } catch {
      sources.set(name, { ...sources.get(name), stale: true });
    }
  };
  const overviewStale = () => stale("overview") || !fresh(value("overview")?.checkedAt);
  const confirmedEmptyFleet = () => !stale("fleet") && value("fleet")?.agents.length === 0 &&
    !stale("readiness") && value("readiness")?.chief === "missing";
  let workingIds = new Set();
  let paused;
  let pauseKnown = false;
  let saving = false;
  let pauseRevision = 0;
  let refreshing = false;
  let freshnessTimer;
  let lastFinanceRead = 0;
  let trendRevision = 0;
  let selectedPeriod = "7";
  let chartPoints;
  let chartSignature;
  let chartUnavailable = false;

  const fleetStatus = el("span", "", "Checking fleet status…");
  const workingLink = link("Checking activity…", "/live#working");
  const operating = el("div", "owner-home-operating", fleetStatus, " · ", workingLink);
  operating.setAttribute("role", "status");
  const pauseNote = meta("Pause stops new dispatch. In-flight work may stop at a safe checkpoint.");
  const pauseFeedback = el("p", "ws-meta owner-home-pause-feedback");
  pauseFeedback.setAttribute("role", "status");
  const pauseControl = button("Checking fleet…", changePause, primary);
  pauseControl.setAttribute("aria-disabled", "true");
  const updated = meta("Checking workspace…");
  const configuration = meta("Checking Chief and execution mode…");
  const connections = stack();
  const health = disclosure("Connection health", connections,
    meta("Verified means access succeeded in the last 15 minutes. Home does not contact providers."),
    meta("You can review saved work. Other services can continue within existing permissions and limits."),
    meta("ChatGPT and Gmail try to refresh expired sessions on use. Reconnect if access is rejected."),
    meta("Only default replies can switch to the approved, capped API if ChatGPT definitively rejects the request or is unavailable before dispatch. A selected model never switches."),
    meta("Jobs and delegated work require the capped API and never use the subscription."));
  const healthRegion = { body: connections, heading: health.querySelector("summary") };
  const commercial = commercialPanel();
  const decisionLink = link("", "#owner-decisions", "ws-link");
  decisionLink.hidden = true;
  const autopilotControl = el("div", "owner-home-control", pauseControl, pauseNote, pauseFeedback);
  const header = el("header", "owner-home-header",
    el("div", "owner-home-title", el("h1", "", "Home"), operating, configuration, updated, decisionLink, commercial.node, health), autopilotControl);
  const setup = el("div", "");
  const headline = el("dl", "owner-home-metrics");
  const receipts = el("span");
  const purchases = el("span");
  const profit = el("span");
  const modelCostsValue = el("span");
  const period = el("select", "", new Option("Last 7 days", "7"), new Option("Last 30 days", "30"));
  const trend = panel("Confirmed receipt trend", el("label", "owner-home-period", el("span", "", "Period"), period));
  const chart = el("div", "owner-home-chart");
  const chartNotice = meta("Checking confirmed receipts…");
  trend.body.replaceChildren(chart, chartNotice);
  const costs = el("dl", "owner-home-cost-values");
  const payout = el("dl", "owner-home-cost-values");
  const payoutNotice = meta("Checking payout evidence…");
  const payoutDetails = el("section", "owner-home-payout",
    el("div", "owner-home-panel-head", el("h3", "", "Owner payouts"), link("Review payouts in Finance", "/finance?tab=overview")),
    payout, payoutNotice);
  const businesses = panel("Businesses & workers", link("Agents", "/agents"));
  const allDecisions = link("View all decisions", "/inbox");
  allDecisions.hidden = true;
  const decisions = panel("Owner decisions", allDecisions);
  decisions.node.id = "owner-decisions";
  const recent = panel("Recent results");
  const chiefWork = panel("Chief’s next action");
  chiefWork.node.id = "chief-work";
  const host = el("footer", "owner-home-host",
    el("span", "", "Local operation"), meta("You can close this tab. Work can continue while this Mac stays awake and connected."));
  const scope = el("p", "ws-warning owner-home-notice");
  const browserRequests = el("div", "");
  browserRequests.hidden = true;
  async function refreshBrowserRequests() {
    if (browserRequests.contains(document.activeElement)) return;
    try {
      const { requests } = await get("/api/browser-attention");
      if (browserRequests.contains(document.activeElement)) return;
      browserRequests.replaceChildren(...requests.map(item => {
        const registration = item.kind === "registration";
        return card(el("h2", "", registration ? "Account registration" : "Verification needed"),
          meta([item.agentId, item.site].filter(Boolean).join(" · ")),
          link(registration ? "Review registration" : "Review verification", screenPath(item.agentId, item.jobId)));
      }));
      browserRequests.hidden = requests.length === 0;
    } catch {
      if (!browserRequests.hidden) browserRequests.replaceChildren(meta("Browser status unavailable. Check Agents."));
    }
  }
  const fundingRequests = el("div", "");
  fundingRequests.hidden = true;
  scope.hidden = true;
  scope.setAttribute("role", "status");
  const financialOverview = card(
    el("div", "owner-home-panel-head", el("h2", "", "Financial overview"), link("Finance", "/finance")), headline, payoutDetails,
    disclosure("Cost details", costs,
      meta("These totals aren’t your bank balance. USD model costs stay separate until conversion to AUD is verified.")));
  financialOverview.classList.add("owner-home-finance");
  const dashboard = el("div", "owner-home-grid", trend.node, decisions.node, recent.node, businesses.node);
  let connection;
  const notice = connectivityNotice(state => {
    if (connection === state) return;
    connection = state;
    renderHeader();
  });
  const capacity = capacityNotice(healthRegion.heading);
  showWorkspacePage(root, header, notice, capacity.node);

  function renderHeader() {
    const fleet = value("fleet");
    const overview = value("overview");
    const dispatcher = overview?.dispatcher;
    const current = !overviewStale();
    capacity.render(current && pauseKnown && !paused && connection === "online" ? overview : null);
    const readiness = stale("readiness") ? null : value("readiness");
    const chief = readiness?.chief === "configured" ? "Chief configured"
      : readiness?.chief === "missing" ? "Chief not set up" : "Chief status unavailable";
    const mode = readiness?.mode === "fixture" ? "Simulated execution"
      : readiness?.mode === "real" ? "Real execution mode"
      : readiness?.mode === "off" ? "Dashboard execution off" : "Execution mode unavailable";
    configuration.textContent = `${chief} · ${mode}`;
    renderConnections(healthRegion, readiness?.connections);
    commercial.render(readiness?.capabilities);
    let label;
    if (!pauseKnown) label = clock("Fleet pause status unavailable");
    else if (paused) label = clock("Fleet paused");
    else if (connection === "unavailable") label = clock("Check connection");
    else if (connection && connection !== "online") label = clock("Online work paused");
    else if (confirmedEmptyFleet()) label = clock("Not set up");
    else if (!current || stale("fleet")) label = clock("Operating status unavailable");
    else if (stale("readiness")) label = clock("Provider availability unknown");
    else if (readiness?.chief === "unavailable" || fleet?.agents.length === 0) label = clock("Check configuration", "attention");
    else if (dispatcher?.state === "available" && fresh(dispatcher.lastObservedAt)) label = status("Automation enabled", "done", "ph ph-check-circle");
    else if (dispatcher?.state === "manual") label = clock("Manual execution only");
    else if (dispatcher?.state === "paused") label = clock("Dispatch blocked", "attention");
    else label = clock("Dispatcher status unavailable");
    if (fleetStatus.innerHTML !== label.outerHTML) fleetStatus.replaceChildren(label);
    pauseControl.textContent = saving ? "Saving…" : pauseKnown ? paused ? "Resume operations" : "Pause operations" : "Pause status unavailable";
    pauseControl.setAttribute("aria-disabled", String(saving || !pauseKnown));
    autopilotControl.hidden = pauseKnown && !paused && !stale("fleet") && fleet?.agents.length === 0;
    pauseNote.textContent = paused && pauseKnown
      ? "New dispatch is paused. In-flight work retains its actual state."
      : "Pause stops new dispatch. In-flight work may stop at a safe checkpoint.";
    const checked = value("overview")?.checkedAt;
    const observed = recordedTime(checked);
    updated.textContent = observed ? `${current ? "Activity checked" : "Last activity check"} ${observed}` : "No confirmed activity check";
  }

  function renderFinance() {
    const position = value("position");
    const results = stale("position") ? null : position?.results;
    const fleet = value("fleet");
    const growth = value("growth");
    const finances = fleet?.finances;
    const model = modelCosts(growth, fleet);
    const receiptNote = Number.isFinite(finances?.grossCents) ? stale("fleet") ? "Last confirmed fleet total" : "Current fleet · reversals excluded" : "Receipt total unavailable";
    setNumber(modelCostsValue, model.usd, {
      format: { style: "currency", currency: "USD", currencyDisplay: "code", maximumFractionDigits: 9 },
      stale: stale("growth"), unavailable: model.unavailable,
    });
    headline.replaceChildren(metric("Confirmed receipts", audNumber(finances?.grossCents, receipts, stale("fleet")), receiptNote),
      metric("Paid purchases", audNumber(finances?.spentCents, purchases, stale("fleet")), stale("fleet") ? "Last confirmed AUD expenses" : "Recorded AUD expenses only"),
      metric("Model costs", modelCostsValue, stale("growth") ? "Last recorded USD amounts · refresh unavailable" : model.note),
      metric("Profit", audNumber(results?.profitCents ?? null, profit),
        results?.issues[0] ?? (results ? "All time · after shared costs" : "Financial reconciliation unavailable.")));
    const owner = position?.ownerPayout;
    const last = recordedTime(position?.results?.through);
    const current = !stale("position");
    const allocation = owner?.allocation;
    payout.replaceChildren(
      metric("Verified Owner payouts", audNumber(current ? owner?.verifiedCents : null), "Independent statement credits, less returns"),
      metric("Minimum still due", audNumber(current ? allocation?.outstandingCents : null),
        current && allocation ? `Target ${money(allocation.minimumCents)} · by ${new Date(allocation.deadline).toLocaleDateString()}` : "Target unavailable"),
      metric("Awaiting receipt", audNumber(current ? owner?.pendingCents : null), "Transfers without a verified credit"));
    payoutNotice.textContent = !current
      ? `Payout refresh unavailable.${last ? ` Last checked ${last}.` : ""} Check Finance or wait for the next refresh.`
      : !owner ? "Starting funds or payout evidence are not configured. Review Finance."
      : owner.legacyCents || owner.restorationCents ? "Earlier or returned payouts need statement review in Finance."
      : !results || results.profitCents === null ? "Costs or obligations need reconciliation before Profit can be confirmed. Review Growth in Finance."
      : `All-time evidence checked ${last ?? "on refresh"}. Only verified credits count toward the target.`;
    if (current && results?.issues?.length) {
      const remedy = link("Review costs in Growth", "/finance?tab=growth");
      payoutNotice.append(" ", remedy);
    }
    const reconciled = growth?.reconciled === true && !stale("growth");
    costs.replaceChildren(
      metric("Merchant processing fees", money(growth?.cardFeesCents), stale("growth") ? "Last recorded AUD total" : "AUD · recorded fees"),
      metric("Additional cash expenses", reconciled ? money(growth.review?.cashExpensesCents) : "Unconfirmed", reconciled ? "AUD · recorded reconciliation" : "Current expense reconciliation required"),
      metric("Economic labor", reconciled ? money(growth.review?.laborCents) : "Unconfirmed", reconciled ? "AUD · recorded reconciliation" : "Current economic cost reconciliation required"),
      ...(results?.orders ?? []).slice(-3).reverse().map(order =>
        metric(`Order contribution · ${order.reference}`, audNumber(order.contributionCents),
          order.missing[0] ?? (order.accepted ? "Before shared costs" : "No active accepted sale"))));
  }

  function renderActivity() {
    const choice = value("chiefWork")?.choice;
    const unavailable = stale("chiefWork");
    chiefWork.node.hidden = !choice && !unavailable && confirmedEmptyFleet();
    chiefWork.heading.textContent = choice?.finished ? "Chief’s last action" : "Chief’s next action";
    replaceRegion(chiefWork, [
      unavailable ? meta(choice ? "Showing the last confirmed action. Refresh unavailable." : "Chief’s work unavailable. Checking again automatically.") : null,
      choice ? stack(label(choice.action), meta(choice.reason), meta(choice.status),
        choice.outcome ? meta(choice.outcome) : null,
        choice.jobId ? link("View Job", jobPath("chief-of-staff", choice.jobId)) : link("Open Chief of Staff", "/chief")) :
        !unavailable && !confirmedEmptyFleet() ? meta("No next action recorded. The Chief’s workspace shows its available context.") : null,
    ]);
    const fleet = value("fleet");
    const overview = value("overview");
    const oldOverview = overviewStale();
    const partial = oldOverview || overview?.partial || !overview?.summary?.complete;
    const active = overview?.active ?? [];
    const summary = overview?.summary;
    const results = overview?.recent ?? [];
    replaceRegion(recent, [
      meta(oldOverview ? "Result refresh unavailable. Showing last-confirmed records." : partial ? "Some result records are unavailable." : "Most recent recorded job outcomes"),
      rowList(results.map(job => resultRow(job, oldOverview)), partial ? "Results could not be fully checked." : "No finished work recorded yet.")]);

    const workers = fleet?.agents ?? [];
    const chief = workers.find(agent => agent.id === "chief-of-staff");
    const other = workers.filter(agent => agent !== chief);
    const fleetPartial = stale("fleet") || workers.some(agent => agent.state === "unavailable");
    const ordered = [...(chief ? [chief] : []), ...other];
    replaceRegion(businesses, [
      meta(fleetPartial ? "Some agent records are unavailable." : `${countLabel(other.length, chief ? "worker" : "agent")}${chief ? " · 1 Chief of Staff" : ""}`),
      rowList(ordered.map(agent => businessRow(agent, agent === chief ? overview?.profile : null, stale("fleet"), workingIds.has(agent.id))),
        fleetPartial ? "Couldn’t check business and worker records." : "No agents recorded.")]);
    if (confirmedEmptyFleet()) {
      if (!setup.childElementCount) setup.append(setupGuide());
    } else if (setup.childElementCount) {
      if (setup.contains(document.activeElement)) workingLink.focus({ preventScroll: true });
      setup.replaceChildren();
    }

    const purchases = stale("purchases") && !partial ? [] : value("purchases")?.pending ?? [];
    const purchaseLinks = new Set(purchases.map(purchase => `/finance?tab=purchases&agent=${encodeURIComponent(purchase.agent)}`));
    const attention = (overview?.attention ?? []).flatMap(item => {
      const href = new URL(item.href, location.origin);
      const path = href.pathname + href.search + href.hash;
      if (href.origin !== location.origin || purchaseLinks.has(path) && !stale("purchases")) return [];
      return [row({ title: jobTitle(item.title ?? ""), subtitle: item.action, href: path, end: status("Review", "attention", "attention-dot") })];
    });
    attention.push(...purchases.map(purchase => row({
      title: `Purchase from ${purchase.merchant}`,
      subtitle: [aud(purchase.amountCents), purchase.reason, stale("purchases") ? "Last confirmed request" : ""].filter(Boolean).join(" · "),
      href: `/finance?tab=purchases&agent=${encodeURIComponent(purchase.agent)}`, end: status("Review", "attention", "attention-dot"),
    })));
    const growth = value("growth");
    if (!stale("growth")) {
      for (const reference of growth.missingTax ?? []) attention.push(row({
        title: `Invoice ${reference}`, subtitle: "Review original GST treatment", href: "/finance?tab=growth", end: status("Review", "attention", "attention-dot"),
      }));
      for (const order of growth.orders ?? []) if (order.paid && order.deliveryReceipt && !order.accepted) attention.push(row({
        title: `Delivery ${order.invoiceId}`, subtitle: "Record customer acceptance evidence", href: "/finance?tab=growth", end: status("Review", "attention", "attention-dot"),
      }));
    }
    if (!stale("fleet")) for (const agent of workers) {
      if (agent.state !== "unavailable" && agent.needsKey && !agent.canAuthorizeWork)
        attention.push(row({ title: agent.name, subtitle: "Required model connection is missing", href: `${agentPath(agent.id)}?tab=settings#providers`, end: status("Connect", "attention", "attention-dot") }));
    }
    if (readPendingRun()) attention.unshift(row({ title: "Unconfirmed job submission", subtitle: "Check the original request before starting again.", href: "/jobs/new", end: status("Recover", "attention", "attention-dot") }));
    const decisionsPartial = partial || stale("purchases") || stale("growth") || fleetPartial;
    allDecisions.hidden = attention.length === 0 && !decisionsPartial;
    decisionLink.hidden = attention.length === 0;
    decisionLink.textContent = `${countLabel(attention.length, "decision")} to review`;
    replaceRegion(decisions, [
      decisionsPartial ? meta("Some decisions could not be checked.") : null,
      rowList(attention, decisionsPartial ? "Decision status unavailable." : "No owner decisions required right now."),
      !decisionsPartial && summary?.review > attention.length ? meta(`${summary.review} recorded reviews in total. Showing available review links.`) : null]);
    const hasRecords = active.length || results.length || attention.length || overview?.summary?.scheduled ||
      fleet?.finances?.grossCents || fleet?.finances?.spentCents || fleet?.finances?.paidCount ||
      growth?.orders?.length || growth?.providerCosts?.length || growth?.cardFeesCents || value("position")?.results;
    const onlySetup = confirmedEmptyFleet() && !decisionsPartial && !hasRecords;
    financialOverview.hidden = dashboard.hidden = onlySetup;
    scope.hidden = !["fleet", "overview", "purchases", "growth", "readiness"].some(stale) && !partial && !fleetPartial;
    const notice = "Some workspace activity is unavailable. Checking again automatically.";
    if (scope.textContent !== notice) scope.textContent = notice;
  }

  function render() {
    renderHeader();
    renderFinance();
    renderActivity();
    scheduleFreshness();
  }

  function scheduleFreshness() {
    clearTimeout(freshnessTimer);
    if (document.hidden) return;
    const overview = value("overview");
    const timestamps = [overview?.checkedAt, overview?.dispatcher?.lastObservedAt];
    const deadline = Math.min(...timestamps.filter(at => fresh(at)).map(at => at + executionFreshMs));
    if (Number.isFinite(deadline)) freshnessTimer = setTimeout(() => {
      renderHeader();
      renderActivity();
      scheduleFreshness();
    }, Math.max(1, deadline - Date.now()));
  }

  async function readPause() {
    if (saving) return;
    const revision = ++pauseRevision;
    let next;
    try {
      const result = await get("/api/fleet/pause");
      if (typeof result.paused === "boolean") next = result.paused;
    } catch {}
    if (revision !== pauseRevision) return;
    pauseKnown = typeof next === "boolean";
    if (pauseKnown) paused = next;
    renderHeader();
  }

  async function changePause() {
    if (saving || !pauseKnown) return;
    const target = !paused;
    saving = true;
    let uncertain = false;
    ++pauseRevision;
    pauseFeedback.textContent = "";
    renderHeader();
    try {
      const result = await get("/api/fleet/pause", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paused: target }) });
      if (typeof result.paused !== "boolean" || result.paused !== target) throw new Error("Save unconfirmed");
      paused = result.paused;
      pauseFeedback.textContent = paused ? "Fleet pause saved." : "Fleet resume saved.";
    } catch {
      uncertain = true;
      pauseKnown = false;
      pauseFeedback.textContent = "Couldn’t confirm the change. Checking the saved state before another action.";
    } finally {
      saving = false;
      renderHeader();
      await readPause();
      if (uncertain) pauseFeedback.textContent = pauseKnown
        ? `Saved fleet state checked. New dispatch is ${paused ? "paused" : "not paused"}.`
        : "Couldn’t confirm the change. Waiting for a saved-state check.";
      void refresh();
    }
  }

  async function refreshTrend() {
    const revision = ++trendRevision;
    const days = selectedPeriod;
    try {
      const { points } = await get(`/api/finance-receipts-trend?days=${days}`);
      if (!Array.isArray(points) || points.length !== Number(days) || points.some(point => !Number.isFinite(point.date) || !Number.isFinite(point.cents))) throw new Error("Trend unavailable");
      if (revision !== trendRevision) return;
      const signature = JSON.stringify(points);
      if (signature !== chartSignature) {
        const slider = chart.querySelector("input[type=range]");
        const focused = slider && document.activeElement === slider;
        const selectedDate = slider && chartPoints?.[slider.valueAsNumber]?.date;
        chart.replaceChildren(receiptLine(points, selectedDate));
        if (focused) (chart.querySelector("input") ?? period).focus({ preventScroll: true });
        chartPoints = points;
        chartSignature = signature;
      }
      chartUnavailable = false;
      chartNotice.textContent = "Daily confirmed AUD deposits · UTC · reversed deposits excluded";
    } catch {
      if (revision !== trendRevision) return;
      chartUnavailable = true;
      chartNotice.textContent = chartPoints ? "Receipt trend refresh unavailable. Showing last-confirmed daily amounts." : "Couldn’t load daily confirmed receipts.";
    }
  }

  period.addEventListener("change", () => {
    selectedPeriod = period.value;
    chart.replaceChildren();
    chartPoints = undefined;
    chartSignature = undefined;
    chartNotice.textContent = "Checking confirmed receipts…";
    void refreshTrend();
  });

  async function refresh() {
    if (refreshing || document.hidden) return;
    refreshing = true;
    try {
      const reads = [
        update("fleet", () => get("/api/agents")),
        update("chiefWork", () => get("/api/chief-work")),
        update("purchases", () => get("/api/purchase-notifications")),
        update("readiness", () => get("/api/workspace-readiness")),
        readPause(), refreshBrowserRequests(),
      ];
      if (chartUnavailable || Date.now() - lastFinanceRead >= financeInterval) {
        reads.push(update("growth", () => get("/api/growth")), update("position", () => get("/api/finance-position")), refreshTrend());
        if (!fundingRequests.contains(document.activeElement)) reads.push(expenseRequests().then(panel => {
          fundingRequests.replaceChildren(...(panel ? [panel] : []));
          fundingRequests.hidden = !panel;
        }));
        lastFinanceRead = Date.now();
      }
      await Promise.all(reads);
      render();
      if (!dashboard.isConnected) root.append(scope, setup, browserRequests, fundingRequests, chiefWork.node, financialOverview, dashboard, host);
    } finally {
      refreshing = false;
    }
  }
  setInterval(refresh, readInterval);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearTimeout(freshnessTimer);
    else {
      renderHeader();
      renderActivity();
      scheduleFreshness();
      void refresh();
    }
  });
  window.addEventListener("focus", refresh);
  observeWorking((agents, data) => {
    workingIds = new Set(agents.map(agent => agent.agentId));
    const activity = agents.length ? workingLabel(agents.length)
      : !data || data.stale || data.partialAgents.length ? "Activity unavailable"
      : data.summary.unconfirmed || data.working.length ? "Execution unconfirmed" : workingLabel(0);
    if (workingLink.textContent !== activity) workingLink.textContent = activity;
    sources.set("overview", { value: data, stale: !data || data.stale === true, at: Date.now() });
    renderHeader();
    renderActivity();
    scheduleFreshness();
  });
  await refresh();
}
