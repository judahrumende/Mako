import { currentChiefOverview } from "./workspace-activity.js";
import { agentPath, agentSetupEmpty, aud, badge, button, el, get, heading, jobRow, jobStatus, jobTarget, jobTime, jobTitle, link, localTime, recordedTime, primary, proposalPath, quiet, readPendingRun, row, rowList, section, showWorkspacePage, warning, workspaceTabs } from "./workspace-ui.js";

const root = document.getElementById("workspace-view");
const [, page = "", agentId, jobId] = location.pathname.split("/");
const params = new URLSearchParams(location.search);
const titleFor = label => { document.title = `${label} · Archipelago`; };

const show = (...nodes) => showWorkspacePage(root, ...nodes);

function attentionRows(agents, pending, proposals = [], decision = false) {
  const rows = agents.filter(agent => agent.attentionCount > 0 || agent.state === "unavailable").map(agent =>
    row({ title: agent.name, subtitle: agent.usageReviewCount ? "Check model charges"
      : agent.needsReview ? "Review a job" : agent.state === "unavailable" ? "Agent status unavailable" : "Check agent setup",
      href: `${agentPath(agent.id)}?tab=${agent.usageReviewCount || agent.needsReview ? "jobs#reviews" : "settings"}`,
      end: badge("Review", "warn") }));
  rows.push(...pending.map(purchase => row({
    title: `Purchase from ${purchase.merchant}`,
    subtitle: decision ? el("span", "ws-decision-reason", aud(purchase.amountCents),
      purchase.reason ? el("span", "", purchase.reason) : null) : aud(purchase.amountCents),
    href: `/finance?tab=purchases&agent=${encodeURIComponent(purchase.agent)}`,
    end: badge(decision ? "Review purchase" : "Purchase", "warn"),
  })));
  rows.push(...proposals.map(proposal => row({
    title: `Suggested agent: ${proposal.name}`, subtitle: "Review the proposed role, limits and permissions before creation.",
    href: proposalPath(proposal.id), end: badge("Proposal"),
  })));
  return rows;
}

function salesRows(sales) {
  return (sales?.pending ?? []).map(item => row({
    title: item.organization, subtitle: item.reason, href: `/work?view=sales&lead=${encodeURIComponent(item.id)}`,
    end: badge("Sales", "warn"),
  }));
}

