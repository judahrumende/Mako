import { agentAvatar, agentPath, agentStatus, el, jobPath, jobStatus, jobTime, link, quiet, recordedTime, row, section, workspaceIcon } from "./workspace-ui.js";

export const agentRole = agent => agent.id === "chief-of-staff" ? "Chief of Staff" : "Agent";
export const agentScope = agent => agent.taskSummary ?? null;

export function dispatchLabel(dispatcher) {
  switch (dispatcher?.state) {
    case "available": return "Automatic dispatch available";
    case "manual": return "Manual dispatch";
    case "paused": return `${dispatcher.pauseScope === "fleet" ? "Fleet" : "Agent"} dispatch paused`;
    case "unknown": return "Dispatcher status unknown";
    default: return "Dispatcher status unavailable";
  }
}

function glyph(name) {
  return workspaceIcon(name, "ws-agent-record-icon");
}

export const recordTitle = job => (job.title ?? job.prompt ?? "").trim().split(/\r?\n/u)[0].slice(0, 96) || "Agent job";

export function agentJobRow(id, job, { output = false } = {}) {
  const item = row({
    title: recordTitle(job),
    subtitle: output ? `Completed · ${jobTime(job)}` : jobTime(job),
    href: jobPath(id, job.id),
    end: output ? el("span", "ws-agent-open-result", "Open result") : jobStatus(job),
  });
  item.firstElementChild.prepend(glyph(output ? "document" : "activity"));
  return item;
}

export function agentCardSection(title, content, action) {
  const card = section(title, content, action);
  card.classList.add("ws-agent-card", "ws-agent-section-card");
  return card;
}

export function agentCard(agent, { active, recent, dispatcher, avatarSelection, partial }) {
  const open = link("Open details", agentPath(agent.id), quiet);
  open.setAttribute("aria-label", `Open details for ${agent.name}`);
  const status = agentStatus(active?.state === "running" ? { ...agent, fresh: active.fresh, activity: active.activity } : agent);
  const identity = el("div", "ws-agent-card-identity",
    agentAvatar(agent, avatarSelection),
    el("div", "ws-agent-card-name", el("h2", "", agent.name),
      el("p", "ws-meta", agentRole(agent)), agentScope(agent) ? el("p", "", agentScope(agent)) : null),
    status);
  const label = active?.state === "running" || agent.state === "running" ? "Current job" : active ? "Queued job"
    : agent.nextJobAt ? "Next job" : recent || agent.lastJobState ? "Recent job" : "Work";
  const job = active ?? (agent.state === "running" || agent.nextJobAt ? null : recent);
  const value = job ? recordTitle(job)
    : agent.state === "running" ? "Current job details unavailable"
    : agent.nextJobAt ? recordedTime(agent.nextJobAt) ?? "Time unavailable"
    : agent.lastJobState ? jobStatus({ state: agent.lastJobState }).textContent
    : partial || agent.state === "unavailable" ? "Job activity unavailable" : "No jobs recorded";
  return el("li", "ws-agent-card", el("div", "ws-agent-card-content", identity,
    el("p", "ws-agent-dispatch ws-meta", `Local workspace · ${dispatchLabel(dispatcher)}`),
    el("div", "ws-agent-card-work", glyph("activity"), el("div", "",
      el("p", "ws-meta", label), el("p", "ws-agent-card-work-title", value),
      job ? el("p", "ws-meta", [...new Set([jobStatus(job).textContent, job.activity, jobTime(job)].filter(Boolean))].join(" · ")) : null))),
  el("div", "ws-agent-card-actions", open));
}

export function updateAgentCards(container, cards, empty) {
  let list = container.querySelector(":scope > .ws-agent-card-list");
  if (!cards.length) {
    if (list || container.firstElementChild?.textContent !== empty) {
      container.replaceChildren(el("p", "ws-empty", empty));
    }
    return;
  }
  if (!list) {
    list = el("ul", "ws-agent-card-list");
    container.replaceChildren(list);
  }
  const focused = list.contains(document.activeElement) ? document.activeElement : null;
  const existing = new Map([...list.children].map(card => [card.querySelector("a").href, card]));
  for (const [index, next] of cards.entries()) {
    const anchor = next.querySelector("a");
    const old = existing.get(anchor.href);
    existing.delete(anchor.href);
    if (old) {
      const content = next.firstElementChild;
      if (!old.firstElementChild.isEqualNode(content)) old.firstElementChild.replaceWith(content);
      old.querySelector("a").setAttribute("aria-label", anchor.getAttribute("aria-label"));
    }
    const card = old ?? next;
    if (list.children[index] !== card) list.insertBefore(card, list.children[index] ?? null);
  }
  for (const card of existing.values()) card.remove();
  if (focused?.isConnected && document.activeElement !== focused) focused.focus({ preventScroll: true });
}
