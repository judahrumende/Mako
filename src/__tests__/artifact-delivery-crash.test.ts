import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import Database from "better-sqlite3";
import { afterEach, expect, it, vi } from "vitest";
import { createOrderStore, type OrderJobs } from "../orders.js";
import { withFinance } from "../manual-finance.js";
import { createConfiguredAgent } from "../local-config.js";
import { createDashboardServer } from "../dashboard/server.js";
import { chromium } from "playwright";

const artifact = '[{"sku":"FIXTURE-1","beforeCents":100,"afterCents":125}]';
const homes: string[] = [];
const child = path.join(process.cwd(), "src/__tests__/fixtures/order-delivery-recovery-child.ts");
afterEach(() => { vi.unstubAllEnvs(); for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true }); });

function run(mode: string, home: string, orderDb: string, id: string) {
  return new Promise<{ code: number | null; signal: NodeJS.Signals | null; output: string }>((resolve, reject) => {
    const processChild = spawn(process.execPath, ["--import", "tsx", child, mode, home, orderDb, id, artifact], {
      env: { ...process.env, ARCHIPELAGO_HOME: home }, stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    processChild.stdout.on("data", chunk => { output += String(chunk); });
    processChild.stderr.on("data", chunk => { output += String(chunk); });
    processChild.once("error", reject);
    processChild.once("close", (code, signal) => resolve({ code, signal, output }));
  });
}

function start(mode: string, home: string, orderDb: string, id: string) {
  let output = "";
  let resolveStarted!: () => void;
  const started = new Promise<void>(resolve => { resolveStarted = resolve; });
  let resolveDone!: (result: { code: number | null; signal: NodeJS.Signals | null; output: string }) => void;
  let rejectDone!: (error: Error) => void;
  const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null; output: string }>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  const processChild = spawn(process.execPath, ["--import", "tsx", child, mode, home, orderDb, id, artifact], {
    env: { ...process.env, ARCHIPELAGO_HOME: home }, stdio: ["ignore", "pipe", "pipe"],
  });
  const collect = (chunk: Buffer) => {
    output += String(chunk);
    if (output.includes("remote-call-started\n") || output.includes("lock-attempt-started\n")) resolveStarted();
  };
  processChild.stdout.on("data", collect);
  processChild.stderr.on("data", collect);
  processChild.once("error", rejectDone);
  processChild.once("close", (code, signal) => resolveDone({ code, signal, output }));
  return { started, done };
}

it("recovers accepted artifact delivery by the same idempotency key and blocks unpaid or reversed release", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-artifact-recovery-")); homes.push(home);
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  withFinance(finance => finance.saveBank({ name: "Fixture", bsb: "032001", accountNumber: "123456" }));
  const orderDb = path.join(home, "bank-orders.db");
  const jobs: OrderJobs = { enqueue: key => key, get: () => ({ state: "succeeded", output: artifact }) };
  let db = new Database(orderDb);
  let orders = createOrderStore(db, "fixture-agent", jobs);
  const paid = orders.create({ id: "generic-paid-report", optedIn: true, recipient: "fixture-buyer", amountAud: "12.50",
    prompt: "Create the reviewed fixture report.", catalog: { before: '{"FIXTURE-1":100}', after: '{"FIXTURE-1":125}', maxDirectCostAud: "8" } });
  orders.settle(paid.id, { statementId: "fixture-settlement-1", amountCents: paid.amountCents, receivedAt: 1_700_000_000_000 });
  const unpaid = orders.create({ id: "generic-unpaid-report", optedIn: true, recipient: "fixture-buyer", amountAud: "12.50",
    prompt: "A second fixture report.", catalog: { before: '{"FIXTURE-1":100}', after: '{"FIXTURE-1":125}', maxDirectCostAud: "8" } });
  db.close();

  const killed = await run("send-and-crash", home, orderDb, paid.id);
  expect(killed.signal).toBe("SIGKILL");
  db = new Database(orderDb);
  orders = createOrderStore(db, "fixture-agent", jobs);
  expect(orders.get(paid.id)).toMatchObject({ state: "delivering", connectorId: "fixture-idempotent-mailbox" });
  expect(JSON.parse(fs.readFileSync(path.join(home, "artifact-provider-fixture.json"), "utf8"))).toMatchObject({
    invocations: [expect.objectContaining({ recipient: "fixture-buyer", artifact })],
    effects: [expect.objectContaining({ receipt: "fixture-artifact-receipt-1" })],
  });
  db.close();

  const recovered = await run("restart", home, orderDb, paid.id);
  expect(recovered).toMatchObject({ code: 0, signal: null, output: "delivered\n" });
  const providerState = JSON.parse(fs.readFileSync(path.join(home, "artifact-provider-fixture.json"), "utf8")) as {
    invocations: Array<{ idempotencyKey: string; artifact: string }>; effects: Array<{ idempotencyKey: string; receipt: string }>;
  };
  expect(providerState.invocations).toHaveLength(2);
  expect(new Set(providerState.invocations.map(call => call.idempotencyKey)).size).toBe(1);
  expect(providerState.effects).toHaveLength(1);

  db = new Database(orderDb);
  orders = createOrderStore(db, "fixture-agent", jobs);
  const unpaidAttempt = await run("restart", home, orderDb, unpaid.id);
  expect(unpaidAttempt).toMatchObject({ code: 0, signal: null });
  expect(unpaidAttempt.output).toContain("active bank payment");
  expect(orders.reverse(paid.id, "Fixture reversal after delivery.")).toMatchObject({ state: "reversed" });
  const replayAfterReversal = await run("restart", home, orderDb, paid.id);
  expect(replayAfterReversal).toMatchObject({ code: 0, signal: null, output: "reversed\n" });
  const finalState = JSON.parse(fs.readFileSync(path.join(home, "artifact-provider-fixture.json"), "utf8"));
  expect(finalState.invocations).toHaveLength(2);
  expect(finalState.effects).toHaveLength(1);
  expect(orders.get(paid.id)).toMatchObject({ state: "reversed" });
  expect(db.prepare("SELECT deliveryReceipt FROM bank_report_orders WHERE id=?").pluck().get(paid.id))
    .toBe("fixture-artifact-receipt-1");
  db.close();
});

