import { audNumber, setNumber } from "./workspace-numbers.js";
import { observeWorking, refreshChiefOverview, workingAgents, workingLabel } from "./workspace-activity.js";
import { receiptLine, financeCalendar } from "./workspace-receipt-chart.js";
import { agentPath, agentSetupEmpty, agentStatus, aud, button, el, get, jobPath, jobTarget, jobTime, jobTitle, link, primary, readPendingRun, recordedTime, row, rowList, showWorkspacePage } from "./workspace-ui.js";
import { agent, card, chart as activityChart, grow, icon, label, metric as activityMetric, meta, row as inline } from "./workspace-library.js";

const executionFreshMs = 20_000;
const readInterval = 10_000;
const financeInterval = 30_000;
const countLabel = (count, noun) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const money = cents => Number.isFinite(cents) ? aud(cents) : "Unavailable";
const status = (label, state, mark) => {
  const node = el("span", "ac-status", el("span", `ac-mark ${mark}`, ""), label);
  node.dataset.state = state;
  node.firstChild.setAttribute("aria-hidden", "true");
  return node;
};
const clock = (label, state = "unavailable") => status(label, state, "ph ph-clock");
const fresh = (at, now = Date.now()) => Number.isFinite(at) && at <= now && now - at < executionFreshMs;
const isWorking = (job, stale) => !stale && job.fresh === true && fresh(job.lastObservedAt);

function workStatus(job, stale) {
  if (job.ownerResolved) return clock("Resolved by owner");
  switch (job.state) {
    case "running":
      return !isWorking(job, stale) ? clock("Execution unconfirmed")
        : job.activity === "Waiting for response" ? clock(job.activity, "waiting") : status("Working", "running", "ac-spinner");
    case "succeeded":
      return status(job.hasCommittedOutput ? "Completed" : "Completed · no result", "done", "ph ph-check-circle");
    case "failed": return status("Failed", "failed", "ph ph-x-circle");
    case "needs_review": return status("Needs review", "attention", "attention-dot");
    case "queued": return status("Queued", "queued", "ac-queued");
    default: return clock("Status unavailable");
  }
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
    const links = [...region.body.querySelectorAll("a")].filter(item => item.href === focused.href);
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
    note: incomplete ? "Reported amounts only · some charges unconfirmed." : "Recorded amounts to date · includes API estimates.",
  };
}

function workRow(job, stale) {
  const state = job.state === "running" && !isWorking(job, stale);
  const activity = state ? recordedTime(job.lastObservedAt) ? `Last observed ${recordedTime(job.lastObservedAt)}` : "Last observation unavailable"
    : job.activity;
  return row({
    title: jobTitle(job.title ?? ""),
    subtitle: [job.agentName, activity, jobTime(job), stale || job.lastConfirmed ? "Last confirmed" : null].filter(Boolean).join(" · "),
    href: job.state === "queued" ? jobTarget(job) : jobPath(job.agentId, job.id), end: workStatus(job, stale),
  });
}

