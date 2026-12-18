import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { cents, withFinanceDatabase, readFinanceDatabase, financeOverview, monthlyAudCommitments } from "./manual-finance.js";
import { growthAccountingReads } from "./growth-accounting.js";
import { activeMandate, requireDispatch, withUsdReservation } from "./operating-mandate.js";
import { businessSalesStatus } from "./integrations/business-sales.js";
import { text } from "./finance-fields.js";
import { claimExpenseEvidence, expenseReads, initializeExpenses, payoutAllocation, type Expense } from "./operating-expenses.js";
import { checkedFinancePostings } from "./finance-history.js";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
function startAt(db: Database.Database, now: number) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='capital_changes'").get()) return now;
  return db.prepare<[], number>("SELECT MIN(at) FROM capital_changes").pluck().get() ?? now;
}

function position(db: Database.Database, now: number) {
  const { budget, capital } = financeOverview(db, growthAccountingReads(db)).cashCapital(undefined, now);
  const { expenses, payouts, reversals } = expenseReads(db);
  const rows = expenses();
  const paid = payouts().filter(row => row.at <= now).reduce((sum, row) => sum + row.amountCents, 0);
  const refunds = reversals().filter(row => row.at <= now);
  const spent = rows.filter(row => row.status === "settled" && !refunds.some(refund => refund.id === row.id)).reduce((sum, row) => sum + row.audCents, 0);
  const reserved = rows.filter(row => row.status === "reserved").reduce((sum, row) => sum + row.audCents, 0);
  const allocation = payoutAllocation({ startedAt: startAt(db, now), now,
    eligibleCents: capital.reconciled ? Math.max(0, capital.contributionCents - (capital.review?.holdsCents ?? 0)) : 0,
    verifiedPayoutCents: paid, growthPercent: Math.min(budget.reinvestPercent, activeMandate()?.terms.growthPercent ?? budget.reinvestPercent),
    growthSpentCents: spent + reserved });
  const payoutHistory = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='owner_payouts'").get()
    && db.prepare("SELECT 1 FROM owner_payouts LIMIT 1").get();
  const selfFunded = Boolean(payoutHistory) || rows.some(row => row.funding === "growth") || capital.growthAvailableCents > 0;
  const available = budget.configured ? Math.max(0, Math.min(capital.availableCents,
    selfFunded ? capital.growthAvailableCents : capital.unusedSeedCents)) : 0;
  return { budget, capital, rows, refunds, payouts: payouts().filter(row => row.at <= now), paid, spent, reserved, allocation, available, selfFunded };
}

