import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { growthService, growthSnapshot } from "../commerce/growth-service.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { createDashboardServer } from "../dashboard/server.js";
import { agentDirectory, createConfiguredAgent, stateFile } from "../local-config.js";
import { growthAccounting } from "../growth-accounting.js";
import { growthCostFingerprint } from "../growth-cost-sources.js";
import { reconcileUsage } from "../state/provider-usage.js";
import { withFinance, withFinanceDatabase } from "../manual-finance.js";

let home: string;
let server: ReturnType<typeof createDashboardServer>;
let url: string;

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "finance-position-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  await startDashboard();
});

async function startDashboard() {
  server = createDashboardServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected loopback listener");
  url = `http://127.0.0.1:${address.port}/api/finance-position`;
}

async function stopDashboard() {
  await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
}

afterEach(async () => {
  await stopDashboard();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

async function position() {
  const response = await fetch(url);
  expect(response.status).toBe(200);
  return response.json();
}

const policy = { seedCents: 10000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 };
const agent = "chief-of-staff";

it("traces a card deposit and partial refund without counting the settlement or fees twice", async () => {
  withFinance(finance => {
    finance.saveBudget(policy);
    finance.bindCardRoute({ reference: "AP4", agent, merchantReference: "merchant", amountCents: 5000 });
    finance.settleCardBatch({ batchId: "batch", statementId: "settlement", amountCents: 4900, receivedAt: Date.now(),
      rows: [{ reference: "AP4", merchantReference: "merchant", transactionId: "tx", grossCents: 5000,
        feeCents: 100, verifiedAt: Date.now() }] });
    finance.recordCardAdjustment({ reference: "AP4", statementId: "refund", refundCents: 1000, feeCents: 50,
      receivedAt: Date.now(), evidence: "Fixture refund" });
  });
  growthService({ action: "reconcile", approved: true, evidence: "Statement",
    cashExpensesCents: 0, laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0 });
  expect(await position()).toMatchObject({
    grossReceiptsCents: 5000, reversalsCents: 1000, feesCents: 150, receiptsCents: 3850,
    cashCents: 13850, restrictedCents: 4000, availableCents: 8850,
  });
});

function recordCharge(id: string, costNanos: number | null) {
  const db = new Database(stateFile(agentDirectory(id)));
  try {
    db.prepare(`INSERT INTO provider_usage (attempt_id,started_at,purpose,model,status,cost_nanos)
      VALUES (?,?,'agent_turn','fixture','actual',?)`).run("charge", new Date().toISOString(), costNanos);
  } finally { db.close(); }
}

it("requires current converted provider costs and never adds the same expense twice", async () => {
  await createConfiguredAgent({ id: agent, name: "Chief", instructions: "Review.", openRouterKey: "fixture" });
  withFinance(finance => finance.saveBudget(policy));
  const review = { action: "reconcile", approved: true, evidence: "Fixture statement",
    cashExpensesCents: 0, laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0 };
  growthService(review);
  recordCharge(agent, null);
  expect(() => growthService(review)).toThrow(/unavailable provider cost/);
  await stopDashboard();
  await startDashboard();
  expect(() => growthService(review)).toThrow(/unavailable provider cost/);
  expect(growthSnapshot()).toMatchObject({ reconciled: false, availableCents: 0 });
  expect(await position()).toMatchObject({ status: "review", availableCents: null });
  const db = new Database(stateFile(agentDirectory(agent)));
  try { reconcileUsage(db, "charge", 1_000_000_000); } finally { db.close(); }
  expect(await position()).toMatchObject({ status: "review", availableCents: null });
  growthService({ ...review, cashExpensesCents: 150 });
  expect(growthSnapshot()).toMatchObject({ reconciled: false, availableCents: 0 });
  expect(await position()).toMatchObject({ status: "review", availableCents: null });
  growthService({ ...review, usdRateCents: 150 });
  expect(growthSnapshot()).toMatchObject({ reconciled: false, availableCents: 0 });
  expect(await position()).toMatchObject({ status: "review", availableCents: null });
  withFinanceDatabase(db => {
    const accounting = growthAccounting(db);
    accounting.reserveWorker("job", "worker", "AP1", 150);
    accounting.recordWorkerCost("worker", 150, "Worker expense unrelated to Chief usage");
  });
  expect(growthSnapshot()).toMatchObject({ reconciled: false, availableCents: 0 });
  expect(await position()).toMatchObject({ status: "review", availableCents: null });
  growthService({ ...review, usdRateCents: 150, cashExpensesCents: 150 });
  expect(await position()).toMatchObject({ status: "ready", availableCents: 8700, expensesCents: 300 });
  await createConfiguredAgent({ id: "worker", name: "Worker", instructions: "Review.", openRouterKey: "fixture" });
  recordCharge("worker", 1_000_000_000);
  growthService({ ...review, usdRateCents: 150, cashExpensesCents: 150 });
  expect(growthSnapshot()).toMatchObject({ reconciled: true, availableCents: 8700 });
  expect(await position()).toMatchObject({ status: "ready", availableCents: 8700, expensesCents: 300 });
  const file = stateFile(agentDirectory(agent));
  fs.renameSync(file, `${file}.unavailable`);
  expect(() => growthService(review)).toThrow(/unavailable provider cost/);
  expect(growthSnapshot()).toMatchObject({ reconciled: false, availableCents: 0 });
  expect((await fetch(url)).status).toBe(503);
  expect(fs.existsSync(file)).toBe(false);
});

it.each(["unreportedReadCalls", "unreportedCalls"])("withholds funds across retries and restart for %s", async field => {
  withFinance(finance => finance.saveBudget(policy));
  const review = { action: "reconcile", approved: true, evidence: "Fixture statement", usdRateCents: 150,
    cashExpensesCents: 0, laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0 };
  const inbox = { market: "Australia", enabled: false, allowanceMills: 2000, pending: null,
    mailbox: null, mailboxName: null, lastPoll: 0, cursor: null, receivedThrough: new Date().toISOString() };
  growthService(review);
  expect(await position()).toMatchObject({ status: "ready", availableCents: 9000 });
  privateWrite("business-sales.json", JSON.stringify({ ...inbox, reservedMills: 0, [field]: 1 }));
  expect(await position()).toMatchObject({ status: "review", availableCents: null });
  expect(growthSnapshot().reconciled).toBe(false);
  expect(() => growthService(review)).toThrow(/unavailable provider cost/);
  expect(growthSnapshot()).toMatchObject({ reconciled: false, availableCents: 0, growthAvailableCents: 0 });
  expect(await position()).toMatchObject({ status: "review", availableCents: null });
  await stopDashboard();
  await startDashboard();
  expect(() => growthService(review)).toThrow(/unavailable provider cost/);
  expect(growthSnapshot()).toMatchObject({ reconciled: false, availableCents: 0 });
  expect(await position()).toMatchObject({ status: "review", availableCents: null });
  privateWrite("business-sales.json", JSON.stringify({ ...inbox, reservedMills: 1000, reportedMills: 1000 }));
  expect(await position()).toMatchObject({ status: "review", availableCents: null });
  expect(growthSnapshot()).toMatchObject({ reconciled: false, availableCents: 0 });
  growthService({ ...review, cashExpensesCents: 150 });
  expect(growthSnapshot()).toMatchObject({ reconciled: true, availableCents: 8850 });
  expect(await position()).toMatchObject({ status: "ready", availableCents: 8850, expensesCents: 150 });
});

it("withholds availability until reconciliation, and rejects incomplete or duplicate evidence", async () => {
  expect(await position()).toMatchObject({ status: "unconfigured", availableCents: null });
  expect(fs.existsSync(path.join(home, "manual-finance.db"))).toBe(false);
  withFinance(finance => finance.saveBudget(policy));
  expect(await position()).toMatchObject({ status: "review", capitalCents: 10000, availableCents: null });
  withFinanceDatabase((db, finance) => {
    const sourceFingerprint = growthCostFingerprint();
    if (!sourceFingerprint) throw new Error("Missing fixture cost evidence");
    growthAccounting(db).reconcile({ evidence: "Statement", cashExpensesCents: 0, laborCents: 0, holdsCents: 0,
      otherCommitmentsCents: 0, reconciledAt: Date.now(), sourceFingerprint, usdRateCents: null });
    finance.confirm({ agent, reference: "AP2", statementId: "transfer", amountCents: 2000, receivedAt: Date.now() });
  });
  expect(await position()).toMatchObject({ status: "ready", cashCents: 12000, availableCents: 9000, restrictedCents: 2000 });
  withFinanceDatabase(db => db.exec(`
    INSERT INTO bank_receipts SELECT 'AP3', agent, lower(statementId), amountCents, receivedAt, confirmedAt FROM bank_receipts;
  `));
  expect((await fetch(url)).status).toBe(503);
  withFinanceDatabase(db => db.exec("DELETE FROM bank_receipts WHERE reference='AP3'; DROP TABLE growth_worker_commitments"));
  expect((await fetch(url)).status).toBe(503);
});

it("shows capital separately from settled revenue, paid costs and outstanding obligations", async () => {
  withFinanceDatabase((db, finance) => {
    finance.saveBudget(policy);
    finance.saveBudget({ ...policy, seedCents: 12000 });
    finance.saveBudget({ ...policy, seedCents: 11500 });
    const receipt = { agent, reference: "AP1", statementId: "private-transfer", amountCents: 5000, receivedAt: Date.now() };
    finance.confirm(receipt);
    finance.confirm(receipt);
    for (const id of ["spent", "open"]) {
      finance.propose({ id, agent, merchant: "Tools", checkout: "https://example.com/checkout",
        reason: "Delivery", amountCents: 700, expectedRevenueCents: 2000 });
      finance.decide(id, "approved");
    }
    finance.decide("spent", "paid", 600);
    const accounting = growthAccounting(db);
    accounting.accept({ reference: "AP1", customerId: "buyer", kind: "audit", period: null,
      evidence: "Accepted report", acceptedAt: Date.now(), deliveryCostCents: 0, gstCents: 400 });
    accounting.reserveWorker("job", "worker", "AP1", 800);
    accounting.recordWorkerCost("worker", 200, "Verified cost");
    const sourceFingerprint = growthCostFingerprint();
    if (!sourceFingerprint) throw new Error("Missing fixture cost evidence");
    accounting.reconcile({ evidence: "Statement", cashExpensesCents: 300, laborCents: 0, holdsCents: 100,
      otherCommitmentsCents: 200, reconciledAt: Date.now(), sourceFingerprint, usdRateCents: null });
  });
  const result = await position();
  expect(result).toMatchObject({
    currency: "AUD", openingCents: 10000, depositsCents: 2000, withdrawalsCents: 500, capitalCents: 11500,
    receiptsCents: 5000, expensesCents: 1100, cashCents: 15400, commitmentsCents: 1500,
    reserveCents: 1000, liabilitiesCents: 500, availableCents: 12400,
  });
  expect(JSON.stringify(result)).not.toContain("private-transfer");
  withFinance(finance => finance.reverse("AP1", agent, "Refund sent"));
  expect(await position()).toMatchObject({ receiptsCents: 0, cashCents: 10400, availableCents: 7800 });
});
