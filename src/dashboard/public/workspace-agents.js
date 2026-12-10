import { agentAvatar, agentPath, agentSetupEmpty, agentStatus, button, el, get, jobPath, link, localTime, readAgentJobDraft, saveAgentJobDraft } from "./workspace-ui.js";
import { agentPinned, toggleAgentPin } from "./workspace-sidebar.js";
import { confirmedRunning } from "./workspace-activity.js";
import { createRunActivity, durationLabel, providerLabel, runnerMark } from "./workspace-run-activity.js";
import { renderJobDraft } from "./job-export.js";

const statuses = [["all", "All statuses"], ["running", "Running / unconfirmed"], ["queued", "Queued / scheduled"],
  ["idle", "Idle"], ["paused", "Paused"], ["attention", "Needs review"]];
const contextTabs = [["Home", "house"], ["Sources", "link-simple"], ["Connectors", "plug"], ["Chats", "chats"], ["Files", "files"]];
const title = job => (job.title || job.prompt || "Agent job").trim().split(/\r?\n/u)[0];
const meta = text => el("span", "agents-meta", text);
const empty = text => el("p", "agents-empty", text);
const ph = name => { const node = el("i", `ph ph-${name}`); node.setAttribute("aria-hidden", "true"); return node; };
const key = (node, value) => { node.dataset.agentsKey = value; return node; };
const jobKey = job => job.id;
const rendered = new WeakMap();
const nodeKey = node => node.nodeType === Node.ELEMENT_NODE ? node.dataset?.agentsKey : undefined;

function stateOf(job, stale) {
  if (job.state === "running") {
    const expired = job.lastObservedAt != null && Date.now() - new Date(job.lastObservedAt).getTime() >= 20_000;
    return stale || expired || !confirmedRunning(job) ? "unavailable" : job.activity === "Waiting for response" ? "waiting" : "running";
  }
  if (job.state === "queued" && new Date(job.dueAt).getTime() > Date.now()) return "planned";
  return { queued: "queued", succeeded: "done", failed: "failed", needs_review: "attention" }[job.state] ?? "unavailable";
}

