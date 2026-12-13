import { agentIdFromLocation } from "./workspace-agent-id.js";
import { mountCommand } from "./workspace-command.js";
import { agentPath, agentStatus, aud, button, el, get, jobPath, jobStatus, link, noAgentsMessage, proposalPath, primary, readPendingRun, workspaceIcon as svgIcon } from "./workspace-ui.js";
import { observeChiefOverview, observeWorking, teamStatus, workingLabel } from "./workspace-activity.js";

const storageKey = "archipelago.sidebar.records.v1";
const agentPattern = /^[a-z][a-z0-9-]{0,31}$/u;
const jobPattern = /^([a-z][a-z0-9-]{0,31})\/([A-Za-z0-9-]{1,128})$/u;
const routeMatch = /^\/jobs\/([a-z][a-z0-9-]{0,31}\/[A-Za-z0-9-]{1,128})$/u.exec(location.pathname);
const currentJob = routeMatch?.[1];
const currentAgent = location.pathname.startsWith("/agents") ? agentIdFromLocation() : null;
const savedLimit = 12;
const visibleLimit = 5;
const $ = id => document.getElementById(id);

function unique(values, pattern) {
  return Array.isArray(values) ? [...new Set(values.filter(value => typeof value === "string" && pattern.test(value)))].slice(0, savedLimit) : [];
}

function readSaved() {
  try {
    const data = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    return {
      agents: unique(data.agents, agentPattern),
      pinned: unique(data.pinned, jobPattern),
      recent: Array.isArray(data.recent) ? data.recent.filter(item => item && typeof item.id === "string"
        && jobPattern.test(item.id) && Number.isFinite(item.at)).slice(0, savedLimit) : [],
    };
  } catch {
    return { agents: [], pinned: [], recent: [] };
  }
}

function writeSaved(state) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function pinnedAgents() {
  return new Set(readSaved().agents);
}

export function pinControl(kind, key, name, current = readSaved()[kind].includes(key)) {
  const label = `${current ? "Unpin" : "Pin"} ${name}`;
  const control = button("", () => {
    const saved = readSaved();
    saved[kind] = saved[kind].includes(key) ? saved[kind].filter(value => value !== key)
      : [...saved[kind], key].slice(-savedLimit);
    writeSaved(saved);
    document.dispatchEvent(new Event("sidebar-records-changed"));
  }, "ws-icon-control ws-pin-control");
  control.append(svgIcon("pin"));
  control.setAttribute("aria-pressed", String(current));
  control.setAttribute("aria-label", label);
  control.title = label;
  control.dataset.focus = `pin:${kind}:${key}`;
  return control;
}

const keyFor = job => `${job.agentId}/${job.id}`;
const jobLink = key => jobPath(...key.split("/"));
const titleFor = job => job.title?.trim().split(/\r?\n/u)[0].trim() || "Agent job";
const searchKey = text => text.normalize("NFKC").toLocaleLowerCase();

