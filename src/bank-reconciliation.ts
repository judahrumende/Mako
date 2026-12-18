import { assertBankEvidenceAvailable } from "./bank-evidence-identity.js";
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { text } from "./finance-fields.js";

export type BankStatementEntry = {
  kind: "credit" | "debit";
  statementId: string;
  reference: string;
  amountCents: number;
  receivedAt: number;
  reversesStatementId?: string;
};
// Implementations must read an independently authenticated bank statement.
// Do not construct one from request fields or a user-supplied file.
export interface BankStatements {
  read(statementId: string): (BankStatementEntry & { currency: string; destination: string }) | null;
}

export function bankAccountFingerprint(bsb: string, accountNumber: string) {
  return createHash("sha256").update(JSON.stringify([bsb.replace(/-/g, ""), accountNumber])).digest("hex");
}

type Settlement = "supervised" | "unattended";
type Outcome = "matched" | "unmatched" | "partial" | "excess" | "duplicate" | "reversed" | "conflict";
type Result = { statementId: string; reference: string; outcome: Outcome; settlement: Settlement };

export function bankReconciliation(db: Database.Database, finance: {
  confirm(input: { reference: string; agent: string; statementId: string; amountCents: number; receivedAt: number }): unknown;
  reverse(reference: string, agent: string, reason: string): unknown;
  receipts(agent: string): Array<{ reference: string; statementId: string; amountCents: number; receivedAt: number }>;
}) {
  db.exec(`CREATE TABLE IF NOT EXISTS bank_statement_reconciliation (
    digest TEXT PRIMARY KEY, statementId TEXT NOT NULL, agent TEXT NOT NULL,
    entry TEXT NOT NULL, outcome TEXT NOT NULL, recordedAt INTEGER NOT NULL, settlement TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS bank_statement_reconciliation_id ON bank_statement_reconciliation(statementId);`);
  return db.transaction((agent: string, invoices: Array<{ reference: string; amountCents: number }>, input: BankStatementEntry[], settlement: Settlement = "supervised") => {
    if (!Array.isArray(input) || input.length > 1000) throw new Error("Import at most 1,000 bank entries.");
    return input.map(raw => {
      if (!raw || (raw.kind !== "credit" && raw.kind !== "debit") ||
          !Number.isSafeInteger(raw.amountCents) || raw.amountCents <= 0 || raw.amountCents > 100_000_000 ||
          !Number.isSafeInteger(raw.receivedAt) || raw.receivedAt <= 0 || raw.receivedAt > Date.now()) {
        throw new Error("Enter a valid dated AUD bank entry.");
      }
      const entry: BankStatementEntry = {
        kind: raw.kind, statementId: text(raw.statementId, "bank transaction identifier", 128).toUpperCase(),
        reference: text(raw.reference, "invoice reference", 128), amountCents: raw.amountCents, receivedAt: raw.receivedAt,
        ...(raw.kind === "debit" ? { reversesStatementId: text(raw.reversesStatementId, "original bank transaction identifier", 128).toUpperCase() } : {}),
      };
      const serialized = JSON.stringify([agent, entry]);
      const digest = createHash("sha256").update(serialized).digest("hex");
      const prior = db.prepare<[string], { outcome: Outcome; settlement: Settlement }>("SELECT outcome, settlement FROM bank_statement_reconciliation WHERE digest=?").get(digest);
      const result = (outcome: Outcome, source = settlement): Result => ({ statementId: entry.statementId, reference: entry.reference, outcome, settlement: source });
      if (prior) return result(prior.outcome, prior.settlement);
      const used = db.prepare("SELECT 1 FROM bank_statement_reconciliation WHERE statementId=?").get(entry.statementId);
      const invoice = invoices.find(row => row.reference === entry.reference);
      const active = finance.receipts(agent).find(row => row.reference === entry.reference);
      let outcome: Outcome;
      if (used) outcome = "conflict";
      else if (!invoice) outcome = "unmatched";
      else if (entry.kind === "credit") {
        if (entry.amountCents < invoice.amountCents) outcome = "partial";
        else if (entry.amountCents > invoice.amountCents) outcome = "excess";
        else if (active) outcome = "duplicate";
        else if (db.prepare(`SELECT 1 FROM bank_statement_reconciliation
          WHERE agent=? AND json_extract(entry, '$.reference')=? AND outcome IN ('partial','excess','conflict') LIMIT 1`)
          .get(agent, entry.reference)) outcome = "conflict";
        else {
          try {
            finance.confirm({ reference: entry.reference, agent, statementId: entry.statementId,
              amountCents: entry.amountCents, receivedAt: entry.receivedAt });
            outcome = "matched";
          } catch (error) {
            if (!(error instanceof Error) || "code" in error) throw error;
            outcome = "conflict";
          }
        }
      } else if (!active || active.statementId !== entry.reversesStatementId || active.amountCents !== entry.amountCents ||
          entry.receivedAt < active.receivedAt ||
          db.prepare("SELECT 1 FROM bank_receipts WHERE statementId=? UNION ALL SELECT 1 FROM bank_card_adjustments WHERE statementId=?")
            .get(entry.statementId, entry.statementId)) {
        outcome = "conflict";
      } else {
        try {
          assertBankEvidenceAvailable(db, entry.statementId, "reversal");
          finance.reverse(entry.reference, agent, `Bank debit ${entry.statementId} reverses ${entry.reversesStatementId}.`);
          outcome = "reversed";
        } catch (error) {
          if (!(error instanceof Error) || "code" in error) throw error;
          outcome = "conflict";
        }
      }
      db.prepare("INSERT INTO bank_statement_reconciliation VALUES (?,?,?,?,?,?,?)")
        .run(digest, entry.statementId, agent, JSON.stringify(entry), outcome, Date.now(), settlement);
      return result(outcome);
    });
  }).immediate;
}

export function readBankReconciliation(db: Database.Database, agent: string) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='bank_statement_reconciliation'").get()) return [];
  return db.prepare<[string], { entry: string; outcome: Outcome; settlement: Settlement; recordedAt: number }>(
    "SELECT entry,outcome,settlement,recordedAt FROM bank_statement_reconciliation WHERE agent=? ORDER BY recordedAt,rowid"
  ).all(agent).map(row => ({ ...JSON.parse(row.entry) as BankStatementEntry, outcome: row.outcome,
    settlement: row.settlement, recordedAt: row.recordedAt }));
}

export function assertBankDebitUnused(db: Database.Database, statementId: string) {
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='bank_statement_reconciliation'").get() &&
      db.prepare("SELECT 1 FROM bank_statement_reconciliation WHERE statementId=? AND outcome='reversed'")
        .get(statementId.trim().toUpperCase())) {
    throw new Error("That bank debit is already assigned to a reversal.");
  }
}
