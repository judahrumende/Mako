import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { withFinance, withFinanceDatabase } from "../manual-finance.js";
import { growthAccounting } from "../growth-accounting.js";
import { growthCostFingerprint } from "../growth-cost-sources.js";
import { financeHistory } from "../finance-history.js";

let home: string;
const now = Date.now();
const authority = {
  authorize: (reference: string, amountCents: number) => ({
    reference, amountCents, route: "BANK-ORIGINAL", policy: "fixture-policy-v1", evidence: "fixture-approval",
  }),
  readReturn: (id: string) => id === "RETURN-1" ? {
    reference: "INV-1", amountCents: 2500, route: "BANK-ORIGINAL", evidence: id, at: now,
  } : null,
  readDisputeResolution: (id: string) => id === "RESOLVED" ? {
    reference: "INV-1", disputeEvidence: "customer dispute evidence", evidence: id,
  } : null,
  readClaimResolution: (id: string) => id === "NO-EFFECT" ? {
    claimId: "claim-1", reference: "INV-1", route: "BANK-ORIGINAL", evidence: id, outcome: "no-effect" as const,
  } : null,
};

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "refund-resolution-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  withFinance(f => {
    f.saveBudget({ seedCents: 100000, reserveCents: 1000, reinvestPercent: 30, minimumReturnPercent: 200 });
    f.confirm({ reference: "INV-1", agent: "alpha", statementId: "BANK-ORIGINAL", amountCents: 10000, receivedAt: now });
  });
  withFinanceDatabase(db => growthAccounting(db).reconcile({
    evidence: "Fixture reconciliation", cashExpensesCents: 0, laborCents: 0, holdsCents: 0,
    otherCommitmentsCents: 0, reconciledAt: Date.now(), sourceFingerprint: growthCostFingerprint()!, usdRateCents: 150,
  }));
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

it("records a verified partial return once and blocks further fulfilment", () => {
  withFinance(f => {
    const refunds = f.refunds(authority);
    refunds.claim({ id: "claim-1", agent: "alpha", reference: "INV-1", amountCents: 2500, route: "BANK-ORIGINAL" });
    expect(refunds.status("alpha", "INV-1")).toMatchObject({ remainingCents: 7500, held: true });
    refunds.confirm("claim-1", "RETURN-1");
    refunds.confirm("claim-1", "RETURN-1");
    expect(refunds.status("alpha", "INV-1")).toMatchObject({ remainingCents: 7500, held: true });
    expect(f.exactPayment({ agent: "alpha", reference: "INV-1", amountCents: 10000 })).toBeUndefined();
  });
  const history = financeHistory(Date.now());
  expect(history.ordered.filter(event => event.id === "refund:RETURN-1")).toHaveLength(1);
  expect(history.ordered.find(event => event.id === "refund:RETURN-1")?.amountCents).toBe(-2500);
});

it("rejects redirection and competing claims beyond the receipt", () => {
  withFinance(f => {
    const refunds = f.refunds(authority);
    const claim = { id: "claim-1", agent: "alpha", reference: "INV-1", amountCents: 6000, route: "BANK-ORIGINAL" };
    expect(() => refunds.claim({ ...claim, route: "OTHER" })).toThrow();
    refunds.claim(claim);
    expect(() => refunds.claim({ ...claim, id: "claim-2", amountCents: 5000 })).toThrow();
    refunds.hold("claim-1", "uncertain");
    expect(() => refunds.claim({ ...claim, id: "claim-3", amountCents: 100 })).toThrow();
    expect(() => refunds.confirm("claim-1", "unknown")).toThrow();
    expect(() => refunds.resolveClaim("claim-1", "unknown")).toThrow();
  });
});

