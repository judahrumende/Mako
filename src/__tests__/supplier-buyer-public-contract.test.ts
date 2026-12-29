import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, expect, it } from "vitest";
import { createSupplierBuyerAcceptanceFixture, createSupplierBuyerPublicOffer, replaySupplierBuyerAcceptanceFixture,
  supplierBuyerPublicAvailability, type SupplierBuyerAcceptanceFixture } from "../commerce/supplier-buyer-public-contract.js";

const directories: string[] = [];
const now = 1_800_000_000_000;
const offer = createSupplierBuyerPublicOffer({ version: 1, seller: "Fixture seller", supplier: "Fixture supplier",
  amountCents: 1250, currency: "USD", contract: { version: 1, supplier: "Fixture supplier", currency: "USD", rowLimit: 5,
    before: { sku: "sku", unit: "unit", price: "unit_price" },
    after: { sku: "item", unit: "uom", price: "price" } },
  retentionDays: 30,
  supportedScope: "Compare two exact supplier exports.", exclusions: ["No product-identity claims."],
  remedy: { path: "owner-review", automaticRefund: false, capCents: 0 }, deliveryWindow: null });
const files = { before: "sku,unit,unit_price\nA,each,10.00\nB,kg,3.00\nD,box,8.00",
  after: "item,uom,price\nA,unit,11.00\nC,kg,3.00\nD,box,8.00" };
const request = (overrides: Record<string, unknown> = {}) => ({ requestId: "fixture-request-621", buyerId: "fixture-buyer",
  offer, termsDigest: offer.termsDigest, accepted: true, fixtureAcceptedAt: now, files, ...overrides });

function fixtureStore(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS fixture_supplier_acceptances (
    requestId TEXT PRIMARY KEY NOT NULL, orderId TEXT UNIQUE NOT NULL, requestDigest TEXT NOT NULL, acceptanceJson TEXT NOT NULL
  )`);
  return {
    accept(input: ReturnType<typeof request>) {
      const proposed = createSupplierBuyerAcceptanceFixture(input as Parameters<typeof createSupplierBuyerAcceptanceFixture>[0]);
      const row = db.prepare<[string], { acceptanceJson: string }>(
        "SELECT acceptanceJson FROM fixture_supplier_acceptances WHERE requestId=?").get(proposed.requestId);
      if (row) return replaySupplierBuyerAcceptanceFixture(JSON.parse(row.acceptanceJson) as SupplierBuyerAcceptanceFixture, proposed);
      db.prepare("INSERT INTO fixture_supplier_acceptances(requestId,orderId,requestDigest,acceptanceJson) VALUES(?,?,?,?)")
        .run(proposed.requestId, proposed.orderId, proposed.requestDigest, JSON.stringify(proposed));
      return proposed;
    },
  };
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

it("binds one offer to exactly two mapped SKU, row-unit and price exports", () => {
  const accepted = createSupplierBuyerAcceptanceFixture(request());
  expect(accepted).toMatchObject({ offerRevision: offer.offerRevision, termsDigest: offer.termsDigest,
    inputFingerprints: { basis: "source-bytes", before: expect.any(String), after: expect.any(String) },
    rowCounts: { before: 3, after: 3 }, changes: { changed: 1, added: 1, missing: 1 } });
  expect(() => createSupplierBuyerAcceptanceFixture(request({ files: { before: files.before } }))).toThrow(/Both exact supplier exports/);
  expect(() => createSupplierBuyerAcceptanceFixture({ requestId: "one-file-csv-cleanup", buyerId: "fixture-buyer", offer,
    termsDigest: offer.termsDigest, accepted: true, fixtureAcceptedAt: now, files: { file: files.before } } as never))
    .toThrow(/Both exact supplier exports/);
  expect(() => createSupplierBuyerAcceptanceFixture(request({ files: { ...files, after: files.after.replace("item,uom,price", "item,uom,price,other") } })))
    .toThrow(/three approved/);
  expect(() => createSupplierBuyerAcceptanceFixture(request({ files: { ...files, after: files.after.replace("A,unit,11.00", "A,case,11.00") } })))
    .toThrow(/non-equivalent row units/);
});

it("rejects a changed offer, terms, or missing explicit acceptance", () => {
  expect(() => createSupplierBuyerAcceptanceFixture(request({ accepted: false }))).toThrow(/Explicit acceptance/);
  expect(() => createSupplierBuyerAcceptanceFixture(request({ termsDigest: "f".repeat(64) }))).toThrow(/exact displayed/);
  expect(() => createSupplierBuyerAcceptanceFixture(request({ offer: { ...offer, amountCents: offer.amountCents + 1 } })))
    .toThrow(/exact displayed/);
});

it("binds retention and evidenced delivery windows into the exact offer revision", () => {
  const withWindow = createSupplierBuyerPublicOffer({ version: 1, seller: offer.seller, supplier: offer.supplier,
    amountCents: offer.amountCents, currency: offer.currency, contract: offer.contract, retentionDays: offer.retentionDays,
    supportedScope: offer.supportedScope, exclusions: offer.exclusions, remedy: offer.remedy,
    deliveryWindow: { text: "Fixture delivery window", evidenceRef: "fixture-quote-1", observedAt: now - 1000 } });
  expect(withWindow.deliveryWindow).toMatchObject({ text: "Fixture delivery window", evidenceRef: "fixture-quote-1" });
  expect(withWindow.offerRevision).not.toBe(offer.offerRevision);
  expect(() => createSupplierBuyerPublicOffer({ version: 1, seller: offer.seller, supplier: offer.supplier,
    amountCents: offer.amountCents, currency: offer.currency, contract: offer.contract, retentionDays: offer.retentionDays,
    supportedScope: offer.supportedScope, exclusions: offer.exclusions, remedy: offer.remedy,
    deliveryWindow: { text: "Fixture delivery window", evidenceRef: "fixture-quote-1", observedAt: -1 } })).toThrow(/dated evidence/);
});

it("preserves one fixture acceptance across store close/reopen and rejects changed replay", () => {
  const directory = mkdtempSync(join(tmpdir(), "supplier-buyer-public-contract-"));
  directories.push(directory);
  const filename = join(directory, "fixture.db");
  let db = new Database(filename);
  const first = fixtureStore(db).accept(request());
  db.close();
  db = new Database(filename);
  const reopened = fixtureStore(db).accept(request({ fixtureAcceptedAt: now + 1000 }));
  expect(reopened).toEqual(first);
  expect(db.prepare<[], { count: number }>("SELECT COUNT(*) AS count FROM fixture_supplier_acceptances").get()!.count).toBe(1);
  expect(() => fixtureStore(db).accept(request({ files: { ...files, after: files.after.replace("11.00", "12.00") } })))
    .toThrow(/different accepted terms or source exports/);
  const saved = JSON.parse(db.prepare<[string], { acceptanceJson: string }>(
    "SELECT acceptanceJson FROM fixture_supplier_acceptances WHERE requestId=?").get(first.requestId)!.acceptanceJson) as SupplierBuyerAcceptanceFixture;
  expect(() => replaySupplierBuyerAcceptanceFixture({ ...saved, changes: { ...saved.changes, changed: 99 } }, saved))
    .toThrow(/different accepted terms or source exports/);
  expect(db.prepare<[], { count: number }>("SELECT COUNT(*) AS count FROM fixture_supplier_acceptances").get()!.count).toBe(1);
  db.close();
});

it("keeps the public supplier path explicitly held without a verified authority surface", () => {
  expect(supplierBuyerPublicAvailability()).toMatchObject({ available: false, state: "held" });
});
