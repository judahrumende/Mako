import { confirmOperatingMandate, operatingMandate } from "../operating-mandate.js";
import { createOpenRouter, OPENROUTER_MODEL } from "../inference/openrouter.js";
import { getAgentDetail } from "../dashboard/agent-service.js";
import { upgradeExistingAgents } from "../state/agent-snapshot.js";
import { createOpenAi } from "../inference/chatgpt.js";
import { agentOperation } from "../dashboard/agent-operations.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { growthService, growthSnapshot } from "../commerce/growth-service.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { salesService } from "../dashboard/sales-service.js";
import { tools } from "./fixtures/business-tools.js";
import { spendingTools } from "./fixtures/spending-tools.js";
import { withSalesLock } from "../dispatch-lock.js";
import { businessSalesStatus, checkBusinessMail, searchBusiness, sendBusinessMail } from "../integrations/business-sales.js";
import { createDashboardServer } from "../dashboard/server.js";
import { agentDirectory, createConfiguredAgent, stateFile } from "../local-config.js";
import { growthAccounting } from "../growth-accounting.js";
import { financeHistory } from "../finance-history.js";
import { growthCostFingerprint } from "../growth-cost-sources.js";
import { reconcileUsage, remainingMonthlyAllowance } from "../state/provider-usage.js";
import { pauseFleet } from "../state/fleet-state.js";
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
  vi.unstubAllGlobals();
  await stopDashboard();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

async function position() {
  const response = await fetch(url, { headers: { Connection: "close" } });
  expect(response.status).toBe(200);
  return response.json();
}

const policy = { seedCents: 10000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 };
const agent = "chief-of-staff";

it("separates order contribution from all-time Profit through replay, restart and reversal", async () => {
  withFinanceDatabase((db, finance) => {
    finance.saveBudget(policy);
    finance.confirm({ reference: "AP1", agent, statementId: "private-transfer", amountCents: 5000, receivedAt: Date.now() });
    growthAccounting(db).accept({ reference: "AP1", customerId: "buyer", kind: "audit", period: null,
      evidence: "Buyer confirmed", acceptedAt: Date.now(), deliveryCostCents: 600, gstCents: 400 });
  });
  const review = { action: "reconcile", approved: true, evidence: "Statement",
    cashExpensesCents: 1300, laborCents: 500, holdsCents: 100, otherCommitmentsCents: 300 };
  growthService(review);
  expect((await position()).results).toMatchObject({ profitCents: null, orders: [{ contributionCents: null }] });
  const allocate = (target: string, sourceId: string, amountCents: number, category = "cash") =>
    growthService({ action: "allocate-cost", approved: true, target, sourceId, amountCents, category, evidence: "Receipt" });
  allocate("AP1", "delivery", 600);
  allocate("AP1", "delivery", 600);
  expect(() => allocate("shared", "delivery", 600)).toThrow(/different allocation/);
  allocate("AP1", "time", 500, "labor");
  allocate("acquisition:AP1", "ads", 300);
  allocate("shared", "subscription", 400);
  await stopDashboard();
  await startDashboard();
  expect((await position()).results).toMatchObject({ profitCents: 2800, sharedCents: 400,
    orders: [{ reference: "AP1", contributionCents: 3200, acquisitionCents: 300, deliveryCents: 600, laborCents: 500 }] });
  withFinance(finance => finance.reverse("AP1", agent, "Refund sent"));
  expect((await position()).results).toMatchObject({ profitCents: -1800,
    orders: [{ accepted: false, refundsCents: 5000, contributionCents: -1400 }] });
});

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
    results: { profitCents: null, orders: [{ refundsCents: 1000, feesCents: 150, contributionCents: null, accepted: false }] },
  });
});

async function chargedOrder(id = agent, nanos = 1_000_000_000, deliveryCostCents = 0, secondNanos = 0) {
  const directory = await createConfiguredAgent({ id, name: "Agent", instructions: "Review.", openRouterKey: "fixture" });
  const usage = new Database(stateFile(directory));
  try {
    const insert = usage.prepare(`INSERT INTO provider_usage (attempt_id,started_at,purpose,model,status,cost_nanos,job_id,billing_account)
      VALUES (?,?,'agent_turn','fixture','actual',?,'AP1','fixture-account')`);
    insert.run("charge", new Date().toISOString(), nanos);
    if (secondNanos) insert.run("second", new Date().toISOString(), secondNanos);
  } finally { usage.close(); }
  withFinanceDatabase((db, finance) => {
    finance.saveBudget(policy);
    finance.confirm({ reference: "AP1", agent, statementId: "transfer", amountCents: 5000, receivedAt: Date.now() });
    const ledger = growthAccounting(db);
    ledger.accept({ reference: "AP1", customerId: "buyer", kind: "audit", period: null,
      evidence: "Buyer confirmed", acceptedAt: Date.now(), deliveryCostCents, gstCents: 0 });
    if (id === "worker") ledger.reserveWorker("job", id, "AP1", 200);
  });
  if (id === "worker") growthService({ action: "worker-cost", approved: true, agentId: id, jobId: "job",
    actualCents: 150, evidence: "Worker statement" });
  const review = (cashExpensesCents: number, usdRateCents = 150) => growthService({ action: "reconcile", approved: true,
    evidence: "Bank statement", usdRateCents, cashExpensesCents, laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0 });
  const allocate = (amountCents: number, target = "AP1", sourceId = `provider:${id}:charge`, category = "cash") =>
    growthService({ action: "allocate-cost", approved: true, sourceId, category, target, amountCents, evidence: "Receipt" });
  review(150);
  allocate(0, "acquisition:AP1", "ads");
  allocate(0, "AP1", "time", "labor");
  return { review, allocate };
}

it("requires the exact net conversion on the recorded order, including after reversal", async () => {
  const { allocate } = await chargedOrder();
  expect(() => allocate(0)).toThrow();
  expect(() => allocate(150, "shared")).toThrow();
  allocate(150);
  expect((await position()).results).toMatchObject({ profitCents: 4850, orders: [{ contributionCents: 4850 }] });
  withFinance(finance => finance.reverse("AP1", agent, "Refund"));
  expect((await position()).results).toMatchObject({ profitCents: -150, orders: [{ contributionCents: -150 }] });
});

it("excludes Worker charges from additional costs and withholds legacy duplicates", async () => {
  const { allocate, review } = await chargedOrder("worker");
  expect(() => allocate(150)).toThrow();
  withFinanceDatabase(db => growthAccounting(db).allocateCost({ sourceId: "PROVIDER:WORKER:CHARGE",
    category: "cash", amountCents: 150, target: "AP1", evidence: "Legacy duplicate" }));
  expect((await position()).results).toMatchObject({ profitCents: null, orders: [{ contributionCents: null }] });
  review(0);
  expect((await position()).results).toMatchObject({ profitCents: 4850, orders: [{ contributionCents: 4850 }] });
});

it("rejects aggregate substitutions and corrects a net charge once after restart", async () => {
  const { allocate, review } = await chargedOrder(agent, 1_000_000_000, 150);
  allocate(150);
  withFinanceDatabase(db => db.exec("UPDATE growth_cost_allocations SET target='shared' WHERE amountCents=150"));
  expect((await position()).results).toMatchObject({ profitCents: null, orders: [{ contributionCents: null }] });
  withFinanceDatabase(db => db.exec("UPDATE growth_cost_allocations SET target='AP1' WHERE amountCents=150"));
  await agentOperation(agent, "reconcile", { attemptId: "charge", currency: "USD",
    statementLine: "credit", costNanos: 1_000_000_000, creditNanos: 200_000_000 });
  await stopDashboard();
  await startDashboard();
  expect((await position()).results.profitCents).toBeNull();
  const origin = new URL(url).origin;
  const adjust = () => fetch(`${origin}/api/growth`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "reconcile", approved: true, evidence: "Net statement", usdRateCents: 150,
      cashExpensesCents: 120, laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0 }) });
  expect((await Promise.all([adjust(), adjust()])).map(response => response.status)).toEqual([200, 200]);
  expect((await position()).results.profitCents).toBeNull();
  expect(() => allocate(150)).toThrow();
  allocate(120);
  allocate(120);
  review(120);
  expect((await position()).results).toMatchObject({ profitCents: 4880, orders: [{ contributionCents: 4880 }],
    corrections: [{ previousCents: 150, previousTarget: "AP1" }] });
});

it.each([[150, 120, 150], [140, 112, 150], [140, 112, 0]])("requires the verified Worker credit at rate %i for net %i and acceptance %i", async (rate, net, floor) => {
  const { review } = await chargedOrder("worker", 1_000_000_000, floor);
  review(0);
  const adjust = (actualCents: number) => growthService({ action: "worker-cost", approved: true,
    jobId: "job", agentId: "worker", actualCents, evidence: "Net Worker statement" });
  expect(() => adjust(120)).toThrow();
  await agentOperation("worker", "reconcile", { attemptId: "charge", currency: "USD",
    statementLine: "worker-credit", costNanos: 1_000_000_000, creditNanos: 200_000_000 });
  review(0, rate);
  expect((await position()).results.profitCents).toBeNull();
  expect(() => adjust(net - 1)).toThrow();
  adjust(net);
  adjust(net);
  await stopDashboard();
  await startDashboard();
  expect(await position()).toMatchObject({ expensesCents: net, commitmentsCents: 200 - net,
    results: { profitCents: 5000 - net, orders: [{ contributionCents: 5000 - net, workerCents: net }] } });
  expect(financeHistory(Date.now()).ordered.filter(row => row.proposalId === "job").map(row => row.amountCents))
    .toEqual([-150, 150 - net]);
  withFinance(finance => finance.reverse("AP1", agent, "Refund"));
  expect((await position()).results).toMatchObject({ profitCents: -net, orders: [{ contributionCents: -net }] });
});

it("does not use a credit to erase an unexplained Worker payment difference", async () => {
  const { review } = await chargedOrder("worker", 1_000_000_000, 150);
  const payment = (actualCents: number) => growthService({ action: "worker-cost", approved: true,
    jobId: "job", agentId: "worker", actualCents, evidence: "Worker statement" });
  payment(155);
  await agentOperation("worker", "reconcile", { attemptId: "charge", currency: "USD",
    statementLine: "worker-credit", costNanos: 1_000_000_000, creditNanos: 200_000_000 });
  review(0, 160);
  expect(() => payment(128)).toThrow();
  expect(await position()).toMatchObject({ status: "review", results: { profitCents: null, workerCents: 155 } });
});