it("shows a masked, blocked review for an accepted delivery missing its local receipt", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-owner-delivery-review-")); homes.push(home);
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  withFinance(finance => finance.saveBank({ name: "Fixture", bsb: "032001", accountNumber: "123456" }));
  const directory = await createConfiguredAgent({ id: "fixture-agent", name: "Fixture Owner", instructions: "Review fixture work.", openRouterKey: "fixture-key" });
  const orderDb = path.join(directory, "bank-orders.db");
  const jobs: OrderJobs = { enqueue: key => key, get: () => ({ state: "succeeded", output: artifact }) };
  const db = new Database(orderDb);
  const orders = createOrderStore(db, "fixture-agent", jobs);
  const order = orders.create({ id: "fixture-delivery-review", optedIn: true, recipient: "review-recipient@example.test", amountAud: "12.50",
    prompt: "Create the reviewed fixture report.", catalog: { before: '{"FIXTURE-1":100}', after: '{"FIXTURE-1":125}', maxDirectCostAud: "8" } });
  orders.settle(order.id, { statementId: "fixture-review-payment", amountCents: order.amountCents, receivedAt: 1_700_000_000_000 });
  db.close();
  const killed = await run("send-and-crash", home, orderDb, order.id);
  expect(killed.signal).toBe("SIGKILL");
  expect(JSON.parse(fs.readFileSync(path.join(home, "artifact-provider-fixture.json"), "utf8"))).toMatchObject({
    effects: [expect.objectContaining({ recipient: "review-recipient@example.test", receipt: "fixture-artifact-receipt-1" })],
  });

  const server = createDashboardServer();
  const browser = await chromium.launch({ headless: true });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected local address.");
    const apiOrders = await fetch(`http://127.0.0.1:${address.port}/api/payments/fixture-agent`).then(response => response.json()) as {
      orders: Array<{ id: string; state: string; connectorId: string; deliveryReceipt?: string }>;
    };
    expect(apiOrders.orders).toContainEqual(expect.objectContaining({ id: order.id, state: "delivering", connectorId: "fixture-idempotent-mailbox" }));
    expect(apiOrders.orders.find(row => row.id === order.id)).not.toHaveProperty("deliveryReceipt");
    const page = await browser.newPage();
    page.setDefaultTimeout(5_000);
    await page.goto(`http://127.0.0.1:${address.port}/finance?tab=invoices&agent=fixture-agent`, { waitUntil: "domcontentloaded" });
    await page.getByText("Delivery outcome unconfirmed", { exact: false }).click();
    const warning = page.getByText(`Order ${order.id} may have reached r***@***.test through fixture-idempotent-mailbox, but no receipt was recorded.`, { exact: false });
    await warning.waitFor({ state: "visible" });
    expect(await warning.textContent()).not.toContain("review-recipient@example.test");
    expect(await page.locator("#invoice-rows").getByText("review-recipient@example.test", { exact: false }).count()).toBe(0);
    expect(await page.getByRole("button", { name: "Prepare report for delivery" }).count()).toBe(0);
    expect(await page.getByRole("button", { name: "Review delivery outcome" }).count()).toBe(0);
    await page.close();
  } finally {
    await browser.close();
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  }
});

