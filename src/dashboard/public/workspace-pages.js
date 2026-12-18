import { agentPath, agentSetupEmpty, aud, button, el, get, heading, jobRow, link, primary, proposalPath, quiet, row, rowList, showWorkspacePage, warning, workspaceTabs } from "./workspace-ui.js";
import { action, card, field, stack, status as badge } from "./workspace-library.js";
import { setNumber } from "./workspace-numbers.js";
import { notify } from "./workspace-notices.js";
import { mandatePanel } from "./workspace-mandate.js";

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
      end: badge("Review", "attention") }));
  rows.push(...pending.map(purchase => row({
    title: `Purchase from ${purchase.merchant}`,
    subtitle: decision ? el("span", "ws-decision-reason", aud(purchase.amountCents),
      purchase.reason ? el("span", "", purchase.reason) : null) : aud(purchase.amountCents),
    href: `/finance?tab=purchases&agent=${encodeURIComponent(purchase.agent)}`,
    end: badge(decision ? "Review purchase" : "Purchase", "attention"),
  })));
  rows.push(...proposals.map(proposal => row({
    title: `Suggested agent: ${proposal.name}`, subtitle: proposal.needsResolution
      ? "Review what happened to this saved Worker approval."
      : "Review the proposed role, limits and permissions before creation.",
    href: proposalPath(proposal.id), end: proposal.needsResolution ? badge("Needs review", "attention") : badge("Proposal"),
  })));
  return rows;
}

