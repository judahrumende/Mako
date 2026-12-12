import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { upgradeFinanceHistory, withFinance, withFinanceDatabase } from "../manual-finance.js";
import { growthAccounting } from "../growth-accounting.js";
import { createConfiguredAgent, saveAgentProfile, stateFile } from "../local-config.js";
import { createDatabase } from "../state/database.js";
import { businessWatchlist, trackedFunds } from "../tracked-funds.js";

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "tracked-funds-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.useFakeTimers({ now: 1000 });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

function seed(seedCents: number, reserveCents = 100) {
  withFinance(f => f.saveBudget({ seedCents, reserveCents, reinvestPercent: 50, minimumReturnPercent: 200 }));
}
const receipt = { agent: "alpha", reference: "AP01", statementId: "private-bank-id", amountCents: 5000, receivedAt: 500 };

it("compares Workers with different verified balances without treating fleet deposits as earnings", async () => {
  seed(10000);
  vi.setSystemTime(2000);
  for (const id of ["alpha", "beta", "idle"]) {
    await createConfiguredAgent({ id, name: id, instructions: "Review", openRouterKey: "fixture" });
  }
  function payment(agent: string, reference: string, amountCents: number) {
    withFinance(f => f.confirm({ agent, reference, amountCents, statementId: reference, receivedAt: Date.now() }));
  }
  vi.setSystemTime(3000);
  payment("alpha", "AP01", 10000);
  payment("beta", "AP02", 50000);
  vi.setSystemTime(4000);
  seed(60000);
  payment("alpha", "AP03", 1000);
  vi.setSystemTime(5000);
  payment("beta", "AP04", 5000);
  expect(businessWatchlist({ from: 3500 }).rows).toMatchObject([
    { agentId: null, fundsCents: 126000, performanceCents: 6000 },
    { agentId: "alpha", openingCents: 10000, performancePercent: 10 },
    { agentId: "beta", openingCents: 50000, performancePercent: 10 },
    { agentId: "idle", openingCents: 0, performancePercent: null },
  ]);
  expect(trackedFunds({ from: 3500, agentId: "alpha" })).toMatchObject({ fundsCents: 11000, performancePercent: 10 });
  expect(businessWatchlist({ from: 1500 }).rows[1]).toMatchObject({
    coverage: "partial", performancePercent: null,
    series: [{ at: 1500, fundsCents: null }, { at: 2000, fundsCents: 0 }, { at: 3000, fundsCents: 10000 },
      { at: 4000, fundsCents: 11000 }, { at: 5000, fundsCents: 11000 }],
  });
});

it("reports percentage steps net of capital and withholds percentages for incomplete Worker history", async () => {
  seed(10000);
  vi.setSystemTime(2000);
  withFinance(f => f.confirm(receipt));
  vi.setSystemTime(3000);
  await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Review", openRouterKey: "fixture" });
  seed(60000);
  vi.setSystemTime(4000);
  seed(58000);
  vi.setSystemTime(5000);
  withFinance(f => f.reverse("AP01", "alpha", "Refund"));
  const [fleet, alpha] = businessWatchlist({ from: 1500 }).rows;
  expect(fleet?.series).toMatchObject([
    { at: 1500, performancePercent: 0 }, { at: 2000, performancePercent: 50 },
    { at: 3000, performancePercent: 50 }, { at: 4000, performancePercent: 50 },
    { at: 5000, performancePercent: 0 },
  ]);
  expect(alpha).toMatchObject({ openingCents: null, performancePercent: null, series: [
    { at: 1500, performancePercent: null }, { at: 2000, performancePercent: null }, { at: 5000, performancePercent: null },
  ] });
});

it("lists current Workers, retaining attributable revenue without inventing opening capital", async () => {
  for (const id of ["chief-of-staff", "alpha", "beta"]) {
    const directory = await createConfiguredAgent({ id, name: id, instructions: "Review", openRouterKey: "fixture" });
    if (id === "alpha") saveAgentProfile(directory, { name: "Atlas", avatar: "sage" });
  }
  seed(10000);
  withFinance(f => f.confirm({ ...receipt, agent: "chief-of-staff", reference: "AP02", statementId: "second" }));
  vi.setSystemTime(2000);
  withFinance(f => f.confirm(receipt));
  vi.setSystemTime(3000);
  expect(businessWatchlist({ from: 1500 }).rows).toMatchObject([
    { agentId: null, fundsCents: 20000, performanceCents: 5000, revenueCents: 5000 },
    { agentId: "alpha", name: "Atlas", avatar: "sage", fundsCents: null, performanceCents: null,
      revenueCents: 5000, series: [{ at: 1500, revenueCents: 0 }, { at: 2000, revenueCents: 5000 }, { at: 3000, revenueCents: 5000 }] },
    { agentId: "beta", revenueCents: 0, fundsCents: null },
  ]);
  expect(businessWatchlist({ from: 2500 }).rows[1]?.revenueCents).toBe(0);
});