it.each([[150, 120, 140, 112], [140, 112, 100, 80]])(
  "revalues a Worker credit from rate %i after unrelated Chief usage and restart", async (rate, first, corrected, net) => {
    await createConfiguredAgent({ id: agent, name: "Chief", instructions: "Review.", openRouterKey: "fixture" });
    const { review, allocate } = await chargedOrder("worker", 1_000_000_000, 150);
    await agentOperation("worker", "reconcile", { attemptId: "charge", currency: "USD",
      statementLine: "worker-credit", costNanos: 1_000_000_000, creditNanos: 200_000_000 });
    const adjust = (actualCents: number) => growthService({ action: "worker-cost", approved: true,
      jobId: "job", agentId: "worker", actualCents, evidence: "Revised conversion" });
    review(0, rate);
    adjust(first);
    recordCharge(agent, 1_000_000_000);
    await stopDashboard();
    await startDashboard();
    expect(() => adjust(net)).toThrow(/Reconcile/);
    review(corrected, corrected);
    adjust(net);
    adjust(net);
    allocate(corrected, "shared", `provider:${agent}:charge`);
    expect(await position()).toMatchObject({ expensesCents: net + corrected, results: {
      profitCents: 5000 - net - corrected, orders: [{ workerCents: net, contributionCents: 5000 - net }] } });
    expect(financeHistory(Date.now()).ordered.filter(row => row.proposalId === "job").map(row => row.amountCents))
      .toEqual([-150, 150 - first, first - net]);
  });

it("keeps seed above the reserve available before a fresh fleet's first review", () => {
  withFinance(finance => finance.saveBudget(policy));
  expect(growthSnapshot()).toMatchObject({ availableCents: 9000, reconciled: false });
});

it.each([[1_000_000_000, 0], [600_000_000, 400_000_000]])(
  "blocks seed spending when a recorded Worker charge disappears with %i nanos billed first", async (first, second) => {
    const { review } = await chargedOrder("worker", first, 150, second);
    review(0);
    withFinance(finance => finance.propose({ id: "tools", agent, merchant: "Tools", checkout: "https://example.com/checkout",
      reason: "Delivery", amountCents: 700, expectedRevenueCents: 2000 }));
    const approve = () => withFinance(finance => finance.decide("tools", "approved"));
    const setCharge = (status: "actual" | "rejected") => {
      const usage = new Database(stateFile(agentDirectory("worker")));
      try { usage.prepare("UPDATE provider_usage SET status=? WHERE attempt_id='charge'").run(status); }
      finally { usage.close(); }
    };
    setCharge("rejected");
    expect.soft(growthSnapshot()).toMatchObject({ availableCents: 0, reconciled: false });
    review(0);
    await stopDashboard();
    await startDashboard();
    expect.soft(growthSnapshot()).toMatchObject({ availableCents: 0, reconciled: false });
    expect(await position()).toMatchObject({ status: "review", availableCents: null,
      results: { profitCents: null, workerCents: 150, orders: [{ contributionCents: null }] } });
    expect(approve).toThrow(/available budget/);
    setCharge("actual");
    review(0);
    expect((await position()).results).toMatchObject({ profitCents: 4850, workerCents: 150 });
    expect(approve().status).toBe("approved");
  });

it("rejects a substituted Worker job on replay, increase and subsequent reduction", async () => {
  const { review } = await chargedOrder("worker", 1_000_000_000, 150);
  const adjust = (actualCents: number) => growthService({ action: "worker-cost", approved: true,
    jobId: "job", agentId: "worker", actualCents, evidence: "Worker statement" });
  await agentOperation("worker", "reconcile", { attemptId: "charge", currency: "USD",
    statementLine: "worker-credit", costNanos: 1_000_000_000, creditNanos: 200_000_000 });
  review(0, 140);
  adjust(112);
  const changeJob = (job: string) => {
    const usage = new Database(stateFile(agentDirectory("worker")));
    try { usage.prepare("UPDATE provider_usage SET job_id=? WHERE attempt_id='charge'").run(job); }
    finally { usage.close(); }
  };
  changeJob("other");
  review(0, 140);
  expect.soft(() => adjust(112)).toThrow();
  expect(await position()).toMatchObject({ status: "review", availableCents: null, results: { profitCents: null } });
  review(0, 150);
  expect.soft(() => adjust(120)).toThrow();
  await stopDashboard();
  await startDashboard();
  review(0, 100);
  expect.soft(() => adjust(80)).toThrow();
  expect.soft((await position()).results).toMatchObject({ profitCents: null, workerCents: 112 });
  changeJob("AP1");
  review(0, 100);
  adjust(80);
  expect(financeHistory(Date.now()).ordered.filter(row => row.proposalId === "job").map(row => row.amountCents))
    .toEqual([-150, 38, 32]);
});

it.each([false, true])("recovers a rejected pending Worker attempt after restart with earlier charge %s", async billed => {
  const directory = await createConfiguredAgent({ id: "worker", name: "Worker", instructions: "Review.", openRouterKey: "fixture" });
  withFinanceDatabase((db, finance) => {
    finance.saveBudget(policy);
    growthAccounting(db).reserveWorker("job", "worker", "AP1", 200);
  });
  const adjust = () => growthService({ action: "worker-cost", approved: true,
    jobId: "job", agentId: "worker", actualCents: 150, evidence: "Worker statement" });
  const db = new Database(stateFile(directory));
  try {
    const dispatch = (transport: typeof fetch) => createOpenRouter({ db, apiKey: "fixture",
      dailyLimitNanos: 2_000_000_000, lifetimeLimitNanos: 2_000_000_000, transport })
      .chat([{ role: "user", content: "Review locally." }]);
    if (billed) await dispatch(async () => Response.json({ id: "charged", model: OPENROUTER_MODEL,
      usage: { prompt_tokens: 40, completion_tokens: 5, cost: 1 }, choices: [{ message: { content: "Done." } }] }));
    await expect(dispatch(async () => {
      adjust();
      expect(growthSnapshot().availableCents).toBe(0);
      return new Response(null, { status: 429 });
    })).rejects.toThrow(/429/);
    db.exec("UPDATE provider_usage SET job_id='other' WHERE status='rejected'");
    expect(growthSnapshot().availableCents).toBe(0);
    expect(adjust).toThrow(/evidence changed/);
    db.exec("UPDATE provider_usage SET job_id=NULL, cost_nanos=10000 WHERE status='rejected'");
    expect(growthSnapshot().availableCents).toBe(0);
    expect(adjust).toThrow(/evidence changed/);
    db.exec("UPDATE provider_usage SET cost_nanos=NULL WHERE status='rejected'");
  } finally { db.close(); }
  await stopDashboard();
  await startDashboard();
  growthService({ action: "reconcile", approved: true, evidence: "Statement", usdRateCents: 150,
    cashExpensesCents: 0, laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0 });
  expect(await position()).toMatchObject({ status: "ready", expensesCents: 150, commitmentsCents: 50,
    providerExpenses: { unmatched: 0, audCents: billed ? 150 : 0 } });
  adjust();
  expect(financeHistory(Date.now()).ordered.filter(row => row.proposalId === "job").map(row => row.amountCents))
    .toEqual([-150]);
});

it("retains only matched Worker rejections through an increase and a credit", async () => {
  const directory = await createConfiguredAgent({ id: "worker", name: "Worker", instructions: "Review.", openRouterKey: "fixture" });
  withFinanceDatabase((db, finance) => {
    finance.saveBudget(policy);
    growthAccounting(db).reserveWorker("job", "worker", "AP1", 200);
    finance.propose({ id: "tools", agent, merchant: "Tools", checkout: "https://example.com/checkout",
      reason: "Delivery", amountCents: 700, expectedRevenueCents: 2000 });
  });
  const adjust = (actualCents: number) => growthService({ action: "worker-cost", approved: true,
    jobId: "job", agentId: "worker", actualCents, evidence: "Worker statement" });
  const review = (usdRateCents: number) => growthService({ action: "reconcile", approved: true, evidence: "Statement",
    usdRateCents, cashExpensesCents: 0, laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0 });
  const approve = () => withFinance(finance => finance.decide("tools", "approved"));
  const db = new Database(stateFile(directory));
  try {
    const insert = db.prepare(`INSERT INTO provider_usage (attempt_id,started_at,purpose,model,status,cost_nanos,billing_account,answered)
      VALUES (?,?,'agent_turn','fixture',?,?,'fixture-account',0)`);
    const at = new Date().toISOString();
    insert.run("charge", at, "actual", 1_000_000_000);
    insert.run("matched", at, "pending", null);
    adjust(150);
    db.exec("UPDATE provider_usage SET status='rejected' WHERE attempt_id='matched'");
    review(150);
    expect((await position()).status).toBe("ready");
    const fingerprint = growthCostFingerprint();
    insert.run("unrelated", at, "rejected", null);
    expect(growthCostFingerprint()).toBe(fingerprint);
    review(200);
    adjust(200);
    db.exec("DELETE FROM provider_usage WHERE attempt_id='unrelated'");
    expect((await position()).status).toBe("ready");
    await stopDashboard();
    await startDashboard();
    db.exec("UPDATE provider_usage SET attempt_id='substitute' WHERE attempt_id='matched'");
    expect(() => adjust(200)).toThrow(/evidence changed/);
    expect(approve).toThrow(/available budget/);
    db.exec("UPDATE provider_usage SET attempt_id='matched', provider='chatgpt' WHERE attempt_id='substitute'");
    review(200);
    expect(() => adjust(200)).toThrow(/evidence changed/);
    db.exec("UPDATE provider_usage SET provider='openrouter' WHERE attempt_id='matched'");
    review(200);
    db.exec("UPDATE provider_usage SET status='actual', cost_nanos=0 WHERE attempt_id='matched'");
    expect(() => adjust(200)).toThrow(/evidence changed/);
    db.exec("UPDATE provider_usage SET status='rejected', cost_nanos=NULL WHERE attempt_id='matched'");
    await agentOperation("worker", "reconcile", { attemptId: "charge", currency: "USD",
      statementLine: "worker-credit", costNanos: 1_000_000_000, creditNanos: 200_000_000 });
    review(200);
    adjust(160);
    await stopDashboard();
    await startDashboard();
    db.exec("DELETE FROM provider_usage WHERE attempt_id='matched'");
    review(200);
    expect(await position()).toMatchObject({ status: "review", availableCents: null });
    expect(() => adjust(160)).toThrow(/evidence changed/);
    expect(approve).toThrow(/available budget/);
    insert.run("matched", at, "rejected", null);
    adjust(160);
    expect(await position()).toMatchObject({ status: "ready", expensesCents: 160, commitmentsCents: 40 });
    withFinanceDatabase(db => {
      const ledger = growthAccounting(db);
      expect(ledger.workerHasAllowance(ledger.allocations()[0])).toBe(false);
    });
    expect(approve().status).toBe("approved");
  } finally { db.close(); }
});

