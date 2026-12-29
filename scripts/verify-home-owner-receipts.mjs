import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "archipelago-home-owner-receipts-", allowPaid: "0" });
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { operationStore } = await import("../src/commerce/commercial-store.ts");
  const { growthAccounting } = await import("../src/growth-accounting.ts");
  const { withFinanceDatabase } = await import("../src/manual-finance.ts");

  const now = Date.now();
  const launch = now - 10 * 86_400_000;
  operationStore(true, db => db.prepare("INSERT INTO operation VALUES(1,?,0,1,'fixture',NULL,NULL)").run(launch));
  withFinanceDatabase((db, finance) => {
    const ownerRows = [["INV-560", "BANK-560", "OWNER-560", 56_000],
      ["INV-180", "BANK-180", "OWNER-180", 18_000], ["INV-120", "BANK-120", "OWNER-120", 12_000]];
    const growth = growthAccounting(db);
    for (const [reference, bankId, _ownerId, cents] of ownerRows) {
      finance.confirm({ reference, agent: "chief-of-staff", statementId: bankId, amountCents: cents,
        receivedAt: launch + 60_000 });
      growth.accept({ reference, customerId: "fixture-customer", kind: "audit", period: null,
        evidence: "Accepted fixture work", acceptedAt: launch + 120_000, deliveryCostCents: 0, gstCents: 0 });
    }
    db.exec(`CREATE TABLE owner_earnings (
      statementId TEXT PRIMARY KEY, reference TEXT NOT NULL REFERENCES bank_receipts(reference),
      deposit TEXT NOT NULL, cents INTEGER NOT NULL CHECK(cents>0), at INTEGER NOT NULL)`);
    for (const [reference, bankId, ownerId, cents] of ownerRows)
      db.prepare("INSERT INTO owner_earnings VALUES(?,?,?,?,?)").run(ownerId, reference, bankId, cents, Date.now());
  });

  const origin = await fixture.listen(createDashboardServer());
  await fixture.launchBrowser(chromium, { headless: true });
  const context = await fixture.newContext(origin, { viewport: { width: 1268, height: 789 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  const reads = [];
  const writes = [];
  page.on("request", request => {
    if (request.url().includes("/api/commercial-operation/owner-receipts")) {
      reads.push(request.method());
      if (request.method() !== "GET") writes.push(request.method());
    }
  });
  const response = await page.request.get(`${origin}/api/commercial-operation/owner-receipts?limit=20`);
  assert.equal(response.status(), 200);
  const envelope = await response.json();
  assert.equal(envelope.state, "partial");
  assert.equal(envelope.complete, false);
  assert.equal(envelope.totalCents, null);
  assert.equal(envelope.verifiedSubsetCents, 86_000);
  assert.equal(envelope.receipts.length, 3);
  assert.deepEqual(envelope.receipts.map(item => item.cents).sort((a, b) => b - a), [56_000, 18_000, 12_000]);
  assert.equal(JSON.stringify(envelope).includes("OWNER-560"), false);
  assert.equal(JSON.stringify(envelope).includes("INV-560"), false);
  assert.equal(JSON.stringify(envelope).includes("BANK-560"), false);

  await page.goto(`${origin}/workspace`);
  const panel = page.locator(".home-owner-receipts");
  await page.waitForTimeout(1_000);
  assert.equal(pageErrors.length, 0, pageErrors.join("\n"));
  await panel.getByRole("heading", { name: "Received by you" }).waitFor();
  await panel.getByText("Complete payout total unavailable. Showing individually verified Owner confirmations only.").waitFor();
  const item = panel.locator("details.home-owner-receipt").filter({ hasText: "AUD\u00a0560.00" });
  await item.getByText("AUD\u00a0560.00").waitFor();
  await panel.getByText("AUD\u00a0180.00").waitFor();
  await panel.getByText("AUD\u00a0120.00").waitFor();
  await item.locator("summary").focus();
  await page.keyboard.press("Enter");
  assert.equal(await item.getAttribute("open"), "");
  await item.getByText(/Owner confirmation recorded/).waitFor();
  assert.equal((await panel.innerText()).includes("AUD\u00a0860.00"), false,
    "the incomplete Owner subset is not presented as a complete total");
  await page.goto(`${origin}/workspace?business=1`);
  assert.equal(await page.locator(".home-owner-receipts").isVisible(), false);
  assert.deepEqual(writes, []);
  assert.ok(reads.every(method => method === "GET"));
  await context.close();
  console.log("Home Owner receipt inspection passed: exact A$560/A$180/A$120 fixture rows, incomplete total, masked source refs, keyboard detail, business suppression, GET-only.");
} finally {
  await fixture.dispose();
}
