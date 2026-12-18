import { action, field, meta, segments, status } from "./workspace-library.js";
import { el, link } from "./workspace-ui.js";

const roles = { principal: "Principal Chief of Staff", chief: "Chief of Staff", worker: "Worker", unknown: "Role unavailable" };
const pageSize = 12;
const order = new Intl.Collator("en", { numeric: true });
const byId = (a, b) => order.compare(a.id, b.id);

export function teamBrowser({ route, identityAvatar, agentLabel, refreshChildren }) {
  const search = field("Find Teams or agents", { type: "search", placeholder: "Team, name or ID" });
  const input = search.querySelector("input");
  const heading = el("div", "agents-observation-header");
  const results = el("div", "agents-observation-workers");
  const summary = meta("");
  summary.setAttribute("role", "status");
  let mode = "Teams", managerId, page = 0, roster, selected, stale;
  const choices = segments("Browse fleet", ["Teams", "Chiefs of Staff", "Agents"], mode, choice => {
    mode = choice;
    showTeam(null);
  });
  const previous = action("Previous", () => move(-1));
  const next = action("Next", () => move(1));
  const pager = el("div", "agents-observation-header", previous, next);
  const back = action("All Teams", () => showTeam(null), "quiet", "arrow-left");
  const notice = el("div");
  const element = el("section", "agents-observation-team cloud-glass", heading, notice, choices, back, search, results, summary, pager);
  element.setAttribute("aria-label", "Fleet hierarchy");

  function showTeam(id) {
    managerId = id;
    input.value = "";
    page = 0;
    render();
    input.focus();
  }
  function move(direction) {
    page += direction;
    render();
    results.querySelector("[data-page-row]")?.focus();
  }
  input.addEventListener("input", () => { page = 0; render(); });
  input.addEventListener("keydown", event => {
    if (event.isComposing || event.key !== "Enter" || !input.value.trim()) return;
    const match = results.querySelector("[data-search-result]");
    if (!match) return;
    event.preventDefault();
    match.click();
  });
  results.addEventListener("click", event => {
    const button = event.target.closest("[data-manager]");
    if (button) showTeam(button.dataset.manager);
  });
  function member(agent, role = roles[agent.role], href = route(agent.id)) {
    const item = link(el("span", "agents-bot-copy", el("strong", "", agent.name),
      meta(`${role} · ${agentLabel(agent)}`)), href, "agents-observation-member");
    item.prepend(identityAvatar(agent));
    item.dataset.agentsKey = `member-${agent.id}`;
    if (agent.id === selected.id && !href.startsWith("/chief")) item.setAttribute("aria-current", "true");
    return item;
  }
  function render() {
    const focused = element.contains(document.activeElement) ? document.activeElement : null;
    const { agents, original, teams, partial } = roster;
    const team = teams.find(item => item.manager.id === managerId);
    const scoped = mode === "Teams" && team;
    const query = input.value.trim().toLocaleLowerCase();
    const includes = agent => `${agent.name} ${agent.id}`.toLocaleLowerCase().includes(query);
    const groups = mode === "Teams" && !team;
    const matches = groups ? teams.filter(item => item.name.toLowerCase().includes(query) || includes(item.manager) || item.workers.some(includes))
      : (scoped ? team.workers : agents).filter(agent => (mode !== "Chiefs of Staff" || agent.role === "chief" || agent.role === "principal") && includes(agent));
    page = Math.min(page, Math.max(0, Math.ceil(matches.length / pageSize) - 1));
    const start = page * pageSize;
    const rows = matches.slice(start, start + pageSize).map(item => {
      if (!groups) return member(item);
      const button = el("button", "agents-observation-member", identityAvatar(item.manager),
        el("span", "agents-bot-copy", el("strong", "", item.name), meta(item.manager.name), meta(progress(item))));
      button.type = "button";
      button.dataset.manager = item.manager.id;
      button.dataset.agentsKey = `team-${item.manager.id}`;
      return button;
    });
    for (const row of rows) row.dataset.pageRow = "";
    if (matches.length === 1) rows[0].dataset.searchResult = "";
    const chat = original?.originalChat ? `/chief?chat=${encodeURIComponent(original.originalChat)}` : "/chief";
    refreshChildren(heading, [
      workforceSummary(roster.fleet.workforce),
      original ? member(original, `${roles[original.role]} · Pinned chat`, chat) : meta("No original Chief recorded."),
    ]);
    notice.replaceChildren(...(stale ? [status("Last confirmed Teams. Refresh unavailable.", "waiting")]
      : partial ? [status("Some Team assignments are unavailable. Browse Agents for individual records.", "waiting")] : []));
    notice.hidden = !notice.childNodes.length;
    back.hidden = !scoped || teams.length === 1;
    refreshChildren(results, [
      ...(scoped ? [meta(`${team.name} · ${progress(team)}`), member(team.manager, "Managing Chief")] : []),
      ...(rows.length ? rows : [meta(query ? "No matches." : partial ? "Team information unavailable."
        : groups ? "No Teams recorded." : scoped ? "No Workers recorded." : "No agents in this group.")]),
    ]);
    pager.hidden = matches.length <= pageSize;
    previous.disabled = !page;
    next.disabled = start + pageSize >= matches.length;
    if (focused && (focused.disabled || focused.closest("[hidden]") ||
        (!focused.isConnected && !element.contains(document.activeElement)))) input.focus();
    const range = pager.hidden ? "" : `${start + 1}–${start + rows.length} of ${matches.length}`;
    if (summary.textContent !== range) summary.textContent = range;
    summary.hidden = !range;
  }
  function progress({ workers }) {
    const counts = [`${workers.length} ${workers.length === 1 ? "Worker" : "Workers"}`];
    if (stale) return `${counts[0]} · Status unavailable`;
    for (const [label, test] of [
      ["working", agent => agent.fresh], ["queued", agent => agent.state === "queued"],
      ["paused", agent => agent.state === "paused"], ["need review", agent => agent.attentionCount],
      ["unconfirmed", agent => agent.state === "running" && !agent.fresh],
    ]) {
      const count = workers.filter(test).length;
      if (count) counts.push(`${count} ${label}`);
    }
    return counts.join(" · ");
  }
  function workforceSummary(workforce) {
    if (!workforce) return el("p", "", "Workforce milestone unavailable.");
    const number = value => value == null ? "Unavailable" : value.toLocaleString("en-AU");
    const stage = workforce.stage
      ? `${workforce.stage.day === 0 ? "Launch day" : `Day ${workforce.stage.day}`} · target ${number(workforce.stage.target)}`
      : "Schedule unavailable";
    const { active, idle, queued, suspended, unavailable, retired, stored, current } = workforce.counts;
    const counts = [
      `Current ${number(current)}`, `Stored ${number(stored)}`, `Active ${number(active)}`, `Idle ${number(idle)}`, `Queued ${number(queued)}`,
      `Suspended ${number(suspended)}`, `State unavailable ${number(unavailable)}`, `Retired ${number(retired)}`,
    ].join(" · ");
    const reasons = workforce.shortfallReasons.length
      ? el("ul", "", ...workforce.shortfallReasons.map(reason => el("li", "", reason)))
      : el("p", "", "No schedule shortfall recorded.");
    return el("section", "agents-observation-workforce",
      el("h2", "", "Workforce milestone"),
      el("p", "", `${stale ? "Last confirmed · " : ""}${stage} · ${number(stored)} stored identities`),
      el("p", "", counts),
      el("p", "", `Live capacity unverified · ${workforce.capacity.reason}`),
      el("p", "", workforce.retirementHistory.reason),
      reasons);
  }
  function update(fleet, agent, unavailable) {
    const following = selected?.managerId === managerId && selected?.role === "worker";
    selected = agent;
    stale = unavailable;
    if (roster?.fleet !== fleet) {
      const agents = [...fleet.agents].sort(byId);
      const original = agents.find(item => item.id === "chief-of-staff");
      const chiefs = new Map(agents.filter(item => item.role === "chief").map(item => [item.id, item]));
      const groups = new Map();
      let partial = fleet.teamsUnavailable;
      for (const [index, id] of fleet.teamChiefs.entries()) {
        const manager = chiefs.get(id);
        if (!manager) { partial = true; continue; }
        groups.set(id, { manager, workers: [], name: `Team ${index + 1}` });
      }
      for (const worker of agents) {
        if (worker.role === "unknown") partial = true;
        if (worker.role !== "worker") continue;
        const group = groups.get(worker.managerId);
        if (!group) { partial = true; continue; }
        group.workers.push(worker);
      }
      const teams = [...groups.values()];
      if (!roster || following || (managerId && !groups.has(managerId))) {
        const target = agent.managerId ?? (groups.has(agent.id) ? agent.id : teams.length === 1 ? teams[0].manager.id : null);
        if (target !== managerId) {
          managerId = target;
          const workers = groups.get(target)?.workers;
          const index = workers?.findIndex(item => item.id === agent.id) ?? -1;
          page = mode === "Teams" && !input.value && index >= 0 ? Math.floor(index / pageSize) : 0;
        }
      }
      roster = { fleet, agents, original, teams, partial, chiefs };
    }
    render();
    const manager = roster.chiefs.get(agent.managerId);
    return agent.role === "worker" ? `${roles.worker} · ${manager ? `${stale ? "Last managed" : "Managed"} by ${manager.name}` : "Manager unavailable"}` : roles[agent.role];
  }
  return { element, update };
}
