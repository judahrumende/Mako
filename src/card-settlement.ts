import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { merchantVerificationMaxAge } from "./payment-evidence.js";

export type CardRoute = {
  reference: string; agent: string; merchantReference: string; amountCents: number;
};
export type CardAllocation = {
  reference: string; merchantReference: string; transactionId: string;
  grossCents: number; feeCents: number; verifiedAt: number;
};
export type CardAdjustment = {
  statementId: string; reference: string; refundCents: number; feeCents: number;
  receivedAt: number; evidence: string; batchReference: string | null;
};
export type CardRefundEntry = { reference: string; signedCents: number; verified: boolean };

export function cardSettlementReads(db: Database.Database, sql = (query: string) => query) {
  return {
    route: (reference: string) => db.prepare<[string], CardRoute>(sql("SELECT * FROM bank_card_routes WHERE reference=?")).get(reference),
    routes: (agent: string) => db.prepare<[string], CardRoute>(sql("SELECT * FROM bank_card_routes WHERE agent=?")).all(agent),
    reversed: (agent: string, now: number) => db.prepare<[string, number], { reference: string }>(sql(`
      SELECT a.reference FROM bank_card_allocations a JOIN bank_card_routes c USING(reference)
      WHERE c.agent=? AND (a.active=0 OR a.verifiedAt<?
        OR EXISTS(SELECT 1 FROM bank_reversals v WHERE v.reference=a.batchReference)
        OR EXISTS(SELECT 1 FROM bank_card_adjustments v WHERE v.reference=a.reference))`)).all(agent, now - merchantVerificationMaxAge),
    refundEntries: (agent: string, now: number) => db.prepare<[number, number, string], CardRefundEntry>(sql(`
      SELECT a.reference,-a.refundCents AS signedCents,
        CASE WHEN c.verifiedAt>=? AND c.verifiedAt<=? AND
          (a.batchReference IS NULL OR EXISTS(SELECT 1 FROM bank_receipts b
            WHERE b.reference=a.batchReference AND NOT EXISTS(
              SELECT 1 FROM bank_reversals v WHERE v.reference=b.reference)))
          THEN 1 ELSE 0 END AS verified
      FROM bank_card_adjustments a
      JOIN bank_card_allocations c USING(reference)
      JOIN bank_card_routes r USING(reference)
      WHERE r.agent=? AND a.refundCents>0
    `)).all(now - merchantVerificationMaxAge, now, agent),
  };
}

