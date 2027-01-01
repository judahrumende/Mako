import { askChief, askDecision, withAsk } from "./command-entry.js";
import { metricText } from "./workspace-dom.js";
import {businessCard,folderPicker,businessName} from "./coast.js";
import { orderLabel } from "./workspace-ui.js";
import { audNumber, setNumber } from "./workspace-numbers.js";
import { observeWorking, workingLabel } from "./workspace-activity.js";
import { receiptLine, receiptTrend } from "./workspace-receipt-chart.js";
import { agentAvatar, agentPath, agentSetupEmpty, agentStatus, aud, liveInterval, button, el, get, jobPath, jobStatus, jobTime, jobTitle, link, primary, readPendingRun, recordedTime, row, rowList, showWorkspacePage } from "./workspace-ui.js";
import { card, table, expandable, grow, icon, label, meta, row as inline } from "./workspace-library.js";

const executionFreshMs = 20_000;

const money = cents => Number.isFinite(cents) ? aud(cents) : "Unavailable";
const status = (label, state, mark) => {
  const node = el("span", "ac-status", el("span", `ac-mark ${mark}`, ""), label);
  node.dataset.state = state;
  node.firstChild.setAttribute("aria-hidden", "true");
  return node;
};
const clock = (label, state = "unavailable") => status(label, state, "ph ph-clock");
const fresh = (at, now = Date.now()) => Number.isFinite(at) && at <= now && now - at < executionFreshMs;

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
    el("dd", "", value), description ? el("dd", "ws-meta", description) : null);
}

function modelCosts(growth, fleet) {
  if (!Array.isArray(growth?.providerCosts)) return { usd: null, note: "Couldn’t check recorded model costs." };
  const known = growth.providerCosts.filter(charge => Number.isFinite(charge.costNanos));
  const incomplete = growth.providerCosts.length !== known.length || !fleet || fleet.agents.some(agent => agent.state === "unavailable");
  const total = known.reduce((sum, charge) => sum + charge.costNanos, 0);
  return {
    usd: incomplete && !known.length ? null : total / 1e9,
    unavailable: "Unconfirmed",
    note: incomplete ? "Reported amounts only · some charges unconfirmed." : "Includes estimates",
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

function setupWelcome() {
  const shortcuts = [
    ["Agent connections", "/settings#connections"],
    ["Finance", "/finance"],
    ["Help", "/help"],
  ];
  const resources = card(...shortcuts.map(([title, href]) => {
    const item = link(title, href, "home-shortcut");
    item.append(icon("caret-right"));
    return item;
  }));
  resources.classList.add("home-resources");
  return el("div", "home-welcome", agentSetupEmpty({ centered: true }),
    el("section", "", el("h2", "", "Shortcuts"), resources));
}

function portfolioPanel(switcher, root, params) {
  let previous;
  function updateSwitcher(data) {
    const entries = data.parent ? data.destinations : data.businesses;
    const signature = JSON.stringify(entries?.map(({name, origin}) => [name, origin]));
    if (signature === previous) return;
    previous = signature;
    switcher.hidden = !entries || entries.length < 2;
    if (switcher.hidden) return;
    const options = entries.map(({ name, origin }) => {
      const main = origin === "";
      const base = main ? data.parent || "" : origin;
      const available = main || /^http:\/\/127\.0\.0\.1:\d+$/.test(origin);
      const current = name === data.current;
      const option = new Option(available ? name : name + " · Offline",
        available ? base + "/workspace?business=1" : "", current, current);
      option.disabled = !available;
      return option;
    });
    switcher.replaceChildren(...options);
  }
  switcher.addEventListener("change", () => {
    const destination = switcher.value;
    switcher.selectedIndex = Array.from(switcher.options).findIndex(option => option.defaultSelected);
    if (destination) location.assign(destination);
  });
  const name = el("input", "");
  name.required = true;
  name.maxLength = 60;
  name.placeholder = "Business name";
  name.setAttribute("aria-label", "Business name");
  const feedback = meta("");
  feedback.setAttribute("role", "status");
  const create = el("button", primary, "Create and set up Chief");
  create.type = "submit";
  const form = el("form", "business-form", name, create, feedback,
    meta("Each business has one Chief, its own workers, connections and spending limits. Setup is required before work starts."));
  form.hidden = true;
  const add = button("Add business", () => {
    form.hidden = !form.hidden;
    add.textContent = form.hidden ? "Add business" : "Cancel";
    add.setAttribute("aria-expanded", String(!form.hidden));
    if (!form.hidden) name.focus();
  });
  add.setAttribute("aria-expanded", "false");
  add.hidden = true;
  const region = panel("Businesses", add);
  const designs=button("Folder designs",()=>{});designs.hidden=true;region.heading.after(designs);region.node.classList.add("coast-portfolio");
  region.node.id="businesses";
  region.node.insertBefore(form, region.body);
  form.onsubmit = async event => {
    event.preventDefault();
    if (create.disabled) return;
    create.disabled = add.disabled = true;
    feedback.textContent = "Opening a separate workspace…";
    try {
      const result = await get("/api/businesses", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.value }), signal: AbortSignal.timeout(20000) });
      location.assign(result.origin + "/agents/new/chief-of-staff");
    } catch (error) {
      feedback.textContent = error.message;
      create.disabled = add.disabled = false;
    }
  };
  let loading = false;
  async function refresh(initial = false) {
    if (initial !== true && root.getRootNode() !== document) return;
    if (loading || document.hidden) return;
    loading = true;
    try {
      const data = await get("/api/businesses");
      updateSwitcher(data);
      if (data.parent) {
        add.hidden = true;
        region.heading.textContent = data.current;
        replaceRegion(region, [link("All businesses", data.parent + "/workspace"),
          data.destinations ? null : meta("Business list unavailable. Retrying automatically.")]);
        return;
      }
      document.dispatchEvent(new CustomEvent("workspace:businesses",{detail:data.businesses}));
      if (params.get("business")==="1") {
        add.hidden=false;
        region.heading.textContent="Businesses";
        replaceRegion(region,[link("All businesses","/workspace"),link("Chief of Staff","/agents")]);
        return;
      }
      add.hidden = false;
      const total = data.businesses.every(b => Number.isFinite(b.grossCents) && !b.partial)
        ? money(data.businesses.reduce((sum, b) => sum + b.grossCents, 0)) : "Unavailable";
      const signature=JSON.stringify(data.businesses);
      if(region.body.dataset.snapshot===signature)return;
      const render=()=> {
        const grid=el("div","coast-grid",...data.businesses.map((b,i)=>businessCard(b,i)));
        replaceRegion(region, [grid, data.businesses.length > 1 ? meta("Portfolio receipts · " + total + ". Controls apply to " + data.current + ".") : null]);
        region.body.dataset.snapshot=signature;
      };
      render();
      if(location.hash==="#businesses"&&!region.node.dataset.scrolled){region.node.dataset.scrolled="true";region.node.scrollIntoView();}
      designs.onclick=()=>folderPicker(data.businesses,render);
      designs.hidden=false;
    } catch {
      delete region.body.dataset.snapshot;
      replaceRegion(region, [meta("Business list unavailable. Retrying automatically.")]);
    }
    finally { loading = false; }
  }
  void refresh(true);
  root.closest("main")?.addEventListener("workspace:activate", refresh);
  document.addEventListener("visibilitychange", refresh);
  setInterval(refresh, liveInterval);
  return region.node;
}

