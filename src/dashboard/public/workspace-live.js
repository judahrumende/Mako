import { screenPath } from "./workspace-screen.js";
import { selectedBusiness, onBusinessChange } from "./workspace-live-business.js";
import { connectivityNotice } from "./workspace-connectivity.js";
import "./workspace-watchlist.js";
import "./workspace-live-feed.js";
import { capacityNotice, observeWorking, workingAgents } from "./workspace-activity.js";
import "./workspace-portfolio.js";
import "./workspace-live-fullscreen.js";
import { label, meta, stack, timeline } from "./workspace-library.js";
import { executionPresentation } from "./workspace-run-activity.js";
import { agentAvatar, agentSetupEmpty, el, get, jobPath, link, recordedTime, retainJobEvidence, workspaceIcon } from "./workspace-ui.js";

const setup = document.getElementById("live-setup");
const capacity = capacityNotice(document.getElementById("live-fullscreen"));
setup.before(connectivityNotice(), capacity.node);
const layout = document.getElementById("live-layout");
const list = document.getElementById("working-agents");
const status = document.getElementById("working-status");
const countdown = document.getElementById("working-time");
const rows = new Map();
let overview;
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
    if (!elapsed.hidden) elapsed.textContent = job.startedAt == null ? "—" : duration(now - job.startedAt);
  }
  countdown.textContent = next > now ? `Next scheduled job in ${duration(next - now)}` : "";
}

function steps(events) {
  return timeline(events.map(event => [
    event.kind === "tool" ? `Tool · ${event.label}` : event.label,
    event.kind === "warning" ? "attention" : "waiting",
    [recordedTime(event.at), event.status, event.detail, event.stale && "Last confirmed"].filter(Boolean).join(" · "),
  ]));
}

function renderEvidence(body, record, stale) {
  const { events, result, notices, subagents, subagentsStale, state } = executionPresentation(record, { stale });
  const content = notices.map(text => meta(text));
  if (state === "unconfirmed") content.push(meta("Execution unconfirmed."));
  if (result.text) content.push(stack(label(result.qualifier || "Committed result"), el("p", "", result.text)));
  content.push(steps(events.filter(event => !event.subagentId && !event.observation)));
  for (const child of subagents) {
    const status = child.status === "running" && (subagentsStale || state === "unconfirmed")
      ? "Status unconfirmed" : child.status;
    content.push(stack(label(`Subagent · ${child.title}`), meta(status), steps(child.activity)));
  }
  if (record.sources.length) {
    content.push(label("Sources"));
    for (const source of record.sources) {
      const evidence = source.attempts.some(attempt => attempt.status === "cited") ? "Cited"
        : source.attempts.some(attempt => attempt.status === "read") ? "Read" : "Discovered";
      content.push(el("div", "", label(source.title), meta(`${evidence} · ${source.url}`)));
    }
  }
  body.replaceChildren(...content);
}

function workingRow(job) {
  const avatar = current => agentAvatar({ id: current.agentId, name: current.agentName, avatar: current.avatar });
  const action = meta(job.activity);
  const elapsed = el("span", "live-elapsed");
  const name = label("");
  const dot = el("span", "ws-working-dot");
  const toggle = el("button", "live-agent", avatar(job), dot, name,
    action, elapsed, workspaceIcon("next", "ws-run-chevron"));
  const path = jobPath(job.agentId, job.id);
  const inspect = link("", path, "button button-quiet");
  const notice = meta("Checking activity…");
  const body = stack();
  body.tabIndex = 0;
  body.setAttribute("role", "region");
  const watch = link("View agent screen", screenPath(job.agentId, job.id), "button button-quiet");
  const panel = el("div", "live-inspection", inspect, watch, notice, body);
  const node = el("div", "", toggle, panel);
  let reading = false;
  let confirmed = true;
  let record;
  async function refresh() {
    if (reading || panel.hidden || document.hidden || !confirmed) return;
    reading = true;
    let stale = false;
    try {
      const current = await get(`/api${path}`);
      if (current.agentId !== job.agentId || current.id !== job.id) throw new Error("Job scope changed");
      record = retainJobEvidence(record, current);
      notice.textContent = confirmed ? "" : `Last confirmed ${recordedTime(record.checkedAt)}.`;
    } catch {
      stale = true;
      notice.textContent = `Evidence unavailable.${record ? ` Last confirmed ${recordedTime(record.checkedAt)}.` : ""} Retrying…`;
    } finally {
      reading = false;
    }
    if (record && node.isConnected) renderEvidence(body, record, stale || !confirmed);
  }
  panel.hidden = true;
  toggle.setAttribute("aria-expanded", "false");
  toggle.addEventListener("click", () => {
    panel.hidden = !panel.hidden;
    toggle.setAttribute("aria-expanded", String(!panel.hidden));
    void refresh();
  });
  function update(current, active = true) {
    confirmed = active;
    dot.hidden = elapsed.hidden = !active;
    if (job.agentName !== current.agentName || job.avatar !== current.avatar) toggle.firstElementChild.replaceWith(avatar(current));
    if (name.textContent !== current.agentName) {
      name.textContent = current.agentName;
      inspect.textContent = `Open ${current.agentName}’s job`;
      body.setAttribute("aria-label", `${current.agentName}’s activity`);
    }
    job = current;
    action.textContent = active ? job.activity : "Execution unconfirmed";
    toggle.title = `${job.agentName} · ${action.textContent}`;
    if (active) void refresh();
    else {
      notice.textContent = record ? `Last confirmed ${recordedTime(record.checkedAt)}.` : "Evidence unavailable.";
      if (record) renderEvidence(body, record, true);
    }
  }
  return { node, elapsed, get job() { return job; }, get expanded() { return !panel.hidden; }, update };
}

