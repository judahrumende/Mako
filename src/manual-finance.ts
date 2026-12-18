import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { fleetDirectory } from "./fleet-paths.js";
import { requireDispatch, type MandateTerms } from "./operating-mandate.js";
import { growthAccounting, growthAccountingReads } from "./growth-accounting.js";
import { growthCostFingerprint, readGrowthCostSources } from "./growth-cost-sources.js";
import { cardSettlement, cardSettlementReads, type CardAdjustment, type CardAllocation, type CardRoute } from "./card-settlement.js";
import { activePayments, exactPayment } from "./payment-evidence.js";
import { financeReadSchema } from "./finance-read-schema.js";
import { text } from "./finance-fields.js";
import { tradingIdentityStore } from "./trading-identity.js";
import { assertBankDebitUnused, bankReconciliation } from "./bank-reconciliation.js";
import { assertPayoutStatementUnused } from "./owner-payout-evidence.js";
import { initializeRefunds, refundResolution, type RefundAuthority } from "./refund-resolution.js";

const maxCents = 100_000_000;

export function cents(value: unknown, minimum = 1): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum || value > maxCents) {
    throw new Error("Enter a valid amount in AUD cents.");
  }
  return value;
}

export function audCents(value: unknown, minimum = 1): number {
  if (typeof value !== "string" || !/^\d{1,7}(\.\d{1,2})?$/.test(value)) {
    throw new Error("Enter an AUD amount with at most two decimal places.");
  }
  const [whole, fraction = ""] = value.split(".");
  return cents(Number(whole) * 100 + Number(fraction.padEnd(2, "0")), minimum);
}

export type Purchase = {
  id: string;
  agent: string;
  merchant: string;
  checkout: string;
  reason: string;
  amountCents: number;
  expectedRevenueCents: number;
  actualCents: number | null;
  status: "pending" | "approved" | "paid" | "declined";
  createdAt: number;
};

export type BankDetails = { name: string; bsb: string; accountNumber: string };
export type BusinessIdentity = { name: string; tradingName: string | null; abn: string; contact: string; gst: "not-registered" | "registered-taxable" };
type Budget = { seedCents: number; reserveCents: number; reinvestPercent: number; minimumReturnPercent: number };
type Receipt = { reference: string; agent: string; statementId: string; amountCents: number; receivedAt: number; confirmedAt: number };

export function monthlyAudCommitments(db: Database.Database, now = Date.now()) {
  const month = new Date(now);
  month.setUTCDate(1);
  month.setUTCHours(0, 0, 0, 0);
  const grossExpenses = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='operating_expenses'").get()
    ? db.prepare<[number], number>("SELECT COALESCE(SUM(audCents),0) FROM operating_expenses WHERE status='reserved' OR (status='settled' AND settledAt >= ?)").pluck().get(month.getTime()) ?? 0 : 0;
  const refunds = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='operating_expense_reversals'").get()
    ? db.prepare<[number], number>("SELECT COALESCE(SUM(audCents),0) FROM operating_expense_reversals WHERE at >= ?").pluck().get(month.getTime()) ?? 0 : 0;
  const expenses = Math.max(0, grossExpenses - refunds);
  const total = db.prepare<{ start: number }, { cents: number }>(`
    SELECT COALESCE(SUM(cents), 0) AS cents FROM (
      SELECT CASE WHEN status='approved' THEN amountCents ELSE COALESCE(actualCents, amountCents) END AS cents
      FROM purchase_requests LEFT JOIN purchase_payments USING(id)
      WHERE status='approved' OR (status='paid' AND (at IS NULL OR at >= @start))
      UNION ALL
      SELECT CASE WHEN closedAt IS NULL THEN MAX(amountCents, actualCents) ELSE actualCents END
      FROM growth_worker_commitments WHERE closedAt IS NULL OR closedAt >= @start
    )
  `).get({ start: month.getTime() });
  if (!total || !Number.isSafeInteger(total.cents) || total.cents < 0) throw new Error("Cannot verify monthly commitments.");
  return total.cents + expenses;
}

export function withFinance<T>(action: (finance: ReturnType<typeof financeStore>) => T): T {
  return withFinanceDatabase((_db, finance) => action(finance));
}

function financeFile() { return path.join(fleetDirectory(), "manual-finance.db"); }

