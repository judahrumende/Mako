import { metricText } from "./workspace-dom.js";
import { currentChiefOverview, observeChiefOverview } from "./workspace-activity.js";
import { setNumber } from "./workspace-numbers.js";
import { horizon, businessName } from "./coast.js";
import { aud, workspaceIcon, agentAvatar, agentPath, agentSetupEmpty, agentStatus, button, el, fileWorkPath, get, jobEvidenceNotices, jobPath, jobTime, link, localTime, recordedTime, retainDelegatedOutput, retainJobEvidence } from "./workspace-ui.js";
import { action, card, expandable, segments, searchField, icon as ph, meta, status as evidenceStatus } from "./workspace-library.js";
import { dispatchLabel } from "./workspace-agent-cards.js";
import { createRunActivity, executionPresentation, durationLabel, providerLabel, runnerMark } from "./workspace-run-activity.js";
import { renderConversationAnswer } from "./job-export.js";
import { braveConnectionDetails, braveConnectionPath, gmailConnectionDetails, gmailConnectionPath } from "./workspace-connectors.js";
import { createFileExplorer } from "./workspace-files.js";
import { mountWorkerChat } from "./workspace-worker-chat.js";
import { createChatPages } from "./workspace-chat-pages.js";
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
      active?.scrollIntoView({ block: "nearest", inline: "nearest" });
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
    renderScope();
    const { work } = workContext();
    const snapshot = contextSnapshot();
    const data = snapshot?.data;
    const unavailable = snapshot?.error || data?.available === false;
    const evidenceUnavailable = category => unavailable || data?.evidenceAvailability?.[category] === "unavailable";
    const evidenceNotices = category => jobEvidenceNotices(data ?? {}, [category]);
    const notApplicable = category => data?.evidenceAvailability?.[category] === "not-applicable";
    const profile = key(link(identityAvatar(selected), profileUrl(selected.id, !runId && conversationView), "agents-profile-link"), "agent-profile");
    profile.dataset.profileKey = "inspector";
    profile.append(el("span", "agents-bot-copy", el("strong", "agents-truncate", selected.name), meta(agentLabel(selected))));
    profile.title = "View profile";
    refreshChildren(identity, [
      profile,
      profileControl,
      key(link(ph("gear"), agentPath(selected.id), "agents-mini-action"), "agent-settings"),
    ].filter(Boolean));
    identity.querySelector('[data-agents-key="agent-settings"]').setAttribute("aria-label", "Agent details");
    const detailLink = (label, suffix) => key(link(label, `${agentPath(selected.id)}${suffix}`, "agents-task-row"), suffix);
    const fallback = unavailable ? "Status unavailable." : !data ? "Checking work context…" : "Nothing recorded.";
    const attentionPartial = data?.decisionUnavailable.length || (!work && (detailStale || !detail));
    const pending = (data?.pendingMessages ?? []).map(message => {
      const state = message.dispatchError ? "attention" : data.pauseReason ? "blocked" : "queued";
      const row = key(link(el("span", "", mark(state),
        el("span", "agents-truncate", title(message)), meta(stateLabels[state])),
        route(selected.id, { chat: message.conversationId }), "agents-task-row"), `message-${message.id}`);
      row.title = message.dispatchError || data.pauseReason || "Message accepted; no job recorded yet.";
      return { failed: Boolean(message.dispatchError), node: row };
    });
    const jobGroup = (name, extra = []) => {
      const entry = data?.groups.find(group => group.name === name);
      const group = { review: "review", active: "active", planned: "all", closed: "finished" }[name];
      return [...(entry?.jobs.map(job => jobRow(job)) ?? []), ...extra,
        ...(entry?.count > entry?.jobs.length ? [key(link(`View agent job history · ${entry.count - entry.jobs.length} more ${work ? "in this context" : "jobs"}`,
          `/jobs?agent=${encodeURIComponent(selected.id)}&group=${group}`, "agents-task-row"), `more-${name}`)] : [])];
    };
    const workGroup = (label, rows) => rows.length || unavailable || !data ? group(label, rows, fallback) : null;
    let content;
    switch (currentContext) {
      case "Sources": content = [
        ...evidenceNotices("sources").map(empty),
        group("Discovered", [
          ...researchSources().filter(source => !verified(source)).map(source => sourceButton(source)),
        ], evidenceUnavailable("sources") || !data
          ? "Source status unavailable." : notApplicable("sources") ? "Source evidence does not apply to this work."
            : researchSources().length ? "All recorded sources have been read." : work ? "No sources linked to this work." : "No sources recorded."),
        ...(!work && selected.id === "chief-of-staff" ? [group("Historical business discovery", businessSources().map(source => sourceButton(source)),
          overview?.searchUnavailable || stale ? "Business discovery status unavailable." : "No business discovery results recorded.")] : []),
        ...(work && selected.id === "chief-of-staff" ? [empty("For earlier discoveries without linked work, select All agent work.")] : []),
        group("Verified reads", researchSources().filter(verified).map(source => sourceButton(source)),
          evidenceUnavailable("sources") || !data ? "Source status unavailable." : notApplicable("sources") ? "Page reads do not apply to this work." : "No verified page reads recorded."),
        ...(data?.sourceEvidence?.unassociated.length ? [group("Unassociated access attempts", data.sourceEvidence.unassociated.map(attempt =>
          key(el("div", "agents-research-row", meta(attemptLabel(attempt)), meta(attempt.detail),
            link("View originating job", route(attempt.agentId, { run: attempt.jobId }), "agents-task-row")), `source-attempt-${attempt.id}`)), "")] : []),
        ...evidenceNotices("files").map(empty),
        group("File inputs read", (data?.files ?? []).filter(file => file.operation === "read_file").map(file =>
          key(link(el("div", "agents-bot-copy", el("strong", "agents-file-path", file.path),
            meta(`Read in recorded job · ${localTime(file.at)} · Current contents checked on open`)),
          fileWorkPath(file), "agents-task-row"), `input-${file.jobId}-${file.path}`)),
        evidenceUnavailable("files") || !data ? "File input records unavailable." : notApplicable("files") ? "File evidence does not apply to this work." : "No file reads recorded in this context."),
        group("Generated results", results(), unavailable || !data ? fallback : "No generated results recorded."),
      ]; break;
      case "Connectors": {
        content = [...evidenceNotices("research").map(empty), group("Ordinary research usage", research().map(researchRow),
          evidenceUnavailable("research") || !data ? "Research usage unavailable." : notApplicable("research") ? "Research does not apply to this work." : "No research requests recorded in this context."),
          ...evidenceNotices("mail").map(empty),
          group("Gmail usage", (data?.mail ?? []).map(mailRow),
            evidenceUnavailable("mail") || !data ? "Mail usage unavailable." : notApplicable("mail") ? "Gmail does not apply to this work." : "No Gmail work recorded in this context."),
          empty("Fleet-wide connection settings."),
          ...(detail?.credentials ?? []).map(item => el("div", "agents-task-row",
          ph("plug"), providerLabel(item.provider), meta(item.configured ? "Configured" : "Not configured")))];
        if (connections) {
          content.push(key(el("div", "ws-stack-small", ...braveConnectionDetails(connections.brave, connectionError),
            link("Manage shared Brave Search", braveConnectionPath, "agents-task-row")), "brave-connection"));
          content.push(key(el("div", "ws-stack-small", ...gmailConnectionDetails(connections.gmail, connectionError),
            link("Manage shared Gmail", gmailConnectionPath, "agents-task-row")), "gmail-connection"));
          if (selected.id === "chief-of-staff") {
            content.push(link(el("span", "agents-truncate", ph("plug"), " Business tools"),
              "/jobs/sales#sales-connections", "agents-task-row"));
            content.at(-1).append(meta(connections.business.configured ? "Configured" : "Not configured"));
          }
        } else content.push(empty(connectionError ? "Shared connection status unavailable." : "Checking shared connections…"),
          link("Manage shared Brave Search", braveConnectionPath, "agents-task-row"),
          link("Manage shared Gmail", gmailConnectionPath, "agents-task-row"));
        if (connectionError && connections) content.push(empty("Last confirmed connection records. Current status unavailable."));
        content.push(detailLink("Manage inference connections", "?tab=settings"));
        if (!detail || detailStale) content.push(empty(detail ? "Last confirmed inference connection records. Current status unconfirmed." : "Inference connection status unavailable."));
        break;
      }
      case "Chats": {
        const records = chatsFor(selected);
        const chatUnavailable = selected.id === "chief-of-staff" ? !overview || overview.stale || overview.conversationsUnavailable : !workerChats || workerChatsError;
        if (!chatPages) chatPages = createChatPages(
          selected.id === "chief-of-staff" ? "/api/chief/conversations" : `/api/agents/${encodeURIComponent(selected.id)}/conversations`, renderInspector);
        if (!chatUnavailable) chatPages.update(records);
        const allChats = [...chatPages.page(false).rows, ...chatPages.page(true).rows];
        const chats = work ? (data?.conversation ? [allChats.find(chat => chat.id === data.conversation.id) ?? data.conversation] : []) : allChats;
        content = [
          ...chats.map(chat => {
            const row = key(link(el("div", "agents-bot-copy", el("strong", "agents-truncate", chat.title),
              meta(`${chat.origin === "owner" ? "Owner" : chat.origin === "delegation" ? "Chief of Staff" : "Origin unavailable"} · ${localTime(chat.updatedAt)}${chat.archived ? " · Archived" : ""}`)),
              route(selected.id, { chat: chat.id }), "agents-task-row agents-chat-row"), `chat-${chat.id}`);
            if (activeWork()?.kind === "conversation" && activeWork().id === chat.id) row.setAttribute("aria-current", "location");
            return row;
          }),
          ...(chats.length ? [] : [empty(chatUnavailable || unavailable || (work && !data) ? "Chat status unavailable." : work ? "No conversation linked to this work." : "No conversations yet.")]),
          ...(chats.length && chatUnavailable ? [empty("Last confirmed conversations. Current status unconfirmed.")] : []),
          ...(work ? [chatAction("View all chats", "all-chats")] : [false, true].flatMap(archived => {
            const page = chatPages.page(archived);
            const more = chatAction(page.loading ? "Loading older chats…" : archived ? "Load older archived chats" : "Load older chats", `older-chats-${archived}`);
            more.disabled = page.loading;
            return [page.error ? empty(page.error) : null, page.next ? more : null].filter(Boolean);
          })),
        ];
        break;
      }
      case "Files": {
        const pendingOutput = data?.groups.some(item => ["active", "planned"].includes(item.name) && item.count > 0)
          || data?.pendingMessages.some(item => !item.dispatchError);
        const linkedFile = requestedFile && work?.kind === "job" && data && !unavailable;
        const exactFile = linkedFile && data.files?.some(file => file.path === requestedFile && file.jobId === work.id && ["write_file", "read_file"].includes(file.operation));
        const fileRecords = data?.files;
        files.update(selected.id, work, evidenceUnavailable("files") && !fileRecords?.length ? undefined : fileRecords,
          work ? evidenceUnavailable("files") && !fileRecords?.length ? "File provenance unavailable for selected work."
          : !data ? "Checking file provenance…"
          : fileRecords?.length ? null
          : notApplicable("files") ? "File provenance does not apply to this work."
          : pendingOutput ? "Work is pending. No linked file output has been recorded."
          : "No file provenance was recorded for this work." : null, exactFile ? requestedFile : null);
        content = [
          ...evidenceNotices("files").map(empty),
          ...(linkedFile && !exactFile ? [empty("File reference unavailable for this job.")] : []),
          files.element,
          ...(selected.id === "chief-of-staff" ? [...evidenceNotices("delegatedOutputs").map(empty), group("Delegated Worker outputs", (data?.delegatedOutputs ?? []).map(output =>
            key(el("div", "agents-research-row",
              el("strong", "", output.workerName),
              ...(output.files.length ? [meta(output.status === "unavailable" || data.staleEvidence?.includes("delegatedOutputs")
                ? "Last confirmed writes · Current references unavailable" : "Recorded writes · Contents verified when opened"),
                ...output.files.map(file => el("div", "agents-file-path", link(file.path, fileWorkPath(file))))] :
                [empty(output.status === "unavailable" ? "Output references unavailable."
                  : output.status === "restricted" ? "Output references are not authorized." : "No output file recorded.")]),
              output.workerConversationId ? link("View Worker conversation", route(output.workerId, { chat: output.workerConversationId }), "ws-link") : null),
            `delegated-files-${output.delegationId}`)),
          evidenceUnavailable("delegatedOutputs") || !data ? "Delegated output references unavailable." :
            notApplicable("delegatedOutputs") ? "Delegated output evidence does not apply to this work." : "No delegated output references recorded.")] : []),
          group("Recorded results (not files)", results(), unavailable || !data ? fallback : "No generated results recorded.")];
        if (exactFile) requestedFile = null;
        break;
      }
      default: {
        const activity = [workGroup("Needs you", jobGroup("review", [
          ...pending.filter(item => item.failed).map(item => item.node), ...reviewRows(work, data),
          ...(attentionPartial ? [empty("Some decision records unavailable.")] : []), ...evidenceNotices("chargeReviews").map(empty),
          ...(notApplicable("chargeReviews") ? [empty("No model charge reviews available for this work.")] : []),
        ])),
        workGroup("In progress", jobGroup("active")),
        workGroup("Planned", jobGroup("planned", pending.filter(item => !item.failed).map(item => item.node))),
        workGroup("Closed", jobGroup("closed"))].filter(Boolean);
        content = [
        ...(activity.length ? activity : [empty("No activity yet.")]),
        ...evidenceNotices("schedules").map(empty),
        group("Automations", (data?.schedules ?? []).map(item => {
          const row = key(el("div", "agents-task-row", el("span", "agents-truncate", title(item))), `schedule-${item.id}`);
          row.prepend(ph("calendar-dots"));
          row.append(meta(`${item.enabled ? data.pauseReason ? "Dispatch paused" : `Due ${new Date(item.nextDueAt).toLocaleDateString()}` : "Paused"}${data.staleEvidence?.includes("schedules") ? " · Last confirmed" : ""}`));
          row.title = `${item.id} · ${item.enabled ? `Next due ${localTime(item.nextDueAt)}${data.pauseReason ? ` · ${data.pauseReason}` : ""}` : "Schedule paused"}`;
          return row;
        }), evidenceUnavailable("schedules") || !data ? "Schedule records unavailable." : notApplicable("schedules") ? "Schedules do not apply to this work." :
          work ? "No recurring jobs linked to this work." : "No recurring jobs scheduled.")]; break;
      }
    }
    refreshChildren(inspectorBody, [
      snapshot?.error ? empty(`Current status unconfirmed.${data ? ` Last checked ${localTime(data.checkedAt)}.` : ""}`) : null,
      data?.available === false ? empty("Selected work is unavailable.") : null,
      !data && !snapshot?.error ? empty("Checking work context…") : null,
      data?.historicalPartial ? empty("Some historical completion times were not recorded.") : null,
      ...content,
    ].filter(Boolean));
    if (chips) refreshChildren(chips, !activeWork() && businessSources().length ? [meta("Historical business discovery · Read unverified"), ...businessSources().slice(0, 3).map(source => sourceButton(source, true))] : []);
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
    if (!observation) return;
    const snapshot = contextSnapshot();
    const data = snapshot?.data;
    const current = data?.available !== false ? data : null;
    const counts = Object.fromEntries((current?.groups ?? []).map(item => [item.name, item]));
    const chiefAgent = fleet.agents.find(agent => agent.id === "chief-of-staff");
    const workers = fleet.agents.filter(agent => agent.id !== "chief-of-staff");
    const member = (agent, role) => {
      const item = key(link("", route(agent.id), "agents-observation-member"), `member-${agent.id}`);
      item.append(identityAvatar(agent), el("span", "agents-bot-copy", el("strong", "", agent.name),
        meta(`${role} · ${agentLabel(agent)}`)));
      if (agent.id === selected.id) item.setAttribute("aria-current", "true");
      return item;
    };
    const scope = selected.taskSummary;
    const earnings = stale ? "Receipt status unconfirmed" : {
      earning: "Confirmed receipts recorded",
      "not-earning": "No confirmed receipts",
      unavailable: "Receipt status unavailable",
    }[selected.earnings] ?? "Receipt status unavailable";
    const number = value => Number.isFinite(value) ? value.toLocaleString() : "Unavailable";
    const charges = detail && !detailStale && detail.providers.every(provider => Number.isFinite(provider.costNanos))
      && !detail.unresolvedUsage ? new Intl.NumberFormat(undefined, {
        style: "currency", currency: "USD", currencyDisplay: "code", maximumFractionDigits: 6,
      }).format(detail.providers.reduce((sum, provider) => sum + provider.costNanos, 0) / 1e9) : "Unconfirmed";
    const metric = (label, value) => el("div", "agents-metric", el("dt", "", label),
      el("dd", "", metricText(value)));
    const currentRecords = [
      ...(counts.active?.jobs ?? []),
      ...(counts.planned?.jobs ?? []).filter(job => new Date(job.dueAt).getTime() <= Date.now()),
    ];
    const pending = failed => (current?.pendingMessages ?? []).filter(message => Boolean(message.dispatchError) === failed).map(message =>
      key(link(el("span", "", failed ? "Needs review · " : "Queued · ", title(message)), route(selected.id, { chat: message.conversationId }),
        "agents-task-row"), `message-${message.id}`));
    const rows = (records, fallback) => records.length ? el("div", "agents-observation-rows", ...records) : empty(fallback);
    const block = (label, content, action) => key(el("section", "agents-observation-card cloud-glass",
      el("div", "agents-observation-heading", el("h3", "", label), action), content), label);
    const lastConfirmed = snapshot?.error || isStale(selected) || selected.state === "unavailable";
    const unavailable = !current || current.available === false || snapshot?.error;
    const noRecords = unavailable ? "Activity records unavailable." : "No work recorded in this group.";
    const activity = job => {
      const state = stateOf(job, unavailable, current?.pauseReason);
      const phase = state === "running" || state === "waiting" ? job.activity : null;
      const row = key(link(el("span", "agents-bot-copy", el("strong", "", title(job)),
        meta([stateLabels[state], phase, jobTime(job)].filter(Boolean).join(" · "))), jobHref(job),
        "agents-task-row"), `job-${job.id}`);
      row.prepend(mark(state));
      return row;
    };
    const review = [...(counts.review?.jobs ?? []).map(job => jobRow(job)), ...pending(true), ...reviewRows(null, current)];
    const results = (counts.closed?.jobs ?? []).slice(0, 6).map(job =>
      key(link(el("span", "agents-bot-copy", el("strong", "", title(job)),
        meta(`${stateLabels[stateOf(job, snapshot?.error)]} · ${jobTime(job)}`)), jobHref(job),
        "agents-task-row"), `job-${job.id}`));
    const dispatcher = overview?.stale ? null : overview?.dispatcher?.agents.find(item => item.agentId === selected.id);
    refreshChildren(observation, [
      el("header", "agents-observation-header", el("h2", "", "Chief of Staff"), meta(businessName)),
      el("div", "agents-observation-team cloud-glass", chiefAgent ? el("div","coast-banner", horizon(),member(chiefAgent, "Chief of Staff")) : empty("No Chief of Staff recorded."),
        el("div", "agents-observation-workers", meta(chiefAgent ? "Workers" : "Agents"),
          ...(workers.length ? workers.map(agent => member(agent, chiefAgent ? "Worker" : "Agent")) : [empty("No Workers recorded.")]))),
      el("header", "agents-observation-header", link(el("div", "agents-observation-identity", identityAvatar(selected),
        el("div", "agents-bot-copy", el("h2", "", selected.name), meta(`${selected.id === "chief-of-staff" ? "Chief of Staff" : chiefAgent ? "Worker" : "Agent"} · ${agentLabel(selected)}`))), profileUrl(selected.id), "agents-profile-link"),
        link("Agent details", agentPath(selected.id), "ac-button")),
      lastConfirmed ? evidenceStatus(`Some information is unavailable.${snapshot?.data ? ` Last checked ${localTime(snapshot.data.checkedAt)}.` : ""}`, "waiting") : null,
      block("Business", el("div", "agents-observation-rows",
        el("p", "agents-observation-scope", scope ?? "Business scope unavailable."),
        meta(earnings),
        meta(dispatchLabel(dispatcher))), link("Money", `${agentPath(selected.id)}?tab=money`, "ws-link")),
      review.length ? key(card(el("h3", "", "Needs you"), rows(review, noRecords)), "Needs you") : null,
      block("Current activity", el("div", "agents-observation-rows",
        current?.pauseReason ? meta(current.pauseReason) : null,
        rows([...currentRecords.map(activity), ...pending(false)], unavailable ? "Current activity unavailable." : "No work running or due."),
        counts.active?.count > counts.active?.jobs.length ? link("Open active work records", `/jobs?agent=${encodeURIComponent(selected.id)}&group=active`) : null)),
      block("Performance", el("div", "agents-observation-rows",
        el("dl", "agents-metrics",
          metric("Recorded results", number(current?.results?.count)),
          metric("Closed jobs", number(counts.closed?.count)),
          metric("Provider calls this month", number(selected.state === "unavailable" ? null : selected.callsThisMonth)),
          metric("Tokens this month", number(selected.state === "unavailable" ? null : selected.monthTokens)),
          metric("Model charges this month", !detail || detailStale ? "Unavailable" : charges)),
        current?.historicalPartial ? meta("Some historical completion times were not recorded.") : null,
        detail?.unresolvedUsage > 0 ? meta("Some model charges remain unconfirmed.") : null)),
      block("Recent outcomes", rows(results, unavailable ? "Result history unavailable." : "No completed or failed jobs recorded."),
        counts.closed?.count > results.length ? link("More records", `${agentPath(selected.id)}?tab=jobs`, "ws-link") : null),
    ].filter(Boolean));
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

