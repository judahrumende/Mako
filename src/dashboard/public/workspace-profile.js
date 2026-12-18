import { metricText } from "./workspace-dom.js";
import { agentAvatar, agentPath, agentStatus, el, get, link, localTime, workspaceIcon } from "./workspace-ui.js";
import { renderInsights } from "./profile-finance.js";
import { editIdentity } from "./profile-identity.js";
import { renderStory } from "./profile-story.js";
import { renderUsage } from "./profile-usage.js";
import { profileChatUrl } from "./profile-navigation.js";
import { label, meta, row as identityRow } from "./workspace-library.js";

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
  document.title = `${agent.name} · Profile · Mako`;
  node("identity").replaceChildren(agentAvatar(agent, agent.avatar),
    el("h1", "", agent.name), identityRow(meta(agent.fleet ? "Chief of Staff" : "Worker"), agentStatus(agent)));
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
      el("span", "profile-worker-name", label(worker.name), meta(worker.model || "Business model unavailable")),
      agentStatus(worker), workspaceIcon("next"));
  }
  for (const row of rows.values()) row.remove();
  if (!workers.length) list.replaceChildren(el("p", "ws-meta", "No Workers yet."));
  else list.querySelector("p")?.remove();
}

function showFleet({ workers, paused, dispatch, decisions }) {
  node("pause").textContent = paused === null ? "Unknown" : paused ? "Paused" : "On";
  metricText(workers.length, node("count"));
  const incomplete = !decisions || decisions.unavailable.length > 0;
  const rows = decisions?.rows ?? [];
  metricText(incomplete ? "Unknown" : rows.length, node("pending"));
  node("dispatch").textContent = [
    !paused && ({ manual: "Manual dispatch only.", paused: "Dispatch paused.", unknown: "Dispatch status unavailable." }[dispatch ?? "unknown"]),
    incomplete && "Some decisions are unavailable.",
  ].filter(Boolean).join(" ");
  node("reviews").hidden = !rows.length;
  const list = node("decisions");
  const links = new Map(Array.from(list.children, item => [item.dataset.key, item]));
  for (const { id, kind, title, href, action, stale } of rows) {
    const key = `${kind}:${id}`;
    const item = links.get(key) ?? link("", href, "profile-review");
    item.dataset.key = key;
    item.href = href;
    item.replaceChildren(el("span", "", label(title), meta(stale ? `Last confirmed · ${action}` : action)));
    if (!item.isConnected) list.append(item);
    links.delete(key);
  }
  for (const item of links.values()) item.remove();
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
  const missing = new Set();
  const confirmed = {};
  function retain(key, label, value, previous) {
    if (value) {
      confirmed[key] = data.checkedAt;
      return value;
    }
    if (!previous || !current?.confirmed[key]) return value;
    confirmed[key] = current.confirmed[key];
    missing.add(`${label} (${localTime(confirmed[key])})`);
    return previous;
  }
  data.usage = retain("usage", "Token activity", data.usage, current?.usage);
  for (const [field, label] of [["ledger", "Finances"], ["costs", "Model costs"]]) {
    data.finance[field] = retain(field, label, data.finance[field], current?.finance[field]);
  }
  if (data.fleet) {
    const previous = new Map(current?.fleet.workers.map(worker => [worker.id, worker]));
    data.fleet.workers = data.fleet.workers.map(worker => {
      const saved = retain(`worker:${worker.id}`, "Workers", worker.state !== "unavailable" && worker, previous.get(worker.id));
      return saved && saved !== worker ? { ...saved, state: "unavailable", fresh: false } : worker;
    });
    const decisions = data.fleet.decisions ??= { rows: [], unavailable: ["proposal", "sales", "purchase"] };
    for (const row of decisions.rows) confirmed[`decision:${row.kind}:${row.id}`] = data.checkedAt;
    for (const row of current?.fleet.decisions.rows ?? []) {
      if (decisions.unavailable.includes(row.kind) && retain(`decision:${row.kind}:${row.id}`, "Decisions", null, row)) {
        decisions.rows.push({ ...row, stale: true });
      }
    }
  }
  data.confirmed = confirmed;
  body.hidden = false;
  showIdentity(data);
  if (data.fleet) showFleet(data.fleet);
  if (!current || JSON.stringify(data.story) !== JSON.stringify(current.story)) {
    renderStory(node("story"), data.story, Boolean(data.fleet));
  }
  if (!current || JSON.stringify(data.usage) !== JSON.stringify(current.usage)) {
    renderUsage(node("stats"), node("chart"), data.usage);
  }
  if (!current || current.fleet?.workers.length !== data.fleet?.workers.length ||
      JSON.stringify(data.finance) !== JSON.stringify(current.finance)) {
    renderInsights(node("insights"), data.finance, data.fleet?.workers.length ?? null);
  }
  data.notice = missing.size ? `Last confirmed values shown: ${[...missing].join(", ")}.` : "";
  node("notice").textContent = data.notice;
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
      document.title = "Profile unavailable · Mako";
      document.querySelector(".identity-editor")?.close();
      node("notice").textContent = "This agent is unavailable.";
      return;
    }
    if (current) {
      current.state = "unavailable";
      showIdentity(current);
      if (current.fleet) {
        showWorkers(current.fleet.workers.map(worker => ({ ...worker, state: "unavailable" })));
        node("pause").textContent = node("pending").textContent = "Unknown";
        node("dispatch").textContent = "Dispatch status unavailable.";
      }
    }
    node("notice").textContent = current
      ? `Refresh unavailable. Last checked ${localTime(current.checkedAt)}. ${current.notice}`
      : "Couldn’t load the profile. Retrying…";
  }
  clearTimeout(timer);
  timer = setTimeout(refresh, 2500);
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    clearTimeout(timer);
    refresh();
  }
});
refresh();