function checkFinanceFile(file: string, flags: number) {
  const fd = fs.openSync(file, flags | fs.constants.O_NOFOLLOW | fs.constants.O_RDONLY, 0o600);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("Use a dedicated finance database file.");
  } finally {
    fs.closeSync(fd);
  }
}

export function readFinanceDatabase<T>(action: (db: Database.Database) => T): T | undefined {
  const file = financeFile();
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) return undefined;
  checkFinanceFile(file, 0);
  const db = new Database(file, { readonly: true, fileMustExist: true, timeout: 100 });
  try {
    return db.transaction(() => action(db))();
  } finally {
    db.close();
  }
}

export function withFinanceDatabase<T>(action: (db: Database.Database, finance: ReturnType<typeof financeStore>) => T): T {
  const root = fleetDirectory();
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const file = financeFile();
  checkFinanceFile(file, fs.constants.O_CREAT);
  const db = new Database(file);
  try {
    return action(db, financeStore(db, checkRevenueExpansion, true));
  } finally {
    db.close();
  }
}

function financePaymentReads(db: Database.Database, sql = (query: string) => query) {
  const cards = cardSettlementReads(db, sql);
  const reversed = (agent: string) => new Set(db.prepare<[string], { reference: string }>(sql(`
    SELECT bank_reversals.reference FROM bank_reversals JOIN bank_receipts USING (reference)
    WHERE agent = ?`)).all(agent).map(row => row.reference));
  return {
    cardRoute: cards.route,
    cardRoutes: cards.routes,
    orderPayments: (agent: string, now = Date.now()) => activePayments(db, now, { agent }, sql),
    exactPayment: (terms: Parameters<typeof exactPayment>[1], now = Date.now()) =>
      exactPayment(activePayments(db, now, terms, sql), terms),
    orderReversals: (agent: string, now = Date.now()) => new Set([...reversed(agent), ...cards.reversed(agent, now).map(row => row.reference),
      ...db.prepare<[string], string>(sql("SELECT DISTINCT reference FROM refund_claims WHERE agent=? AND state='confirmed'")).pluck().all(agent)]),
    cardRefundEntries: (agent: string, now = Date.now()) => cards.refundEntries(agent, now),
    reversed,
  };
}

export function readFinancePayments<T>(action: (finance: ReturnType<typeof financePaymentReads>) => T) {
  return readFinanceDatabase(db => {
    const schema = financeReadSchema(db);
    if (!schema.paymentEvidenceAvailable) return undefined;
    return action(financePaymentReads(db, schema.sql));
  });
}

function baseBudget(db?: Database.Database, sql = (query: string) => query, receiptsAvailable = true) {
  const saved = db?.prepare<[], Budget>(sql("SELECT seedCents, reserveCents, reinvestPercent, minimumReturnPercent FROM purchase_budget")).get();
  const policy = saved ?? { seedCents: 0, reserveCents: 1_000, reinvestPercent: 25, minimumReturnPercent: 200 };
  const paid = receiptsAvailable ? db?.prepare<[], { revenue: number }>(sql(`SELECT COALESCE(SUM(amountCents), 0) AS revenue FROM bank_receipts
    WHERE reference NOT IN (SELECT reference FROM bank_reversals)`)).get() : undefined;
  const spent = db?.prepare<[], { committed: number; paid: number }>(sql(`SELECT
    COALESCE(SUM(CASE WHEN status = 'approved' THEN amountCents ELSE actualCents END), 0) AS committed,
    COALESCE(SUM(actualCents), 0) AS paid FROM purchase_requests`)).get();
  const cardDebitsCents = db?.prepare<[], { cents: number }>(sql("SELECT COALESCE(SUM(refundCents+feeCents),0) AS cents FROM bank_card_adjustments WHERE batchReference IS NULL")).get()?.cents ?? 0;
  const bankRefundsCents = db?.prepare<[], number>(sql("SELECT COALESCE(SUM(amountCents),0) FROM bank_refunds")).pluck().get() ?? 0;
  const revenueCents = (paid?.revenue ?? 0) - cardDebitsCents - bankRefundsCents;
  const committedCents = spent?.committed ?? 0;
  return {
    ...policy, configured: Boolean(saved), revenueCents, cardDebitsCents, committedCents, spentCents: spent?.paid ?? 0,
    reserveShortfallCents: Math.max(0, policy.reserveCents + committedCents - policy.seedCents - revenueCents),
    availableCents: Math.max(0, Math.min(
      policy.seedCents + revenueCents - policy.reserveCents,
      policy.seedCents + Math.floor(revenueCents * policy.reinvestPercent / 100),
    ) - committedCents),
  };
}

