import { renderAgentInspector } from "./workspace-agent-inspector.js";
import { renderAgentObservation } from "./workspace-agent-observation.js";
export { teamDirectory } from "./workspace-agent-directory.js";
import { metricText } from "./workspace-dom.js";
import { currentChiefOverview, observeChiefOverview } from "./workspace-activity.js";
import { setNumber } from "./workspace-numbers.js";
import { agentAvatar, agentPath, agentSetupEmpty, agentStatus, button, el, get, jobPath, jobTime, link, localTime, retainDelegatedOutput, retainJobEvidence } from "./workspace-ui.js";
import { action, expandable, icon as ph, meta } from "./workspace-library.js";
import { createRunActivity, executionPresentation, durationLabel, providerLabel, runnerMark } from "./workspace-run-activity.js";
import { renderConversationAnswer } from "./job-export.js";
import { createFileExplorer } from "./workspace-files.js";
import { mountWorkerChat } from "./workspace-worker-chat.js";
import { hasPendingConversation } from "./workspace-conversation.js";
import { pinControl } from "./workspace-sidebar.js";
import { profileUrl } from "./profile-navigation.js";

const statuses = [["all", "All statuses"], ["running", "Running / unconfirmed"], ["queued", "Queued / scheduled"],
  ["idle", "Idle"], ["paused", "Paused"], ["attention", "Needs review"]];
const contextTabs = [["Home", "house"], ["Sources", "link-simple"], ["Connectors", "plug"], ["Chats", "chats"], ["Files", "files"]];
const title = job => (job.title || job.prompt || "Agent job").trim().split(/\r?\n/u)[0];
const empty = text => el("p", "agents-empty", text);
const modelCaption = (label, selection) => selection
  ? [label, selection.model, providerLabel(selection.provider), selection.unavailableReason ? "Unavailable" : null].filter(Boolean).join(" · ")
  : `${label} · Model unavailable`;
const key = (node, value) => { node.dataset.agentsKey = value; return node; };
const jobKey = job => job.id;
const rendered = new WeakMap();
const nodeKey = node => node.nodeType === Node.ELEMENT_NODE ? node.dataset?.agentsKey : undefined;

const stateLabels = { running: "Working", waiting: "Waiting", attention: "Needs review", queued: "Queued",
  planned: "Planned", blocked: "Blocked", done: "Completed", failed: "Failed", unavailable: "Status unavailable" };

function stateOf(job, stale, pauseReason) {
  const { state, scheduled, waiting } = executionPresentation(job, { stale, paused: Boolean(pauseReason) });
  if (scheduled) return "planned";
  if (state === "queued" && pauseReason) return "blocked";
  if (state === "running" && waiting) return "waiting";
  return { queued: "queued", running: "running", streaming: "running", succeeded: "done", failed: "failed", needs_review: "attention" }[state] ?? "unavailable";
}

function mark(state, label = stateLabels[state]) {
  const symbols = { done: "check-circle", failed: "x-circle", waiting: "clock", blocked: "clock", unavailable: "clock" };
  const shapes = { running: "ac-spinner", attention: "attention-dot", queued: "ac-queued", planned: "ac-planned" };
  const node = el("span", "ac-status", symbols[state] ? ph(symbols[state]) : el("span", `ac-mark ${shapes[state] || "ac-queued"}`));
  node.dataset.state = state === "blocked" ? "waiting" : state;
  node.setAttribute("role", "img");
  node.setAttribute("aria-label", label);
  return node;
}

function safeSource(source) {
  try {
    const url = new URL(source.url);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) return { ...source, url: url.href, domain: url.hostname };
  } catch {}
  return null;
}

function reconcileChildren(node, next) {
  const previous = [...node.childNodes];
  const retained = new Set();
  next.forEach((item, index) => {
    const itemKey = nodeKey(item);
    const compatible = candidate => candidate && !retained.has(candidate) &&
      candidate.nodeType === item.nodeType && candidate.nodeName === item.nodeName && nodeKey(candidate) === itemKey;
    const match = itemKey ? previous.find(compatible) : compatible(previous[index]) ? previous[index] : null;
    const current = match ?? item;
    if (match && !match.isEqualNode(item)) {
      if (match.nodeType === Node.TEXT_NODE) match.nodeValue = item.nodeValue;
      else if (match.matches(".agents-metric .ws-number") && item.classList.contains("ws-number")) {
        metricText(item.textContent, match);
      }
      else {
        const preserveDisclosure = match.tagName === "DETAILS";
        for (const attribute of [...match.attributes]) {
          if (!item.hasAttribute(attribute.name) && !(preserveDisclosure && attribute.name === "open")) match.removeAttribute(attribute.name);
        }
        for (const attribute of item.attributes) {
          if (!(preserveDisclosure && attribute.name === "open") && match.getAttribute(attribute.name) !== attribute.value) {
            match.setAttribute(attribute.name, attribute.value);
          }
        }
        reconcileChildren(match, [...item.childNodes]);
      }
    }
    retained.add(current);
    if (node.childNodes[index] !== current) node.insertBefore(current, node.childNodes[index] ?? null);
  });
  for (const item of previous) if (!retained.has(item)) item.remove();
}

function refreshChildren(node, next) {
  const signature = next.map(item => item.outerHTML).join("");
  if (rendered.get(node) === signature) return;
  rendered.set(node, signature);
  const focused = node.contains(document.activeElement) ? document.activeElement : null;
  const scroll = node.scrollTop;
  reconcileChildren(node, next);
  if (focused && document.activeElement !== focused) {
    const target = focused.isConnected ? focused : [...node.querySelectorAll("[data-agents-key]")].find(item => item.dataset.agentsKey === focused.dataset.agentsKey);
    (target ?? (node.tabIndex >= 0 ? node : null))?.focus({ preventScroll: true });
  }
  node.scrollTop = scroll;
}