// BoardUI Badge and Chip adapted to the shared DOM library. © 2026 Mertcan Dundar Esmergul, MIT.
// https://github.com/BoardUI/boardui/blob/main/LICENSE
function fleetBadge(count) {
  return el("span", "fleet-badge", metricText(count.toLocaleString()));
}

function fleetChip(agent) {
  const chip = el("span", "fleet-chip", agentStatus(agent).textContent);
  chip.dataset.color = agent.state === "running" && agent.fresh === true ? "lime" :
    agent.needsKey || agent.attentionCount || agent.state === "unavailable" ? "yellow" : "neutral";
  return chip;
}

export function teamDirectory(roster, local) {
  const directory = el("section", "fleet-roster");
  const head = el("header", "fleet-roster-head", el("div", "", el("h2", "", businessName),
    local ? link(el("span", "", "Receipts · ", Number.isFinite(local.grossCents) ? metricText(aud(local.grossCents)) : "Unavailable"), "/finance") : null),
    link("Overview", "/agents"));
  directory.append(head);
  if (!roster?.agents.length) {
    directory.append(roster ? agentSetupEmpty() : empty("Agent status unavailable."));
    return directory;
  }
  const members = [...roster.agents].sort((a,b) =>
    Number(b.id === "chief-of-staff") - Number(a.id === "chief-of-staff") || a.name.localeCompare(b.name));
  const working = agent => agent.state === "running" && agent.fresh === true;
  const filters = {
    All: () => true,
    Working: working,
    "Needs attention": agent => agent.attentionCount > 0 || agent.needsKey ||
      agent.state === "unavailable" || (agent.state === "running" && !working(agent)),
  };
  const list = el("div", "fleet-list");
  const message = el("p", "ar-meta");
  message.role = "status";
  const search = searchField("Find an agent", "", "Search agents");
  search.querySelector("ui-field-label").classList.add("visually-hidden");
  const input = search.querySelector("input");
  let filter = "All";
  function update() {
    const query = input.value.trim().toLocaleLowerCase();
    let shown = 0;
    members.forEach((agent, i) => {
      const visible = filters[filter](agent) && (agent.name + " " + agent.id).toLocaleLowerCase().includes(query);
      list.children[i].hidden = !visible;
      if (visible) shown++;
    });
    message.hidden = shown > 0;
    message.textContent = shown ? "" : query ? "No matching agents." :
      filter === "Working" ? "No confirmed activity." : "No agents need attention.";
  }
  const options = segments("Filter agents", Object.keys(filters), filter, value => { filter = value; update(); });
  Object.values(filters).forEach((match,i) => options.children[i].append(fleetBadge(members.filter(match).length)));
  input.addEventListener("input", update);
  directory.append(el("div", "fleet-filters", options, search), list, message);
  const stat = (label,value) => el("div","",el("dt","",label),el("dd","",value));
  for (const agent of members) {
    const chief = agent.id === "chief-of-staff";
    const id = encodeURIComponent(agent.id);
    const summary = el("summary", "", agentAvatar(agent, chief ? local?.avatar ?? agent.avatar : agent.avatar),
      el("span", "fleet-copy", el("strong", "", agent.name), meta(chief ? "Chief of Staff" : "Worker")),
      fleetChip(agent), ph("caret-down"));
    const format = value => agent.state !== "unavailable" && Number.isFinite(value) ? value.toLocaleString() : "Unavailable";
    const detail = el("div", "fleet-info",
      agent.taskSummary ? el("p", "", agent.taskSummary) : null,
      el("dl", "",
        stat("Calls this month", metricText(format(agent.callsThisMonth))),
        stat("Tokens this month", metricText(format(agent.monthTokens))),
        stat("Next job", agent.state === "unavailable" ? "Unavailable" : recordedTime(agent.nextJobAt) || "None scheduled")),
      el("nav", "", link("Profile", profileUrl(agent.id)), link("Activity", "/agents?bot=" + id + "&view=overview"),
        link("Jobs", "/jobs?agent=" + id), link("Money", agentPath(agent.id) + "?tab=money")));
    detail.querySelector("nav").setAttribute("aria-label", agent.name);
    const chat = link(workspaceIcon("chief"), chief ? "/chief" : "/agents?bot=" + id, "fleet-chat");
    chat.setAttribute("aria-label", "Chat with " + agent.name);
    chat.title = "Chat with " + agent.name;
    list.append(el("article", "fleet-entry", el("details", "", summary, detail), chat));
  }
  update();
  return directory;
}
