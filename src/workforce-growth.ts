export type WorkforceAgent = {
  id: string;
  state: "running" | "paused" | "queued" | "idle" | "unavailable" | "retired";
  fresh: boolean;
  blockers: readonly WorkforceBlocker[];
};

export type WorkforceBlocker = {
  kind: "pause" | "provider-missing" | "provider-unavailable" | "stale-execution" | "profile-unavailable";
  reason: string;
};

const dayMs = 86_400_000;
const stages = [
  { day: 0, target: 1 },
  { day: 1, target: 25 },
  { day: 3, target: 100 },
  { day: 5, target: 250 },
  { day: 7, target: 500 },
  { day: 10, target: 1_000 },
  { day: 14, target: 2_000 },
  { day: 18, target: 3_000 },
  { day: 22, target: 4_000 },
  { day: 26, target: 5_000 },
] as const;

export function workforceGrowth({ startedAt, checkedAt, agents }: {
  startedAt: number | null;
  checkedAt: number;
  agents: readonly WorkforceAgent[];
}) {
  const identities = new Map(agents.map(agent => [agent.id, agent]));
  const observed = [...identities.values()];
  const retired = observed.filter(agent => agent.state === "retired").length;
  const current = observed.length - retired;
  const active = observed.filter(agent => agent.state === "running" && agent.fresh).length;
  const queued = observed.filter(agent => agent.state === "queued").length;
  const idle = observed.filter(agent => agent.state === "idle").length;
  const suspendedAgents = observed.filter(agent => agent.state === "paused");
  const unavailableAgents = observed.filter(agent =>
    agent.state === "unavailable" || agent.state === "running" && !agent.fresh);
  const validStart = startedAt !== null && Number.isSafeInteger(startedAt) && startedAt > 0 && startedAt <= checkedAt;
  const day = validStart ? Math.floor((checkedAt - startedAt) / dayMs) : null;
  const stage = day === null ? null : stages.filter(item => item.day <= day).at(-1) ?? null;
  const next = day === null ? stages[0] : stages.find(item => item.day > day);
  const dueAt = (item: typeof stages[number]) => validStart ? startedAt + item.day * dayMs : null;
  const suspendedReasons = new Map<string, number>();
  for (const agent of suspendedAgents) {
    const reasons = agent.blockers.filter(({ kind }) => kind === "pause").map(({ reason }) => reason);
    for (const reason of reasons.length ? reasons : ["The suspension reason is not recorded."]) {
      suspendedReasons.set(reason, (suspendedReasons.get(reason) ?? 0) + 1);
    }
  }
  const unavailableReasons = new Map<string, number>();
  for (const agent of unavailableAgents) {
    const blockers = agent.blockers.filter(({ kind }) =>
      kind === "provider-unavailable" || kind === "stale-execution" || kind === "profile-unavailable");
    for (const { reason } of blockers.length ? blockers : [{
      reason: agent.state === "running"
        ? "Running work has no fresh execution evidence."
        : "Operating state could not be confirmed.",
    }]) unavailableReasons.set(reason, (unavailableReasons.get(reason) ?? 0) + 1);
  }
  const blockedReasons = new Map<string, number>();
  for (const agent of observed) {
    for (const { reason } of agent.blockers.filter(({ kind }) => kind === "provider-missing")) {
      blockedReasons.set(reason, (blockedReasons.get(reason) ?? 0) + 1);
    }
  }
  const shortfallReasons: string[] = [];
  if (stage && stage.target > current) {
    const gap = stage.target - current;
    shortfallReasons.push(`The day ${stage.day} target is short by ${gap.toLocaleString("en-AU")} stored identities; no per-identity recruitment blocker is recorded.`);
  } else if (!validStart) {
    shortfallReasons.push("The launch date is unavailable, so schedule shortfall cannot be assessed.");
  }
  for (const [reason, count] of suspendedReasons) {
    shortfallReasons.push(`${count.toLocaleString("en-AU")} stored ${count === 1 ? "identity is" : "identities are"} suspended: ${reason}`);
  }
  const pauseReasons = new Map<string, number>();
  for (const agent of observed) {
    for (const { reason } of agent.blockers.filter(({ kind }) => kind === "pause")) {
      pauseReasons.set(reason, (pauseReasons.get(reason) ?? 0) + 1);
    }
  }
  for (const [reason, count] of pauseReasons) {
    const suspendedCount = suspendedReasons.get(reason) ?? 0;
    const otherCount = count - suspendedCount;
    if (otherCount > 0) {
      shortfallReasons.push(`${otherCount.toLocaleString("en-AU")} stored ${otherCount === 1 ? "identity has" : "identities have"} a recorded pause: ${reason}`);
    }
  }
  for (const [reason, count] of unavailableReasons) {
    shortfallReasons.push(`${count.toLocaleString("en-AU")} stored ${count === 1 ? "identity does" : "identities do"} not have confirmed operating state: ${reason}`);
  }
  for (const [reason, count] of blockedReasons) {
    shortfallReasons.push(`${count.toLocaleString("en-AU")} stored ${count === 1 ? "identity is" : "identities are"} blocked from new work: ${reason}`);
  }
  return {
    startedAt,
    checkedAt,
    day,
    stage: stage ? { ...stage, dueAt: dueAt(stage) } : null,
    nextStage: next ? { ...next, dueAt: dueAt(next) } : null,
    counts: {
      stored: observed.length, current, active, idle, queued, suspended: suspendedAgents.length,
      unavailable: unavailableAgents.length, retired,
    },
    shortfall: stage ? Math.max(0, stage.target - current) : null,
    shortfallReasons,
    capacity: {
      observedActive: active,
      status: "unverified" as const,
      reason: "Stored identities do not establish safe live capacity.",
    },
    retirementHistory: {
      tracked: true as const,
      reason: "Retired identities are retained in the Team history and excluded from current targets.",
    },
  };
}