// The ledger stores one commissioned service per order, in entry order.
function orderDashboard() {
  const recent = panel("Recent orders", link("View all", "/jobs?orders=1"));
  recent.node.classList.add("recent-orders");
  const headings = ["Order ID","Customer","Product","Qty","Amount","Status"];
  let snapshot, sortKey = -1, direction = 1, records = [];

  const currency = new Intl.NumberFormat("en-AU",{style:"currency",currency:"USD",currencyDisplay:"code"});
  function orderLink(id) {
    const label = id.startsWith("work-") ? id.slice(5,13) : id;
    const anchor = link("#" + label, "/jobs/order?order=" + encodeURIComponent(id));
    anchor.title = id;
    anchor.setAttribute("aria-label", "Order " + id);
    return anchor;
  }

  function renderTable() {
    const controls = headings.map((text,i) => {
      if(i===3) return text;
      const control = button(text, () => {
        direction = sortKey===i ? -direction : 1;
        sortKey=i;
        renderTable();
        recent.body.querySelectorAll("thead th")[i].querySelector("button").focus({preventScroll:true});
      }, "order-sort");
      const arrow=el("span","",sortKey===i ? direction===1 ? "↑":"↓" : "↕");
      arrow.setAttribute("aria-hidden","true");
      control.append(arrow);
      return control;
    });
    const ordered = records.slice(0,8);
    const keys = ["id","customer","product","quantity","amount","status"];
    if(sortKey>=0)ordered.sort((a,b)=>{
      const key = keys[sortKey];
      return direction*(key==="amount" ? a.amount-b.amount : a[key].localeCompare(b[key],undefined,{numeric:true}));
    });
    const rows=ordered.map(item=>[
      orderLink(item.id),
      el("span","order-customer",el("span","order-initial",Array.from(item.customer)[0]?.toUpperCase()),item.customer),
      el("span","order-product",icon(item.implementation?"squares-four":"file-text"),item.product),
      item.quantity, currency.format(item.amount/100), item.status
    ]);
    const grid=table(controls,rows,"Recent orders",{rowHeaders:true});
    if(sortKey>=0)grid.querySelectorAll("thead th")[sortKey].setAttribute("aria-sort", direction===1?"ascending":"descending");
    recent.body.replaceChildren(grid);
  }
  function update(data,stale) {
    const orders = data?.orders;
    const next=Array.isArray(orders) ? orders.map(state=>{
      const {order}=state;
      const implementation=order.kind==="implementation";
      return {id:order.id,customer:order.buyer,implementation,
        product:implementation?"Implementation":"Supplier price audit",
        quantity:1,amount:order.priceCents,status:orderLabel(state)};
    }).reverse() : null;
    const signature=JSON.stringify([next,stale]);
    if(snapshot===signature)return;
    snapshot=signature;
    records=next??[];
    const waiting = records.filter(item => item.status.startsWith("Waiting for")).length;
    if (records.length) {
      const [total, pending] = recent.heading.querySelectorAll(".ws-number");
      recent.heading.replaceChildren("Orders · ", metricText(records.length, total), " total · ", metricText(waiting, pending), " pending");
    } else recent.heading.textContent = "Orders";
    if (records.length) renderTable();
    else recent.body.replaceChildren(meta(stale ? "Couldn’t load orders. Retrying automatically." : "No customer orders yet."));
    if(stale&&records.length)recent.body.prepend(meta("Last confirmed orders. Refresh unavailable."));
  }
  return { recent:recent.node, update };
}