export function operatingExpensePosition(now = Date.now()) {
  return readFinanceDatabase(db => {
    const p = position(db, now);
    const renewals = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='expense_renewals'").get()
      ? db.prepare<[], Renewal>("SELECT * FROM expense_renewals WHERE enabled=1 ORDER BY nextAt").all() : [];
    let monthly: { month: string; receiptsCents: number; expensesCents: number | null; profitCents: number | null }[] | null = null;
    let fundedDays: number | null = null, earningsCoveragePercent: number | null = null;
    if (p.budget.configured) {
      try {
        const postings = checkedFinancePostings(db, now);
        const dated = postings.filter(row => row.at <= now);
        const paidExpenses = p.rows.filter(row => row.status === "settled" && row.settledAt !== null && row.settledAt <= now);
        const complete = p.capital.reconciled && !!p.capital.review && p.capital.review.cashExpensesCents === 0 &&
          p.capital.review.laborCents === 0 && p.capital.gstCents === 0;
        const months = new Set<string>([new Date(now).toISOString().slice(0, 7)]);
        for (const row of dated) if (row.type === "payment" || row.type === "reversal" || row.type === "expense") months.add(new Date(row.at).toISOString().slice(0, 7));
        for (const row of paidExpenses) months.add(new Date(row.settledAt!).toISOString().slice(0, 7));
        for (const row of p.refunds) months.add(new Date(row.at).toISOString().slice(0, 7));
        monthly = [...months].sort().reverse().map(month => {
          const records = dated.filter(row => new Date(row.at).toISOString().slice(0, 7) === month);
          const receiptsCents = records.filter(row => row.type === "payment" || row.type === "reversal").reduce((n, row) => n + row.amountCents, 0);
          const expensesCents = -records.filter(row => row.type === "expense").reduce((n, row) => n + row.amountCents, 0) +
            paidExpenses.filter(row => new Date(row.settledAt!).toISOString().slice(0, 7) === month).reduce((n, row) => n + row.audCents, 0) -
            p.refunds.filter(row => new Date(row.at).toISOString().slice(0, 7) === month).reduce((n, row) => n + row.audCents, 0);
          return { month, receiptsCents, expensesCents: complete ? expensesCents : null,
            profitCents: complete ? receiptsCents - expensesCents : null };
        });
        const since = now - 30 * 86_400_000;
        const recent = dated.filter(row => row.at >= since);
        const expense = -recent.filter(row => row.type === "expense").reduce((n, row) => n + row.amountCents, 0) +
          paidExpenses.filter(row => row.settledAt! >= since).reduce((n, row) => n + row.audCents, 0) -
          p.refunds.filter(row => row.at >= since).reduce((n, row) => n + row.audCents, 0);
        const receipts = Math.max(0, recent.filter(row => row.type === "payment" || row.type === "reversal").reduce((n, row) => n + row.amountCents, 0));
        if (complete && expense > 0) {
          fundedDays = Math.floor(p.available / (expense / 30));
          earningsCoveragePercent = Math.min(100, Math.floor(receipts * 100 / expense));
        }
      } catch { /* Incomplete history remains unknown. */ }
    }
    const manual = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='manual_expense_transfers'").get()
      ? db.prepare<[], { id: string }>("SELECT id FROM manual_expense_transfers").all() : [];
    return { configured: p.budget.configured, reconciled: p.capital.reconciled, allocation: p.allocation,
      verifiedPayoutCents: p.paid, availableCents: p.available, reservedCents: p.reserved, spentCents: p.spent,
      monthly, fundedDays, earningsCoveragePercent, renewals, payouts: p.payouts.map(({ amountCents, at }) => ({ amountCents, at })),
      expenses: p.rows.map(({ evidence: _evidence, ...row }) => ({ ...row, awaitingStatement: manual.some(item => item.id === row.id), reversedAt: p.refunds.find(refund => refund.id === row.id)?.at ?? null,
        availableCents: p.available, gapCents: Math.max(0, row.audCents - p.available) })) };
  }) ?? null;
}

export function requestOperatingExpense(input: Record<string, unknown>) {
  const id = text(input.id, "expense identity", 128);
  const service = text(input.service, "service", 120), purpose = text(input.purpose, "purpose", 500);
  const scope = text(input.scope, "scope", 120), agent = text(input.agent, "agent", 80);
  if (!/^[a-z][a-z0-9-]*$/.test(agent)) throw new Error("Invalid agent.");
  if (input.currency !== "AUD" && input.currency !== "USD") throw new Error("Choose AUD or USD.");
  const currency: "AUD" | "USD" = input.currency;
  const amountCents = cents(input.amountCents), capCents = cents(input.capCents);
  if (amountCents > capCents) throw new Error("Expense exceeds its cap.");
  const dueAt = input.dueAt == null ? null : Number(input.dueAt);
  if (dueAt !== null && (!Number.isSafeInteger(dueAt) || dueAt <= 0)) throw new Error("Invalid due date.");
  const alternative = input.alternative == null ? null : text(input.alternative, "alternative", 500);
  return withFinanceDatabase((db) => db.transaction(() => {
    initializeExpenses(db);
    const now = Date.now(), p = position(db, now);
    const prior = p.rows.find(row => row.id === id);
    const identity = { id, service, purpose, scope, agent, currency, amountCents, capCents, dueAt, alternative };
    if (prior) {
      if (Object.entries(identity).some(([key, value]) => Reflect.get(prior, key) !== value)) throw new Error("Expense identity already has different terms.");
      return prior;
    }
    const rate = p.capital.reconciled ? p.capital.review?.usdRateCents : null;
    if (currency === "USD" && !rate) throw new Error("A verified USD conversion is required.");
    const audCents = currency === "AUD" ? amountCents : Math.ceil(amountCents * rate! / 100);
    requireDispatch(agent);
    const row: Expense = { ...identity, audCents, status: "requested", createdAt: now, evidence: null, decision: null, funding: null, settledAt: null };
    db.prepare(`INSERT INTO operating_expenses(id,service,purpose,scope,agent,currency,amountCents,audCents,capCents,dueAt,alternative,status,createdAt,evidence,decision)
      VALUES (@id,@service,@purpose,@scope,@agent,@currency,@amountCents,@audCents,@capCents,@dueAt,@alternative,@status,@createdAt,@evidence,@decision)`).run(row);
    return row;
  }).immediate());
}

