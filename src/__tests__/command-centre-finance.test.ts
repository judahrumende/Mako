import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createConfiguredAgent, stateFile } from "../local-config.js";
import { readFinanceDatabase, readFinanceOverview, withFinanceDatabase } from "../manual-finance.js";
import { updateWallet, walletOverview } from "../dashboard/pay-wallet.js";
import { growthCostFingerprint, growthCostSources } from "../growth-cost-sources.js";
import { answerFinanceQuestion } from "../conversations/command-finance.js";
import { operationStore } from "../commerce/commercial-store.js";
import { recordOwnerReceipt } from "../commerce/owner-progress.js";
import { growthAccounting } from "../growth-accounting.js";
import { recordVerifiedCustomerPayment } from "../commerce/customer-payment-adapters.js";
import Database from "better-sqlite3";
import { ProviderUsageLedger } from "../state/provider-usage.js";

const launch = Date.parse("2028-01-31T12:34:56.789Z");
const question = "What have I earned, what can I spend and what have I actually received?";
const ask = () => answerFinanceQuestion({ text: question, scope: { kind: "portfolio" } }, Date.now())!;
let home: string;
const outbound = vi.fn(() => { throw Error("Unexpected network request"); });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "chief-finance-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_FINANCE", "1");
  vi.stubGlobal("fetch", outbound);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(launch);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
  expect(outbound).not.toHaveBeenCalled();
});

it("keeps Pay deposits and allocations separate from earnings before Commercial launch", async () => {
  await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Fixture", openRouterKey: "fixture" });
  withFinanceDatabase((_, finance) => finance.saveBudget({
    seedCents: 20_000, reserveCents: 5000, reinvestPercent: 25, minimumReturnPercent: 200,
  }));
  updateWallet({ kind: "issue", holder: "Fixture Owner" });
  const id = randomUUID();
  updateWallet({ kind: "deposit", id, amount: "800", settled: true, detail: "private-credit",
    confirmed: true, version: null, seed: 20_000 });
  updateWallet({ kind: "allocate", id: randomUUID(), amount: "500", detail: "", recipient: "Coral",
    confirmed: true, version: id, seed: 20_000 });
  const before = () => [walletOverview(), readFinanceOverview(null), growthCostSources()];
  const prior = before();
  const answer = ask();
  expect(answer).toMatchObject({ jobId: null, approvalId: null, observedAt: launch, currency: "AUD" });
  expect(answer.output).toContain("Pre-launch");
  expect(answer.rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ key: "seed", recorded: 70_000 }),
    expect.objectContaining({ key: "reserve", recorded: 5000 }),
    expect.objectContaining({ key: "spendable", calculated: 65_000 }),
    expect.objectContaining({ key: "settlement", recorded: 0 }),
    expect.objectContaining({ key: "profit", calculated: null, reason: "missing_costs" }),
    expect.objectContaining({ key: "ownerReceipts", recorded: null, reason: "pre_launch" }),
  ]));
  expect(JSON.stringify(answer)).not.toContain("private-credit");
  expect(before()).toEqual(prior);
});


function openForOrders() {
  operationStore(true, db => {
    db.prepare("INSERT INTO operation(id,launch,enabled,revision,binding,lastCheck,report) VALUES(1,?,0,1,'fixture',NULL,NULL)").run(launch - 86_400_000);
    db.exec("CREATE TABLE commercial_launch(id INTEGER PRIMARY KEY, at INTEGER, revision INTEGER)");
    db.prepare("INSERT INTO commercial_launch VALUES(1,?,1)").run(launch);
  });
}

async function order() {
  const terms = { reference: "ORDER", business: "private-business", cohort: "pilot",
    sellerAbn: "12345678901", currency: "AUD" as const, amountCents: 200_000 };
  await recordVerifiedCustomerPayment({ provider: "fixture", verify: async () => ({
    terms, source: terms, paymentId: "private-payment", eventId: "paid", revision: 1,
    paidAt: launch, mode: "live", independent: true, state: "settled", capturedCents: 200_000,
    feeCents: 0, refundedCents: 0, reversedCents: 0,
  }) }, "order");
}