let homeSignature;
let homeLastChecked;
async function home() {
  if (location.hash === "#agents") return location.replace("/agents");
  if (location.hash === "#revenue-goals") return location.replace("/finance?tab=goals");
  titleFor("Home");
  const results = await Promise.allSettled([
    get("/api/agents"), get("/api/jobs?group=active"), get("/api/jobs?group=finished"),
    get("/api/purchase-notifications"), get("/api/inbox/proposals"), get("/api/sales/attention"),
    currentChiefOverview(), get("/api/jobs?group=scheduled"),
  ]);
  if (results[0].status === "rejected") throw results[0].reason;
  const [fleet, active, finished, purchases, proposals, sales, overview, scheduled] = results.map(item => item.status === "fulfilled" ? item.value : null);
  const firstRun = fleet.agents.length === 0;
  const pendingRun = readPendingRun();
  const currentJobs = overview?.active ?? active?.jobs ?? [];
  const recent = overview?.recent ?? finished?.jobs ?? [];
  const upcoming = overview?.scheduled ?? scheduled?.jobs ?? [];
  const highlights = [...recent.filter(job => !job.conversationId), ...recent.filter(job => job.conversationId)];
  const signature = JSON.stringify([fleet, currentJobs, recent, upcoming, purchases, proposals, sales, pendingRun, overview?.attention, overview?.partial, overview?.next, overview?.summary, overview?.dispatcher?.state, results.map(item => item.status)]);
  homeLastChecked = Date.now();
  root.querySelector("[data-home-stale]")?.remove();
  const lastChecked = root.querySelector("[data-home-checked]");
  if (lastChecked) lastChecked.textContent = `Last checked ${localTime(homeLastChecked)}`;
  if (signature === homeSignature) return;
  homeSignature = signature;
  const focused = root.contains(document.activeElement) ? document.activeElement.href : null;
  const chief = fleet.agents.find(agent => agent.id === "chief-of-staff");
  const hasChiefJob = Boolean(chief?.lastJobState);
  const activeJob = currentJobs.find(job => job.state === "running") ?? currentJobs[0];
  const attention = [...attentionRows(fleet.agents, purchases?.pending ?? [], proposals?.proposals ?? []), ...salesRows(sales)];
  const links = new Set(attention.map(item => item.firstElementChild.href));
  for (const item of overview?.attention ?? []) {
    const href = new URL(item.href, location.origin);
    if (href.origin === location.origin && !links.has(href.href)) {
      attention.push(row({ title: jobTitle(item.title ?? ""), subtitle: item.action, href: href.pathname + href.search + href.hash, end: badge("Needs review", "warn") }));
      links.add(href.href);
    }
  }
  const availability = results.slice(1).some(item => item.status === "rejected") || overview?.partial || active?.partial.length || finished?.partial.length || scheduled?.partial.length;
  if (firstRun && !pendingRun && !attention.length && !active?.jobs.length && !finished?.jobs.length) {
    show(heading("Home"), availability ? warning("Some workspace activity is unavailable. Reload to check again.") : null, agentSetupEmpty());
    if (focused) root.querySelector(".ws-agent-empty a").focus({ preventScroll: true });
    return;
  }
  const requiresAction = attention.length > 0;
  const next = !fleet.agents.length
    ? ["Set up an agent", "Pick one job for your agent to do.", "/agents/new"]
    : activeJob ? ["View current work", "Follow the job and open its result when it’s ready.", jobTarget(activeJob)]
    : chief && !hasChiefJob && !recent.length ? chief.connectionCheckedAt
      ? ["Open Chief of Staff", "The connection is checked. Review its first job when you’re ready.", "/chief"]
      : ["Check the connection", "Check its connection and give it its first job.", `${agentPath(chief.id)}?tab=settings#providers`]
    : chief && sales?.growth?.hasObligations ? ["Review paid work", sales.growth.nextAction, "/finance?tab=growth"]
    : chief?.providerChain.includes("openai") && sales && !sales.configured ? ["Open sales", sales.growth?.configured ? sales.growth.nextAction : "Connect business tools and approve a bounded customer test.", "/work?view=sales"]
    : chief?.providerChain.includes("openai") && sales?.configured ? ["Review growth", sales.growth?.nextAction ?? "Review funded work and accepted deliveries.", "/finance?tab=growth"]
    : ["Run a job", "Give an agent a task and review the instructions before it starts.", "/jobs/new"];
  const action = pendingRun ? ["Check status", "A job was started in this tab. Check its status before starting another.", "/jobs/new"]
    : requiresAction
      ? ["Go to Inbox", "There’s a decision waiting for you.", "/inbox"] : next;
  const showCurrentJob = activeJob && action === next;
  const checked = el("p", "ws-meta", `Last checked ${localTime(homeLastChecked)}`);
  checked.dataset.homeChecked = "";
  const intro = el("section", "ws-primary ws-home-action",
    el("h2", "", showCurrentJob ? jobTitle(activeJob.title) : action[2] === "/inbox" ? "Needs you"
      : fleet.agents.length ? "Next step" : "Start with one agent"),
    showCurrentJob ? el("p", "", activeJob.agentName, " · ", jobStatus(activeJob), " · ", jobTime(activeJob)) : el("p", "", action[1]),
    el("div", "ws-actions", link(action[0], action[2], primary)));
  const sidebarContent = attention.length || availability
    ? section("Needs your attention",
      rowList(attention.slice(0, 3), availability ? "Some items couldn’t be checked." : "Nothing to review right now."),
      link("View inbox", "/inbox")) : null;
  show(heading("Home"),
    availability ? warning("Some workspace activity is unavailable. Reload to check again.") : null,
    el("div", showCurrentJob ? "ws-grid ws-home-current" : "ws-grid",
      intro,
      el("div", "ws-body ws-stack",
        overview?.summary?.complete ? el("p", "ws-meta", `${overview.summary.running} running · ${overview.summary.queued} queued · ${overview.summary.scheduled} scheduled · ${overview.summary.completed} completed in the last 7 UTC days`) : null,
        overview?.dispatcher?.reason ? el("p", "ws-meta", overview.dispatcher.reason) : null,
        section("Recent results", rowList(highlights.slice(0, 3).map(jobRow), availability ? "Results could not be fully checked." : "Results will appear after agents finish jobs."), link("Finished jobs", "/jobs?group=finished")),
        section("Now", rowList(currentJobs.filter(job => !showCurrentJob || job.id !== activeJob.id || job.agentId !== activeJob.agentId).slice(0, 3).map(jobRow), availability ? "Work status is incomplete." : showCurrentJob ? "No other jobs are running or due." : "No jobs running or due."), link("All jobs", "/jobs")),
        section("Next", overview?.next
          ? el("p", "ws-meta", `${overview.next.agentName ?? "Agent"} · ${recordedTime(overview.next.dueAt) ?? "Time unavailable"}`)
          : rowList([...upcoming].sort((a, b) => a.dueAt - b.dueAt).slice(0, 3).map(jobRow), availability ? "Schedule status is incomplete." : "No future jobs in the schedule list."), link("Scheduled jobs", "/jobs?group=scheduled")),
        checked),
      sidebarContent ? el("aside", "ws-aside ws-stack", sidebarContent) : null));
  if (focused) [...root.querySelectorAll("a")].find(item => item.href === focused)?.focus({ preventScroll: true });
}

