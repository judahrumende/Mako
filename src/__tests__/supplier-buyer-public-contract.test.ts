import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage } from "node:http";
import Database from "better-sqlite3";
import { afterEach, expect, it } from "vitest";
import { localReadOrMutation } from "../dashboard/dashboard-http.js";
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

type FixtureAuthority = { ownerRef: string; sessionRef: string; revision: number; validUntil: number; revoked: boolean };
const authority = (overrides: Partial<FixtureAuthority> = {}): FixtureAuthority => ({
  ownerRef: "fixture-owner", sessionRef: "fixture-session", revision: 7, validUntil: now + 60_000, revoked: false, ...overrides,
});

function migrateFixtureAcceptanceStore(db: Database.Database) {
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS fixture_supplier_acceptance_schema (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL)`);
    const version = db.prepare<[], { version: number }>("SELECT version FROM fixture_supplier_acceptance_schema WHERE id=1").get()?.version ?? 0;
    if (version === 0) {
      db.exec(`CREATE TABLE fixture_supplier_acceptances (
        requestId TEXT PRIMARY KEY NOT NULL, orderId TEXT UNIQUE NOT NULL, requestDigest TEXT NOT NULL,
        acceptanceJson TEXT NOT NULL
      )`);
      db.prepare("INSERT INTO fixture_supplier_acceptance_schema(id,version) VALUES(1,1)").run();
    }
    const current = db.prepare<[], { version: number }>("SELECT version FROM fixture_supplier_acceptance_schema WHERE id=1").get()!.version;
    if (current === 1) {
      db.exec(`ALTER TABLE fixture_supplier_acceptances ADD COLUMN fixtureOwnerRef TEXT;
        ALTER TABLE fixture_supplier_acceptances ADD COLUMN fixtureSessionRef TEXT;
        ALTER TABLE fixture_supplier_acceptances ADD COLUMN fixtureAuthorityRevision INTEGER;
        ALTER TABLE fixture_supplier_acceptances ADD COLUMN fixtureAuthorityValidUntil INTEGER;
        ALTER TABLE fixture_supplier_acceptances ADD COLUMN fixtureAuthorityRevoked INTEGER NOT NULL DEFAULT 1`);
      db.prepare("UPDATE fixture_supplier_acceptance_schema SET version=2 WHERE id=1").run();
    }
    if (db.prepare<[], { version: number }>("SELECT version FROM fixture_supplier_acceptance_schema WHERE id=1").get()!.version !== 2) {
      throw new Error("Unsupported supplier acceptance fixture schema version.");
    }
  }).immediate();
}

function fixtureAuthorityCurrent(saved: FixtureAuthority, current: FixtureAuthority, at: number) {
  return saved.ownerRef === current.ownerRef && saved.sessionRef === current.sessionRef &&
    saved.revision === current.revision && saved.validUntil === current.validUntil &&
    saved.revoked === false && current.revoked === false && current.validUntil > at;
}

function persistentFixtureStore(db: Database.Database, current: FixtureAuthority, at: number) {
  migrateFixtureAcceptanceStore(db);
  return {
    accept(input: ReturnType<typeof request>, observed: FixtureAuthority) {
      const proposed = createSupplierBuyerAcceptanceFixture(input as Parameters<typeof createSupplierBuyerAcceptanceFixture>[0]);
      const row = db.prepare<[string], { acceptanceJson: string; fixtureOwnerRef: string | null; fixtureSessionRef: string | null;
        fixtureAuthorityRevision: number | null; fixtureAuthorityValidUntil: number | null; fixtureAuthorityRevoked: number }>(
        "SELECT * FROM fixture_supplier_acceptances WHERE requestId=?").get(proposed.requestId);
      if (row) {
        const saved = JSON.parse(row.acceptanceJson) as SupplierBuyerAcceptanceFixture;
        return replaySupplierBuyerAcceptanceFixture(saved, proposed);
      }
      if (observed.revoked || observed.validUntil <= at ||
          ![observed.ownerRef, observed.sessionRef].every(value => typeof value === "string" && value.trim()) ||
          !Number.isSafeInteger(observed.revision)) throw new Error("Fixture Owner authority is stale or unavailable.");
      db.prepare(`INSERT INTO fixture_supplier_acceptances(requestId,orderId,requestDigest,acceptanceJson,
        fixtureOwnerRef,fixtureSessionRef,fixtureAuthorityRevision,fixtureAuthorityValidUntil,fixtureAuthorityRevoked)
        VALUES(?,?,?,?,?,?,?,?,?)`).run(proposed.requestId, proposed.orderId, proposed.requestDigest, JSON.stringify(proposed),
        observed.ownerRef, observed.sessionRef, observed.revision, observed.validUntil, Number(observed.revoked));
      return proposed;
    },
    mayApply(requestId: string) {
      const row = db.prepare<[string], { fixtureOwnerRef: string | null; fixtureSessionRef: string | null;
        fixtureAuthorityRevision: number | null; fixtureAuthorityValidUntil: number | null; fixtureAuthorityRevoked: number }>(
        "SELECT * FROM fixture_supplier_acceptances WHERE requestId=?").get(requestId);
      if (!row || !row.fixtureOwnerRef || !row.fixtureSessionRef || row.fixtureAuthorityRevision === null ||
          row.fixtureAuthorityValidUntil === null) return false;
      return fixtureAuthorityCurrent({ ownerRef: row.fixtureOwnerRef, sessionRef: row.fixtureSessionRef,
        revision: row.fixtureAuthorityRevision, validUntil: row.fixtureAuthorityValidUntil,
        revoked: row.fixtureAuthorityRevoked === 1 }, current, at);
    },
  };
}

it("migrates the fixture ledger and replays exact identity while rejecting Buyer, offer and input conflicts", () => {
  const directory = mkdtempSync(join(tmpdir(), "supplier-buyer-public-migration-"));
  directories.push(directory);
  const db = new Database(join(directory, "fixture.db"));
  db.exec(`CREATE TABLE fixture_supplier_acceptance_schema (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL);
    INSERT INTO fixture_supplier_acceptance_schema(id,version) VALUES(1,1);
    CREATE TABLE fixture_supplier_acceptances (
      requestId TEXT PRIMARY KEY NOT NULL, orderId TEXT UNIQUE NOT NULL, requestDigest TEXT NOT NULL, acceptanceJson TEXT NOT NULL
    )`);
  const legacy = createSupplierBuyerAcceptanceFixture(request({ requestId: "legacy-fixture-request" }));
  db.prepare("INSERT INTO fixture_supplier_acceptances(requestId,orderId,requestDigest,acceptanceJson) VALUES(?,?,?,?)")
    .run(legacy.requestId, legacy.orderId, legacy.requestDigest, JSON.stringify(legacy));
  const store = persistentFixtureStore(db, authority(), now);
  expect(store.mayApply(legacy.requestId)).toBe(false);
  const saved = store.accept(request(), authority());
  expect(db.prepare<[], { version: number }>("SELECT version FROM fixture_supplier_acceptance_schema WHERE id=1").get()!.version).toBe(2);
  expect(store.accept(request({ fixtureAcceptedAt: now + 1000 }), authority())).toEqual(saved);
  expect(() => store.accept(request({ buyerId: "different-fixture-buyer" }), authority())).toThrow(/different accepted terms/);
  const changedOffer = createSupplierBuyerPublicOffer({ version: 1, seller: offer.seller, supplier: offer.supplier,
    amountCents: offer.amountCents + 1, currency: offer.currency, contract: offer.contract, retentionDays: offer.retentionDays,
    supportedScope: offer.supportedScope, exclusions: offer.exclusions, remedy: offer.remedy, deliveryWindow: offer.deliveryWindow });
  expect(() => store.accept(request({ offer: changedOffer, termsDigest: changedOffer.termsDigest }), authority()))
    .toThrow(/different accepted terms/);
  expect(() => store.accept(request({ files: { ...files, after: files.after.replace("11.00", "12.00") } }), authority()))
    .toThrow(/different accepted terms/);
  expect(db.prepare<[], { count: number }>("SELECT COUNT(*) AS count FROM fixture_supplier_acceptances").get()!.count).toBe(2);
  db.close();
});

it("keeps the fixture acceptance during authority expiry or revocation and simulates zero dependent effects", () => {
  const directory = mkdtempSync(join(tmpdir(), "supplier-buyer-public-stale-authority-"));
  directories.push(directory);
  const filename = join(directory, "fixture.db");
  const db = new Database(filename);
  const original = authority();
  persistentFixtureStore(db, original, now).accept(request(), original);
  db.close();
  const reopened = new Database(filename);
  const expired = persistentFixtureStore(reopened, authority({ validUntil: now }), now);
  const revoked = persistentFixtureStore(reopened, authority({ revoked: true }), now);
  const saved = expired.accept(request({ fixtureAcceptedAt: now + 1000 }), authority({ validUntil: now }));
  expect(revoked.accept(request({ fixtureAcceptedAt: now + 2000 }), authority({ revoked: true }))).toEqual(saved);
  expect(() => expired.accept(request({ requestId: "new-expired-fixture-request" }), authority({ validUntil: now })))
    .toThrow(/stale or unavailable/);
  expect(() => revoked.accept(request({ requestId: "new-revoked-fixture-request" }), authority({ revoked: true })))
    .toThrow(/stale or unavailable/);
  let simulatedEffects = 0;
  if (expired.mayApply("fixture-request-621")) simulatedEffects++;
  if (revoked.mayApply("fixture-request-621")) simulatedEffects++;
  expect(simulatedEffects).toBe(0);
  expect(reopened.prepare<[], { count: number }>("SELECT COUNT(*) AS count FROM fixture_supplier_acceptances").get()!.count).toBe(1);
  expect(supplierBuyerPublicAvailability()).toMatchObject({ available: false, state: "held" });
  reopened.close();
});

it("distinguishes local same-origin transport from Owner authentication", () => {
  const loopbackSameOrigin = { method: "POST", headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000" } } as IncomingMessage;
  const remoteOrigin = { method: "POST", headers: { host: "127.0.0.1:3000", origin: "https://buyer.invalid" } } as IncomingMessage;
  expect(localReadOrMutation(loopbackSameOrigin)).toBe(true);
  expect(localReadOrMutation(remoteOrigin)).toBe(false);
  expect(supplierBuyerPublicAvailability()).toMatchObject({ available: false, state: "held" });
});