function salesRows(sales) {
  return (sales?.pending ?? []).map(item => row({
    title: item.organization, subtitle: item.reason, href: `/work?view=sales&lead=${encodeURIComponent(item.id)}`,
    end: badge("Sales", "attention"),
  }));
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
    outcome.append(" ", action("Retry inbox", async event => {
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
  show(heading("Inbox"),
    workspaceTabs("Inbox filters", filters.map(([id, label]) => [id, label, id === "all" ? "/inbox" : `/inbox?group=${id}`]), selected),
    outcome,
    groups.length && selected === "all"
      ? stack(...groups.map(([label, entries]) => card(el("h2", "", label), decisionList(entries))))
      : decisionList(groups.flatMap(([, entries]) => entries)),
    reviews?.next && contains("jobs") ? el("div", "ws-actions", link("See all job reviews", "/jobs?group=review")) : null);
  if (heldFocus) (outcome?.querySelector("button") ?? root.querySelector("[aria-current]")).focus({ preventScroll: true });
}

async function settings() {
  titleFor("Settings");
  const fleet = await get("/api/agents").catch(() => null);
  const status = el("p", "", "Checking job availability…");
  status.setAttribute("role", "status");
  const check = action("Check again", refresh);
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
  const keyField = field("OpenAI API key", { type: "password" });
  const apiKey = keyField.querySelector("input");
  apiKey.id = "settings-openai-key";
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
      notify({ id: "settings-openai", kind: "success", message: "API key saved." });
      await refresh();
    } catch (error) {
      apiStatus.textContent = error.message;
      notify({ id: "settings-openai", kind: "error", message: "Couldn’t save API key." });
    }
    finally { apiSave.disabled = false; }
  }, primary);
  addEventListener("pagehide", () => { apiKey.value = ""; });
  const connectedCount = el("span", "", "Checking…");
  const connections = el("div", "ws-stack-small",
    el("p", "ws-meta", "AI connections ready: ", connectedCount, " of 2"),
    el("h3", "", "Preferred · ChatGPT plan"),
    el("p", "", "Uses your shared plan for text replies. Review your usage and disable extra credit purchases in ChatGPT if you want to stay within the included allowance."),
    chatStatus, el("div", "ws-actions", chatConnect, manage),
    el("h3", "", "Capped backup · GPT-6 Luna"),
    el("p", "", "Required for authorized work and automatic jobs. The default limit is US$10 per agent per UTC calendar month and US$0.02 per request. Approved lower limits still apply."),
    apiStatus, el("div", "ws-field-row", keyField),
    el("div", "ws-actions", apiSave, createKey),
    el("p", "ws-meta", "Connecting a key does not change approved spending limits."),
    link("View agent settings", "/agents"));
  const refreshConnections = async () => {
    const [chat, api] = await Promise.all([get("/api/chatgpt").catch(() => null), get("/api/openai").catch(() => null)]);
    setNumber(connectedCount, chat && api && !chat.fixture ? [chat, api].filter(item => item.connected).length : null);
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
  const themeError = el("p", "ws-meta", "Allow browser storage to save your theme.");
  themeError.hidden = true;
  for (const [value, label] of [["system", "System"], ["light", "Light"], ["dark", "Dark"]]) {
    const input = el("input");
    input.type = "radio";
    input.name = "appearance-theme";
    input.value = value;
    input.checked = window.archipelagoTheme.preference === value;
    input.addEventListener("change", () => {
      const saved = window.archipelagoTheme.setPreference(value);
      themeError.hidden = saved;
      if (saved) {
        notify({ id: "settings-theme", kind: "success", message: `${label} theme saved.` });
      } else {
        syncTheme();
        notify({ id: "settings-theme", kind: "error", message: "Couldn’t save theme." });
      }
    });
    themeOptions.append(el("label", "", input, el("span", "", label)));
  }
  function syncTheme() {
    for (const input of themeOptions.querySelectorAll("input")) {
      input.checked = window.archipelagoTheme.preference === input.value;
    }
  }
  document.addEventListener("workspace:theme", syncTheme);
  const mailStatus = el("p", "ws-meta", "Checking Agent inbox connection…");
  mailStatus.setAttribute("role", "status");
  const mailEndpoint = field("Cloudflare gateway HTTPS address", { placeholder: "https://mail.example.com" });
  const mailToken = field("Gateway API token", { type: "password" });
  const endpointInput = mailEndpoint.querySelector("input");
  const tokenInput = mailToken.querySelector("input");
  tokenInput.autocomplete = "off";
  tokenInput.spellcheck = false;
  const mailSave = button("Verify and connect inboxes", async () => {
    if (!endpointInput.value.trim() || !tokenInput.value.trim()) {
      (!endpointInput.value.trim() ? endpointInput : tokenInput).focus();
      return;
    }
    mailSave.disabled = true;
    mailStatus.textContent = "Verifying the gateway…";
    try {
      const result = await get("/api/agent-mail", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: endpointInput.value.trim(), token: tokenInput.value }) });
      tokenInput.value = "";
      showMailStatus(result);
      notify({ id: "settings-agent-mail", kind: "success", message: "Agent inbox gateway verified." });
    } catch (error) {
      mailStatus.textContent = error.message;
    } finally { mailSave.disabled = false; }
  }, primary);
  const hostedKeyField = field("AgentMail API key", { type: "password" });
  const key = hostedKeyField.querySelector("input");
  key.autocomplete = "off";
  key.spellcheck = false;
  const free = el("input");
  free.type = "checkbox";
  const hosted = button("Connect hosted inboxes", async () => {
    if (hosted.disabled) return;
    key.disabled = free.disabled = hosted.disabled = true;
    mailStatus.textContent = "Checking AgentMail…";
    try {
      showMailStatus(await get("/api/agent-mail", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: "hosted", token: key.value.trim(), confirmFree: free.checked }) }));
    } catch (error) {
      mailStatus.textContent = error.message;
    } finally {
      key.value = "";
      key.disabled = free.disabled = false;
      free.checked = false;
    }
  }, primary);
  hosted.disabled = true;
  function enableHosted() { hosted.disabled = !free.checked || !key.value.trim(); }
  key.addEventListener("input", enableHosted);
  free.addEventListener("change", enableHosted);
  function showMailStatus(result) {
    if (result?.configured && result.endpoint === "https://api.agentmail.to") {
      mailStatus.textContent = "Hosted inboxes connected · @agentmail.to · Inbound only";
      endpointInput.value = "";
      return;
    }
    mailStatus.textContent = !result ? "Agent inbox status unavailable." : result.configured
      ? `Last verified · ${result.domain} · ${result.inboxLimit} inbox allowance · ${result.dailyLimit} messages/day allowance · ${result.outbound ? "Outbound eligible" : "Inbound only"}`
      : "Not connected. Choose a provider to receive mail.";
    if (result?.endpoint && result.endpoint !== "https://api.agentmail.to") endpointInput.value = result.endpoint;
  }
  addEventListener("pagehide", () => { tokenInput.value = key.value = ""; enableHosted(); });
  void get("/api/agent-mail").then(showMailStatus).catch(() => showMailStatus(null));
  const agentInboxes = el("div", "ws-stack-small", mailStatus,
    el("p", "", "Each agent gets a separate @agentmail.to address on first use. No domain needed. Up to three inboxes across the account, including existing ones."),
    link("Get a key from AgentMail", "https://console.agentmail.to/"),
    hostedKeyField, el("label", "", free, " I’m using a free AgentMail account"),
    el("div", "ws-actions", hosted),
    el("details", "ws-stack-small", el("summary", "", "Use Autopilot Mail with Cloudflare"),
      el("p", "", "Configure Email Routing for your domain first."), mailEndpoint, mailToken, el("div", "ws-actions", mailSave)),
    el("p", "ws-meta", "Keys stay in macOS Keychain. Connecting does not enable sending or paid upgrades. Sales mail stays separate."));

  const groups = [
    ["appearance", "Appearance", el("p", "", "Applies to this browser only."), themeOptions, themeError],
    ["mandate", "Operating mandate", mandatePanel()],
    ["products", "Product workflows", link("Open product workflows", "/product-workflows")],
    ["availability", "Job availability", status, el("div", "ws-actions", link("How to enable real jobs", "/help#runtime"), check)],
    ["connections", "Agent connections", connections, fleet?.agents.length === 0 ? agentSetupEmpty() : null],
    ["agent-inboxes", "Agent inboxes", agentInboxes],
    ["help", "Help", link("Open help", "/help")],
    ["owner-checkout", "Owner checkout demo", el("p", "", "Fictional cards only. No charge or subscription."), link("Open checkout demo", "/settings/owner-checkout")],
    ["classic", "Classic dashboard", el("p", "", "Office and portfolio views."), link("Open classic dashboard", "/classic")],
  ];
  const settingsNav = el("nav", "ws-settings-nav", ...groups.map(([id, label]) => link(label, `#${id}`)));
  settingsNav.setAttribute("aria-label", "Settings sections");
  const content = el("div", "ws-settings-content", ...groups.map(([id, label, ...children]) => {
    const group = card(el("h2", "", label), ...children);
    group.classList.add("ws-settings-section");
    group.id = id;
    return group;
  }));
  show(heading("Settings"), el("div", "ws-settings-layout", settingsNav, content));
  await refresh();
}