async function agents() {
  titleFor("Agents");
  const { mountAgents } = await import("./workspace-agents.js");
  await mountAgents(root);
}

async function inbox(retry) {
  titleFor("Inbox");
  const results = await Promise.allSettled([
    get("/api/agents"), get("/api/purchase-notifications"), get("/api/inbox/proposals"), get("/api/jobs?group=review"), get("/api/sales/attention"),
  ]);
  const [fleet, purchases, proposals, reviews, sales] = results.map(item => item.status === "fulfilled" ? item.value : null);
  const selectedFilter = params.get("group");
  const filters = [["all", "All"], ["jobs", "Jobs"], ["charges", "Charges"], ["proposals", "Agent proposals"], ["purchases", "Purchases"], ["sales", "Sales"]];
  const selected = filters.some(([key]) => key === selectedFilter) ? selectedFilter : "all";
  const contains = key => selected === "all" || selected === key;
  const input = (fleet?.agents ?? []);
  const checkAgents = contains("charges") ? input.filter(agent => agent.usageReviewCount > 0) : [];
  const otherAgents = selected === "all" ? input.filter(agent => !agent.usageReviewCount && !agent.needsReview
    && (agent.attentionCount || agent.state === "unavailable")) : [];
  const groups = [
    ["Model charges", attentionRows(checkAgents, [])],
    ["Jobs to review", contains("jobs") ? (reviews?.jobs ?? []).map(jobRow) : []],
    ["Purchase decisions", attentionRows([], contains("purchases") ? purchases?.pending ?? [] : [], [], true)],
    ["Sales decisions", contains("sales") ? salesRows(sales) : []],
    ["Agent proposals", attentionRows([], [], contains("proposals") ? proposals?.proposals ?? [] : [])],
    ["Agent setup", attentionRows(otherAgents, [])],
  ].filter(([, entries]) => entries.length);
  const sources = ["agent and charge status", "purchase requests", "agent proposals", "job reviews", "sales decisions"];
  const unavailable = sources.filter((_, index) => results[index].status === "rejected");
  if (reviews?.partial.length) unavailable.push("reviews for some agents");
  const outcome = unavailable.length ? warning(`Couldn’t check ${unavailable.join(", ")}. Available records are shown below.`) : null;
  if (outcome) {
    outcome.append(" ", button("Retry inbox", async event => {
      const control = event.currentTarget;
      if (control.getAttribute("aria-disabled") === "true") return;
      control.setAttribute("aria-disabled", "true");
      outcome.firstChild.textContent = "Checking the inbox… ";
      await inbox(control);
    }));
  }
  const empty = {
    all: "You’re caught up in this view.",
    jobs: "No jobs need review.",
    charges: "No model charges need review.",
    proposals: "No agent proposals to review.",
    purchases: "No purchase requests to review.",
    sales: "No sales decisions to review.",
  };
  const heldFocus = retry && document.activeElement === retry;
  if (fleet?.agents.length === 0 && !groups.length && !outcome) {
    show(heading("Inbox"), agentSetupEmpty());
    if (heldFocus) root.querySelector(".ws-agent-empty a").focus({ preventScroll: true });
    return;
  }
  const decisionList = entries => {
    const list = rowList(entries, outcome ? "No items available in this view." : empty[selected]);
    list.classList.add("ws-decision-list");
    return list;
  };
  show(heading("Inbox", "See what needs an owner decision and open the original record."),
    workspaceTabs("Inbox filters", filters.map(([id, label]) => [id, label, id === "all" ? "/inbox" : `/inbox?group=${id}`]), selected),
    outcome,
    groups.length && selected === "all"
      ? el("div", "ws-stack", ...groups.map(([label, entries]) => section(label, decisionList(entries))))
      : decisionList(groups.flatMap(([, entries]) => entries)),
    reviews?.next && contains("jobs") ? el("div", "ws-actions", link("See all job reviews", "/jobs?group=review")) : null);
  if (heldFocus) (outcome?.querySelector("button") ?? root.querySelector("[aria-current]")).focus({ preventScroll: true });
}

