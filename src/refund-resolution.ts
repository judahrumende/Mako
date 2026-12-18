import type Database from "better-sqlite3";
import { text } from "./finance-fields.js";
import { assertBankDebitUnused } from "./bank-reconciliation.js";
import { assertPayoutStatementUnused } from "./owner-payout-evidence.js";

type Claim = { id: string; agent: string; reference: string; amountCents: number; route: string };
type Authorization = Omit<Claim, "id" | "agent" | "route"> & { route: string; policy: string; evidence: string };
type ReturnEvidence = { reference: string; amountCents: number; route: string; evidence: string; at: number };
// Adapters must independently verify the saved policy and provider authority, and
// read authenticated return evidence. Request fields alone are never evidence.
export interface RefundAuthority {
  authorize(reference: string, amountCents: number): Authorization | null;
  readReturn(id: string): ReturnEvidence | null;
  readDisputeResolution?(id: string): { reference: string; disputeEvidence: string; evidence: string } | null;
  readClaimResolution?(id: string): { claimId: string; reference: string; route: string; evidence: string; outcome: "no-effect" | "dispute-cleared" } | null;
}
type Saved = Claim & { policy: string; authorization: string; state: "claimed" | "uncertain" | "disputed" | "confirmed" | "released"; returnId: string | null };