it("accepts a previously unconfirmed Worker charge after restart only for its original job", async () => {
  await createConfiguredAgent({ id: "worker", name: "Worker", instructions: "Review.", openRouterKey: "fixture" });
  withFinanceDatabase((db, finance) => {
    finance.saveBudget(policy);
    growthAccounting(db).reserveWorker("job", "worker", "AP1", 150);
  });
  await modelCall("worker", "fixture-api", "worker-request");
  const adjust = (actualCents: number) => growthService({ action: "worker-cost", approved: true,
    jobId: "job", agentId: "worker", actualCents, evidence: "Worker statement" });
  adjust(150);
  const [charge] = (await position()).providerExpenses.models;
  expect(charge.actualNanos).toBeNull();
  await stopDashboard();
  await startDashboard();
  await agentOperation("worker", "reconcile", { attemptId: charge.attemptId, currency: "USD",
    statementLine: "worker-credit", costNanos: 1_000_000_000, creditNanos: 200_000_000 });
  const review = () => growthService({ action: "reconcile", approved: true, evidence: "Statement", usdRateCents: 150,
    cashExpensesCents: 0, laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0 });
  const usage = new Database(stateFile(agentDirectory("worker")));
  try {
    usage.exec("UPDATE provider_usage SET job_id='other'");
    review();
    expect(() => adjust(120)).toThrow();
    usage.exec("UPDATE provider_usage SET job_id=NULL");
  } finally { usage.close(); }
  review();
  adjust(120);
  adjust(120);
  expect(await position()).toMatchObject({ expensesCents: 120, commitmentsCents: 30 });
  expect(financeHistory(Date.now()).ordered.filter(row => row.proposalId === "job").map(row => row.amountCents))
    .toEqual([-150, 30]);
});

it("adds a new Worker attempt without replacing earlier credit evidence", async () => {
  const { review } = await chargedOrder("worker", 1_000_000_000, 150);
  const adjust = (actualCents: number) => growthService({ action: "worker-cost", approved: true,
    jobId: "job", agentId: "worker", actualCents, evidence: "Worker statement" });
  await agentOperation("worker", "reconcile", { attemptId: "charge", currency: "USD",
    statementLine: "worker-credit", costNanos: 1_000_000_000, creditNanos: 200_000_000 });
  review(0);
  adjust(120);
  const usage = new Database(stateFile(agentDirectory("worker")));
  try {
    usage.prepare(`INSERT INTO provider_usage (attempt_id,started_at,purpose,model,status,cost_nanos,job_id,billing_account)
      VALUES ('another',?,'agent_turn','fixture','actual',200000000,'AP1','fixture-account')`).run(new Date().toISOString());
  } finally { usage.close(); }
  review(0);
  adjust(150);
  review(0, 140);
  adjust(140);
  expect(financeHistory(Date.now()).ordered.filter(row => row.proposalId === "job").map(row => row.amountCents))
    .toEqual([-150, 30, -30, 10]);
});

it("refreshes same-total Worker evidence before covering a newly credited charge", async () => {
  const { review } = await chargedOrder("worker", 1_000_000_000, 150);
  const adjust = (actualCents: number) => growthService({ action: "worker-cost", approved: true,
    jobId: "job", agentId: "worker", actualCents, evidence: "Worker statement" });
  await agentOperation("worker", "reconcile", { attemptId: "charge", currency: "USD",
    statementLine: "initial-credit", costNanos: 1_000_000_000, creditNanos: 200_000_000 });
  review(0);
  adjust(120);

  const usage = new Database(stateFile(agentDirectory("worker")));
  try {
    usage.prepare(`INSERT INTO provider_usage (attempt_id,started_at,purpose,model,status,cost_nanos,job_id,billing_account)
      VALUES ('another',?,'agent_turn','fixture','actual',200000000,'AP1','fixture-account')`).run(new Date().toISOString());
    usage.exec(`INSERT INTO usage_reconciliations (attempt_id,reconciled_at,cost_nanos,estimated_nanos,credit_nanos)
      VALUES ('another',datetime('now'),200000000,200000000,200000000)`);
  } finally { usage.close(); }
  review(0);
  expect((await position()).status).toBe("review");
  adjust(120);
  expect((await position()).status).toBe("ready");
  const latest = withFinanceDatabase(db => db.prepare(
    "SELECT json_extract(review,'$.workerSources') AS sources FROM worker_cost_adjustments WHERE jobId='job' ORDER BY id DESC LIMIT 1",
  ).get());
  expect(JSON.parse(latest?.sources ?? "[]")).toContainEqual(expect.objectContaining({
    actualNanos: 200_000_000, creditNanos: 200_000_000, status: "actual",
  }));
});

it("applies successive credits only to the original Worker charges", async () => {
  const { review } = await chargedOrder("worker", 500_000_000, 150, 500_000_000);
  const adjust = (actualCents: number) => growthService({ action: "worker-cost", approved: true,
    jobId: "job", agentId: "worker", actualCents, evidence: "Net Worker statement" });
  const credit = (attemptId: string) => agentOperation("worker", "reconcile", { attemptId, currency: "USD",
    statementLine: `credit-${attemptId}`, costNanos: 500_000_000, creditNanos: 100_000_000 });
  await credit("charge");
  review(0);
  adjust(135);
  await credit("second");
  review(0, 140);
  adjust(112);
  expect(await position()).toMatchObject({ results: { profitCents: 4888, orders: [{ contributionCents: 4888 }] } });
  const usage = new Database(stateFile(agentDirectory("worker")));
  try { usage.exec("UPDATE provider_usage SET job_id='other' WHERE attempt_id='second'"); }
  finally { usage.close(); }
  review(0, 112);
  expect(() => adjust(90)).toThrow();
  expect((await position()).results.profitCents).toBeNull();
  expect(financeHistory(Date.now()).ordered.filter(row => row.proposalId === "job").map(row => row.amountCents))
    .toEqual([-150, 15, 23]);
});

it("revalues the same confirmed Worker credit without replaying earlier adjustments", async () => {
  const { review } = await chargedOrder("worker", 1_000_000_000, 150);
  await agentOperation("worker", "reconcile", { attemptId: "charge", currency: "USD",
    statementLine: "worker-credit", costNanos: 1_000_000_000, creditNanos: 200_000_000 });
  for (const [rate, actualCents] of [[140, 112], [100, 80], [140, 112]]) {
    review(0, rate);
    growthService({ action: "worker-cost", approved: true, jobId: "job", agentId: "worker",
      actualCents, evidence: "Revised conversion" });
    expect(await position()).toMatchObject({ expensesCents: actualCents, results: { profitCents: 5000 - actualCents } });
  }
  expect(financeHistory(Date.now()).ordered.filter(row => row.proposalId === "job").map(row => row.amountCents))
    .toEqual([-150, 38, 32, -32]);
});

it("keeps separate fractional charges and never substitutes an unrelated receipt", async () => {
  const { allocate, review } = await chargedOrder(agent, 1);
  const usage = new Database(stateFile(agentDirectory(agent)));
  try {
    usage.prepare(`INSERT INTO provider_usage (attempt_id,started_at,purpose,model,status,cost_nanos)
      VALUES ('second',?,'agent_turn','fixture','actual',1)`).run(new Date().toISOString());
  } finally { usage.close(); }
  review(2);
  allocate(1);
  allocate(1, "shared", "other");
  expect((await position()).results.profitCents).toBeNull();
  review(3);
  allocate(1, "shared", `provider:${agent}:second`);
  expect(await position()).toMatchObject({ providerExpenses: { audCents: 2 },
    results: { profitCents: 4997, orders: [{ contributionCents: 4999 }] } });
});

it.each([[0, 0], [1, 1], [10_000_000, 2]])("rounds %i net nanos up once per charge", async (nanos, cents) => {
  const { allocate, review } = await chargedOrder(agent, nanos);
  review(cents);
  allocate(cents);
  expect((await position()).results).toMatchObject({ profitCents: 5000 - cents, orders: [{ contributionCents: 5000 - cents }] });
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
  try { reconcileUsage(db, "charge", 1_000_000_000, 0, "fixture-charge"); } finally { db.close(); }
  expect(await position()).toMatchObject({ status: "review", availableCents: null });
  growthService({ ...review, cashExpensesCents: 150 });
  expect(growthSnapshot()).toMatchObject({ reconciled: false, availableCents: 0 });
  expect(await position()).toMatchObject({ status: "review", availableCents: null, results: { profitCents: null } });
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
  growthService({ action: "allocate-cost", target: "shared", sourceId: "PROVIDER:chief-of-staff:charge",
    category: "cash", amountCents: 150, evidence: "Converted charge", approved: true });
  expect((await position()).results).toMatchObject({ profitCents: -300, orders: [], sharedCents: 150 });
  await createConfiguredAgent({ id: "worker", name: "Worker", instructions: "Review.", openRouterKey: "fixture" });
  recordCharge("worker", 1_000_000_000);
  expect((await position()).results.profitCents).toBeNull();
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
  expect(await position()).toMatchObject({ status: "review", availableCents: null, providerExpenses: { tools: { audCents: null } } });
  expect(growthSnapshot().reconciled).toBe(false);
  expect(() => growthService(review)).toThrow(/unavailable provider cost/);
  expect(growthSnapshot()).toMatchObject({ reconciled: false, availableCents: 0, growthAvailableCents: 0 });
  expect(await position()).toMatchObject({ status: "review", availableCents: null });
  await stopDashboard();
  await startDashboard();
  expect(() => growthService(review)).toThrow(/unavailable provider cost/);
  expect(growthSnapshot()).toMatchObject({ reconciled: false, availableCents: 0 });
  expect(await position()).toMatchObject({ status: "review", availableCents: null });
  await expect(salesService({ action: "reconcile-inbox-cost" })).rejects.toThrow();
  await salesService({ action: "acknowledge-business-cost", approved: true });
  expect(await position()).toMatchObject({ status: "review", availableCents: null });
});

