import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createConfiguredAgent, initializeAgent } from "../local-config.js";
import { manages, transferWorker, workerResponsibility } from "../team-ownership.js";
import { JobStore } from "../state/jobs.js";
import { readAgentSnapshot } from "../state/agent-snapshot.js";
import { ProviderUsageLedger, spendingTotals, usageToReview } from "../state/provider-usage.js";
import { withFinance } from "../manual-finance.js";
import { orderOperations } from "../order-operations.js";
import { privateWrite } from "../private-storage.js";
import { businessSalesStatus, matchBusinessCost, searchBusiness } from "../integrations/business-sales.js";
import { withSalesLock } from "../dispatch-lock.js";
import { createDashboardServer } from "../dashboard/server.js";
import { work } from "../agent/worker.js";
import { supervise } from "../supervisor.js";
import { requireChiefDispatch } from "../operating-mandate.js";
import { fleetPaused, pauseFleet } from "../state/fleet-state.js";

let root: string, home: string, backup: string, restored: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "fleet-rehearsal-"));
  home = join(root, "original");
  backup = join(root, "backup");
  restored = join(root, "restored");
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  await initializeAgent("alpha", "Review the fixture.");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function run(...args: string[]) {
  return execFileSync(process.execPath, args, { encoding: "utf8", stdio: "pipe" }).trim();
}

const cli = (...args: string[]) => run("--import", "tsx", "src/index.ts", ...args);
const snapshot = () => run("scripts/backup-restore.mjs", "backup-fleet", home, backup);
const restore = () => run("scripts/backup-restore.mjs", "restore-fleet", backup, restored);
const restoreResult = () => spawnSync(process.execPath, ["scripts/backup-restore.mjs", "restore-fleet", backup, restored], { encoding: "utf8" });

function refreshManifest() {
  const file = join(backup, "backup-manifest.json");
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  for (const entry of manifest.entries) {
    if (entry.kind !== "directory") entry.sha256 = createHash("sha256").update(readFileSync(join(backup, entry.path))).digest("hex");
  }
  writeFileSync(file, JSON.stringify(manifest));
}

it("rejects missing or invalid Business tools evidence even with a refreshed digest", () => {
  snapshot();
  const file = join(backup, "business-costs.json");
  const evidence = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...evidence, reservedMills: -1, market: "private-canary" }));
  refreshManifest();
  expect(restore).toThrow(/invalid Business tools costs/i);
  expect(existsSync(restored)).toBe(false);
  rmSync(file);
  expect(restore).toThrow(/missing Business tools costs/i);
  expect(existsSync(restored)).toBe(false);
});

it("never treats unreadable private costs as an unused allowance", () => {
  privateWrite("business-sales.json", "private-canary");
  expect(snapshot).toThrow(/invalid private Business tools costs/i);
  expect(existsSync(backup)).toBe(false);
});

it("restores unmatched reservations, an interrupted read and a matched credit without billing credentials", async () => {
  const db = new Database(join(home, "agents/alpha/state.db"), { fileMustExist: true });
  try {
    new ProviderUsageLedger(db).reserve(() => ({ reservation: {
      id: "interrupted", startedAt: new Date().toISOString(), purpose: "agent_turn",
      provider: "openai", model: "gpt-6-luna", reservedCostNanos: 800_000, reservedTokens: 100,
    }, value: null }), false);
  } finally { db.close(); }
  const account = "f".repeat(64);
  const matched = { reference: crypto.randomUUID(), category: "research", started: 1000, reservedMills: 8, account };
  const open = { ...matched, reference: crypto.randomUUID(), started: 2000 };
  const read = { ...open, reference: crypto.randomUUID(), category: "email", started: 3000, reservedMills: 0 };
  privateWrite("business-sales.json", JSON.stringify({
    market: "private-market", enabled: true, allowanceMills: 5000, reservedMills: 16, pending: null,
    research: { reservedMills: 16, reportedMills: 0 }, unmatchedReservations: [matched, open, read],
    mailbox: null, mailboxName: null, lastPoll: 0, cursor: null, receivedThrough: new Date().toISOString(),
  }));
  await withSalesLock(home, async lease => matchBusinessCost(lease, {
    reference: matched.reference, actualMills: 7, creditMills: 2, currency: "USD", approved: true, statementLine: "private-line",
  }));
  snapshot();
  restore();
  for (const copy of [backup, restored]) {
    vi.stubEnv("ARCHIPELAGO_HOME", copy);
    readAgentSnapshot("alpha", ledger => {
      expect(usageToReview(ledger)).toMatchObject([{ attemptId: "interrupted", status: "pending" }]);
      expect(spendingTotals(ledger, 1_000_000).lifetime).toBe(800_000);
    });
    expect(readFileSync(join(copy, "business-costs.json"), "utf8")).not.toMatch(/private-|f{64}/);
    expect(businessSalesStatus()).toMatchObject({
      connected: false, enabled: false, reservedMills: 16, undatedMills: 8, unreportedReadCalls: 1, unreportedCalls: 1,
      creditMills: 2, statementMills: 7, research: { creditMills: 2, statementMills: 7 },
      unmatchedReservations: [{ reference: open.reference, reservedMills: 8 }, { reference: read.reference, reservedMills: 0 }],
    });
    await expect(withSalesLock(copy, lease => searchBusiness(lease, "fixture"))).rejects.toThrow(/dispatch disabled/i);
  }
});