export function initializeSidebar(sidebar) {
  const container = $("ws-shortcuts");
  const primaryAction = $("ws-primary-action");
  const chiefContainer = $("ws-chief-shortcuts");
  const agentWorkspace = Boolean($("ws-agent-tree"));
  const search = $("ws-search");
  const showCommand = mountCommand($("ws-command"), updateSearch, navigate);
  $("ws-search-shortcut").textContent = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ K" : "Ctrl K";
  const destinations = [...$("ws-rail").querySelectorAll(".ws-navigation a[data-label]"), ...sidebar.querySelectorAll(".ws-record-links a")]
    .map(anchor => ({ title: anchor.dataset.label, href: anchor.getAttribute("href") }));
  const live = destinations.find(item => item.href === "/live");
  let saved = readSaved();
  let agents = null;
  let attention = [];
  let attentionPartial = false;
  let jobs = new Map();
  let unresolved = new Set();
  let busy = false;
  let queued = false;
  let fetchedAt = 0;
  let rendered;
  let searchOrigin;
  let searchScroll;
  let searchRevision = 0;
  let searchSession = 0;
  let remoteResults = [];
  let remotePartial = false;
  let remoteCapped = false;
  let searchTimer;
  let searchRequest;
  let visitRecorded = false;
  let chiefOverview;
  let chiefSnapshot;
  let searchQuery = "";
  let navigationStatus = "";
  let navigationRequest;
  let fleetUnavailable = false;

  const shortcuts = el("div", "");
  const summary = el("summary", "", "Saved work");
  summary.dataset.focus = "workspace-fold";
  const records = el("div", "");
  const action = el("div", "mp-surface ws-recents-action");
  const error = el("div", "ws-meta");
  error.setAttribute("role", "alert");
  const savedRecords = el("details", "ws-chief-workspace", summary, records, action, error);
  savedRecords.open = Boolean(currentJob);
  savedRecords.hidden = true;
  container.append(shortcuts, savedRecords);
  let pendingClear;
  let showAction;

  function remainingVisits(recent) {
    return pendingClear ? recent.filter(item => pendingClear.get(item.id) !== item.at) : recent;
  }

  function finishClear(commit) {
    const restoreFocus = action.contains(document.activeElement);
    saved = readSaved();
    if (commit && pendingClear) {
      const recent = remainingVisits(saved.recent);
      if (recent.length !== saved.recent.length && !writeSaved({ ...saved, recent })) {
        error.textContent = "Couldn’t clear recents in this browser.";
      } else saved.recent = recent;
    }
    pendingClear = undefined;
    render();
    if (restoreFocus) (savedRecords.hidden ? sidebar.querySelector("[data-search]") : summary)?.focus();
    if (search.open) renderSearch();
  }

  async function loadAction() {
    try {
      const { mountRecents } = await import("./workspace-delete.js");
      showAction = mountRecents(action, {
        onConfirm() {
          error.textContent = "";
          pendingClear = new Map(saved.recent.map(item => [item.id, item.at]));
          render();
        },
        onUndo: () => finishClear(false),
        onExpire: () => finishClear(true),
      });
      showAction(saved.recent.length ? "ready" : "empty");
    } catch {
      error.textContent = "Couldn’t load Clear recents. Reload to try again.";
    }
  }

  savedRecords.addEventListener("toggle", loadAction, { once: true });

  function itemLink(title, href, detail, current, tone) {
    const metadata = detail ? el("small", "", detail) : null;
    if (metadata && tone) metadata.dataset.tone = tone;
    const control = link(el("span", "", title), href, "ws-panel-link");
    if (metadata) control.append(metadata);
    if (current) control.setAttribute("aria-current", "location");
    control.dataset.focus = href;
    return control;
  }

  function group(label, items, footer, headingId) {
    const heading = el("h2", "", label);
    if (headingId) {
      heading.id = headingId;
      heading.tabIndex = -1;
    }
    return el("section", "ws-panel-section", heading, items.length ? el("ul", "", ...items) : null, footer);
  }

  function render() {
    const pendingRun = readPendingRun();
    const snapshot = JSON.stringify([saved, !!pendingClear, agents, fleetUnavailable, attention, attentionPartial, [...jobs.values()], [...unresolved], busy, !!chiefOverview?.profile, pendingRun]);
    if (snapshot === rendered) return;
    rendered = snapshot;
    const scroll = sidebar.querySelector(".ws-panel-scroll");
    const scrollTop = scroll.scrollTop;
    const focused = container.contains(document.activeElement) || primaryAction.contains(document.activeElement)
      ? document.activeElement.dataset.focus : "";
    const needsSetup = !fleetUnavailable && agents?.length === 0;
    const newChat = chiefOverview?.profile && location.pathname === "/chief";
    const mainAction = pendingRun ? link("Check your last run", "/jobs/new", primary)
      : needsSetup ? link("Start setup", "/agents/new", primary)
      : newChat ? link("New chat", "/chief?new=1", primary) : null;
    if (mainAction) {
      mainAction.prepend(svgIcon(pendingRun ? "activity" : newChat && !needsSetup ? "compose" : "plus"));
      mainAction.dataset.focus = "new-action";
    }
    primaryAction.replaceChildren(...(mainAction ? [el("div", "ws-panel-actions", mainAction,
      needsSetup && !pendingRun ? el("p", "ws-meta ws-panel-text", noAgentsMessage) : null)] : []));

    const agentEntries = [...(agents ?? [])].sort((a, b) =>
      Number(b.id === "chief-of-staff") - Number(a.id === "chief-of-staff")
      || Number(saved.agents.includes(b.id)) - Number(saved.agents.includes(a.id))
      || Number(b.id === currentAgent) - Number(a.id === currentAgent)
      || a.name.localeCompare(b.name));
    const priorityAgents = agentEntries.filter(agent =>
      agent.id === "chief-of-staff" || agent.id === currentAgent || saved.agents.includes(agent.id));
    const displayedAgents = agentWorkspace ? []
      : location.pathname === "/chief" && chiefOverview?.profile ? agentEntries.filter(agent => agent.id !== "chief-of-staff") : agentEntries;
    const agentRows = displayedAgents.slice(0, Math.max(visibleLimit, priorityAgents.length)).map(agent => {
      const status = agentStatus(agent);
      return el("li", "ws-panel-row", itemLink(agent.name, agentPath(agent.id),
        status.textContent === "Ready" ? "" : status.textContent, agent.id === currentAgent, status.dataset.tone),
      pinControl("agents", agent.id, agent.name, saved.agents.includes(agent.id)));
    });

    const keys = [...new Set([...saved.pinned, ...remainingVisits(saved.recent).map(item => item.id)])]
      .filter(key => jobs.has(key) || unresolved.has(key)).slice(0, Math.max(visibleLimit, saved.pinned.length + 1));
    const jobRows = keys.map(key => {
      const job = jobs.get(key);
      if (!job) return el("li", "ws-panel-row", itemLink("Saved job", jobLink(key), "Status unavailable", key === currentJob),
        saved.pinned.includes(key) ? pinControl("pinned", key, "saved job", true) : null);
      const status = jobStatus(job);
      const title = titleFor(job);
      return el("li", "ws-panel-row", itemLink(title, jobLink(key), status.textContent, key === currentJob, status.dataset.tone),
        pinControl("pinned", key, title, saved.pinned.includes(key)));
    });
    const retry = button("Retry sidebar", () => { if (!busy) void refresh(true); }, "");
    retry.dataset.focus = "retry-sidebar";
    retry.setAttribute("aria-disabled", String(busy));
    const notice = attentionPartial ? el("div", "ws-panel-footer", el("p", "ws-meta", "Some items are unavailable."), retry) : null;
    savedRecords.hidden = !jobRows.length && !saved.recent.length && !pendingClear;
    records.replaceChildren(group("Recent and pinned records", jobRows, null, "ws-recent-heading"));
    showAction?.(pendingClear ? "pending" : saved.recent.length ? "ready" : "empty");
    shortcuts.replaceChildren(...[
      attention.length ? group("Needs attention", attention.slice(0, 3).map(item =>
        el("li", "", itemLink(item.title, item.href, item.action, false, "warn"))),
      attention.length > 3 ? el("div", "ws-panel-footer", link("See decisions on Home", "/workspace")) : null) : null,
      notice,
      agentRows.length ? group("Agents", agentRows, el("div", "ws-panel-footer", link("All agents", "/agents"))) : null,
    ].filter(Boolean));

    if (focused) {
      const next = [...container.querySelectorAll("[data-focus]"), ...primaryAction.querySelectorAll("[data-focus]")].find(control => control.dataset.focus === focused);
      (next ?? chiefContainer.querySelector("a") ?? mainAction
        ?? sidebar.querySelector(".ws-navigation a[aria-current]") ?? sidebar.querySelector("[data-search]")).focus({ preventScroll: true });
    }
    scroll.scrollTop = scrollTop;
  }

  function renderChief() {
    if (!chiefContainer || location.pathname !== "/chief") return;
    const data = chiefOverview;
    const status = teamStatus(data);
    const snapshot = JSON.stringify([data?.profile, data?.conversations, status]);
    if (chiefSnapshot === snapshot) return;
    chiefSnapshot = snapshot;
    const focused = chiefContainer.contains(document.activeElement) ? document.activeElement.dataset.focus : undefined;
    const scroll = sidebar.querySelector(".ws-panel-scroll");
    const scrollTop = scroll.scrollTop;
    if (!data?.profile) {
      chiefContainer.replaceChildren(...(data === null || data?.partial ? [link("Chief status unavailable", "/chief", "ws-panel-link")] : []));
      return;
    }
    const profile = data.profile;
    const avatar = el("span", "ws-chief-avatar", profile.name === "Chief of Staff" ? "CS" : profile.name.trim().split(/\s+/u).slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase());
    avatar.setAttribute("aria-hidden", "true");
    if (profile.avatar.startsWith("data:image/png;base64,")) {
      const image = el("img", "");
      image.src = profile.avatar;
      image.alt = "";
      const fallback = avatar.textContent;
      image.addEventListener("error", () => { avatar.textContent = fallback; }, { once: true });
      avatar.replaceChildren(image);
    } else avatar.dataset.preset = profile.avatar;
    const identity = link(el("span", "ws-chief-identity-text",
      el("strong", "", profile.name), profile.name === "Chief of Staff" ? null : el("small", "", "Chief of Staff"),
      el("small", `ws-chief-status${status.live ? " is-working" : ""}`, el("i", ""), status.shortLabel || status.label)), "/chief", "ws-chief-identity");
    identity.prepend(avatar);
    identity.dataset.focus = "chief";
    const edit = link(svgIcon("more"), "/chief?profile=1", "ws-chief-edit");
    edit.setAttribute("aria-label", "Customize Chief of Staff");
    edit.dataset.focus = "chief-profile";
    const chatId = new URLSearchParams(location.search).get("chat");
    const history = data.conversations.slice(0, 12).map(item => el("li", "",
      itemLink(item.title, `/chief?chat=${encodeURIComponent(item.id)}`, null, item.id === chatId)));
    chiefContainer.replaceChildren(el("div", "ws-chief-card", el("div", "ws-chief-identity-row", identity, edit)),
      history.length ? group("Conversations", history, null) : el("p", "ws-meta ws-panel-text", "Your conversations will appear here."));
    if (focused) [...chiefContainer.querySelectorAll("[data-focus]")].find(item => item.dataset.focus === focused)?.focus({ preventScroll: true });
    scroll.scrollTop = scrollTop;
  }

  async function refresh(force = false) {
    if (busy) {
      if (force) queued = true;
      return;
    }
    if (!force && Date.now() - fetchedAt < 30000) return;
    busy = true;
    if (attentionPartial) render();
    saved = readSaved();
    const refs = [...new Set([currentJob, ...saved.pinned, ...saved.recent.map(item => item.id)].filter(Boolean))].slice(0, 25);
    const params = new URLSearchParams(refs.map(ref => ["ref", ref]));
    const result = await Promise.allSettled([
      get(agentWorkspace ? "/api/agents?roster=" : "/api/agents"),
      get("/api/jobs?group=review"),
      get("/api/purchase-notifications"),
      get("/api/inbox/proposals"),
      refs.length ? get(`/api/workspace-sidebar/jobs?${params}`) : Promise.resolve({ jobs: [], partial: [] }),
      get("/api/sales/attention"),
    ]);
    const [fleet, reviews, purchases, proposals, details, sales] = result.map(item => item.status === "fulfilled" ? item.value : null);
    fleetUnavailable = !fleet;
    if (fleet) agents = fleet.agents;
    attention = [
      ...(reviews?.jobs ?? []).map(job => ({ title: titleFor(job), action: "Review job", href: jobLink(keyFor(job)) })),
      ...(fleet?.agents ?? []).filter(agent => agent.usageReviewCount > 0).map(agent =>
        ({ title: agent.name, action: "Check model charges", href: `${agentPath(agent.id)}?tab=jobs#reviews` })),
      ...(purchases?.pending ?? []).map(item => ({ title: `${item.merchant} · ${aud(item.amountCents)}`,
        action: "Review purchase", href: `/finance?tab=purchases&agent=${encodeURIComponent(item.agent)}` })),
      ...(proposals?.proposals ?? []).map(item => ({ title: item.name, action: "Review suggested agent", href: proposalPath(item.id) })),
      ...(sales?.pending ?? []).map(item => ({ title: item.organization, action: item.reason,
        href: `/work?view=sales&lead=${encodeURIComponent(item.id)}` })),
      ...(fleet?.agents ?? []).filter(agent => !agent.usageReviewCount && !agent.needsReview
        && (agent.attentionCount || agent.state === "unavailable")).map(agent =>
        ({ title: agent.name, action: "Check agent setup", href: `${agentPath(agent.id)}?tab=settings` })),
    ];
    attentionPartial = result.some(item => item.status === "rejected") || Boolean(reviews?.partial.length || details?.partial.length)
      || Boolean(fleet?.agents.some(agent => agent.state === "unavailable"));
    jobs = new Map((details?.jobs ?? []).map(job => [keyFor(job), job]));
    unresolved = new Set(refs.filter(key => !details || details.partial.includes(key.split("/")[0])));
    const currentSaved = readSaved();
    saved = currentSaved;
    // Only discard a reference when this particular lookup verified that it no longer exists.
    const valid = key => !refs.includes(key) || jobs.has(key) || unresolved.has(key);
    const retained = saved.recent.filter(item => valid(item.id));
    const pins = saved.pinned.filter(valid);
    const agentPins = fleet ? saved.agents.filter(id => fleet.agents.some(agent => agent.id === id)) : saved.agents;
    if (retained.length !== saved.recent.length || pins.length !== saved.pinned.length || agentPins.length !== saved.agents.length) {
      saved = { ...saved, recent: retained, pinned: pins, agents: agentPins };
    }
    if (!visitRecorded && currentJob && jobs.has(currentJob)) {
      visitRecorded = true;
      saved = { ...saved, recent: [{ id: currentJob, at: Date.now() },
        ...saved.recent.filter(item => item.id !== currentJob)].slice(0, savedLimit) };
    }
    if (saved !== currentSaved) writeSaved(saved);
    fetchedAt = Date.now();
    busy = false;
    render();
    if (search.open) renderSearch();
    if (queued) {
      queued = false;
      void refresh(true);
    }
  }

  async function navigate({ href, agentId }) {
    navigationRequest?.abort();
    if (agentId) {
      const request = new AbortController();
      navigationRequest = request;
      navigationStatus = "Checking agent…";
      renderSearch();
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(8000)]);
      const fleet = await get(agentWorkspace ? "/api/agents?roster=" : "/api/agents", { signal }).catch(() => null);
      if (!search.open || request.signal.aborted) return;
      if (!fleet?.agents.some(agent => agent.id === agentId)) {
        navigationStatus = fleet ? "This agent is no longer available." : "Couldn’t check this agent. Try again.";
        renderSearch();
        return;
      }
    }
    location.assign(href);
  }

  function renderSearch() {
    const query = searchKey(searchQuery);
    const includes = (...texts) => !query || texts.filter(Boolean).some(text => searchKey(text).includes(query));
    const recentJobs = remainingVisits(saved.recent).map(item => jobs.get(item.id)).filter(Boolean);
    const pinnedJobs = saved.pinned.map(key => jobs.get(key)).filter(Boolean);
    const seen = new Set();
    const jobResults = (query ? [...remoteResults, ...recentJobs, ...pinnedJobs] : recentJobs)
      .filter(job => {
        const key = keyFor(job);
        if (seen.has(key) || !includes(titleFor(job))) return false;
        seen.add(key);
        return true;
      }).slice(0, query ? 12 : 5);
    const views = destinations.filter(item => includes(item.title));
    if (live && agents?.length && query && includes(`${live.title} Working now`)) {
      views.push({ title: `${live.title} · Working now`, href: `${live.href}#working` });
    }
    const groups = [
      ["Destinations", views],
      ["Conversations", (chiefOverview?.conversations ?? []).filter(item => includes(item.title)).slice(0, 12)
        .map(item => ({ title: item.title, href: `/chief?chat=${encodeURIComponent(item.id)}` }))],
      ["Agents", query ? (agents ?? []).filter(agent => includes(agent.name, agent.id)).slice(0, 12)
        .map(agent => ({ title: agent.name, href: agentPath(agent.id), agentId: agent.id, detail: agentStatus(agent).textContent })) : []],
      ["Businesses", live && query ? (agents ?? [])
        .filter(agent => agent.id !== "chief-of-staff" && includes(`${live.title} ${agent.name}`, agent.id))
        .slice(0, 12).map(agent => ({
          title: `${live.title} · ${agent.name}`, agentId: agent.id,
          href: `${live.href}?business=${encodeURIComponent(agent.id)}`,
        })) : []],
      [query ? "Matching records" : "Recent records", jobResults.map(job => ({
        title: titleFor(job), href: jobLink(keyFor(job)), agentId: job.agentId, detail: `${job.agentName} · ${jobStatus(job).textContent}`,
      }))],
    ].filter(([, items]) => items.length);
    const status = remotePartial ? "Some job results are unavailable."
      : remoteCapped ? "Showing up to 12 job matches. Refine your search to see fewer results."
      : query.length === 1 ? "Type at least two characters to search all job titles."
      : !groups.length && !searchTimer && !searchRequest ? "No matching destinations, agents, or jobs." : "";
    showCommand({ session: searchSession, groups, status: navigationStatus || status });
  }

  function updateSearch(value) {
    navigationRequest?.abort();
    navigationStatus = "";
    clearTimeout(searchTimer);
    searchTimer = undefined;
    searchRequest?.abort();
    searchRequest = undefined;
    const revision = ++searchRevision;
    const query = value.trim();
    searchQuery = query;
    remoteResults = [];
    remotePartial = false;
    remoteCapped = false;
    if (query.length >= 2) {
      searchTimer = setTimeout(async () => {
        searchTimer = undefined;
        const controller = new AbortController();
        searchRequest = controller;
        try {
          const data = await get(`/api/jobs?title=${encodeURIComponent(query)}`, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) });
          if (revision !== searchRevision) return;
          remoteResults = data.jobs;
          remotePartial = Boolean(data.partial.length);
          remoteCapped = Boolean(data.next);
        } catch {
          if (revision !== searchRevision) return;
          remotePartial = true;
        } finally {
          if (revision === searchRevision) {
            searchRequest = undefined;
            if (search.open) renderSearch();
          }
        }
      }, 180);
    }
    renderSearch();
  }

  function openSearch(trigger) {
    if (search.open) return;
    ++searchSession;
    searchOrigin = trigger;
    searchScroll = { left: document.body.scrollLeft, top: document.body.scrollTop, behavior: "instant" };
    search.showModal();
    updateSearch("");
    void refresh();
  }

  for (const trigger of document.querySelectorAll("[data-search]")) {
    trigger.addEventListener("click", () => openSearch(trigger));
  }
  $("ws-search-close").addEventListener("click", () => search.close());
  search.addEventListener("click", event => { if (event.target === search) search.close(); });
  search.addEventListener("close", () => {
    if (search.open) return;
    showCommand(null);
    navigationRequest?.abort();
    ++searchRevision;
    clearTimeout(searchTimer);
    searchRequest?.abort();
    searchRequest = searchTimer = undefined;
    if (searchOrigin?.getClientRects().length) searchOrigin.focus({ preventScroll: true });
    else {
      const target = [$("ws-collapse"), $("ws-expand"), $("ws-menu")].find(control => control?.getClientRects().length);
      target?.focus({ preventScroll: true });
    }
    if (searchScroll) document.body.scrollTo(searchScroll);
    searchScroll = undefined;
  });
  document.addEventListener("keydown", event => {
    if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
    if (!search.open && event.target.closest("input,textarea,[contenteditable=true]")) return;
    event.preventDefault();
    openSearch(document.activeElement);
  });

  const sidebarVisible = () => !sidebar.hidden && !sidebar.closest("dialog:not([open])");
  window.addEventListener("storage", event => {
    if (event.key !== storageKey) return;
    saved = readSaved();
    render();
    if (sidebarVisible() || search.open) void refresh(true);
  });
  document.addEventListener("sidebar-records-changed", () => {
    saved = readSaved();
    render();
  });
  function refreshWhenVisible() {
    if (!document.hidden && (sidebarVisible() || matchMedia("(min-width: 60em)").matches)) void refresh();
  }
  window.addEventListener("focus", refreshWhenVisible);
  document.addEventListener("visibilitychange", refreshWhenVisible);
  const liveLinks = document.querySelectorAll('.ws-navigation a[href="/live"]');
  observeWorking(agents => {
    const label = agents.length ? `Live · ${workingLabel(agents.length)}` : "Live";
    for (const item of liveLinks) {
      item.toggleAttribute("data-working", agents.length > 0);
      item.setAttribute("aria-label", label);
      item.dataset.label = label;
    }
  });
  observeChiefOverview(data => {
    chiefOverview = data;
    renderChief();
    render();
    if (search.open) renderSearch();
  }, data => data?.stale ? 5000 : data?.active.length || data?.searchStatus?.state === "running" ? 1500 : 10000);
  setInterval(refreshWhenVisible, 30000);
  if (currentJob) void refresh();
  return { refresh };
}
