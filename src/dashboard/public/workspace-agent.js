import { agentIdFromLocation } from "./workspace-agent-id.js";
import { agentAvatar, agentPath, agentStatus, badge, el, get, jobPath, jobStatus, jobTime, link, recordedTime, primary, quiet, row, rowList, setCurrent } from "./workspace-ui.js";
import { agentCardSection, agentJobRow, agentRole, agentScope, dispatchLabel } from "./workspace-agent-cards.js";

const id = agentIdFromLocation();
const params = new URLSearchParams(location.search);
const tabs = [
  ["overview", "Overview", ["agent-overview", "agent-activity"]],
  ["jobs", "Jobs", ["recent-work", "reviews", "agent-schedule"]],
  ["files", "Files", ["workspace"]],
  ["settings", "Settings", ["providers", "agent-workflows"]],
  ["money", "Money", ["money"]],
];

const anchor = location.hash.slice(1);
const chosen = tabs.find(([key]) => key === params.get("tab"))
  ?? tabs.find(([, , panels]) => panels.includes(anchor === "providers-title" ? "providers" : anchor))
  ?? tabs[0];
const $ = selector => document.getElementById(selector);

function path(tab) {
  const base = agentPath(id);
  const marker = base.includes("?") ? "&" : "?";
  return `${base}${marker}tab=${tab}`;
}

function refreshContent(container, ...nodes) {
  if (container.childNodes.length === nodes.length &&
      nodes.every((node, index) => node.isEqualNode(container.childNodes[index]))) return;
  const focused = container.contains(document.activeElement) ? document.activeElement : null;
  container.replaceChildren(...nodes);
  if (focused?.href) {
    [...container.querySelectorAll("a")].find(item =>
      item.href === focused.href && item.textContent === focused.textContent)?.focus({ preventScroll: true });
  }
}

