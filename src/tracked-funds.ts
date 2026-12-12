import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { readFinanceDatabase } from "./manual-finance.js";
import { financeReadSchema } from "./finance-read-schema.js";
import { agentDirectory, agentIds } from "./fleet-paths.js";
import { loadAgent } from "./local-config.js";
import { readAgentSnapshot } from "./state/agent-snapshot.js";
import { modelCosts } from "./dashboard/profile-finance.js";

type Posting = {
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

type Period = { from: number; now?: number; agentId?: string | null };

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

function history(now: number) {
  const snapshot = readFinanceDatabase(db => {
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
    const paymentEvidenceAvailable = cardEvents(db, events, sql) && schema.paymentEvidenceAvailable;
    for (const row of db.prepare<[], {
      id: string; agent: string; amount: number; at: number; reason: string; purchase: string | null; proposal: string | null;
    }>(sql(`
      SELECT 'purchase:' || id AS id, agent, actualCents AS amount, at, merchant || ' · ' || reason AS reason, id AS purchase, NULL AS proposal
        FROM purchase_requests JOIN purchase_payments USING(id) WHERE status='paid'
      UNION ALL
      SELECT 'worker:' || jobId || ':' || totalCents, agentId, deltaCents, at, 'Worker cost', NULL, jobId
        FROM worker_cost_changes JOIN growth_worker_commitments USING(jobId)`)).all()) {
      events.push({ type: "expense", id: row.id, amountCents: -row.amount, agentId: row.agent, at: row.at, reason: row.reason,
        ...(row.proposal && { proposalId: row.proposal }),
        href: row.purchase ? `/finance?tab=purchases&agent=${encodeURIComponent(row.agent)}&purchase=${encodeURIComponent(row.purchase)}`
          : "/finance?tab=growth" });
    }
    const priorCosts = db.prepare<[], number>(sql(`
      SELECT (SELECT COALESCE(SUM(actualCents),0) FROM purchase_requests WHERE status='paid'
                AND id NOT IN (SELECT id FROM purchase_payments)) +
             (SELECT COALESCE(SUM(actualCents),0) FROM growth_worker_commitments) -
             (SELECT COALESCE(SUM(deltaCents),0) FROM worker_cost_changes)
    `)).pluck().get();
    return { events, paymentEvidenceAvailable, supported: paymentEvidenceAvailable && capital[0]?.priorCosts === priorCosts &&
      capital.reduce((total, row) => total + row.amountCents, 0) === seed };
  });
  const ordered = (snapshot?.events ?? []).filter(e => e.at <= now)
    .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  return { snapshot, ordered };
}

function project({ snapshot, ordered }: ReturnType<typeof history>, from: number, now: number) {
  const opening = snapshot?.supported ? ordered.find(e => e.type === "opening") : undefined;
  const start = opening ? Math.max(from, opening.at) : null;
  let balance = 0;
  let openingCents = opening?.amountCents ?? null;
  let flows = 0;
  let revenue = 0;
  const events = [];
  const points = new Map<number, { fundsCents: number | null; revenueCents: number | null }>();
  const point = (at: number) => points.set(at, { fundsCents: start !== null && at >= start ? balance : null,
    revenueCents: snapshot?.paymentEvidenceAvailable ? revenue : null });
  for (const event of ordered) {
    if (event.at >= from && !points.size) point(from);
    if (event.type !== "opening" && openingCents !== null && start !== null && event.at < start) {
      openingCents += event.amountCents;
    }
    balance += event.amountCents;
    if (event.at < from) continue;
    if (event.type === "deposit" || event.type === "withdrawal") flows += event.amountCents;
    if (event.type === "payment" || event.type === "reversal") revenue += event.amountCents;
    events.push({ ...event, currency: "AUD" });
    point(event.at);
  }
  if (snapshot) {
    if (!points.size) point(from);
    point(now);
  }
  const changeCents = openingCents === null ? null : balance - openingCents;
  const performanceCents = changeCents === null ? null : changeCents - flows;
  return {
    events, series: Array.from(points, ([at, values]) => ({ at, ...values })),
    coverage: !snapshot ? "missing" : start === from ? "complete" : "partial", coveredFrom: start,
    fundsCents: opening ? balance : null, openingCents, changeCents, performanceCents,
    revenueCents: snapshot?.paymentEvidenceAvailable ? revenue : null, profitCents: null,
    performancePercent: performanceCents !== null && openingCents !== null && openingCents > 0 ? performanceCents * 100 / openingCents : null,
  };
}

export function businessWatchlist({ from, now = Date.now() }: Omit<Period, "agentId">) {
  const { snapshot, ordered } = history(now);
  const postings = new Map<string, Posting[]>();
  for (const event of ordered) {
    if (event.agentId === null) continue;
    const entries = postings.get(event.agentId);
    if (entries) entries.push(event);
    else postings.set(event.agentId, [event]);
  }
  function summary(entries: Posting[]) {
    const { events, ...values } = project({ snapshot, ordered: entries }, from, now);
    return { ...values, activityCount: events.length };
  }
  const workers = agentIds().filter(id => id !== "chief-of-staff").map(agentId => {
    const values = summary(postings.get(agentId) ?? []);
    try {
      const { name, avatar } = loadAgent(agentDirectory(agentId));
      return { agentId, name, avatar, ...values };
    } catch {
      return { agentId, name: agentId, profileUnavailable: true, ...values };
    }
  });
  return { from, checkedAt: now, rows: [{ agentId: null, name: "All businesses", ...summary(ordered) }, ...workers] };
}

export function trackedFunds({ from, now = Date.now(), agentId = null }: Period) {
  const { snapshot, ordered } = history(now);
  const entries = agentId === null ? ordered : ordered.filter(event => event.agentId === agentId);
  const costs = (agentId === null ? agentIds() : [agentId]).map(id => {
    try {
      const amounts = readAgentSnapshot(id, db => modelCosts(db, { from, now }));
      return { agentId: id, currency: "USD", ...amounts };
    } catch { return { agentId: id, currency: "USD", unavailable: true }; }
  });
  return { from, checkedAt: now, agentId, currency: "AUD", modelCosts: costs, ...project({ snapshot, ordered: entries }, from, now) };
}
