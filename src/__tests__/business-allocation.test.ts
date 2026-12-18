import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { agentDirectory, createConfiguredAgent, setUnattended } from "../local-config.js";
import { growthService, growthSnapshot } from "../commerce/growth-service.js";
import { withFinance, withFinanceDatabase } from "../manual-finance.js";
import { growthAccounting } from "../growth-accounting.js";
import { confirmOperatingMandate, operatingMandate } from "../operating-mandate.js";
import { promoteChief, transferWorker, workerResponsibility } from "../team-ownership.js";
import { recordFixtureOwnerPayout } from "./fixtures/owner-payout.js";

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-business-allocation-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-18T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

function mandate() {
  const { fields, policyVersion, current } = operatingMandate();
  const terms = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.options[0]]));
  confirmOperatingMandate({ policyVersion, expectedRevision: current?.revision ?? 0, confirm: true,
    terms: { ...terms, manageTeams: true, supplierAudits: true, openAi: true, monthlyUsdCents: 500,
      monthlyAudCents: 30000, growthPercent: 30 } });
}
async function agent(id: string, teamChief = false) {
  await createConfiguredAgent({ id, name: id, instructions: "Review.", openRouterKey: "fixture", teamChief });
  setUnattended(agentDirectory(id), { dailyLimitNanos: 10_000_000, lifetimeLimitNanos: 20_000_000, maxRequestNanos: 100_000 });
}
function reconcile(holdsCents = 0) {
  growthService({ action: "reconcile", approved: true, evidence: "Fixture costs and receipts verified",
    cashExpensesCents: 0, laborCents: 0, holdsCents, otherCommitmentsCents: 0 });
}

it("blocks a dedicated Business allocation without verified funded demand", async () => {
  await agent("chief-of-staff");
  mandate();
  expect(growthSnapshot().businessAllocation.eligible).toBe(false);
  expect(() => growthService({ action: "allocate-business", approved: true })).toThrow(/funded demand/i);
});

it("allocates an exclusive Team only after funded repeat demand and closes after individual Worker review", async () => {
  for (const id of ["chief-of-staff", "north", "south", "alpha", "beta"]) {
    await agent(id, id === "north" || id === "south");
  }
  mandate();
  promoteChief({ expectedRevision: 0, first: { managerId: "north", workers: ["alpha"] },
    second: { managerId: "south", workers: ["beta"] } });
  withFinance(finance => finance.saveBudget({ seedCents: 100000, reserveCents: 1000, reinvestPercent: 30, minimumReturnPercent: 200 }));
  withFinanceDatabase((db, finance) => {
    for (const [i, customerId, period] of [
      [1, "a", "2026-10"], [2, "a", "2026-11"], [3, "b", "2026-10"],
      [4, "b", "2026-11"], [5, "c", "2026-11"],
    ] as const) {
      const reference = `fixture-${i}`;
      finance.confirm({ reference, agent: "chief-of-staff", statementId: `bank-${i}`, amountCents: 299000, receivedAt: Date.now() });
      growthAccounting(db).accept({ reference, customerId, kind: "monitoring", period, evidence: "Verified acceptance",
        acceptedAt: Date.now(), deliveryCostCents: 0, gstCents: 0 });
    }
  });
  reconcile();
  withFinance(finance => finance.saveBank({ name: "Fixture Business", bsb: "123456", accountNumber: "123456789" }));
  recordFixtureOwnerPayout({ id: "fixture-payout", amountCents: 100000, at: Date.now(), evidence: "Fixture bank receipt", verified: true });
  reconcile();
  expect(growthSnapshot().strategy.constraint).toBe("capacity");
  const plan = { action: "allocate-business", approved: true, chiefId: "north", incrementalCents: 1000,
    existingCapacity: "Existing Chief is fully occupied", dedicatedTeam: "North can deliver within limits",
    demand: "Three independent buyers, two repeat buyers", management: "Recorded supervision delays",
    closureCriteria: "Close after demand lapses or contribution becomes negative" };
  expect(() => growthService({ ...plan, incrementalCents: 10000000 })).toThrow(/incremental cost/i);
  const allocated = growthService(plan);
  expect(allocated.businessAllocation).toMatchObject({ offerOwner: "fleet", records: [
    { chiefId: "north", workers: ["alpha"], closedAt: null },
  ] });
  expect(() => growthService({ action: "close-business", approved: true, reason: "Demand ended" })).toThrow(/each Worker/i);
  growthService({ action: "business-worker-disposition", approved: true, workerId: "alpha", decision: "retain", evidence: "Useful in existing role" });
  reconcile(100);
  expect(() => growthService({ action: "close-business", approved: true, reason: "Demand ended" })).toThrow(/obligations/i);
  reconcile();
  transferWorker({ expected: workerResponsibility("alpha"), managerId: "south" });
  expect(() => growthService({ action: "close-business", approved: true, reason: "Demand ended" })).toThrow(/each Worker/i);
  growthService({ action: "business-worker-disposition", approved: true, workerId: "alpha", decision: "reassigned", evidence: "Transferred to South" });
  const closed = growthService({ action: "close-business", approved: true, reason: "Demand ended" });
  expect(closed.businessAllocation.records[0]).toMatchObject({ closedAt: expect.any(Number), closureReason: "Demand ended" });
  expect(workerResponsibility("alpha").managerId).toBe("south");
}, 20000);