function help() {
  titleFor("Help");
  const topics = [
    ["setup", "Set up your Chief of Staff", "Connect your shared ChatGPT plan and capped OpenAI API, choose starting funds and review business tools and receiving details before launch. The capped API is required for bounded work.", "/agents/new/chief-of-staff", "Open Chief of Staff setup"],
    ["jobs", "How work runs", "The Chief of Staff coordinates approved work and Workers. Check Home for results. Work can continue with this tab closed if your Mac stays awake and connected.", "/chief", "Open Chief of Staff"],
    ["waiting", "Why work is waiting", "Queued jobs await dispatch. Scheduled jobs are due later. Unconfirmed jobs were claimed but may not be running.", "/workspace", "Open Home"],
    ["connection", "Check a model connection", "Connect ChatGPT or manage the capped OpenAI API backup in workspace Settings.", "/settings#connections", "Open connections"],
    ["runtime", "When work uses paid access", "Real jobs and model tests can cost money. Manage limits in the agent’s Money tab.", "/settings", "Check availability"],
    ["reviews", "Review a decision", "Open the original record from Home before approving. Paid reports require confirmed bank settlement.", "/workspace", "Open Home"],
    ["offline", "The dashboard won’t open", "Open Setup Help.html beside Start Archipelago.command. Follow the offline instructions to check the launcher, then reopen Archipelago.", null, null],
  ];
  show(heading("Help"),
    el("nav", "ws-actions", ...topics.map(([id, label]) => link(label, `#${id}`, quiet))),
    el("div", "ws-stack ws-prose", ...[
      ["Setup and operations", ["setup", "jobs", "waiting"]],
      ["Connection, approvals and recovery", ["connection", "runtime", "reviews", "offline"]],
    ].map(([group, ids]) => card(el("h2", "", group), ...ids.map(id => {
      const [, label, copy, href, action] = topics.find(topic => topic[0] === id);
      const topic = el("section", "ws-help-topic", el("h3", "", label), el("p", "", copy), href ? link(action, href) : null);
      topic.id = id;
      return topic;
    })))));
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
}

async function load() {
  try {
    if (page === "" || page === "workspace") {
      if (location.hash === "#agents") return location.replace("/agents");
      if (location.hash === "#revenue-goals") return location.replace("/finance?tab=goals");
      titleFor("Home");
      const { mountHome } = await import("./workspace-home.js");
      await mountHome(root);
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
      action("Try again", load));
  }
}
void load();
