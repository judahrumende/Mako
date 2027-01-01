import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { afterEach, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { createDatabase } from "../state/database.js";
import { createOpenRouter } from "../inference/openrouter.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { createOpenAi } from "../inference/chatgpt.js";
import { queueCommunicationEffect, communicationEffects } from "../commerce/communication-effects.js";
import { decideCommunication } from "../commerce/communication-mandate.js";
import { createConfiguredAgent, setUnattended, stateFile } from "../local-config.js";
import { JobStore } from "../state/jobs.js";
import { withWorkerLock } from "../dispatch-lock.js";
import { createDashboardServer } from "../dashboard/server.js";
import { agentOperation } from "../dashboard/agent-operations.js";
import { getAgentDetail } from "../dashboard/agent-service.js";
import { operationStore } from "../commerce/commercial-store.js";
import { enrollManagedBudget, reserveManagedSpend, settleManagedSpend } from "../commerce/managed-budget.js";

const homes: string[] = [];
const child = path.join(process.cwd(), "src/__tests__/fixtures/recovery-process.ts");
afterEach(() => { vi.unstubAllEnvs(); for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true }); });

function home() {
  const value = fs.mkdtempSync(path.join(os.tmpdir(), "mako-recovery-crash-"));
  homes.push(value);
  return value;
}

