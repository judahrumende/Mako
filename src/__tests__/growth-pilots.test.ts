import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { financeStore } from "../manual-finance.js";
import { createGrowthPilotStore, growthPilotCatalog } from "../growth-pilots.js";

let db: Database.Database;
let finance: ReturnType<typeof financeStore>;
let pilots: ReturnType<typeof createGrowthPilotStore>;
const ready = { productPreorderReady: true, softwareReady: true };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-07T12:00:00Z"));
  db = new Database(":memory:");
  finance = financeStore(db);
  pilots = createGrowthPilotStore(db, finance);
});

afterEach(() => {
  db.close();
  vi.useRealTimers();
});

function customer(id: string, customerId = id, buyerEmail = `${customerId}@example.org`) {
  return { id, customerId, buyerEmail, ownerConfirmed: true, customerEvidence: `Owner confirmed organization ${customerId}` };
}

function product(id: string, customerId?: string, buyerEmail?: string) {
  return { ...customer(id, customerId, buyerEmail), kind: "product", rightsConfirmed: true, refundableTermsAgreed: true };
}

function monitoring(id: string, customerId?: string) {
  return { ...customer(id, customerId), kind: "monitoring", period: "2026-12", scope: "supplier-a",
    designPartnerEvidence: "Buyer signed and funded this pilot scope" };
}

function payment(statementId: string, amountCents = 3900) {
  return { statementId, amountCents, receivedAt: Date.now() };
}

function compare(requestId: string, price = 2, customerId = "m1") {
  return { requestId, customerId, scope: "supplier-a", inputsAuthorized: true, inputEvidence: "Buyer approved both current exports",
    beforeName: "old.csv", afterName: "new.csv",
    before: "sku,unit_price\nA,1.00\n", after: `sku,unit_price\nA,${price}.00\n` };
}

it("issues only eligible fixed-price owner-confirmed orders and pins replayed terms", () => {
  expect(() => pilots.issue(product("p1"), { ...ready, productPreorderReady: false })).toThrow();
  expect(() => pilots.issue({ ...product("p1"), ownerConfirmed: false }, ready)).toThrow();
  expect(() => pilots.issue({ ...product("p1"), rightsConfirmed: false }, ready)).toThrow();
  expect(() => pilots.issue({ ...product("p1"), refundableTermsAgreed: false }, ready)).toThrow();
  expect(() => pilots.issue({ ...product("p1"), amountCents: 1 }, ready)).toThrow();
  expect(() => pilots.issue({ ...product("p1"), artifactSha256: "different" }, ready)).toThrow();
  expect(() => pilots.issue(product("../p1"), ready)).toThrow();
  const order = pilots.issue(product("p1"), ready);
  expect(order).toMatchObject({ amountCents: 3900, state: "pending", activePaid: false, fulfilled: false,
    artifactVersion: "supplier-csv-kit-v1" });
  expect(pilots.issue(product("p1"), ready)).toEqual(order);
  expect(() => pilots.issue(product("p1", "another"), ready)).toThrow();
  expect(pilots.list()).toEqual([order]);
  expect(pilots.list()[0]).not.toHaveProperty("artifact");
  expect(pilots.list()[0]).not.toHaveProperty("statementId");
  expect(() => pilots.issue(monitoring("m1"), { ...ready, softwareReady: false })).toThrow();
  expect(() => pilots.issue({ ...monitoring("m1"), designPartnerEvidence: "" }, ready)).toThrow();
});

