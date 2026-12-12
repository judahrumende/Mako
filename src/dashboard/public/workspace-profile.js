import { agentAvatar, agentPath, agentStatus, el, get, link, localTime, workspaceIcon } from "./workspace-ui.js";
import { renderInsights } from "./profile-finance.js";
import { editIdentity } from "./profile-identity.js";
import { renderStory } from "./profile-story.js";
import { renderUsage } from "./profile-usage.js";
import { profileChatUrl } from "./profile-navigation.js";

const id = location.pathname.split("/")[2];
const node = key => document.getElementById(`profile-${key}`);
const body = node("body");
let current;
let revision = 0;
let timer;

node("edit").addEventListener("click", () => editIdentity(current, saved => {
  if (!current) return;
  revision++;
  Object.assign(current, saved);
  showIdentity(current);
}));

function showIdentity(agent) {
  document.title = `${agent.name} · Profile · Archipelago`;
  node("identity").replaceChildren(agentAvatar(agent, agent.avatar),
    el("h1", "", agent.name), el("div", "profile-presence", agent.fleet ? "Chief of Staff" : "Worker", agentStatus(agent)));
}

function showWorkers(workers) {
  const list = node("workers");
  const rows = new Map(Array.from(list.querySelectorAll("a"), row => [row.dataset.worker, row]));
  for (const worker of workers) {
    let row = rows.get(worker.id);
    if (!row) {
      row = link("", `/agents/${worker.id}/profile`, "profile-worker");
      row.dataset.worker = worker.id;
      list.append(row);
    }
    rows.delete(worker.id);
    row.replaceChildren(agentAvatar(worker, worker.avatar),
      el("span", "profile-worker-name", worker.name, el("small", "", worker.model || "Business model unavailable")),
      agentStatus(worker), workspaceIcon("next"));
  }
  for (const row of rows.values()) row.remove();
  if (!workers.length) list.replaceChildren(el("p", "ws-meta", "No Workers yet."));
  else list.querySelector("p")?.remove();
}

function showFleet({ workers, paused, dispatch, decisions }) {
  node("pause").textContent = paused === null ? "Unknown" : paused ? "Paused" : "On";
  node("count").textContent = workers.length;
  const incomplete = !decisions || decisions.unavailable.length > 0;
  const rows = decisions?.rows ?? [];
  node("pending").textContent = incomplete ? rows.length ? `${rows.length}+` : "Unknown" : rows.length;
  node("dispatch").textContent = [
    !paused && ({ manual: "Manual dispatch only.", paused: "Dispatch paused.", unknown: "Dispatch status unavailable." }[dispatch ?? "unknown"]),
    incomplete && "Some decisions are unavailable.",
  ].filter(Boolean).join(" ");
  node("reviews").hidden = !rows.length;
  if (JSON.stringify(current?.fleet?.decisions) !== JSON.stringify(decisions)) {
    node("decisions").replaceChildren(...rows.map(({ title, href, action }) =>
      link(el("span", "", title, el("small", "", action)), href, "profile-review")));
  }
  showWorkers(workers);
}

function render(data) {
  if (!current) {
    node("overview").href = agentPath(id);
    node("chat").href = profileChatUrl(id);
    if (data.fleet) {
      node("fleet").hidden = node("directory").hidden = false;
      node("chart").after(node("story"));
    }
  }
  const missing = [];
  if (current && !data.usage && current.usage) {
    missing.push("Token activity");
    data.usage = current.usage;
  }
  for (const [field, label] of [["ledger", "Finances"], ["costs", "Model costs"]]) {
    if (!data.finance[field] && current?.finance[field]) {
      missing.push(label);
      data.finance[field] = current.finance[field];
    }
  }
  body.hidden = false;
  showIdentity(data);
  if (data.fleet) showFleet(data.fleet);
  if (!current || JSON.stringify(data.story) !== JSON.stringify(current.story)) {
    renderStory(node("story"), data.story, Boolean(data.fleet));
  }
  if (!current || JSON.stringify(data.usage) !== JSON.stringify(current.usage)) {
    renderUsage(node("stats"), node("chart"), data.usage);
  }
  renderInsights(node("insights"), data.finance, data.fleet?.workers.length ?? null);
  node("notice").textContent = missing.length ? `Last confirmed values shown: ${missing.join(", ")}.` : "";
  current = data;
}

async function refresh() {
  if (document.hidden) return;
  const requested = ++revision;
  try {
    const data = await get(`/api/agents/${id}/profile`);
    if (requested === revision) render(data);
  } catch (error) {
    if (requested !== revision) return;
    if ([403, 404].includes(error.status)) {
      current = null;
      body.hidden = true;
      document.title = "Profile unavailable · Archipelago";
      document.querySelector(".identity-editor")?.close();
      node("notice").textContent = "This agent is unavailable.";
      return;
    }
    if (current) {
      showIdentity({ ...current, state: "unavailable" });
      if (current.fleet) {
        showWorkers(current.fleet.workers.map(worker => ({ ...worker, state: "unavailable" })));
        node("dispatch").textContent = "Dispatch status unavailable.";
      }
    }
    node("notice").textContent = current
      ? `Refresh unavailable. Last confirmed ${localTime(current.checkedAt)}.`
      : "Couldn’t load the profile. Retrying…";
  }
  clearTimeout(timer);
  timer = setTimeout(refresh, 15000);
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    clearTimeout(timer);
    refresh();
  }
});
refresh();