export function decideOperatingExpense(id: string, decision: "approved" | "declined") {
  const candidate = readFinanceDatabase(db => expenseReads(db).expenses().find(row => row.id === id));
  const decide = () => withFinanceDatabase(db => db.transaction(() => {
    initializeExpenses(db);
    const p = position(db, Date.now()), row = p.rows.find(item => item.id === id);
    if (!row) throw new Error("Expense request not found.");
    if (row.status === "cancelled") throw new Error("This expense has been cancelled.");
    if (db.prepare("SELECT 1 FROM expense_renewals WHERE lastId=? AND enabled=0 AND id<>lastId").get(id)) {
      throw new Error("This renewal has been stopped.");
    }
    if (row.decision === "declined" || row.status === "settled" || row.status === "reserved") {
      if (row.decision === decision) return row;
      throw new Error("This expense has already been decided.");
    }
    if (decision === "declined") {
      db.prepare("UPDATE operating_expenses SET status='declined',decision='declined' WHERE id=?").run(id);
      return { ...row, status: "declined", decision };
    }
    const mandate = activeMandate();
    if (!mandate) throw new Error("A current operating mandate is required.");
    if (row.currency === "USD") {
      const rate = p.capital.reconciled ? p.capital.review?.usdRateCents : null;
      if (!rate || Math.ceil(row.amountCents * rate / 100) > row.audCents) {
        throw new Error("The USD conversion changed. Request a new expense with the current rate.");
      }
    }
    if (row.audCents > p.available) {
      db.prepare("UPDATE operating_expenses SET decision='approved' WHERE id=?").run(id);
      return { ...row, decision: "approved", status: "requested", gapCents: row.audCents - p.available };
    }
    requireDispatch(row.agent, { monthlyAudCents: monthlyAudCommitments(db) + row.audCents,
      remainingCashCents: p.budget.reserveCents + p.available - row.audCents });
    const funding = p.selfFunded ? "growth" : "seed";
    db.prepare("UPDATE operating_expenses SET status='reserved',decision='approved',funding=? WHERE id=?").run(funding, id);
    return { ...row, status: "reserved", decision: "approved", funding };
  }).immediate());
  if (decision === "approved" && candidate?.currency === "USD" && candidate.status === "requested") {
    return withUsdReservation(businessSalesStatus, check => {
      check(candidate.amountCents * 10_000_000);
      return decide();
    });
  }
  return decide();
}

// Recording evidence never initiates a payment or changes a provider subscription.
export function settleOperatingExpense(id: string, evidence: string) {
  const proof = hash(text(evidence, "payment evidence", 500));
  return withFinanceDatabase(db => db.transaction(() => {
    initializeExpenses(db);
    const row = expenseReads(db).expenses().find(item => item.id === id);
    if (!row) throw new Error("Expense not found.");
    if (row.status === "settled" && row.evidence === proof) return row;
    if (row.status !== "reserved") throw new Error("Reserve the expense before recording payment.");
    claimExpenseEvidence(db, proof, "expense:" + id);
    const settledAt = Date.now();
    db.prepare("UPDATE operating_expenses SET status='settled',evidence=?,settledAt=? WHERE id=?").run(proof, settledAt, id);
    return { ...row, status: "settled", evidence: proof, settledAt };
  }).immediate());
}

// A full refund restores the original funding only after verified evidence is recorded.
export function reverseOperatingExpense(input: { id: string; amountCents: number; currency: "AUD" | "USD"; at: number; evidence: string; verified: boolean }) {
  if (input.verified !== true) throw new Error("Verify the full refund on the statement first.");
  const proof = hash(text(input.evidence, "refund evidence", 500)), amount = cents(input.amountCents);
  if (!Number.isSafeInteger(input.at) || input.at <= 0 || input.at > Date.now()) throw new Error("Invalid refund date.");
  return withFinanceDatabase(db => db.transaction(() => {
    initializeExpenses(db);
    const row = expenseReads(db).expenses().find(item => item.id === input.id);
    if (!row || row.status !== "settled" || row.settledAt === null) throw new Error("A settled expense is required.");
    if (row.amountCents !== amount || row.currency !== input.currency || input.at < row.settledAt) throw new Error("The refund must match the full original expense and follow its payment.");
    const prior = db.prepare<[string], { amountCents: number; currency: string; at: number; evidence: string }>(
      "SELECT * FROM operating_expense_reversals WHERE id=?").get(input.id);
    if (prior) {
      if (prior.amountCents !== amount || prior.currency !== input.currency || prior.at !== input.at || prior.evidence !== proof) throw new Error("Different refund evidence already recorded.");
      return { reversed: true };
    }
    claimExpenseEvidence(db, proof, "expense-reversal:" + input.id);
    db.prepare("INSERT INTO operating_expense_reversals VALUES (?,?,?,?,?,?)").run(input.id, amount, input.currency, row.audCents, input.at, proof);
    db.prepare(`UPDATE operating_expenses SET status='cancelled' WHERE status='requested'
      AND id IN (SELECT lastId FROM expense_renewals WHERE lastId=? OR id=?)`).run(input.id, input.id);
    db.prepare("UPDATE expense_renewals SET enabled=0 WHERE lastId=? OR id=?").run(input.id, input.id);
    return { reversed: true };
  }).immediate());
}