it("needs two separately paid organizations and an exact verified artifact before approved product fulfillment", () => {
  const first = pilots.issue(product("p1"), ready);
  pilots.issue(product("p2", "p1", "other@example.org"), ready);
  pilots.issue(product("p3", "different", "p1@example.org"), ready);
  pilots.issue(product("p4", "independent"), ready);
  expect(() => pilots.settle("p1", payment("first", 3899))).toThrow();
  expect(finance.receipts("chief-of-staff")).toEqual([]);
  const exact = payment("first");
  expect(pilots.settle("p1", exact)).toMatchObject({ activePaid: true, state: "paid" });
  pilots.settle("p1", exact);
  expect(() => pilots.settle("p2", exact)).toThrow();
  pilots.settle("p2", payment("second"));
  pilots.settle("p3", payment("third"));
  expect(() => pilots.fulfillProduct("p1", true)).toThrow();
  pilots.settle("p4", payment("fourth"));
  expect(() => pilots.fulfillProduct("p1", false)).toThrow();
  const fulfilled = pilots.fulfillProduct("p1", true);
  expect(fulfilled.order).toMatchObject({ state: "fulfilled", fulfilled: true });
  expect(fulfilled.artifactSha256).toBe(growthPilotCatalog.product.artifactSha256);
  expect(createHash("sha256").update(fulfilled.artifact).digest("hex")).toBe(first.artifactSha256);
  expect(JSON.parse(fulfilled.artifact).expected).toEqual([
    { sku: "DEMO-01", beforeCents: 1200, afterCents: 1300 },
    { sku: "DEMO-02", beforeCents: 500, afterCents: null },
    { sku: "DEMO-03", beforeCents: null, afterCents: 750 },
  ]);
  expect(pilots.fulfillProduct("p1", true)).toEqual(fulfilled);
  expect(finance.receipts("chief-of-staff")).toHaveLength(4);
  pilots.reverse("p4", "Confirmed refund on statement");
  expect(() => pilots.fulfillProduct("p1", true)).toThrow();
  expect(pilots.list().find(row => row.id === "p4")).toMatchObject({ state: "reversed", activePaid: false });
  expect(finance.receipts("chief-of-staff")).toHaveLength(3);
});

it("keeps a cancelled paid preorder reserved until the owner confirms the actual reversal", () => {
  const order = pilots.issue(product("p1"), ready);
  pilots.settle(order.id, payment("paid-p1"));
  expect(() => pilots.cancel(order.id, false)).toThrow();
  expect(pilots.cancel(order.id, true)).toMatchObject({ state: "cancelled", activePaid: true });
  expect(pilots.cancel(order.id, true)).toMatchObject({ state: "cancelled", activePaid: true });
  expect(() => pilots.fulfillProduct(order.id, true)).toThrow();
  expect(finance.receipts("chief-of-staff")).toHaveLength(1);
  pilots.reverse(order.id, "Actual bank refund confirmed");
  expect(finance.receipts("chief-of-staff")).toHaveLength(0);
  expect(() => pilots.settle(order.id, payment("new-transaction"))).toThrow();
});

it("does not authorize a direct-bank pilot using card allocation evidence", () => {
  const pilot = pilots.issue(monitoring("card-only"), ready);
  finance.bindCardRoute({ reference: pilot.reference, agent: "chief-of-staff", merchantReference: "merchant-card",
    amountCents: pilot.amountCents });
  finance.settleCardBatch({ batchId: "card-batch", statementId: "card-deposit", amountCents: pilot.amountCents - 100,
    receivedAt: Date.now(), rows: [{ reference: pilot.reference, merchantReference: "merchant-card", transactionId: "card-tx",
      grossCents: pilot.amountCents, feeCents: 100, verifiedAt: Date.now() }] });
  expect(finance.exactPayment({ agent: "chief-of-staff", reference: pilot.reference, amountCents: pilot.amountCents }))
    .toMatchObject({ rail: "card" });
  expect(pilots.byReference(pilot.reference)).toMatchObject({ activePaid: false });
  expect(() => pilots.useMonitoring(pilot.id, compare("card-comparison", 2, pilot.customerId))).toThrow("active exact payment");
});