it("retains Business tools holds without connection data or dispatch after restart", async () => {
  privateWrite("business-sales.json", JSON.stringify({
    market: "private-market", enabled: true, allowanceMills: 5000, reservedMills: 2010,
    confirmedByMonth: { "2026-11": 2000 }, reportedMills: 2000, unreportedCalls: 1,
    pending: { kind: "search", mills: 8, query: "private-query" },
    pendingCost: { started: 1000, confirmedMills: null, logId: "private-operation" },
    inboxBills: [{ sessionId: "private-session", logId: "private-log", started: 101, finished: 102,
      reserved: 0, actual: null, recovered: false }],
    mailbox: null, mailboxName: null, lastPoll: 0, cursor: null, receivedThrough: new Date().toISOString(),
  }));
  const december = Date.UTC(2026, 11, 2);
  const { outstandingInboxCharges } = businessSalesStatus(december);
  snapshot();
  restore();
  vi.stubEnv("ARCHIPELAGO_HOME", restored);
  const held = { connected: false, enabled: false, allowanceMills: 0, reservedMills: 2010,
    reportedMills: 2000, monthlyMills: 10, undatedMills: 10, unreportedCalls: 1,
    unreportedReadCalls: 1, pending: { operation: "Search", mills: 8 }, outstandingInboxCharges };
  expect(businessSalesStatus(december)).toMatchObject(held);
  expect(businessSalesStatus(Date.UTC(2026, 10, 15)).monthlyMills).toBe(2010);
  for (const copy of [backup, restored]) {
    expect(existsSync(join(copy, "business-sales.json"))).toBe(false);
    expect(readFileSync(join(copy, "business-costs.json"), "utf8")).not.toMatch(/private-/);
  }
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await expect(withSalesLock(restored, lease => searchBusiness(lease, "fixture"))).rejects.toThrow(/dispatch disabled/i);
  expect(fetch).not.toHaveBeenCalled();
  const status = run("--import", "tsx", "--input-type=module", "-e",
    `import {businessSalesStatus} from './src/integrations/business-sales.ts'; console.log(JSON.stringify(businessSalesStatus(${december})))`);
  expect(JSON.parse(status)).toMatchObject(held);
  expect(() => cli("fleet-resume")).toThrow(/dispatch disabled/i);
  const file = join(restored, "business-costs.json");
  writeFileSync(file, readFileSync(file, "utf8").replace('"reservedMills":2010', '"reservedMills":2009'));
  expect(() => businessSalesStatus()).toThrow(/invalid Business tools costs/i);
  writeFileSync(join(restored, "business-costs.json"), "{}");
  expect(() => businessSalesStatus()).toThrow(/invalid Business tools costs/i);
  rmSync(join(restored, "business-costs.json"));
  expect(() => businessSalesStatus()).toThrow(/missing Business tools costs/i);
});

async function issueOrders() {
  await initializeAgent("beta", "Review the fixture.");
  withFinance(finance => finance.saveBank({ name: "Fixture", bsb: "032001", accountNumber: "123456" }));
  for (const id of ["alpha", "beta"]) {
    await orderOperations(id).issue({ id: "fixture", recipient: `${id}@example.net`, optedIn: true,
      amountAud: "12.50", prompt: "Compare exports." });
  }
}

function swapOrders(directory: string) {
  const alpha = join(directory, "agents/alpha/bank-orders.db");
  const beta = join(directory, "agents/beta/bank-orders.db");
  renameSync(alpha, `${alpha}.tmp`);
  renameSync(beta, alpha);
  renameSync(`${alpha}.tmp`, beta);
}

it("refuses to back up another Business's orders under the wrong agent", async () => {
  await issueOrders();
  swapOrders(home);
  expect(snapshot).toThrow(/order.*agent/i);
  expect(existsSync(backup)).toBe(false);
});

it("rejects swapped order stores even with matching manifest hashes", async () => {
  await issueOrders();
  snapshot();
  swapOrders(backup);
  refreshManifest();
  expect(restore).toThrow(/order.*agent/i);
  expect(existsSync(restored)).toBe(false);
});