export function recordOwnerPayout(input: { id: string; amountCents: number; at: number; evidence: string; verified: boolean }) {
  if (input.verified !== true) throw new Error("Verify the receiving bank statement first.");
  const id = hash(text(input.id, "bank transaction identifier", 128));
  const evidence = hash(text(input.evidence, "receiving bank evidence", 500));
  const amount = cents(input.amountCents);
  if (!Number.isSafeInteger(input.at) || input.at <= 0 || input.at > Date.now()) throw new Error("Invalid receipt date.");
  return withFinanceDatabase(db => db.transaction(() => {
    initializeExpenses(db);
    if (!db.prepare("SELECT 1 FROM bank_details JOIN bank_confirmation USING(id)").get()) throw new Error("Verify the receiving bank details first.");
    const existing = db.prepare<[string], { id: string; amountCents: number; at: number; evidence: string }>("SELECT * FROM owner_payouts WHERE id=?").get(id);
    if (existing) {
      if (existing.amountCents !== amount || existing.at !== input.at || existing.evidence !== evidence) throw new Error("Payout identity has different evidence.");
      return { recorded: true };
    }
    const p = position(db, Date.now());
    if (!p.capital.reconciled || amount > Math.max(0, p.allocation.ownerCents - p.paid)) throw new Error("Payout exceeds the reconciled Owner allocation.");
    if (amount > p.capital.unrestrictedCashCents - p.paid - p.spent - p.reserved - p.allocation.reserveCents) {
      throw new Error("The payout would consume protected reserves or commitments.");
    }
    claimExpenseEvidence(db, evidence, "payout:" + id);
    db.prepare("INSERT INTO owner_payouts VALUES (?,?,?,?)").run(id, amount, input.at, evidence);
    return { recorded: true };
  }).immediate());
}

export function reverseOwnerPayout(id: string, evidence: string) {
  const key = hash(text(id, "bank transaction identifier", 128)), proof = hash(text(evidence, "reversal evidence", 500));
  return withFinanceDatabase(db => db.transaction(() => {
    initializeExpenses(db);
    if (!db.prepare("SELECT 1 FROM owner_payouts WHERE id=?").get(key)) throw new Error("Payout not found.");
    const previous = db.prepare<[string], string>("SELECT evidence FROM owner_payout_reversals WHERE id=?").pluck().get(key);
    if (previous && previous !== proof) throw new Error("Different reversal evidence already recorded.");
    claimExpenseEvidence(db, proof, "payout-reversal:" + key);
    db.prepare("INSERT OR IGNORE INTO owner_payout_reversals VALUES (?,?)").run(key, proof);
    return { reversed: true };
  }).immediate());
}

type Cadence = "monthly" | "yearly";
type Renewal = { id: string; lastId: string; nextAt: number; cadence: Cadence; enabled: number };

function nextRenewal(at: number, cadence: Cadence) {
  const date = new Date(at), day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + (cadence === "monthly" ? 1 : 12));
  const last = new Date(date.getTime());
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  date.setUTCDate(Math.min(day, last.getUTCDate()));
  return date.getTime();
}

export function approveRecurringExpense(id: string, cadence: Cadence) {
  if (cadence !== "monthly" && cadence !== "yearly") throw new Error("Choose a renewal schedule.");
  const row = operatingExpensePosition()?.expenses.find(item => item.id === id);
  if (!row || !row.dueAt || row.dueAt <= Date.now()) throw new Error("Set a future renewal date first.");
  const approved = decideOperatingExpense(id, "approved");
  if (approved.status !== "reserved") return approved;
  return withFinanceDatabase(db => db.transaction(() => {
    initializeExpenses(db);
    const prior = db.prepare<[string], Renewal>("SELECT * FROM expense_renewals WHERE id=?").get(id);
    if (prior && prior.cadence !== cadence) throw new Error("This renewal already has a different schedule.");
    db.prepare("INSERT OR IGNORE INTO expense_renewals VALUES (?,?,?,?,1)").run(id, id, row.dueAt, cadence);
    return approved;
  }).immediate());
}