it("keeps aggregate statement totals without inventing historical category amounts", async () => {
  privateWrite("business-sales.json", JSON.stringify({
    market: "Australia", enabled: false, allowanceMills: 2000, reservedMills: 10, reportedMills: 2,
    statementMills: 6, creditMills: 1, research: { reservedMills: 8, reportedMills: 0 }, email: { reservedMills: 2, reportedMills: 2 },
    pending: null, mailbox: null, mailboxName: null, lastPoll: 0, cursor: null, receivedThrough: new Date().toISOString(),
  }));
  expect((await position()).providerExpenses.tools).toMatchObject({
    statementMills: 6, creditMills: 1, research: { statementMills: null, creditMills: null },
    email: { reportedMills: 2, statementMills: null, creditMills: null },
  });
});

function restoreBillingRecords(sql: string) {
  const db = new Database(path.join(home, "sales.db"));
  try { db.exec(sql); } finally { db.close(); }
  fs.chmodSync(path.join(home, "sales.db"), 0o600);
}

it("keeps the legacy hold when a scoped statement from 0346ac9 cannot be excluded", async () => {
  await stopDashboard();
  restoreBillingRecords(`CREATE TABLE sales_billing_statements (
      digest TEXT PRIMARY KEY, reference TEXT NOT NULL UNIQUE, actualMills INTEGER NOT NULL, creditMills INTEGER NOT NULL
    );
    INSERT INTO sales_billing_statements VALUES
      ('d59afd76357ba546bfa7820e059924ed627b08fa52f7ac6c48991879e96f4fd9','591a5739-2a6a-4989-8e38-51f390b73a37',6,1)`);
  const reference = "376828ed-508b-41c8-b330-6158ff3de53d";
  const totals = { reservedMills: 16, reportedMills: 0, statementMills: 6, creditMills: 1 };
  privateWrite("business-sales.json", JSON.stringify({
    market: "Australia", enabled: false, allowanceMills: 2000, ...totals, research: totals,
    pending: null, mailbox: null, mailboxName: null, lastPoll: 0, cursor: null, receivedThrough: new Date().toISOString(),
    unmatchedReservations: [{ reference, category: "research", started: 1777863722123, reservedMills: 8 }],
  }));
  await startDashboard();
  await expect(salesService({ action: "match-business-cost", approved: true, currency: "USD", actualMills: 6,
    creditMills: 1, reference, statementLine: "original-line", statementTime: "2026-05-04T03:02:02Z" })).rejects.toThrow(/already have been used/);
  await stopDashboard();
  await startDashboard();
  expect((await position()).providerExpenses).toMatchObject({ unmatched: 1, tools: {
    ...totals, research: totals, unmatchedReservations: [{ reference, reservedMills: 8 }],
  } });
});

it("matches legacy reservations only to a unique statement time and protects the line after restart", async () => {
  const started = Date.parse("2026-05-04T03:02:01.123Z");
  const unmatchedReservations = [0, 1000, 1200, 2000, 3000, 4000].map((offset, index) => ({
    reference: crypto.randomUUID(), started: started + offset, category: "research", reservedMills: 8,
    account: index === 3 ? "a".repeat(64) : index === 5 ? "b".repeat(64) : undefined,
  }));
  privateWrite("business-sales.json", JSON.stringify({
    market: "Australia", enabled: false, allowanceMills: 2000, reservedMills: 48, reportedMills: 0,
    pending: null, mailbox: null, mailboxName: null, lastPoll: 0, cursor: null, receivedThrough: new Date().toISOString(),
    research: { reservedMills: 48, reportedMills: 0 }, unmatchedReservations,
  }));
  const [first, ambiguous, , modern, last, separate] = (await position()).providerExpenses.tools.unmatchedReservations;
  const match = { action: "match-business-cost", approved: true, currency: "USD", actualMills: 6, creditMills: 1,
    reference: first.reference, statementLine: "original-line" };
  await expect(salesService(match)).rejects.toThrow();
  await expect(salesService({ ...match, statementTime: "2026-05-04T03:02:02Z" })).rejects.toThrow();
  await expect(salesService({ ...match, reference: ambiguous.reference, statementTime: "2026-05-04T03:02:02Z" })).rejects.toThrow();
  expect((await position()).providerExpenses.unmatched).toBe(6);
  await salesService({ ...match, statementTime: "2026-05-04T03:02:01Z" });
  await stopDashboard();
  await startDashboard();
  await expect(salesService({ ...match, reference: modern.reference })).rejects.toThrow();
  await salesService({ ...match, reference: modern.reference, statementLine: "modern-line" });
  await stopDashboard();
  await startDashboard();
  await salesService({ ...match, reference: separate.reference, statementLine: "modern-line" });
  await expect(salesService({ ...match, reference: last.reference, statementLine: "modern-line",
    statementTime: "2026-05-04T03:02:04Z" })).rejects.toThrow();
  expect((await position()).providerExpenses).toMatchObject({ unmatched: 3, tools: {
    reservedMills: 48, statementMills: 18, creditMills: 3, research: { statementMills: 18, creditMills: 3 },
  } });
});

it.each(["fleet", "Chief"])("respects a %s pause when recovering a project key from an outstanding read", async scope => {
  await createConfiguredAgent({ id: agent, name: "Chief", instructions: "Review.", openRouterKey: "fixture" });
  const actualFetch = fetch;
  const { origin } = new URL(url);
  async function pause(paused: boolean) {
    if (scope === "fleet") return pauseFleet(paused);
    const response = await actualFetch(`${origin}/api/agents/${agent}/${paused ? "pause" : "resume"}`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: "{}",
    });
    expect(response.status).toBe(200);
  }
  const now = Date.now();
  const sessionId = "trs_original";
  const email = "fixture@composio.agentmail.to";
  const mailbox = { id: `${email}.fixture`, email, expiresAt: now + 86400000 };
  privateWrite("business-mcp.json", JSON.stringify({ key: "original", userId: "archipelago_fixture",
    sessionId, url: "https://backend.composio.dev/mcp/fixture" }));
  privateWrite("business-sales.json", JSON.stringify({
    market: "Australia", enabled: false, allowanceMills: 0, reservedMills: 0, pending: null,
    mailbox, mailboxName: null, lastPoll: 0, cursor: null, receivedThrough: new Date(now).toISOString(),
    inboxBills: [{ sessionId, logId: "log_read", mailboxId: mailbox.id, started: now, finished: now,
      reserved: 0, actual: null, recovered: false }],
  }));
  const keys: (string | null)[] = [];
  let pauseDuringLookup = false;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    keys.push(new Headers(init?.headers).get("x-api-key"));
    expect(String(input)).toBe("https://backend.composio.dev/api/v3.1/logs/tool_execution/log_read");
    if (pauseDuringLookup) await pause(true);
    return Response.json({ id: "log_read", timestamp: new Date(now).toISOString(), type: "tool.execution",
      status: "success", metadata: { credential_source: "instant_account", session_id: sessionId, instant_charge: "0" } });
  });
  const recover = () => salesService({ action: "connect-business", key: "replacement" });
  const savedKey = () => JSON.parse(fs.readFileSync(path.join(home, "business-mcp.json"), "utf8")).key;
  await pause(true);
  await expect(recover()).rejects.toMatchObject({ status: 403 });
  expect(keys).toEqual([]);
  expect(savedKey()).toBe("original");
  await pause(false);
  pauseDuringLookup = true;
  await expect(recover()).rejects.toMatchObject({ status: 403 });
  expect(keys).toEqual(["replacement"]);
  expect(savedKey()).toBe("original");
  pauseDuringLookup = false;
  await pause(false);
  await expect(recover()).resolves.toMatchObject({ allowanceMills: 0, reservedMills: 0, unreportedReadCalls: 1 });
  expect(savedKey()).toBe("replacement");
  await pause(true);
  await expect(salesService({ action: "reconcile-inbox-cost" })).resolves.toMatchObject({ unreportedReadCalls: 0 });
  expect(keys).toEqual(["replacement", "replacement", "replacement"]);
});

