import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { text } from "./finance-fields.js";

type Assignment = "receipt" | "refund" | "adjustment" | "reversal" | "payout";
const tables = {
  receipt: ["bank_receipts", "statementId"],
  refund: ["bank_refunds", "statementId"],
  adjustment: ["bank_card_adjustments", "statementId"],
  reversal: ["bank_statement_reconciliation", "statementId"],
  payout: ["owner_payout_statements", "statementId"],
} as const;

export function assertBankEvidenceAvailable(db: Database.Database, id: string, own: Assignment, alreadyHashed = false) {
  const normalized = alreadyHashed ? id : text(id, "bank statement ID", 128).toUpperCase();
  const hash = alreadyHashed ? id : createHash("sha256").update(normalized).digest("hex");
  for (const [kind, [table, column]] of Object.entries(tables)) {
    if (kind === own || !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table)) continue;
    // Only completed reversals claim an ID. Other reconciliation outcomes
    // retain their history without asserting that a debit occurred.
    const condition = kind === "reversal" ? " AND outcome='reversed'" : "";
    const claimed = alreadyHashed && kind !== "payout"
      ? db.prepare<[], string>(`SELECT ${column} FROM ${table} WHERE 1=1${condition}`).pluck().all()
        .some(value => createHash("sha256").update(value.trim().toUpperCase()).digest("hex") === hash)
      : db.prepare(`SELECT 1 FROM ${table} WHERE ${column}=?${condition} LIMIT 1`).get(kind === "payout" ? hash : normalized);
    if (claimed) {
      throw new Error("That bank transaction is already assigned to another financial record.");
    }
  }
}
