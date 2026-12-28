import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { commercialLaunchClock } from "../commerce/commercial-launch-clock.js";
import { communicationEffects } from "../commerce/communication-effects.js";
import { operatingFundsSimulation, simulateOperatingFunds } from "../conversations/command-simulation.js";
import { workspaceOwnerDecisions } from "../dashboard/chief-service.js";
import { updateWallet, walletOverview } from "../dashboard/pay-wallet.js";
import { workspaceJobs } from "../jobs/workspace-reads.js";
import { initializeAgent } from "../local-config.js";
import { readFinanceOverview, withFinance } from "../manual-finance.js";
import { salesOrderHistory, salesSummary } from "../sales.js";
import { readAgentSnapshot } from "../state/agent-snapshot.js";
import { readUsage, spendingTotals } from "../state/provider-usage.js";

const at = Date.parse("2026-12-27T10:42:00+08:00");
const question = {
  requestId: "22222222-2222-4222-8222-222222222222", conversationId: null,
  text: "What would happen if I gave you A$500 more?",
  scope: { kind: "portfolio" }, modelSelection: null,
};
let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "mako-command-simulation-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_KEY_CHIEF_OF_STAFF", "");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_SIMULATIONS", "1");
  vi.spyOn(Date, "now").mockReturnValue(at);
  vi.spyOn(globalThis, "fetch").mockImplementation(() => { throw Error("Unexpected outbound request"); });
});
afterEach(() => {
  const outbound = vi.mocked(globalThis.fetch).mock.calls.length;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
  expect(outbound).toBe(0);
});

function saveBudget(seedCents = 20_000, reserveCents = 5_000) {
  withFinance(finance => finance.saveBudget({ seedCents, reserveCents, reinvestPercent: 25, minimumReturnPercent: 200 }));
}

function workspaceEvidence() {
  return {
    jobs: workspaceJobs("all", null), inbox: workspaceOwnerDecisions(), launch: commercialLaunchClock(at).launch,
    contact: communicationEffects(), sales: salesSummary(), orders: salesOrderHistory(),
    usage: readAgentSnapshot("chief-of-staff", (db, config) => ({
      ...readUsage(db), reservedOrCharged: spendingTotals(db, config.lifetimeLimitNanos),
      dailyLimit: config.dailyLimitNanos, lifetimeLimit: config.lifetimeLimitNanos,
    })),
  };
}