function run(mode: string, dbPath: string, ledgerPath: string, effectId = "-", homeRoot = path.dirname(dbPath)) {
  return new Promise<{ code: number | null; signal: NodeJS.Signals | null; output: string }>((resolve, reject) => {
    const processChild = spawn(process.execPath, ["--import", "tsx", child, mode, dbPath, ledgerPath, effectId], {
      env: { ...process.env, ARCHIPELAGO_HOME: homeRoot }, stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    processChild.stdout.on("data", chunk => { output += String(chunk); });
    processChild.stderr.on("data", chunk => { output += String(chunk); });
    processChild.once("error", reject);
    processChild.once("close", (code, signal) => resolve({ code, signal, output }));
  });
}

it("keeps an accepted model request reserved after a hard worker crash and blocks replay", async () => {
  const root = home(), dbPath = path.join(root, "agent.db"), fixtureLedger = path.join(root, "provider-fixture.json");
  createDatabase(dbPath).close();
  const crashed = await run("provider-accept-and-crash", dbPath, fixtureLedger);
  expect(crashed.signal).toBe("SIGKILL");
  expect(JSON.parse(fs.readFileSync(fixtureLedger, "utf8"))).toHaveLength(1);
  const db = createDatabase(dbPath).raw;
  try {
    const attempt = db.prepare("SELECT attempt_id,status,reserved_cost_nanos,cost_nanos FROM provider_usage").get() as
      { attempt_id: string; status: string; reserved_cost_nanos: number; cost_nanos: number | null };
    expect(attempt).toMatchObject({ status: "pending", reserved_cost_nanos: expect.any(Number), cost_nanos: null });
    const restarted = await run("provider-restart", dbPath, fixtureLedger);
    expect(restarted).toMatchObject({ code: 0, signal: null });
    expect(restarted.output).toContain("operator reconciliation");
    expect(JSON.parse(fs.readFileSync(fixtureLedger, "utf8"))).toHaveLength(1);
    expect(db.prepare("SELECT attempt_id,status,reserved_cost_nanos FROM provider_usage").get()).toEqual({
      attempt_id: attempt.attempt_id, status: "pending", reserved_cost_nanos: attempt.reserved_cost_nanos,
    });
  } finally { db.close(); }
});

it("reserves token-count usage before paid dispatch and retains the reservation after a hard crash", async () => {
  const root = home(), fixtureLedger = path.join(root, "openai-fixture.json");
  vi.stubEnv("ARCHIPELAGO_HOME", root);
  privateWrite("chatgpt-session.json", JSON.stringify({ clientId: "fixture", subject: "fixture", email: "fixture@example.com",
    accessToken: "fixture-session", refreshToken: "fixture-refresh", idToken: "fixture-token", expiresAt: Date.now() + 3_600_000,
    checkedAt: Date.now(), refreshedAt: Date.now(), model: "gpt-6-luna", scopes: ["chatgpt.tokens.use.direct"] }));
  const directory = await createConfiguredAgent({ id: "recovery-agent", name: "Recovery agent",
    instructions: "Review local fixture evidence.", provider: "openai" });
  const dbPath = stateFile(directory), jobId = "initial-review";
  let db = createDatabase(dbPath).raw;
  const jobs = new JobStore(db);
  const now = Date.now();
  expect(jobs.claim(now, now + 60_000, true, jobId)?.state).toBe("running");
  db.close();
  const crashed = await run("openai-accept-and-crash", dbPath, fixtureLedger, jobId);
  expect(crashed.signal).toBe("SIGKILL");
  const fixture = JSON.parse(fs.readFileSync(fixtureLedger, "utf8")) as Array<{ kind: string }>;
  expect(fixture.map(entry => entry.kind)).toEqual(["token_count", "accepted"]);
  db = createDatabase(dbPath).raw;
  let attemptId = "";
  let reservedCostNanos = 0;
  try {
    const attempt = db.prepare("SELECT attempt_id,provider,status,reserved_tokens,reserved_cost_nanos,cost_nanos FROM provider_usage").get() as
      { attempt_id: string; provider: string; status: string; reserved_tokens: number; reserved_cost_nanos: number; cost_nanos: number | null };
    attemptId = attempt.attempt_id;
    reservedCostNanos = attempt.reserved_cost_nanos;
    expect(attempt).toMatchObject({ provider: "openai", status: "pending", reserved_tokens: expect.any(Number),
      reserved_cost_nanos: expect.any(Number), cost_nanos: null });
    const restarted = await run("openai-restart", dbPath, fixtureLedger, jobId);
    expect(restarted).toMatchObject({ code: 0, signal: null });
    expect(restarted.output).toContain("operator reconciliation");
    expect(JSON.parse(fs.readFileSync(fixtureLedger, "utf8"))).toHaveLength(2);
    expect(db.prepare("SELECT attempt_id,provider,status,reserved_tokens,reserved_cost_nanos FROM provider_usage").get()).toEqual({
      attempt_id: attempt.attempt_id, provider: "openai", status: "pending", reserved_tokens: attempt.reserved_tokens,
      reserved_cost_nanos: attempt.reserved_cost_nanos,
    });
    const recoveredJobs = new JobStore(db, false);
    await withWorkerLock(directory, async lease => recoveredJobs.recover(lease));
    expect(recoveredJobs.get(jobId)?.state).toBe("needs_review");
  } finally { db.close(); }

  const server = createDashboardServer();
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Expected a local test server.");
    const detail = await fetch(`http://127.0.0.1:${address.port}/api/jobs/recovery-agent/${jobId}`).then(response => response.json());
    expect(detail).toMatchObject({ id: jobId, state: "needs_review" });
    expect(detail.attempts).toHaveLength(1);
    expect(detail.attempts[0]).toMatchObject({ id: attemptId, provider: "openai", status: "pending",
      reservedCostNanos });
    expect(JSON.parse(fs.readFileSync(fixtureLedger, "utf8"))).toHaveLength(2);
  } finally {
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  }
});

it("holds a shared Manager reservation after accepted OpenAI response loss until exact Owner reconciliation", async () => {
  const root = home(), fixtureLedger = path.join(root, "openai-manager-accepted-response-lost.json");
  vi.stubEnv("ARCHIPELAGO_HOME", root);
  privateWrite("chatgpt-session.json", JSON.stringify({ clientId: "fixture", subject: "fixture", email: "fixture@example.com",
    accessToken: "fixture-session", refreshToken: "fixture-refresh", idToken: "fixture-token", expiresAt: Date.now() + 3_600_000,
    checkedAt: Date.now(), refreshedAt: Date.now(), model: "gpt-6-luna", scopes: ["chatgpt.tokens.use.direct"] }));
  privateWrite("openai-connection.json", JSON.stringify({ key: "fixture-only-key", checkedAt: Date.now() }));
  const directory = await createConfiguredAgent({ id: "recovery-agent", name: "Recovery agent",
    instructions: "Review local fixture evidence.", provider: "openai" });
  setUnattended(directory, { monthlyLimitNanos: 10_000_000, maxRequestNanos: 1_029_000 });
  const dbPath = stateFile(directory), jobId = "initial-review";
  let db = createDatabase(dbPath).raw;
  try {
    const now = Date.now();
    expect(new JobStore(db).claim(now, now + 60_000, true, jobId)?.state).toBe("running");
    enrollManagedBudget("manager", "recovery-agent", 2_500_000, 1_029_000, db);
    enrollManagedBudget("manager", "sibling-agent", 2_500_000, 1_471_000, db);
  } finally { db.close(); }

  const crashed = await run("openai-accept-and-crash", dbPath, fixtureLedger, jobId, root);
  expect(crashed.signal, crashed.output).toBe("SIGKILL");
  expect((JSON.parse(fs.readFileSync(fixtureLedger, "utf8")) as Array<{ kind: string }>)
    .map(entry => entry.kind)).toEqual(["token_count", "accepted"]);

  db = createDatabase(dbPath).raw;
  try {
    const attempt = db.prepare("SELECT attempt_id,status,reserved_cost_nanos,cost_nanos FROM provider_usage").get() as
      { attempt_id: string; status: string; reserved_cost_nanos: number; cost_nanos: number | null };
    expect(attempt).toMatchObject({ status: "pending", reserved_cost_nanos: 1_029_000, cost_nanos: null });
    const held = operationStore(false, shared => shared.prepare(
      "SELECT attempt,agent,manager,amount FROM managed_spend WHERE attempt=?").get(attempt.attempt_id));
    expect(held).toEqual({ attempt: attempt.attempt_id, agent: "recovery-agent", manager: "manager", amount: 1_029_000 });
    expect(operationStore(false, shared => shared.prepare(
      "SELECT attempt,agent,manager FROM managed_inflight WHERE manager=?").get("manager")))
      .toEqual({ attempt: attempt.attempt_id, agent: "recovery-agent", manager: "manager" });

    const restarted = await run("openai-restart", dbPath, fixtureLedger, jobId, root);
    expect(restarted).toMatchObject({ code: 0, signal: null });
    expect(restarted.output).toContain("operator reconciliation");
    const afterRestart = JSON.parse(fs.readFileSync(fixtureLedger, "utf8")) as Array<{ kind: string }>;
    expect(afterRestart.map(entry => entry.kind)).toEqual(["token_count", "accepted"]);
    expect(afterRestart.filter(entry => entry.kind === "accepted")).toHaveLength(1);
    expect(() => reserveManagedSpend("sibling-agent", "sibling-before-reconcile", 1_471_000))
      .toThrow(/reconciliation/i);

    const recovered = new JobStore(db, false);
    await withWorkerLock(directory, async lease => recovered.recover(lease));
    expect(recovered.get(jobId)?.state).toBe("needs_review");
    expect(db.prepare("SELECT status,cost_nanos FROM provider_usage WHERE attempt_id=?").get(attempt.attempt_id))
      .toEqual({ status: "pending", cost_nanos: null });

    await agentOperation("recovery-agent", "reconcile", { attemptId: attempt.attempt_id, costNanos: 1_029_000 });
    expect(db.prepare("SELECT status,cost_nanos FROM provider_usage WHERE attempt_id=?").get(attempt.attempt_id))
      .toEqual({ status: "actual", cost_nanos: 1_029_000 });
    expect(operationStore(false, shared => shared.prepare(
      "SELECT amount FROM managed_spend WHERE attempt=?").pluck().get(attempt.attempt_id))).toBe(1_029_000);
    expect(operationStore(false, shared => shared.prepare(
      "SELECT 1 FROM managed_inflight WHERE manager=?").get("manager"))).toBeUndefined();

    reserveManagedSpend("sibling-agent", "sibling-after-reconcile", 1_471_000);
    settleManagedSpend("sibling-after-reconcile", 1_471_000);
    expect(operationStore(false, shared => shared.prepare(
      "SELECT SUM(amount) FROM managed_spend WHERE manager=?").pluck().get("manager"))).toBe(2_500_000);
    expect(() => reserveManagedSpend("sibling-agent", "sibling-over-ceiling", 1)).toThrow("Shared Manager allowance exhausted.");
    expect(JSON.parse(fs.readFileSync(fixtureLedger, "utf8")).filter((entry: { kind: string }) => entry.kind === "accepted"))
      .toHaveLength(1);
  } finally { db.close(); }
});

it("keeps an orphaned OpenAI manager reservation held after a pre-attempt process crash", async () => {
  const root = home(), fixtureLedger = path.join(root, "managed-openai-fixture.json");
  vi.stubEnv("ARCHIPELAGO_HOME", root);
  privateWrite("chatgpt-session.json", JSON.stringify({ clientId: "fixture", subject: "fixture", email: "fixture@example.com",
    accessToken: "fixture-session", refreshToken: "fixture-refresh", idToken: "fixture-token", expiresAt: Date.now() + 3_600_000,
    checkedAt: Date.now(), refreshedAt: Date.now(), model: "gpt-6-luna", scopes: ["chatgpt.tokens.use.direct"] }));
  privateWrite("openai-connection.json", JSON.stringify({ key: "fixture-only-key", checkedAt: Date.now() }));
  const directory = await createConfiguredAgent({ id: "recovery-agent", name: "Recovery agent",
    instructions: "Review local fixture evidence.", provider: "openai" });
  const dbPath = stateFile(directory);
  operationStore(true, db => db.exec(`
    CREATE TABLE managed_budgets(manager TEXT PRIMARY KEY, ceiling INTEGER NOT NULL, baseline INTEGER NOT NULL);
    CREATE TABLE managed_allocations(agent TEXT PRIMARY KEY, manager TEXT NOT NULL, ceiling INTEGER NOT NULL);
    CREATE TABLE managed_spend(attempt TEXT PRIMARY KEY, agent TEXT NOT NULL, manager TEXT NOT NULL, amount INTEGER NOT NULL);
  `));
  operationStore(true, db => db.prepare("INSERT INTO managed_budgets VALUES(?,?,?)").run("recovery-agent", 2_000_000, 0));

  const crashed = await run("openai-managed-reservation-and-crash", dbPath, fixtureLedger, "manager-crash-job", root);
  expect(crashed.signal).toBe("SIGKILL");
  const afterCrash = JSON.parse(fs.readFileSync(fixtureLedger, "utf8")) as Array<{ kind: string }>;
  expect(afterCrash.map(entry => entry.kind)).toEqual(["token_count"]);
  let db = createDatabase(dbPath).raw;
  try {
    expect(db.prepare("SELECT COUNT(*) FROM provider_usage").pluck().get()).toBe(0);
    const spend = operationStore(false, shared => shared.prepare(
      "SELECT attempt,agent,manager,amount FROM managed_spend").get()) as
      { attempt: string; agent: string; manager: string; amount: number } | undefined;
    expect(spend).toMatchObject({ agent: "recovery-agent", manager: "recovery-agent", amount: expect.any(Number) });
    expect(spend?.amount).toBeGreaterThan(0);
    expect(spend?.amount).toBeLessThanOrEqual(2_000_000);

    const restarted = await run("openai-restart", dbPath, fixtureLedger, "manager-crash-job", root);
    expect(restarted).toMatchObject({ code: 0, signal: null });
    expect(restarted.output).toContain("blocked:");
    const afterRestart = JSON.parse(fs.readFileSync(fixtureLedger, "utf8")) as Array<{ kind: string }>;
    expect(afterRestart.filter(entry => entry.kind === "accepted")).toHaveLength(0);
    expect(db.prepare("SELECT COUNT(*) FROM provider_usage").pluck().get()).toBe(0);
    expect(operationStore(false, shared => shared.prepare("SELECT COUNT(*) FROM managed_spend").pluck().get())).toBe(1);
    const headroom = operationStore(false, shared => shared.prepare(`SELECT b.ceiling-SUM(s.amount)
      FROM managed_budgets b JOIN managed_spend s ON s.manager=b.manager WHERE b.manager=?`)
      .pluck().get("recovery-agent"));
    expect(headroom).toBe(2_000_000 - spend!.amount);
    expect(headroom).toBeGreaterThan(0);
    expect(headroom).toBeLessThan(spend!.amount);
    expect(afterRestart.map(entry => entry.kind)).toEqual(["token_count", "token_count"]);
    expect(await getAgentDetail("recovery-agent")).toMatchObject({
      noChargeReviews: [{ attemptId: spend!.attempt, amountNanos: spend!.amount }],
    });
    await expect(agentOperation("recovery-agent", "release-no-charge", { attemptId: "different-attempt" }))
      .rejects.toThrow();
    await withWorkerLock(directory, async () => {
      await expect(agentOperation("recovery-agent", "release-no-charge", { attemptId: spend!.attempt }))
        .rejects.toThrow(/worker|lock/i);
    });
    expect(operationStore(false, shared => shared.prepare("SELECT 1 FROM managed_inflight WHERE attempt=?")
      .get(spend!.attempt))).toBeDefined();
    await agentOperation("recovery-agent", "release-no-charge", { attemptId: spend!.attempt });
    expect(operationStore(false, shared => shared.prepare("SELECT 1 FROM managed_spend WHERE attempt=?")
      .get(spend!.attempt))).toBeUndefined();
    expect(operationStore(false, shared => shared.prepare("SELECT 1 FROM managed_inflight WHERE attempt=?")
      .get(spend!.attempt))).toBeUndefined();
    expect(operationStore(false, shared => shared.prepare(
      "SELECT attempt,manager,agent FROM managed_no_charge_releases WHERE attempt=?").get(spend!.attempt)))
      .toEqual({ attempt: spend!.attempt, manager: "recovery-agent", agent: "recovery-agent" });
    reserveManagedSpend("recovery-agent", "after-no-charge-release", spend!.amount);
  } finally { db.close(); }
});

it("keeps an over-reservation Manager charge after a crash before provider usage completes", async () => {
  const root = home(), fixtureLedger = path.join(root, "openai-manager-overrun-fixture.json");
  vi.stubEnv("ARCHIPELAGO_HOME", root);
  privateWrite("chatgpt-session.json", JSON.stringify({ clientId: "fixture", subject: "fixture", email: "fixture@example.com",
    accessToken: "fixture-session", refreshToken: "fixture-refresh", idToken: "fixture-token", expiresAt: Date.now() + 3_600_000,
    checkedAt: Date.now(), refreshedAt: Date.now(), model: "gpt-6-luna", scopes: ["chatgpt.tokens.use.direct"] }));
  privateWrite("openai-connection.json", JSON.stringify({ key: "fixture-only-key", checkedAt: Date.now() }));
  const directory = await createConfiguredAgent({ id: "recovery-agent", name: "Recovery agent",
    instructions: "Review local fixture evidence.", provider: "openai" });
  setUnattended(directory, { monthlyLimitNanos: 10_000_000, maxRequestNanos: 1_029_000 });
  const dbPath = stateFile(directory), jobId = "initial-review";
  const initialDb = createDatabase(dbPath).raw;
  try {
    expect(new JobStore(initialDb).get(jobId)?.state).toBe("queued");
    enrollManagedBudget("manager", "recovery-agent", 2_500_000, 1_029_000, initialDb);
  } finally { initialDb.close(); }

  const crashed = await run("worker-overrun-crash-after-manager-settlement", dbPath, fixtureLedger, "recovery-agent", root);
  expect(crashed.signal, crashed.output).toBe("SIGKILL");
  const providerFixture = JSON.parse(fs.readFileSync(fixtureLedger, "utf8")) as Array<{ kind: string }>;
  expect(providerFixture.map(entry => entry.kind)).toEqual(["token_count", "accepted"]);
  const db = createDatabase(dbPath).raw;
  try {
    const attempt = db.prepare(`SELECT attempt_id,status,reserved_cost_nanos,cost_nanos,job_id
      FROM provider_usage`).get() as { attempt_id: string; status: string; reserved_cost_nanos: number; cost_nanos: number|null; job_id: string };
    expect(attempt).toMatchObject({ status: "pending", reserved_cost_nanos: 1_029_000, cost_nanos: 1_505_000, job_id: jobId });
    const spend = operationStore(false, shared => shared.prepare(
      "SELECT attempt,agent,manager,amount FROM managed_spend WHERE attempt=?").get(attempt.attempt_id)) as
      { attempt: string; agent: string; manager: string; amount: number } | undefined;
    expect(spend).toEqual({ attempt: attempt.attempt_id, agent: "recovery-agent", manager: "manager", amount: 1_505_000 });
    expect(operationStore(false, shared => shared.prepare(
      "SELECT 1 FROM managed_inflight WHERE manager=?").get("manager"))).toBeUndefined();

    const restarted = await run("worker-restart", dbPath, fixtureLedger, "recovery-agent", root);
    expect(restarted).toMatchObject({ code: 0, signal: null });
    expect(JSON.parse(fs.readFileSync(fixtureLedger, "utf8")).filter((entry: { kind: string }) => entry.kind === "accepted")).toHaveLength(1);
    const recovered = new JobStore(db, false);
    await withWorkerLock(directory, async lease => recovered.recover(lease));
    expect(recovered.get(jobId)?.state).toBe("needs_review");
    expect(db.prepare("SELECT status,cost_nanos FROM provider_usage WHERE attempt_id=?").get(attempt.attempt_id)).toEqual({
      status: "pending", cost_nanos: 1_505_000,
    });
    expect(operationStore(false, shared => shared.prepare(
      "SELECT amount FROM managed_spend WHERE attempt=?").pluck().get(attempt.attempt_id))).toBe(1_505_000);

    enrollManagedBudget("manager", "other", 2_500_000, 995_000, db);
    reserveManagedSpend("other", "remaining-manager-headroom", 995_000);
    settleManagedSpend("remaining-manager-headroom", 995_000);
    expect(() => reserveManagedSpend("other", "past-manager-headroom", 1)).toThrow("Shared Manager allowance exhausted.");
    expect(() => reserveManagedSpend("manager", "manager-past-headroom", 1)).toThrow("Shared Manager allowance exhausted.");
    expect(() => reserveManagedSpend("recovery-agent", "peer-past-allocation", 1)).toThrow("Shared Manager allowance exhausted.");
  } finally { db.close(); }
});

it("keeps Manager headroom held after a locked settlement until the Owner confirms exact cost", async () => {
  const root = home(), fixtureLedger = path.join(root, "openai-manager-locked-settlement.json");
  vi.stubEnv("ARCHIPELAGO_HOME", root);
  privateWrite("chatgpt-session.json", JSON.stringify({ clientId: "fixture", subject: "fixture", email: "fixture@example.com",
    accessToken: "fixture-session", refreshToken: "fixture-refresh", idToken: "fixture-token", expiresAt: Date.now() + 3_600_000,
    checkedAt: Date.now(), refreshedAt: Date.now(), model: "gpt-6-luna", scopes: ["chatgpt.tokens.use.direct"] }));
  privateWrite("openai-connection.json", JSON.stringify({ key: "fixture-only-key", checkedAt: Date.now() }));
  const directory = await createConfiguredAgent({ id: "recovery-agent", name: "Recovery agent",
    instructions: "Review local fixture evidence.", provider: "openai" });
  setUnattended(directory, { monthlyLimitNanos: 10_000_000, maxRequestNanos: 1_029_000 });
  const dbPath = stateFile(directory), jobId = "initial-review";
  const initialDb = createDatabase(dbPath).raw;
  try {
    enrollManagedBudget("manager", "recovery-agent", 2_500_000, 1_029_000, initialDb);
  } finally { initialDb.close(); }

  const result = await run("worker-overrun-manager-settlement-locked", dbPath, fixtureLedger, "recovery-agent", root);
  expect(result, result.output).toMatchObject({ code: 0, signal: null });
  const providerFixture = JSON.parse(fs.readFileSync(fixtureLedger, "utf8")) as Array<{ kind: string }>;
  expect(providerFixture.filter(entry => entry.kind === "accepted")).toHaveLength(1);

  const db = createDatabase(dbPath).raw;
  try {
    await withWorkerLock(directory, async lease => new JobStore(db, false).recover(lease));
    const attempt = db.prepare(`SELECT attempt_id,status,cost_nanos,reported_request_id,job_id FROM provider_usage`).get() as
      { attempt_id: string; status: string; cost_nanos: number | null; reported_request_id: string | null; job_id: string | null };
    expect(attempt).toMatchObject({ status: "unresolved", cost_nanos: 1_505_000,
      reported_request_id: "fixture-openai-overrun-receipt-1", job_id: jobId });
    expect(new JobStore(db, false).get(jobId)?.state).toBe("needs_review");

    const spend = operationStore(false, shared => shared.prepare(
      "SELECT attempt,agent,manager,amount FROM managed_spend WHERE attempt=?").get(attempt.attempt_id));
    expect(spend).toEqual({ attempt: attempt.attempt_id, agent: "recovery-agent", manager: "manager", amount: 1_029_000 });
    expect(operationStore(false, shared => shared.prepare(
      "SELECT attempt FROM managed_inflight WHERE manager=?").pluck().get("manager"))).toBe(attempt.attempt_id);
    await expect(agentOperation("recovery-agent", "release-no-charge", { attemptId: attempt.attempt_id }))
      .rejects.toThrow(/provider attempt exists/i);
    expect(operationStore(false, shared => shared.prepare(
      "SELECT attempt FROM managed_inflight WHERE manager=?").pluck().get("manager"))).toBe(attempt.attempt_id);

    const managerLock = new Database(path.join(root, "commercial-operation.db"), { timeout: 0 });
    try {
      managerLock.exec("BEGIN IMMEDIATE");
      await expect(agentOperation("recovery-agent", "reconcile", { attemptId: attempt.attempt_id, costNanos: 1_505_000 }))
        .rejects.toThrow(/locked/i);
      expect(db.prepare("SELECT status,cost_nanos FROM provider_usage WHERE attempt_id=?").get(attempt.attempt_id))
        .toEqual({ status: "unresolved", cost_nanos: 1_505_000 });
      expect(operationStore(false, shared => shared.prepare(
        "SELECT attempt FROM managed_inflight WHERE manager=?").pluck().get("manager"))).toBe(attempt.attempt_id);
    } finally {
      managerLock.exec("ROLLBACK");
      managerLock.close();
    }

    const reconciliationCrash = await run("manager-reconcile-after-shared-settlement-crash", dbPath,
      fixtureLedger, attempt.attempt_id, root);
    expect(reconciliationCrash.signal, reconciliationCrash.output).toBe("SIGKILL");
    expect(JSON.parse(fs.readFileSync(fixtureLedger, "utf8")).filter((entry: { kind: string }) => entry.kind === "accepted"))
      .toHaveLength(1);
    expect(db.prepare("SELECT status,cost_nanos FROM provider_usage WHERE attempt_id=?").get(attempt.attempt_id))
      .toEqual({ status: "unresolved", cost_nanos: 1_505_000 });
    expect(db.prepare("SELECT COUNT(*) FROM usage_reconciliations WHERE attempt_id=?").pluck().get(attempt.attempt_id)).toBe(0);
    expect(operationStore(false, shared => shared.prepare(
      "SELECT amount FROM managed_spend WHERE attempt=?").pluck().get(attempt.attempt_id))).toBe(1_505_000);
    expect(operationStore(false, shared => shared.prepare(
      "SELECT COUNT(*) FROM managed_spend WHERE attempt=?").pluck().get(attempt.attempt_id))).toBe(1);
    expect(operationStore(false, shared => shared.prepare(
      "SELECT 1 FROM managed_inflight WHERE manager=?").get("manager"))).toBeUndefined();

    await agentOperation("recovery-agent", "reconcile", { attemptId: attempt.attempt_id, costNanos: 1_505_000 });
    expect(db.prepare("SELECT status,cost_nanos FROM provider_usage WHERE attempt_id=?").get(attempt.attempt_id))
      .toEqual({ status: "actual", cost_nanos: 1_505_000 });
    expect(db.prepare("SELECT COUNT(*) FROM usage_reconciliations WHERE attempt_id=?").pluck().get(attempt.attempt_id)).toBe(1);
    expect(operationStore(false, shared => shared.prepare(
      "SELECT amount FROM managed_spend WHERE attempt=?").pluck().get(attempt.attempt_id))).toBe(1_505_000);
    expect(operationStore(false, shared => shared.prepare(
      "SELECT COUNT(*) FROM managed_spend WHERE attempt=?").pluck().get(attempt.attempt_id))).toBe(1);
    expect(operationStore(false, shared => shared.prepare(
      "SELECT 1 FROM managed_inflight WHERE manager=?").get("manager"))).toBeUndefined();
    expect(new JobStore(db, false).get(jobId)?.state).toBe("needs_review");
    expect(() => reserveManagedSpend("manager", "sibling", 1_471_000)).toThrow("Shared Manager allowance exhausted.");
    operationStore(true, shared => shared.prepare("INSERT INTO managed_inflight VALUES(?,?,?)")
      .run(attempt.attempt_id, "manager", "recovery-agent"));
    await expect(agentOperation("recovery-agent", "reconcile", { attemptId: attempt.attempt_id, costNanos: 1_600_000 }))
      .rejects.toThrow("No unresolved usage with that attempt ID.");
    expect(operationStore(false, shared => shared.prepare(
      "SELECT amount FROM managed_spend WHERE attempt=?").pluck().get(attempt.attempt_id))).toBe(1_505_000);
    expect(operationStore(false, shared => shared.prepare(
      "SELECT attempt FROM managed_inflight WHERE manager=?").pluck().get("manager"))).toBe(attempt.attempt_id);
  } finally { db.close(); }
});

it("holds a Worker job for Owner review after paid usage is recorded and before Job completion", async () => {
  const root = home();
  vi.stubEnv("ARCHIPELAGO_HOME", root);
  privateWrite("chatgpt-session.json", JSON.stringify({ clientId: "fixture", subject: "fixture", email: "fixture@example.com",
    accessToken: "fixture-session", refreshToken: "fixture-refresh", idToken: "fixture-token", expiresAt: Date.now() + 3_600_000,
    checkedAt: Date.now(), refreshedAt: Date.now(), model: "gpt-6-luna", scopes: ["chatgpt.tokens.use.direct"] }));
  privateWrite("openai-connection.json", JSON.stringify({ key: "fixture-only-key", checkedAt: Date.now() }));
  const directory = await createConfiguredAgent({ id: "known-charge-agent", name: "Known charge agent",
    instructions: "Review local fixture evidence.", provider: "openai" });
  const dbPath = stateFile(directory), fixtureLedger = path.join(root, "openai-known-charge-fixture.json");
  const db = createDatabase(dbPath).raw;
  const jobs = new JobStore(db);
  const jobId = "initial-review";
  expect(jobs.get(jobId)?.state).toBe("queued");
  db.close();

  const crashed = await run("worker-crash-before-complete", dbPath, fixtureLedger, "known-charge-agent", root);
  expect(crashed.signal, crashed.output).toBe("SIGKILL");
  expect(JSON.parse(fs.readFileSync(fixtureLedger, "utf8"))).toHaveLength(2);

  const restartedDb = createDatabase(dbPath).raw;
  try {
    const attempt = restartedDb.prepare(`SELECT attempt_id,status,request_id,answered,input_tokens,output_tokens,
      reserved_cost_nanos,cost_nanos,job_id FROM provider_usage`).get() as {
      attempt_id: string; status: string; request_id: string | null; answered: number | null; job_id: string | null;
      input_tokens: number | null; output_tokens: number | null; reserved_cost_nanos: number | null; cost_nanos: number | null;
    };
    expect(attempt).toMatchObject({ status: "actual", request_id: "fixture-openai-receipt-1", answered: 1,
      job_id: jobId, input_tokens: 40, output_tokens: 12, reserved_cost_nanos: expect.any(Number), cost_nanos: 11_000 });
    expect(new JobStore(restartedDb, false).get(jobId)?.state).toBe("running");

    const restarted = await run("worker-restart", dbPath, fixtureLedger, "known-charge-agent", root);
    expect(restarted).toMatchObject({ code: 0, signal: null });
    expect(restarted.output).toContain("worker:idle");
    expect(new JobStore(restartedDb, false).get(jobId)?.state).toBe("needs_review");
    expect(JSON.parse(fs.readFileSync(fixtureLedger, "utf8"))).toHaveLength(2);
    expect(restartedDb.prepare("SELECT attempt_id,status,request_id,cost_nanos FROM provider_usage").get()).toEqual({
      attempt_id: attempt.attempt_id, status: "actual", request_id: "fixture-openai-receipt-1", cost_nanos: 11_000,
    });

    const server = createDashboardServer();
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw Error("Expected a local test server.");
      const url = `http://127.0.0.1:${address.port}/api/jobs/known-charge-agent/${jobId}`;
      const pending = await fetch(url).then(response => response.json());
      expect(pending).toMatchObject({ id: jobId, state: "needs_review", attempts: [expect.objectContaining({
        id: attempt.attempt_id, provider: "openai", status: "actual", requestId: "fixture-openai-receipt-1", costNanos: 11_000,
      })] });
      expect(JSON.stringify(pending)).not.toContain("fixture-only-key");
      expect(JSON.stringify(pending)).not.toContain("fixture-session");

      await agentOperation("known-charge-agent", "review", { jobId, state: "succeeded" });
      const resolved = await fetch(url).then(response => response.json());
      expect(resolved).toMatchObject({ id: jobId, state: "succeeded", attempts: [expect.objectContaining({
        id: attempt.attempt_id, provider: "openai", status: "actual", requestId: "fixture-openai-receipt-1", costNanos: 11_000,
      })] });
    } finally {
      await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    }
    expect(new JobStore(restartedDb, false).get(jobId)).toMatchObject({ state: "succeeded", resolution: "owner" });
  } finally { restartedDb.close(); }
  expect(JSON.parse(fs.readFileSync(fixtureLedger, "utf8"))).toHaveLength(2);
});

