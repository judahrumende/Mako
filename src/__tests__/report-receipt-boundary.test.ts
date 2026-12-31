import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { agentDirectory } from "../local-config.js";
import { withFinance } from "../manual-finance.js";
import { orderOperations } from "../order-operations.js";

const agent = "fixture-agent";
const id = "receipt-boundary";
const recipient = "fixture-buyer";
const endpoint = "https://fixture.invalid/report";
const account = "fixture-account";
const body = JSON.stringify({ recipient, artifact: '[{"sku":"SKU","beforeCents":100,"afterCents":125}]' });
const orders = orderOperations(agent);
let home: string;
let file: string;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "report-boundary-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_REPORT_DELIVERY_URL", endpoint);
  vi.stubEnv("ARCHIPELAGO_REPORT_DELIVERY_ACCOUNT", account);
  vi.stubEnv("ARCHIPELAGO_REPORT_DELIVERY_TOKEN", "fixture-only");
  vi.stubEnv("ARCHIPELAGO_REPORT_DELIVERY_IDEMPOTENT", "1");
  vi.stubEnv("ARCHIPELAGO_REPORT_RECIPIENT", recipient);
  const dir = agentDirectory(agent);
  mkdirSync(dir, { recursive: true });
  file = join(dir, "bank-orders.db");
  writeFileSync(join(dir, "agent.json"), JSON.stringify({
    name: "Fixture", instructions: "", keyEnv: "ARCHIPELAGO_KEY_FIXTURE",
    lifetimeLimitNanos: 1000, dailyLimitNanos: 1000, maxTurns: 1, providerChain: ["openrouter"],
  }));
  withFinance(f => f.saveBank({ name: "Fixture", bsb: "032001", accountNumber: "123456" }));
  await orders.issue({ id, optedIn: true, recipient, amountAud: "12.50", prompt: "Compare approved catalog.",
    catalog: { before: '{"SKU":100}', after: '{"SKU":125}', maxDirectCostAud: "8" } });
  await orders.settle(id, { statementId: "fixture-credit", amountCents: 1250, receivedAt: 1700000000000 });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

function inspect<T>(path: string, action: (db: Database.Database) => T) {
  const db = new Database(path, { fileMustExist: true });
  try { return action(db); } finally { db.close(); }
}

function tick(mode: "crash" | "restart", identity = account) {
  const child = spawnSync(process.execPath, ["--import", "tsx", "src/__tests__/fixtures/report-receipt-tick.ts", mode, agent],
    { encoding: "utf8", env: { ...process.env, ARCHIPELAGO_REPORT_DELIVERY_ACCOUNT: identity }, timeout: 15000 });
  if (child.error) throw child.error;
  expect(child.signal, child.stderr).toBe(mode === "crash" ? "SIGKILL" : null);
  if (mode === "restart") {
    expect(child.status, child.stderr).toBe(0);
    return JSON.parse(child.stdout);
  }
}

it("resumes a failed receipt commit only in the original account and stops after a committed restart", async () => {
  const key = inspect(file, db => {
    db.exec(`CREATE TRIGGER fail_receipt BEFORE UPDATE OF deliveryReceipt ON bank_report_orders
      BEGIN SELECT RAISE(ABORT, 'fixture receipt unavailable'); END`);
    return db.prepare("SELECT deliveryKey FROM bank_report_orders WHERE id=?").pluck().get(id);
  });
  expect(key).toMatch(/^archipelago-report-.+/);
  function evidence(count: number) {
    inspect(join(home, "fixture-effects.db"), db => {
      expect(db.prepare("SELECT * FROM calls").all()).toEqual(Array(count).fill({ key, body }));
      expect(db.prepare("SELECT * FROM effects").all()).toEqual([{ key, body, receipt: "fixture-ack" }]);
    });
  }
  tick("crash");
  evidence(1);
  const connectorId = createHash("sha256").update(JSON.stringify([endpoint, account])).digest("hex");
  expect(await orders.show(id)).toMatchObject({ state: "delivering", connectorId, deliveryStatus: { checks: 1 } });
  inspect(file, db => {
    expect(db.prepare("SELECT deliveryReceipt FROM bank_report_orders WHERE id=?").pluck().get(id)).toBeNull();
    db.exec("DROP TRIGGER fail_receipt");
  });
  await orders.retry(id);
  expect(tick("restart", "other-account")).toBeNull();
  evidence(1);
  expect(await orders.show(id)).toMatchObject({ state: "delivering", connectorId, deliveryStatus: { checks: 1 } });
  await orders.retry(id);
  tick("crash");
  expect(await orders.show(id)).toMatchObject({ state: "delivered", connectorId, deliveryReceipt: "fixture-ack" });
  expect((await orders.show(id)).deliveryStatus).toBeUndefined();
  expect(tick("restart")).toBeNull();
  evidence(2);
}, 75000);

it("retains a late acknowledgement without restoring reversed payment or sending again", async () => {
  let release!: (response: Response) => void;
  const response = new Promise<Response>(resolve => { release = resolve; });
  const send = vi.fn((_url: URL, _init: RequestInit) => response);
  vi.stubGlobal("fetch", send);
  const pending = orders.tick();
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  try {
    const [url, init] = send.mock.calls[0];
    expect(String(url)).toBe(endpoint);
    expect(init).toMatchObject({ method: "POST", redirect: "error", body });
    const headers = new Headers(init.headers);
    expect(headers.get("Authorization")).toBe("Bearer fixture-only");
    expect(headers.get("Idempotency-Key")).toBe(inspect(file, db =>
      db.prepare("SELECT deliveryKey FROM bank_report_orders WHERE id=?").pluck().get(id)));
    expect(await orders.reverse(id, "Fixture reversal during dispatch")).toMatchObject({ state: "reversed" });
  } finally {
    release(Response.json({ receipt: "late-ack" }));
  }
  expect(await pending).toMatchObject({ state: "reversed" });
  expect(await orders.show(id)).toMatchObject({ state: "reversed" });
  expect(inspect(file, db => db.prepare("SELECT deliveryReceipt FROM bank_report_orders WHERE id=?").pluck().get(id)))
    .toBe("late-ack");
  await orders.retry(id);
  expect(await orders.tick()).toBeNull();
  expect(send).toHaveBeenCalledOnce();
});