it("allows one recovery claimant when two processes race after accepted delivery", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-artifact-recovery-race-")); homes.push(home);
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  withFinance(finance => finance.saveBank({ name: "Fixture", bsb: "032001", accountNumber: "123456" }));
  const orderDb = path.join(home, "bank-orders.db");
  const jobs: OrderJobs = { enqueue: key => key, get: () => ({ state: "succeeded", output: artifact }) };
  let db = new Database(orderDb);
  let orders = createOrderStore(db, "fixture-agent", jobs);
  const paid = orders.create({ id: "raced-paid-report", optedIn: true, recipient: "fixture-buyer", amountAud: "12.50",
    prompt: "Create the reviewed fixture report.", catalog: { before: '{"FIXTURE-1":100}', after: '{"FIXTURE-1":125}', maxDirectCostAud: "8" } });
  orders.settle(paid.id, { statementId: "fixture-race-settlement", amountCents: paid.amountCents, receivedAt: 1_700_000_000_000 });
  db.close();

  expect((await run("send-and-crash", home, orderDb, paid.id)).signal).toBe("SIGKILL");
  const first = start("restart-locked-held", home, orderDb, paid.id);
  await first.started;
  const second = start("restart-locked", home, orderDb, paid.id);
  await second.started;
  const loser = await second.done;
  fs.writeFileSync(path.join(home, "release-delivery-recovery.fixture"), "release");
  const winner = await first.done;
  expect(winner).toMatchObject({ code: 0, signal: null });
  expect(winner.output).toContain("delivered\n");
  expect(loser).toMatchObject({ code: 0, signal: null });
  expect(loser.output).toContain("busy\n");
  expect(loser.output).not.toContain("delivered\n");

  db = new Database(orderDb);
  orders = createOrderStore(db, "fixture-agent", jobs);
  expect(orders.get(paid.id)).toMatchObject({ state: "delivered", connectorId: "fixture-idempotent-mailbox",
    deliveryReceipt: "fixture-artifact-receipt-1" });
  const providerState = JSON.parse(fs.readFileSync(path.join(home, "artifact-provider-fixture.json"), "utf8")) as {
    invocations: Array<{ idempotencyKey: string }>; effects: Array<{ idempotencyKey: string; receipt: string }>;
  };
  expect(providerState.invocations).toHaveLength(2);
  expect(providerState.effects).toHaveLength(1);
  expect(providerState.invocations[0].idempotencyKey).toBe(providerState.invocations[1].idempotencyKey);
  expect(providerState.effects[0]).toMatchObject({ idempotencyKey: providerState.invocations[0].idempotencyKey,
    receipt: "fixture-artifact-receipt-1" });
  db.close();
}, 15_000);