it("recovers an expired project key at 32 outstanding reads without another inbox request", async () => {
  withFinance(finance => finance.saveBudget(policy));
  const email = "fixture@composio.agentmail.to";
  const now = Date.now();
  const sessionId = "trs_original";
  const userId = "archipelago_fixture";
  privateWrite("business-mcp.json", JSON.stringify({ key: "expired", userId, sessionId, url: "https://backend.composio.dev/mcp/fixture" }));
  privateWrite("business-sales.json", JSON.stringify({
    market: "Australia", enabled: false, allowanceMills: 2000, reservedMills: 2000, reportedMills: 2000, pending: null,
    mailbox: { id: `${email}.fixture`, email, expiresAt: now + 86400000 }, mailboxName: null,
    lastPoll: 0, cursor: null, receivedThrough: new Date(now - 1000).toISOString(),
  }));
  const logs = new Map<string, string>();
  let amount: string | undefined;
  let nonLogRequests = 0;
  const actualFetch = fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const target = new URL(input instanceof Request ? input.url : String(input));
    if (target.hostname === "127.0.0.1") return actualFetch(input, init);
    const key = new Headers(init?.headers).get("x-api-key");
    if (target.pathname.startsWith("/api/v3.1/logs/tool_execution/")) {
      if (key === "expired") return new Response(null, { status: 401 });
      const id = path.basename(target.pathname);
      return Response.json({ id, timestamp: logs.get(id), type: "tool.execution", status: "success",
        context: { user_id: key === "wrong-user" ? "another" : userId },
        metadata: { credential_source: "instant_account", session_id: key === "replacement" || key === "wrong-user" ? sessionId : "other",
          instant_charge: amount } });
    }
    nonLogRequests++;
    expect(target.pathname).toBe("/mcp/fixture");
    if (init?.method !== "POST") return new Response(null, { status: 405 });
    const request = JSON.parse(String(init.body));
    const respond = (result: unknown) => Response.json({ jsonrpc: "2.0", id: request.id, result });
    if (request.method === "initialize") return respond({
      protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" },
    });
    if (request.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (request.method === "tools/list") return respond({ tools });
    expect(request.params.name).toBe("AGENT_MAIL_LIST_MESSAGES");
    const id = `log_${logs.size}`;
    logs.set(id, new Date().toISOString());
    return respond({ content: [{ type: "text", text: JSON.stringify({ successful: true, log_id: id, data: { messages: [] } }) }] });
  });
  const poll = () => salesService({ action: "check-replies" });
  const check = () => salesService({ action: "reconcile-inbox-cost" });
  const connect = (key: string) => salesService({ action: "connect-business", key });
  for (let i = 0; i < 32; i++) await poll();
  expect(logs.size).toBe(32);
  const requests = nonLogRequests;
  const held = { email, allowanceMills: 2000, reservedMills: 2000, reportedMills: 2000, unreportedReadCalls: 32 };
  await expect(check()).rejects.toThrow(/log unavailable/);
  await expect(connect("wrong-project")).rejects.toThrow();
  await expect(connect("wrong-user")).rejects.toThrow();
  await expect(check()).rejects.toThrow(/log unavailable/);
  expect(await connect("replacement")).toMatchObject(held);
  expect(await connect("replacement")).toMatchObject(held);
  await stopDashboard();
  await startDashboard();
  await expect(poll()).rejects.toThrow(/outstanding inbox charges/);
  await expect(check()).rejects.toThrow(/Invalid reported tool charge/);
  expect(await salesService()).toMatchObject({ business: held });
  expect(await position()).toMatchObject({ status: "review", availableCents: null });
  amount = "0.01";
  const charged = { email, unreportedReadCalls: 31, reservedMills: 2010, reportedMills: 2010,
    pending: { operation: "Unexpected charge for inbox read", mills: 10 } };
  expect(await check()).toMatchObject(charged);
  expect(await connect("replacement")).toMatchObject(charged);
  await expect(poll()).rejects.toThrow(/unexpected inbox charge/);
  expect(await position()).toMatchObject({ status: "review", availableCents: null });
  expect(nonLogRequests).toBe(requests);
});

it.each(["new", "legacy", "reused session ID", "legacy reused", "legacy full", "legacy reused full", "legacy reused mixed full"])("keeps the rejected project's hold without blocking the mailbox owner (%s)", async source => {
  withFinance(finance => finance.saveBudget(policy));
  const email = "fixture@composio.agentmail.to";
  const inbox = { inbox_id: `${email}.fixture` };
  const now = Date.now();
  const legacy = source.startsWith("legacy");
  const count = source.endsWith("full") ? 32 : 1;
  const rejectedSession = source.includes("reused") ? "trs_original" : "trs_wrong";
  const mixed = source.includes("mixed");
  const ownerSession = mixed || source === "legacy reused full" ? "trs_original" : "trs_owner";
  privateWrite("business-mcp.json", JSON.stringify({ key: "expired", userId: "archipelago_fixture",
    sessionId: "trs_original", url: "https://backend.composio.dev/mcp/fixture" }));
  privateWrite("business-sales.json", JSON.stringify({
    market: "Australia", enabled: false, allowanceMills: 2000, reservedMills: 2000, reportedMills: 2000, pending: null,
    mailbox: { id: inbox.inbox_id, email, expiresAt: now + 86400000 }, mailboxName: null,
    lastPoll: 0, cursor: null, receivedThrough: new Date(now - 1000).toISOString(),
    inboxBills: legacy ? Array.from({ length: count }, (_, i) => ({ sessionId: rejectedSession,
      logId: mixed && i === 16 ? "log_legacy_owner" : `log_wrong_${i}`,
      started: mixed && i === 16 ? now - 1 : now, finished: now, reserved: 0, actual: null, recovered: false })) : [],
  }));
  const actualFetch = fetch;
  let timestamp = "";
  const reads: string[] = [];
  const lookups: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const target = new URL(input instanceof Request ? input.url : String(input));
    if (target.hostname === "127.0.0.1") return actualFetch(input, init);
    const key = new Headers(init?.headers).get("x-api-key");
    if (target.pathname === "/api/v3.1/tool_router/session") {
      const session = key === "wrong" ? rejectedSession : ownerSession;
      return Response.json({ session_id: session, mcp: { url: `${target.origin}/mcp/fixture` } });
    }
    if (target.pathname.startsWith("/api/v3.1/logs/tool_execution/")) {
      const id = path.basename(target.pathname);
      lookups.push(id);
      if (mixed && key === "owner" && id === "log_legacy_owner") {
        return Response.json({ id, timestamp: new Date(now).toISOString(), type: "tool.execution", status: "success",
          metadata: { credential_source: "instant_account", session_id: ownerSession, instant_charge: "0.02" } });
      }
      if (key === "wrong" && id === "log_wrong_0") {
        return Response.json({ id: "log_wrong_0", timestamp: new Date(now).toISOString(), type: "tool.execution",
          status: "success", metadata: { credential_source: "instant_account", session_id: rejectedSession, instant_charge: "0" } });
      }
      if (key !== "owner" || id !== "log_owner") return new Response(null, { status: 403 });
      return Response.json({ id: "log_owner", timestamp, type: "tool.execution", status: "success",
        metadata: { credential_source: "instant_account", session_id: ownerSession, instant_charge: "0.01" } });
    }
    if (init?.method !== "POST") return new Response(null, { status: 405 });
    const request = JSON.parse(String(init.body));
    const respond = (result: unknown) => Response.json({ jsonrpc: "2.0", id: request.id, result });
    if (request.method === "initialize") return respond({
      protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" },
    });
    if (request.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (request.method === "tools/list") return respond({ tools });
    reads.push(request.params.name);
    timestamp = new Date().toISOString();
    return respond({ content: [{ type: "text", text: JSON.stringify({
      successful: true, log_id: `log_${key}`, data: { inboxes: key === "owner" ? [inbox] : [{ inbox_id: `${email}.other` }] },
      instant_charge: legacy && key === "wrong" ? { currency: "USD", amount: "0" } : undefined,
    }) }] });
  });
  const connect = (key: string) => salesService({ action: "connect-business", key });
  await expect(connect("wrong")).rejects.toThrow();
  expect(await salesService()).toMatchObject({ business: { email, unreportedReadCalls: count } });
  await stopDashboard();
  await startDashboard();
  expect(await connect("owner")).toMatchObject({ email, unreportedReadCalls: count + 1, reservedMills: 2000 });
  await stopDashboard();
  await startDashboard();
  if (count === 32) await expect(salesService({ action: "check-replies" })).rejects.toThrow(/outstanding inbox charges/);
  await expect(connect("wrong")).rejects.toThrow();
  expect(await salesService({ action: "reconcile-inbox-cost" })).toMatchObject({
    unreportedReadCalls: count, reportedMills: 2010, reservedMills: 2010, pending: { mills: 10 },
  });
  await salesService({ action: "acknowledge-business-cost", approved: true });
  await expect(salesService({ action: "reconcile-inbox-cost" })).rejects.toThrow();
  expect(await salesService()).toMatchObject({ business: { pending: null, unreportedReadCalls: count, reportedMills: 2010 } });
  if (mixed) {
    const status = await salesService();
    if (!status || typeof status !== "object" || !("business" in status)) throw new Error("Missing Sales status");
    const charges = status.business.outstandingInboxCharges;
    expect(new Set(charges.map(charge => charge.reference)).size).toBe(32);
    expect(JSON.stringify(charges)).not.toMatch(/log_|trs_|owner|expired|wrong/);
    const selected = charges.find(charge => charge.started === now - 1);
    if (!selected) throw new Error("Missing later inbox charge");
    const reconcile = (reference: unknown) => salesService({ action: "reconcile-inbox-cost", reference });
    await stopDashboard();
    await startDashboard();
    lookups.length = 0;
    await expect(reconcile(charges[0].reference)).rejects.toThrow(/log unavailable/);
    const held = { unreportedReadCalls: 31, reportedMills: 2030, reservedMills: 2030, pending: { mills: 20 } };
    expect(await reconcile(selected.reference)).toMatchObject(held);
    await stopDashboard();
    await startDashboard();
    for (const stale of [selected.reference, "log_wrong_0", null, ""]) {
      await expect(reconcile(stale)).rejects.toThrow();
    }
    expect(lookups).toEqual(["log_wrong_0", "log_legacy_owner"]);
    expect(await salesService()).toMatchObject({ business: { ...held, outstandingInboxCharges: charges.filter(charge => charge !== selected) } });
  }
  expect(await position()).toMatchObject({ status: "review", availableCents: null });
  expect(reads).toEqual(["AGENT_MAIL_LIST_POD_INBOXES", "AGENT_MAIL_LIST_POD_INBOXES"]);
});