export function cardSettlement(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS bank_card_routes (
      reference TEXT PRIMARY KEY, agent TEXT NOT NULL, merchantReference TEXT UNIQUE NOT NULL, amountCents INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS bank_card_allocations (
      reference TEXT PRIMARY KEY REFERENCES bank_card_routes(reference),
      batchReference TEXT NOT NULL REFERENCES bank_receipts(reference),
      transactionId TEXT UNIQUE NOT NULL, grossCents INTEGER NOT NULL, feeCents INTEGER NOT NULL,
      active INTEGER NOT NULL CHECK(active IN (0,1)), verifiedAt INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS bank_card_adjustments (
      statementId TEXT PRIMARY KEY, reference TEXT NOT NULL REFERENCES bank_card_allocations(reference),
      refundCents INTEGER NOT NULL, feeCents INTEGER NOT NULL, receivedAt INTEGER NOT NULL, evidence TEXT NOT NULL,
      batchReference TEXT REFERENCES bank_receipts(reference)
    );
    CREATE TABLE IF NOT EXISTS bank_card_batches (
      reference TEXT PRIMARY KEY REFERENCES bank_receipts(reference), batchId TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS card_adjustment_times (statementId TEXT PRIMARY KEY, at INTEGER NOT NULL);
  `);
  if (!db.prepare<[], { name: string }>("PRAGMA table_info(bank_card_allocations)").all().some(column => column.name === "verifiedAt")) {
    db.exec("ALTER TABLE bank_card_allocations ADD COLUMN verifiedAt INTEGER NOT NULL DEFAULT 0");
  }
  if (!db.prepare<[], { name: string }>("PRAGMA table_info(bank_card_adjustments)").all().some(column => column.name === "batchReference")) {
    db.exec("ALTER TABLE bank_card_adjustments ADD COLUMN batchReference TEXT REFERENCES bank_receipts(reference)");
  }
  const reads = cardSettlementReads(db);
  return {
    ...reads,
    allocations() {
      return db.prepare<[], { reference: string; merchantReference: string; transactionId: string; grossCents: number;
        feeCents: number; netCents: number; batchReference: string; batchId: string | null; statementId: string;
        receivedAt: number; reversed: number }>(`
        SELECT a.reference, c.merchantReference, a.transactionId, a.grossCents, a.feeCents,
          a.grossCents-a.feeCents AS netCents, a.batchReference, b.batchId, r.statementId, r.receivedAt,
          EXISTS(SELECT 1 FROM bank_reversals v WHERE v.reference=r.reference) AS reversed
        FROM bank_card_allocations a JOIN bank_card_routes c USING(reference)
        JOIN bank_receipts r ON r.reference=a.batchReference
        LEFT JOIN bank_card_batches b ON b.reference=a.batchReference
        ORDER BY r.receivedAt DESC, a.reference
      `).all();
    },
    saveBatchIdentity(reference: string, batchId: string) {
      db.prepare("INSERT OR IGNORE INTO bank_card_batches VALUES (?,?)").run(reference, batchId);
      const saved = db.prepare<[string], { batchId: string }>("SELECT batchId FROM bank_card_batches WHERE reference=?").get(reference);
      if (saved?.batchId !== batchId) throw new Error("This bank settlement has a different merchant batch ID.");
    },
    releaseFailed(reference: string, merchantReference: string) {
      if (db.prepare("SELECT 1 FROM bank_card_allocations WHERE reference=?").get(reference)) throw new Error("A settled card route cannot be released.");
      db.prepare("DELETE FROM bank_card_routes WHERE reference=? AND merchantReference=?").run(reference, merchantReference);
    },
    bind(input: CardRoute) {
      if (db.prepare("SELECT 1 FROM bank_receipts WHERE reference=?").get(input.reference)) throw new Error("This order already has a bank payment.");
      db.prepare("INSERT OR IGNORE INTO bank_card_routes VALUES (@reference,@agent,@merchantReference,@amountCents)").run(input);
      const saved = reads.route(input.reference);
      if (!saved || saved.agent !== input.agent || saved.amountCents !== input.amountCents ||
          saved.merchantReference !== input.merchantReference) throw new Error("This invoice already has a different payment route.");
      return saved;
    },
    mark(merchantReference: string, active: boolean) {
      db.prepare(`UPDATE bank_card_allocations SET active=?,verifiedAt=CASE WHEN ?=1 THEN ? ELSE verifiedAt END
        WHERE reference=(SELECT reference FROM bank_card_routes WHERE merchantReference=?)`).run(Number(active), Number(active), Date.now(), merchantReference);
    },
    adjust(input: CardAdjustment) {
      if (db.prepare("SELECT 1 FROM bank_refunds WHERE statementId=?").get(input.statementId)) {
        throw new Error("This statement ID is already assigned to a bank refund.");
      }
      const prior = db.prepare<[string], typeof input>("SELECT * FROM bank_card_adjustments WHERE statementId=?").get(input.statementId);
      if (prior) {
        if (JSON.stringify(Object.entries(prior).sort()) !== JSON.stringify(Object.entries(input).sort())) throw new Error("Bank adjustment already has different evidence.");
        return;
      }
      if (db.prepare("SELECT 1 FROM bank_receipts WHERE statementId=?").get(input.statementId)) throw new Error("This statement ID is already recorded.");
      const allocation = db.prepare<[string], { grossCents: number }>("SELECT grossCents FROM bank_card_allocations WHERE reference=?").get(input.reference);
      const refunded = db.prepare<[string], { cents: number }>("SELECT COALESCE(SUM(refundCents),0) AS cents FROM bank_card_adjustments WHERE reference=?").get(input.reference)?.cents ?? 0;
      if (!allocation || refunded + input.refundCents > allocation.grossCents) throw new Error("Adjustment exceeds the captured sale.");
      db.prepare("INSERT INTO bank_card_adjustments (statementId,reference,refundCents,feeCents,receivedAt,evidence,batchReference) VALUES (@statementId,@reference,@refundCents,@feeCents,@receivedAt,@evidence,@batchReference)").run(input);
      db.prepare("INSERT INTO card_adjustment_times VALUES (?,?)").run(input.statementId, Date.now());
      db.prepare("UPDATE bank_card_allocations SET active=0 WHERE reference=?").run(input.reference);
    },
    batchReference(batchId: string) {
      return `CARD-${createHash("sha256").update(batchId).digest("hex").slice(0, 32)}`;
    },
    allocate(batchReference: string, rows: CardAllocation[], adjustmentCount = 0) {
      const now = Date.now();
      if (rows.some(row => !Number.isSafeInteger(row.verifiedAt) || row.verifiedAt > now || row.verifiedAt < now - merchantVerificationMaxAge)) {
        throw new Error("Merchant verification is stale. Check the captured payments again.");
      }
      for (const row of rows) {
        const bound = reads.route(row.reference);
        if (!bound || bound.merchantReference !== row.merchantReference || bound.amountCents !== row.grossCents ||
            row.feeCents < 0 || row.feeCents >= row.grossCents) throw new Error("Card settlement does not match the bound order.");
        const saved = db.prepare<[string], { batchReference: string; transactionId: string; grossCents: number; feeCents: number }>(
          "SELECT * FROM bank_card_allocations WHERE reference=?").get(row.reference);
        if (saved && (saved.batchReference !== batchReference || saved.transactionId !== row.transactionId ||
            saved.grossCents !== row.grossCents || saved.feeCents !== row.feeCents)) throw new Error("This card payment already has a different settlement allocation.");
        if (!saved) db.prepare("INSERT INTO bank_card_allocations VALUES (?,?,?,?,?,1,?)")
          .run(row.reference, batchReference, row.transactionId, row.grossCents, row.feeCents, row.verifiedAt);
      }
      const total = db.prepare<[string], { net: number; count: number }>(`
        SELECT COALESCE(SUM(grossCents-feeCents),0) AS net, COUNT(*) AS count
        FROM bank_card_allocations WHERE batchReference=?`).get(batchReference);
      const debits = db.prepare<[string], { cents: number; count: number }>(`
        SELECT COALESCE(SUM(refundCents+feeCents),0) AS cents, COUNT(*) AS count
        FROM bank_card_adjustments WHERE batchReference=?`).get(batchReference);
      const receipt = db.prepare<[string], { amountCents: number }>("SELECT amountCents FROM bank_receipts WHERE reference=?").get(batchReference);
      if (!receipt || !total || !debits || total.net - debits.cents !== receipt.amountCents ||
          total.count !== rows.length || debits.count !== adjustmentCount) throw new Error("Card allocations must equal the actual net bank deposit.");
    },
  };
}
