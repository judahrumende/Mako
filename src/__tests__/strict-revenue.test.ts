import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { commercialPilot } from "../commercial-pilot.js";
import { openPilotLedger } from "../commercial-pilot-storage.js";
import { compareSupplierExports } from "../skills/supplier-export.js";
import { checkRevenueExpansion, startUsdRevenueGoals, usdRevenueGoals } from "../strict-revenue.js";
import { withFinance } from "../manual-finance.js";

it("locks a USD launch, excludes unstructured cash and closes deadlines on actual receipts", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-locked-usd-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const moment = (iso: string) => new Date(iso);
  const start = moment("2026-01-31T12:00:00Z");
  vi.setSystemTime(start);
  const db = openPilotLedger();
  try {
    const ledger = commercialPilot(db);
    const result = compareSupplierExports("sku,unit_price\nABC,1.00", "sku,unit_price\nABC,2.00");
    function paid(id: string, cents: number, receivedOn?: string, receivedAt?: string) {
      ledger.open({ id, kind: "audit", rail: "card", buyer: id, source: "fixture", mappingId: "supplier",
        scope: "Compare two files", priceCents: cents, maxCostCents: 0 }, result);
      const invoiceRef = `${id}-invoice`;
      ledger.record(id, { kind: "invoice", ref: invoiceRef });
      ledger.record(id, { kind: "payment", ref: `fixture:${id}`, cents,
        receipt: receivedOn ? { rail: "card", invoiceRef, receivedOn, receivedAt, currency: "USD", mode: "live" } : undefined });
    }
    vi.setSystemTime(moment("2026-01-30T12:00:00Z"));
    paid("before", 50000, "2026-01-30");
    vi.setSystemTime(start);
    expect(usdRevenueGoals().startedAt).toBeNull();
    expect(startUsdRevenueGoals()).toBe(start.getTime());
    expect(usdRevenueGoals().milestones.map(row => row.cents)).toEqual([100000, 1000000, 10000000, 100000000]);
    expect(usdRevenueGoals().milestones[1]?.dueAt).toBe(moment("2026-02-28T12:00:00Z").getTime());
    vi.setSystemTime(moment("2026-02-03T12:00:00Z"));
    expect(startUsdRevenueGoals()).toBe(start.getTime());
    paid("real", 120000, "2026-02-03");
    paid("before-launch-same-day", 500000, "2026-01-31", "2026-01-31T10:00:00.000Z");
    paid("legacy", 100000);
    expect(usdRevenueGoals().milestones[0]).toMatchObject({ status: "met", collectedCents: 120000, gapCents: 0 });
    withFinance(finance => {
      finance.saveBudget({ seedCents: 10000, reserveCents: 1000, reinvestPercent: 0, minimumReturnPercent: 200 });
      for (const id of ["approved-before-cutoff", "new-discretionary"]) {
        finance.propose({ id, agent: "chief", merchant: "Fixture", checkout: "https://example.com/checkout",
          reason: "Check the approval gate", amountCents: 100, expectedRevenueCents: 200 });
      }
      expect(finance.decide("approved-before-cutoff", "approved").status).toBe("approved");
    });

    vi.setSystemTime(moment("2026-02-09T12:00:00Z"));
    paid("late", 500000, "2026-02-09");
    ledger.record("real", { kind: "refund", ref: "fixture:refund", cents: 30000 });
    expect(usdRevenueGoals().milestones[0]).toMatchObject({
      status: "missed", collectedCents: 120000, correctedCents: 90000, gapCents: 10000,
    });
    expect(() => checkRevenueExpansion()).toThrow(/new discretionary approvals are paused/i);
    withFinance(finance => {
      expect(() => finance.decide("new-discretionary", "approved")).toThrow(/new discretionary approvals are paused/i);
      expect(finance.decide("approved-before-cutoff", "approved").status).toBe("approved");
      expect(finance.decide("approved-before-cutoff", "paid", 100).status).toBe("paid");
    });
    expect(usdRevenueGoals().milestones[1]).toMatchObject({ status: "open", correctedCents: 590000 });
    paid("confirmed-late", 20000, "2026-02-07", "2026-02-07T11:00:00.000Z");
    expect(usdRevenueGoals().milestones[0]).toMatchObject({
      status: "met", collectedCents: 120000, correctedCents: 110000, gapCents: 0,
    });
    paid("ambiguous-launch-day", 30000, "2026-01-31");
    expect(usdRevenueGoals().milestones[0]).toMatchObject({ status: "unverified", collectedCents: 120000 });
  } finally {
    db.close();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
