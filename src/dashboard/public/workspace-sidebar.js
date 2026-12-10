import { agentIdFromLocation } from "./workspace-agent-id.js";
import { agentPath, agentStatus, aud, button, el, get, jobPath, jobStatus, link, noAgentsMessage, proposalPath, quiet, primary, workspaceIcon as svgIcon } from "./workspace-ui.js";
import { teamStatus } from "./workspace-activity.js";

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
  try { localStorage.setItem(storageKey, JSON.stringify(state)); } catch {}
}

export function agentPinned(id) {
  return readSaved().agents.includes(id);
}

export function toggleAgentPin(id) {
  const saved = readSaved();
  saved.agents = agentPinned(id) ? saved.agents.filter(value => value !== id) : [...saved.agents, id].slice(-savedLimit);
  writeSaved(saved);
  document.dispatchEvent(new Event("sidebar-records-changed"));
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
  const searchInput = $("ws-search-input");
  const searchResults = $("ws-search-results");
  const searchStatus = $("ws-search-status");
  $("ws-search-shortcut").textContent = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ K" : "Ctrl K";
  const inboxLinks = document.querySelectorAll('.ws-navigation a[href="/inbox"]');
  const destinations = [...$("ws-rail").querySelectorAll("a[data-label]")]
    .map(anchor => ({ title: anchor.dataset.label, href: anchor.getAttribute("href") }));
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
  let remoteResults = [];
  let remotePartial = false;
  let remoteCapped = false;
  let searchTimer;
  let searchRequest;
  let visitRecorded = false;
  let chiefOverview;
  let chiefSnapshot;
  let chiefLoading = false;
  let chiefTimer;
  let searchSignature;

  function changeSaved(update) {
    saved = readSaved();
    update(saved);
    writeSaved(saved);
    render();
  }

  function pinControl(kind, key, name) {
    const current = saved[kind].includes(key);
    const label = `${current ? "Unpin" : "Pin"} ${name}`;
    const control = button("", () => {
      changeSaved(state => {
        state[kind] = state[kind].includes(key) ? state[kind].filter(value => value !== key)
          : [...state[kind], key].slice(-savedLimit);
      });
    }, "ws-icon-control ws-pin-control");
    control.append(svgIcon("pin"));
    control.setAttribute("aria-pressed", String(current));
    control.setAttribute("aria-label", label);
    control.title = label;
    control.dataset.focus = `pin:${kind}:${key}`;
    return control;
  }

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
    const snapshot = JSON.stringify([saved, agents, attention, attentionPartial, [...jobs.values()], [...unresolved], busy, !!chiefOverview?.profile]);
    if (snapshot === rendered) return;
    rendered = snapshot;
    const scroll = sidebar.querySelector(".ws-panel-scroll");
    const scrollTop = scroll.scrollTop;
    const focused = container.contains(document.activeElement) || primaryAction.contains(document.activeElement)
      ? document.activeElement.dataset.focus : "";
    const needsSetup = agents?.length === 0;
    const agentPage = location.pathname === "/agents";
    const jobPage = location.pathname === "/jobs";
    const newChat = chiefOverview?.profile && !agentPage && !jobPage;
    const mainAction = link(needsSetup || agentPage ? "Set up an agent" : newChat ? "New chat" : "New job",
      needsSetup || agentPage ? "/agents/new" : newChat ? "/chief?new=1" : "/jobs/new", primary);
    mainAction.prepend(svgIcon(newChat ? "compose" : "plus"));
    mainAction.dataset.focus = "new-action";
    primaryAction.replaceChildren(el("div", "ws-panel-actions",
      mainAction, needsSetup ? el("p", "ws-meta ws-panel-text", noAgentsMessage) : null));

    const agentEntries = [...(agents ?? [])].sort((a, b) =>
      Number(b.id === "chief-of-staff") - Number(a.id === "chief-of-staff")
      || Number(saved.agents.includes(b.id)) - Number(saved.agents.includes(a.id))
      || Number(b.id === currentAgent) - Number(a.id === currentAgent)
      || a.name.localeCompare(b.name));
    const priorityAgents = agentEntries.filter(agent =>
      agent.id === "chief-of-staff" || agent.id === currentAgent || saved.agents.includes(agent.id));
    const displayedAgents = agentWorkspace ? agentEntries.filter(agent => saved.agents.includes(agent.id))
      : location.pathname === "/chief" && chiefOverview?.profile ? agentEntries.filter(agent => agent.id !== "chief-of-staff") : agentEntries;
    const agentRows = displayedAgents.slice(0, Math.max(visibleLimit, priorityAgents.length)).map(agent => {
      const status = agentStatus(agent);
      return el("li", "ws-panel-row", itemLink(agent.name, agentPath(agent.id),
        status.textContent === "Ready" ? "" : status.textContent, agent.id === currentAgent, status.dataset.tone),
      pinControl("agents", agent.id, agent.name));
    });

    const keys = [...new Set([...saved.pinned, ...saved.recent.map(item => item.id)])]
      .filter(key => jobs.has(key) || unresolved.has(key)).slice(0, Math.max(visibleLimit, saved.pinned.length + 1));
    const jobRows = keys.map(key => {
      const job = jobs.get(key);
      if (!job) return el("li", "ws-panel-row", itemLink("Saved job", jobLink(key), "Status unavailable", key === currentJob),
        saved.pinned.includes(key) ? pinControl("pinned", key, "saved job") : null);
      const status = jobStatus(job);
      const title = titleFor(job);
      return el("li", "ws-panel-row", itemLink(title, jobLink(key), status.textContent, key === currentJob, status.dataset.tone),
        pinControl("pinned", key, title));
    });
    const footer = el("div", "ws-panel-footer", link("All jobs", "/jobs"));
    if (saved.recent.length) {
      const clear = button("Clear recents", () => changeSaved(state => { state.recent = []; }), "");
      clear.dataset.focus = "clear-recents";
      footer.append(clear);
    }

    const retry = button("Retry sidebar", () => { if (!busy) void refresh(true); }, "");
    retry.dataset.focus = "retry-sidebar";
    retry.setAttribute("aria-disabled", String(busy));
    const notice = attentionPartial ? el("div", "ws-panel-footer", el("p", "ws-meta", "Some items are unavailable."), retry) : null;
    for (const inbox of inboxLinks) {
      inbox.querySelector(".ws-attention-dot").hidden = !attention.length;
      if (attention.length) inbox.setAttribute("aria-description", "Items to review");
      else inbox.removeAttribute("aria-description");
    }

    const workspaceGroups = [
      agentRows.length ? group(agentWorkspace ? "Pinned agents" : "Agents", agentRows, el("div", "ws-panel-footer", link("All agents", "/agents"))) : null,
      jobRows.length || saved.recent.length ? group("Recent jobs", jobRows, footer, "ws-recent-heading") : null,
    ].filter(Boolean);
    const workspaceOpen = container.querySelector(".ws-chief-workspace")?.open ?? false;
    const workspaceDetails = chiefOverview?.profile && location.pathname === "/chief"
      ? el("details", "ws-chief-workspace", el("summary", "", "Workspace"), ...workspaceGroups,
        el("div", "ws-panel-footer", link("Overview", "/workspace"), link("All agents", "/agents"), link("All jobs", "/jobs")))
      : null;
    if (workspaceDetails) {
      workspaceDetails.open = workspaceOpen;
      workspaceDetails.querySelector("summary").dataset.focus = "workspace-fold";
    }
    container.replaceChildren(...[
      attention.length ? group("Needs attention", attention.slice(0, 3).map(item =>
        el("li", "", itemLink(item.title, item.href, item.action, false, "warn"))),
      el("div", "ws-panel-footer", link("Open Inbox", "/inbox"))) : null,
      notice,
      ...(workspaceDetails ? [workspaceDetails] : workspaceGroups),
    ].filter(Boolean));

    if (focused) {
      const next = [...container.querySelectorAll("[data-focus]"), ...primaryAction.querySelectorAll("[data-focus]")].find(control => control.dataset.focus === focused);
      (next ?? (focused === "clear-recents" ? $("ws-recent-heading") : null) ?? chiefContainer.querySelector("a") ?? mainAction).focus({ preventScroll: true });
    }
    scroll.scrollTop = scrollTop;
  }

  function renderChief() {
    if (!chiefContainer || agentWorkspace) return;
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

  async function refreshChief() {
    clearTimeout(chiefTimer);
    if (chiefLoading || document.hidden) return;
    if (location.pathname === "/chief" && chiefOverview !== undefined) return;
    chiefLoading = true;
    try { chiefOverview = await get("/api/chief/overview"); }
    catch {
      chiefOverview = chiefOverview?.profile ? { ...chiefOverview, active: [], operation: undefined,
        searchStatus: null, partial: true, stale: true } : null;
    }
    finally {
      chiefLoading = false;
      renderChief();
      render();
      if (search.open) renderSearch();
      if (location.pathname !== "/chief") chiefTimer = setTimeout(refreshChief, chiefOverview?.active.length || chiefOverview?.searchStatus?.state === "running" ? 1500 : 10000);
    }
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
      get("/api/agents"),
      get("/api/jobs?group=review"),
      get("/api/purchase-notifications"),
      get("/api/inbox/proposals"),
      refs.length ? get(`/api/workspace-sidebar/jobs?${params}`) : Promise.resolve({ jobs: [], partial: [] }),
      get("/api/sales/attention"),
    ]);
    const [fleet, reviews, purchases, proposals, details, sales] = result.map(item => item.status === "fulfilled" ? item.value : null);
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

  function renderSearch() {
    const query = searchKey(searchInput.value.trim());
    const includes = (...texts) => !query || texts.filter(Boolean).some(text => searchKey(text).includes(query));
    const recentJobs = saved.recent.map(item => jobs.get(item.id)).filter(Boolean);
    const pinnedJobs = saved.pinned.map(key => jobs.get(key)).filter(Boolean);
    const seen = new Set();
    const jobResults = (query ? [...remoteResults, ...recentJobs, ...pinnedJobs] : recentJobs)
      .filter(job => {
        const key = keyFor(job);
        if (seen.has(key) || !includes(titleFor(job))) return false;
        seen.add(key);
        return true;
      }).slice(0, query ? 12 : 5);
    const groups = [
      ["Destinations", destinations.filter(item => includes(item.title)).map(item => itemLink(item.title, item.href))],
      ["Conversations", (chiefOverview?.conversations ?? []).filter(item => includes(item.title)).slice(0, 12)
        .map(item => itemLink(item.title, `/chief?chat=${encodeURIComponent(item.id)}`))],
      ["Agents", query ? (agents ?? []).filter(agent => includes(agent.name, agent.id)).slice(0, 12)
        .map(agent => itemLink(agent.name, agentPath(agent.id), agentStatus(agent).textContent)) : []],
      [query ? "Jobs" : "Recent jobs", jobResults.map(job => itemLink(titleFor(job), jobLink(keyFor(job)), `${job.agentName} · ${jobStatus(job).textContent}`))],
    ].filter(([, items]) => items.length);
    const signature = JSON.stringify(groups.map(([name, items]) => [name, items.map(item => [item.href, item.textContent])]));
    if (signature !== searchSignature) {
      searchSignature = signature;
      const focused = searchResults.contains(document.activeElement) ? document.activeElement.dataset.focus : "";
      searchResults.replaceChildren(...groups.map(([name, items]) => el("section", "", el("h3", "ws-search-group", name),
        el("ul", "ws-search-results", ...items.map(item => el("li", "", item))))));
      if (focused) ([...searchResults.querySelectorAll("a")].find(anchor => anchor.dataset.focus === focused) ?? searchInput)
        .focus({ preventScroll: true });
    }
    searchStatus.textContent = remotePartial ? "Some job results are unavailable."
      : remoteCapped ? "Showing up to 12 job matches. Refine your search to see fewer results."
      : query.length === 1 ? "Type at least two characters to search all job titles."
      : !groups.length && !searchTimer && !searchRequest ? "No matching destinations, agents, or jobs." : "";
  }

  function updateSearch() {
    clearTimeout(searchTimer);
    searchTimer = undefined;
    searchRequest?.abort();
    searchRequest = undefined;
    const revision = ++searchRevision;
    const query = searchInput.value.trim();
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
    searchOrigin = trigger;
    searchScroll = { left: scrollX, top: scrollY, behavior: "instant" };
    searchInput.value = "";
    search.showModal();
    searchInput.focus({ preventScroll: true });
    updateSearch();
    void refresh();
  }

  for (const trigger of document.querySelectorAll("[data-search]")) {
    trigger.addEventListener("click", () => openSearch(trigger));
  }
  searchInput.addEventListener("input", updateSearch);
  $("ws-search-close").addEventListener("click", () => search.close());
  search.addEventListener("click", event => { if (event.target === search) search.close(); });
  search.addEventListener("close", () => {
    ++searchRevision;
    clearTimeout(searchTimer);
    searchRequest?.abort();
    searchRequest = searchTimer = undefined;
    if (searchOrigin?.getClientRects().length) searchOrigin.focus({ preventScroll: true });
    else {
      const target = [$("ws-collapse"), $("ws-expand"), $("ws-menu")].find(control => control?.getClientRects().length);
      target?.focus({ preventScroll: true });
    }
    if (searchScroll) window.scrollTo(searchScroll);
    searchScroll = undefined;
  });
  search.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      event.preventDefault();
      search.close();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) return;
    const links = [...searchResults.querySelectorAll("a")];
    if (!links.length) return;
    if (event.key === "Enter") {
      if (event.target === searchInput) {
        event.preventDefault();
        links[0].click();
      }
      return;
    }
    event.preventDefault();
    const index = links.indexOf(document.activeElement);
    if (event.key === "ArrowDown") (links[index + 1] ?? searchInput).focus();
    else (index < 0 ? links.at(-1) : links[index - 1] ?? searchInput).focus();
  });
  document.addEventListener("keydown", event => {
    if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k" || event.target.closest("input,textarea,[contenteditable=true]")) return;
    event.preventDefault();
    openSearch(document.activeElement);
  });

  window.addEventListener("storage", event => {
    if (event.key !== storageKey) return;
    saved = readSaved();
    render();
    if (!sidebar.hidden || search.open) void refresh(true);
  });
  document.addEventListener("sidebar-records-changed", () => {
    saved = readSaved();
    render();
  });
  function refreshWhenVisible() {
    if (!document.hidden && (!sidebar.hidden || matchMedia("(min-width: 60em)").matches)) void refresh();
  }
  window.addEventListener("focus", refreshWhenVisible);
  document.addEventListener("visibilitychange", refreshWhenVisible);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void refreshChief(); else clearTimeout(chiefTimer); });
  window.addEventListener("focus", refreshChief);
  document.addEventListener("chief-changed", refreshChief);
  document.addEventListener("chief-overview", event => {
    chiefOverview = event.detail;
    renderChief();
    render();
    if (search.open) renderSearch();
  });
  void refreshChief();
  setInterval(refreshWhenVisible, 30000);
  if (currentJob) void refresh();
  return { refresh };
}