async function settings() {
  titleFor("Settings");
  const fleet = await get("/api/agents").catch(() => null);
  const status = el("p", "", "Checking job availability…");
  status.setAttribute("role", "status");
  const check = button("Check again", refresh);
  let checking = false;
  const chatStatus = el("p", "ws-meta", "Checking ChatGPT…");
  const apiStatus = el("p", "ws-meta", "Checking OpenAI API…");
  apiStatus.id = "settings-openai-status";
  chatStatus.setAttribute("role", "status");
  apiStatus.setAttribute("role", "status");
  const chatConnect = button("Connect ChatGPT", async () => {
    chatConnect.disabled = true;
    try {
      const result = await get("/api/chatgpt/sign-in", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ returnPath: "/settings#connections" }) });
      location.assign(result.url);
    } catch (error) {
      chatStatus.textContent = error.message;
      chatConnect.disabled = false;
    }
  }, primary);
  const manage = link("Manage ChatGPT usage", "https://chatgpt.com/settings/usage");
  manage.target = "_blank"; manage.rel = "noopener noreferrer";
  const createKey = link("Create OpenAI API key", "https://platform.openai.com/api-keys");
  createKey.target = "_blank"; createKey.rel = "noopener noreferrer";
  const apiKey = el("input");
  apiKey.type = "password"; apiKey.id = "settings-openai-key";
  apiKey.maxLength = 4096; apiKey.autocomplete = "off"; apiKey.spellcheck = false;
  apiKey.setAttribute("aria-describedby", apiStatus.id);
  const apiSave = button("Check and save API key", async () => {
    if (!apiKey.value.trim()) { apiKey.focus(); return; }
    apiSave.disabled = true;
    apiStatus.textContent = "Checking GPT-6 Luna access…";
    try {
      await get("/api/openai", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: apiKey.value }) });
      apiKey.value = "";
      apiStatus.textContent = "GPT-6 Luna access checked.";
      apiSave.textContent = "Check and replace API key";
      await refresh();
    } catch (error) { apiStatus.textContent = error.message; }
    finally { apiSave.disabled = false; }
  }, primary);
  addEventListener("pagehide", () => { apiKey.value = ""; });
  const connections = el("div", "ws-stack-small",
    el("h3", "", "Preferred · ChatGPT plan"),
    el("p", "", "Uses your shared plan for text replies. Review your usage and disable extra credit purchases in ChatGPT if you want to stay within the included allowance."),
    chatStatus, el("div", "ws-actions", chatConnect, manage),
    el("h3", "", "Capped backup · GPT-6 Luna"),
    el("p", "", "Required for authorized work and automatic jobs. The default limit is US$10 per agent per UTC calendar month and US$0.02 per request. Approved lower limits still apply."),
    apiStatus, el("div", "ws-field-row", el("label", "", "OpenAI API key", apiKey)),
    el("div", "ws-actions", apiSave, createKey),
    el("p", "ws-meta", "Connecting a key does not change approved spending limits."),
    link("View agent settings", "/agents"));
  const refreshConnections = async () => {
    const [chat, api] = await Promise.all([get("/api/chatgpt").catch(() => null), get("/api/openai").catch(() => null)]);
    chatStatus.textContent = !chat ? "Couldn’t check ChatGPT." : chat.fixture ? "ChatGPT is disabled in fixture mode." : chat.connected
      ? `Connected as ${chat.email}${chat.model ? ` · ${chat.model}` : " · No eligible model"}` : "Not connected";
    chatConnect.textContent = chat?.connected ? "Reconnect ChatGPT" : "Connect ChatGPT";
    chatConnect.disabled = !chat || chat.fixture;
    apiStatus.textContent = !api ? "Couldn’t check OpenAI API." : chat?.fixture ? "OpenAI API is disabled in fixture mode."
      : api.connected ? "GPT-6 Luna access checked." : "Not connected · Bounded work waits for this connection.";
    apiSave.disabled = !api || Boolean(chat?.fixture);
    apiSave.textContent = api?.connected ? "Check and replace API key" : "Check and save API key";
    apiKey.disabled = apiSave.disabled;
  };
  chatConnect.disabled = apiSave.disabled = apiKey.disabled = true;

  async function refresh() {
    if (checking) return;
    checking = true;
    check.setAttribute("aria-disabled", "true");
    status.textContent = "Checking job availability…";
    const [readiness] = await Promise.all([get("/api/workspace-readiness").catch(() => null), refreshConnections()]);
    status.textContent = readiness?.mode === "real" ? "Real jobs are enabled. Provider calls may incur charges."
      : readiness?.mode === "fixture" ? "This workspace uses a test fixture for jobs."
      : readiness?.mode === "off" ? "Real jobs are off." : "Couldn’t check job availability.";
    checking = false;
    check.removeAttribute("aria-disabled");
  }

  const themeOptions = el("fieldset", "ws-theme-options", el("legend", "", "Theme"));
  for (const [value, label] of [["system", "System"], ["light", "Light"], ["dark", "Dark"]]) {
    const input = el("input");
    input.type = "radio";
    input.name = "appearance-theme";
    input.value = value;
    input.checked = window.archipelagoTheme.preference === value;
    input.addEventListener("change", () => window.archipelagoTheme.setPreference(value));
    themeOptions.append(el("label", "", input, el("span", "", label)));
  }
  document.addEventListener("workspace:theme", () => {
    for (const input of themeOptions.querySelectorAll("input")) {
      input.checked = window.archipelagoTheme.preference === input.value;
    }
  });
  const groups = [
    ["appearance", "Appearance", el("p", "", "Match your device or choose light or dark for this browser."), themeOptions],
    ["availability", "Job availability", status, el("div", "ws-actions", link("How to enable real jobs", "/help#runtime"), check)],
    ["connections", "Agent connections", connections, fleet?.agents.length === 0 ? agentSetupEmpty() : null],
    ["classic", "Classic dashboard", el("p", "", "Open the earlier office view and portfolio overview."), link("Open classic dashboard", "/classic")],
  ];
  const settingsNav = el("nav", "ws-settings-nav", ...groups.map(([id, label]) => link(label, `#${id}`)));
  settingsNav.setAttribute("aria-label", "Settings sections");
  const content = el("div", "ws-settings-content", ...groups.map(([id, label, ...children]) => {
    const group = el("section", "ws-panel ws-settings-section", el("h2", "", label), ...children);
    group.id = id;
    return group;
  }));
  show(heading("Settings", "Manage your local workspace."), el("div", "ws-settings-layout", settingsNav, content));
  await refresh();
}