it("reconciles one accepted mail effect by its original identity after a hard worker crash", async () => {
  const root = home(), dbPath = path.join(root, "sales.db"), fixtureLedger = path.join(root, "mail-fixture.json");
  vi.stubEnv("ARCHIPELAGO_HOME", root);
  decideCommunication({ businessId: "business", seller: "seller@example.com", offerId: "offer", recipients: ["buyer@example.net"],
    channel: "email", classes: ["reply"], maxPerRecipient: 2, windowHours: 24, maxPerWindow: 2, expiresAt: Date.now() + 86_400_000 }, 0, true);
  const spec = { businessId: "business", seller: "seller@example.com", offerId: "offer", recipient: "buyer@example.net",
    messageClass: "reply" as const, mailbox: "seller@example.com", threadId: "fixture-thread", replyId: "incoming-1",
    slot: "reply:incoming-1", subject: "Re: Fixture", body: "Fixture reply." };
  const resolve = () => ({ ...spec, channel: "email" as const, permission: "confirmed" as const,
    lawful: true, platformAllowed: true, disclosure: true, owned: true, optedOut: false,
    termsUnchanged: true, fundsAvailable: true, lockdownClear: true });
  const queued = queueCommunicationEffect(spec, resolve);
  const crashed = await run("mail-accept-and-crash", dbPath, fixtureLedger, queued.id);
  expect(crashed.signal).toBe("SIGKILL");
  expect(JSON.parse(fs.readFileSync(fixtureLedger, "utf8"))).toEqual([expect.objectContaining({ effectId: queued.id })]);
  expect(communicationEffects()).toMatchObject([expect.objectContaining({ id: queued.id, state: "sending" })]);
  const absent = await run("mail-reconcile-missing", dbPath, fixtureLedger, queued.id);
  expect(absent).toMatchObject({ code: 0, signal: null });
  expect(absent.output).toContain("sending");
  expect(communicationEffects()).toMatchObject([expect.objectContaining({ id: queued.id, state: "sending" })]);
  const restarted = await run("mail-restart", dbPath, fixtureLedger, queued.id);
  expect(restarted).toMatchObject({ code: 0, signal: null });
  expect(restarted.output).toContain("cannot be dispatched");
  expect(JSON.parse(fs.readFileSync(fixtureLedger, "utf8"))).toHaveLength(1);
  const recoveries = await Promise.all([
    run("mail-reconcile", dbPath, fixtureLedger, queued.id),
    run("mail-reconcile", dbPath, fixtureLedger, queued.id),
  ]);
  expect(recoveries.every(result => result.code === 0 && result.signal === null)).toBe(true);
  expect(recoveries.filter(result => result.output.includes("sent"))).toHaveLength(1);
  expect(communicationEffects()).toMatchObject([expect.objectContaining({ id: queued.id, state: "sent",
    receipt: { id: "fixture-mail-receipt-1", threadId: "fixture-thread" } })]);
  expect(JSON.parse(fs.readFileSync(fixtureLedger, "utf8"))).toHaveLength(1);
});

