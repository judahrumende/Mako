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
    results.querySelector("a,button")?.focus();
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
    if (agent.id === selected.id && href !== "/chief") item.setAttribute("aria-current", "true");
    return item;
  }
  function render() {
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
    if (matches.length === 1) rows[0].dataset.searchResult = "";
    refreshChildren(heading, original ? [member(original, `${roles[original.role]} · Pinned chat`, "/chief")] : [meta("No original Chief recorded.")]);
    notice.replaceChildren(...(stale ? [status("Last confirmed Teams. Refresh unavailable.", "waiting")]
      : partial ? [status("Some Team assignments are unavailable. Browse Agents for individual records.", "waiting")] : []));
    notice.hidden = !notice.childNodes.length;
    back.hidden = !scoped || teams.length === 1;
    const focused = results.contains(document.activeElement);
    refreshChildren(results, [
      ...(scoped ? [meta(`${team.name} · ${progress(team)}`), member(team.manager, "Managing Chief")] : []),
      ...(rows.length ? rows : [meta(query ? "No matches." : partial ? "Team information unavailable."
        : groups ? "No Teams recorded." : scoped ? "No Workers recorded." : "No agents in this group.")]),
    ]);
    if (focused && !results.contains(document.activeElement)) input.focus({ preventScroll: true });
    pager.hidden = matches.length <= pageSize;
    previous.disabled = !page;
    next.disabled = start + pageSize >= matches.length;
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
      for (const worker of agents) {
        if (worker.role === "unknown") partial = true;
        if (worker.role !== "worker") continue;
        const manager = chiefs.get(worker.managerId);
        if (!manager) { partial = true; continue; }
        if (!groups.has(manager.id)) groups.set(manager.id, { manager, workers: [] });
        groups.get(manager.id).workers.push(worker);
      }
      if (!groups.size && !partial && original?.role === "chief") groups.set(original.id, { manager: original, workers: [] });
      const teams = [...groups.values()].sort((a, b) => byId(a.manager, b.manager))
        .map((group, index) => ({ ...group, name: `Team ${index + 1}` }));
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