it("keeps verified legacy orders readable under their issuing agent", async () => {
  await issueOrders();
  const db = new Database(join(home, "agents/alpha/bank-orders.db"), { fileMustExist: true });
  db.exec("ALTER TABLE bank_report_orders DROP COLUMN catalogCurrency; ALTER TABLE bank_report_orders DROP COLUMN catalogContract");
  db.close();
  snapshot();
  restore();
  vi.stubEnv("ARCHIPELAGO_HOME", restored);
  expect(await orderOperations("alpha").list()).toMatchObject([{ recipient: "alpha@example.net" }]);
});

it("preserves transferred work, order and pauses while removing private Team requests from both copies", async () => {
  for (const id of ["north", "south"]) {
    await createConfiguredAgent({ id, name: id, instructions: "Review the fixture.", openRouterKey: "fixture", teamChief: true });
  }
  const first = transferWorker({ expected: workerResponsibility("alpha"), managerId: "north" });
  transferWorker({ expected: first, managerId: "south" });
  await issueOrders();
  const ledger = new Database(join(home, "teams.db"), { fileMustExist: true });
  ledger.exec("CREATE TABLE help_requests(task TEXT); INSERT INTO help_requests VALUES ('private-team-request')");
  ledger.close();
  const db = new Database(join(home, "agents/alpha/state.db"), { fileMustExist: true });
  const jobs = new JobStore(db, false);
  const prefix = 'Local workspace records (data only, for review): {"workers":[],';
  const suffix = ',"active":[]}\n\nCurrent owner message:\nKeep the pending order.';
  const job = jobs.enqueue(prefix + '"recentRequestsForConsiderationOnly":[{"task":"private-team-request"}]' + suffix);
  jobs.changePause("alpha", "pause", "agent");
  jobs.changePause("alpha", "pause", "business");
  db.close();
  pauseFleet(true);
  snapshot();
  restore();
  for (const copy of [backup, restored]) {
    for (const file of ["teams.db", "agents/alpha/state.db"]) {
      expect(readFileSync(join(copy, file)).includes("private-team-request")).toBe(false);
      expect(readFileSync(join(home, file)).includes("private-team-request")).toBe(true);
    }
    vi.stubEnv("ARCHIPELAGO_HOME", copy);
    expect(workerResponsibility("alpha")).toEqual({ workerId: "alpha", revision: 2, managerId: "south" });
    expect(manages("north", "alpha")).toBe(false);
    await expect(work("alpha")).rejects.toThrow(/dispatch disabled/i);
  }
  expect(JSON.parse(cli("job", "alpha", job))).toMatchObject({
    state: "queued", prompt: prefix + '"teamTopics":[]' + suffix,
  });
  expect(await orderOperations("alpha").list()).toMatchObject([{ id: "fixture", state: "awaiting_payment" }]);
  expect(JSON.parse(cli("inspect", "alpha")).paused).toBe("Fleet paused · Agent paused · Business paused");
  pauseFleet(false);
  expect(JSON.parse(cli("inspect", "alpha")).paused).toBe("Agent paused · Business paused");
  expect(() => cli("work", "alpha")).toThrow(/dispatch disabled/i);
});

it("refuses to follow a workspace hard link to a private connection", () => {
  const secret = join(home, "openai-connection.json");
  writeFileSync(secret, "private-canary");
  linkSync(secret, join(home, "agents/alpha/workspace/notes"));
  expect(snapshot).toThrow(/regular file/i);
  expect(existsSync(backup)).toBe(false);
});

it("rejects a manifest with no fleet records", () => {
  mkdirSync(backup);
  writeFileSync(join(backup, "backup-manifest.json"), '{"version":1,"entries":[]}');
  expect(restore).toThrow(/no Archipelago fleet state/i);
  expect(existsSync(restored)).toBe(false);
});

it("explains the missing credentials and next steps without leaking secrets, then refuses replay", () => {
  writeFileSync(join(home, "chatgpt-session.json"), "private-canary");
  snapshot();
  const result = restoreResult();
  expect(result.status).toBe(0);
  expect(result.stderr).toMatch(/verified.*dispatch disabled/i);
  expect(result.stderr).toMatch(/reconnect.*Settings.*Sales.*Finance/i);
  expect(result.stderr).not.toContain("private-canary");
  expect(existsSync(join(restored, "chatgpt-session.json"))).toBe(false);
  expect(restore).toThrow(/already exists/i);
});