function bindTabKeys(list, activate = false) {
  list.addEventListener("keydown", event => {
    const tabs = [...list.querySelectorAll('[role="tab"]')];
    const index = tabs.indexOf(event.target);
    if (index < 0) return;
    const next = { ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
    if (event.key === " " && event.target.tagName === "A") { event.preventDefault(); event.target.click(); }
    if (next == null) return;
    event.preventDefault();
    for (const tab of tabs) tab.tabIndex = tab === tabs[next] ? 0 : -1;
    tabs[next].focus();
    if (activate) tabs[next].click();
  });
}

export async function mountAgents(root) {
  const params = new URLSearchParams(location.search);
  let conversationView = params.has("chat") || params.get("new") === "1" || params.get("auto") === "1"
    || (params.has("bot") && params.get("view") !== "overview");
  const tree = document.getElementById("ws-agent-tree");
  const query = el("input"); query.type = "search"; query.placeholder = "Name or ID"; query.setAttribute("aria-label", "Search agents");
  const status = el("select", "", ...statuses.map(([value, label]) => new Option(label, value)));
  status.setAttribute("aria-label", "Agent status");
  status.value = statuses.some(([value]) => value === params.get("status")) ? params.get("status") : "all";
  const sort = el("select", "", new Option("Workers by name", "chief"), new Option("Workers by next activity", "next"));
  sort.setAttribute("aria-label", "Sort agents");
  const filterDetails = el("details", "agents-filter", el("summary", "", ph("sliders-horizontal"), "Filters"), el("div", "agents-filter-fields", query, status, sort));
  const rows = el("div", "agents-tree-rows");
  const count = el("span", "agents-meta"); count.setAttribute("role", "status");
  const matches = el("span");
  const total = el("span");
  count.append(matches, "/", total);
  tree.append(el("div", "agents-tree-heading", el("span", "", ph("caret-down"), "Fleet hierarchy"), count, filterDetails), rows);
  const tabs = el("nav", "agents-work-tabs"); tabs.setAttribute("role", "tablist"); tabs.setAttribute("aria-label", "Agent tabs");
  const stage = el("section", "agents-stage"); stage.id = "agents-work-panel"; stage.setAttribute("role", "tabpanel");
  const inspectorTabs = el("div", "agents-context-tabs"); inspectorTabs.setAttribute("role", "tablist"); inspectorTabs.setAttribute("aria-label", "Agent context");
  const inspectorBody = el("div", "agents-context-body"); inspectorBody.id = "agents-context-panel"; inspectorBody.setAttribute("role", "tabpanel"); inspectorBody.tabIndex = 0;
  const identity = el("header", "agents-context-identity");
  const scope = el("select"); scope.setAttribute("aria-label", "Work context");
  const scopeControl = el("label", "agents-context-scope", meta("Work context"), scope);
  const files = createFileExplorer();
  const inspector = el("aside", "agents-inspector cloud-glass", inspectorTabs, identity, scopeControl, inspectorBody); inspector.setAttribute("aria-label", "Agent context");
  const close = action("Close context", () => drawer.close(), "quiet", "x");
  const drawer = el("dialog", "agents-context-drawer", el("header", "agents-drawer-head", el("strong", "", "Agent context"), close)); drawer.setAttribute("aria-label", "Agent context");
  drawer.dataset.edge = "right";
  const dock = matchMedia("(min-width: 1200px)");
  const contextKey = "archipelago.agents.chat.context.expanded";
  let contextWanted = false;
  try { contextWanted = localStorage.getItem(contextKey) === "true"; } catch {}
  // Direct work links expose supporting records on desktop. When the
  // transcript already has page access details, keep reading space for them.
  // Decide only on the first scoped read so polling never moves the layout.
  let initialEvidencePending = Boolean(params.get("chat"));
  function revealEvidence() {
    if (!dock.matches || contextWanted) return;
    try { if (localStorage.getItem(contextKey) !== null) return; } catch { return; }
    contextWanted = true;
    syncContext();
  }
  stage.addEventListener("click", event => {
    if (event.target.closest(".ws-subagent-card:not([open]) > summary")) revealEvidence();
  });
  const contextTrigger = button(ph("sidebar-simple"), () => {
    if (dock.matches) {
      contextWanted = !contextWanted;
      try { localStorage.setItem(contextKey, String(contextWanted)); } catch {}
      syncContext();
    } else {
      drawer.removeAttribute("data-swiped");
      if (!drawer.contains(inspector)) drawer.append(inspector);
      drawer.showModal();
      close.focus({ preventScroll: true });
    }
  }, "agents-mini-action agents-context-trigger");
  inspector.id = "agent-context";
  contextTrigger.setAttribute("aria-controls", inspector.id);
  const profileLink = link("Profile", "", "ac-tab agents-work-tab");
  profileLink.dataset.profileKey = "tab";
  const tools = el("div", "agents-context-tabs");
  tools.setAttribute("role", "tablist");
  tools.setAttribute("aria-label", "Shared tools");
  const top = el("div", "agents-work-header", tabs, tools, profileLink, contextTrigger);
  const center = el("div", "agents-center", top, stage);
  const layout = el("div", "agents-layout", center, inspector);
  const fleetStatus = el("span", "agents-usage", "Checking fleet");
  const footer = el("footer", "agents-statusbar", fleetStatus, el("span", "agents-host", "Local workspace"));
  const preview = el("dialog", "ac-dialog agents-source-dialog"); preview.setAttribute("aria-label", "Source details");
  let requestedFile = params.has("run") ? params.get("file") : null;
  let fleet, overview, selected, detail, run, stale = false, detailStale = false, runStale = false, currentContext = requestedFile ? "Files" : "Home";
  let contextRead, contextRequest;
  let connections, connectionError = false, connectionsRequest;
  let initialized = false, chiefMounted = false, refreshing = false, previewOrigin;
  const runId = params.get("run");
  let requestedSource = params.get("source");
  const groupOpen = new Map();
  const tabScroll = new Map();
  let activeWorkTab;
  let workerChats, workerChatsError = false, workerChat, chatPages;
  let jobActivity, jobTitle, jobPrompt, jobResult, jobFeedback, chips, profileControl, observation;

  function route(bot, options = {}) {
    const search = new URLSearchParams();
    search.set("bot", bot);
    if (status.value !== "all") search.set("status", status.value);
    if (options.run) search.set("run", options.run);
    if (options.chat) search.set("chat", options.chat);
    if (options.new) search.set("new", "1");
    if (options.auto && !options.new) search.set("auto", "1");
    if (!options.run && !options.chat && !options.new && !options.auto) search.set("view", "overview");
    return `/agents?${search}`;
  }
  const chief = () => selected?.id === "chief-of-staff" && !runId && conversationView;
  const activeWork = () => {
    const chatId = new URLSearchParams(location.search).get("chat");
    return runId ? { kind: "job", id: runId }
      : chatId ? { kind: "conversation", id: chatId } : null;
  };
  const workContext = () => ({
    agentId: selected?.id,
    work: new URLSearchParams(location.search).get("context") === "agent" ? null : activeWork(),
  });
  function contextUrl(context = workContext()) {
    const search = new URLSearchParams();
    if (context.work) search.set(context.work.kind, context.work.id);
    return `/api/agents/${encodeURIComponent(context.agentId)}/context?${search}`;
  }
  const contextSnapshot = () => contextRead?.url === contextUrl() ? contextRead : undefined;
  function renderScope() {
    const active = activeWork();
    const options = [new Option("All agent work", "agent")];
    if (active) options.push(new Option(active.kind === "job" ? "Selected job" : "Current conversation", "work"));
    refreshChildren(scope, options);
    scope.value = workContext().work ? "work" : "agent";
  }
  scope.addEventListener("change", () => {
    const url = new URL(location.href);
    if (scope.value === "agent") url.searchParams.set("context", "agent"); else url.searchParams.delete("context");
    history.replaceState(null, "", url);
    renderInspector();
    void refreshContext();
  });
  const jobs = agent => {
    const records = [...(overview?.recent ?? []), ...(overview?.scheduled ?? []), ...(overview?.active ?? []),
      ...(agent.id === selected?.id ? [...(detail?.jobs ?? []), ...(detail?.reviews ?? [])].map(job => ({ ...job, agentId: agent.id })) : [])];
    const map = new Map();
    for (const job of records.filter(job => job.agentId === agent.id)) {
      map.set(jobKey(job), { ...map.get(jobKey(job)), ...job });
    }
    return [...map.values()];
  };
  const isStale = agent => stale || overview?.stale || overview?.partialAgents?.includes(agent.id) || (agent.id === selected?.id && detailStale);
  const working = agent => jobs(agent).filter(job => stateOf(job, isStale(agent)) === "running").length;
  function agentLabel(agent) {
    if (isStale(agent) || agent.state === "unavailable") return "Status unavailable";
    const active = working(agent);
    if (active) return `${active} working`;
    const waiting = jobs(agent).filter(job => stateOf(job, false) === "waiting").length;
    if (waiting) return `${waiting} waiting`;
    return agentStatus(agent).textContent;
  }
  const avatar = agent => agentAvatar(agent, agent.id === "chief-of-staff" ? overview?.profile?.avatar : agent.avatar);
  const identityAvatar = agent => el("span", "agents-avatar-wrap", avatar(agent),
    working(agent) ? el("span", "agents-avatar-badge", mark("running")) : null);
  const jobHref = job => job.state === "needs_review" ? jobPath(job.agentId || selected.id, job.id)
    : job.conversationId && job.evidenceAvailability?.activity === "not-applicable"
      ? route(job.agentId || selected.id, { chat: job.conversationId }) : route(job.agentId || selected.id, { run: job.id });
  const chatsFor = agent => agent.id === "chief-of-staff" ? overview : agent.id === selected?.id ? workerChats : undefined;
  const jobMeta = job => durationLabel(job.startedAt, job.finishedAt ?? job.lastObservedAt) || (job.dueAt ? new Date(job.dueAt).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "");
  function jobRow(job, nested = false) {
    const snapshot = contextSnapshot();
    const state = nested ? stateOf(job, isStale({ id: job.agentId || selected.id }))
      : stateOf(job, snapshot?.error, snapshot?.data?.pauseReason);
    const attempt = job.attempts?.at(-1);
    const row = key(link("", jobHref(job), nested ? "agents-child" : "agents-task-row"), `job-${job.agentId}-${job.id}`);
    const label = job.ownerResolved ? "Resolved by owner" : stateLabels[state];
    const timing = jobMeta(job);
    const metadata = nested ? meta(timing) : el("span", "agents-task-metadata", meta(label), timing ? meta(timing) : null);
    row.append(...[mark(state, label), runnerMark(attempt?.runner ?? attempt?.provider ?? job.runner), el("span", "agents-truncate", title(job)), metadata].filter(Boolean));
    if (job.id === runId) row.setAttribute("aria-current", "location");
    const timestamp = ["done", "failed"].includes(state) ? job.finishedAt : ["running", "waiting", "unavailable"].includes(state) ? job.lastObservedAt : job.dueAt;
    row.title = [title(job), label, timestamp != null ? localTime(new Date(timestamp)) : "",
      state === "blocked" ? snapshot.data.pauseReason : job.error || job.activity].filter(Boolean).join(" · ");
    return row;
  }
  function renderTree() {
    const sorted = [...(fleet?.agents ?? [])].sort((a, b) => Number(b.id === "chief-of-staff") - Number(a.id === "chief-of-staff")
      || (sort.value === "next" ? (Date.parse(a.nextJobAt) || Infinity) - (Date.parse(b.nextJobAt) || Infinity) : 0) || a.name.localeCompare(b.name));
    const q = query.value.trim().toLocaleLowerCase();
    const filtered = sorted.filter(agent => (status.value === "all" || (status.value === "attention" ? agent.attentionCount || agent.state === "unavailable" : agent.state === status.value)) && `${agent.name} ${agent.id}`.toLocaleLowerCase().includes(q));
    setNumber(matches, fleet ? filtered.length : null, { stale, unavailable: "—" });
    setNumber(total, fleet ? sorted.length : null, { stale, unavailable: "—" });
    const agentRows = filtered.map(agent => {
      const current = selected?.id === agent.id;
      const select = key(link("", route(agent.id), "agents-bot-row"), `bot-${agent.id}`);
      if (current) select.setAttribute("aria-current", "true");
      const live = working(agent);
      select.append(...[identityAvatar(agent), el("span", "agents-bot-copy", el("strong", "agents-truncate", agent.name), meta(agentLabel(agent))),
        live ? mark("running") : null, live ? meta(String(live)) : null].filter(Boolean));
      const pin = key(pinControl("agents", agent.id, agent.name), `pin-${agent.id}`);
      const children = current ? el("div", "agents-children",
        ...((chatsFor(agent)?.conversations ?? []).map(chat => {
          const item = key(link(el("span", "agents-truncate", ph("house"), chat.title), route(agent.id, { chat: chat.id }), "agents-child"), `chat-${chat.id}`);
          if (!runId && new URLSearchParams(location.search).get("chat") === chat.id) item.setAttribute("aria-current", "location");
          return item;
        })), ...jobs(agent).filter(job => !job.conversationId || job.id === runId).sort((a, b) => Number(b.state === "running") - Number(a.state === "running")).slice(0, 12).map(job => jobRow(job, true))) : null;
      return key(el("div", `agents-bot${agent.id === "chief-of-staff" ? "" : " agents-worker"}`, el("div", "agents-bot-line", select, pin), children), `bot-group-${agent.id}`);
    });
    refreshChildren(rows, filtered.length ? [
      ...agentRows.filter((_, index) => filtered[index].id === "chief-of-staff"),
      ...(filtered.some(agent => agent.id !== "chief-of-staff") ? [el("p", "agents-tree-role", sorted.some(agent => agent.id === "chief-of-staff") ? "Workers" : "Agents"),
        ...agentRows.filter((_, index) => filtered[index].id !== "chief-of-staff")] : []),
    ] : [empty(fleet && !stale ? sorted.length ? "No agents match those filters." : "No agents yet." : "Agent status unavailable.")]);
  }
  function tab(name, href, active, leading) {
    const item = key(link("", href, "ac-tab agents-work-tab"), `tab-${href}`);
    item.append(leading, el("span", "agents-truncate", name));
    item.setAttribute("role", "tab"); item.setAttribute("aria-selected", String(active)); item.setAttribute("aria-controls", stage.id); item.tabIndex = active ? 0 : -1;
    return item;
  }
  function renderTabs() {
    if (!selected) return;
    const query = new URLSearchParams(location.search);
    const chatId = query.get("chat");
    const chats = chatsFor(selected)?.conversations ?? [];
    profileLink.href = profileUrl(selected.id, !runId && conversationView);
    const list = [tab("Overview", route(selected.id), !runId && !conversationView, ph("house")),
      ...chats.slice(0, 5).map(chat => tab(chat.title, route(selected.id, { chat: chat.id }), !runId && chat.id === chatId, ph("chats"))),
      ...jobs(selected).filter(job => job.id === runId || (!job.conversationId && job.state === "running")).slice(0, 8).map(job => tab(title(job), jobHref(job), job.id === runId, mark(stateOf(job, isStale(selected)))))];
    if (runId && !list.some(item => item.getAttribute("aria-selected") === "true")) list.push(tab("Selected job", route(selected.id, { run: runId }), true, ph("list-checks")));
    if (chatId && !runId && !list.some(item => item.getAttribute("aria-selected") === "true")) list.push(tab("Selected chat", route(selected.id, { chat: chatId }), true, ph("chats")));
    if (conversationView && !chatId && !runId) list.push(tab("Conversation", route(selected.id, { new: query.get("new") === "1", auto: true }), true, ph("chats")));
    for (const [index, item] of list.entries()) item.id = `agents-work-tab-${index}`;
    refreshChildren(tabs, list);
    const active = tabs.querySelector('[aria-selected="true"]');
    stage.setAttribute("aria-labelledby", active?.id || list[0].id);
    if (active?.dataset.agentsKey !== activeWorkTab) {
      activeWorkTab = active?.dataset.agentsKey;
      if (active) {
        // Scroll the tab strip without changing the document's keyboard
        // navigation starting point on initial render.
        const strip = tabs.getBoundingClientRect();
        const item = active.getBoundingClientRect();
        if (item.left < strip.left) tabs.scrollLeft += item.left - strip.left;
        else if (item.right > strip.right) tabs.scrollLeft += item.right - strip.right;
      }
    }
  }
  bindTabKeys(tabs);

  function group(label, children, fallback) {
    const summary = key(el("summary", "", ph("caret-down"), label), `group-${label}`);
    const group = key(el("details", "agents-group", summary, ...(children.length ? children : [empty(fallback)])), label);
    group.open = groupOpen.get(label) ?? true;
    return group;
  }
  function openSource(source, origin) {
    previewOrigin = origin;
    const discovery = source.discoveries?.[0];
    const attempts = source.attempts ?? [];
    const lastVerified = attempts.findLast(attempt => attempt.status === "read");
    const lastRead = attempts.findLast(attempt => attempt.operation === "read");
    const verifiedUrl = lastVerified && safeSource({ url: lastVerified.accessedUrl })?.url;
    const external = link("Open website", verifiedUrl ?? source.url, "ac-button"); external.target = "_blank"; external.rel = "noopener noreferrer"; external.referrerPolicy = "no-referrer";
    const blocked = attempts.some(attempt => attempt.operation === "read" && attempt.status === "blocked");
    const linkAllowed = Boolean(lastVerified) || !blocked;
    preview.replaceChildren(el("header", "agents-drawer-head", el("strong", "", "Source details"), button("Close", () => preview.close(), "ac-button")),
      el("div", "agents-source-detail", el("h2", "", source.title || source.domain), meta(`${source.domain} · ${sourceStatus(source)}${(discovery ? contextSnapshot()?.error || contextSnapshot()?.data?.evidenceAvailability?.sources === "unavailable" : overview?.searchUnavailable || stale) ? " · Last confirmed" : ""}`),
        ...(discovery ? [
          ...source.discoveries.map(item => meta(`Brave Search · ${item.query} · ${localTime(item.at)} · ${source.agentId}`)),
          link("View originating job", route(source.agentId, { run: source.jobId }), "agents-task-row"),
          link("View conversation", route(source.agentId, { chat: source.conversationId }), "agents-task-row"),
        ] : [meta("Historical business discovery")]),
        meta(source.url), meta("Search excerpt"), el("p", "", source.snippet || "No excerpt recorded."),
        ...(verified(source) ? [] : [el("p", "agents-meta", "Search result only. No verified page read or use in this run is recorded.")]),
        ...attempts.map(attempt => el("section", "agents-research-row",
          el("strong", "", `${attempt.operation === "cite" ? "Reference" : "Page access"} · ${attemptLabel(attempt)}`),
          meta(`${localTime(attempt.finishedAt ?? attempt.at)} · ${attempt.detail}`),
          attempt.accessedUrl ? meta(`Accessed ${attempt.accessedUrl}`) : null,
          attempt.excerpt ? el("p", "", attempt.excerpt) : null,
          attempt.reference ? el("p", "", attempt.reference) : null,
          attempt.readId ? meta(`Agent reference to page read #${attempt.readId}; claim not independently verified.`) : null,
          attempt.status === "read" ? meta(`Page read #${attempt.id}`) : null)),
        lastVerified && lastRead?.status === "blocked" ? meta("Link from an earlier verified read. Latest access was blocked.") : null,
        linkAllowed ? external : empty("Website link unavailable after blocked access.")));
    preview.showModal();
  }
  const verified = source => source.attempts?.some(attempt => attempt.status === "read");
  const attemptLabel = attempt => ({
    pending: "Access outcome unconfirmed", read: "Verified read", cited: "Explicit reference",
    blocked: "Blocked · Access required", failed: "Failed · Source unavailable",
  })[attempt.status];
  function sourceStatus(source) {
    const attempts = source.attempts ?? [];
    const lastRead = attempts.filter(attempt => attempt.operation === "read").at(-1);
    const references = attempts.filter(attempt => attempt.status === "cited").length;
    return [verified(source) ? "Verified read" : "Discovered · Read unverified",
      lastRead && lastRead.status !== "read" ? attemptLabel(lastRead) : null,
      attempts.some(attempt => attempt.operation === "cite" && attempt.status === "blocked") ? "Reference blocked" : null,
      references ? `${references} ${references === 1 ? "reference" : "references"}` : null].filter(Boolean).join(" · ");
  }
  preview.addEventListener("close", () => {
    const origin = previewOrigin?.isConnected ? previewOrigin : [...root.querySelectorAll("[data-agents-key]")].find(node =>
      node.dataset.agentsKey === previewOrigin?.dataset.agentsKey && node.className === previewOrigin?.className);
    (origin || inspectorTabs.querySelector('[aria-selected="true"]'))?.focus({ preventScroll: true });
  });
  function sourceButton(source, chip = false) {
    const node = key(el("button", chip ? "ac-chip" : "ac-source", ph("globe"),
      chip ? el("span", "ac-chip__label", source.title || source.domain) : el("span", "", el("span", "ac-source__title", source.title || source.domain),
        el("span", "ac-source__meta", `${source.domain} · ${sourceStatus(source)}`))), `source-${source.identity}`);
    node.type = "button"; node.dataset.agentsAction = "source"; node.dataset.sourceId = source.identity;
    return node;
  }
  const research = () => contextSnapshot()?.data?.research ?? [];
  const researchSources = () => (contextSnapshot()?.data?.sourceEvidence?.sources ?? [])
    .map(source => safeSource({ ...source, identity: source.sourceId })).filter(Boolean);
  const businessSources = () => selected?.id === "chief-of-staff" && !workContext().work
    ? (overview?.sources ?? []).map(source => safeSource({ ...source, identity: `sales-${source.url}` })).filter(Boolean) : [];
  const sources = () => [...researchSources(), ...businessSources()];
  root.addEventListener("archipelago-source-reference", event => {
    const recorded = safeSource({ ...event.detail, identity: event.detail.sourceId });
    if (recorded?.agentId === selected?.id) openSource(sources().find(source => source.identity === recorded.identity) ?? recorded, event.target);
  });
  function researchRow(search) {
    const status = { reserved: "Reserved · Outcome unconfirmed", succeeded: "Completed", blocked: "Blocked", failed: "Failed" }[search.status];
    return key(el("div", "agents-research-row",
      el("strong", "", search.query ?? "Invalid search query"),
      meta(`${status} · ${localTime(search.at)} · ${search.agentId}`),
      meta(search.detail),
      link("View originating job", route(search.agentId, { run: search.jobId }), "agents-task-row")), `research-search-${search.id}`);
  }
  function mailRow(operation) {
    const status = { pending: "Outcome unconfirmed", succeeded: "Completed", blocked: "Blocked", failed: "Failed" }[operation.status];
    const draft = operation.draft;
    return key(el("div", "agents-research-row",
      el("strong", "", operation.label),
      meta(`${status} · ${localTime(operation.at)} · ${operation.agentId}`),
      ...(operation.mailbox ? [meta(operation.mailbox)] : []),
      ...(operation.query ? [meta(operation.query)] : []),
      ...(operation.threadId ? [meta(`Thread ${operation.threadId}`)] : []),
      meta(operation.detail),
      ...(operation.references.length ? [meta(`References: ${operation.references.join(", ")}`)] : []),
      ...(draft ? [el("strong", "", draft.subject), meta(`To: ${draft.to}`),
        expandable("View local draft", el("div", "agents-mail-draft-body", draft.body))] : []),
      link("View originating job", route(operation.agentId, { run: operation.jobId }), "agents-task-row")), `gmail-operation-${operation.id}`);
  }
  function results() {
    const entry = contextSnapshot()?.data?.results;
    if (!entry) return [];
    return [...entry.jobs.map(job => key(link(el("span", "", title(job)), jobPath(selected.id, job.id), "agents-task-row"), `result-${job.id}`)),
      ...(entry.count > entry.jobs.length ? [link("More results in agent job history", `/jobs?agent=${encodeURIComponent(selected.id)}&group=finished`, "agents-task-row")] : [])];
  }
  function reviewRows(work, data) {
    const rows = (data?.decisions ?? [])
      .map(item => {
        const row = key(link("", item.href, "agents-task-row"), `decision-${item.kind}-${item.id}`);
        row.append(mark("attention"), el("span", "agents-truncate", item.title),
          meta(data.decisionUnavailable.includes(item.kind) ? `${item.action} · Last confirmed` : item.action));
        return row;
      });
    const charges = data?.chargeReviewCount ?? 0;
    if (charges) rows.push(key(link(el("span", "", mark("attention"), `Review ${charges} model ${charges === 1 ? "charge" : "charges"}`,
      data.staleEvidence?.includes("chargeReviews") ? meta("Last confirmed") : null),
      `${agentPath(selected.id)}?tab=jobs#reviews`, "agents-task-row"), "charge-review"));
    if (!work && detail?.missingPrimaryKey) rows.push(key(link("Configure inference connection",
      `${agentPath(selected.id)}?tab=settings`, "agents-task-row"), "missing-key"));
    return rows;
  }
  function chatAction(label, action) {
    const node = key(el("button", "ac-button", label), action);
    node.type = "button"; node.dataset.agentsAction = action;
    return node;
  }
  root.addEventListener("click", event => {
    const control = event.target.closest("[data-agents-action]");
    if (!control) return;
    switch (control.dataset.agentsAction) {
      case "source": {
        const source = sources().find(item => item.identity === control.dataset.sourceId);
        if (source) openSource(source, control);
        break;
      }
      case "all-chats": scope.value = "agent"; scope.dispatchEvent(new Event("change")); break;
      case "older-chats-true": void chatPages.load(true); break;
      case "older-chats-false": void chatPages.load(false); break;
    }
  });
  function renderInspector() {
    if (!selected) return;
    const next = renderAgentInspector({
      selected, renderScope, workContext, contextSnapshot, key, link, identityAvatar,
      runId, conversationView, el, agentLabel, meta, refreshChildren, identity, profileControl, empty, mark, title,
      route, stateLabels, group, jobRow, reviewRows, sourceButton, researchSources, verified,
      businessSources, overview, stale, attemptLabel, results, research, researchRow,
      mailRow, detail, providerLabel, chatsFor, renderInspector, activeWork, chatAction,
      files, chips, detailStale, chatPages, requestedFile, currentContext, inspectorBody, connections, connectionError, workerChats, workerChatsError,
    });
    chatPages = next.chatPages;
    requestedFile = next.requestedFile;
  }
  for (const [name, symbol] of contextTabs) {
    const item = button(el("span", "", ph(symbol), name), () => {
      if (tools.contains(item)) {
        contextWanted = true;
        syncContext();
        item.focus({ preventScroll: true });
      }
      for (const group of inspectorBody.querySelectorAll("details[data-agents-key]")) groupOpen.set(group.dataset.agentsKey, group.open);
      tabScroll.set(`${contextUrl()}#${currentContext}`, inspectorBody.scrollTop);
      if (currentContext === "Files" && name !== "Files") files.hide();
      currentContext = name;
      for (const tab of inspectorTabs.children) { const active = tab === item; tab.setAttribute("aria-selected", String(active)); tab.tabIndex = active ? 0 : -1; }
      inspectorBody.setAttribute("aria-labelledby", item.id);
      renderInspector(); inspectorBody.scrollTop = tabScroll.get(`${contextUrl()}#${currentContext}`) ?? 0;
      if (name === "Connectors") void refreshConnections();
    }, "ac-tab");
    item.id = `agents-context-${name.toLowerCase()}`; item.setAttribute("role", "tab"); item.setAttribute("aria-controls", inspectorBody.id); item.setAttribute("aria-selected", String(name === currentContext)); item.tabIndex = name === currentContext ? 0 : -1;
    inspectorTabs.append(item);
  }
  inspectorBody.setAttribute("aria-labelledby", `agents-context-${currentContext.toLowerCase()}`); bindTabKeys(inspectorTabs, true);
  drawer.addEventListener("close", () => {
    if (!drawer.open && contextTrigger.getClientRects().length) contextTrigger.focus({ preventScroll: true });
  });
  function syncContext() {
    const chat = !runId && conversationView;
    const expanded = dock.matches && (!chat || contextWanted);
    // Keep the same Connectors tab reachable from the compact agent header.
    const shortcut = dock.matches && !expanded && !params.has("chat") && params.has("bot");
    const connectors = layout.querySelector("#agents-context-connectors") ?? inspector.querySelector("#agents-context-connectors");
    tools.hidden = !shortcut;
    if (shortcut && !tools.contains(connectors)) {
      tools.append(connectors);
      connectors.tabIndex = 0;
      connectors.setAttribute("aria-selected", "false");
    } else if (!shortcut && tools.contains(connectors)) {
      inspectorTabs.insertBefore(connectors, inspectorTabs.querySelector("#agents-context-chats"));
      connectors.tabIndex = currentContext === "Connectors" ? 0 : -1;
      connectors.setAttribute("aria-selected", String(currentContext === "Connectors"));
    }
    layout.classList.toggle("agents-chat", chat);
    layout.classList.toggle("context-collapsed", dock.matches && !expanded);
    contextTrigger.title = expanded ? "Hide agent context" : "Open agent context";
    contextTrigger.setAttribute("aria-label", contextTrigger.title);
    if (dock.matches) {
      contextTrigger.removeAttribute("aria-haspopup");
      contextTrigger.setAttribute("aria-expanded", String(expanded));
      if (drawer.open) drawer.close();
      if (drawer.contains(inspector)) layout.append(inspector);
    } else {
      contextTrigger.setAttribute("aria-haspopup", "dialog");
      contextTrigger.removeAttribute("aria-expanded");
      if (inspector.contains(document.activeElement) && !drawer.open) contextTrigger.focus();
    }
  }
  dock.addEventListener("change", syncContext);
  function renderObservation() {
    renderAgentObservation({
      observation, contextSnapshot, fleet, empty, key, link, route, identityAvatar, el, meta,
      agentLabel, selected, stale, detail, detailStale, title, jobHref, mark, stateOf,
      stateLabels, jobTime, jobRow, reviewRows, overview, isStale, refreshChildren,
    });
  }
  function mountStage() {
    if (chief()) {
      chiefMounted = true;
      stage.append(document.getElementById("agents-chief-template").content.cloneNode(true));
      chips = el("div", "agents-source-chips"); stage.querySelector("#chief-footer .chief-column").prepend(chips);
      stage.querySelector("#chief-footer .chief-column").append(el("div", "agents-composer-context", meta(`Local workspace · ${selected.name}`), meta(document.querySelector(".ws-mode-label") ? "Test fixture" : "Local")));
      const newChat = link(ph("plus"), route(selected.id, { new: true }), "agents-mini-action");
      newChat.setAttribute("aria-label", "New chat");
      top.insertBefore(newChat, contextTrigger);
      const chats = stage.querySelector("#chief-conversations-open");
      chats.setAttribute("aria-label", "Manage chats");
      chats.title = "Manage chats";
      top.insertBefore(chats, contextTrigger);
      profileControl = key(stage.querySelector("#chief-profile-open"), "chief-profile");
      profileControl.setAttribute("aria-label", "Edit Chief profile");
      profileControl.append(ph("sliders-horizontal"));
      identity.append(profileControl);
      top.insertBefore(stage.querySelector("#chief-conversation-menu"), contextTrigger);
      import("./workspace-chief.js").catch(() => stage.replaceChildren(empty("Conversation could not load."), link("Open Chief chat", "/chief")));
    } else if (!runId && conversationView) {
      const newChat = link(ph("plus"), route(selected.id, { new: true }), "agents-mini-action");
      newChat.setAttribute("aria-label", "New chat");
      top.insertBefore(newChat, contextTrigger);
      workerChat = mountWorkerChat(stage, selected, () => {
        render();
        void refreshContext();
        void refresh();
      });
    } else if (runId) {
      const scroll = el("div", "agents-run-scroll");
      jobTitle = el("h2", "", "Checking work…"); jobPrompt = el("div", "agents-job-prompt"); jobResult = { answer: el("div", "agents-job-answer ac-prose") };
      jobActivity = createRunActivity(`${selected.id}/${runId || "home"}`); jobFeedback = el("p", "agents-meta");
      scroll.append(jobTitle, jobPrompt, jobActivity.element, jobResult.answer, jobFeedback);
      stage.append(scroll);
    } else {
      observation = el("div", "agents-run-scroll agents-observation");
      observation.tabIndex = 0;
      observation.setAttribute("aria-label", "Fleet and agent activity");
      stage.append(observation);
    }
  }
  function renderRun() {
    if (chiefMounted || !jobTitle) return;
    const job = run;
    if (!job) {
      jobTitle.textContent = runId ? "Selected job unavailable" : "No jobs recorded";
      jobActivity.element.hidden = true;
      jobPrompt.textContent = "";
      renderConversationAnswer(jobResult, "", []);
      jobFeedback.textContent = "";
      return;
    }
    jobTitle.textContent = title(job);
    const prompt = job.prompt || job.title;
    if (jobPrompt.textContent !== prompt) jobPrompt.textContent = prompt;
    jobPrompt.hidden = prompt === title(job);
    const presentation = executionPresentation(job, { stale: runStale, paused: Boolean(contextSnapshot()?.data?.pauseReason) });
    jobActivity.element.hidden = false;
    jobActivity.update({ ...presentation,
      outputLink: { label: "View job record", href: jobPath(selected.id, job.id) } });
    renderConversationAnswer(jobResult, presentation.result.text, job.sources);
    jobFeedback.textContent = [job.ownerResolved ? "" : job.error, presentation.result.qualifier || (presentation.result.kind === "none" ? "No committed result yet." : ""),
      ...presentation.notices].filter(Boolean).join(" · ");
  }
  function render() {
    renderTree();
    if (stale) fleetStatus.textContent = "Fleet status unavailable";
    else fleetStatus.replaceChildren(metricText(fleet?.agents.length ?? 0, fleetStatus.querySelector(".ws-number") ?? undefined), " agents");
    if (!selected) return;
    renderTabs(); renderInspector(); renderRun(); renderObservation();
    const current = detailStale ? null : detail;
    if (workerChat) {
      const textModel = current && { provider: current.nextProvider, model: current.nextModel, unavailableReason: current.nextModelUnavailableReason };
      const workModel = current?.nextJob?.provider !== "chatgpt" && current?.nextJob
        ? { ...current.nextJob, unavailableReason: current.nextJob.unavailableReason || (!selected.canAuthorizeWork ? "Authorized work unavailable." : null) } : null;
      workerChat.setModels(modelCaption("Text reply", textModel), modelCaption("Authorized work", workModel), selected.canAuthorizeWork);
    }
  }
  function initialize() {
    syncContext();
    root.replaceChildren(el("h1", "visually-hidden", "Agents"), layout, footer, drawer, preview);
    root.setAttribute("aria-busy", "false");
    mountStage(); initialized = true;
    if (requestedFile && !matchMedia("(min-width: 1200px)").matches) contextTrigger.click();
  }
  async function refreshContext() {
    const url = contextUrl();
    if (contextRequest?.url === url) return contextRequest.promise;
    const request = { url };
    contextRequest = request;
    request.promise = (async () => {
      try {
        const data = await get(url);
        if (contextRequest === request && contextUrl() === url) {
          const prior = data.available ? contextSnapshot()?.data : undefined;
          data.decisions.push(...(prior?.decisions ?? []).filter(item => data.decisionUnavailable.includes(item.kind)));
          data.staleEvidence = [];
          for (const [category, field] of [["sources", "sourceEvidence"], ["research", "research"], ["mail", "mail"],
            ["files", "files"], ["delegatedOutputs", "delegatedOutputs"], ["schedules", "schedules"], ["chargeReviews", "chargeReviewCount"]]) {
            if (data.evidenceAvailability?.[category] !== "unavailable" || !prior?.[field]) continue;
            const records = prior[field];
            if (!(typeof records === "number" ? records > 0 : Array.isArray(records) ? records.length : records.sources?.length || records.unassociated?.length)) continue;
            data[field] = records;
            data.staleEvidence.push(category);
          }
          if (data.evidenceAvailability?.delegatedOutputs === "available") {
            const previous = new Map((prior?.delegatedOutputs ?? []).map(output => [output.delegationId, output]));
            data.delegatedOutputs = data.delegatedOutputs.map(output => retainDelegatedOutput(previous.get(output.delegationId), output));
          }
          contextRead = { url, data, error: false };
          if (initialEvidencePending && data.available) {
            initialEvidencePending = false;
            const linked = data.conversation?.id === params.get("chat");
            const evidence = data.files.length || data.mail.length || data.research.length || data.delegatedOutputs.length;
            const pageActivity = data.sourceEvidence?.sources.some(source => source.attempts?.length);
            if (linked && evidence && !pageActivity) revealEvidence();
          }
        }
      } catch (error) {
        if (contextRequest === request && contextUrl() === url) {
          const prior = [401, 403, 404].includes(error.status) ? undefined : contextSnapshot()?.data;
          contextRead = { url, data: prior, error: true };
        }
      } finally {
        if (contextRequest === request) {
          contextRequest = null;
          if (initialized && contextUrl() === url) renderInspector();
          if (initialized && requestedSource && contextUrl() === url && !contextSnapshot()?.error && contextSnapshot()?.data) {
            const source = researchSources().find(item => item.identity === requestedSource && item.jobId === runId);
            requestedSource = null;
            if (source) {
              inspectorTabs.querySelector("#agents-context-sources").click();
              const trigger = [...inspectorBody.querySelectorAll("[data-agents-key]")].find(node =>
                node.dataset.agentsKey === `source-${source.identity}` && node.getClientRects().length);
              openSource(source, trigger ?? contextTrigger);
            }
          }
        }
      }
    })();
    return request.promise;
  }
  async function refreshConnections() {
    if (!selected || connectionsRequest) return;
    connectionsRequest = get("/api/connectors");
    try {
      connections = await connectionsRequest;
      connectionError = false;
    } catch { connectionError = true; }
    finally {
      connectionsRequest = null;
      if (currentContext === "Connectors") renderInspector();
    }
  }
  let leaving = false;
  window.addEventListener("beforeunload", () => { leaving = true; });
  window.addEventListener("pagehide", () => { leaving = true; });
  window.addEventListener("pageshow", event => {
    if (event.persisted) { leaving = false; void refresh(); }
  });
  async function refresh() {
    if (refreshing || document.hidden || leaving) return;
    refreshing = true;
    try {
      const next = await Promise.allSettled([get("/api/agents"), currentChiefOverview()]);
      if (leaving) return;
      stale = next[0].status === "rejected";
      if (next[0].status === "fulfilled") fleet = next[0].value;

      if (!fleet) { root.querySelector(".agents-loading")?.replaceChildren("Agent status unavailable. Retrying…"); return; }
      if (!fleet.agents.length) {
        fleetStatus.textContent = stale ? "Fleet status unavailable" : "0 agents";
        if (!initialized) {
          const body = next[0].status === "fulfilled" ? agentSetupEmpty({ centered: true })
            : el("p", "agents-loading", "Agent status unavailable. Retrying…");
          root.replaceChildren(el("h1", "visually-hidden", "Agents"), body, footer);
          root.setAttribute("aria-busy", "false");
        }
        if (initialized && !stale) location.reload();
        renderTree(); return;
      }
      const nextSelected = fleet.agents.find(agent => agent.id === (selected?.id || params.get("bot"))) ?? fleet.agents.find(agent => agent.id === "chief-of-staff") ?? fleet.agents[0];
      if (initialized && nextSelected.id !== selected.id) { location.assign(route(nextSelected.id)); return; }
      if (!initialized && params.has("bot") && params.get("bot") !== nextSelected.id) { location.replace(route(nextSelected.id)); return; }
      selected = nextSelected;
      if (!initialized && !runId && !conversationView && hasPendingConversation(selected.id)) conversationView = true;
      const records = await Promise.allSettled([get(`/api/agents/${encodeURIComponent(selected.id)}`), runId ? get(`/api${jobPath(selected.id, runId)}`) : Promise.resolve(null), refreshContext(),
        selected.id === "chief-of-staff" ? Promise.resolve(null) : get(`/api/agents/${encodeURIComponent(selected.id)}/conversations`)]);
      if (leaving) return;
      detailStale = records[0].status === "rejected";
      if (!detailStale) detail = records[0].value;
      runStale = records[1].status === "rejected";
      if (!runStale) run = retainJobEvidence(run, records[1].value);
      else if (records[1].reason?.status === 404) run = undefined;
      workerChatsError = records[3].status === "rejected";
      if (!workerChatsError) workerChats = records[3].value;
      if (!initialized) initialize();
      render();
      if (workerChat) await workerChat.refresh(workerChats, workerChatsError);
      if (!leaving && currentContext === "Connectors") void refreshConnections();
    } finally { refreshing = false; }
  }
  for (const control of [query, status, sort]) control.addEventListener(control === query ? "input" : "change", () => {
    const url = new URL(location.href); if (status.value === "all") url.searchParams.delete("status"); else url.searchParams.set("status", status.value);
    history.replaceState(null, "", url); render();
  });
  document.addEventListener("sidebar-records-changed", renderTree);
  document.addEventListener("chief-chat-selected", render);
  observeChiefOverview(data => {
    overview = data;
    if (!initialized) return;
    render();
    if (!contextSnapshot()) void refreshContext();
  }, data => data?.stale ? 5000 : data?.active.length ? 2500 : 10000);
  document.addEventListener("chief-changed", () => { if (chiefMounted) void refreshContext(); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void refresh(); });
  await refresh();
  setInterval(refresh, 2500);
}