it("shows both cumulative gaps, preserves the deadline result and reopens the current gap after reversal", async () => {
  openForOrders();
  await order();
  withFinanceDatabase((db, finance) => {
    finance.saveBudget({ seedCents: 20_000, reserveCents: 5000, reinvestPercent: 0, minimumReturnPercent: 200 });
    finance.confirm({ reference: "ORDER", agent: "chief-of-staff", statementId: "deposit",
      amountCents: 200_000, receivedAt: launch });
    const growth = growthAccounting(db);
    growth.accept({ reference: "ORDER", customerId: "private-buyer", evidence: "Accepted", kind: "audit",
      period: null, acceptedAt: launch, deliveryCostCents: 0, gstCents: 0 });
    growth.reconcile({ evidence: "Actual costs", cashExpensesCents: 900, laborCents: 1000,
      holdsCents: 4000, otherCommitmentsCents: 1000, reconciledAt: launch,
      sourceFingerprint: growthCostFingerprint()!, usdRateCents: 160 });
  });
  expect(ask().rows).toContainEqual(expect.objectContaining({ key: "ownerReceipts", recorded: 0 }));
  const week = Date.parse("2028-02-07T12:34:56.789Z");
  const month = Date.parse("2028-02-29T12:34:56.789Z");
  vi.setSystemTime(week);
  recordOwnerReceipt(launch, { reference: "ORDER", statementId: "private-payout", cents: 100_000, confirmed: true });
  const answer = ask();
  expect(answer.rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ key: "customerPayments", recorded: 200_000 }),
    expect.objectContaining({ key: "settlement", recorded: 200_000 }),
    expect.objectContaining({ key: "profit", calculated: 198_100 }),
    expect.objectContaining({ key: "ownerReceipts", recorded: 100_000 }),
    expect.objectContaining({ key: "weeklyGap", launch, deadline: week, calculated: 0, gapAtDeadlineCents: null }),
    expect.objectContaining({ key: "monthlyGap", launch, deadline: month, calculated: 2_900_000 }),
    expect.objectContaining({ key: "otherCommitments", recorded: 1000 }),
  ]));
  expect(answer.output).toContain("A$29,000.00");
  expect(JSON.stringify(answer)).not.toContain("private-");
  vi.setSystemTime(month + 1);
  withFinanceDatabase((_, finance) => finance.reverse("ORDER", "chief-of-staff", "Refund"));
  const corrected = ask();
  expect(corrected.rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ key: "weeklyGap", calculated: 100_000, gapAtDeadlineCents: 0 }),
    expect.objectContaining({ key: "monthlyGap", calculated: 3_000_000, gapAtDeadlineCents: 2_900_000,
      previousPolicy: { version: 1, targetCents: 1_000_000, gapAtDeadlineCents: 900_000 } }),
    expect.objectContaining({ key: "ownerReceipts", recorded: 0 }),
    expect.objectContaining({ key: "settlement", recorded: 0 }),
  ]));
  expect(corrected.output).toMatch(/revers/i);
});

it("distinguishes verified customer payments from missing settlement and a damaged ledger", async () => {
  openForOrders();
  await order();
  withFinanceDatabase((_, finance) => finance.saveBudget({
    seedCents: 20_000, reserveCents: 5000, reinvestPercent: 25, minimumReturnPercent: 200,
  }));
  const pending = ask();
  expect(pending.rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ key: "customerPayments", recorded: 200_000 }),
    expect.objectContaining({ key: "settlement", recorded: null, reason: "incomplete_settlement" }),
    expect.objectContaining({ key: "profit", calculated: null }),
    expect.objectContaining({ key: "ownerReceipts", recorded: 0 }),
  ]));
  expect(pending.output).toMatch(/incomplete settlement/i);
  withFinanceDatabase(db => db.exec("ALTER TABLE bank_reversals RENAME TO unavailable"));
  const damaged = ask();
  expect(damaged.rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ key: "seed", recorded: 20_000 }),
    expect.objectContaining({ key: "spendable", calculated: null }),
    expect.objectContaining({ key: "ownerReceipts", recorded: null, reason: "missing_receipts" }),
    expect.objectContaining({ key: "monthlyGap", calculated: null, deadline: Date.parse("2028-02-29T12:34:56.789Z") }),
  ]));
  expect(damaged.coverage.missing).toBeGreaterThan(0);
  expect(damaged.output).not.toContain("A$0.00");
});

