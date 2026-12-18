import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { readFinanceDatabase } from "./manual-finance.js";
import { financeReadSchema } from "./finance-read-schema.js";
import { expenseReads } from "./operating-expenses.js";

export type Posting = {
  id: string;
  at: number;
  agentId: string | null;
  amountCents: number;
  type: "opening" | "deposit" | "withdrawal" | "payment" | "reversal" | "expense";
  href: string;
  reference?: string;
  reason?: string;
  proposalId?: string;
  receivedAt?: number;
};

export type Opening = Pick<Posting, "at" | "amountCents">;

function cardEvents(db: Database.Database, events: Posting[], sql: (query: string) => string) {
  const rows = db.prepare<[], {
    reference: string; agent: string; at: number; receivedAt: number; gross: number; fee: number; adjustment: string | null;
  }>(sql(`
    SELECT c.reference,c.agent,b.confirmedAt AS at,b.receivedAt,a.grossCents AS gross,a.feeCents AS fee,NULL AS adjustment
      FROM bank_card_allocations a JOIN bank_card_routes c USING(reference)
      JOIN bank_receipts b ON b.reference=a.batchReference WHERE c.amountCents=a.grossCents
    UNION ALL
    SELECT c.reference,c.agent,COALESCE(batch.confirmedAt,t.at,d.receivedAt),d.receivedAt,-d.refundCents,d.feeCents,d.statementId
      FROM bank_card_adjustments d JOIN bank_card_routes c USING(reference)
      JOIN bank_card_allocations a USING(reference) JOIN bank_receipts b ON b.reference=a.batchReference
      LEFT JOIN card_adjustment_times t ON t.statementId=d.statementId
      LEFT JOIN bank_receipts batch ON batch.reference=d.batchReference
      WHERE c.amountCents=a.grossCents AND (d.batchReference IS NULL OR batch.reference IS NOT NULL)`)).all();
  for (const row of rows) {
    const key = row.adjustment ? createHash("sha256").update(row.adjustment).digest("hex") : row.reference;
    const source = { agentId: row.agent, at: row.at, receivedAt: row.receivedAt, href: "/finance?tab=checkout", reference: row.reference };
    if (row.gross) events.push({ ...source, type: row.adjustment ? "reversal" : "payment",
      id: `card:${key}`, amountCents: row.gross });
    if (row.fee) events.push({ ...source, type: "expense", id: `card-fee:${key}`, amountCents: -row.fee, reason: "Card fee" });
  }
  const expected = db.prepare<[], number>(sql(`
    SELECT (SELECT COUNT(*) FROM bank_card_allocations) + (SELECT COUNT(*) FROM bank_card_adjustments)
  `)).pluck().get();
  const mismatch = db.prepare(sql(`
    SELECT 1 FROM bank_receipts b LEFT JOIN bank_reversals v USING(reference)
    WHERE b.reference LIKE 'CARD-%' AND (v.reference IS NOT NULL OR b.amountCents <>
      (SELECT COALESCE(SUM(grossCents-feeCents),0) FROM bank_card_allocations WHERE batchReference=b.reference) -
      (SELECT COALESCE(SUM(refundCents+feeCents),0) FROM bank_card_adjustments WHERE batchReference=b.reference))
    LIMIT 1`)).get();
  return expected === rows.length && !mismatch;
}

export type FinanceHistory = ReturnType<typeof financeHistory>;

export function checkedFinancePostings(db: Database.Database, now: number) {
  const history = financeHistory(now, read => read(db));
  const consistent = db.prepare(`SELECT COUNT(*) FROM bank_receipts HAVING
    COUNT(*)=COUNT(DISTINCT upper(trim(statementId))) AND COUNT(*)=COUNT(DISTINCT reference)
    AND COUNT(*)=COUNT(CASE WHEN amountCents>0 AND length(trim(statementId))>0 THEN 1 END)`).get();
  const workers = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='growth_worker_commitments'").get();
  if (!history.opening || !consistent || !workers) throw new Error("Incomplete finance records.");
  return history.ordered;
}

export function availableHistory(now: number, read = readFinanceDatabase) {
  try { return financeHistory(now, read); }
  catch { return null; }
}