function executionUnconfirmed(job) {
  const sameJob = candidate => candidate.agentId === job.agentId && candidate.id === job.id;
  return overview.stale || overview.partialAgents.includes(job.agentId)
    || overview.working.some(sameJob)
    || overview.active.some(candidate => sameJob(candidate) && candidate.state === "running" && !candidate.fresh);
}

function renderRows(agents, scoped) {
  const current = new Map(agents.map(job => [job.agentId, job.id]));
  for (const [id, row] of rows) {
    if (current.get(id) === row.job.id) continue;
    if (!current.has(id) && row.expanded && scoped(row.job) && executionUnconfirmed(row.job)) {
      row.update(row.job, false);
      continue;
    }
    if (row.node.contains(document.activeElement)) {
      const heading = document.getElementById("working-title");
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
    row.node.remove();
    rows.delete(id);
  }
  agents.forEach((job, index) => {
    let row = rows.get(job.agentId);
    if (!row) {
      row = workingRow(job);
      rows.set(job.agentId, row);
      list.insertBefore(row.node, list.children[index] ?? null);
    }
    row.update(job);
  });
}

function renderWorking(working, data) {
  overview = data;
  const business = selectedBusiness();
  capacity.render(business === null ? data : null);
  const scoped = job => business === null || (business !== "chief-of-staff" && job.agentId === business);
  const agents = working.filter(scoped);
  const empty = data && !data.stale && !data.partialAgents.length && !data.dispatcher.agents.length;
  if (empty && !setup.firstChild) setup.append(agentSetupEmpty());
  if (empty && layout.contains(document.activeElement)) setup.querySelector("a").focus();
  layout.hidden = Boolean(empty);
  if (!empty) setup.replaceChildren();
  renderRows(agents, scoped);
  const messages = [];
  const dispatcher = data?.dispatcher.agents.find(scoped);
  const unavailable = !data || data.stale || (business === null ? data.partialAgents.length : !dispatcher);
  if (unavailable) {
    const checked = recordedTime(data?.checkedAt);
    messages.push(`Activity unavailable${agents.length ? " for some agents" : ""}.${checked ? ` Last checked ${checked}.` : ""} Retrying…`);
  }
  const unconfirmed = data && !data.stale && ((business === null ? data.summary.unconfirmed : dispatcher?.unconfirmed)
    || data.working.filter(scoped).length > agents.length);
  if (unconfirmed) messages.push("Execution unconfirmed. Recent evidence is missing.");
  if (!unavailable && !agents.length && !unconfirmed) {
    const state = business === null ? data.dispatcher.state : dispatcher.state;
    messages.push(state === "paused" ? "Automation paused." : "No agents working.");
  }
  const message = messages.join(" ");
  if (status.textContent !== message) status.textContent = message;
  next = !agents.length && !unavailable && !unconfirmed
    ? (business === null ? data.nextScheduledAt : dispatcher?.nextScheduledAt) : null;
  tick();
}
observeWorking(renderWorking);
onBusinessChange(() => renderWorking(workingAgents(overview), overview));
setInterval(tick, 1000);