it("keeps actual USD model charges separate, and an unresolved reservation makes the cost unknown", async () => {
  const file = stateFile(await createConfiguredAgent({ id: "chief-of-staff", name: "Coral",
    instructions: "Fixture", openRouterKey: "fixture" }));
  withFinanceDatabase((_, finance) => finance.saveBudget({
    seedCents: 20_000, reserveCents: 5000, reinvestPercent: 25, minimumReturnPercent: 200,
  }));
  const db = new Database(file);
  try {
    const usage = new ProviderUsageLedger(db);
    const reserve = (id: string) => usage.reserve(() => ({ reservation: { id, startedAt: new Date().toISOString(),
      model: "fixture", purpose: "fixture", provider: "openai", reservedCostNanos: 50_000_000,
      reservedTokens: 20 }, value: null }), false);
    reserve("original");
    usage.record("original", { kind: "accounted", requestId: "private-usage", reportedModel: "fixture",
      inputTokens: 1, outputTokens: 1, cachedTokens: 0, reasoningTokens: 0, costNanos: 30_000_000, totalTokens: 2 });
    const answer = ask();
    expect(answer.rows).toContainEqual(expect.objectContaining({ key: "providerCosts", currency: "USD", recorded: 3 }));
    expect(answer.output).toContain("US$0.03");
    expect(answer.sources).toContainEqual(expect.objectContaining({ id: "usage", href: "/finance?tab=model-costs",
      observedAt: launch, revision: expect.any(String), availability: "current" }));
    reserve("pending");
    const prior = growthCostSources();
    const pending = ask();
    expect(pending.rows).toContainEqual(expect.objectContaining({ key: "providerCosts", currency: "USD", recorded: null }));
    expect(pending.sources).toContainEqual(expect.objectContaining({ id: "usage", availability: "missing" }));
    expect(growthCostSources()).toEqual(prior);
  } finally { db.close(); }
});

it("keeps disabled, scoped and explicit-model requests out of the portfolio answer", () => {
  const request = { text: question, scope: { kind: "portfolio" } };
  expect(answerFinanceQuestion({ ...request, scope: { kind: "business" } }, launch)).toBeUndefined();
  expect(answerFinanceQuestion({ ...request, modelSelection: { provider: "openai" } }, launch)).toBeUndefined();
  expect(answerFinanceQuestion({ ...request, text: question + " Allocate A$500." }, launch)).toBeUndefined();
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_FINANCE", "0");
  expect(ask()).toBeUndefined();
});

it("leaves an absent ledger alone and does not use an earlier mandate as Commercial launch", () => {
  operationStore(true, db => db.prepare("INSERT INTO operation(id,launch,enabled,revision,binding,lastCheck,report) VALUES(1,?,1,1,'fixture',NULL,NULL)").run(launch));
  const answer = ask();
  expect(answer.output).toMatch(/pre-launch/i);
  expect(answer.output).not.toContain("A$0.00");
  expect(answer.rows.some(row => row.key === "weeklyGap")).toBe(false);
  expect(answer.rows).toContainEqual(expect.objectContaining({ key: "seed", recorded: null }));
  expect(answer.rows).toContainEqual(expect.objectContaining({ key: "settlement", recorded: null }));
  expect(answer.rows).toContainEqual(expect.objectContaining({ key: "ownerReceipts", reason: "pre_launch" }));
  expect(answer.sources).toContainEqual(expect.objectContaining({ id: "budget", availability: "missing", revision: null }));
  expect(readFinanceDatabase(() => true)).toBeUndefined();
});
