import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { fleetDirectory } from "./fleet-paths.js";

const day = 86_400_000;
export const payoutMilestones = [
  { days: 7, cents: 100_000 }, { days: 30, cents: 1_000_000 },
  { days: 180, cents: 10_000_000 }, { days: 365, cents: 100_000_000 },
] as const;

export function payoutAllocation(input: {
  startedAt: number; now: number; eligibleCents: number; verifiedPayoutCents: number;
  growthPercent: number; growthSpentCents?: number;
}) {
  const { startedAt, now, verifiedPayoutCents } = input;
  const milestone = payoutMilestones.find(row => now <= startedAt + row.days * day) ?? payoutMilestones[3];
  const minimumCents = milestone.cents;
  const eligible = Math.max(0, Math.floor(input.eligibleCents));
  const outstandingCents = Math.max(0, minimumCents - verifiedPayoutCents);
  const minimumAllocation = Math.min(eligible, minimumCents);
  const surplus = Math.max(0, eligible - minimumCents);
  const growthCents = Math.floor(surplus * Math.max(0, Math.min(30, input.growthPercent)) / 100);
  const reserveCents = Math.floor(surplus * 20 / 100);
  const ownerCents = minimumAllocation + Math.floor(surplus * 50 / 100);
  return { minimumCents, deadline: startedAt + milestone.days * day, outstandingCents, ownerCents,
    growthCents, reserveCents, shortfallCents: Math.max(0, minimumCents - eligible),
    discretionaryCents: verifiedPayoutCents < minimumCents ? 0 : Math.max(0, growthCents - (input.growthSpentCents ?? 0)) };
}

export type Expense = {
  id: string; service: string; purpose: string; scope: string; agent: string; currency: "AUD" | "USD";
  amountCents: number; audCents: number; capCents: number; dueAt: number | null; alternative: string | null;
  status: "requested" | "reserved" | "settled" | "declined" | "cancelled"; createdAt: number;
  evidence: string | null; decision: "approved" | "declined" | null; funding: "seed" | "growth" | null;
  settledAt: number | null;
};

export function expenseReads(db: Database.Database) {
  const exists = (name: string) => !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
  const expenses = () => exists("operating_expenses")
    ? db.prepare<[], Expense>("SELECT * FROM operating_expenses ORDER BY createdAt,id").all() : [];
  const payouts = () => exists("owner_payouts")
    ? db.prepare<[], { id: string; amountCents: number; at: number }>("SELECT id,amountCents,at FROM owner_payouts WHERE id NOT IN (SELECT id FROM owner_payout_reversals) ORDER BY at,id").all() : [];
  const reversals = () => exists("operating_expense_reversals")
    ? db.prepare<[], { id: string; at: number; audCents: number }>("SELECT id,at,audCents FROM operating_expense_reversals ORDER BY at,id").all() : [];
  return { expenses, payouts, reversals };
}

export function claimExpenseEvidence(db: Database.Database, proof: string, owner: string) {
  const existing = db.prepare<[string], string>("SELECT owner FROM operating_evidence_claims WHERE evidence=?").pluck().get(proof);
  if (existing && existing !== owner) throw new Error("Payment evidence already recorded.");
  db.prepare("INSERT OR IGNORE INTO operating_evidence_claims VALUES (?,?)").run(proof, owner);
}

export function initializeExpenses(db: Database.Database) {
  db.exec("CREATE TABLE IF NOT EXISTS operating_expense_schema (version INTEGER NOT NULL PRIMARY KEY)");
  const version = db.prepare<[], number>("SELECT MAX(version) FROM operating_expense_schema").pluck().get();
  if (version != null && version > 2) throw new Error("Unsupported operating expense schema.");
  db.exec(`CREATE TABLE IF NOT EXISTS operating_expenses (
    id TEXT PRIMARY KEY, service TEXT NOT NULL, purpose TEXT NOT NULL, scope TEXT NOT NULL,
    agent TEXT NOT NULL, currency TEXT NOT NULL, amountCents INTEGER NOT NULL, audCents INTEGER NOT NULL, capCents INTEGER NOT NULL,
    dueAt INTEGER, alternative TEXT, status TEXT NOT NULL, createdAt INTEGER NOT NULL, evidence TEXT, decision TEXT, funding TEXT, settledAt INTEGER
  );
  CREATE TABLE IF NOT EXISTS owner_payouts (id TEXT PRIMARY KEY, amountCents INTEGER NOT NULL, at INTEGER NOT NULL, evidence TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS owner_payout_reversals (id TEXT PRIMARY KEY, evidence TEXT NOT NULL);`);
  db.exec(`CREATE TABLE IF NOT EXISTS expense_renewals (
    id TEXT PRIMARY KEY, lastId TEXT NOT NULL, nextAt INTEGER NOT NULL, cadence TEXT NOT NULL, enabled INTEGER NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS operating_expense_reversals (
    id TEXT PRIMARY KEY, amountCents INTEGER NOT NULL, currency TEXT NOT NULL, audCents INTEGER NOT NULL,
    at INTEGER NOT NULL, evidence TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS operating_evidence_claims (evidence TEXT PRIMARY KEY, owner TEXT NOT NULL);`);
  if (version == null || version < 2) {
    const claims = db.prepare<[], { evidence: string; owner: string }>(`
      SELECT evidence,'expense:' || id AS owner FROM operating_expenses WHERE evidence IS NOT NULL
      UNION ALL SELECT evidence,'payout:' || id FROM owner_payouts
      UNION ALL SELECT evidence,'payout-reversal:' || id FROM owner_payout_reversals
    `).all();
    for (const claim of claims) claimExpenseEvidence(db, claim.evidence, claim.owner);
    db.prepare("INSERT OR IGNORE INTO operating_expense_schema VALUES (2)").run();
  }
}

export function operatingUsdCommitments(now: number) {
  const file = path.join(fleetDirectory(), "manual-finance.db");
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return 0;
  if (!stat.isFile() || stat.nlink !== 1) throw new Error("Invalid operating finance file.");
  const db = new Database(file, { readonly: true, fileMustExist: true, timeout: 100 });
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='operating_expenses'").get()) return 0;
    const start = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1);
    const gross = db.prepare<[number], number>(`SELECT COALESCE(SUM(amountCents),0) FROM operating_expenses
      WHERE currency='USD' AND (status='reserved' OR (status='settled' AND settledAt>=?))`).pluck().get(start) ?? 0;
    const refund = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='operating_expense_reversals'").get()
      ? db.prepare<[number], number>("SELECT COALESCE(SUM(amountCents),0) FROM operating_expense_reversals WHERE currency='USD' AND at>=?").pluck().get(start) ?? 0 : 0;
    const cents = Math.max(0, gross - refund);
    if (!Number.isSafeInteger(cents) || cents < 0) throw new Error("Unverified operating USD commitments.");
    return cents * 10_000_000;
  } finally { db.close(); }
}
