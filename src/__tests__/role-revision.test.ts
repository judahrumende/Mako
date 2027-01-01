import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createConfiguredAgent, setUnattended, stateFile } from "../local-config.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { work } from "../agent/worker.js";
import { workspaceJob } from "../jobs/workspace-reads.js";
import { OPENROUTER_MODEL } from "../inference/openrouter.js";
import { roleLearningList, roleLearningReview } from "../skills/role-learning.js";

const stricter = "Check every changed, added and removed SKU";
type Mode = "good" | "unread-bad" | "read-bad" | "read-good";

let home: string, agent: string, server: Server, clock: number;
let mode: Mode = "good";
let seen = "";
let midJob: (() => void) | undefined;

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-role-revision-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "1");
  clock = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  let requests = 0;
  server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const { messages } = JSON.parse(Buffer.concat(chunks).toString()) as { messages: { role: string; content?: string }[] };
    const results = messages.filter(message => message.role === "tool");
    seen += results.map(message => message.content ?? "").join("\n");
    if (!results.length) { midJob?.(); midJob = undefined; }
    const id = ++requests;
    const action = (name: string, args: object) => ({ id: name + id, type: "function", function: { name, arguments: JSON.stringify(args) } });
    const view = action("skill_view", { name: "catalog-report-correction", file: "SKILL.md" });
    const good = action("prepare_catalog_report", {});
    const bad = action("write_file", { path: "supplier-price-changes.json", content: "[]" });
    const calls = { good: [good], "unread-bad": [bad], "read-bad": [view, bad], "read-good": [view, good] }[mode];
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ id: "revision-" + id, model: OPENROUTER_MODEL,
      usage: { prompt_tokens: 30, completion_tokens: 8, cost: 0 },
      choices: [{ message: results.length ? { content: "Report finished." } : { tool_calls: calls } }] }));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No fixture server");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", `http://127.0.0.1:${address.port}`);
  agent = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Compare catalogs.", openRouterKey: "test-key" });
  const manager = await createConfiguredAgent({ id: "manager", name: "Manager", instructions: "Review role guidance.", openRouterKey: "test-key" });
  for (const directory of [agent, manager]) {
    setUnattended(directory, { dailyLimitNanos: 100000, lifetimeLimitNanos: 200000, maxRequestNanos: 1000 });
  }
  fs.writeFileSync(path.join(home, "skill-roles.json"), JSON.stringify({ roles: [
    { business: "reports", role: "analyst", agent: "alpha", skills: [], catalogReportSchedule: "supplier" },
    { business: "reports", role: "manager", agent: "manager", skills: [] },
  ] }));
  fs.writeFileSync(path.join(agent, "workspace", "catalog-before.json"), '{"A":100}');
  fs.writeFileSync(path.join(agent, "workspace", "catalog-after.json"), '{"A":120}');
  onJobs(jobs => jobs.schedule("supplier", "Compare catalogs.", 300000, clock));
});

afterEach(async () => {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

function onJobs(fn: (jobs: JobStore) => void) {
  const db = createDatabase(stateFile(agent));
  try { fn(new JobStore(db.raw)); } finally { db.close(); }
}

async function run(next: Mode) {
  mode = next;
  seen = "";
  clock += 300001;
  const result = await work("alpha", true);
  if (next.endsWith("bad")) {
    expect(result.state).toBe("needs_review");
    onJobs(jobs => jobs.review(result.jobId!, "failed"));
  } else expect(result.state).toBe("succeeded");
  return result.jobId!;
}

const versions = () => roleLearningList("manager", "alpha").map(item => [item.version, item.status]);

async function approveFirstVersion() {
  await run("unread-bad");
  await run("good");
  roleLearningReview("manager", "alpha", 1, "promote");
}

it("revises approved guidance only from a failure under it, pins running Jobs and rolls back", async () => {
  await approveFirstVersion();
  await run("read-good");
  expect(seen).not.toContain(stricter);
  await run("unread-bad");
  await run("good");
  expect(versions()).toEqual([[1, "active"]]);

  const failed = await run("read-bad");
  expect(versions()).toEqual([[1, "active"]]);
  const succeeded = await run("read-good");
  expect(versions()).toEqual([[2, "candidate"], [1, "active"]]);
  expect(roleLearningList("manager", "alpha")[0]).toMatchObject({
    revises: 1, failureJob: failed, successJob: succeeded, correction: expect.stringContaining(stricter),
  });
  await run("read-good");
  expect(seen).not.toContain(stricter);
  await run("read-bad");
  await run("read-good");
  expect(versions()).toEqual([[2, "candidate"], [1, "active"]]);

  expect(() => roleLearningReview("alpha", "alpha", 2, "promote")).toThrow("Manager role scope denied.");
  roleLearningReview("manager", "alpha", 2, "promote");
  midJob = () => roleLearningReview("manager", "alpha", 1, "rollback");
  const pinned = await run("read-good");
  expect(seen).toContain(stricter);
  expect(workspaceJob("alpha", pinned)?.skillPins).toMatchObject([{ origin: "Manager reviewed role guidance v2" }]);

  const restored = await run("read-good");
  expect(seen).not.toContain(stricter);
  expect(workspaceJob("alpha", restored)?.skillPins).toMatchObject([{ origin: "Manager reviewed role guidance v1" }]);
  await run("read-bad");
  await run("read-good");
  expect(versions()).toEqual([[2, "superseded"], [1, "active"]]);
});

it("saves no partial revision when completion is interrupted and proposes it once after Owner review", async () => {
  await approveFirstVersion();
  await run("read-bad");
  const sql = (text: string) => {
    const db = createDatabase(stateFile(agent));
    try { db.raw.exec(text); } finally { db.close(); }
  };
  sql(`CREATE TRIGGER lose_completion BEFORE UPDATE OF state ON agent_jobs WHEN NEW.state='succeeded'
    BEGIN SELECT RAISE(ABORT,'interrupted'); END`);
  mode = "read-good";
  clock += 300001;
  const interrupted = await work("alpha", true);
  expect(interrupted.state).toBe("needs_review");
  expect(versions()).toEqual([[1, "active"]]);
  sql("DROP TRIGGER lose_completion");
  onJobs(jobs => jobs.review(interrupted.jobId!, "failed"));
  await run("read-good");
  await run("read-bad");
  await run("read-good");
  expect(versions()).toEqual([[2, "candidate"], [1, "active"]]);
});
