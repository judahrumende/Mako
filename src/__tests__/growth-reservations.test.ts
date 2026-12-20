import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { growthProposalAuthority, growthService, growthSnapshot, growthWorkerAuthority, reserveGrowthWorker } from "../commerce/growth-service.js";
import { growthAccounting } from "../growth-accounting.js";
import { createGrowthPilotStore } from "../growth-pilots.js";
import { withFinanceDatabase } from "../manual-finance.js";

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "growth-reservations-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

function fundedProducts() {
  const requests = withFinanceDatabase((db, finance) => {
    finance.saveBudget({ seedCents: 1000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 });
    const accounting = growthAccounting(db);
    for (const reference of ["A", "B", "C"]) {
      finance.confirm({ reference, agent: "chief-of-staff", statementId: reference, amountCents: 1000, receivedAt: Date.now() });
      accounting.accept({ reference, customerId: reference, kind: "audit", period: null,
        acceptedAt: Date.now(), deliveryCostCents: 0, gstCents: 0, evidence: "Accepted comparison" });
    }
    const pilots = createGrowthPilotStore(db, finance);
    return ["one", "two"].map(id => {
      const pilot = pilots.issue({ id, customerId: id, buyerEmail: `${id}@example.org`, kind: "product",
        ownerConfirmed: true, customerEvidence: "Confirmed buyer", rightsConfirmed: true, refundableTermsAgreed: true },
      { productPreorderReady: true, softwareReady: false });
      pilots.settle(id, { statementId: id, amountCents: pilot.amountCents, receivedAt: Date.now() });
      return { jobId: id, agentId: `worker-${id}`, reference: pilot.reference, method: 5, maxSpend: 400 };
    });
  });
  growthService({ action: "reconcile", approved: true, evidence: "Bank and costs verified",
    cashExpensesCents: 0, laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0, usdRateCents: 150 });
  return requests;
}

it("rejects negative Worker spending without consuming a funded reference", () => {
  const [request] = fundedProducts();
  expect(growthProposalAuthority().authority.growthUsdCents).toBe(500);
  expect(() => reserveGrowthWorker({ ...request, maxSpend: -100 })).toThrow(/growth allocation/);
  expect(growthService()).toMatchObject({ workers: [], growthAvailableCents: 750 });
  expect(reserveGrowthWorker(request)).toBe(true);
});

it("keeps released history visible without withholding the reference from a new proposal", () => {
  const [request] = fundedProducts();
  expect(reserveGrowthWorker(request)).toBe(true);
  withFinanceDatabase(db => db.transaction(() =>
    growthAccounting(db).releaseUnpublishedWorker(request.jobId, Date.now())).immediate());
  const workspace = growthSnapshot();
  expect(workspace.workers).toMatchObject([{ jobId: request.jobId, releasedAt: expect.any(Number) }]);
  expect(growthWorkerAuthority(workspace)).toEqual(growthProposalAuthority().authority);
  expect(() => reserveGrowthWorker(request)).toThrow(/retired/);
  expect(reserveGrowthWorker({ ...request, jobId: "replacement" })).toBe(true);
});

it("admits only one of two independent requests competing for the same growth budget", async () => {
  const requests = fundedProducts();
  // Both processes see USD 5 before either asks to reserve USD 4 on a different order.
  const script = `
    import { growthProposalAuthority, reserveGrowthWorker } from "./src/commerce/growth-service.ts";
    console.log(growthProposalAuthority().authority.growthUsdCents);
    process.stdin.once("data", () => {
      try { console.log(reserveGrowthWorker(JSON.parse(process.argv[1]))); }
      catch (error) { console.log(error.message); }
    });
  `;
  const contenders = requests.map(request => spawn(process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", script, JSON.stringify(request)],
    { env: { ...process.env, ARCHIPELAGO_HOME: home }, stdio: ["pipe", "pipe", "inherit"] }));
  try {
    const ready = await Promise.all(contenders.map(async child => {
      const [chunk] = await once(child.stdout, "data");
      return chunk.toString().trim();
    }));
    expect(ready).toEqual(["500", "500"]);
    const results = await Promise.all(contenders.map(async child => {
      child.stdin.end("reserve");
      let output = "";
      for await (const chunk of child.stdout) output += chunk;
      return output.trim();
    }));
    expect(results).toEqual(expect.arrayContaining(["true", expect.stringMatching(/growth allocation/)]));
    expect(growthService()).toMatchObject({
      growthAvailableCents: 150, growthCommittedCents: 600, workers: [{ amountCents: 600 }],
    });
    expect(growthProposalAuthority().authority.growthUsdCents).toBe(100);
  } finally {
    for (const child of contenders) child.kill();
  }
}, 15000);