it("holds a disputed payment before a refund is authorised", () => {
  withFinance(f => {
    const refunds = f.refunds(authority);
    refunds.dispute("alpha", "INV-1", "customer dispute evidence");
    expect(refunds.status("alpha", "INV-1").held).toBe(true);
    expect(f.exactPayment({ agent: "alpha", reference: "INV-1", amountCents: 10000 })).toBeUndefined();
    expect(() => refunds.claim({ id: "claim-1", agent: "alpha", reference: "INV-1", amountCents: 100, route: "BANK-ORIGINAL" })).toThrow();
    expect(() => refunds.resolveDispute("alpha", "INV-1", "unknown")).toThrow();
    refunds.resolveDispute("alpha", "INV-1", "RESOLVED");
    expect(f.exactPayment({ agent: "alpha", reference: "INV-1", amountCents: 10000 })).toBeDefined();
  });
});

it("releases an uncertain claim only after verified no-effect evidence", () => {
  const claim = { id: "claim-1", agent: "alpha", reference: "INV-1", amountCents: 2500, route: "BANK-ORIGINAL" };
  withFinance(f => {
    const refunds = f.refunds(authority);
    refunds.claim(claim);
    refunds.hold(claim.id, "uncertain");
  });
  withFinance(f => {
    const refunds = f.refunds(authority);
    expect(refunds.status("alpha", "INV-1").held).toBe(true);
    refunds.resolveClaim(claim.id, "NO-EFFECT");
    expect(refunds.status("alpha", "INV-1")).toMatchObject({ remainingCents: 10000, held: false });
    expect(f.exactPayment({ agent: "alpha", reference: "INV-1", amountCents: 10000 })).toBeDefined();
    expect(() => refunds.confirm(claim.id, "RETURN-1")).toThrow();
  });
});

it("records card returns through the original merchant route without duplicating the adjustment", () => {
  const cardAuthority = {
    authorize: (reference: string, amountCents: number) => ({
      reference, amountCents, route: "MERCHANT-1", policy: "card-policy", evidence: "verified",
    }),
    readReturn: (id: string) => id === "CARD-RETURN" ? {
      reference: "CARD-INV", amountCents: 1000, route: "MERCHANT-1", evidence: id, at: Date.now(),
    } : null,
  };
  withFinance(f => {
    f.bindCardRoute({ reference: "CARD-INV", agent: "alpha", merchantReference: "MERCHANT-1", amountCents: 5000 });
    f.settleCardBatch({ batchId: "batch", statementId: "CARD-BANK", amountCents: 4900, receivedAt: Date.now(),
      rows: [{ reference: "CARD-INV", merchantReference: "MERCHANT-1", transactionId: "card-tx",
        grossCents: 5000, feeCents: 100, verifiedAt: Date.now() }] });
    const refunds = f.refunds(cardAuthority);
    refunds.claim({ id: "card-claim", agent: "alpha", reference: "CARD-INV", amountCents: 1000, route: "MERCHANT-1" });
    refunds.confirm("card-claim", "CARD-RETURN");
    refunds.confirm("card-claim", "CARD-RETURN");
    expect(refunds.status("alpha", "CARD-INV")).toMatchObject({ remainingCents: 4000, held: true });
    expect(f.exactPayment({ agent: "alpha", reference: "CARD-INV", amountCents: 5000 })).toBeUndefined();
  });
  expect(financeHistory(Date.now()).ordered.filter(event => event.type === "reversal" && event.reference === "CARD-INV"))
    .toHaveLength(1);
});

it("serializes competing claims across finance connections", async () => {
  const run = promisify(execFile);
  const script = `
    import { withFinance } from "./src/manual-finance.ts";
    const authority = {
      authorize: (reference, amountCents) => ({ reference, amountCents, route: "BANK-ORIGINAL", policy: "fixture", evidence: "fixture" }),
      readReturn: () => null
    };
    try {
      withFinance(f => f.refunds(authority).claim({ id: process.argv[1], agent: "alpha", reference: "INV-1",
        amountCents: 6000, route: "BANK-ORIGINAL" }));
      process.stdout.write("claimed");
    } catch { process.stdout.write("blocked"); }
  `;
  const results = await Promise.all(["a", "b"].map(id => run(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script, id])));
  expect(results.map(result => result.stdout).sort()).toEqual(["blocked", "claimed"]);
  withFinance(f => expect(f.refunds(authority).status("alpha", "INV-1").remainingCents).toBe(4000));
});