it.each(["0", "0.01"])("matches inbox bills after restart and requires a new review for a USD %s read", async readCharge => {
  const actualFetch = fetch;
  let timestamp = "";
  let session = "trs_fixture";
  let amount: string | undefined;
  let mailbox: { email: string; inbox_id: string; deactivate_at: string } | undefined;
  let logId = "log_create";
  let returnedId = logId;
  let polls = 0;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const target = new URL(input instanceof Request ? input.url : String(input));
    if (target.hostname === "127.0.0.1") return actualFetch(input, init);
    expect(target.origin).toBe("https://backend.composio.dev");
    if (target.pathname === "/api/v3.1/tool_router/session") {
      return Response.json({ session_id: session, mcp: { url: `${target.origin}/mcp/fixture` } });
    }
    if (target.pathname === `/api/v3.1/logs/tool_execution/${logId}`) {
      expect(new Headers(init?.headers).get("x-api-key")).toBe(logId === "log_create" ? "fixture-key" : "replacement-key");
      return Response.json({ id: returnedId, timestamp, type: "tool.execution", status: "success",
        metadata: { credential_source: "instant_account", session_id: session, instant_charge: amount } });
    }
    expect(target.pathname).toBe("/mcp/fixture");
    if (init?.method !== "POST") return new Response(null, { status: 405 });
    const request = JSON.parse(String(init.body));
    const respond = (result: unknown) => Response.json({ jsonrpc: "2.0", id: request.id, result });
    if (request.method === "initialize") return respond({
      protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" },
    });
    if (request.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (request.method === "tools/list") return respond({ tools });
    timestamp = new Date().toISOString();
    if (request.params.name === "AGENT_MAIL_LIST_MESSAGES") {
      return respond({ content: [{ type: "text", text: JSON.stringify({
        successful: true, log_id: `log_${++polls}_${"x".repeat(220)}`, data: { messages: [] },
        instant_charge: { currency: "USD", amount: "0" },
      }) }] });
    }
    if (request.params.name === "AGENT_MAIL_LIST_POD_INBOXES") {
      return respond({ content: [{ type: "text", text: JSON.stringify({
        successful: true, log_id: logId, data: { inboxes: [mailbox] },
      }) }] });
    }
    expect(request.params.name).toBe("AGENT_MAIL_CREATE_INBOX");
    expect(mailbox).toBeUndefined();
    const email = `${request.params.arguments.username}@composio.agentmail.to`;
    mailbox = { email, inbox_id: `${email}.fixture`, deactivate_at: new Date(Date.now() + 86400000).toISOString() };
    return respond({ content: [{ type: "text", text: JSON.stringify({ successful: true, log_id: "log_create", data: mailbox }) }] });
  });
  withFinance(finance => finance.saveBudget(policy));
  const review = { action: "reconcile", approved: true, evidence: "Fixture statement", usdRateCents: 150,
    cashExpensesCents: 300, laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0 };
  await salesService({ action: "connect-business", key: "fixture-key" });
  await salesService({ action: "configure-business", market: "Australia", allowance: "2", enabled: false, approved: true });
  expect(await salesService({ action: "provision-business-inbox", approved: true })).toMatchObject({
    reservedMills: 2000, reportedMills: 0, unreportedCalls: 1,
  });
  await stopDashboard();
  await startDashboard();
  const check = () => salesService({ action: "reconcile-inbox-cost" });
  await expect(check()).rejects.toThrow();
  amount = "2";
  session = "trs_other";
  await expect(check()).rejects.toThrow();
  session = "trs_fixture";
  const original = timestamp;
  timestamp = "2020-01-01T00:00:00Z";
  await expect(check()).rejects.toThrow();
  timestamp = original;
  expect(() => growthService(review)).toThrow(/unavailable provider cost/);
  expect(await position()).toMatchObject({ status: "review", availableCents: null });
  const attempts = await Promise.allSettled([check(), check()]);
  expect(attempts.filter(item => item.status === "fulfilled")).toHaveLength(1);
  await expect(check()).rejects.toThrow();
  expect(await salesService()).toMatchObject({ business: { reservedMills: 2000, reportedMills: 2000, unreportedCalls: 0 } });
  growthService(review);
  expect(await position()).toMatchObject({ status: "ready", availableCents: 8700, expensesCents: 300 });
  session = "trs_replacement";
  logId = "log_read";
  expect(await salesService({ action: "connect-business", key: "replacement-key" })).toMatchObject({ unreportedReadCalls: 1 });
  expect(await position()).toMatchObject({ status: "review", availableCents: null });
  amount = readCharge;
  await expect(check()).rejects.toThrow();
  returnedId = logId;
  await stopDashboard();
  await startDashboard();
  const charged = readCharge !== "0";
  expect(await check()).toMatchObject({ reportedMills: charged ? 2010 : 2000, reservedMills: charged ? 2010 : 2000,
    unreportedReadCalls: 0, pending: charged ? { operation: "Unexpected charge for inbox read", mills: 10 } : null });
  await stopDashboard();
  await startDashboard();
  await expect(check()).rejects.toThrow();
  if (charged) {
    expect(() => growthService({ ...review, cashExpensesCents: 302 })).toThrow(/unavailable provider cost/);
    await salesService({ action: "acknowledge-business-cost", approved: true });
    growthService(review);
  }
  expect(await position()).toMatchObject({ status: "review", availableCents: null });
  expect(growthSnapshot().reconciled).toBe(false);
  growthService({ ...review, cashExpensesCents: charged ? 302 : 300 });
  expect(await position()).toMatchObject({ status: "ready", availableCents: charged ? 8698 : 8700 });
  if (!charged) {
    await withSalesLock(home, async lease => {
      for (let poll = 0; poll < 180; poll++) await checkBusinessMail(lease, true, () => {});
    });
    expect(polls).toBe(180);
    expect(await position()).toMatchObject({ status: "ready", availableCents: 8700 });
  }
  await expect(salesService({ action: "connect-business", key: "duplicate-key" })).rejects.toThrow();
  expect(await salesService()).toMatchObject({ business: { unreportedReadCalls: 1, reportedMills: charged ? 2010 : 2000 } });
  await expect(check()).rejects.toThrow();
  expect(await position()).toMatchObject({ status: "review", availableCents: null });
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

it("holds estimated model work until its scoped USD charge and credit are confirmed once", async () => {
  withFinance(finance => finance.saveBudget(policy));
  await createConfiguredAgent({ id: agent, name: "Chief", instructions: "Review.", openRouterKey: "fixture" });
  await modelCall(agent, "fixture-api", "private-request");
  const review = { action: "reconcile", approved: true, evidence: "Statement", cashExpensesCents: 120,
    laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0, usdRateCents: 150 };
  expect(() => growthService(review)).toThrow(/unavailable provider cost/);
  const held = await position();
  expect(held.providerExpenses).toMatchObject({ currency: "USD", unmatched: 1, models: [{ agent, provider: "openai",
    reservedNanos: 20_000, estimatedNanos: 7_500, actualNanos: null, creditNanos: 0 }] });
  expect(JSON.stringify(held)).not.toContain("private-request");
  const bill = { statementLine: "private-line", attemptId: held.providerExpenses.models[0].attemptId, currency: "USD", costNanos: 1_000_000_000, creditNanos: 200_000_000 };
  const confirm = (payload: unknown) => agentOperation(agent, "reconcile", payload);
  await expect(confirm({ ...bill, currency: "AUD" })).rejects.toThrow();
  await expect(confirm({ ...bill, creditNanos: 1_000_000_001 })).rejects.toThrow();
  expect((await getAgentDetail(agent))?.usageReviews).toMatchObject([{ attemptId: bill.attemptId }]);
  await confirm(bill);
  expect((await getAgentDetail(agent))?.usageReviews).toEqual([]);
  await stopDashboard();
  await startDashboard();
  await expect(confirm(bill)).rejects.toThrow();
  growthService({ ...review, usdRateCents: null });
  expect(await position()).toMatchObject({ availableCents: null, providerExpenses: { audCents: null } });
  growthService(review);
  expect(await position()).toMatchObject({ expensesCents: 120, availableCents: 8880,
    providerExpenses: { unmatched: 0, audCents: 120, models: [{ estimatedNanos: 7_500, reservedNanos: 20_000,
      actualNanos: 1_000_000_000, creditNanos: 200_000_000 }] } });
});

it.each([
  { interruption: "before", creditMills: 0, actualMills: 8 },
  { interruption: "after", creditMills: 0, actualMills: 8 },
  { interruption: "after", creditMills: 1, actualMills: 8 },
  { interruption: "before", creditMills: 1, actualMills: 12 },
  { interruption: "after", creditMills: 1, actualMills: 12 },
])("recovers a $actualMills mill search interrupted $interruption its report with $creditMills mills credited", async ({ interruption, creditMills, actualMills }) => {
  privateWrite("business-mcp.json", JSON.stringify({ userId: "fixture", key: "fixture-secret", url: "https://backend.composio.dev/fixture" }));
  await salesService({ action: "configure-business", market: "Australia", enabled: false, approved: true, allowance: "2.50" });
  const requests: string[] = [];
  const rename = fs.renameSync;
  function interruptSave() {
    return vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (to === path.join(home, "business-sales.json")) throw new Error("Interrupted settings write");
      rename(from, to);
    });
  }
  let fault: ReturnType<typeof interruptSave> | undefined;
  vi.stubGlobal("fetch", spendingTools(name => {
    requests.push(name);
    if (interruption === "before") throw new Error("Interrupted search");
    fault = interruptSave();
  }, actualMills === 8 ? "0.008" : "0.012"));
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-01-31T23:59:59Z"));
  try {
    await expect(withSalesLock(home, lease => searchBusiness(lease, "fixture"))).rejects.toThrow();
  } finally {
    clock.mockRestore();
    fault?.mockRestore();
    vi.unstubAllGlobals();
  }
  await stopDashboard();
  await startDashboard();
  const [hold] = businessSalesStatus().unmatchedReservations;
  const nextMonth = Date.parse("2026-02-01T00:00:00Z");
  if (interruption === "after") expect(businessSalesStatus(nextMonth)).toMatchObject({ monthlyMills: actualMills, reservedMills: actualMills });
  await salesService({ action: "acknowledge-business-cost", approved: true });
  const match = { action: "match-business-cost", approved: true, currency: "USD", reference: hold.reference,
    statementLine: "search-8", actualMills, creditMills };
  if (interruption === "after") await expect(salesService({ ...match, actualMills: 7 })).rejects.toThrow();
  const write = interruptSave();
  try {
    await expect(salesService(match)).rejects.toThrow("Interrupted settings write");
  } finally { write.mockRestore(); }
  await stopDashboard();
  await startDashboard();
  await expect(salesService({ ...match, statementLine: "other" })).rejects.toThrow();
  expect(businessSalesStatus(nextMonth)).toMatchObject({ reservedMills: actualMills, monthlyMills: actualMills,
    unreportedCalls: 1, creditMills: 0, unmatchedReservations: [hold] });
  await salesService(match);
  await stopDashboard();
  await startDashboard();
  await expect(salesService(match)).rejects.toThrow();
  const reportedMills = interruption === "after" ? actualMills : 0;
  const amounts = { reportedMills, statementMills: actualMills - reportedMills, creditMills };
  expect((await position()).providerExpenses).toMatchObject({ unmatched: 0, tools: {
    ...amounts, reservedMills: actualMills, research: { ...amounts, reservedMills: 8 }, reportedCharges: [], unmatchedReservations: [],
  } });
  expect(businessSalesStatus(hold.started)).toMatchObject({ monthlyMills: actualMills, undatedMills: 0 });
  expect(businessSalesStatus(nextMonth)).toMatchObject({ monthlyMills: 0, reservedMills: actualMills });
  expect(requests).toEqual(["TAVILY_SEARCH"]);
});