function businessRow(agent, profile, stale) {
  const chief = agent.id === "chief-of-staff";
  const unavailable = stale || agent.state === "unavailable";
  const agentBadge = unavailable ? clock("Status unavailable")
    : agent.state === "running" ? workStatus(agent, false) : agentStatus(agent);
  return row({
    title: agent.name, identity: agent.id, avatarSelection: chief ? profile?.avatar : undefined,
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
  const style = el("link");
  style.rel = "stylesheet";
  style.href = "/workspace-home.css";
  document.head.append(style);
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
  const decisionLink = link("", "#owner-decisions", "ws-link");
  decisionLink.hidden = true;
  const autopilotControl = el("div", "owner-home-control", pauseControl, pauseNote, pauseFeedback);
  const header = el("header", "owner-home-header",
    el("div", "owner-home-title", el("h1", "", "Home"), operating, updated, decisionLink), autopilotControl);
  const setup = el("div", "");
  const headline = el("dl", "owner-home-metrics");
  const receipts = el("span");
  const purchases = el("span");
  const modelCostsValue = el("span");
  const period = el("select", "", new Option("Last 7 days", "7"), new Option("Last 30 days", "30"));
  const trend = panel("Confirmed receipt trend", el("label", "owner-home-period", el("span", "", "Period"), period));
  const chart = el("div", "owner-home-chart");
  const chartNotice = meta("Checking confirmed receipts…");
  trend.body.replaceChildren(chart, chartNotice);
  const costs = panel("Costs & profit", link("Finance", "/finance"));
  const operations = panel("Live operations");
  const businesses = panel("Businesses & workers", link("Agents", "/agents"));
  const allDecisions = link("View all decisions", "/inbox");
  allDecisions.hidden = true;
  const decisions = panel("Owner decisions", allDecisions);
  decisions.node.id = "owner-decisions";
  const recent = panel("Recent results");
  const outcomes = el("div", "owner-outcomes ar-stack");
  recent.body.before(outcomes);
  let outcomeSignature;
  function showOutcomes(summary, partial) {
    const days = !partial && summary?.historyComplete ? summary.daily : null;
    const signature = JSON.stringify(days);
    if (signature === outcomeSignature) return;
    outcomeSignature = signature;
    const focused = outcomes.contains(document.activeElement);
    const expanded = outcomes.querySelector("details")?.open;
    outcomes.hidden = !days?.some(day => day.completed || day.failed);
    outcomes.replaceChildren();
    if (!outcomes.hidden) {
      const total = days.reduce((sum, day) => sum + day.completed + day.failed, 0);
      const chart = activityChart(["Completed", "Failed"],
        days.map(day => [day.day, day.completed, day.failed]));
      chart.querySelector("details").open = Boolean(expanded);
      outcomes.append(activityMetric(String(total), total === 1 ? "job · 7 UTC days" : "jobs · 7 UTC days"), chart);
    }
    if (focused) (outcomes.querySelector("summary") ?? recent.heading).focus({preventScroll: true});
  }
  const host = el("footer", "owner-home-host",
    el("span", "", "Local operation"), meta("You can close this tab. The local service can keep working while this Mac is awake and its connections are available. Work cannot run when the Mac is unavailable."));
  const scope = el("p", "ws-warning owner-home-notice");
  scope.hidden = true;
  scope.setAttribute("role", "status");
  const financialOverview = card(
    el("div", "owner-home-panel-head", el("h2", "", "Financial overview"), meta("Recorded to date")), headline);
  financialOverview.classList.add("owner-home-finance");
  const dashboard = el("div", "owner-home-grid", trend.node, operations.node, businesses.node, decisions.node, recent.node, costs.node);
  showWorkspacePage(root, header, scope, setup, financialOverview, dashboard, host);

  function renderHeader() {
    const fleet = value("fleet");
    const overview = value("overview");
    const dispatcher = overview?.dispatcher;
    const current = !overviewStale();
    let label;
    if (!pauseKnown) label = clock("Fleet pause status unavailable");
    else if (paused) label = clock("Fleet paused");
    else if (!stale("fleet") && fleet?.agents.length === 0) label = clock("Not set up");
    else if (!current || stale("fleet")) label = clock("Operating status unavailable");
    else if (stale("readiness")) label = clock("Provider availability unknown");
    else if (value("readiness")?.mode === "off") label = clock("Provider work disabled");
    else if (dispatcher?.state === "available" && fresh(dispatcher.lastObservedAt)) label = status("Automation enabled", "done", "ph ph-check-circle");
    else if (dispatcher?.state === "manual") label = clock("Manual execution only");
    else if (dispatcher?.state === "paused") label = clock("Dispatch blocked", "attention");
    else label = clock("Dispatcher status unavailable");
    if (fleetStatus.innerHTML !== label.outerHTML) fleetStatus.replaceChildren(label);
    const count = workingAgents(overview).length;
    const activity = !current || (!count && overview.partialAgents.length) ? "Activity unavailable"
      : !count && (overview.summary.unconfirmed || overview.working.length) ? "Execution unconfirmed" : workingLabel(count);
    if (workingLink.textContent !== activity) workingLink.textContent = activity;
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
      metric("Profit", "Unavailable", "Complete reconciled profit is not recorded."));
    const reconciled = growth?.reconciled === true && !stale("growth");
    replaceRegion(costs, [el("dl", "owner-home-cost-values",
      metric("Merchant processing fees", money(growth?.cardFeesCents), stale("growth") ? "Last recorded AUD total" : "AUD · recorded fees"),
      metric("Additional cash expenses", reconciled ? money(growth.review?.cashExpensesCents) : "Unconfirmed", reconciled ? "AUD · recorded reconciliation" : "Current expense reconciliation required"),
      metric("Economic labor", reconciled ? money(growth.review?.laborCents) : "Unconfirmed", reconciled ? "AUD · recorded reconciliation" : "Current economic cost reconciliation required")),
      meta("Receipts and expenses are not a bank balance. USD model costs are not converted to AUD without verified conversion evidence.")]);
  }

  function renderActivity() {
    const fleet = value("fleet");
    const overview = value("overview");
    const oldOverview = overviewStale();
    const partial = oldOverview || overview?.partial || !overview?.summary?.complete;
    const active = overview?.active ?? [];
    const running = active.filter(job => job.state === "running");
    const confirmed = running.filter(job => isWorking(job, oldOverview));
    const summary = overview?.summary;
    const number = n => oldOverview || (partial && !n) ? "—" : String(n ?? "—");
    const totals = el("dl", "owner-home-counts",
      metric("Working", number(workingAgents(overview).length), "Agents"),
      metric("Queued", number(summary?.queued), "Due"),
      metric("Scheduled", number(summary?.scheduled), "Upcoming"));
    const dispatcher = overview?.dispatcher;
    const freshness = recordedTime(dispatcher?.lastObservedAt);
    const displayed = active.slice(0, Math.max(running.length, 6));
    replaceRegion(operations, [totals,
      partial ? meta("Work status is incomplete. Showing available or last-confirmed records.") : null,
      running.length > confirmed.length ? meta(`${countLabel(running.length - confirmed.length, "execution claim")} unconfirmed.`) : null,
      !oldOverview && !overview?.searchUnavailable && overview?.searchStatus?.state === "running" ? meta("Business discovery is recorded as running.") : null,
      dispatcher?.reason && !oldOverview && !(pauseKnown && dispatcher.fleetPaused !== paused) ? meta(dispatcher.reason) : null,
      freshness ? meta(`${!oldOverview && fresh(dispatcher.lastObservedAt) ? "Dispatcher observed" : "Last dispatcher observation"} ${freshness}`) : meta("Dispatcher observation unavailable"),
      rowList(displayed.map(job => workRow(job, oldOverview || overview.partialAgents?.includes(job.agentId))), partial ? "Current work could not be fully checked." : "No jobs running or due."),
      active.length > displayed.length || summary?.queued + summary?.running + summary?.unconfirmed > displayed.length
        ? meta("Showing current execution and the first due jobs.") : null,
      !oldOverview && summary?.scheduled > 0 && overview?.next ? meta(`Next recorded work: ${overview.next.agentName} · ${jobTitle(overview.next.title)} · ${recordedTime(overview.next.dueAt) ?? "Time unavailable"}`) : null]);
    const results = overview?.recent ?? [];
    showOutcomes(summary, partial);
    replaceRegion(recent, [
      meta(oldOverview ? "Result refresh unavailable. Showing last-confirmed records." : partial ? "Some result records are unavailable." : "Most recent recorded job outcomes"),
      rowList(results.map(job => workRow(job, oldOverview)), partial ? "Results could not be fully checked." : "No finished work recorded yet.")]);

    const workers = fleet?.agents ?? [];
    const chief = workers.find(agent => agent.id === "chief-of-staff");
    const other = workers.filter(agent => agent !== chief);
    const fleetPartial = stale("fleet") || workers.some(agent => agent.state === "unavailable");
    const ordered = [...(chief ? [chief] : []), ...other];
    replaceRegion(businesses, [
      meta(fleetPartial ? "Some agent records are unavailable." : `${countLabel(other.length, chief ? "worker" : "agent")}${chief ? " · 1 Chief of Staff" : ""}`),
      rowList(ordered.map(agent => businessRow(agent, agent === chief ? overview?.profile : null, stale("fleet"))),
        fleetPartial ? "Couldn’t check business and worker records." : "No agents recorded.")]);
    if (!stale("fleet") && fleet?.agents.length === 0) {
      if (!setup.childElementCount) setup.append(setupGuide());
    } else if (setup.childElementCount) {
      if (setup.contains(document.activeElement)) operations.heading.focus({ preventScroll: true });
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
      decisionsPartial ? meta("Some decisions could not be checked. Available records are shown below.") : null,
      rowList(attention, decisionsPartial ? "Decision status unavailable." : "No owner decisions required right now."),
      !decisionsPartial && summary?.review > attention.length ? meta(`${summary.review} recorded reviews in total. Showing available review links.`) : null]);
    const hasRecords = active.length || results.length || attention.length || overview?.summary?.scheduled ||
      fleet?.finances?.grossCents || fleet?.finances?.spentCents || fleet?.finances?.paidCount ||
      growth?.orders?.length || growth?.providerCosts?.length || growth?.cardFeesCents;
    const onlySetup = !fleetPartial && workers.length === 0 && !decisionsPartial && !hasRecords;
    financialOverview.hidden = dashboard.hidden = onlySetup;
    if (!onlySetup && !dashboard.querySelector("#calendar")) operations.node.after(financeCalendar());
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
    const timestamps = [overview?.checkedAt, overview?.dispatcher?.lastObservedAt,
      ...(overview?.active ?? []).map(job => job.lastObservedAt), ...(value("fleet")?.agents ?? []).map(agent => agent.lastObservedAt)];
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
        update("overview", refreshChiefOverview),
        update("purchases", () => get("/api/purchase-notifications")),
        update("readiness", () => get("/api/workspace-readiness")),
        readPause(),
      ];
      if (chartUnavailable || Date.now() - lastFinanceRead >= financeInterval) {
        reads.push(update("growth", () => get("/api/growth")), refreshTrend());
        lastFinanceRead = Date.now();
      }
      await Promise.all(reads);
      render();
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
  await refresh();
  observeWorking((agents, data) => {
    sources.set("overview", { value: data, stale: !data || data.stale === true, at: Date.now() });
    renderHeader();
    renderActivity();
    scheduleFreshness();
  });
}