it("keeps unreconciled USD estimates out of AUD and does not infer Profit", async () => {
  const dir = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Review", openRouterKey: "fixture" });
  const db = createDatabase(stateFile(dir));
  try {
    db.raw.prepare(`INSERT INTO provider_usage (attempt_id, started_at, purpose, provider, model, status, cost_nanos)
      VALUES ('fixture', ?, 'job', 'openai', 'fixture', 'actual', 250000000)`).run(new Date().toISOString());
    seed(10000);
    expect(trackedFunds({ from: 0 })).toMatchObject({ fundsCents: 10000, profitCents: null,
      modelCosts: [{ agentId: "alpha", currency: "USD", estimatedNanos: 250000000 }] });
  } finally { db.close(); }
});

it("upgrades an undated legacy seed and paid cost once without inventing their history", () => {
  seed(10000);
  withFinance(f => f.confirm(receipt));
  const file = path.join(home, "manual-finance.db");
  const db = new Database(file);
  try {
    db.exec(`DROP TABLE capital_changes; DROP TABLE purchase_payments; DROP TABLE worker_cost_changes;
      DROP TABLE card_adjustment_times;
      INSERT INTO purchase_requests VALUES ('p','alpha','Store','https://example.com','Export',1000,2000,'paid',500,900);`);
    vi.setSystemTime(3000);
    expect(trackedFunds({ from: 0 })).toMatchObject({ coverage: "partial", fundsCents: null, revenueCents: 5000 });
    upgradeFinanceHistory();
    vi.setSystemTime(4000);
    upgradeFinanceHistory();
    seed(11000);
    expect(trackedFunds({ from: 0 })).toMatchObject({ coverage: "partial", coveredFrom: 3000,
      openingCents: 14100, fundsCents: 15100, performanceCents: 0, events: [
        { type: "payment" }, { type: "opening", at: 3000 }, { type: "deposit" },
      ] });
    db.exec("UPDATE purchase_budget SET seedCents=12000");
    expect(trackedFunds({ from: 0 })).toMatchObject({ coverage: "partial", fundsCents: null, revenueCents: 5000 });
  } finally { db.close(); }
});

it("attributes settled card sales, fees and partial refunds once, even after verification expires", () => {
  seed(10000);
  withFinance(finance => {
    const sale = { reference: "AP01", merchantReference: "checkout", transactionId: "tx1",
      grossCents: 5000, feeCents: 100, verifiedAt: 1000 };
    finance.bindCardRoute({ ...sale, agent: "alpha", amountCents: 5000 });
    finance.markCardPayment("checkout", true);
    expect(trackedFunds({ from: 1000 }).fundsCents).toBe(10000);
    finance.settleCardBatch({ batchId: "batch", statementId: "deposit", amountCents: 4900, receivedAt: 500, rows: [sale] });
    vi.setSystemTime(2000);
    const debit = { statementId: "private-adjustment", reference: "AP01", receivedAt: 500,
      evidence: "Verified debit", refundCents: 1000, feeCents: 50 };
    finance.recordCardAdjustment(debit);
    finance.recordCardAdjustment(debit);
    vi.setSystemTime(500000);
    const result = trackedFunds({ from: 1000 });
    expect(result).toMatchObject({ fundsCents: 13850, revenueCents: 4000, performanceCents: 3850 });
    expect(JSON.stringify(result)).not.toContain("private-adjustment");
    expect(trackedFunds({ from: 2000, agentId: "alpha" })).toMatchObject({ revenueCents: -1000,
      events: [{ amountCents: -50 }, { amountCents: -1000 }] });
  });
});