it("recovers research and email costs by execution without repeating a search or send", async () => {
  withFinance(finance => finance.saveBudget(policy));
  const email = "fixture@composio.agentmail.to";
  const sessionId = "trs_original";
  privateWrite("business-mcp.json", JSON.stringify({ key: "fixture-key", userId: "archipelago_fixture", sessionId,
    url: "https://backend.composio.dev/mcp/fixture" }));
  privateWrite("business-sales.json", JSON.stringify({ market: "Australia", enabled: false, allowanceMills: 2000,
    reservedMills: 0, pending: null, mailbox: { id: `${email}.fixture`, email, expiresAt: Date.now() + 86400000 },
    mailboxName: null, lastPoll: 0, cursor: null, receivedThrough: new Date().toISOString() }));
  const requests: string[] = [];
  const logs = new Map<string, string>();
  const localFetch = fetch;
  let currency = "AUD";
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const target = new URL(input instanceof Request ? input.url : String(input));
    if (target.hostname === "127.0.0.1") return localFetch(input, init);
    if (target.pathname.startsWith("/api/v3.1/logs/tool_execution/")) {
      const id = path.basename(target.pathname);
      return Response.json({ id, timestamp: logs.get(id), type: "tool.execution", status: "success",
        metadata: { credential_source: "instant_account", session_id: sessionId, currency,
          instant_charge: id === "log_search" ? "0.006" : "0.001" } });
    }
    if (init?.method !== "POST") return new Response(null, { status: 405 });
    const request = JSON.parse(String(init.body));
    const respond = (result: unknown) => Response.json({ jsonrpc: "2.0", id: request.id, result });
    if (request.method === "initialize") return respond({
      protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" },
    });
    if (request.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (request.method === "tools/list") return respond({ tools });
    requests.push(request.params.name);
    const search = request.params.name === "TAVILY_SEARCH";
    const id = search ? "log_search" : "log_email";
    logs.set(id, new Date().toISOString());
    return respond({ content: [{ type: "text", text: JSON.stringify({ successful: true, log_id: id,
      data: search ? { results: [] } : { message_id: "sent", thread_id: "thread", labels: ["sent", "fixture"],
        from: email, to: ["buyer@example.net"], subject: "Reply", text: "Done" },
    }) }] });
  });
  const search = () => withSalesLock(home, lease => searchBusiness(lease, "fixture"));
  await search();
  await withSalesLock(home, lease => sendBusinessMail(lease, { sender: email, beforeSend() {}, messageId: "fixture",
    subject: "Reply", body: "Done", to: "buyer@example.net" }));
  const held = (await position()).providerExpenses;
  expect(held).toMatchObject({ unmatched: 2, tools: { reservedMills: 10, reportedMills: 0,
    outstanding: [{ category: "research", reservedMills: 8 }, { category: "email", reservedMills: 2 }] } });
  expect(JSON.stringify(held)).not.toMatch(/log_search|log_email|trs_original|buyer@/);
  const check = (reference: string) => salesService({ action: "reconcile-inbox-cost", reference });
  const [research, mail] = held.tools.outstanding;
  await expect(check(mail.reference)).rejects.toThrow();
  currency = "USD";
  const rename = fs.renameSync;
  const fault = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    if (to === path.join(home, "business-sales.json")) throw new Error("Interrupted settings write");
    rename(from, to);
  });
  try {
    await expect(check(mail.reference)).rejects.toThrow("Interrupted settings write");
  } finally { fault.mockRestore(); }
  await stopDashboard();
  await startDashboard();
  expect(businessSalesStatus()).toMatchObject({ reportedMills: 1, unreportedCalls: 1,
    emailCosts: { reportedMills: 1 }, outstandingInboxCharges: [research] });
  await expect(check(mail.reference)).rejects.toThrow();
  await check(research.reference);
  expect(requests).toEqual(["TAVILY_SEARCH", "AGENT_MAIL_SEND_MESSAGE"]);
  growthService({ action: "reconcile", approved: true, evidence: "Statement", cashExpensesCents: 2,
    laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0, usdRateCents: 150 });
  expect(await position()).toMatchObject({ availableCents: 8998, providerExpenses: { unmatched: 0, audCents: 2,
    tools: { reservedMills: 10, reportedMills: 7, research: { reservedMills: 8, reportedMills: 6 },
      email: { reservedMills: 2, reportedMills: 1 } } } });
  const reported = (await position()).providerExpenses.tools.reportedCharges;
  expect(reported).toMatchObject([{ category: "email", actualMills: 1 }, { category: "research", actualMills: 6 }]);
  const credit = { action: "match-business-cost", approved: true, currency: "USD", reference: reported[1].reference,
    statementLine: "private-refund", actualMills: 6, creditMills: 3 };
  await salesService(credit);
  await expect(salesService(credit)).rejects.toThrow();
  growthService({ action: "reconcile", approved: true, evidence: "Net expense", cashExpensesCents: 1,
    laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0, usdRateCents: 150 });
  expect(await position()).toMatchObject({ availableCents: 8999, providerExpenses: { audCents: 1,
    tools: { reportedMills: 7, statementMills: 0, creditMills: 3, research: { reportedMills: 6, statementMills: 0, creditMills: 3 } } } });
  await expect(search()).rejects.toThrow();
  await salesService({ action: "acknowledge-business-cost", approved: true });
  expect(await position()).toMatchObject({ availableCents: null, providerExpenses: { unmatched: 1, tools: { reportedMills: 7 } } });
});

async function modelCall(id: string, key: string, request: string) {
  privateWrite("openai-connection.json", JSON.stringify({ key, checkedAt: Date.now() }));
  const db = new Database(stateFile(agentDirectory(id)));
  try {
    const transport: typeof fetch = async input => String(input).endsWith("/input_tokens")
      ? Response.json({ input_tokens: 40 })
      : new Response(`data: ${JSON.stringify({ type: "response.completed", response: {
        id: request, model: "gpt-6-luna", usage: { input_tokens: 40, output_tokens: 5 },
        output: [{ type: "message", content: [{ type: "output_text", text: "Done." }] }],
      } })}\n\n`);
    await createOpenAi({ db, transport }, { monthlyLimitNanos: 10_000_000, maxRequestNanos: 20_000 })
      .chat([{ role: "user", content: "Draft the local fixture." }]);
    expect(remainingMonthlyAllowance(db, { monthlyLimitNanos: 20_000, maxRequestNanos: 20_000 })).toBe(0);
  } finally { db.close(); }
}

it("rejects a replayed model statement or request across agents but separates billing accounts", async () => {
  for (const [id, key, request] of [
    ["alpha", "first-api", "private-1"], ["beta", "first-api", "private-2"],
    ["gamma", "first-api", "private-1"], ["delta", "second-api", "private-2"],
  ] as const) {
    await createConfiguredAgent({ id, name: id, instructions: "Review.", openRouterKey: "fixture" });
    await modelCall(id, key, request);
  }
  const match = async (id: string, statementLine: string) => {
    const attemptId = (await getAgentDetail(id))?.usageReviews[0]?.attemptId;
    return agentOperation(id, "reconcile", { attemptId, statementLine, currency: "USD", costNanos: 10000 });
  };
  await match("alpha", "private-line");
  await stopDashboard();
  await startDashboard();
  await expect(match("beta", "private-line")).rejects.toThrow();
  await expect(match("gamma", "other-line")).rejects.toThrow();
  await match("beta", "other-line");
  await match("delta", "private-line");
  const result = await position();
  expect(result.providerExpenses.unmatched).toBe(1);
  expect(JSON.stringify(result)).not.toMatch(/private-|first-api|second-api/);
});

it("recovers the exact interrupted model match from 0346ac9 without releasing an ambiguous hold", async () => {
  await stopDashboard();
  restoreBillingRecords(`CREATE TABLE model_billing_claims (digest TEXT PRIMARY KEY, reference TEXT NOT NULL);
    INSERT INTO model_billing_claims VALUES
      ('636002e3c7ba9dce38635f06e09f30a777a12c3d159bc78290a50892c36cde8c',
       '7ec48cfd65f97258e3813ce1251601e538d527a53733c7c0bee277b0804e97b0'),
      ('3be8426ac70b1f050414548fa686ccf024794ab442249b489c29dc8cce3dd8d5',
       'a6422b0b521673ee715512736f318dcba1b295117ab6f32c58a77bb46691c9fc')`);
  const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Review.", openRouterKey: "fixture" });
  const db = new Database(stateFile(directory));
  try {
    db.exec(`INSERT INTO provider_usage
      (attempt_id,started_at,purpose,provider,model,status,cost_nanos,reserved_cost_nanos,request_id,billing_account)
      VALUES ('current','2026-01-01','review','openai','fixture','actual',7500,20000,'private-1','${"a".repeat(64)}'),
             ('old','2026-01-02','review','openai','fixture','actual',7500,20000,NULL,NULL)`);
  } finally { db.close(); }
  await startDashboard();
  const bill = { statementLine: "private-line", currency: "USD", costNanos: 10000, creditNanos: 1000 };
  const replay = () => agentOperation("alpha", "reconcile", { ...bill, attemptId: "old" });
  await expect(replay()).rejects.toThrow(/already have been used/);
  await expect(agentOperation("alpha", "reconcile", { ...bill, attemptId: "current", creditNanos: 0 })).rejects.toThrow();
  await agentOperation("alpha", "reconcile", { ...bill, attemptId: "current" });
  await expect(replay()).rejects.toThrow(/already have been used/);
  expect((await position()).providerExpenses).toMatchObject({ unmatched: 1, models: [
    { attemptId: "current", actualNanos: 10000, creditNanos: 1000 },
    { attemptId: "old", actualNanos: null, reservedNanos: 20000 },
  ] });
});