it("answers the Owner's A$500 question with AI disconnected and leaves Pay, Finance, Jobs and Inbox alone", async () => {
  await initializeAgent("chief-of-staff", "Coordinate work.");
  saveBudget();
  updateWallet({ kind: "issue", holder: "Fixture Owner" });
  updateWallet({ kind: "deposit", id: "11111111-1111-4111-8111-111111111111", amount: "800",
    detail: "Test deposit", confirmed: true, settled: true, seed: 20_000, version: null });
  const pay = walletOverview();
  const finance = readFinanceOverview(null);
  const evidence = workspaceEvidence();
  expect(evidence).toMatchObject({
    jobs: { jobs: [], partial: [] }, inbox: { rows: [], unavailable: [] }, launch: null,
    contact: [], sales: { total: 0 }, orders: [],
    usage: { attempts: 0, reservedOrCharged: { lifetime: 0, daily: 0 } },
  });
  expect(pay).toMatchObject({ balance: 80_000, seedCents: 20_000 });

  const answer = operatingFundsSimulation(question, at);
  expect(answer).toMatchObject({
    version: 1, kind: "simulation", state: "completed", observedAt: at, currency: "AUD",
    jobId: null, approvalId: null, next: [],
    assumptions: { additionalOperatingCents: 50_000, preservePermissions: true },
    rows: [
      { key: "seed", recorded: 20_000, calculated: 70_000, source: "budget" },
      { key: "reserve", recorded: 5_000, calculated: 5_000, source: "budget" },
      { key: "pilotCeiling", label: "Pilot ceiling (assumption)", recorded: 10_000, calculated: 10_000, source: "pilot" },
      { key: "additionalProfit", calculated: null, reason: "insufficient_demand_evidence", source: "demand" },
      { key: "additionalOwnerPayout", calculated: null, reason: expect.any(String), source: "demand" },
    ],
  });
  expect(answer?.output).toMatch(/^I'd keep the A\$500 available/);
  expect(answer?.output).toContain("Simulation · No changes made");
  expect(answer?.output).toMatch(/27 Dec 2026.*10:42.*AWST/);
  expect(answer?.output).toContain("A$200 → A$700");
  expect(answer?.output).toContain("Protected reserve · A$50 unchanged");
  expect(answer?.output).toContain("Pilot ceiling · A$100 unchanged");
  expect(answer?.output).toContain("Additional profit · Unknown");
  expect(answer?.output).toContain("Additional Owner payout · Unknown");
  expect(answer?.output).toContain("additional operating funds from you");
  expect(answer?.output).toMatch(/lifetime limit.*available to spend/i);
  expect(operatingFundsSimulation({ ...question, text: "Yes, do it" }, at + 1)).toBeUndefined();
  expect(workspaceEvidence()).toEqual(evidence);
  expect(walletOverview()).toEqual(pay);
  expect(readFinanceOverview(null)).toEqual(finance);
});

it("links the dated calculation to Finance and distinguishes the lifetime policy and missing demand evidence", () => {
  saveBudget(20_075, 5_050);
  const original = operatingFundsSimulation(question, at)!;
  withFinance(finance => {
    finance.saveBank({ name: "Private account", bsb: "123456", accountNumber: "0123456789" });
    finance.propose({ id: "test", agent: "chief-of-staff", merchant: "Private merchant", reason: "Fixture only",
      checkout: "https://example.test/checkout", amountCents: 2_500, expectedRevenueCents: 5_000 });
    finance.decide("test", "approved");
  });
  const answer = operatingFundsSimulation(question, at + 1)!;
  expect(answer.sources).toMatchObject([
    { id: "budget", kind: "finance", revision: expect.any(String), observedAt: at + 1,
      availability: "current", detail: expect.stringContaining("A$200.75 + A$500 = A$700.75") },
    { id: "pilot", kind: "policy", revision: expect.any(String), observedAt: at + 1,
      availability: "assumption", detail: expect.stringMatching(/assum.*initial pilot.*lifetime.*A\$100.*unknown/i) },
    { id: "demand", kind: "cohort", revision: null, observedAt: null, availability: "missing",
      detail: expect.stringMatching(/demand.*costs.*capacity.*payout timing/i) },
  ]);
  expect(answer.sources[0].detail).toContain("Approved purchases pending payment · A$25");
  expect(answer.sources[0].revision).not.toBe(original.sources[0].revision);
  expect(answer.coverage).toMatchObject({ assessed: 2, missing: 1, total: 3 });
  expect(answer.output).toContain("A$50.50 unchanged");
  expect(JSON.stringify(answer)).not.toMatch(/Private|0123456789|example\.test/);
});

it("keeps unconfigured Finance unknown without creating a ledger, but honours an explicit A$0", () => {
  const absent = operatingFundsSimulation(question, at)!;
  expect(absent.rows.slice(0, 2)).toMatchObject([
    { key: "seed", recorded: null, calculated: null, reason: "budget_not_configured" },
    { key: "reserve", recorded: null, calculated: null, reason: "budget_not_configured" },
  ]);
  expect(absent.sources[0]).toMatchObject({ revision: null, observedAt: null, availability: "missing" });
  expect(absent.coverage).toEqual({ assessed: 1, missing: 2, total: 3 });
  expect(absent.output).toContain("Operating funds · Unknown");
  expect(absent.output).not.toContain("A$0");
  expect(readdirSync(home)).toEqual([]);

  saveBudget(0, 100);
  const configured = operatingFundsSimulation(question, at + 1)!;
  expect(configured.output).toContain("A$0 → A$500");
  expect(configured.rows[1]).toMatchObject({ recorded: 100, calculated: 100 });
});

it("tells the Owner when Finance cannot be read, without replacing it or exposing a local error", () => {
  writeFileSync(join(home, "manual-finance.db"), "damaged fixture");
  const answer = operatingFundsSimulation(question, at)!;
  expect(answer.rows[0]).toMatchObject({ recorded: null, calculated: null, reason: "budget_unavailable" });
  expect(answer.sources[0]).toMatchObject({ revision: null, observedAt: null, availability: "unavailable" });
  expect(answer.output).toContain("I couldn't read the operating budget in Finance.");
  expect(JSON.stringify(answer)).not.toContain(home);
});

it("admits only a standalone, enabled portfolio simulation and leaves instructions for separate review", () => {
  saveBudget();
  for (const change of [
    { text: "Yes, do it" }, { text: "Prepare a funding proposal for A$500" },
    { text: "What would happen if I gave you A$500 more? Then allocate it." },
    { text: "What if I gave you US$500 more?" }, { text: "What if I gave you A$0 more?" },
    { text: "What if I gave you A$0.001 more?" }, { text: "What if I gave you A$1000001 more?" },
    { scope: { kind: "business", businessId: "other" } }, { workMode: "files" },
    { attachments: ["buyer-document"] }, { modelSelection: { provider: "openai", model: "explicit" } },
  ]) {
    expect(operatingFundsSimulation({ ...question, ...change }, at), JSON.stringify(change)).toBeUndefined();
  }
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_SIMULATIONS", undefined);
  expect(operatingFundsSimulation(question, at)).toBeUndefined();
});

it("keeps a resolved target separate from an addition, leaving follow-ups and batches for the comparison handler", () => {
  saveBudget();
  const operation = {
    kind: "simulation", subject: "operating-funds", currency: "AUD", amountsCents: [50_000], mode: "to",
  } as const;
  const target = simulateOperatingFunds(operation, at)!;
  expect(target.rows[0]).toMatchObject({ recorded: 20_000, calculated: 50_000 });
  expect(target.assumptions.additionalOperatingCents).toBe(30_000);
  expect(target.output).toContain("A$300 in additional operating funds");
  expect(simulateOperatingFunds({ ...operation, mode: "by" }, at)?.rows[0].calculated).toBe(70_000);
  for (const change of [
    { amountsCents: [50_000, 75_000] }, { referenceId: "prior" }, { amountsCents: [Math.PI] },
    { amountsCents: [19_999] }, { amountsCents: [Number.MAX_SAFE_INTEGER] },
    { kind: "proposal" }, { currency: "USD" }, { subject: "payout" }, { mode: "unknown" },
  ]) expect(simulateOperatingFunds({ ...operation, ...change }, at)).toBeUndefined();
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_SIMULATIONS", "0");
  expect(simulateOperatingFunds(operation, at)).toBeUndefined();
});

it("keeps historical revenue separate from funds and a hypothetical return, and identifies the assumed pilot policy", () => {
  saveBudget();
  withFinance(finance => finance.confirm({
    reference: "APONE", agent: "chief-of-staff", statementId: "existing-sale", amountCents: 29_900, receivedAt: at - 100,
  }));
  const answer = operatingFundsSimulation(question, at)!;
  expect(answer.rows[0]).toMatchObject({ recorded: 20_000, calculated: 70_000 });
  expect(answer.rows.slice(3)).toMatchObject([{ calculated: null }, { calculated: null }]);
  expect(answer.output).toContain("Assumes the initial pilot policy");
  expect(answer.output).not.toMatch(/A\$299|90 days|existing-sale/);
  expect(answer.sources[0].detail).toContain("starting capital");
  expect(answer.sources[1].detail).toContain("Remaining spending authority is unknown");
});