export function financeHistory(now: number, read = readFinanceDatabase) {
  const snapshot = read(db => {
    const events: Posting[] = [];
    const schema = financeReadSchema(db);
    const { sql } = schema;
    const capital = db.prepare<[], { id: number; at: number; amountCents: number; priorCosts: number }>(
      sql("SELECT * FROM capital_changes ORDER BY id")).all();
    const seed = db.prepare<[], number>(sql("SELECT seedCents FROM purchase_budget")).pluck().get();
    for (const row of capital) {
      events.push({ at: row.at, amountCents: row.amountCents - row.priorCosts, id: `capital:${row.id}`, agentId: null, href: "/finance?tab=purchases",
        type: row.id === 1 ? "opening" : row.amountCents > 0 ? "deposit" : "withdrawal" });
    }
    for (const row of db.prepare<[], {
      reference: string; agent: string; confirmedAt: number; receivedAt: number; amountCents: number; reversedAt: number | null;
      reason: string | null;
    }>(sql(`SELECT reference,agent,confirmedAt,receivedAt,amountCents,reversedAt,reason
        FROM bank_receipts LEFT JOIN bank_reversals USING(reference)
        WHERE reference NOT IN (SELECT batchReference FROM bank_card_allocations) AND reference NOT LIKE 'CARD-%'`)).all()) {
      const source = { agentId: row.agent, reference: row.reference, href: `/finance?tab=invoices&agent=${encodeURIComponent(row.agent)}` };
      events.push({ ...source, id: `payment:${row.reference}`, type: "payment", at: row.confirmedAt,
        amountCents: row.amountCents, receivedAt: row.receivedAt });
      if (row.reversedAt !== null) events.push({ ...source, id: `reversal:${row.reference}`, type: "reversal",
        at: row.reversedAt, amountCents: -row.amountCents, reason: row.reason ?? "Bank reversal" });
    }
    for (const row of db.prepare<[], { statementId: string; reference: string; agent: string; amountCents: number; receivedAt: number; confirmedAt: number }>(
      sql("SELECT f.*,r.agent FROM bank_refunds f JOIN bank_receipts r USING(reference)")).all()) {
      events.push({ id: `refund:${row.statementId}`, type: "reversal", agentId: row.agent, reference: row.reference,
        amountCents: -row.amountCents, at: row.confirmedAt, receivedAt: row.receivedAt,
        href: `/finance?tab=invoices&agent=${encodeURIComponent(row.agent)}`, reason: "Verified bank refund" });
    }
    const paymentEvidenceAvailable = cardEvents(db, events, sql) && schema.paymentEvidenceAvailable;
    for (const row of db.prepare<[], {
      id: string; agent: string; amount: number; at: number; reason: string; purchase: string | null; proposal: string | null;
    }>(sql(`
      SELECT 'purchase:' || id AS id, agent, actualCents AS amount, at, merchant || ' · ' || reason AS reason, id AS purchase, NULL AS proposal
        FROM purchase_requests JOIN purchase_payments USING(id) WHERE status='paid'
      UNION ALL
      SELECT 'worker:' || jobId || ':' || totalCents, agentId, deltaCents, at, 'Worker cost', NULL, jobId
        FROM worker_cost_changes JOIN growth_worker_commitments USING(jobId)
      UNION ALL
      SELECT 'worker-adjustment:' || id, agentId, deltaCents, at,
        CASE WHEN deltaCents < 0 THEN 'Worker credit' ELSE 'Worker cost' END, NULL, jobId
        FROM worker_cost_adjustments JOIN growth_worker_commitments USING(jobId)`)).all()) {
      events.push({ type: "expense", id: row.id, amountCents: -row.amount, agentId: row.agent, at: row.at, reason: row.reason,
        ...(row.proposal && { proposalId: row.proposal }),
        href: row.purchase ? `/finance?tab=purchases&agent=${encodeURIComponent(row.agent)}&purchase=${encodeURIComponent(row.purchase)}`
          : "/finance?tab=growth" });
    }
    const priorCosts = db.prepare<[], number>(sql(`
      SELECT (SELECT COALESCE(SUM(actualCents),0) FROM purchase_requests WHERE status='paid'
                AND id NOT IN (SELECT id FROM purchase_payments)) +
             (SELECT COALESCE(SUM(actualCents),0) FROM growth_worker_commitments) -
             (SELECT COALESCE(SUM(deltaCents),0) FROM worker_cost_changes) -
             (SELECT COALESCE(SUM(deltaCents),0) FROM worker_cost_adjustments)
    `)).pluck().get();
    // Read operating evidence in this same transaction as the ledger. A failure
    // here leaves independently verified ledger postings available.
    let operating: {
      payouts: ReturnType<ReturnType<typeof expenseReads>["payoutState"]>["rows"];
      expenses: ReturnType<ReturnType<typeof expenseReads>["expenses"]>;
      refunds: ReturnType<ReturnType<typeof expenseReads>["reversals"]>;
    } | null = null;
    try {
      const reads = expenseReads(db);
      operating = { payouts: reads.payoutState(now).rows, expenses: reads.expenses(), refunds: reads.reversals() };
    } catch {}
    return { events, operating, paymentEvidenceAvailable, supported: paymentEvidenceAvailable && capital[0]?.priorCosts === priorCosts &&
      capital.reduce((total, row) => total + row.amountCents, 0) === seed };
  });
  const ordered = (snapshot?.events ?? []).filter(e => e.at <= now)
    .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  const opening: Opening | undefined = snapshot?.supported ? ordered.find(e => e.type === "opening") : undefined;
  return { snapshot, ordered, opening, checkedAt: now };
}
