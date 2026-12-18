import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { cents, withFinanceDatabase, readFinanceDatabase, financeOverview, monthlyAudCommitments } from "./manual-finance.js";
import { growthAccountingReads } from "./growth-accounting.js";
import { activeMandate, requireDispatch, withUsdReservation } from "./operating-mandate.js";
import { businessSalesStatus } from "./integrations/business-sales.js";
import { text } from "./finance-fields.js";
import { claimExpenseEvidence, expenseReads, initializeExpenses, payoutCalendar, type Expense } from "./operating-expenses.js";
import { checkedFinancePostings } from "./finance-history.js";
import { installPayoutStatements, payoutHash, payoutStatementState, statementEntry, type PayoutStatements } from "./owner-payout-evidence.js";
import { payoutLaunchTime } from "./launch-deadline.js";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
function position(db: Database.Database, now: number) {
  const { budget, capital } = financeOverview(db, growthAccountingReads(db)).cashCapital(undefined, now);
  const { expenses, reversals } = expenseReads(db);
  const rows = expenses();
  const payoutState = expenseReads(db).payoutState(now);
  const paid = payoutState.confirmedCents;
  const refunds = reversals().filter(row => row.at <= now);
  const spent = rows.filter(row => row.status === "settled" && !refunds.some(refund => refund.id === row.id)).reduce((sum, row) => sum + row.audCents, 0);
  const reserved = rows.filter(row => row.status === "reserved").reduce((sum, row) => sum + row.audCents, 0);
  const allocation = capital.payout;
  const payoutHistory = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='owner_payouts'").get()
    && db.prepare("SELECT 1 FROM owner_payouts LIMIT 1").get();
  const selfFunded = Boolean(payoutHistory) || rows.some(row => row.funding === "growth") || capital.growthAvailableCents > 0;
  const available = budget.configured ? Math.max(0, Math.min(capital.availableCents,
    selfFunded ? capital.growthAvailableCents : capital.unusedSeedCents)) : 0;
  return { budget, capital, rows, refunds, payouts: payoutState.payouts, payoutState, paid, spent, reserved, allocation, available, selfFunded };
}