function mark(state) {
  const symbols = { done: "check-circle", failed: "x-circle", waiting: "clock", unavailable: "clock" };
  const shapes = { running: "ac-spinner", attention: "attention-dot", queued: "ac-queued", planned: "ac-planned" };
  const node = el("span", "ac-status", symbols[state] ? ph(symbols[state]) : el("span", `ac-mark ${shapes[state] || "ac-queued"}`));
  node.dataset.state = state;
  node.setAttribute("role", "img");
  node.setAttribute("aria-label", ({ running: "Working", attention: "Needs you", done: "Completed", unavailable: "Status unavailable" })[state] ?? state);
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
    target?.focus({ preventScroll: true });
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
  const tree = document.getElementById("ws-agent-tree");
  const query = el("input"); query.type = "search"; query.placeholder = "Name or ID"; query.setAttribute("aria-label", "Search agents");
  const status = el("select", "", ...statuses.map(([value, label]) => new Option(label, value)));
  status.setAttribute("aria-label", "Agent status");
  status.value = statuses.some(([value]) => value === params.get("status")) ? params.get("status") : "all";
  const sort = el("select", "", new Option("Chief first", "chief"), new Option("Name", "name"), new Option("Next job", "next"));
  sort.setAttribute("aria-label", "Sort agents");
  const filterDetails = el("details", "agents-filter", el("summary", "", ph("sliders-horizontal"), "Filters"), el("div", "agents-filter-fields", query, status, sort));
  const rows = el("div", "agents-tree-rows");
  const count = el("span", "agents-meta"); count.setAttribute("role", "status");
  tree.append(el("div", "agents-tree-heading", el("span", "", ph("caret-down"), "Agents"), count, filterDetails,
    link(ph("plus"), "/agents/new", "agents-mini-action")), rows);
  tree.querySelector("a").setAttribute("aria-label", "Set up an agent");
  const tabs = el("nav", "agents-work-tabs"); tabs.setAttribute("role", "tablist"); tabs.setAttribute("aria-label", "Work tabs");
  const stage = el("section", "agents-stage"); stage.id = "agents-work-panel"; stage.setAttribute("role", "tabpanel");
  const inspectorTabs = el("div", "agents-context-tabs"); inspectorTabs.setAttribute("role", "tablist"); inspectorTabs.setAttribute("aria-label", "Agent context");
  const inspectorBody = el("div", "agents-context-body"); inspectorBody.id = "agents-context-panel"; inspectorBody.setAttribute("role", "tabpanel"); inspectorBody.tabIndex = 0;
  const identity = el("header", "agents-context-identity");
  const inspector = el("aside", "agents-inspector", inspectorTabs, identity, inspectorBody); inspector.setAttribute("aria-label", "Agent context");
  const close = button("Close context", () => drawer.close(), "ac-button");
  const drawer = el("dialog", "agents-context-drawer", el("header", "agents-drawer-head", el("strong", "", "Agent context"), close)); drawer.setAttribute("aria-label", "Agent context");
  const contextTrigger = button(ph("sidebar-simple"), () => { drawer.append(inspector); drawer.showModal(); close.focus(); }, "agents-mini-action agents-context-trigger");
  contextTrigger.setAttribute("aria-label", "Open agent context"); contextTrigger.setAttribute("aria-haspopup", "dialog");
  const top = el("div", "agents-work-header", tabs, contextTrigger);
  const center = el("div", "agents-center", top, stage);
  const layout = el("div", "agents-layout", center, inspector);
  const footer = el("footer", "agents-statusbar", ...["claude", "codex"].map(provider => {
    const label = el("span", "agents-usage", runnerMark(provider), el("span", "", "Usage unavailable"));
    label.title = `${providerLabel(provider)} quota is not reported by this host`;
    return label;
  }), el("span", "agents-host", "Local workspace · 1 host"));
  const preview = el("dialog", "ac-dialog agents-source-dialog"); preview.setAttribute("aria-label", "Source details");
  let fleet, overview, selected, detail, run, stale = false, detailStale = false, runStale = false, currentContext = "Home";
  let connections, connectionError = false, connectionRevision = 0;
  let initialized = false, chiefMounted = false, refreshing = false, lastChecked, previewOrigin;
  let runId = params.get("run");
  const groupOpen = new Map();
  let activeWorkTab;
  let jobActivity, jobTitle, jobPrompt, jobAnswer, jobFeedback, jobFooter, chips, nextProvider, profileControl;

  function route(bot, options = {}) {
    const search = new URLSearchParams();
    search.set("bot", bot);
    if (status.value !== "all") search.set("status", status.value);
    if (options.run) search.set("run", options.run);
    if (options.chat) search.set("chat", options.chat);
    if (options.new) search.set("new", "1");
    return `/agents?${search}`;
  }
  const chief = () => selected?.id === "chief-of-staff" && !runId;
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
  const avatar = agent => agentAvatar(agent, agent.id === "chief-of-staff" ? overview?.profile?.avatar : undefined);
  const identityAvatar = agent => el("span", "agents-avatar-wrap", avatar(agent),
    working(agent) ? el("span", "agents-avatar-badge", mark("running")) : null);
  const jobHref = job => route(job.agentId || selected.id, { run: job.id });
  const jobMeta = job => durationLabel(job.startedAt, job.finishedAt ?? job.lastObservedAt) || (job.dueAt ? new Date(job.dueAt).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "");
  function jobRow(job, nested = false) {
    const state = stateOf(job, isStale({ id: job.agentId || selected.id }));
    const attempt = job.attempts?.at(-1);
    const row = key(link("", jobHref(job), nested ? "agents-child" : "agents-task-row"), `job-${job.agentId}-${job.id}`);
    row.append(...[mark(state), runnerMark(attempt?.runner ?? attempt?.provider ?? job.runner), el("span", "agents-truncate", title(job)), meta(jobMeta(job))].filter(Boolean));
    if (job.id === runId) row.setAttribute("aria-current", "location");
    row.title = `${title(job)} · ${state}${job.activity ? ` · ${job.activity}` : ""}`;
    return row;
  }
  function renderTree() {
    const sorted = [...(fleet?.agents ?? [])].sort((a, b) => (sort.value === "chief" ? Number(b.id === "chief-of-staff") - Number(a.id === "chief-of-staff")
      : sort.value === "next" ? (Date.parse(a.nextJobAt) || Infinity) - (Date.parse(b.nextJobAt) || Infinity) : 0) || a.name.localeCompare(b.name));
    const q = query.value.trim().toLocaleLowerCase();
    const filtered = sorted.filter(agent => (status.value === "all" || (status.value === "attention" ? agent.attentionCount || agent.state === "unavailable" : agent.state === status.value)) && `${agent.name} ${agent.id}`.toLocaleLowerCase().includes(q));
    count.textContent = `${filtered.length}/${sorted.length}`;
    refreshChildren(rows, filtered.length ? filtered.map(agent => {
      const current = selected?.id === agent.id;
      const select = key(link("", route(agent.id), "agents-bot-row"), `bot-${agent.id}`);
      if (current) select.setAttribute("aria-current", "true");
      const live = working(agent);
      select.append(...[identityAvatar(agent), el("span", "agents-bot-copy", el("strong", "agents-truncate", agent.name), meta(agentLabel(agent))),
        live ? mark("running") : null, live ? meta(String(live)) : null].filter(Boolean));
      const pin = key(button(ph("crosshair"), () => { toggleAgentPin(agent.id); renderTree(); }, "agents-pin agents-mini-action"), `pin-${agent.id}`);
      pin.setAttribute("aria-label", `${agentPinned(agent.id) ? "Unpin" : "Pin"} ${agent.name}`);
      pin.setAttribute("aria-pressed", String(agentPinned(agent.id)));
      const details = key(link(ph("gear"), agentPath(agent.id), "agents-mini-action agents-agent-settings"), `detail-${agent.id}`); details.setAttribute("aria-label", `${agent.name} details`);
      const children = current ? el("div", "agents-children",
        ...((agent.id === "chief-of-staff" ? overview?.conversations ?? [] : []).map(chat => {
          const item = key(link(el("span", "agents-truncate", ph("house"), chat.title), route(agent.id, { chat: chat.id }), "agents-child"), `chat-${chat.id}`);
          if (!runId && new URLSearchParams(location.search).get("chat") === chat.id) item.setAttribute("aria-current", "location");
          return item;
        })), ...jobs(agent).filter(job => !job.conversationId || job.id === runId).sort((a, b) => Number(b.state === "running") - Number(a.state === "running")).slice(0, 12).map(job => jobRow(job, true))) : null;
      return key(el("div", "agents-bot", el("div", "agents-bot-line", select, pin, details), children), `bot-group-${agent.id}`);
    }) : [empty(fleet ? sorted.length ? "No agents match those filters." : "No agents yet." : "Agent status unavailable.")]);
  }
  function tab(name, href, active, leading) {
    const item = key(link("", href, "ac-tab agents-work-tab"), `tab-${href}`);
    item.append(leading, el("span", "agents-truncate", name));
    item.setAttribute("role", "tab"); item.setAttribute("aria-selected", String(active)); item.setAttribute("aria-controls", stage.id); item.tabIndex = active ? 0 : -1;
    return item;
  }
  function renderTabs() {
    if (!selected) return;
    const chatId = new URLSearchParams(location.search).get("chat");
    const chats = selected.id === "chief-of-staff" ? overview?.conversations ?? [] : [];
    const homeChat = chats.find(chat => chat.id === chatId);
    const list = [tab(selected.name, route(selected.id, homeChat ? { chat: homeChat.id } : { new: chief() }), !runId && (!chatId || Boolean(homeChat)), avatar(selected)),
      ...chats.filter(chat => chat.id !== homeChat?.id).slice(0, 5).map(chat => tab(chat.title, route(selected.id, { chat: chat.id }), !runId && chat.id === chatId, ph("chats"))),
      ...jobs(selected).filter(job => job.id === runId || (!job.conversationId && job.state === "running")).slice(0, 8).map(job => tab(title(job), jobHref(job), job.id === runId, mark(stateOf(job, isStale(selected)))))];
    if (runId && !list.some(item => item.getAttribute("aria-selected") === "true")) list.push(tab("Selected job", route(selected.id, { run: runId }), true, ph("list-checks")));
    if (chatId && !runId && !list.some(item => item.getAttribute("aria-selected") === "true")) list.push(tab("Selected chat", route(selected.id, { chat: chatId }), true, ph("chats")));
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
    const external = link("Open website", source.url, "ac-button"); external.target = "_blank"; external.rel = "noopener noreferrer"; external.referrerPolicy = "no-referrer";
    preview.replaceChildren(el("header", "agents-drawer-head", el("strong", "", "Source details"), button("Close", () => preview.close(), "ac-button")),
      el("div", "agents-source-detail", el("h2", "", source.title || source.domain), meta(`${source.domain} · Discovered · Read unverified${overview?.searchUnavailable || stale ? " · Last confirmed" : ""}`),
        el("p", "", source.snippet || "No excerpt recorded."), el("p", "agents-meta", "Search result only. No verified page read or use in this run is recorded."), external));
    preview.showModal();
  }
  preview.addEventListener("close", () => {
    const origin = previewOrigin?.isConnected ? previewOrigin : [...root.querySelectorAll("[data-agents-key]")].find(node =>
      node.dataset.agentsKey === previewOrigin?.dataset.agentsKey && node.className === previewOrigin?.className);
    (origin || inspectorTabs.querySelector('[aria-selected="true"]'))?.focus({ preventScroll: true });
  });
  function sourceButton(source, chip = false) {
    const node = key(button(chip ? el("span", "ac-chip__label", source.title || source.domain) : el("span", "", el("span", "ac-source__title", source.title || source.domain), el("span", "ac-source__meta", `${source.domain} · Read unverified`)),
      event => openSource(sources().find(item => item.url === source.url) ?? source, event.currentTarget), chip ? "ac-chip" : "ac-source"), `source-${source.url}`);
    node.prepend(ph("globe")); return node;
  }
  const sources = () => selected?.id === "chief-of-staff" ? (overview?.sources ?? []).map(safeSource).filter(Boolean) : [];
  const files = () => jobs(selected).filter(job => job.state === "succeeded" && job.output);
  function renderInspector() {
    if (!selected) return;
    const unavailable = isStale(selected);
    refreshChildren(identity, [
      identityAvatar(selected),
      el("div", "agents-bot-copy", el("strong", "agents-truncate", selected.name), meta(agentLabel(selected))),
      profileControl,
      key(link(ph("gear"), agentPath(selected.id), "agents-mini-action"), "agent-settings"),
    ].filter(Boolean));
    identity.querySelector("a").setAttribute("aria-label", "Manage agent");
    const records = jobs(selected);
    const scheduled = detail?.schedules ?? [];
    const need = records.filter(job => job.state === "needs_review");
    const reviewPaths = new Set(need.map(job => jobPath(selected.id, job.id)));
    const pending = (selected.id === "chief-of-staff" ? overview?.attention ?? [] : [])
      .filter(item => !reviewPaths.has(item.href))
      .map(item => key(link(el("span", "agents-truncate", item.title), item.href, "agents-task-row"), `attention-${item.href}`));
    const attentionByPath = new Map((overview?.attention ?? []).map(item => [item.href, item.action]));
    pending.forEach(node => {
      node.prepend(mark("attention"));
      node.append(meta(attentionByPath.get(node.getAttribute("href"))));
    });
    const closed = records.filter(job => ["succeeded", "failed"].includes(job.state)).sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0));
    const detailLink = (label, suffix) => link(label, `${agentPath(selected.id)}${suffix}`, "agents-task-row");
    const fallback = unavailable ? "Status unavailable." : "Nothing recorded.";
    let content;
    switch (currentContext) {
      case "Sources": content = [
        group("Discovered", [
          ...sources().map(source => sourceButton(source)),
          ...(sources().length ? [empty(`${overview?.searchUnavailable || stale ? "Last confirmed discovery · " : ""}Websites not verified as read.`)] : []),
        ], unavailable || overview?.searchUnavailable ? "Source status unavailable." : "No sources recorded."),
        group("Verified reads", [], "No verified page reads recorded."),
        group("Inputs used", [], "No run attachment or file-use records available."),
        group("Generated outputs", files().map(job =>
          link(title(job), jobPath(selected.id, job.id), "agents-task-row")), "No generated results recorded."),
      ]; break;
      case "Connectors": {
        content = (detail?.credentials ?? []).map(item => el("div", "agents-task-row",
          ph("plug"), providerLabel(item.provider), meta(item.configured ? "Configured" : "Not configured")));
        if (selected.id === "chief-of-staff") {
          if (connections) {
            for (const [name, connected] of connections) {
              content.push(link(el("span", "agents-truncate", ph("plug"), ` ${name}`),
                "/work?view=sales#sales-connections", "agents-task-row"));
              content.at(-1).append(meta(connected ? "Configured" : "Not configured"));
            }
          } else content.push(empty(connectionError ? "Business connection status unavailable." : "Checking business connections…"));
          if (connectionError && connections) content.push(empty("Last confirmed connection records. Current status unavailable."));
        }
        content.push(detailLink("Manage inference connections", "?tab=settings"));
        if (!detail) content.push(empty("Inference connection status unavailable."));
        break;
      }
      case "Chats": {
        const chats = overview?.conversations ?? [];
        content = selected.id === "chief-of-staff" ? [
          ...chats.map(chat => key(link(chat.title, route(selected.id, { chat: chat.id }), "agents-task-row"), chat.id)),
          ...(chats.length ? [] : [empty(unavailable ? "Chat status unavailable." : "No conversations yet.")]),
          link("New chat", route(selected.id, { new: true }), "ac-button"),
        ] : [empty("This agent has job runs. Conversations are not available."), detailLink("View job history", "?tab=jobs")];
        break;
      }
      case "Files": content = [empty("No run attachment or file-use records available."), ...files().map(job => link(el("span", "", ph("file-text"), ` ${title(job)} · Generated result`), jobPath(selected.id, job.id), "agents-task-row")), detailLink("Browse agent workspace", "?tab=files")]; break;
      default: content = [group("Needs you", [...need.map(job => jobRow(job)), ...pending], fallback),
        group("In progress", records.filter(job => job.state === "running").map(job => jobRow(job)), fallback),
        group("Planned", records.filter(job => job.state === "queued").map(job => jobRow(job)), fallback),
        group("Closed", [...closed.slice(0, 4).map(job => jobRow(job)), ...(closed.length > 4 ? [detailLink(`View ${closed.length - 4} more jobs`, "?tab=jobs")] : [])], fallback),
        group("Automations", scheduled.map(item => {
          const row = detailLink(el("span", "agents-truncate", ph("calendar-dots"), ` ${item.id}`), "?tab=jobs#agent-schedule");
          row.append(meta(item.enabled ? `Due ${new Date(item.nextDueAt).toLocaleDateString()}` : "Paused"));
          return row;
        }), !detail ? "Schedule status unavailable." : "No recurring jobs scheduled.")]; break;
    }
    refreshChildren(inspectorBody, [unavailable ? empty(`Some activity unavailable${lastChecked ? ` · Last checked ${localTime(lastChecked)}` : ""}`) : null, ...content].filter(Boolean));
    if (chips) refreshChildren(chips, sources().length ? [meta("Discovery sources · Read unverified"), ...sources().slice(0, 3).map(source => sourceButton(source, true))] : []);
  }
  for (const [name, symbol] of contextTabs) {
    const item = button(el("span", "", ph(symbol), name), () => {
      for (const group of inspectorBody.querySelectorAll("details[data-agents-key]")) groupOpen.set(group.dataset.agentsKey, group.open);
      currentContext = name;
      for (const tab of inspectorTabs.children) { const active = tab === item; tab.setAttribute("aria-selected", String(active)); tab.tabIndex = active ? 0 : -1; }
      inspectorBody.setAttribute("aria-labelledby", item.id);
      renderInspector(); inspectorBody.scrollTop = 0;
      if (name === "Connectors" && selected?.id === "chief-of-staff") {
        const revision = ++connectionRevision;
        get("/api/sales").then(data => {
          if (revision !== connectionRevision) return;
          connections = [["Business tools", data.business.connected],
            ["Brave Search", data.search.configured], ["Gmail", data.gmail.connected]];
          connectionError = false;
        })
          .catch(() => { if (revision === connectionRevision) connectionError = true; })
          .finally(() => { if (currentContext === "Connectors") renderInspector(); });
      }
    }, "ac-tab");
    item.id = `agents-context-${name.toLowerCase()}`; item.setAttribute("role", "tab"); item.setAttribute("aria-controls", inspectorBody.id); item.setAttribute("aria-selected", String(name === currentContext)); item.tabIndex = name === currentContext ? 0 : -1;
    inspectorTabs.append(item);
  }
  inspectorBody.setAttribute("aria-labelledby", "agents-context-home"); bindTabKeys(inspectorTabs, true);
  drawer.addEventListener("close", () => { if (drawer.open) return; layout.append(inspector); if (contextTrigger.getClientRects().length) contextTrigger.focus({ preventScroll: true }); });
  matchMedia("(min-width: 1200px)").addEventListener("change", event => { if (event.matches && drawer.open) drawer.close(); });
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
      top.insertBefore(stage.querySelector("#chief-conversation-menu"), contextTrigger);
      profileControl = key(stage.querySelector("#chief-profile-open"), "chief-profile");
      profileControl.setAttribute("aria-label", "Edit Chief profile");
      profileControl.append(ph("sliders-horizontal"));
      identity.append(profileControl);
      import("./workspace-chief.js").catch(() => stage.replaceChildren(empty("Conversation could not load."), link("Open Chief chat", "/chief")));
    } else {
      const scroll = el("div", "agents-run-scroll");
      jobTitle = el("h2", "", "Checking work…"); jobPrompt = el("div", "agents-job-prompt"); jobAnswer = el("div", "agents-job-answer ac-prose");
      jobActivity = createRunActivity(`${selected.id}/${runId || "home"}`); jobFeedback = el("p", "agents-meta");
      scroll.append(jobTitle, jobPrompt, jobActivity.element, jobAnswer, jobFeedback);
      const draft = el("textarea");
      draft.rows = 2;
      draft.maxLength = 4000;
      draft.placeholder = `Draft a job for ${selected.name}…`;
      draft.setAttribute("aria-label", `Draft a job for ${selected.name}`);
      draft.value = readAgentJobDraft(selected.id);
      draft.addEventListener("input", () => saveAgentJobDraft(selected.id, draft.value));
      const review = el("button", "ac-send", ph("arrow-up"));
      review.type = "submit";
      review.setAttribute("aria-label", "Review job draft");
      nextProvider = el("span", "agents-next-provider");
      const composer = el("form", "agents-job-action", draft,
        el("div", "agents-job-action-tools", meta("Review before starting"), nextProvider, review));
      composer.addEventListener("submit", event => {
        event.preventDefault();
        saveAgentJobDraft(selected.id, draft.value);
        location.assign(`/jobs/new?agent=${encodeURIComponent(selected.id)}&draft=1`);
      });
      jobFooter = el("div", "agents-run-footer", composer,
        el("div", "agents-composer-context", meta(`Local workspace · ${selected.name}`), meta("Local")));
      stage.append(scroll, jobFooter);
    }
  }
  function renderRun() {
    if (chiefMounted || !jobTitle) return;
    const job = runId ? run : jobs(selected).find(item => item.state === "running") ?? jobs(selected).find(item => item.state === "succeeded") ?? jobs(selected)[0];
    if (!job) {
      jobTitle.textContent = runId ? "Selected job unavailable" : "No jobs recorded";
      jobActivity.element.hidden = true;
      jobPrompt.textContent = "";
      jobAnswer.replaceChildren();
      delete jobAnswer.dataset.output;
      jobFeedback.textContent = "";
      return;
    }
    jobTitle.textContent = title(job);
    const prompt = job.prompt || job.title;
    if (jobPrompt.textContent !== prompt) jobPrompt.textContent = prompt;
    jobPrompt.hidden = prompt === title(job);
    const state = stateOf(job, runStale || isStale(selected));
    jobActivity.element.hidden = false;
    jobActivity.update({ state: state === "done" ? "succeeded" : state === "attention" ? "needs_review" : state === "unavailable" ? "unconfirmed" : state,
      label: state === "unavailable" ? "Status unavailable" : job.activity || state, events: job.events || [], attempts: job.attempts,
      startedAt: job.startedAt, finishedAt: job.finishedAt, lastObservedAt: job.lastObservedAt, waiting: state === "waiting",
      outputLink: { label: "View job record", href: jobPath(selected.id, job.id) } });
    const output = job.output || job.partialOutput || "";
    if (jobAnswer.dataset.output !== output) { renderJobDraft(jobAnswer, output); jobAnswer.dataset.output = output; }
    jobFeedback.textContent = job.error || (job.partialOutput && !job.output ? "Provisional response · No committed result" : !job.output ? "No committed result yet." : "");
  }
  function render() {
    renderTree();
    if (!selected) return;
    renderTabs(); renderInspector(); renderRun();
    if (nextProvider) {
      const value = `Next · ${detail?.nextModel || providerLabel(selected.providerChain?.[0])}`;
      if (nextProvider.textContent !== value) nextProvider.textContent = value;
      nextProvider.title = `Configured next request. Historical requests retain their recorded model.`;
    }
  }
  function initialize() {
    root.replaceChildren(el("h1", "visually-hidden", "Agents"), layout, footer, drawer, preview);
    root.setAttribute("aria-busy", "false");
    mountStage(); initialized = true;
  }
  async function refresh() {
    if (refreshing || document.hidden) return;
    refreshing = true;
    try {
      const next = await Promise.allSettled([get("/api/agents"), get("/api/chief/overview")]);
      stale = next[0].status === "rejected" || next[1].status === "rejected";
      if (next[0].status === "fulfilled") fleet = next[0].value;
      if (next[1].status === "fulfilled") acceptOverview(next[1].value);
      if (!stale) lastChecked = Date.now();
      if (!fleet) { root.querySelector(".agents-loading")?.replaceChildren("Agent status unavailable. Retrying…"); return; }
      if (!fleet.agents.length) {
        if (!initialized) {
          const body = next[0].status === "fulfilled" ? agentSetupEmpty()
            : el("p", "agents-loading", "Agent status unavailable. Retrying…");
          root.replaceChildren(el("h1", "visually-hidden", "Agents"), body, footer);
          root.setAttribute("aria-busy", "false");
        }
        if (initialized && !stale) location.reload();
        renderTree(); return;
      }
      const nextSelected = fleet.agents.find(agent => agent.id === (selected?.id || params.get("bot"))) ?? fleet.agents.find(agent => agent.id === "chief-of-staff") ?? fleet.agents[0];
      if (initialized && nextSelected.id !== selected.id) { location.assign(route(nextSelected.id)); return; }
      selected = nextSelected;
      const records = await Promise.allSettled([get(`/api/agents/${encodeURIComponent(selected.id)}`), runId ? get(`/api${jobPath(selected.id, runId)}`) : Promise.resolve(null)]);
      detailStale = records[0].status === "rejected";
      runStale = records[1].status === "rejected";
      if (!detailStale) detail = records[0].value;
      else if (records[0].reason?.status === 404) detail = undefined;
      if (!runStale) run = records[1].value;
      else if (records[1].reason?.status === 404) run = undefined;
      if (!initialized && selected.id !== "chief-of-staff" && !runId) {
        const first = jobs(selected).find(job => job.state === "running") ?? jobs(selected)[0];
        if (first) {
          runId = first.id;
          history.replaceState(null, "", jobHref(first));
          try { run = await get(`/api${jobPath(selected.id, runId)}`); }
          catch { run = first; runStale = true; }
        }
      }
      if (!initialized) initialize();
      render();
    } finally { refreshing = false; }
  }
  for (const control of [query, status, sort]) control.addEventListener(control === query ? "input" : "change", () => {
    const url = new URL(location.href); if (status.value === "all") url.searchParams.delete("status"); else url.searchParams.set("status", status.value);
    history.replaceState(null, "", url); render();
  });
  document.addEventListener("sidebar-records-changed", renderTree);
  function acceptOverview(data) {
    if (!data || data.stale) {
      if (overview) overview = { ...overview, stale: true, partial: true, searchUnavailable: true };
      return;
    }
    if (overview?.checkedAt > data.checkedAt) return;
    const previous = overview;
    overview = data;
    if (overview.searchUnavailable && previous?.sources?.length) overview.sources = previous.sources;
  }
  document.addEventListener("chief-overview", event => {
    if (!chiefMounted) return;
    acceptOverview(event.detail);
    render();
  });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void refresh(); });
  await refresh();
  setInterval(refresh, 2500);
}
