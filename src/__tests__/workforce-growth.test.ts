import { afterEach, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { getAgentRoster } from "../dashboard/agent-service.js";
import { agentDirectory, createConfiguredAgent, stateFile } from "../local-config.js";
import { pauseFleet } from "../state/fleet-state.js";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { workforceGrowth, type WorkforceAgent } from "../workforce-growth.js";

const launchAt = Date.UTC(2026, 0, 1);

function agent(id: string, state: WorkforceAgent["state"], fresh = false, blockers: WorkforceAgent["blockers"] = []): WorkforceAgent {
  return { id, state, fresh, blockers };
}

it("counts stored identities once and separates observed work from readiness", () => {
  const result = workforceGrowth({
    startedAt: launchAt,
    checkedAt: launchAt,
    agents: [
      agent("chief-of-staff", "running", true),
      agent("idle-worker", "idle"),
      agent("queued-worker", "queued", false, [{ kind: "provider-missing", reason: "A required provider connection is missing." }]),
      agent("paused-worker", "paused", false, [{ kind: "pause", reason: "Fleet automation is paused." }]),
      agent("broken-profile", "unavailable", false, [{ kind: "profile-unavailable", reason: "Agent profile or job state could not be confirmed." }]),
      agent("unconfirmed-job", "running"),
      agent("chief-of-staff", "running", true),
    ],
  });

  expect(result).toMatchObject({
    startedAt: launchAt,
    day: 0,
    stage: { day: 0, target: 1, dueAt: launchAt },
    nextStage: { day: 1, target: 25, dueAt: launchAt + 86_400_000 },
    counts: { stored: 6, active: 1, idle: 1, queued: 1, suspended: 1, unavailable: 2, retired: null },
    shortfall: 0,
    capacity: {
      observedActive: 1,
      status: "unverified",
      reason: "Stored identities do not establish safe live capacity.",
    },
    retirementHistory: {
      tracked: false,
      reason: "Retired workforce identities are not recorded.",
    },
  });
  expect(result.shortfallReasons).toContain("1 stored identity is suspended: Fleet automation is paused.");
  expect(result.shortfallReasons).toContain(
    "1 stored identity does not have confirmed operating state: Agent profile or job state could not be confirmed.",
  );
  expect(result.shortfallReasons).toContain(
    "1 stored identity does not have confirmed operating state: Running work has no fresh execution evidence.",
  );
  expect(result.shortfallReasons).toContain(
    "1 stored identity is blocked from new work: A required provider connection is missing.",
  );
  expect(result.retirementHistory).toEqual({
    tracked: false,
    reason: "Retired workforce identities are not recorded.",
  });
});

it("uses the approved launch-to-day-26 schedule and reports a numeric gap", () => {
  const agents = Array.from({ length: 25 }, (_, index) => agent(`worker-${index}`, "idle"));
  const result = workforceGrowth({
    startedAt: launchAt,
    checkedAt: launchAt + 26 * 86_400_000,
    agents,
  });

  expect(result).toMatchObject({
    day: 26,
    stage: { day: 26, target: 5_000, dueAt: launchAt + 26 * 86_400_000 },
    counts: { stored: 25, active: 0, idle: 25, queued: 0, suspended: 0, unavailable: 0, retired: null },
    shortfall: 4_975,
  });
  expect(result.shortfallReasons).toContain(
    "The day 26 target is short by 4,975 stored identities; no per-identity recruitment blocker is recorded.",
  );
});

it("includes every accepted target day without interpolating unstated milestones", () => {
  const schedule = [
    [0, 1], [1, 25], [3, 100], [5, 250], [7, 500],
    [10, 1_000], [14, 2_000], [18, 3_000], [22, 4_000], [26, 5_000],
  ];
  for (const [day, target] of schedule) {
    const result = workforceGrowth({
      startedAt: launchAt,
      checkedAt: launchAt + day * 86_400_000,
      agents: [],
    });
    expect(result.stage).toMatchObject({ day, target });
  }
});

it("does not start the schedule without a valid Chief launch timestamp", () => {
  const result = workforceGrowth({
    startedAt: null,
    checkedAt: launchAt,
    agents: [agent("worker", "idle")],
  });

  expect(result).toMatchObject({
    startedAt: null,
    day: null,
    stage: null,
    nextStage: { day: 0, target: 1, dueAt: null },
    counts: { stored: 1, active: 0, idle: 1, queued: 0, suspended: 0, unavailable: 0, retired: null },
    shortfall: null,
  });
  expect(result.shortfallReasons).toContain("The launch date is unavailable, so schedule shortfall cannot be assessed.");
});

let home: string;

afterEach(() => {
  vi.unstubAllEnvs();
  if (home) rmSync(home, { recursive: true, force: true });
});

it("exposes one read-only schedule through the normal fleet roster service", async () => {
  home = mkdtempSync(path.join(tmpdir(), "workforce-growth-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  await createConfiguredAgent({
    id: "chief-of-staff",
    name: "Chief of Staff",
    instructions: "Local fixture only.",
    openRouterKey: "fixture-no-network",
  });

  const roster = await getAgentRoster("");
  expect(roster.workforce).toMatchObject({
    counts: { stored: 1, active: 0, idle: 1, queued: 0, suspended: 0, unavailable: 0, retired: null },
    stage: { day: 0, target: 1 },
    capacity: { status: "unverified" },
    retirementHistory: { tracked: false },
  });
  expect(roster.agents.filter(agent => agent.id === "chief-of-staff")).toHaveLength(1);
});

it("keeps pause and provider blockers distinct through the roster service", async () => {
  home = mkdtempSync(path.join(tmpdir(), "workforce-growth-blockers-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  await createConfiguredAgent({
    id: "chief-of-staff",
    name: "Chief of Staff",
    instructions: "Local fixture only.",
    openRouterKey: "fixture-no-network",
  });
  pauseFleet(true);
  const key = path.join(agentDirectory("chief-of-staff"), "credentials", "openrouter.key");
  rmSync(key);

  const missingKey = await getAgentRoster("");
  expect(missingKey.workforce.shortfallReasons).toContain(
    "1 stored identity is suspended: Fleet automation is paused.",
  );
  expect(missingKey.workforce.shortfallReasons).toContain(
    "1 stored identity is blocked from new work: A required provider connection is missing.",
  );

  rmSync(key.replace(/\/openrouter\.key$/, ""), { recursive: true });
  writeFileSync(key.replace(/\/openrouter\.key$/, ""), "unsafe");
  const unavailableProvider = await getAgentRoster("");
  expect(unavailableProvider.agents.find(agent => agent.id === "chief-of-staff")?.state).toBe("unavailable");
  expect(unavailableProvider.workforce.shortfallReasons).toContain(
    "1 stored identity has a recorded pause: Fleet automation is paused.",
  );
  expect(unavailableProvider.workforce.shortfallReasons).toContain(
    "1 stored identity does not have confirmed operating state: Provider availability could not be confirmed.",
  );
});

it("reports missing state and rebuilds the census after a service restart", async () => {
  home = mkdtempSync(path.join(tmpdir(), "workforce-growth-recovery-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  await createConfiguredAgent({
    id: "chief-of-staff",
    name: "Chief of Staff",
    instructions: "Local fixture only.",
    openRouterKey: "fixture-no-network",
  });
  const state = stateFile(path.join(home, "agents", "chief-of-staff"));
  const savedState = path.join(home, "saved-state.db");
  copyFileSync(state, savedState);
  rmSync(state);

  const unavailable = await getAgentRoster("");
  expect(unavailable.workforce).toMatchObject({
    counts: { stored: 1, active: 0, idle: 0, suspended: 0, unavailable: 1 },
    stage: null,
    retirementHistory: { tracked: false },
  });
  expect(unavailable.workforce.shortfallReasons).toContain(
    "The launch date is unavailable, so schedule shortfall cannot be assessed.",
  );

  copyFileSync(savedState, state);
  const serviceUrl = new URL("../dashboard/agent-service.ts", import.meta.url).href;
  const restartedRoster = `const { getAgentRoster } = await import(${JSON.stringify(serviceUrl)}); process.stdout.write(JSON.stringify(await getAgentRoster("")));`;
  const recovered = JSON.parse(execFileSync(process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", restartedRoster], { encoding: "utf8" }));
  expect(recovered.workforce).toMatchObject({
    counts: { stored: 1, active: 0, idle: 1, suspended: 0, unavailable: 0 },
    stage: { day: 0, target: 1 },
    shortfall: 0,
  });
});

it("counts 5,000 stored profile identities without treating them as live capacity", async () => {
  home = mkdtempSync(path.join(tmpdir(), "workforce-growth-scale-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  await createConfiguredAgent({
    id: "chief-of-staff",
    name: "Chief of Staff",
    instructions: "Local fixture only.",
    openRouterKey: "fixture-no-network",
  });
  const launchAt = Date.now() - 26 * 86_400_000;
  const chiefProfile = path.join(home, "agents", "chief-of-staff", "agent.json");
  const chief = JSON.parse(readFileSync(chiefProfile, "utf8"));
  writeFileSync(chiefProfile, JSON.stringify({ ...chief, createdAt: launchAt }), { mode: 0o600 });

  const root = path.join(home, "agents");
  for (let index = 0; index < 4_999; index++) {
    const id = `workforce-${index.toString(36).padStart(4, "0")}`;
    const directory = path.join(root, id);
    mkdirSync(directory, { mode: 0o700 });
    writeFileSync(path.join(directory, "agent.json"), JSON.stringify({
      name: id,
      instructions: "Disposable profile-only identity.",
      keyEnv: `ARCHIPELAGO_KEY_${id.toUpperCase().replaceAll("-", "_")}`,
      providerChain: ["openrouter"],
      dailyLimitNanos: 1,
      lifetimeLimitNanos: 1,
      maxTurns: 1,
      maxJobTokens: 1,
      maxJobMs: 1,
      maxJobRetries: 0,
      createdAt: launchAt,
    }), { mode: 0o600 });
  }

  const roster = await getAgentRoster("");
  expect(roster.workforce).toMatchObject({
    day: 26,
    stage: { day: 26, target: 5_000 },
    counts: { stored: 5_000, active: 0, idle: 1, queued: 0, suspended: 0, unavailable: 4_999, retired: null },
    shortfall: 0,
    capacity: {
      observedActive: 0,
      status: "unverified",
      reason: "Stored identities do not establish safe live capacity.",
    },
  });
  expect(roster.agents.filter(agent => agent.id === "chief-of-staff")).toHaveLength(1);
  expect(roster.agents.filter(agent => agent.state === "unavailable")).toHaveLength(4_999);
  expect(roster.workforce.retirementHistory).toMatchObject({
    tracked: false,
    reason: "Retired workforce identities are not recorded.",
  });
});