function help() {
  titleFor("Help");
  const topics = [
    ["setup", "Set up your first agent", "Start with Chief of Staff. Review starting funds, save your receiving details and spending limits, and connect ChatGPT. Add the capped OpenAI API backup in Settings for bounded work.", "/agents/new/chief-of-staff", "Open Chief of Staff setup"],
    ["jobs", "Give an agent a job", "Choose an agent, write a task, and check the preview before selecting Start job. Open Jobs to follow its progress.", "/jobs/new", "Open job setup"],
    ["waiting", "Why a job is waiting", "Queued means waiting for dispatch. Scheduled means a future due time is recorded. An unconfirmed job has a recorded claim, but current execution cannot be verified. Open it for the latest recorded event and any decision needed.", "/jobs", "Open Jobs"],
    ["connection", "Check a model connection", "Connect ChatGPT or manage the capped OpenAI API backup in workspace Settings.", "/settings#connections", "Open connections"],
    ["runtime", "When work uses paid access", "Creating an agent saves its settings. Running a real job or testing a model can cost money. Check job availability and manage limits in the agent’s Money tab.", "/settings", "Check availability"],
    ["reviews", "Review a decision", "Inbox links to the original job, proposal, charge, purchase or sales decision. Review the exact details there before approving. Confirm actual bank settlement before a paid report can start.", "/inbox", "Open Inbox"],
    ["offline", "The dashboard won’t open", "Open Setup Help.html beside Start Archipelago.command. It works while the app is offline. Follow its instructions to check the launcher, then reopen Archipelago.", null, null],
  ];
  show(heading("Help", "Get started and fix common problems."),
    el("nav", "ws-actions", ...topics.map(([id, label]) => link(label, `#${id}`, quiet))),
    el("div", "ws-stack ws-prose", ...[
      ["Setup and first jobs", ["setup", "jobs", "waiting"]],
      ["Connection, approvals and recovery", ["connection", "runtime", "reviews", "offline"]],
    ].map(([group, ids]) => el("section", "ws-help-group", el("h2", "", group), ...ids.map(id => {
      const [, label, copy, href, action] = topics.find(topic => topic[0] === id);
      const topic = el("section", "ws-help-topic", el("h3", "", label), el("p", "", copy), href ? link(action, href) : null);
      topic.id = id;
      return topic;
    })))));
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
}

