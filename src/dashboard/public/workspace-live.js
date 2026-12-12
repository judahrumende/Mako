import { observeWorking } from "./workspace-activity.js";
import "./workspace-portfolio.js";
import { label, meta } from "./workspace-library.js";
import { agentAvatar, agentSetupEmpty, el, jobPath, link, recordedTime } from "./workspace-ui.js";

const setup = document.getElementById("live-setup");
const layout = document.getElementById("live-layout");
const list = document.getElementById("working-agents");
const status = document.getElementById("working-status");
const countdown = document.getElementById("working-time");
const rows = new Map();
let next;

function duration(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}m`;
}

function tick() {
  if (document.hidden) return;
  const now = Date.now();
  for (const { elapsed, job } of rows.values()) {
    elapsed.textContent = job.startedAt == null ? "—" : duration(now - job.startedAt);
  }
  countdown.textContent = next > now ? `Next scheduled job in ${duration(next - now)}` : "";
}

function workingRow(job) {
  const avatar = agentAvatar({ id: job.agentId, name: job.agentName, avatar: job.avatar });
  const action = meta(job.activity);
  const elapsed = el("span", "live-elapsed");
  const node = link("", jobPath(job.agentId, job.id), "live-agent");
  node.append(avatar, el("span", "ws-working-dot"), label(job.agentName), action, elapsed);
  return { node, action, elapsed, job };
}

function renderRows(agents) {
  const current = new Set(agents.map(job => job.agentId));
  for (const [id, row] of rows) {
    if (current.has(id)) continue;
    row.node.remove();
    rows.delete(id);
  }
  agents.forEach((job, index) => {
    let row = rows.get(job.agentId);
    if (!row || row.job.id !== job.id || row.job.agentName !== job.agentName || row.job.avatar !== job.avatar) {
      row?.node.remove();
      row = workingRow(job);
      rows.set(job.agentId, row);
      list.insertBefore(row.node, list.children[index] ?? null);
    }
    row.action.textContent = job.activity;
    row.node.title = `${job.agentName} · ${job.activity}`;
  });
}

observeWorking((agents, data) => {
  const empty = data && !data.stale && !data.partialAgents.length && !data.dispatcher.agents.length;
  layout.hidden = Boolean(empty);
  if (empty && !setup.firstChild) setup.append(agentSetupEmpty());
  if (!empty) setup.replaceChildren();
  renderRows(agents);
  const messages = [];
  const unavailable = !data || data.stale || data.partialAgents.length;
  if (unavailable) {
    const checked = recordedTime(data?.checkedAt);
    messages.push(`Activity unavailable${agents.length ? " for some agents" : ""}.${checked ? ` Last checked ${checked}.` : ""} Retrying…`);
  }
  const unconfirmed = data && !data.stale && (data.summary.unconfirmed || data.working.length > agents.length);
  if (unconfirmed) messages.push("Execution unconfirmed. Recent evidence is missing.");
  if (!unavailable && !agents.length && !unconfirmed) {
    messages.push(data.dispatcher.state === "paused" ? "Automation paused." : "No agents working.");
  }
  const message = messages.join(" ");
  if (status.textContent !== message) status.textContent = message;
  next = !agents.length && !unavailable && !unconfirmed ? data.nextScheduledAt : null;
  tick();
});
setInterval(tick, 1000);
