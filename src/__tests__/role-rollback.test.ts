import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createConfiguredAgent, setUnattended, stateFile } from "../local-config.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { work } from "../agent/worker.js";
import { workspaceJob } from "../jobs/workspace-reads.js";
import { OPENROUTER_MODEL } from "../inference/openrouter.js";
import { catalogLearningProcedure, roleLearningList, roleLearningReview } from "../skills/role-learning.js";

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-role-rollback-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "1");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

const statuses = () => roleLearningList("manager", "alpha").map(item => [item.version, item.status]);

// The product records at most one reviewable version per role, so the second
// approved version is seeded to give rollback something to restore.
async function twoCandidates() {
  const agents: Record<string, string> = {};
  for (const id of ["alpha", "manager", "outsider"]) {
    agents[id] = await createConfiguredAgent({ id, name: id, instructions: "Compare catalogs.", openRouterKey: "test-key" });
    setUnattended(agents[id]!, { dailyLimitNanos: 10000, lifetimeLimitNanos: 20000, maxRequestNanos: 1000 });
  }
  fs.writeFileSync(path.join(home, "skill-roles.json"), JSON.stringify({ roles: [
    { business: "reports", role: "analyst", agent: "alpha", skills: [], catalogReportSchedule: "supplier" },
    { business: "reports", role: "manager", agent: "manager", skills: [] },
    { business: "other", role: "manager", agent: "outsider", skills: [] },
  ] }));
  const db = createDatabase(stateFile(agents.alpha!));
  try {
    for (const version of [1, 2]) {
      db.raw.prepare("INSERT INTO role_learning_versions (version,business,role,body,evidence,tests,status) VALUES (?,?,?,?,?,?,?)")
        .run(version, "reports", "analyst", catalogLearningProcedure, "{}", "{}", "candidate");
    }
  } finally { db.close(); }
  return agents.alpha!;
}

it("keeps an active Job on its pinned guidance version and gives the next Job the rolled back version", async () => {
  const agent = await twoCandidates();
  roleLearningReview("manager", "alpha", 1, "promote");
  roleLearningReview("manager", "alpha", 2, "promote");
  expect(statuses()).toEqual([[2, "active"], [1, "superseded"]]);
  fs.writeFileSync(path.join(agent, "workspace", "catalog-before.json"), '{"A":100}');
  fs.writeFileSync(path.join(agent, "workspace", "catalog-after.json"), '{"A":120}');
  let requests = 0;
  const server = createServer(async (request, response) => {
    for await (const chunk of request) void chunk;
    requests += 1;
    if (requests === 1) roleLearningReview("manager", "alpha", 1, "rollback");
    const action = (name: string, args: object) => ({ id: name + requests, type: "function", function: { name, arguments: JSON.stringify(args) } });
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ id: "rollback-" + requests, model: OPENROUTER_MODEL,
      usage: { prompt_tokens: 30, completion_tokens: 8, cost: 0 },
      choices: [{ message: requests % 2 ? { tool_calls: [
        action("skill_view", { name: "catalog-report-correction", file: "SKILL.md" }),
        action("prepare_catalog_report", {}),
      ] } : { content: "Report finished." } }] }));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No fixture server");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", `http://127.0.0.1:${address.port}`);
  try {
    const db = createDatabase(stateFile(agent));
    try { new JobStore(db.raw).schedule("supplier", "Compare catalogs.", 300000, Date.now()); } finally { db.close(); }
    const active = await work("alpha", true);
    expect(active.state).toBe("succeeded");
    expect(statuses()).toEqual([[2, "superseded"], [1, "active"]]);
    expect(workspaceJob("alpha", active.jobId!)?.skillPins).toMatchObject([
      { name: "catalog-report-correction", origin: "Manager reviewed role guidance v2", viewed: true },
    ]);
    const later = Date.now() + 300001;
    vi.spyOn(Date, "now").mockReturnValue(later);
    const next = await work("alpha", true);
    expect(next.state).toBe("succeeded");
    expect(workspaceJob("alpha", next.jobId!)?.skillPins).toMatchObject([
      { name: "catalog-report-correction", origin: "Manager reviewed role guidance v1", viewed: true },
    ]);
    expect(workspaceJob("alpha", active.jobId!)?.skillPins).toMatchObject([{ origin: "Manager reviewed role guidance v2" }]);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

it("refuses rollback to unapproved versions and from reviewers outside the Manager scope", async () => {
  await twoCandidates();
  expect(() => roleLearningReview("manager", "alpha", 1, "rollback")).toThrow("Version cannot be restored.");
  roleLearningReview("manager", "alpha", 1, "reject");
  expect(() => roleLearningReview("manager", "alpha", 1, "rollback")).toThrow("Version cannot be restored.");
  roleLearningReview("manager", "alpha", 2, "promote");
  for (const reviewer of ["alpha", "outsider"]) {
    expect(() => roleLearningReview(reviewer, "alpha", 2, "rollback")).toThrow("Manager role scope denied.");
  }
  expect(() => roleLearningReview("manager", "alpha", 3, "rollback")).toThrow("Role guidance not found.");
  expect(statuses()).toEqual([[2, "active"], [1, "rejected"]]);
  expect(roleLearningList("manager", "alpha").flatMap(item => item.reviews.map(review => review.decision)))
    .toEqual(["promote", "reject"]);
});