it("distinguishes no intent, explicit rejection and unknown model outcome", async () => {
  const db = createDatabase(":memory:").raw;
  try {
    const beforeDispatch = createOpenRouter({ db, apiKey: "fixture-only", dailyLimitNanos: 1_000_000,
      lifetimeLimitNanos: 1_000_000, transport: vi.fn<typeof fetch>(), beforeReserve: () => { throw Error("pre-intent stop"); } });
    await expect(beforeDispatch.chat([{ role: "user", content: "fixture" }])).rejects.toThrow("pre-intent stop");
    expect(db.prepare("SELECT COUNT(*) FROM provider_usage").pluck().get()).toBe(0);

    const rejectedTransport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("rejected", { status: 400 }))
      .mockResolvedValueOnce(Response.json({ id: "accepted-2", model: "z-ai/glm-5.3-flash-20260826",
        usage: { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52, cost: 0.000012 },
        choices: [{ message: { content: "fixture" }, finish_reason: "stop" }] }));
    const rejected = createOpenRouter({ db, apiKey: "fixture-only", dailyLimitNanos: 1_000_000,
      lifetimeLimitNanos: 1_000_000, transport: rejectedTransport });
    await expect(rejected.chat([{ role: "user", content: "fixture" }])).rejects.toMatchObject({ kind: "transport" });
    await expect(rejected.chat([{ role: "user", content: "fixture" }])).resolves.toMatchObject({ id: "accepted-2" });
    expect(db.prepare("SELECT status FROM provider_usage ORDER BY rowid").pluck().all()).toEqual(["rejected", "actual"]);

    const unknownTransport = vi.fn<typeof fetch>().mockRejectedValue(new Error("response lost"));
    const unknown = createOpenRouter({ db, apiKey: "fixture-only", dailyLimitNanos: 1_000_000,
      lifetimeLimitNanos: 1_000_000, transport: unknownTransport });
    await expect(unknown.chat([{ role: "user", content: "fixture" }])).rejects.toMatchObject({ kind: "usage" });
    await expect(unknown.chat([{ role: "user", content: "fixture" }])).rejects.toMatchObject({ kind: "usage" });
    expect(unknownTransport).toHaveBeenCalledTimes(1);
    expect(db.prepare("SELECT status FROM provider_usage ORDER BY rowid").pluck().all()).toEqual(["rejected", "actual", "unresolved"]);
  } finally { db.close(); }
});