export async function mountHome(root, params = new URLSearchParams(location.search)) {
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

  let trendRevision = 0;
  let selectedPeriod = "7";
  let chartPoints;
  let chartSignature;
  let portraitSignature;


  const fleetStatus = el("span", "", "Checking fleet status…");
  const workingLink = link("Checking activity…", "/live#working");
  const workingCount = el("span");
  const fleetCount = el("span");
  const portraits = link("", "/agents?view=teams", "home-portraits");
  portraits.setAttribute("aria-label", "View agents");
  const operating = el("div", "owner-home-operating", portraits, workingLink, fleetStatus);
  operating.setAttribute("role", "status");
  const pauseNote = meta("Pause stops new dispatch. In-flight work may stop at a safe checkpoint.");
  const pauseFeedback = el("p", "ws-meta owner-home-pause-feedback");
  pauseFeedback.setAttribute("role", "status");
  const pauseControl = button("Checking fleet…", changePause, primary);
  pauseControl.setAttribute("aria-disabled", "true");
  const updated = meta("Checking workspace…");
  const configuration = meta("Checking Chief and execution mode…");
  const autopilotControl = el("div", "owner-home-control", pauseControl, pauseNote, pauseFeedback);
  const businessView = !!document.querySelector('meta[name="archipelago-business"]')?.content ||
    params.get("business") === "1";
  if (businessView) root.classList.add("coast-business-view");
  const switcher = el("select", "business-switcher");
  switcher.setAttribute("aria-label", "Switch business");
  switcher.hidden = true;
  const heading = el("h1", "", businessView ? businessName : "Home");
  const header = el("header", "home-top", el("div", "home-identity",
    el("div", "business-heading", heading, switcher, businessView ? askChief("business", "workspace") : null), operating), autopilotControl);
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
  const costs = el("dl", "owner-home-cost-values");
  const portfolio = portfolioPanel(switcher, root, params);
  const businesses = panel("Agents", link("View all", "/agents?view=teams"));
  const allDecisions = link("View all decisions", "/inbox");
  allDecisions.hidden = true;
  const decisions = panel("Owner decisions", allDecisions);
  decisions.node.id = "owner-decisions";
  const recent = panel("Recent results");
  const host = el("footer", "owner-home-host",
    meta("Work can continue with this tab closed while the server runs and your Mac stays awake and connected."));
  const scope = el("p", "ws-warning owner-home-notice");
  scope.hidden = true;
  scope.setAttribute("role", "status");
  const financialOverview = el("section", "owner-home-finance",
    el("div", "owner-home-panel-head", el("h2", "", "All time"), link("Finance", "/finance")), headline,
    expandable("Cost details", costs,
      meta("Receipts exclude reversals. USD costs are separate. Totals don’t represent your bank balance.")));
  const orders=orderDashboard();
  const privateExperiments=privateExperimentPanel();
  trend.node.classList.add("coast-revenue");
  trend.heading.replaceChildren(link("Revenue · AUD", "/finance"));
  const dashboard = el("div", "home-overview", decisions.node, trend.node, financialOverview);
  businesses.node.classList.add("home-workers");
  allDecisions.setAttribute("aria-label", "View all decisions");
  allDecisions.textContent = "Inbox";
  const more = expandable("Operating details", updated, configuration, host);
  more.classList.add("home-settings");
  decisions.heading.textContent = "Needs review";
  showWorkspacePage(root, header);
  root.setAttribute("data-screen-starting", "");

  function renderHeader() {
    const fleet = value("fleet");
    const overview = value("overview");
    const activity=workingLink.getAttribute("aria-label") || "Checking activity…";
    const size = fleet?.agents.length;
    const text = size && !stale("fleet") && activity === workingLabel(workingIds.size)
      ? workingIds.size+" of "+size+" working" : activity;
    if (workingLink.textContent !== text) {
      if (text === workingIds.size + " of " + size + " working") {
        workingLink.replaceChildren(metricText(workingIds.size, workingCount), " of ", metricText(size, fleetCount), " working");
      } else workingLink.textContent = text;
    }
    const dispatcher = overview?.dispatcher;
    const current = !overviewStale();
    const readiness = stale("readiness") ? null : value("readiness");
    const chief = readiness?.chief === "configured" ? "Chief configured"
      : readiness?.chief === "missing" ? "Chief not set up" : "Chief status unavailable";
    const mode = readiness?.mode === "fixture" ? "Simulated execution"
      : readiness?.mode === "real" ? "Real execution mode"
      : readiness?.mode === "off" ? "Dashboard execution off" : "Execution mode unavailable";
    configuration.textContent = `${chief} · ${mode}`;
    let label;
    if (!pauseKnown) label = clock("Fleet pause status unavailable");
    else if (paused) label = clock("Fleet paused");
    else if (confirmedEmptyFleet()) label = clock("Not set up");
    else if (!current || stale("fleet")) label = clock("Operating status unavailable");
    else if (stale("readiness")) label = clock("Provider availability unknown");
    else if (readiness?.chief === "unavailable" || fleet?.agents.length === 0) label = clock("Check configuration", "attention");
    else if (dispatcher?.state === "available" && fresh(dispatcher.lastObservedAt)) label = status("Automation enabled", "done", "ph ph-check-circle");
    else if (dispatcher?.state === "manual") label = clock("Manual only");
    else if (dispatcher?.state === "paused") label = clock("Automatic work blocked", "attention");
    else label = clock("Automation status unavailable");
    if (fleetStatus.innerHTML !== label.outerHTML) fleetStatus.replaceChildren(label);
    pauseControl.textContent = saving ? "Saving…" : pauseKnown ? paused ? "Resume operations" : "Pause operations" : "Pause status unavailable";
    pauseControl.setAttribute("aria-disabled", String(saving || !pauseKnown));
    autopilotControl.hidden = pauseKnown && !paused && !stale("fleet") && fleet?.agents.length === 0;
    pauseNote.textContent = paused && pauseKnown
      ? "New dispatch is paused. In-flight work retains its actual state."
      : "Pause stops new dispatch. In-flight work may stop at a safe checkpoint.";
    pauseNote.classList.toggle("visually-hidden",pauseKnown && !paused);
    pauseControl.title=pauseNote.textContent;
    pauseControl.setAttribute("aria-label",pauseControl.textContent);
    if(pauseKnown&&!saving)pauseControl.textContent=paused?"Resume":"Pause";
    const checked = value("overview")?.checkedAt;
    const observed = recordedTime(checked);

    updated.textContent = observed ? `${current ? "Activity checked" : "Last activity check"} ${observed}` : "No confirmed activity check";
  }

  function renderFinance() {
    const fleet = value("fleet");
    const growth = value("growth");
    const finances = fleet?.finances;
    const model = modelCosts(growth, fleet);
    const receiptNote = Number.isFinite(finances?.grossCents) ? stale("fleet") ? "Last confirmed fleet total" : null : "Receipt total unavailable";
    setNumber(modelCostsValue, model.usd, {
      format: { style: "currency", currency: "USD", currencyDisplay: "code", maximumFractionDigits: 9 },
      stale: stale("growth"), unavailable: model.unavailable,
    });
    headline.replaceChildren(metric("Confirmed receipts", audNumber(finances?.grossCents, receipts, stale("fleet")), receiptNote),
      metric("Paid purchases", audNumber(finances?.spentCents, purchases, stale("fleet")), stale("fleet") ? "Last confirmed AUD expenses" : null),
      metric("Model costs", modelCostsValue, stale("growth") ? "Last recorded USD amounts · refresh unavailable" : model.note));
    const reconciled = growth?.reconciled === true && !stale("growth");
    costs.replaceChildren(
      metric("Profit", "Unavailable", "Reconciliation required."),
      metric("Merchant processing fees", money(growth?.cardFeesCents), stale("growth") ? "Last recorded AUD total" : "AUD · recorded fees"),
      metric("Additional cash expenses", reconciled ? money(growth.review?.cashExpensesCents) : "Unconfirmed", reconciled ? "AUD · recorded reconciliation" : "Current expense reconciliation required"),
      metric("Economic labor", reconciled ? money(growth.review?.laborCents) : "Unconfirmed", reconciled ? "AUD · recorded reconciliation" : "Current economic cost reconciliation required"));
  }

  function renderActivity() {
    const fleet = value("fleet");
    const overview = value("overview");
    const oldOverview = overviewStale();
    const partial = oldOverview || overview?.partial || !overview?.summary?.complete;
    const active = overview?.active ?? [];
    const summary = overview?.summary;
    const results = overview?.recent ?? [];
    replaceRegion(recent, [
      oldOverview ? meta("Last confirmed results. Refresh unavailable.") : partial ? meta("Some results are unavailable.") : null,
      rowList(results.map(job => resultRow(job, oldOverview)), partial ? "Results could not be fully checked." : "No finished work recorded yet.")]);

    const workers = fleet?.agents ?? [];
    const chief = workers.find(agent => agent.id === "chief-of-staff");
    const other = workers.filter(agent => agent !== chief);
    const fleetPartial = stale("fleet") || workers.some(agent => agent.state === "unavailable");
    const ordered = [...(chief ? [chief] : []), ...other];
    const faces = ordered.slice(0, 3).map(agent => ({
      id: agent.id, name: agent.name, business: agent.business,
      avatar: agent === chief ? overview?.profile?.avatar ?? agent.avatar : agent.avatar,
    }));
    const signature = JSON.stringify(faces);
    if (signature !== portraitSignature) {
      portraits.replaceChildren(...faces.map(agent => agentAvatar(agent)));
      portraitSignature = signature;
    }
    portraits.hidden = !faces.length;
    replaceRegion(businesses, [
      fleetPartial ? meta("Some agent records are unavailable.") : null,
      rowList(ordered.map(agent => businessRow(agent, agent === chief ? overview?.profile : null, stale("fleet"), workingIds.has(agent.id))),
        fleetPartial ? "Couldn’t check business and worker records." : "No agents recorded.")]);
    if (confirmedEmptyFleet()) {
      if (!setup.childElementCount) setup.append(setupWelcome());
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
      const ownerId=item.agentId ?? /^\/agents\/([^/]+)/.exec(href.pathname)?.[1] ??
        (href.pathname.startsWith("/inbox/worker-proposals/")?"chief-of-staff":null);
      const agent=workers.find(a=>a.id===ownerId);
      const job = /^\/jobs\/([a-z][a-z0-9-]*)\/([a-zA-Z0-9-]+)$/.exec(href.pathname);
      const proposal = /^\/inbox\/worker-proposals\/([a-zA-Z0-9-]+)$/.exec(href.pathname);
      const ask = job ? askChief("job", job[2], job[1]) : proposal ? askDecision("proposal", proposal[1]) :
        href.pathname === "/jobs/sales" && href.searchParams.has("lead") ? askDecision("sales", href.searchParams.get("lead")) : null;
      return [withAsk(row({ identity:agent?.id, avatarSelection:agent?.avatar, title: jobTitle(item.title ?? ""), subtitle: item.action, href: path, end: status("Review", "attention", "attention-dot") }), ask)];
    });
    attention.push(...purchases.map(purchase => withAsk(row({
      identity: purchase.agent, avatarSelection: workers.find(a=>a.id===purchase.agent)?.avatar, title: `Purchase from ${purchase.merchant}`,
      subtitle: [aud(purchase.amountCents), purchase.reason, stale("purchases") ? "Last confirmed request" : ""].filter(Boolean).join(" · "),
      href: `/finance?tab=purchases&agent=${encodeURIComponent(purchase.agent)}`, end: status("Review", "attention", "attention-dot"),
    }), stale("purchases") ? null : askDecision("purchase", purchase.id))));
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
    allDecisions.hidden = false;
    if (attention.length) {
      decisions.heading.replaceChildren("Needs review · ", metricText(attention.length, decisions.heading.querySelector(".ws-number") ?? undefined));
    } else decisions.heading.textContent = "Needs review";
    replaceRegion(decisions, [
      decisionsPartial ? meta("Some decisions could not be checked.") : null,
      rowList(attention, decisionsPartial ? "Decision status unavailable." : "No owner decisions required right now."),
      !decisionsPartial && summary?.review > attention.length ? meta(`${summary.review} recorded reviews in total. Showing available review links.`) : null]);
    const hasRecords = active.length || results.length || attention.length || overview?.summary?.scheduled ||
      fleet?.finances?.grossCents || fleet?.finances?.spentCents || fleet?.finances?.paidCount ||
      value("orders")?.orders?.length || growth?.orders?.length || growth?.providerCosts?.length || growth?.cardFeesCents;
    decisions.node.classList.toggle("is-clear",!attention.length&&!decisionsPartial);
    const onlySetup = confirmedEmptyFleet() && !decisionsPartial && !hasRecords;
    recent.node.hidden = onlySetup || (!partial && !results.length);
    header.classList.toggle("home-setup-only", onlySetup);
    operating.hidden = onlySetup;
    orders.recent.hidden = onlySetup || (!stale("orders") && value("orders")?.orders?.length === 0);
    decisions.node.hidden = businesses.node.hidden = privateExperiments.node.hidden = financialOverview.hidden = dashboard.hidden = onlySetup;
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
      const { points } = await receiptTrend(days, root);
      if (!Array.isArray(points) || points.length !== Number(days) || points.some(point => !Number.isFinite(point.date) || !Number.isFinite(point.cents))) throw new Error("Trend unavailable");
      if (revision !== trendRevision) return;
      const signature = JSON.stringify(points);
      if (signature !== chartSignature) {
        const slider = chart.querySelector("input[type=range]");
        const focused = slider && document.activeElement === slider;
        const selectedDate = slider && chartPoints?.[slider.valueAsNumber]?.date;
        const plot = receiptLine(points, selectedDate, chart.firstElementChild);
        if (!plot.isConnected) chart.replaceChildren(plot);
        if (focused) (chart.querySelector("input[type=range]") ?? period).focus({ preventScroll: true });
        chartPoints = points;
        chartSignature = signature;
      }

      chartNotice.classList.add("visually-hidden");
      chartNotice.textContent = "Confirmed deposits · UTC · reversals excluded";
    } catch {
      if (revision !== trendRevision) return;

      chartNotice.classList.remove("visually-hidden");
      chartNotice.textContent = chartPoints ? "Receipt trend refresh unavailable. Showing last-confirmed daily amounts." : "Couldn’t load daily confirmed receipts.";
    }
  }

  period.addEventListener("change", () => {
    selectedPeriod = period.value;
    chart.replaceChildren();
    chartPoints = undefined;
    chartSignature = undefined;
    chartNotice.classList.remove("visually-hidden");
    chartNotice.textContent = "Checking confirmed receipts…";
    void refreshTrend();
  });

  async function refresh(initial = false) {
    if (initial !== true && root.getRootNode() !== document) return;
    if (refreshing || document.hidden) return;
    refreshing = true;
    try {
      const fleetRead = update("fleet", () => get("/api/agents"));
      const trendRead = refreshTrend();
      const reads = [
        fleetRead, trendRead,
        update("purchases", () => get("/api/purchase-notifications")),
        update("readiness", () => get("/api/workspace-readiness")),
        readPause(),
      ];
      reads.push(update("orders", async () => {
        const data = await get("/api/work");
        if (!Array.isArray(data.orders)) throw new Error("Orders unavailable");
        return data;
      }).then(() => {
        orders.update(value("orders"), stale("orders"));
        if (dashboard.isConnected) renderActivity();
      }));
      reads.push(update("growth", () => get("/api/growth")));
      const mount = () => {
        root.append(scope, setup, dashboard, recent.node, portfolio, privateExperiments.node, businesses.node, orders.recent, more);
        root.removeAttribute("data-screen-starting");
      };
      if (!dashboard.isConnected) {
        await Promise.all([fleetRead, trendRead]);
        if (value("fleet")?.agents.length) {
          renderHeader();
          mount();
        }
      }
      await Promise.all(reads);
      render();
      if (!dashboard.isConnected) mount();
    } finally {
      refreshing = false;
    }
  }
  setInterval(refresh, liveInterval);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearTimeout(freshnessTimer);
    else {
      renderHeader();
      renderActivity();
      scheduleFreshness();
      void refresh();
    }
  });
  root.closest("main")?.addEventListener("workspace:activate", refresh);
  window.addEventListener("focus", refresh);
  observeWorking((agents, data) => {
    workingIds = new Set(agents.map(agent => agent.agentId));
    const activity = agents.length ? workingLabel(agents.length)
      : !data || data.stale || data.partialAgents.length ? "Activity unavailable"
      : data.summary.unconfirmed || data.working.length ? "Execution unconfirmed" : workingLabel(0);
    workingLink.setAttribute("aria-label",activity);
    sources.set("overview", { value: data, stale: !data || data.stale === true, at: Date.now() });
    renderHeader();
    renderActivity();
    scheduleFreshness();
  });
  await refresh(true);
}

