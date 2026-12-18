import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { text } from "./finance-fields.js";

export type PayoutStatement = {
  statementId: string; transferId: string; destination: string; currency: string;
  kind: string; at: number; amountCents: number;
};

// Only a trusted statement adapter may supply these observations. HTTP inputs
// contain identifiers alone and cannot supply statement contents.
export interface PayoutStatements {
  verifiedOwnerDestination(): string | null;
  businessStatement(id: string): PayoutStatement | null;
  ownerStatement(id: string): PayoutStatement | null;
}

type Entry = Omit<PayoutStatement, "currency">;
export const payoutHash = (value: string) => createHash("sha256").update(value).digest("hex");
const identity = (value: string) => text(value, "statement identity", 128).toUpperCase();

export function assertPayoutStatementUnused(db: Database.Database, id: string) {
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='owner_payout_statements'").get() &&
      db.prepare("SELECT 1 FROM owner_payout_statements WHERE statementId=?").get(payoutHash(identity(id)))) {
    throw new Error("Bank statement already assigned to an Owner payout.");
  }
}

export function installPayoutStatements(db: Database.Database) {
  const existing = db.prepare<[], string>("SELECT sql FROM sqlite_schema WHERE type='table' AND name='owner_payout_statements'").pluck().get();
  // Older databases restrict the kind with a CHECK constraint.
  if (existing && !existing.includes("'fee'")) {
    db.exec(`ALTER TABLE owner_payout_statements RENAME TO owner_payout_statements_previous;
      DROP INDEX IF EXISTS owner_payout_transfer;`);
  }
  db.exec(`CREATE TABLE IF NOT EXISTS owner_payout_statements (
    statementId TEXT PRIMARY KEY, transferId TEXT NOT NULL, destination TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('debit','credit','return','recovered','fee')),
    amountCents INTEGER NOT NULL CHECK(amountCents>0), at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS owner_payout_transfer ON owner_payout_statements(transferId,kind)
    WHERE kind IN ('debit','credit');`);
  if (existing && !existing.includes("'fee'")) {
    db.exec(`INSERT INTO owner_payout_statements SELECT * FROM owner_payout_statements_previous ORDER BY at,rowid;
      DROP TABLE owner_payout_statements_previous;`);
  }
}

export function payoutStatementState(db: Database.Database, now: number) {
  const exists = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='owner_payout_statements'").get();
  const rows = exists ? db.prepare<[], Entry>("SELECT * FROM owner_payout_statements ORDER BY at,rowid").all() : [];
  const transfers = new Map<string, { debit: number; credit: number; returned: number; recovered: number; at: number }>();
  let destination: string | undefined, confirmedCents = 0, outgoingCents = 0, peakCents = 0, feeCents = 0;
  for (const row of rows) {
    if (!Number.isSafeInteger(row.amountCents) || row.amountCents <= 0 || !Number.isSafeInteger(row.at) ||
        (destination && destination !== row.destination)) throw new Error("Inconsistent payout evidence.");
    destination = row.destination;
    if (row.at > now) continue;
    const transfer = transfers.get(row.transferId);
    if (row.kind === "debit" && !transfer) {
      transfers.set(row.transferId, { debit: row.amountCents, credit: 0, returned: 0, recovered: 0, at: row.at });
      outgoingCents += row.amountCents;
    } else if (row.kind === "credit" && transfer && !transfer.credit && transfer.debit === row.amountCents) {
      transfer.credit = row.amountCents;
      transfer.at = row.at;
      confirmedCents += row.amountCents;
      peakCents = Math.max(peakCents, confirmedCents);
    } else if (row.kind === "fee" && transfer) {
      feeCents += row.amountCents;
    } else if (row.kind === "return" && transfer && transfer.returned + row.amountCents <= transfer.credit) {
      transfer.returned += row.amountCents;
      confirmedCents -= row.amountCents;
    } else if (row.kind === "recovered" && transfer && transfer.recovered + row.amountCents <= transfer.returned) {
      transfer.recovered += row.amountCents;
      outgoingCents -= row.amountCents;
    } else throw new Error("Unmatched Owner payout evidence.");
  }
  const payouts = [...transfers.entries()].filter(([, row]) => row.credit > row.returned)
    .map(([id, row]) => ({ id, amountCents: row.credit - row.returned, at: row.at }));
  return { rows, payouts, confirmedCents, outgoingCents, feeCents, restorationCents: Math.max(0, peakCents - confirmedCents),
    pendingCents: Math.max(0, outgoingCents - confirmedCents) };
}

export function statementEntry(provider: PayoutStatements, source: "business" | "owner", id: string, now: number) {
  const statementId = identity(id);
  const destination = provider.verifiedOwnerDestination();
  const row = source === "business" ? provider.businessStatement(id) : provider.ownerStatement(id);
  if (!destination || !row || row.destination !== destination || row.currency !== "AUD" ||
      !(source === "business" ? ["debit", "recovered", "fee"].includes(row.kind) : ["credit", "return"].includes(row.kind)) ||
      identity(row.statementId) !== statementId || !Number.isSafeInteger(row.at) || row.at <= 0 || row.at > now ||
      !Number.isSafeInteger(row.amountCents) || row.amountCents <= 0 || row.amountCents > 100_000_000) {
    throw new Error("No matching verified AUD payout statement.");
  }
  return { destination: payoutHash(destination), statementId: payoutHash(statementId), transferId: payoutHash(identity(row.transferId)),
    kind: row.kind, amountCents: row.amountCents, at: row.at };
}
