import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDashboardServer } from "../dashboard/server.js";
import { withFinance } from "../manual-finance.js";
import { growthService } from "../commerce/growth-service.js";

let home: string;
let server: ReturnType<typeof createDashboardServer>;
let origin: string;
beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "home-outcomes-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  server = createDashboardServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected loopback listener");
  origin = `http://127.0.0.1:${address.port}`;
});
afterEach(async () => {
  await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});
async function position() {
  const response = await fetch(origin + "/api/finance-position");
  expect(response.status).toBe(200);
  return response.json();
}
it("reports payout gaps and unknown profit until costs are reconciled, then preserves a recorded loss", async () => {
  withFinance(finance => finance.saveBudget({ seedCents: 10000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 }));
  expect(await position()).toMatchObject({ results: { profitCents: null }, ownerPayout: {
    verifiedCents: 0, pendingCents: 0, allocation: { minimumCents: 100000, outstandingCents: 100000 },
  } });
  growthService({ action: "reconcile", approved: true, evidence: "Fixture statement",
    cashExpensesCents: 100, laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0 });
  expect((await position()).results.profitCents).toBeNull();
  growthService({ action: "allocate-cost", approved: true, target: "shared", sourceId: "fixture",
    amountCents: 100, category: "cash", evidence: "Fixture receipt" });
  expect((await position()).results.profitCents).toBe(-100);
});