if (id) {
  const schedule = el("section", "fleet-card agent-section");
  schedule.id = "agent-schedule";
  $("recent-work").after(schedule);
  $("agent-tabs").replaceChildren(...tabs.map(([key, label, panels]) => {
    for (const panel of panels) $(panel).hidden = key !== chosen[0];
    const item = link(label, path(key));
    return key === chosen[0] ? setCurrent(item) : item;
  }).filter(Boolean));
  const crumb = link("Back to Agents", "/agents", "ws-breadcrumb");
  $("agent-content").prepend(crumb);
  const title = $("page-title");
  const state = $("agent-state");
  const header = title.parentElement;
  const avatar = el("div", "ws-agent-profile-avatar");
  const role = el("p");
  const activity = el("p");
  const scope = el("p", "ws-meta");
  const dispatch = el("p", "ws-meta");
  const actions = el("div", "ws-actions");
  header.append(el("div", "ws-agent-profile",
    el("div", "ws-agent-profile-identity", avatar, el("div", "", title, state, role, activity)),
    el("div", "ws-agent-profile-meta", scope, dispatch), actions));
  const justCreated = params.get("created") === "1";
  let revision = 0;
  let chiefAvatar;
  document.addEventListener("workspace:agent", async event => {
    const current = ++revision;
    const agent = event.detail;
    const credential = agent.credentials.find(item => item.provider === agent.missingPrimaryKey) ?? agent.credentials[0];
    const chatGpt = credential?.provider === "chatgpt";
    const providerName = credential?.provider === "openai" ? "OpenAI API" : chatGpt ? "ChatGPT" : "OpenRouter";
    const setupNeeded = !credential?.configured;
    const hold = agent.reviews.length > 0 || agent.usageReviews.length > 0;
    const first = id === "chief-of-staff" && !agent.jobs.length;
    const run = `/jobs/new?agent=${encodeURIComponent(id)}${first ? "&first=1" : ""}`;
    const needsFirstCheck = first && !agent.connectionCheckedAt;
    const next = hold ? link("Review outstanding items", `${path("jobs")}#reviews`, primary)
      : agent.state === "paused" ? link("Open settings", path("settings"), primary)
      : setupNeeded || needsFirstCheck ? link(setupNeeded ? "Fix connection" : "Check connection", `${path("settings")}#providers`, primary)
      : link(first ? "Review first job" : justCreated ? "Give it a job" : "Run a job", run, primary);
    refreshContent(actions, next);
    refreshContent(avatar, agentAvatar(agent, chiefAvatar));
    role.textContent = agentRole(agent);
    refreshContent(schedule, el("div", "ws-section-head", el("h2", "", "Schedules"),
      badge(agent.unattended ? "Automatic dispatch eligible" : "Manual")),
      rowList(agent.schedules.map(item => row({
        title: item.id, subtitle: item.enabled ? `Next due ${recordedTime(item.nextDueAt) ?? "time unavailable"}` : "Paused",
      })), "No recurring jobs are scheduled."));
    const [fleet, records, team] = await Promise.all([
      get("/api/agents").catch(() => null),
      get(`/api/jobs?agent=${encodeURIComponent(id)}`).catch(() => null),
      get("/api/chief/overview").catch(() => null),
    ]);
    if (current !== revision) return;
    const summary = fleet?.agents.find(item => item.id === id);
    const dispatcher = team?.dispatcher?.agents.find(item => item.agentId === id);
    if (id === "chief-of-staff" && team?.profile) chiefAvatar = team.profile.avatar;
    refreshContent(avatar, agentAvatar(agent, chiefAvatar));
    scope.textContent = agentScope(summary ?? agent) ?? "Scope unavailable";
    dispatch.textContent = `Local workspace · ${dispatchLabel(dispatcher)}`;
    const jobs = agent.jobs.map(job => ({ ...job, ...records?.jobs.find(item => item.id === job.id) }));
    const active = jobs.find(job => job.state === "running") ?? team?.active?.find(job => job.agentId === id && job.state === "running");
    const finished = jobs.filter(job => ["succeeded", "failed"].includes(job.state))
      .sort((a, b) => (new Date(b.finishedAt ?? 0).getTime() || 0) - (new Date(a.finishedAt ?? 0).getTime() || 0));
    const latest = finished[0];
    const outputs = finished.filter(job => job.state === "succeeded" && job.output?.trim());
    const queued = jobs.filter(job => job.state === "queued").sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt));
    const status = agentStatus({ needsKey: Boolean(agent.missingPrimaryKey), attentionCount: Number(hold),
      ...agent, ...summary, fresh: active?.fresh ?? agent.fresh, activity: active?.activity });
    state.className = status.className;
    state.removeAttribute("data-state");
    state.dataset.tone = status.dataset.tone ?? "neutral";
    state.textContent = status.textContent;
    const lastActivity = Math.max(0, ...jobs.flatMap(job => [job.lastEventAt, job.finishedAt, job.startedAt]
      .filter(value => value !== null && value !== undefined).map(value => new Date(value).getTime()).filter(Number.isFinite)),
    ...(id === "chief-of-staff" && team?.chiefPresence?.lastActivityAt ? [team.chiefPresence.lastActivityAt] : []));
    activity.textContent = lastActivity ? `Last recorded activity ${recordedTime(lastActivity)}` : "";
    const jobRow = job => agentJobRow(id, job);
    const output = outputs[0]?.output.trim().split(/\r?\n/u).filter(Boolean).slice(0, 3).join(" ").slice(0, 320);
    const notice = setupNeeded || needsFirstCheck
      ? el("section", "ws-agent-card ws-agent-review-card ws-stack-small", el("h2", "", setupNeeded ? "Connection required" : "Check the connection"),
        el("p", "", `${providerName} ${setupNeeded ? "needs setup before this agent can use it." : "is configured but has not been checked."}`),
        link("Manage connection", `${path("settings")}#providers`)) : null;
    const overview = el("div", "ws-agent-overview-cards",
      justCreated ? el("section", "ws-agent-card ws-stack-small", el("h2", "", "Agent created"),
        el("p", "", "Your agent has been saved. Review its connection and give it a job when you’re ready.")) : null,
      hold ? el("section", "ws-agent-card ws-agent-review-card ws-stack-small",
        el("h2", "", "Needs your review"), badge("Waiting for you", "warn"),
        el("p", "", "Review outstanding jobs or model charges before further work."), link("Open reviews", `${path("jobs")}#reviews`)) : null,
      active ? agentCardSection("Current job", rowList([jobRow(active)], ""))
        : agent.state === "running" ? agentCardSection("Current job", el("p", "ws-meta", "Current job details unavailable.")) : null,
      latest && !outputs.includes(latest) ? agentCardSection("Latest result", el("div", "",
        rowList([jobRow(latest)], ""), el("p", "ws-meta", latest.state === "failed" ? "Open the job to inspect the recorded failure." : "No result text recorded.")),
        link("Open result", jobPath(id, latest.id))) : null,
      agentCardSection("Recent outputs", el("div", "",
        rowList(outputs.slice(0, 3).map(job => agentJobRow(id, job, { output: true })), jobs.length === 20 ? "No outputs in recent jobs." : "No outputs yet."),
        output ? el("p", "ws-agent-result-preview", output) : null), link("View jobs", path("jobs"))),
      agentCardSection("Next", queued.length ? rowList(queued.slice(0, 3).map(jobRow), "") :
        el("p", "ws-meta", summary?.nextJobAt ? `Next job ${recordedTime(summary.nextJobAt) ?? "time unavailable"}` : "No future job recorded."), link("View jobs and schedules", path("jobs"))),
      notice,
      el("p", "ws-meta", `${!records || records.partial?.length || !dispatcher || !summary ? "Some agent activity could not be checked · " : ""}Last checked ${recordedTime(Date.now())}`),
      first ? link("Preview first job", run, quiet) : null);
    refreshContent($("agent-overview"), overview);
    const list = $("job-list");
    for (const [index, entry] of [...list.children].entries()) {
      const job = jobs[index];
      if (!job) continue;
      const marker = entry.querySelector(".job-state");
      const label = jobStatus(job);
      marker.className = label.className;
      marker.textContent = label.textContent;
      marker.dataset.tone = label.dataset.tone ?? "neutral";
      entry.querySelector(".finance-muted").textContent = jobTime(job);
    }
    $("usage-warning").href = `${path("jobs")}#reviews`;
  });
}
