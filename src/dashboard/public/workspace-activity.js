import { get } from "./workspace-ui.js";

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
    const lastConfirmed = previous[field]?.filter(job => current.partialAgents?.includes(job.agentId)) ?? [];
    if (lastConfirmed.length) {
      const currentKeys = new Set(current[field].map(job => `${job.agentId}/${job.id}`));
      retained[field] = [...current[field], ...lastConfirmed.filter(job => !currentKeys.has(`${job.agentId}/${job.id}`)).map(unconfirmedJob)];
    }
  }
  return retained;
}

const unconfirmedJob = job => job.state === "running" ? { ...job, fresh: false, activity: "Last activity unconfirmed" } : job;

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
        active: observation.active.map(unconfirmedJob), chiefPresence: { ...observation.chiefPresence, state: "unconfirmed" } } : null;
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