let homeMonitoring = false;
function startHomeRefresh() {
  if (homeMonitoring || !homeLastChecked) return;
  homeMonitoring = true;
  let checking = false;
  const check = async () => {
    if (checking || document.hidden) return;
    checking = true;
    try { await home(); }
    catch {
      homeSignature = undefined;
      for (const status of root.querySelectorAll(".ws-status[data-tone=active]")) {
        status.dataset.tone = "warn";
        status.textContent = "Unconfirmed";
      }
      if (!root.querySelector("[data-home-stale]")) {
        const notice = warning(`Can’t refresh Home. Last checked ${localTime(homeLastChecked)}.`);
        notice.dataset.homeStale = "";
        notice.append(" ", button("Try again", check));
        root.querySelector(".ws-heading").after(notice);
      }
    } finally { checking = false; }
  };
  setInterval(check, 15000);
  document.addEventListener("visibilitychange", check);
}

async function load() {
  try {
    if (page === "" || page === "workspace") {
      await home();
      startHomeRefresh();
    }
    else if (page === "agents") await agents();
    else if (page === "jobs") {
      const { mountJobs, mountJobDetail } = await import("./workspace-job-pages.js");
      if (jobId) await mountJobDetail(root, agentId, jobId);
      else await mountJobs(root, params);
    }
    else if (page === "inbox") await inbox();
    else if (page === "settings") await settings();
    else if (page === "help") help();
  } catch {
    show(heading("Couldn’t load this page", "Check that Archipelago is running, then try again."),
      button("Try again", load));
  }
}
void load();