it.each(["legacy", "current"])("rejects statement and request reuse after a %s model match", async first => {
  const legacy = await createConfiguredAgent({ id: "legacy", name: "Legacy", instructions: "Review.", openRouterKey: "fixture" });
  const db = new Database(stateFile(legacy));
  try {
    db.exec(`ALTER TABLE provider_usage DROP COLUMN billing_account;
      ALTER TABLE usage_reconciliations DROP COLUMN estimated_nanos;
      ALTER TABLE usage_reconciliations DROP COLUMN credit_nanos;
      DELETE FROM schema_version WHERE version>12;
      INSERT INTO provider_usage (attempt_id,started_at,purpose,provider,model,status,cost_nanos,reserved_cost_nanos,request_id)
      VALUES ('old','2026-01-01','review','openai','fixture','actual',7500,20000,'private-1'),
             ('other','2026-01-02','review','openai','fixture','actual',7500,20000,'private-2')`);
  } finally { db.close(); }
  expect(upgradeExistingAgents()).toEqual([]);
  for (const [id, request] of [["alpha", "private-1"], ["beta", "private-2"]] as const) {
    await createConfiguredAgent({ id, name: id, instructions: "Review.", openRouterKey: "fixture" });
    await modelCall(id, "first-api", request);
  }
  const match = async (id: string, statementLine: string, attemptId?: string) => agentOperation(id, "reconcile", {
    attemptId: attemptId ?? (await getAgentDetail(id))?.usageReviews[0]?.attemptId,
    statementLine, currency: "USD", costNanos: 10000, creditNanos: 1000,
  });
  const legacyFirst = first === "legacy";
  const original = (line: string) => legacyFirst ? match("legacy", line, "old") : match("alpha", line);
  const sameRequest = (line: string) => legacyFirst ? match("alpha", line) : match("legacy", line, "old");
  const otherRequest = (line: string) => legacyFirst ? match("beta", line) : match("legacy", line, "other");
  await original("private-line");
  await stopDashboard();
  await startDashboard();
  await expect(otherRequest("private-line")).rejects.toThrow(/already have been used/);
  await expect(sameRequest("different")).rejects.toThrow(/already have been used/);
  await otherRequest("different");
  expect((await position()).providerExpenses.unmatched).toBe(2);
});

it("upgrades a v12 ledger without inventing an estimate or confirming unbilled work", async () => {
  const directory = await createConfiguredAgent({ id: agent, name: "Chief", instructions: "Review.", openRouterKey: "fixture" });
  const db = new Database(stateFile(directory));
  try {
    db.exec(`ALTER TABLE provider_usage DROP COLUMN billing_account;
      ALTER TABLE usage_reconciliations DROP COLUMN estimated_nanos;
      ALTER TABLE usage_reconciliations DROP COLUMN credit_nanos;
      DELETE FROM schema_version WHERE version>12;
      INSERT INTO provider_usage (attempt_id,started_at,purpose,provider,model,status,cost_nanos,reserved_cost_nanos) VALUES
        ('a','2026-01-01','review','openai','fixture','actual',4000,20000),
        ('b','2026-01-01','review','openai','fixture','actual',7500,20000);
      INSERT INTO usage_reconciliations VALUES ('a','2026-01-02',4000)`);
  } finally { db.close(); }
  expect(upgradeExistingAgents()).toEqual([]);
  expect(upgradeExistingAgents()).toEqual([]);
  expect((await position()).providerExpenses).toMatchObject({ unmatched: 1, models: [
    { attemptId: "a", estimatedNanos: null, actualNanos: 4000, creditNanos: 0 },
    { attemptId: "b", estimatedNanos: 7500, actualNanos: null },
  ] });
  expect((await getAgentDetail(agent))?.usageReviews).toMatchObject([{ attemptId: "b" }]);
  const upgraded = new Database(stateFile(directory));
  try {
    expect(() => reconcileUsage(upgraded, "b", 0)).toThrow();
    expect(() => reconcileUsage(upgraded, "b", 7500, 0, " ")).toThrow();
    expect((await position()).providerExpenses).toMatchObject({ unmatched: 1, models: [
      { attemptId: "a" }, { attemptId: "b", reservedNanos: 20000, actualNanos: null },
    ] });
    reconcileUsage(upgraded, "b", 0, 0, "provider-zero-line");
    expect((await position()).providerExpenses).toMatchObject({ unmatched: 0, models: [
      { attemptId: "a" }, { attemptId: "b", actualNanos: 0 },
    ] });
  } finally { upgraded.close(); }
});

it("holds the higher OpenAI reservation against a second agent until the Owner matches the bill", async () => {
  confirmOperatingMandate({ confirm: true, policyVersion: operatingMandate().policyVersion, expectedRevision: 0,
    terms: { research: true, supplierAudits: true, manageTeams: true, customerReplies: true,
      openAi: true, tavily: true, agentMail: true, inboundOnly: true,
      monthlyAudCents: 5000, monthlyUsdCents: 500, reserveAudCents: 0, growthPercent: 30 } });
  await createConfiguredAgent({ id: agent, name: "Chief", instructions: "Review.", openRouterKey: "fixture" });
  await modelCall(agent, "fixture-api", "fixture-request");
  const directory = await createConfiguredAgent({ id: "worker", name: "Worker", instructions: "Review.", openRouterKey: "fixture" });
  const db = new Database(stateFile(directory));
  let requests = 0;
  try {
    const model = createOpenRouter({ db, apiKey: "fixture", dailyLimitNanos: 5_000_000_000,
      lifetimeLimitNanos: 5_000_000_000, requestCeilingNanos: 4_999_990_000, boundRequestCost: true,
      transport: async () => { requests++; return new Response(null, { status: 429 }); } });
    const dispatch = () => model.chat([{ role: "user", content: "Review locally." }]);
    await expect(dispatch()).rejects.toThrow(/mandate/);
    expect(requests).toBe(0);
    const attemptId = (await getAgentDetail(agent))?.usageReviews[0]?.attemptId;
    await agentOperation(agent, "reconcile", { attemptId, statementLine: "line", currency: "USD", costNanos: 7500 });
    await expect(dispatch()).rejects.toThrow(/429/);
    expect(requests).toBe(1);
  } finally { db.close(); }
});

it("pauses an agent after a provider overrun until the exact charge is matched once", async () => {
  const directory = await createConfiguredAgent({ id: agent, name: "Chief", instructions: "Review.", openRouterKey: "fixture" });
  let generations = 0;
  async function dispatch() {
    const db = new Database(stateFile(directory));
    try {
      const model = createOpenRouter({ db, apiKey: "fixture", dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 100_000_000,
        requestCeilingNanos: 8_000_000, boundRequestCost: true,
        transport: async () => Response.json({ id: `charge-${++generations}`, model: OPENROUTER_MODEL,
          usage: { prompt_tokens: 40, completion_tokens: 5, cost: generations === 1 ? 0.01 : 0.008 },
          choices: [{ message: { content: "Done." }, finish_reason: "stop" }] }) });
      return await model.chat([{ role: "user", content: "Review." }]);
    } finally { db.close(); }
  }
  await expect(dispatch()).rejects.toMatchObject({ kind: "budget" });
  await stopDashboard();
  await startDashboard();
  await expect(dispatch()).rejects.toMatchObject({ kind: "usage", message: expect.stringMatching(/reservation.*statement/i) });
  expect(generations).toBe(1);
  const [attempt] = (await position()).providerExpenses.models;
  expect(attempt).toMatchObject({ reservedNanos: 8_000_000, reportedNanos: 10_000_000, actualNanos: null, costNanos: null });
  expect(await getAgentDetail(agent)).toMatchObject({ unresolvedUsage: 1, usageReviews: [
    { attemptId: attempt.attemptId, reason: "overrun", heldNanos: 10_000_000 },
  ] });
  const bill = { attemptId: attempt.attemptId, currency: "USD", statementLine: "charge-line", costNanos: 10_000_000 };
  await expect(agentOperation(agent, "reconcile", { ...bill, costNanos: 0 })).rejects.toThrow();
  await expect(dispatch()).rejects.toMatchObject({ kind: "usage" });
  await agentOperation(agent, "reconcile", bill);
  await expect(agentOperation(agent, "reconcile", bill)).rejects.toThrow();
  expect(await getAgentDetail(agent)).toMatchObject({ unresolvedUsage: 0, usageReviews: [] });
  await expect(dispatch()).resolves.toMatchObject({ message: { content: "Done." } });
  expect(generations).toBe(2);
  const expenses = (await position()).providerExpenses;
  expect(expenses.unmatched).toBe(0);
  expect(expenses.models).toContainEqual(expect.objectContaining({ attemptId: attempt.attemptId, actualNanos: 10_000_000 }));
});

it("credits a reported model charge once and keeps a duplicate callback unconfirmed", async () => {
  for (const id of ["alpha", "beta"]) {
    const directory = await createConfiguredAgent({ id, name: id, instructions: "Review.", openRouterKey: "fixture" });
    const db = new Database(stateFile(directory));
    try {
      const model = createOpenRouter({ db, apiKey: "fixture", dailyLimitNanos: 2_000_000_000, lifetimeLimitNanos: 2_000_000_000,
        transport: async () => Response.json({ id: "shared-charge", model: OPENROUTER_MODEL,
          usage: { prompt_tokens: 40, completion_tokens: 5, cost: 1 }, choices: [{ message: { content: "Done." } }] }) });
      const result = model.chat([{ role: "user", content: "Review locally." }]);
      if (id === "alpha") await result;
      else await expect(result).rejects.toMatchObject({ kind: "usage" });
    } finally { db.close(); }
  }
  const [first, replay] = (await position()).providerExpenses.models;
  const bill = { attemptId: first.attemptId, currency: "USD", statementLine: "refund", costNanos: 1_000_000_000, creditNanos: 200_000_000 };
  await expect(agentOperation("alpha", "reconcile", { ...bill, costNanos: 900_000_000 })).rejects.toThrow();
  await agentOperation("alpha", "reconcile", bill);
  await expect(agentOperation("alpha", "reconcile", bill)).rejects.toThrow();
  await expect(agentOperation("beta", "reconcile", { ...bill, attemptId: replay.attemptId, statementLine: "other" })).rejects.toThrow();
  expect((await position()).providerExpenses).toMatchObject({ unmatched: 1, models: [
    { actualNanos: 1_000_000_000, creditNanos: 200_000_000, costNanos: 800_000_000 }, { actualNanos: null },
  ] });
});
