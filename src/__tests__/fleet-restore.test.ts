import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { initializeAgent } from "../local-config.js";
import { withFinance } from "../manual-finance.js";
import { orderOperations } from "../order-operations.js";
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
  "DROP TABLE usage_reconciliations",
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