// Owner allocation is limited by both eligible earnings and cash remaining
// after liabilities, reserves, expenses and transfers already debited.
function distributableOwnerCents(p: ReturnType<typeof position>, mandate: NonNullable<ReturnType<typeof activeMandate>>) {
  if (!p.budget.configured || !p.capital.reconciled || p.payoutState.legacyCents > 0) return 0;
  const owner = p.allocation.ownerCents - p.paid - p.payoutState.pendingCents;
  const cash = p.capital.unrestrictedCashCents - p.payoutState.outgoingCents - p.payoutState.legacyCents -
    p.spent - p.reserved - p.allocation.reserveCents - Math.max(0, mandate.terms.reserveAudCents - p.budget.reserveCents);
  return Math.max(0, Math.min(owner, cash));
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
        for (const row of p.payoutState.rows) if (row.kind === "fee" && row.at <= now) months.add(new Date(row.at).toISOString().slice(0, 7));
        monthly = [...months].sort().reverse().map(month => {
          const records = dated.filter(row => new Date(row.at).toISOString().slice(0, 7) === month);
          const receiptsCents = records.filter(row => row.type === "payment" || row.type === "reversal").reduce((n, row) => n + row.amountCents, 0);
          const expensesCents = -records.filter(row => row.type === "expense").reduce((n, row) => n + row.amountCents, 0) +
            paidExpenses.filter(row => new Date(row.settledAt!).toISOString().slice(0, 7) === month).reduce((n, row) => n + row.audCents, 0) -
            p.refunds.filter(row => new Date(row.at).toISOString().slice(0, 7) === month).reduce((n, row) => n + row.audCents, 0) +
            p.payoutState.rows.filter(row => row.kind === "fee" && new Date(row.at).toISOString().slice(0, 7) === month && row.at <= now)
              .reduce((n, row) => n + row.amountCents, 0);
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
    const mandate = activeMandate();
    const manual = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='manual_expense_transfers'").get()
      ? db.prepare<[], { id: string }>("SELECT id FROM manual_expense_transfers").all() : [];
    return { configured: p.budget.configured, reconciled: p.capital.reconciled, allocation: p.allocation,
      distributableOwnerCents: mandate ? distributableOwnerCents(p, mandate) : 0,
      calendar: payoutCalendar(payoutLaunchTime(db, now), now, p.payoutState),
      pendingPayoutCents: p.payoutState.pendingCents, restorationCents: p.payoutState.restorationCents,
      payoutFeeCents: p.payoutState.feeCents,
      payoutHistory: p.payoutState.rows.map(({ statementId, transferId, kind, amountCents, at }) => ({ statementId, transferId, kind, amountCents, at })),
      legacyPayoutCents: p.payoutState.legacyCents,
      verifiedPayoutCents: p.paid, availableCents: p.available, reservedCents: p.reserved, spentCents: p.spent,
      monthly, fundedDays, earningsCoveragePercent, renewals,
      simulatedPayouts: db.prepare("SELECT 1 FROM sqlite_schema WHERE name='simulated_owner_payouts'").get()
        ? db.prepare<[], Pick<SimulatedPayout, "id" | "amountCents" | "status" | "preparedAt" | "submittedAt">>(
          "SELECT id,amountCents,status,preparedAt,submittedAt FROM simulated_owner_payouts ORDER BY preparedAt,id"
        ).all().map(row => {
          const evidence = p.payoutState.rows.filter(entry => entry.transferId === payoutHash(row.id.trim().toUpperCase()) && entry.at <= now);
          const credit = evidence.filter(entry => entry.kind === "credit").reduce((sum, entry) => sum + entry.amountCents, 0);
          const returned = evidence.filter(entry => entry.kind === "return").reduce((sum, entry) => sum + entry.amountCents, 0);
          const status = credit ? returned === credit ? "returned" : returned ? "partially returned" : "confirmed" : row.status;
          return { ...row, status, mode: "simulation" as const };
        }) : [],
      payouts: p.payouts.map(({ amountCents, at }) => ({ amountCents, at })),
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

export function reconcileOwnerPayout(provider: PayoutStatements, source: "business" | "owner", id: string) {
  const now = Date.now(), entry = statementEntry(provider, source, id, now);
  return withFinanceDatabase((db, finance) => db.transaction(() => {
    initializeExpenses(db);
    installPayoutStatements(db);
    const bank = finance.bank();
    if (!bank || !db.prepare("SELECT 1 FROM bank_confirmation").get() ||
        hash(bank.bsb + ":" + bank.accountNumber) !== entry.destination) {
      throw new Error("The verified Owner destination does not match the saved receiving account.");
    }
    const state = payoutStatementState(db, now);
    const prior = state.rows.find(row => row.statementId === entry.statementId);
    if (prior) {
      if (Object.entries(entry).some(([key, value]) => Reflect.get(prior, key) !== value)) throw new Error("Conflicting payout statement.");
      return { recorded: true };
    }
    if (state.rows.some(row => row.destination !== entry.destination)) throw new Error("Payout destination changed.");
    if (entry.kind === "debit" && db.prepare("SELECT 1 FROM sqlite_schema WHERE name='simulated_owner_payouts'").get()) {
      const submitted = db.prepare<[], SimulatedPayout>("SELECT * FROM simulated_owner_payouts").all()
        .find(row => payoutHash(row.id.trim().toUpperCase()) === entry.transferId);
      if (submitted && (submitted.status !== "pending" || submitted.submittedAt === null ||
          entry.at < submitted.submittedAt || entry.amountCents !== submitted.amountCents ||
          entry.destination !== submitted.destination)) {
        throw new Error("Statement does not match a submitted payout.");
      }
    }
    const bankIds = db.prepare<[], string>("SELECT statementId FROM bank_receipts UNION ALL SELECT statementId FROM bank_card_adjustments").pluck().all();
    if (bankIds.some(id => payoutHash(id.trim().toUpperCase()) === entry.statementId)) {
      throw new Error("Bank statement already assigned to a customer payment.");
    }
    if (entry.kind === "debit") {
      const p = position(db, now);
      if (!p.capital.reconciled || entry.at < payoutLaunchTime(db, now) ||
          entry.at < (p.capital.review?.reconciledAt ?? Infinity) ||
          entry.amountCents > p.allocation.ownerCents - p.paid - p.payoutState.pendingCents ||
          entry.amountCents > p.capital.unrestrictedCashCents - p.payoutState.outgoingCents -
            p.payoutState.legacyCents - p.spent - p.reserved - p.allocation.reserveCents) {
        throw new Error("Cannot establish a payout from reconciled earnings and protected cash.");
      }
    }
    const proof = "statement:" + entry.statementId;
    claimExpenseEvidence(db, proof, "payout-statement:" + entry.statementId);
    db.prepare("INSERT INTO owner_payout_statements VALUES (@statementId,@transferId,@destination,@kind,@amountCents,@at)").run(entry);
    payoutStatementState(db, now);
    return { recorded: true };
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

// This adapter describes a simulated bank only. It cannot submit a real transfer.
export type SimulatedPayoutBank = {
  mode: "simulation"; verifiedDestination: string | null;
  perTransferLimitCents: number; dailyRemainingCents: number; availableCents: number;
};
type SimulatedPayout = {
  id: string; amountCents: number; destination: string; mandateRevision: number;
  status: "prepared" | "pending"; preparedAt: number; submittedAt: number | null;
};
function installSimulatedPayouts(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS simulated_owner_payouts (
    id TEXT PRIMARY KEY, amountCents INTEGER NOT NULL CHECK(amountCents>0),
    destination TEXT NOT NULL, mandateRevision INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('prepared','pending')),
    preparedAt INTEGER NOT NULL, submittedAt INTEGER
  )`);
}

function validateSimulatedPayout(db: Database.Database, finance: Pick<ReturnType<typeof financeOverview>, "bank">, bank: SimulatedPayoutBank,
  amount: number, excludeId?: string) {
  const mandate = activeMandate();
  if (!mandate) throw new Error("A current operating mandate is required.");
  const destination = finance.bank();
  const confirmedAt = db.prepare<[], number>("SELECT confirmedAt FROM bank_confirmation WHERE id=1").pluck().get();
  if (bank.mode !== "simulation" || !destination || !bank.verifiedDestination ||
      !confirmedAt || confirmedAt > Date.now() || Date.now() - confirmedAt > 90 * 86_400_000 ||
      bank.verifiedDestination !== destination.bsb + ":" + destination.accountNumber) {
    throw new Error("The verified Owner destination does not match the saved receiving account.");
  }
  if (![bank.perTransferLimitCents, bank.dailyRemainingCents, bank.availableCents].every(
    value => Number.isSafeInteger(value) && value >= 0)) throw new Error("Unverified bank limits.");
  const now = Date.now(), p = position(db, now);
  if (!p.budget.configured || !p.capital.reconciled) throw new Error("Reconciled earnings are required.");
  const other = db.prepare<[string], SimulatedPayout>(
    "SELECT * FROM simulated_owner_payouts WHERE id<>?"
  ).all(excludeId ?? "");
  const debited = new Set(p.payoutState.rows.filter(row => row.kind === "debit").map(row => row.transferId));
  const held = other.filter(row => !debited.has(payoutHash(row.id.trim().toUpperCase())))
    .reduce((sum, row) => sum + row.amountCents, 0);
  const day = new Date(now).toISOString().slice(0, 10);
  const submittedToday = other.filter(row => row.submittedAt !== null && new Date(row.submittedAt).toISOString().slice(0, 10) === day)
    .reduce((sum, row) => sum + row.amountCents, 0);
  if (amount > distributableOwnerCents(p, mandate) - held || amount > bank.availableCents - held) {
    throw new Error("Insufficient eligible earnings or protected cash.");
  }
  if (amount > bank.perTransferLimitCents || amount > bank.dailyRemainingCents - submittedToday) {
    throw new Error("The payout exceeds the simulated bank limits.");
  }
  return { destination: hash(bank.verifiedDestination), mandateRevision: mandate.revision };
}

export function prepareOwnerPayout(input: { id: string; amountCents: number; confirm: boolean }, bank: SimulatedPayoutBank) {
  if (input.confirm !== true) throw new Error("Explicit payout authority is required.");
  const id = text(input.id, "payout identity", 128), amount = cents(input.amountCents);
  return withFinanceDatabase((db, finance) => db.transaction(() => {
    initializeExpenses(db);
    installSimulatedPayouts(db);
    const prior = db.prepare<[string], SimulatedPayout>("SELECT * FROM simulated_owner_payouts WHERE id=?").get(id);
    if (prior) {
      if (prior.amountCents !== amount || prior.destination !== hash(bank.verifiedDestination ?? "")) {
        throw new Error("Payout identity already has different terms.");
      }
      return { id, amountCents: amount, status: prior.status, mode: "simulation" as const };
    }
    if (db.prepare<[], { id: string }>("SELECT id FROM simulated_owner_payouts").all()
      .some(row => payoutHash(row.id.trim().toUpperCase()) === payoutHash(id.trim().toUpperCase()))) {
      throw new Error("Payout identity already exists.");
    }
    if (payoutStatementState(db, Date.now()).rows.some(row => row.transferId === payoutHash(id.trim().toUpperCase()))) {
      throw new Error("Payout identity already has statement evidence.");
    }
    const authority = validateSimulatedPayout(db, finance, bank, amount);
    db.prepare(`INSERT INTO simulated_owner_payouts VALUES (@id,@amountCents,@destination,@mandateRevision,'prepared',@preparedAt,NULL)`)
      .run({ id, amountCents: amount, ...authority, preparedAt: Date.now() });
    return { id, amountCents: amount, status: "prepared" as const, mode: "simulation" as const };
  }).immediate());
}

export function submitSimulatedOwnerPayout(id: string, bank: SimulatedPayoutBank) {
  return withFinanceDatabase((db, finance) => db.transaction(() => {
    installSimulatedPayouts(db);
    const row = db.prepare<[string], SimulatedPayout>("SELECT * FROM simulated_owner_payouts WHERE id=?").get(id);
    if (!row) throw new Error("Prepared payout not found.");
    if (row.status === "pending") return { id, amountCents: row.amountCents, status: "pending" as const, mode: "simulation" as const };
    const authority = validateSimulatedPayout(db, finance, bank, row.amountCents, id);
    if (row.destination !== authority.destination || row.mandateRevision !== authority.mandateRevision) {
      throw new Error("Payout authority or destination changed. Prepare a new payout.");
    }
    db.prepare("UPDATE simulated_owner_payouts SET status='pending',submittedAt=? WHERE id=?").run(Date.now(), id);
    return { id, amountCents: row.amountCents, status: "pending" as const, mode: "simulation" as const };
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