export function cancelExpenseRenewal(id: string) {
  return withFinanceDatabase(db => db.transaction(() => {
    initializeExpenses(db);
    const result = db.prepare("UPDATE expense_renewals SET enabled=0 WHERE id=?").run(id);
    if (!result.changes) throw new Error("Renewal not found.");
    db.prepare(`UPDATE operating_expenses SET status='cancelled' WHERE status='requested'
      AND id IN (SELECT lastId FROM expense_renewals WHERE id=? AND lastId<>id)`).run(id);
    return { cancelled: true };
  }).immediate());
}

// A scheduled renewal can reserve previously approved terms. It never performs a payment.
export function processExpenseRenewals(now = Date.now()) {
  const schedules = readFinanceDatabase(db => {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='expense_renewals'").get()) return [];
    return db.prepare<[number], Renewal>("SELECT * FROM expense_renewals WHERE enabled=1 AND nextAt<=?").all(now);
  }) ?? [];
  for (const schedule of schedules) {
    try {
      const prior = operatingExpensePosition(now)?.expenses.find(row => row.id === schedule.lastId);
      if (!prior || prior.status !== "settled" || prior.reversedAt !== null) continue;
      const id = `renewal:${hash(schedule.id + ":" + schedule.nextAt)}`;
      const nextAt = nextRenewal(schedule.nextAt, schedule.cadence);
      requestOperatingExpense({ id, service: prior.service, purpose: prior.purpose, scope: prior.scope,
        agent: prior.agent, currency: prior.currency, amountCents: prior.amountCents, capCents: prior.capCents,
        dueAt: nextAt, alternative: prior.alternative });
      const advanced = withFinanceDatabase(db => db.transaction(() => db.prepare(
        "UPDATE expense_renewals SET lastId=?,nextAt=? WHERE id=? AND lastId=? AND enabled=1"
      ).run(id, nextAt, schedule.id, schedule.lastId).changes).immediate());
      if (advanced) {
        try { decideOperatingExpense(id, "approved"); } catch { /* Leave the request for Owner review. */ }
      } else {
        withFinanceDatabase(db => db.transaction(() => {
          if (db.prepare("SELECT 1 FROM expense_renewals WHERE id=? AND enabled=0").get(schedule.id)) {
            db.prepare("UPDATE operating_expenses SET status='cancelled' WHERE id=? AND status='requested'").run(id);
          }
        }).immediate());
      }
    } catch { /* A blocked renewal leaves other schedules unaffected. */ }
  }
}

export function cancelExpenseReservation(id: string, noPaymentInitiated: boolean) {
  if (noPaymentInitiated !== true) throw new Error("Confirm that no payment was initiated.");
  return withFinanceDatabase(db => db.transaction(() => {
    initializeExpenses(db);
    const row = expenseReads(db).expenses().find(item => item.id === id);
    if (!row) throw new Error("Expense not found.");
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='manual_expense_transfers'").get() &&
        db.prepare("SELECT 1 FROM manual_expense_transfers WHERE id=?").get(id)) throw new Error("Check the statement before releasing this reservation.");
    if (row.status === "cancelled") return { cancelled: true };
    if (row.status !== "reserved") throw new Error("Only an unspent reservation can be released.");
    db.prepare("UPDATE operating_expenses SET status='cancelled' WHERE id=?").run(id);
    return { cancelled: true };
  }).immediate());
}

export function awaitExpenseStatement(id: string) {
  return withFinanceDatabase(db => db.transaction(() => {
    initializeExpenses(db);
    const row = expenseReads(db).expenses().find(item => item.id === id);
    if (!row || row.status !== "reserved") throw new Error("A reserved expense is required.");
    db.exec("CREATE TABLE IF NOT EXISTS manual_expense_transfers (id TEXT PRIMARY KEY, at INTEGER NOT NULL)");
    db.prepare("INSERT OR IGNORE INTO manual_expense_transfers VALUES (?,?)").run(id, Date.now());
    return { awaitingStatement: true };
  }).immediate());
}
