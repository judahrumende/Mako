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