function financeRecords(db: Database.Database, sql = (query: string) => query, receiptsAvailable = true) {
  function receiptQuery(query: string) {
    if (!receiptsAvailable) throw new Error("Payment records are incomplete.");
    return sql(query);
  }
  return {
    purchases: () => db.prepare<[], Purchase>(sql("SELECT * FROM purchase_requests ORDER BY createdAt DESC, id")).all(),
    receipts: (agent: string) => db.prepare<[string], Receipt>(receiptQuery(`SELECT * FROM bank_receipts WHERE agent = ?
      AND reference NOT IN (SELECT reference FROM bank_reversals) ORDER BY receivedAt`)).all(agent),
    receiptTrend: (startDay: number, endDay: number) => db.prepare<[{ startDay: number; endDay: number }], {
      day: number; cents: number; count: number;
    }>(receiptQuery(`
      SELECT receivedAt / 86400000 AS day, SUM(amountCents) AS cents, COUNT(*) AS count
      FROM bank_receipts
      WHERE receivedAt >= @startDay * 86400000 AND receivedAt < @endDay * 86400000
        AND reference NOT IN (SELECT reference FROM bank_reversals)
      GROUP BY day
      ORDER BY day
    `)).all({ startDay, endDay }),
    calendar: (start: number, end: number) => db.prepare<[{ start: number; end: number }], {
      date: number; amountCents: number; agent: string; kind: "deposit" | "purchase";
    }>(receiptQuery(`
      SELECT receivedAt AS date, amountCents, agent, 'deposit' AS kind FROM bank_receipts
        WHERE receivedAt >= @start AND receivedAt < @end
          AND reference NOT IN (SELECT reference FROM bank_reversals)
      UNION ALL
      SELECT createdAt AS date, amountCents, agent, 'purchase' AS kind FROM purchase_requests
        WHERE createdAt >= @start AND createdAt < @end
      ORDER BY date, agent, kind
      LIMIT 301
    `)).all({ start, end }),
  };
}

export function readFinanceRecords<T>(action: (records: ReturnType<typeof financeRecords>) => T, read = readFinanceDatabase) {
  return read(db => {
    const schema = financeReadSchema(db);
    return action(financeRecords(db, schema.sql, schema.paymentEvidenceAvailable));
  });
}

export function financeOverview(db: Database.Database, growth: Pick<ReturnType<typeof growthAccountingReads>, "capital">, sql = (query: string) => query) {
  return {
    baseBudget: () => baseBudget(db, sql),
    cashCapital(source = readGrowthCostSources(), now = Date.now()) {
      const base = baseBudget(db, sql);
      const capital = growth.capital(base, growthCostFingerprint(source), now, source);
      return { budget: { ...base, availableCents: capital.availableCents, reserveShortfallCents: capital.reserveShortfallCents }, capital };
    },
    bank: () => db.prepare<[], BankDetails>(sql("SELECT name, bsb, accountNumber FROM bank_details")).get(),
    legacyIdentity: () => db.prepare<[], BusinessIdentity>(sql("SELECT name,NULL AS tradingName,abn,contact,gst FROM business_identity")).get(),
  };
}

export function readOperatingFunds(terms: MandateTerms | undefined, now: number) {
  return readFinanceDatabase(db => {
    const schema = financeReadSchema(db);
    if (!schema.paymentEvidenceAvailable) throw new Error("Incomplete finance records.");
    const growth = growthAccountingReads(db, schema.sql, schema.paymentEvidenceAvailable);
    const { budget, capital } = financeOverview(db, growth, schema.sql).cashCapital(undefined, now);
    const protectedAudCents = Math.max(terms?.reserveAudCents ?? 0, budget.reserveCents);
    const remainingAudCents = terms ? Math.max(0, terms.monthlyAudCents - monthlyAudCommitments(db, now)) : null;
    const cash = Math.max(0, capital.unrestrictedCashCents + budget.reserveCents - protectedAudCents);
    const availableAudCents = Math.min(budget.availableCents, cash, remainingAudCents ?? Infinity);
    return { configured: budget.configured, protectedAudCents, remainingAudCents, availableAudCents };
  }) ?? {
    configured: false, availableAudCents: 0, remainingAudCents: terms?.monthlyAudCents ?? null,
    protectedAudCents: Math.max(terms?.reserveAudCents ?? 0, baseBudget().reserveCents),
  };
}

