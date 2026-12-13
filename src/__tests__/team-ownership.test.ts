import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { agentDirectory, createConfiguredAgent, loadAgent, setUnattended } from "../local-config.js";
import { submitAutomaticAgentMessage } from "../conversations/conversation-admission.js";
import { withConversationAgent } from "../conversations/conversation-records.js";
import { delegateWork, reconcileDelegations } from "../conversations/delegation-service.js";
import { agentConversation, agentConversations } from "../conversations/history.js";
import { fileWorkScope, type FileWorkScope } from "../state/conversation-files.js";
import { JobStore, conversationJobKind, conversationJobPrefix } from "../state/jobs.js";
import { work } from "../agent/worker.js";
import { delegationTools } from "../agent/delegation-tools.js";
import { liveFeed } from "../dashboard/live-feed.js";
import type Database from "better-sqlite3";
import * as teams from "../team-ownership.js";

const chief = "chief-of-staff";
let home: string;

beforeEach(async () => {
  home = mkdtempSync(path.join(tmpdir(), "team-ownership-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
  for (const id of [chief, "alpha", "beta", "north", "south"]) {
    await createConfiguredAgent({ id, name: id, instructions: `Private ${id} instructions`, openRouterKey: "fixture",
      teamChief: id === "north" || id === "south" });
  }
  setUnattended(agentDirectory("alpha"), { dailyLimitNanos: 10_000_000, lifetimeLimitNanos: 20_000_000, maxRequestNanos: 100_000 });
});

function command(manager: string, action: (db: Database.Database, scope: FileWorkScope) => void) {
  const id = randomUUID();
  submitAutomaticAgentMessage(manager, { id, text: "Draft a checklist.", workMode: "files" });
  withConversationAgent(manager, db => {
    const jobs = new JobStore(db);
    const job = jobs.get(conversationJobPrefix(manager) + id)!;
    const now = Date.now();
    const claim = jobs.claimDashboardJob(id, job.prompt, now, now + 60_000, conversationJobKind(manager));
    if (claim.kind !== "fresh") throw new Error("Expected a fresh claim.");
    action(db, fileWorkScope(db, job.id)!);
    jobs.complete(claim.job, "Reviewed the request.");
  });
}

it("rejects former manager commands and replay, while the successor can assign under the Worker's limits", () => {
  command(chief, (db, scope) => {
    const assign = () => delegateWork(db, scope, "alpha", "Draft a checklist.", () => {});
    const accepted = assign();
    expect(accepted.state).toBe("queued");
    teams.transferWorker({ expected: teams.workerResponsibility("alpha"), managerId: "north" });
    expect(assign).toThrow(/responsible Chief/);
    expect(() => delegateWork(db, scope, "alpha", "Another task.", () => {})).toThrow(/responsible Chief/);
    reconcileDelegations();
    const history = agentConversation("alpha", accepted.workerConversationId!);
    expect(history.messages).toMatchObject([{ jobId: accepted.workerJobId, delegation: { id: accepted.id, managerId: chief } }]);
  });
  let conversation = "";
  command("north", (db, scope) => {
    conversation = scope.conversationId;
    const assignment = delegateWork(db, scope, "alpha", "Check stock.", () => {});
    expect(assignment.state).toBe("queued");
    expect(agentConversation("alpha", assignment.workerConversationId!).messages).toMatchObject([
      { delegation: { managerId: "north" } },
    ]);
    expect(liveFeed("alpha").events).toContainEqual(expect.objectContaining({ kind: "delegation", href: `/jobs/north/${scope.jobId}` }));
    expect(() => delegateWork(db, scope, "beta", "Check stock.", () => {})).toThrow(/responsible Chief/);
  });
  expect(agentConversation("north", conversation).workSession?.active).toBe(true);
  expect(agentConversations("alpha").conversations).toHaveLength(2);
  expect(agentConversations("beta").conversations).toHaveLength(0);
});

it("retains the responsible Chief and transfer revision across fleet backup and restore", async () => {
  const assignment = teams.transferWorker({ expected: teams.workerResponsibility("alpha"), managerId: "north" });
  const root = mkdtempSync(path.join(tmpdir(), "team-backup-"));
  try {
    const backup = path.join(root, "backup");
    const restored = path.join(root, "restored");
    await promisify(execFile)(process.execPath, ["scripts/backup-restore.mjs", "backup-fleet", home, backup]);
    await promisify(execFile)(process.execPath, ["scripts/backup-restore.mjs", "restore-fleet", backup, restored]);
    vi.stubEnv("ARCHIPELAGO_HOME", restored);
    expect(teams.workerResponsibility("alpha")).toEqual(assignment);
    command(chief, (db, scope) => {
      expect(() => delegateWork(db, scope, "alpha", "Check stock.", () => {})).toThrow(/responsible Chief/);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it("fences queued work and stale commands even if the Worker returns to the original Team", async () => {
  let requestId = "";
  let prompt = "";
  let conversation = "";
  command(chief, (db, scope) => {
    conversation = scope.conversationId;
    const row = delegateWork(db, scope, "alpha", "Draft a checklist.", () => {});
    requestId = row.workerMessageId;
    prompt = withConversationAgent("alpha", worker => new JobStore(worker).get(row.workerJobId)!.prompt);
    const tools = delegationTools(db, scope, () => {});
    const north = teams.transferWorker({ expected: teams.workerResponsibility("alpha"), managerId: "north" });
    expect(JSON.parse(tools.get("list_worker_conversations")!.run('{"workerId":"alpha"}'))).toHaveProperty("error");
    teams.transferWorker({ expected: north, managerId: chief });
    expect(() => delegateWork(db, scope, "alpha", "Another task.", () => {})).toThrow(/responsible Chief/);
  });
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    requests.push(String(url));
    return new Response(null, { status: 403 });
  });
  const result = await work("alpha", false, { kind: "worker-chat", requestId, prompt });
  expect(result.error).toMatch(/responsibility changed/);
  expect(requests).toEqual([]);
  reconcileDelegations();
  const history = agentConversation(chief, conversation);
  expect(history.workSession?.active).toBe(false);
  expect(history.messages).toHaveLength(1);
});

it("routes a request to the responsible Chief once without queuing a Worker command", () => {
  const responsibility = teams.transferWorker({ expected: teams.workerResponsibility("alpha"), managerId: "north" });
  expect(agentConversations("alpha")).toMatchObject({ responsibility });
  command("south", (db, scope) => {
    const tools = delegationTools(db, scope, () => {});
    const request = () => JSON.parse(tools.get("request_team_help")!.run(JSON.stringify({
      workerId: "alpha", task: "Could you review a public checklist?",
    })));
    const receipt = request();
    expect(receipt).toMatchObject({ managerId: "north", state: "requested" });
    expect(request()).toEqual(receipt);
    expect(new JobStore(db).get(scope.jobId)?.prompt).not.toContain("Private alpha instructions");
  });
  expect(agentConversations("alpha").conversations).toHaveLength(0);
  command("north", (db, scope) => {
    const prompt = new JobStore(db).get(scope.jobId)!.prompt;
    expect(prompt.match(/Could you review a public checklist/g)).toHaveLength(1);
    expect(prompt).not.toContain("Private beta instructions");
    expect(delegateWork(db, scope, "alpha", "Review public checklist.", () => {}).state).toBe("queued");
  });
  expect(agentConversations("alpha").conversations).toHaveLength(1);
});

it("preserves legacy Teams and commits only one competing transfer, even across processes and replay", async () => {
  const original = teams.workerResponsibility("alpha");
  expect(original).toEqual({ workerId: "alpha", managerId: chief, revision: 0 });
  const budget = loadAgent(agentDirectory("alpha"));
  const transfer = (managerId: string) => ({ expected: original, managerId });
  const race = await Promise.allSettled(["north", "south"].map(managerId =>
    promisify(execFile)(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
      `import {transferWorker} from './src/team-ownership.ts'; transferWorker(${JSON.stringify(transfer(managerId))});`])));
  expect(race.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(race.find(result => result.status === "rejected")?.reason.message).toMatch(/responsibility changed/);
  const winner = teams.workerResponsibility("alpha");
  expect(["north", "south"]).toContain(winner.managerId);
  expect(teams.transferWorker(transfer(winner.managerId))).toEqual(winner);
  expect(teams.workerResponsibility("beta").managerId).toBe(chief);
  expect(loadAgent(agentDirectory("alpha"))).toEqual(budget);
  expect(() => teams.transferWorker({ expected: winner, managerId: "beta" })).toThrow(/Chief/);
  expect(() => teams.workerResponsibility("north")).toThrow(/Worker/);
}, 15_000);