export function refundResolution(db: Database.Database, authority: RefundAuthority, available: () => number,
  recordCard: (input: { reference: string; statementId: string; refundCents: number; feeCents: number; receivedAt: number; evidence: string }) => void,
  dispatch: (agent: string) => void) {
  function saved(id: string) {
    const row = db.prepare<[string], Saved>("SELECT * FROM refund_claims WHERE id=?").get(id);
    if (!row) throw new Error("Unknown refund claim.");
    return row;
  }
  function original(agent: string, reference: string) {
    const row = db.prepare<[string, string, string, string], { amountCents: number; route: string; card: number; receivedAt: number }>(`
      SELECT r.amountCents,r.statementId AS route,0 AS card,r.receivedAt
      FROM bank_receipts r WHERE r.agent=? AND r.reference=?
        AND NOT EXISTS(SELECT 1 FROM bank_card_routes c WHERE c.reference=r.reference)
        AND NOT EXISTS(SELECT 1 FROM bank_reversals v WHERE v.reference=r.reference)
      UNION ALL
      SELECT c.amountCents,c.merchantReference AS route,1 AS card,r.receivedAt
      FROM bank_card_routes c JOIN bank_card_allocations a USING(reference)
      JOIN bank_receipts r ON r.reference=a.batchReference
      WHERE c.agent=? AND c.reference=? AND a.grossCents=c.amountCents
        AND NOT EXISTS(SELECT 1 FROM bank_reversals v WHERE v.reference=a.batchReference)
    `).get(agent, reference, agent, reference);
    if (!row) throw new Error("No verified original payment for this agent.");
    return row;
  }
  function total(reference: string) {
    return db.prepare<[string, string, string], number>(`
      SELECT COALESCE(SUM(cents),0) FROM (
        SELECT amountCents AS cents FROM bank_refunds WHERE reference=?
        UNION ALL SELECT refundCents FROM bank_card_adjustments WHERE reference=?
        UNION ALL SELECT amountCents FROM refund_claims WHERE reference=? AND state IN ('claimed','uncertain','disputed')
      )`).pluck().get(reference, reference, reference) ?? 0;
  }
  return {
    status(agent: string, reference: string) {
      const row = original(agent, reference);
      const claims = db.prepare<[string], Saved>("SELECT * FROM refund_claims WHERE reference=? ORDER BY rowid").all(reference);
      const dispute = db.prepare("SELECT 1 FROM refund_disputes WHERE reference=? AND resolution IS NULL").get(reference);
      return { remainingCents: row.amountCents - total(reference), held: !!dispute || claims.some(claim => claim.state !== "released") || total(reference) > 0, claims };
    },
    dispute: db.transaction((agent: string, reference: string, evidence: string) => {
      original(agent, reference);
      const proof = text(evidence, "dispute evidence", 500);
      const previous = db.prepare<[string], { evidence: string }>("SELECT evidence FROM refund_disputes WHERE reference=?").get(reference);
      if (previous && previous.evidence !== proof) throw new Error("A different dispute is already recorded.");
      db.prepare("INSERT OR IGNORE INTO refund_disputes(reference,agent,evidence) VALUES (?,?,?)").run(reference, agent, proof);
    }).immediate,
    resolveDispute: db.transaction((agent: string, reference: string, resolutionId: string) => {
      const dispute = db.prepare<[string, string], { evidence: string; resolution: string | null }>(
        "SELECT evidence,resolution FROM refund_disputes WHERE agent=? AND reference=?").get(agent, reference);
      if (!dispute) throw new Error("Unknown dispute.");
      if (dispute.resolution === resolutionId) return;
      if (dispute.resolution) throw new Error("Dispute already resolved.");
      const proof = authority.readDisputeResolution?.(resolutionId);
      if (!proof || proof.reference !== reference || proof.disputeEvidence !== dispute.evidence || proof.evidence !== resolutionId) {
        throw new Error("No verified dispute resolution.");
      }
      db.prepare("UPDATE refund_disputes SET resolution=? WHERE reference=?").run(text(resolutionId, "resolution evidence", 500), reference);
    }).immediate,
    claim: db.transaction((input: Claim) => {
      const id = text(input.id, "claim ID", 128);
      if (id !== input.id || !Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) throw new Error("Invalid refund claim.");
      const previous = db.prepare<[string], Saved>("SELECT * FROM refund_claims WHERE id=?").get(id);
      if (previous) {
        if (previous.agent !== input.agent || previous.reference !== input.reference || previous.amountCents !== input.amountCents || previous.route !== input.route) throw new Error("Conflicting refund claim.");
        return previous;
      }
      dispatch(input.agent);
      const row = original(input.agent, input.reference);
      if (row.route !== input.route) throw new Error("Refunds must use the original payment route.");
      if (db.prepare("SELECT 1 FROM refund_disputes WHERE reference=? AND resolution IS NULL").get(input.reference)) throw new Error("The payment is disputed.");
      if (db.prepare("SELECT 1 FROM refund_claims WHERE reference=? AND state IN ('claimed','uncertain','disputed')").get(input.reference)) throw new Error("A refund or dispute is already held.");
      if (total(input.reference) + input.amountCents > row.amountCents) throw new Error("Refund exceeds the remaining receipt.");
      const approval = authority.authorize(input.reference, input.amountCents);
      if (!approval || approval.reference !== input.reference || approval.amountCents !== input.amountCents || approval.route !== row.route) throw new Error("Refund policy or provider authority is unavailable.");
      if (available() < input.amountCents) throw new Error("Refund would use protected or unavailable funds.");
      const policy = text(approval.policy, "refund policy", 128);
      const authorization = text(approval.evidence, "refund authority evidence", 500);
      db.prepare(`INSERT INTO refund_claims(id,agent,reference,amountCents,route,policy,authorization,state)
        VALUES (@id,@agent,@reference,@amountCents,@route,@policy,@authorization,'claimed')`).run({ ...input, policy, authorization });
      return saved(id);
    }).immediate,
    hold: db.transaction((id: string, state: "uncertain" | "disputed") => {
      if (state !== "uncertain" && state !== "disputed") throw new Error("Invalid hold.");
      const row = saved(id);
      if (row.state === "confirmed" || row.state === "released" || row.state === "disputed" && state !== "disputed") throw new Error("The claim requires verified resolution.");
      db.prepare("UPDATE refund_claims SET state=? WHERE id=?").run(state, id);
      return saved(id);
    }).immediate,
    resolveClaim: db.transaction((id: string, resolutionId: string) => {
      const row = saved(id);
      if (row.state !== "uncertain" && row.state !== "disputed") throw new Error("The claim is not held.");
      const proof = authority.readClaimResolution?.(resolutionId);
      if (!proof || proof.claimId !== id || proof.reference !== row.reference || proof.route !== row.route ||
          proof.evidence !== resolutionId || (proof.outcome !== "no-effect" && !(row.state === "disputed" && proof.outcome === "dispute-cleared"))) {
        throw new Error("No verified claim resolution.");
      }
      db.prepare("UPDATE refund_claims SET state=?,resolution=? WHERE id=?")
        .run(proof.outcome === "no-effect" ? "released" : "uncertain", text(resolutionId, "resolution evidence", 500), id);
      return saved(id);
    }).immediate,
    confirm: db.transaction((id: string, returnId: string) => {
      const row = saved(id);
      if (row.state === "confirmed") {
        if (row.returnId !== returnId) throw new Error("Conflicting return evidence.");
        return row;
      }
      if (row.state === "released") throw new Error("This claim was released.");
      if (row.state === "disputed") throw new Error("Disputed returns require review.");
      if (db.prepare("SELECT 1 FROM refund_disputes WHERE reference=? AND resolution IS NULL").get(row.reference)) throw new Error("The payment is disputed.");
      const proof = authority.readReturn(returnId);
      const originalRow = original(row.agent, row.reference);
      if (!proof || proof.reference !== row.reference || proof.route !== row.route || proof.amountCents !== row.amountCents ||
          !Number.isSafeInteger(proof.at) || proof.at < originalRow.receivedAt || proof.at > Date.now() || proof.evidence !== returnId) throw new Error("No matching verified return.");
      const evidence = text(returnId, "return evidence", 128).toUpperCase();
      assertBankDebitUnused(db, evidence);
      assertPayoutStatementUnused(db, evidence);
      if (total(row.reference) > originalRow.amountCents) throw new Error("Refunds exceed the original receipt.");
      if (db.prepare("SELECT 1 FROM bank_receipts WHERE statementId=? UNION ALL SELECT 1 FROM bank_card_adjustments WHERE statementId=? UNION ALL SELECT 1 FROM bank_refunds WHERE statementId=?").get(evidence, evidence, evidence)) throw new Error("Return evidence is already assigned.");
      if (originalRow.card) recordCard({ reference: row.reference, statementId: evidence, refundCents: row.amountCents, feeCents: 0, receivedAt: proof.at, evidence });
      else db.prepare("INSERT INTO bank_refunds VALUES (?,?,?,?,?)").run(evidence, row.reference, row.amountCents, proof.at, Date.now());
      db.prepare("UPDATE refund_claims SET state='confirmed',returnId=? WHERE id=?").run(returnId, id);
      return saved(id);
    }).immediate,
  };
}

export function initializeRefunds(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS refund_claims (
      id TEXT PRIMARY KEY, agent TEXT NOT NULL, reference TEXT NOT NULL, amountCents INTEGER NOT NULL CHECK(amountCents>0),
      route TEXT NOT NULL, policy TEXT NOT NULL, authorization TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('claimed','uncertain','disputed','confirmed','released')), returnId TEXT UNIQUE, resolution TEXT
    );
    CREATE TABLE IF NOT EXISTS bank_refunds (
      statementId TEXT PRIMARY KEY, reference TEXT NOT NULL REFERENCES bank_receipts(reference),
      amountCents INTEGER NOT NULL CHECK(amountCents>0), receivedAt INTEGER NOT NULL, confirmedAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS refund_disputes (
      reference TEXT PRIMARY KEY, agent TEXT NOT NULL, evidence TEXT NOT NULL, resolution TEXT
    );
  `);
}