it("treats explicit paid-model rejection as safe and blocks another call after unknown API outcome", async () => {
  const root = home();
  vi.stubEnv("ARCHIPELAGO_HOME", root);
  privateWrite("openai-connection.json", JSON.stringify({ key: "fixture-only-key", checkedAt: Date.now() }));
  const db = createDatabase(":memory:").raw;
  try {
    const tokenCount = () => Response.json({ input_tokens: 40 });
    const stream = () => {
      const response = { id: "openai-accepted-2", model: "gpt-6-luna", status: "completed",
        usage: { input_tokens: 40, output_tokens: 12 }, output: [{ type: "message", content: [{ type: "output_text", text: "fixture" }] }] };
      return new Response(`data: ${JSON.stringify({ type: "response.completed", response })}\n\n`,
        { headers: { "Content-Type": "text/event-stream" } });
    };
    const rejectedTransport = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => tokenCount())
      .mockResolvedValueOnce(new Response("explicit refusal", { status: 429 }))
      .mockImplementationOnce(async () => tokenCount())
      .mockImplementationOnce(async () => stream());
    const budget = { monthlyLimitNanos: 10_000_000, maxRequestNanos: 2_000_000 };
    const rejected = createOpenAi({ db, transport: rejectedTransport }, budget);
    await expect(rejected.chat([{ role: "user", content: "fixture" }])).rejects.toMatchObject({ kind: "budget" });
    await expect(rejected.chat([{ role: "user", content: "fixture" }])).resolves.toMatchObject({ id: "openai-accepted-2" });
    expect(rejectedTransport).toHaveBeenCalledTimes(4);
    expect(db.prepare("SELECT status FROM provider_usage ORDER BY rowid").pluck().all()).toEqual(["rejected", "actual"]);

    const unknownTransport = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => tokenCount())
      .mockRejectedValueOnce(new Error("response lost after dispatch"));
    const unknown = createOpenAi({ db, transport: unknownTransport }, budget);
    await expect(unknown.chat([{ role: "user", content: "fixture" }])).rejects.toMatchObject({ kind: "usage" });
    await expect(unknown.chat([{ role: "user", content: "fixture" }])).rejects.toMatchObject({ kind: "usage" });
    expect(unknownTransport).toHaveBeenCalledTimes(2);
    expect(db.prepare("SELECT status FROM provider_usage ORDER BY rowid").pluck().all()).toEqual(["rejected", "actual", "unresolved"]);
  } finally { db.close(); }
});
