import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { growthService, growthWorkerActive, reserveGrowthWorkerInTransaction } from "../commerce/growth-service.js";
import { growthAccounting } from "../growth-accounting.js";
import { createGrowthPilotStore } from "../growth-pilots.js";
import { withFinanceDatabase } from "../manual-finance.js";

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-growth-authority-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-07T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

it("checks the persisted pilot reference, cancellation and monitoring period for existing commitments", () => {
  const issue = (id: string) => withFinanceDatabase((db, finance) => {
    const pilots = createGrowthPilotStore(db, finance);
    const pilot = pilots.issue({ id, customerId: id, buyerEmail: `${id}@example.org`,
      ownerConfirmed: true, customerEvidence: "Confirmed buyer", kind: "monitoring", period: "2026-12",
      scope: "Supplier fixture", designPartnerEvidence: "Confirmed funded scope" },
    { softwareReady: true, productPreorderReady: true });
    pilots.settle(id, { statementId: `transfer-${id}`, amountCents: pilot.amountCents, receivedAt: Date.now() });
    growthAccounting(db).reserveWorker(`job-${id}`, `worker-${id}`, pilot.reference, 100);
    return pilot;
  });
  const cancelled = issue("cancelled");
  const expired = issue("expired");
  const accepted = issue("accepted");
  expect(cancelled.reference).toMatch(/^GP[0-9A-F]{14}$/);
  expect(growthWorkerActive("worker-cancelled")).toBe(true);
  growthService({ action: "cancel", id: cancelled.id, approved: true });
  expect(growthWorkerActive("worker-cancelled")).toBe(false);
  expect(growthWorkerActive("worker-expired")).toBe(true);
  withFinanceDatabase(db => growthAccounting(db).accept({ reference: accepted.reference, customerId: accepted.customerId,
    kind: "monitoring", period: accepted.period, acceptedAt: Date.now(), deliveryCostCents: 0,
    evidence: "Historical accepted delivery", gstCents: 0 }));
  expect(() => growthService({ action: "cancel", id: accepted.id, approved: true })).toThrow("delivery was accepted");
  expect(growthWorkerActive("worker-accepted")).toBe(false);
  vi.setSystemTime(new Date("2027-01-01T00:00:00Z"));
  expect(growthWorkerActive(`worker-${expired.id}`)).toBe(false);
});

it("reports unconfigured reservations without inserting a financial commitment", () => {
  withFinanceDatabase((db, finance) => {
    const reservation = { jobId: "fixture", agentId: "worker", method: 9, reference: "unknown", maxSpend: 100 };
    expect(() => reserveGrowthWorkerInTransaction(db, finance, reservation)).toThrow("finance transaction");
    expect(db.transaction(() => reserveGrowthWorkerInTransaction(db, finance, reservation)).immediate()).toBe(false);
    expect(growthAccounting(db).allocations()).toEqual([]);
  });
});