it("keeps known records without quoting a fleet total when card attribution is incomplete", () => {
  seed(10000);
  withFinanceDatabase((db, finance) => {
    finance.confirm(receipt);
    finance.confirm({ ...receipt, reference: "CARD-missing", statementId: "unmatched" });
    expect(trackedFunds({ from: 1000 })).toMatchObject({
      coverage: "partial", fundsCents: null, revenueCents: null, events: [{ type: "opening" }, { type: "payment" }],
    });
    db.exec("DROP TABLE bank_reversals");
    expect(trackedFunds({ from: 1000 }).fundsCents).toBeNull();
  });
});

it("records only payment and incremental Worker costs, not approvals or internal reservations", () => {
  seed(10000);
  withFinanceDatabase((db, finance) => {
    finance.propose({ id: "p1", agent: "alpha", merchant: "Shop", reason: "Export", checkout: "https://example.com",
      amountCents: 1000, expectedRevenueCents: 5000 });
    finance.decide("p1", "approved");
    const growth = growthAccounting(db);
    growth.reserveWorker("job", "alpha", "grant", 2000);
    expect(trackedFunds({ from: 1000 }).fundsCents).toBe(10000);
    vi.setSystemTime(2000);
    finance.decide("p1", "paid", 900);
    finance.decide("p1", "paid", 900);
    growth.recordWorkerCost("alpha", 300, "Payment");
    vi.setSystemTime(3000);
    growth.recordWorkerCost("alpha", 500, "Second payment");
    growth.recordWorkerCost("alpha", 500, "Second payment");
    growth.closeWorker("alpha");
  });
  expect(trackedFunds({ from: 2000 })).toMatchObject({ fundsCents: 8600, performanceCents: -1400, revenueCents: 0,
    series: [{ at: 2000, fundsCents: 8800 }, { at: 3000, fundsCents: 8600 }] });
  expect(trackedFunds({ from: 3000 }).events).toMatchObject([{ type: "expense", amountCents: -200, agentId: "alpha" }]);
});

it("keeps verified zero flat, groups simultaneous events and reverses in the correct period", () => {
  expect(trackedFunds({ from: 0 })).toMatchObject({ coverage: "missing", fundsCents: null, revenueCents: null });
  expect(fs.readdirSync(home)).toEqual([]);
  seed(0);
  vi.setSystemTime(2000);
  expect(trackedFunds({ from: 1000 })).toMatchObject({ performancePercent: null, performanceCents: 0,
    series: [{ at: 1000, fundsCents: 0 }, { at: 2000, fundsCents: 0 }] });
  withFinance(f => {
    f.confirm(receipt);
    f.confirm({ ...receipt, agent: "chief-of-staff", statementId: "chief", reference: "AP02" });
  });
  vi.setSystemTime(3000);
  withFinance(f => f.reverse("AP01", "alpha", "Refund"));
  const period = trackedFunds({ from: 3000 });
  expect(period).toMatchObject({ openingCents: 10000, fundsCents: 5000, performancePercent: -50, revenueCents: -5000 });
  expect(trackedFunds({ from: 1000 })).toMatchObject({ series: [
    { at: 1000, fundsCents: 0 }, { at: 2000, fundsCents: 10000 }, { at: 3000, fundsCents: 5000 },
  ] });
  expect(trackedFunds({ from: 1000, agentId: "alpha" })).toMatchObject({ fundsCents: null, performanceCents: null,
    revenueCents: 0, events: [{ type: "payment" }, { type: "reversal" }] });
});

it("separates Owner edits from performance across reopen, replay and same-day bank confirmation", () => {
  seed(10000);
  vi.setSystemTime(2000);
  seed(60000);
  seed(60000, 200);
  vi.setSystemTime(3000);
  withFinance(f => f.confirm(receipt));
  withFinance(f => f.confirm(receipt));
  const before = trackedFunds({ from: 1000 });
  expect(before).toMatchObject({ fundsCents: 65000, changeCents: 55000, performanceCents: 5000, performancePercent: 50 });
  vi.setSystemTime(4000);
  seed(58000);
  const after = trackedFunds({ from: 1000 });
  expect(after).toMatchObject({ fundsCents: 63000, changeCents: 53000, performanceCents: 5000, performancePercent: 50 });
  expect(after.events.slice(0, 3)).toEqual(before.events);
  expect(after.events).toMatchObject([
    { type: "opening", at: 1000 }, { type: "deposit", at: 2000, amountCents: 50000 },
    { type: "payment", at: 3000, receivedAt: 500, agentId: "alpha" },
    { type: "withdrawal", at: 4000, amountCents: -2000 },
  ]);
  expect(JSON.stringify(after)).not.toContain(receipt.statementId);
});
