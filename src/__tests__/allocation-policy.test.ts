import { expect, it } from "vitest";
import { allocateSurplus, practiceAllocation } from "../commerce/allocation-policy.js";

it("protects an unverified minimum even when the available balance could cover it", () => {
  expect(allocateSurplus({ netCents: 200001, paidCents: 99999, targetCents: 100000,
    remainingMinimumCents: 1, growthPercent: 80 })).toMatchObject({
    minimumPayableCents: 1, surplusCents: 0, growthCents: 0, additionalOwnerCents: 0,
    protectedCents: 100001, payableCents: 1,
  });
});

it("uses saved growth shares including zero and conserves cents without inventing extra payouts", () => {
  const input = { netCents: 100007, paidCents: 100000, targetCents: 100000, remainingMinimumCents: 0 };
  expect(allocateSurplus({ ...input, growthPercent: 75 })).toMatchObject({
    surplusCents: 7, growthCents: 5, additionalOwnerCents: 0, protectedCents: 2, payableCents: 0,
  });
  expect(allocateSurplus({ ...input, growthPercent: 0 })).toMatchObject({
    growthCents: 0, protectedCents: 7, payableCents: 0,
  });
  expect(() => allocateSurplus({ ...input, growthPercent: 101 })).toThrow();
});

it("keeps the fixed practice split explicit and never allocates more than remaining funds", () => {
  const input = { netCents: 100007, paidCents: 100000, targetCents: 100000, remainingMinimumCents: 0 };
  const a = practiceAllocation(input);
  expect(a).toMatchObject({ growthCents: 2, additionalOwnerCents: 3, protectedCents: 2, payableCents: 3 });
  expect(a.growthCents + a.additionalOwnerCents + a.protectedCents).toBe(7);
  expect(practiceAllocation({ ...input, paidCents: 100006 })).toMatchObject({ payableCents: 0, growthCents: 1, protectedCents: 0 });
  expect(practiceAllocation({ ...input, netCents: 90000 })).toMatchObject({ surplusCents: 0, payableCents: 0, growthCents: 0 });
});

it("groups approved and paid purchases across agents under the same saved budget", async () => {
  const { default: Database } = await import("better-sqlite3");
  const { financeStore } = await import("../manual-finance.js");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { vi } = await import("vitest");
  const dir = mkdtempSync(join(tmpdir(), "allocation-policy-"));
  vi.stubEnv("ARCHIPELAGO_HOME", dir);
  const db = new Database(":memory:");
  try {
    const finance = financeStore(db,undefined,true);
    finance.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:0,minimumReturnPercent:200});
    for (const [id,agent,amountCents] of [["one","first",600],["two","second",500]] as const) {
      finance.propose({id,agent,merchant:"Same tool",checkout:"https://example.com/tool",
        reason:"Related subscription",amountCents,expectedRevenueCents:amountCents*2});
    }
    finance.decide("one","approved");
    expect(()=>finance.decide("two","approved")).toThrow(/budget/);
    finance.decide("one","paid",600);
    expect(()=>finance.decide("two","approved")).toThrow(/budget/);
    expect(finance.budget().availableCents).toBe(400);
    expect(()=>finance.saveBudget({seedCents:1000,reserveCents:1000,reinvestPercent:0,minimumReturnPercent:200})).toThrow(/unfunded/);
  } finally {
    db.close();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("requires explicit confirmation for changes to saved dashboard policy", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { vi } = await import("vitest");
  const dir = mkdtempSync(join(tmpdir(),"allocation-policy-"));
  vi.stubEnv("ARCHIPELAGO_HOME",dir);
  try {
    const { manualPayments } = await import("../dashboard/manual-payments.js");
    const budget = {action:"budget",seedCents:2000,reserveCents:1000,reinvestPercent:25,minimumReturnPercent:200};
    await manualPayments(null,budget);
    await manualPayments(null,budget);
    await expect(manualPayments(null,{...budget,reinvestPercent:100})).rejects.toThrow(/Confirm/);
    await manualPayments(null,{...budget,reinvestPercent:100,confirmed:true});
  } finally { vi.unstubAllEnvs(); rmSync(dir,{recursive:true,force:true}); }
});