// Read-only summary and detail for private experiments (#623). The server
// validates every scope itself; this page only displays what a verified read
// returns. Without a verified scope on the page, nothing is requested.
const privateEvidenceLabels = {
  synthetic: "Synthetic evidence",
  hypothetical: "Hypothetical evidence",
  estimated: "Estimated evidence",
  observed: "Observed evidence",
};
const privateUnverified = "Private experiments need a verified Business scope. This dashboard has none, so no experiment records are shown.";
const privateChecking = "Checking private experiments…";
const privateLoadFailed = "Private experiments couldn’t be checked. Retrying automatically.";

function privateScopeFromPage(root = document) {
  const content = root.querySelector('meta[name="archipelago-private-experiment-scope"]')?.content;
  if (!content) return null;
  try {
    const scope = JSON.parse(content);
    return typeof scope?.workspaceId === "string" && scope.workspaceId &&
      typeof scope?.businessId === "string" && scope.businessId ? scope : null;
  } catch {
    return null;
  }
}

function privateMoney(minor, currency) {
  if (!Number.isSafeInteger(minor) || !/^[A-Z]{3}$/.test(currency ?? "")) return null;
  const format = new Intl.NumberFormat(undefined, { style: "currency", currency, currencyDisplay: "code" });
  return format.format(minor / 10 ** format.resolvedOptions().maximumFractionDigits);
}

