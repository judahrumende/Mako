import { get, lastConfirmedJob, retainUnavailableJobs } from "./workspace-ui.js";
import { card, disclosure, label, meta } from "./workspace-library.js";

export function capacityNotice() {
  const title = label("");
  const evidence = meta("");
  const requirement = meta("");
  const options = disclosure("Compare hardware", evidence, requirement,
    meta("Laptop: keep the current machine at no purchase cost. It must stay awake and shares resources with your other apps."),
    meta("Mac mini: dedicated local capacity for an upfront cost. You still manage power, backups and updates."),
    meta("Server: a hosted machine can run independently of your laptop. Allow for recurring fees, data location, access controls and backups."),
    meta("Prices and performance gains are unknown. Test the same workload and get quotes before deciding. Archipelago won’t buy hardware or move your fleet."));
  const node = card(title, options);
  node.hidden = true;
  let expiry;
  function render(data) {
    clearTimeout(expiry);
    const dispatcher = data?.dispatcher;
    const run = dispatcher?.hardware;
    const until = dispatcher?.limitExpiresAt;
    const current = !data?.stale && !data?.partialAgents?.length && !dispatcher?.fleetPaused && until > Date.now();
    if ((!current || !run) && options.contains(document.activeElement)) {
      const heading = document.querySelector("main h1");
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
    node.hidden = !current;
    options.hidden = !current || !run;
    if (!current) return;
    expiry = setTimeout(() => render(null), until - Date.now());
    if (!run) {
      title.textContent = `${dispatcher.reason} No sustained hardware bottleneck confirmed.`;
      return;
    }
    const cpu = run.resource === "cpu";
    const metric = cpu ? "One-minute CPU load" : `Free ${run.resource}`;
    const unit = cpu ? "" : " MiB";
    const cause = cpu ? "High CPU load" : `Low ${run.resource}`;
    title.textContent = `${cause} has limited dispatch to one job for ${Math.floor((run.at - run.since) / 60_000)} min. Consider more capacity.`;
    evidence.textContent = `${run.checks} checks found delays despite throttling. ${run.overdue} jobs ready to start are at least a minute overdue. The oldest is ${Math.floor(run.oldestMs / 1000)} s late. This measures dispatch, not how quickly a Chief reviews work.`;
    const remedy = run.resource === "storage" ? "Free up disk space" : "Close other busy apps";
    requirement.textContent = `${metric}: ${Number(run.value.toFixed(2))}${unit}. ${remedy} first. To lift this limit, keep ${metric.toLowerCase()} ${cpu ? "below" : "at or above"} ${run.threshold}${unit}. This is a dispatch threshold, not a machine specification.`;
  }
  return { node, render };
}

export function confirmedRunning(job) {
  return job.state === "running" && job.fresh === true;
}

export function teamStatus(data) {
  if (!data || data.stale) return { label: "Status unavailable", live: false };
  if (!data.profile) return { label: data.partial ? "Status unavailable" : "Not set up", live: false };
  const running = data.active.filter(confirmedRunning);
  if (running.length) {
    const job = running[0];
    return { label: `${job.agentName} · ${job.activity || "Running"}`, shortLabel: `${job.agentName} · Running`, live: true };
  }
  if (data.active.some(job => job.state === "running")) return { label: "Execution unconfirmed", live: false };
  if (data.operation) return { label: "Agent setup in progress", live: false };
  if (!data.searchUnavailable && data.searchStatus?.state === "running") return { label: "Business discovery running", live: true };
  if (data.partial) return { label: "Some status unavailable", live: false };
  if (data.dispatcher?.fleetPaused) return { label: "Fleet paused", live: false };
  const queued = data.summary?.queued;
  if (queued > 0) return { label: `${queued} queued`, live: false };
  if (data.active.some(job => job.state === "queued")) return { label: "Work queued", live: false };
  if (data.summary?.review > 0) return { label: `Idle · ${data.summary.review} to review`, live: false };
  if (data.paused) return { label: "Chief paused", live: false };
  const finished = data.summary?.completed;
  if (finished > 0) return {
    label: data.summary.historyComplete ? `Idle · ${finished} completed in 7 days` : `Idle · ${finished} dated completions`,
    shortLabel: `Idle · ${finished} completed`, live: false,
  };
  return { label: "Idle", live: false };
}

export function dispatchLabel(dispatcher) {
  switch (dispatcher?.state) {
    case "available": return "Dispatcher available";
    case "manual": return "Manual job launches";
    case "paused": return "Dispatcher paused";
    default: return "Dispatcher status unknown";
  }
}

const overviewConsumers = new Map();
let observation;
let reading;
let followUp;
let timer;
let suspended = false;

function retainOverview(previous, current) {
  if (!previous) return current;
  const retained = { ...current };
  if (current.searchUnavailable) {
    retained.sources = previous.sources;
    retained.searchStatus = previous.searchStatus;
  }
  if (current.conversationsUnavailable) {
    retained.profile = previous.profile;
    for (const field of ["conversations", "archivedConversations", "conversationsNext", "archivedConversationsNext"]) retained[field] = previous[field];
  }
  if (current.chiefPresence?.state === "unavailable" && previous.chiefPresence) {
    retained.chiefPresence = { ...previous.chiefPresence, state: "unavailable", partial: true };
    retained.chiefOutputs = previous.chiefOutputs;
  }
  for (const field of ["active", "recent", "scheduled"]) {
    retained[field] = retainUnavailableJobs(previous[field], current[field], current.partialAgents);
  }
  return retained;
}

function scheduleOverview() {
  clearTimeout(timer);
  if (document.hidden || suspended || reading || !overviewConsumers.size) return;
  const delay = Math.min(...[...overviewConsumers.values()].map(interval => interval(observation)));
  timer = setTimeout(refreshChiefOverview, delay);
}

export function refreshChiefOverview({ afterCurrent = false } = {}) {
  clearTimeout(timer);
  if (reading) {
    if (!afterCurrent) return reading;
    return followUp ??= reading.then(() => {
      followUp = undefined;
      return refreshChiefOverview();
    });
  }
  reading = (async () => {
    try {
      const current = await get("/api/chief/overview");
      if (!observation || current.checkedAt >= observation.checkedAt) observation = retainOverview(observation, current);
    } catch {
      observation = observation ? { ...observation, stale: true, partial: true, searchUnavailable: true,
        summary: observation.summary && { ...observation.summary, complete: false },
        active: observation.active.map(lastConfirmedJob), recent: observation.recent.map(lastConfirmedJob),
        scheduled: observation.scheduled.map(lastConfirmedJob),
        chiefPresence: { ...observation.chiefPresence, state: "unconfirmed" } } : null;
    }
    return observation;
  })().then(data => {
    for (const listener of overviewConsumers.keys()) listener(data);
    return data;
  }).finally(() => { reading = undefined; scheduleOverview(); });
  return reading;
}

export function currentChiefOverview() {
  return reading ?? (observation === undefined ? refreshChiefOverview() : Promise.resolve(observation));
}

export function observeChiefOverview(listener, interval) {
  overviewConsumers.set(listener, interval);
  if (observation !== undefined) listener(observation);
  else void currentChiefOverview();
  scheduleOverview();
}

export function workingAgents(data, now = Date.now()) {
  return !data || data.stale ? [] : data.working.filter(job => job.expiresAt > now);
}

export const workingLabel = count => `${count} agent${count === 1 ? "" : "s"} working`;

export function observeWorking(listener) {
  let deadline;
  function update(data) {
    clearTimeout(deadline);
    const now = Date.now();
    const agents = workingAgents(data, now);
    if (agents.length) {
      const expiresAt = Math.min(...agents.map(job => job.expiresAt));
      deadline = setTimeout(() => update(data), expiresAt - now);
    }
    listener(agents, data);
  }
  observeChiefOverview(update, data => data?.working.length ? 1500 : 5000);
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearTimeout(timer);
    else if (overviewConsumers.size) void refreshChiefOverview();
  });
  window.addEventListener("focus", () => { if (!document.hidden && overviewConsumers.size) void refreshChiefOverview(); });
  window.addEventListener("pagehide", () => { suspended = true; clearTimeout(timer); });
  window.addEventListener("pageshow", event => {
    suspended = false;
    if (event.persisted && overviewConsumers.size) void refreshChiefOverview({ afterCurrent: true });
  });
}