it("keeps legacy comparisons counted without accepting a replacement source under either request ID", () => {
  pilots.issue(monitoring("m1"), ready);
  pilots.settle("m1", payment("m1-paid", 24900));
  pilots.useMonitoring("m1", compare("original"));
  db.exec("ALTER TABLE growth_pilot_usage_requests DROP COLUMN sourceDigest");
  const restored = createGrowthPilotStore(db, finance);
  for (const request of ["original", "another"]) {
    expect(() => restored.useMonitoring("m1", { ...compare(request), before: "sku,unit_price\nA,1" })).toThrow(/review/i);
  }
  expect(restored.find("m1")).toMatchObject({ usageCount: 1, activePaid: true });
  expect(restored.useMonitoring("m1", compare("next", 3))).toMatchObject({ duplicate: false, order: { usageCount: 2 } });
});

it("meters only successful authorized current-month comparisons and isolates buyers", () => {
  pilots.issue(monitoring("m1"), ready);
  pilots.issue(monitoring("m2"), ready);
  expect(() => pilots.useMonitoring("m1", compare("r1"))).toThrow();
  pilots.settle("m1", payment("m1-paid", 24900));
  pilots.settle("m2", payment("m2-paid", 24900));
  expect(() => pilots.useMonitoring("m1", compare("r1", 2, "m2"))).toThrow();
  expect(() => pilots.useMonitoring("m1", { ...compare("r1"), scope: "supplier-b" })).toThrow();
  expect(() => pilots.useMonitoring("m1", { ...compare("r1"), inputsAuthorized: false })).toThrow();
  expect(() => pilots.useMonitoring("m1", { ...compare("r1"), after: "invalid" })).toThrow();
  expect(() => pilots.useMonitoring("m1", { ...compare("r1"), beforeName: undefined, afterName: undefined })).toThrow(/Old file.*name/);
  expect(() => pilots.useMonitoring("m1", { ...compare("r1"), beforeName: "../old.csv", afterName: "new.csv" })).toThrow(/Old file.*name/);
  expect(pilots.list().find(row => row.id === "m1")?.usageCount).toBe(0);
  const first = pilots.useMonitoring("m1", compare("r1"));
  expect(first.result.changes).toEqual([{ sku: "A", beforeCents: 100, afterCents: 200 }]);
  expect(first.order.usageCount).toBe(1);
  expect(pilots.useMonitoring("m1", compare("r1"))).toMatchObject({ duplicate: true, result: first.result, order: { usageCount: 1 } });
  expect(() => pilots.useMonitoring("m1", { ...compare("r1"), before: "sku,unit_price\nA,1" })).toThrow(/different inputs/);
  expect(() => pilots.useMonitoring("m1", { ...compare("new-id"), beforeName: "replacement.csv" })).toThrow(/different inputs/);
  expect(() => pilots.useMonitoring("m1", compare("r1", 3))).toThrow();
  expect(pilots.useMonitoring("m1", compare("new-id"))).toMatchObject({ duplicate: true, result: first.result, order: { usageCount: 1 } });
  expect(() => pilots.useMonitoring("m1", compare("new-id", 3))).toThrow();
  for (let n = 2; n <= 4; n++) pilots.useMonitoring("m1", compare(`r${n}`, n + 1));
  expect(() => pilots.useMonitoring("m1", compare("r5", 6))).toThrow();
  expect(pilots.useMonitoring("m1", compare("r1")).order.usageCount).toBe(4);
  expect(pilots.useMonitoring("m2", compare("r1", 2, "m2")).order.usageCount).toBe(1);
  pilots.reverse("m1", "Monitoring refunded");
  expect(() => pilots.useMonitoring("m1", compare("r1"))).toThrow();
  vi.setSystemTime(new Date("2027-01-01T00:00:00Z"));
  expect(() => pilots.useMonitoring("m2", compare("r1", 2, "m2"))).toThrow();
  expect(pilots.list().find(row => row.id === "m2")).toMatchObject({ state: "expired", activePaid: true });
  expect(() => pilots.issue(monitoring("m3"), ready)).toThrow();
  const renewal = pilots.issue({ ...monitoring("m3", "m2"), period: "2027-01" }, ready);
  expect(renewal).toMatchObject({ state: "pending", amountCents: 24900 });
});