function privateCostLine(label, minor, currency) {
  const amount = privateMoney(minor, currency);
  return amount ? `${label} ${amount}` : `${label} unavailable`;
}

function privateTimeLeft(ms) {
  if (!Number.isFinite(ms)) return "Remaining time unavailable";
  if (ms <= 0) return "Expired";
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 1) return "Under 1 hour left";
  return hours >= 48 ? `${Math.floor(hours / 24)} days left` : `${hours} hours left`;
}

function privateEvidenceLabel(level) {
  return privateEvidenceLabels[level] ?? "Evidence unavailable";
}

function privateListItem(label, value) {
  return el("div", "private-experiment-fact", el("dt", "", label), el("dd", "", value));
}

function privateDetailFor(experiment) {
  const heading = el("h3", "private-experiment-detail-title", experiment.hypothesis);
  heading.tabIndex = -1;
  const exclusions = experiment.exclusions?.length
    ? el("ul", "private-experiment-list", ...experiment.exclusions.map(item => el("li", "", item)))
    : el("p", "", "No excluded effects recorded.");
  const refs = experiment.evidenceRefs?.length
    ? el("ul", "private-experiment-list", ...experiment.evidenceRefs.map(item =>
        el("li", "", `${item.kind} · ${item.id} · revision ${item.revision}`)))
    : el("p", "", "No evidence linked yet.");
  const rehearsal = experiment.rehearsal
    ? el("p", "", `Rehearsal ${experiment.rehearsal.status}: ${experiment.rehearsal.reason}`)
    : el("p", "", "No rehearsal recorded.");
  const remaining = privateListItem("Remaining time", privateTimeLeft(experiment.remainingMs));
  remaining.querySelector("dd").dataset.privateFor = experiment.experimentId;
  remaining.querySelector("dd").dataset.privateField = "remaining";
  const facts = el("dl", "private-experiment-facts",
    privateListItem("Revision", String(experiment.revision)),
    privateListItem("Cost ceiling", privateCostLine("", experiment.costCeilingMinor, experiment.currency).trim()),
    privateListItem("Actual cost", privateCostLine("", experiment.actualCostMinor, experiment.currency).trim()),
    privateListItem("Reserved cost", privateCostLine("", experiment.reservedCostMinor, experiment.currency).trim()),
    privateListItem("Evidence", privateEvidenceLabel(experiment.evidenceLevel)),
    remaining,
    privateListItem("Permission", experiment.permissionState === "not-granted" ? "Not granted" : "Unavailable"),
    privateListItem("Decision", experiment.decision === "private" ? "Private" : "Unavailable"),
    privateListItem("Next permitted step", experiment.nextPermittedStep),
  );
  return el("section", "private-experiment-detail", heading,
    el("h4", "", "Success measure"), el("p", "", experiment.successMeasure),
    el("h4", "", "Stop condition"), el("p", "", experiment.stopCondition),
    el("h4", "", "Excluded effects"), exclusions,
    el("h4", "", "Evidence"), refs,
    el("h4", "", "Rehearsal"), rehearsal,
    facts);
}