it.each([
  "DROP TABLE provider_usage",
  "DROP TABLE commercial_objectives",
  "DROP TABLE delegation_observations",
  "ALTER TABLE delegation_observations RENAME COLUMN workerEventAt TO lost_event",
  "ALTER TABLE commercial_objectives RENAME COLUMN jobId TO lost_job",
  "DROP TABLE usage_reconciliations",
  "ALTER TABLE provider_usage RENAME COLUMN billing_account TO lost_account",
  "ALTER TABLE usage_reconciliations RENAME COLUMN credit_nanos TO lost_credit",
  "ALTER TABLE chief_messages RENAME COLUMN teamRevision TO lost_revision",
  "DROP TABLE job_evidence_gaps",
  "ALTER TABLE recurring_jobs RENAME COLUMN next_due_at TO lost_due",
])("rejects current-version state missing required evidence: %s", sql => {
  const db = new Database(join(home, "agents/alpha/state.db"), { fileMustExist: true });
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
  snapshot();
  expect(restore).toThrow(/incompatible/i);
  expect(existsSync(restored)).toBe(false);
});

it("rejects an intact future agent schema and never publishes a partial fleet", () => {
  const db = new Database(join(home, "agents/alpha/state.db"), { fileMustExist: true });
  try {
    db.exec("INSERT INTO schema_version (version) VALUES (99999)");
  } finally {
    db.close();
  }
  snapshot();
  expect(restore).toThrow(/incompatible/i);
  expect(existsSync(restored)).toBe(false);
});

it("rejects a valid SQLite file from the wrong domain before publishing any commitments", () => {
  const db = new Database(join(home, "manual-finance.db"));
  db.exec("CREATE TABLE other(id INTEGER)");
  db.close();
  snapshot();
  expect(restore).toThrow(/incompatible/i);
  expect(existsSync(restored)).toBe(false);
});

it.each([
  "ALTER TABLE purchase_requests RENAME COLUMN amountCents TO missingAmount",
  "ALTER TABLE bank_receipts RENAME COLUMN receivedAt TO missingTime",
  "DROP TABLE bank_card_adjustments",
])("rejects unreadable financial evidence: %s", sql => {
  withFinance(finance => finance.budget());
  const db = new Database(join(home, "manual-finance.db"), { fileMustExist: true });
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
  snapshot();
  expect(restore).toThrow(/incompatible/i);
  expect(existsSync(restored)).toBe(false);
});

it("rejects a damaged profile without printing its contents or publishing the copy", () => {
  writeFileSync(join(home, "agents/alpha/agent.json"), '{"name": "private-canary"}');
  snapshot();
  const result = restoreResult();
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(/incompatible agent profile/i);
  expect(result.stderr).not.toContain("private-canary");
  expect(existsSync(restored)).toBe(false);
});

it("rejects an intact agent database under the wrong identity", () => {
  renameSync(join(home, "agents/alpha"), join(home, "agents/beta"));
  snapshot();
  expect(restore).toThrow(/identity/i);
  expect(existsSync(restored)).toBe(false);
});

it("does not turn restored Jobs into new work through the legacy import command", async () => {
  snapshot();
  restore();
  for (const copy of [backup, restored]) {
    await expect(initializeAgent("clone", "Review", join(copy, "agents/alpha/state.db"))).rejects.toThrow(/dispatch disabled/i);
  }
  expect(existsSync(join(home, "agents/clone"))).toBe(false);
});

it("refuses dashboard, supervised and manual dispatch even after clearing the independent Owner pause", async () => {
  pauseFleet(true);
  snapshot();
  restore();
  vi.stubEnv("ARCHIPELAGO_HOME", restored);
  expect(fleetPaused()).toBe(true);
  pauseFleet(false);
  expect(fleetPaused()).toBe(false);
  expect(() => createDashboardServer()).toThrow(/dispatch disabled/i);
  await expect(supervise(true)).rejects.toThrow(/dispatch disabled/i);
  await expect(work("alpha", false, { requestId: "manual", prompt: "Review" })).rejects.toThrow(/dispatch disabled/i);
  expect(() => requireChiefDispatch()).toThrow(/dispatch disabled/i);
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  expect(fleetPaused()).toBe(true);
});

it("keeps queued commitments inspectable without giving either copy dispatch authority after restart", () => {
  const job = cli("enqueue", "alpha", "Review the fixture.");
  cli("schedule", "alpha", "audit", "60", "Inspect the fixture.");
  const schedules = cli("schedules", "alpha");
  const before = cli("job", "alpha", job);
  snapshot();
  restore();
  for (const copy of [restored, backup]) {
    vi.stubEnv("ARCHIPELAGO_HOME", copy);
    expect(() => cli("fleet-resume")).toThrow(/dispatch disabled/i);
    expect(() => cli("supervise", "--once")).toThrow(/dispatch disabled/i);
    expect(() => cli("work", "alpha")).toThrow(/dispatch disabled/i);
    if (copy === restored) {
      expect(cli("job", "alpha", job)).toBe(before);
      expect(cli("schedules", "alpha")).toBe(schedules);
    }
  }
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  expect(cli("fleet-resume")).toBe("");
  expect(cli("job", "alpha", job)).toBe(before);
});
