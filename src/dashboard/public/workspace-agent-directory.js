import { metricText } from "./workspace-dom.js";
import { aud, workspaceIcon, agentAvatar, agentPath, agentSetupEmpty, agentStatus, el, link, recordedTime } from "./workspace-ui.js";
import { segments, searchField, icon as ph, meta } from "./workspace-library.js";
import { businessName } from "./coast.js";
import { profileUrl } from "./profile-navigation.js";

const empty = text => el("p", "agents-empty", text);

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