function privateScopeKey(scope) {
  return scope ? `${scope.workspaceId}\u0000${scope.businessId}` : null;
}

function privateSummaryTime(experiment) {
  return `${privateEvidenceLabel(experiment.evidenceLevel)} · ${privateTimeLeft(experiment.remainingMs)}`;
}

function privateExperimentPanel({ scope = () => privateScopeFromPage(), read = get } = {}) {
  const heading = el("h2", "", "Private experiments");
  heading.tabIndex = -1;
  const body = el("div", "private-experiment-body", meta(privateChecking));
  body.setAttribute("aria-live", "polite");
  const node = card(heading, body);
  node.classList.add("private-experiments");
  node.id = "private-experiments";
  let snapshot;          // structural signature of the rows on screen, or a status marker
  let selectedId = null; // experiment whose plan detail is open; cleared on every scope change
  let latest = new Map();
  let scopeKey = null;   // scope the body currently belongs to
  let generation = 0;    // bumps on every scope change so older responses are dropped
  let inFlight = null;   // token of the read awaiting a response

  function show(...children) {
    body.replaceChildren(...children);
  }

  // Compares the page scope with the one on screen. A change or loss discards the
  // rows, the open plan detail and any pending read immediately.
  function syncScope(current) {
    const key = privateScopeKey(current);
    if (key === scopeKey) return;
    scopeKey = key;
    generation += 1;
    latest.clear();
    selectedId = null;
    snapshot = undefined;
    inFlight = null;
    show(meta(current ? privateChecking : privateUnverified));
  }

  // Refreshes only the time labels, so polling never rebuilds the list or moves focus.
  function updateRemaining() {
    for (const target of body.querySelectorAll("[data-private-for]")) {
      const experiment = latest.get(target.dataset.privateFor);
      if (!experiment) continue;
      const label = target.dataset.privateField === "summary"
        ? privateSummaryTime(experiment)
        : privateTimeLeft(experiment.remainingMs);
      if (target.textContent !== label) target.textContent = label;
    }
  }

  function openDetail(experiment, open, buttons, list) {
    selectedId = experiment.experimentId;
    for (const other of buttons) other.setAttribute("aria-expanded", String(other === open));
    const detail = privateDetailFor(experiment);
    const existing = body.querySelector(".private-experiment-detail");
    existing ? existing.replaceWith(detail) : list.after(detail);
    detail.querySelector("h3").focus({ preventScroll: true });
    detail.scrollIntoView({ block: "nearest" });
  }

  function renderList(experiments) {
    const focused = body.contains(document.activeElement) ? document.activeElement : null;
    const focusedId = focused?.dataset?.experimentId ?? null;
    const focusedInDetail = !!focused?.closest?.(".private-experiment-detail");
    if (!experiments.length) {
      selectedId = null;
      show(meta("No private experiments yet. Saving one creates a private plan only."));
      return;
    }
    const buttons = [];
    const list = el("ul", "private-experiment-list-items", ...experiments.map(experiment => {
      const open = el("button", "button button-quiet private-experiment-open", "View plan");
      open.type = "button";
      open.setAttribute("aria-expanded", String(selectedId === experiment.experimentId));
      open.setAttribute("aria-label", `View plan: ${experiment.hypothesis}`);
      open.dataset.experimentId = experiment.experimentId;
      buttons.push(open);
      open.onclick = () => openDetail(latest.get(experiment.experimentId), open, buttons, list);
      const summary = el("div", "private-experiment-summary",
        el("strong", "", experiment.hypothesis),
        el("span", "", privateSummaryTime(experiment)),
        el("span", "", `${privateCostLine("Actual", experiment.actualCostMinor, experiment.currency)} · ${privateCostLine("Reserved", experiment.reservedCostMinor, experiment.currency)}`),
        el("span", "", `Permission not granted · Decision private · Next: ${experiment.nextPermittedStep}`));
      summary.querySelector("span").dataset.privateFor = experiment.experimentId;
      summary.querySelector("span").dataset.privateField = "summary";
      return el("li", "private-experiment-item", summary, open);
    }));
    const retained = selectedId ? experiments.find(item => item.experimentId === selectedId) ?? null : null;
    if (!retained) selectedId = null;
    show(list, ...(retained ? [privateDetailFor(retained)] : []));
    // Keep keyboard focus on the same control after a structural change.
    if (focusedId) buttons.find(button => button.dataset.experimentId === focusedId)?.focus({ preventScroll: true });
    else if (focusedInDetail) body.querySelector(".private-experiment-detail-title")?.focus({ preventScroll: true });
  }

  async function refresh(initial = false) {
    if (initial !== true && !node.isConnected) return;
    const current = scope();
    syncScope(current);
    if (document.hidden) return;
    if (!current) {
      if (snapshot !== "privateUnverified") {
        snapshot = "privateUnverified";
        show(meta(privateUnverified));
      }
      return;
    }
    const key = scopeKey;
    if (inFlight?.key === key) return;
    const gen = generation;
    const token = { key };
    inFlight = token;
    try {
      const params = new URLSearchParams({ workspaceId: current.workspaceId, businessId: current.businessId });
      const data = await read(`/api/private-experiments?${params}`);
      // Drop responses for a superseded or lost scope, including ones that arrive late.
      if (gen !== generation || privateScopeKey(scope()) !== key) return;
      // Fail closed: a row from another Business or workspace rejects the whole response.
      if (data?.availability !== "available" || !Array.isArray(data.experiments) ||
        data.experiments.some(item => item?.workspaceId !== current.workspaceId || item?.businessId !== current.businessId)) {
        snapshot = "unavailable";
        selectedId = null;
        show(meta("Private experiment records are unavailable for this Business."));
        return;
      }
      latest = new Map(data.experiments.map(item => [item.experimentId, item]));
      const signature = JSON.stringify(data.experiments.map(({ remainingMs, ...stable }) => stable));
      if (signature === snapshot) {
        updateRemaining();
        return;
      }
      snapshot = signature;
      renderList(data.experiments);
    } catch (error) {
      if (gen !== generation) return;
      snapshot = undefined;
      show(meta(error?.status === 403 || error?.status === 400
        ? "Private experiment records are unavailable for this Business."
        : privateLoadFailed));
    } finally {
      if (inFlight === token) inFlight = null;
    }
  }

  void refresh(true);
  document.addEventListener("visibilitychange", () => refresh());
  // Re-check immediately when the page scope changes or is removed, not only on the next poll.
  if (document.head && typeof MutationObserver === "function") {
    new MutationObserver(() => refresh()).observe(document.head, {
      childList: true, subtree: true, attributes: true, attributeFilter: ["content"],
    });
  }
  setInterval(() => refresh(), liveInterval);
  return { node, refresh };
}