export function readFinanceOverview(agent: string | null) {
  return readFinanceDatabase(db => {
    const schema = financeReadSchema(db);
    const finance = financeOverview(db, growthAccountingReads(db, schema.sql, schema.paymentEvidenceAvailable), schema.sql);
    const budget = schema.paymentEvidenceAvailable ? finance.cashCapital().budget : {
      ...baseBudget(db, schema.sql, false), revenueCents: null, availableCents: 0, reserveShortfallCents: null,
    };
    return {
      bank: finance.bank() ?? null,
      budget,
      purchases: financeRecords(db, schema.sql).purchases().filter(request => agent === null || request.agent === agent),
    };
  }) ?? { bank: null, budget: baseBudget(), purchases: [] };
}

function initializeCapitalHistory(db: Database.Database) {
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='capital_changes'").get()) return;
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS capital_changes (
      id INTEGER PRIMARY KEY, at INTEGER NOT NULL, amountCents INTEGER NOT NULL, priorCosts INTEGER NOT NULL DEFAULT 0
    )`);
    const { sql } = financeReadSchema(db);
    db.prepare(sql(`INSERT INTO capital_changes(at,amountCents,priorCosts)
      SELECT ?,seedCents,
        (SELECT COALESCE(SUM(actualCents),0) FROM purchase_requests WHERE status='paid') +
        (SELECT COALESCE(SUM(actualCents),0) FROM growth_worker_commitments)
      FROM purchase_budget WHERE NOT EXISTS (SELECT 1 FROM capital_changes)`)).run(Date.now());
  }).immediate();
}

export function upgradeFinanceHistory() {
  const file = financeFile();
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) return;
  checkFinanceFile(file, 0);
  const db = new Database(file, { fileMustExist: true, timeout: 100 });
  try {
    // A bank-only store has no configured capital to record.
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='purchase_budget'").get()) {
      initializeCapitalHistory(db);
    }
  } finally { db.close(); }
}

export function financeStore(db: Database.Database, beforeApproval?: () => void, cashFirst = false) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS bank_details (id INTEGER PRIMARY KEY CHECK (id = 1), name TEXT NOT NULL,
      bsb TEXT NOT NULL, accountNumber TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS bank_confirmation (id INTEGER PRIMARY KEY CHECK (id = 1), confirmedAt INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS bank_changed AFTER UPDATE ON bank_details BEGIN DELETE FROM bank_confirmation; END;
    CREATE TRIGGER IF NOT EXISTS bank_replaced AFTER INSERT ON bank_details BEGIN DELETE FROM bank_confirmation; END;
    CREATE TABLE IF NOT EXISTS business_identity (id INTEGER PRIMARY KEY CHECK(id=1), name TEXT NOT NULL,
      abn TEXT NOT NULL, contact TEXT NOT NULL, gst TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS purchase_budget (id INTEGER PRIMARY KEY CHECK (id = 1), seedCents INTEGER NOT NULL,
      reserveCents INTEGER NOT NULL, reinvestPercent INTEGER NOT NULL, minimumReturnPercent INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS purchase_payments (id TEXT PRIMARY KEY, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS bank_receipts (reference TEXT PRIMARY KEY, agent TEXT NOT NULL,
      statementId TEXT UNIQUE NOT NULL, amountCents INTEGER NOT NULL, receivedAt INTEGER NOT NULL, confirmedAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS bank_reversals (reference TEXT PRIMARY KEY REFERENCES bank_receipts(reference),
      reason TEXT NOT NULL, reversedAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS purchase_requests (id TEXT PRIMARY KEY, agent TEXT NOT NULL, merchant TEXT NOT NULL,
      checkout TEXT NOT NULL, reason TEXT NOT NULL, amountCents INTEGER NOT NULL, expectedRevenueCents INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'paid', 'declined')), createdAt INTEGER NOT NULL,
      actualCents INTEGER, CHECK ((status = 'paid') = (actualCents IS NOT NULL)));
  `);
  initializeRefunds(db);
  const receipt = db.prepare<[string], Receipt>("SELECT * FROM bank_receipts WHERE reference = ?");
  const cards = cardSettlement(db);
  const purchase = db.prepare<[string], Purchase>("SELECT * FROM purchase_requests WHERE id = ?");
  const growth = growthAccounting(db);
  initializeCapitalHistory(db);
  const { baseBudget, bank, legacyIdentity, cashCapital } = financeOverview(db, growth);
  const identity = tradingIdentityStore(db, legacyIdentity);

  function budget() {
    return cashFirst ? cashCapital().budget : baseBudget();
  }

  const finance = {
    bank, ...identity,
    saveBank(input: Record<string, unknown>) {
      const name = text(input.name, "account name", 120);
      const bsb = text(input.bsb, "BSB", 7).replace(/-/g, "");
      const accountNumber = text(input.accountNumber, "account number", 10);
      if (!/^\d{6}$/.test(bsb) || !/^\d{5,10}$/.test(accountNumber)) throw new Error("Enter a six-digit BSB and a valid account number.");
      db.transaction(() => {
        db.prepare("INSERT OR REPLACE INTO bank_details VALUES (1, ?, ?, ?)").run(name, bsb, accountNumber);
        db.prepare("INSERT INTO bank_confirmation VALUES (1, ?)").run(Date.now());
      })();
    },
    budget, cashCapital,
    refunds: (authority: RefundAuthority) => refundResolution(db, authority,
      () => {
        const { capital } = cashCapital();
        if (!capital.reconciled || capital.reserveShortfallCents) return 0;
        return capital.unrestrictedCashCents;
      },
      input => finance.recordCardAdjustment(input),
      agent => requireDispatch(agent)),
    ...financePaymentReads(db),
    bindCardRoute: db.transaction((route: CardRoute) => cards.bind(route)).immediate,
    releaseFailedCardRoute: db.transaction((reference: string, merchantReference: string) => cards.releaseFailed(reference, merchantReference)).immediate,
    markCardPayment: (merchantReference: string, active: boolean) => cards.mark(merchantReference, active),
    settleCardBatch: db.transaction((input: { batchId: string; statementId: string; amountCents: number; receivedAt: number; rows: CardAllocation[];
      adjustments?: Omit<CardAdjustment, "batchReference" | "receivedAt">[] }): string => {
      const reference = cards.batchReference(text(input.batchId, "merchant settlement batch ID", 128));
      finance.confirm({ reference, agent: "chief-of-staff", statementId: input.statementId, amountCents: input.amountCents, receivedAt: input.receivedAt });
      cards.saveBatchIdentity(reference, text(input.batchId, "merchant settlement batch ID", 128));
      for (const adjustment of input.adjustments ?? []) {
        assertPayoutStatementUnused(db, adjustment.statementId);
        assertBankDebitUnused(db, adjustment.statementId);
        const refundCents = cents(adjustment.refundCents, 0), feeCents = cents(adjustment.feeCents, 0);
        if (!refundCents && !feeCents) throw new Error("Enter an actual merchant adjustment.");
        cards.adjust({ ...adjustment, refundCents, feeCents, statementId: text(adjustment.statementId, "merchant adjustment ID", 128).toUpperCase(),
          receivedAt: input.receivedAt, batchReference: reference, evidence: text(adjustment.evidence, "settlement evidence", 500) });
      }
      cards.allocate(reference, input.rows, input.adjustments?.length ?? 0);
      return reference;
    }).immediate,
    recordCardAdjustment: db.transaction((input: { reference: string; statementId: string; refundCents: number; feeCents: number; receivedAt: number; evidence: string }) => {
      assertPayoutStatementUnused(db, input.statementId);
      assertBankDebitUnused(db, input.statementId);
      const refundCents = cents(input.refundCents, 0), feeCents = cents(input.feeCents, 0);
      if (!refundCents && !feeCents) throw new Error("Enter an actual merchant debit.");
      if (!Number.isSafeInteger(input.receivedAt) || input.receivedAt <= 0 || input.receivedAt > Date.now()) throw new Error("Enter the actual bank debit date.");
      cards.adjust({ ...input, refundCents, feeCents, statementId: text(input.statementId, "bank statement ID", 128).toUpperCase(),
        evidence: text(input.evidence, "actual adjustment evidence", 500), batchReference: null });
    }).immediate,
    cardAllocations: cards.allocations,
    cardAdjustmentHistory: () => db.prepare<[], CardAdjustment>(
      "SELECT * FROM bank_card_adjustments ORDER BY receivedAt").all(),
    cardFeeHistory: () => db.prepare<[], { reference: string; feeCents: number }>(`
      SELECT reference,SUM(feeCents) AS feeCents FROM (
        SELECT reference,feeCents FROM bank_card_allocations UNION ALL
        SELECT reference,feeCents FROM bank_card_adjustments
      ) GROUP BY reference`).all(),
    saveBudget: db.transaction((input: Record<string, unknown>) => {
      const seed = cents(input.seedCents, 0);
      const reserve = cents(input.reserveCents);
      const reinvest = cents(input.reinvestPercent, 0);
      const minimumReturn = cents(input.minimumReturnPercent);
      if (reinvest > 100 || minimumReturn <= 100 || minimumReturn > 10_000) throw new Error("Set reinvestment to 0–100% and estimated return above 100%.");
      const previous = baseBudget();
      const { revenueCents, committedCents } = previous;
      if (committedCents && (committedCents > seed + revenueCents - reserve ||
          committedCents > seed + Math.floor(revenueCents * reinvest / 100))) {
        throw new Error("This budget would leave existing purchases unfunded.");
      }
      if (cashFirst) {
        const costs = readGrowthCostSources();
        const source = growthCostFingerprint(costs);
        const now = Date.now();
        const current = growth.capital(previous, source, now, costs);
        const proposed = growth.capital({ ...previous, seedCents: seed, reserveCents: reserve, reinvestPercent: reinvest }, source, now, costs);
        const outstandingWorker = current.workers.some(worker => worker.closedAt === null && worker.actualCents < worker.amountCents);
        if ((outstandingWorker || committedCents > previous.spentCents || (current.review?.otherCommitmentsCents ?? 0) > 0) &&
            proposed.reserveShortfallCents > current.reserveShortfallCents) {
          throw new Error("This budget would leave existing growth commitments or the protected reserve unfunded.");
        }
      }
      const delta = seed - previous.seedCents;
      if (!previous.configured || delta) {
        db.prepare("INSERT INTO capital_changes(at,amountCents) VALUES (?,?)").run(Date.now(), delta);
      }
      db.prepare("INSERT OR REPLACE INTO purchase_budget VALUES (1, ?, ?, ?, ?)").run(seed, reserve, reinvest, minimumReturn);
    }).immediate,
    ...financeRecords(db),
    reverse: db.transaction((reference: string, agent: string, reason: unknown) => {
      if (cards.route(reference)) throw new Error("Review the card reversal through the merchant settlement records.");
      if (reference.startsWith("CARD-")) throw new Error("Record the actual merchant adjustment instead of reversing a batch.");
      if (receipt.get(reference)?.agent !== agent) throw new Error("The invoice has no confirmed deposit.");
      if (db.prepare("SELECT 1 FROM bank_refunds WHERE reference=? UNION ALL SELECT 1 FROM refund_claims WHERE reference=? AND state<>'released' UNION ALL SELECT 1 FROM refund_disputes WHERE reference=? AND resolution IS NULL").get(reference, reference, reference)) {
        throw new Error("Resolve the existing refund or hold before reversing this payment.");
      }
      const note = text(reason, "reversal reason", 500);
      db.prepare("INSERT INTO bank_reversals VALUES (?, ?, ?) ON CONFLICT(reference) DO NOTHING").run(reference, note, Date.now());
    }).immediate,
    confirm: db.transaction((input: Omit<Receipt, "confirmedAt">) => {
      if (cards.route(input.reference)) throw new Error("This invoice uses card checkout. Record its actual merchant bank settlement instead.");
      const statementId = text(input.statementId, "bank transaction identifier", 128).toUpperCase();
      assertBankDebitUnused(db, statementId);
      assertPayoutStatementUnused(db, statementId);
      cents(input.amountCents);
      const now = Date.now();
      if (!Number.isSafeInteger(input.receivedAt) || input.receivedAt <= 0 || input.receivedAt > now) {
        throw new Error("Enter the date the payment arrived in Westpac.");
      }
      const existing = receipt.get(input.reference);
      if (existing) {
        if (db.prepare("SELECT 1 FROM bank_reversals WHERE reference = ?").get(input.reference)) {
          throw new Error("This payment has been reversed. Issue a new invoice if needed.");
        }
        if (existing.statementId !== statementId || existing.receivedAt !== input.receivedAt || existing.amountCents !== input.amountCents) {
          throw new Error("This invoice already has a different confirmed payment.");
        }
        return existing;
      }
      if (db.prepare("SELECT 1 FROM bank_receipts WHERE statementId = ?").get(statementId)) {
        throw new Error("That bank transaction is already assigned to an invoice.");
      }
      if (db.prepare("SELECT 1 FROM bank_refunds WHERE statementId=?").get(statementId)) throw new Error("That bank transaction is already assigned to a refund.");
      if (db.prepare("SELECT 1 FROM bank_card_adjustments WHERE statementId=?").get(statementId)) throw new Error("That bank transaction is already assigned to a card adjustment.");
      const row = { ...input, statementId, confirmedAt: now };
      db.prepare("INSERT INTO bank_receipts VALUES (@reference, @agent, @statementId, @amountCents, @receivedAt, @confirmedAt)").run(row);
      return row;
    }).immediate,
    propose: db.transaction((input: Pick<Purchase, "id" | "agent"> & Record<string, unknown>) => {
      const merchant = text(input.merchant, "merchant", 120);
      let checkout: URL;
      try {
        checkout = new URL(text(input.checkout, "checkout URL", 2_000));
        if (checkout.protocol !== "https:" || checkout.username || checkout.password) throw new Error();
      } catch {
        throw new Error("Enter an HTTPS checkout link without credentials.");
      }
      const reason = text(input.reason, "purchase reason", 500);
      const amountCents = cents(input.amountCents);
      const expectedRevenueCents = cents(input.expectedRevenueCents, 0);
      const existing = purchase.get(input.id);
      if (existing) {
        if (existing.merchant !== merchant || existing.checkout !== checkout.href || existing.reason !== reason ||
            existing.amountCents !== amountCents || existing.expectedRevenueCents !== expectedRevenueCents) {
          throw new Error("This job already has a different purchase request.");
        }
        return existing;
      }
      const row = { id: input.id, agent: input.agent, merchant, checkout: checkout.href, reason,
        amountCents, expectedRevenueCents, status: "pending" as const, createdAt: Date.now(), actualCents: null };
      db.prepare(`INSERT INTO purchase_requests VALUES (@id, @agent, @merchant, @checkout, @reason,
        @amountCents, @expectedRevenueCents, @status, @createdAt, @actualCents)`).run(row);
      return row;
    }).immediate,
    decide: db.transaction((id: string, status: "approved" | "paid" | "declined", actualCents?: unknown) => {
      const row = purchase.get(id);
      if (!row) throw new Error("Purchase request not found.");
      const actual = status === "paid" ? cents(actualCents) : null;
      if (row.status === status) {
        if (row.actualCents !== actual) throw new Error("This purchase already has a different recorded amount.");
        return row;
      }
      if (row.status === "paid" || row.status === "declined" ||
          (status === "approved" && row.status !== "pending") || (status === "paid" && row.status !== "approved")) {
        throw new Error("This purchase cannot move to that state.");
      }
      if (status === "approved") {
        beforeApproval?.();
        const cash = cashFirst ? cashCapital() : undefined;
        const policy = cash?.budget ?? baseBudget();
        const available = cash?.capital.unrestrictedCashCents ?? policy.availableCents;
        requireDispatch(row.agent, { monthlyAudCents: monthlyAudCommitments(db) + row.amountCents,
          remainingCashCents: policy.reserveCents + available - row.amountCents });
        if (row.amountCents > policy.availableCents) throw new Error("This purchase would exceed the available budget.");
        if (row.expectedRevenueCents * 100 < row.amountCents * policy.minimumReturnPercent) {
          throw new Error("The estimated return is below the budget minimum.");
        }
      }
      db.prepare("UPDATE purchase_requests SET status = ?, actualCents = ? WHERE id = ?").run(status, actual, id);
      if (status === "paid") db.prepare("INSERT INTO purchase_payments VALUES (?,?)").run(id, Date.now());
      return { ...row, status, actualCents: actual };
    }).immediate,
  };
  return { ...finance, reconcileBankStatement: bankReconciliation(db, finance) };
}
import { checkRevenueExpansion } from "./strict-revenue.js";
