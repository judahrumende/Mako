import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { readFinanceDatabase } from "../manual-finance.js";
import { financeReadSchema } from "../finance-read-schema.js";

type OwnerRow = {
  id: string;
  reference: string;
  cents: number;
  at: number;
  deposit: string;
  bankReference: string | null;
  bankStatementId: string | null;
  bankAgent: string | null;
  bankCents: number | null;
  receivedAt: number | null;
  confirmedAt: number | null;
  reversedAt: number | null;
  acceptedAt: number | null;
};

export type OwnerReceiptEvidenceItem = {
  receiptRef: string;
  cents: number;
  ownerConfirmedAt: string;
  bankDepositAt: string;
  bankReversalAt: string | null;
  status: "verified" | "linked-deposit-reversed";
  sourceRefs: { ownerConfirmation: string; bankDeposit: string };
};

export type OwnerReceiptEvidencePage = {
  scope: "local-owner-portfolio";
  state: "partial" | "unavailable";
  complete: false;
  totalCents: null;
  verifiedSubsetCents: number | null;
  observedAt: string | null;
  checkedAt: string | null;
  revision: string | null;
  reasons: string[];
  heldCount: number;
  heldReasons: string[];
  receipts: OwnerReceiptEvidenceItem[];
  nextCursor: string | null;
  selected: OwnerReceiptEvidenceItem | null;
};

const safeTime = (value: unknown): value is number => Number.isSafeInteger(value) &&
  (value as number) >= 0 && Number.isFinite(new Date(value as number).getTime());
const validCents = (value: unknown): value is number => Number.isSafeInteger(value) &&
  (value as number) > 0;
const digest = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 24);
const iso = (value: number) => new Date(value).toISOString();

function cursorFor(revision: string, offset: number, limit: number) {
  return Buffer.from(JSON.stringify({ revision, offset, limit })).toString("base64url");
}

function cursorOffset(cursor: string | null, revision: string, limit: number) {
  if (cursor === null) return 0;
  try {
    const decoded = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as {
      revision?: unknown; offset?: unknown; limit?: unknown;
    };
    if (decoded.revision !== revision || decoded.limit !== limit || !Number.isSafeInteger(decoded.offset) ||
        (decoded.offset as number) < 0) return null;
    return decoded.offset as number;
  } catch { return null; }
}

function readRows(db: Database.Database, launchAt: number, now: number): {
  rows: OwnerRow[]; sourceRows: OwnerRow[]; heldCount: number; heldReasons: string[];
} | null {
  const tables = new Set(db.prepare<[], string>("SELECT name FROM sqlite_schema WHERE type='table'").pluck().all());
  if (!tables.has("owner_earnings") || !tables.has("bank_receipts") || !tables.has("bank_reversals")) return null;
  const schema = financeReadSchema(db);
  const hasAcceptance = tables.has("growth_acceptances");
  const acceptanceJoin = hasAcceptance ? `LEFT JOIN growth_acceptances a ON a.reference=e.reference` : "";
  const acceptanceSelect = hasAcceptance ? "a.acceptedAt" : "NULL AS acceptedAt";
  const rows = db.prepare<[], OwnerRow>(schema.sql(`SELECT e.statementId AS id,e.reference,e.cents,e.at,e.deposit,
      r.reference AS bankReference,r.statementId AS bankStatementId,r.agent AS bankAgent,
      r.amountCents AS bankCents,r.receivedAt,r.confirmedAt,v.reversedAt,${acceptanceSelect}
    FROM owner_earnings e
    LEFT JOIN bank_receipts r ON r.reference=e.reference
    LEFT JOIN bank_reversals v ON v.reference=e.reference
    ${acceptanceJoin}
    ORDER BY e.at DESC,e.statementId`)).all();
  let heldCount = 0;
  const heldReasons = new Set<string>();
  const taintedReferences = new Set<string>();
  const valid: OwnerRow[] = [];
  for (const row of rows) {
    const why = new Set<string>();
    if (typeof row.id !== "string" || !/^[A-Z0-9._-]{1,128}$/.test(row.id) ||
        typeof row.reference !== "string" || !row.reference.trim()) why.add("owner-record-identity-invalid");
    if (!validCents(row.cents) || !validCents(row.bankCents) ||
        (validCents(row.cents) && validCents(row.bankCents) && row.cents > row.bankCents))
      why.add("owner-confirmed-amount-does-not-match-linked-deposit");
    if (!safeTime(row.at) || row.at > now) why.add("owner-confirmation-time-unverifiable");
    if (typeof row.deposit !== "string" || !row.deposit || row.bankReference !== row.reference ||
        row.bankStatementId !== row.deposit || row.bankAgent !== "chief-of-staff" ||
        !safeTime(row.receivedAt) || row.receivedAt > now || !safeTime(row.confirmedAt) || row.confirmedAt > now)
      why.add("linked-bank-deposit-does-not-match-owner-record");
    if (safeTime(row.receivedAt) && safeTime(row.confirmedAt) && row.receivedAt > row.confirmedAt)
      why.add("bank-deposit-time-follows-recording-time");
    if (safeTime(row.at) && safeTime(row.confirmedAt) && row.confirmedAt > row.at)
      why.add("owner-confirmation-predates-linked-bank-confirmation");
    if (row.reversedAt !== null && (!safeTime(row.reversedAt) || !safeTime(row.receivedAt) ||
        row.reversedAt < row.receivedAt || !safeTime(row.at) || row.reversedAt <= row.at || row.reversedAt > now))
      why.add("linked-bank-reversal-time-unverifiable");
    if (row.reversedAt === null && (!hasAcceptance || !safeTime(row.acceptedAt) || row.acceptedAt < launchAt))
      why.add("accepted-order-proof-unavailable");
    if (row.acceptedAt !== null && (!safeTime(row.acceptedAt) || row.acceptedAt > now))
      why.add("accepted-order-time-unverifiable");
    if (safeTime(row.acceptedAt) && safeTime(row.at) && row.acceptedAt > row.at)
      why.add("owner-confirmation-predates-accepted-order");
    if (why.size) {
      heldCount++;
      for (const reason of why) heldReasons.add(reason);
      if (typeof row.reference === "string" && row.reference.trim()) taintedReferences.add(row.reference);
      continue;
    }
    valid.push(row);
  }
  const byReference = new Map<string, OwnerRow[]>();
  const untainted: OwnerRow[] = [];
  for (const row of valid) {
    if (taintedReferences.has(row.reference)) {
      heldCount++;
      heldReasons.add("linked-deposit-has-held-owner-confirmation");
      continue;
    }
    untainted.push(row);
  }
  for (const row of untainted) {
    const group = byReference.get(row.reference) ?? [];
    group.push(row);
    byReference.set(row.reference, group);
  }
  const accepted: OwnerRow[] = [];
  for (const group of byReference.values()) {
    const attributed = group.reduce((sum, row) => sum + BigInt(row.cents), 0n);
    const deposit = BigInt(group[0].bankCents!);
    if (attributed > deposit) {
      heldCount += group.length;
      heldReasons.add("owner-confirmations-exceed-linked-deposit");
    } else accepted.push(...group);
  }
  return { rows: accepted, sourceRows: rows, heldCount, heldReasons: [...heldReasons].sort() };
}

/** Read explicit Owner payout confirmations from the local Owner ledger.
 * This is deliberately not a customer-settlement total: complete payout-rail
 * coverage and a separate effective/recorded correction history are absent.
 */
export function readOwnerReceiptEvidence(input: {
  launchAt: number | null;
  now?: number;
  limit?: number;
  cursor?: string | null;
  receiptRef?: string | null;
  selectionRevision?: string | null;
}): OwnerReceiptEvidencePage {
  const now = input.now ?? Date.now();
  const limit = input.limit ?? 20;
  const unavailable = (reasons: string[], heldCount = 0): OwnerReceiptEvidencePage => ({
    scope: "local-owner-portfolio", state: "unavailable", complete: false, totalCents: null,
    verifiedSubsetCents: null, observedAt: null, checkedAt: safeTime(now) ? iso(now) : null,
    revision: null, reasons, heldCount, heldReasons: [], receipts: [], nextCursor: null, selected: null,
  });
  if (!safeTime(now) || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
    return unavailable(["invalid-read-window"]);
  }
  if (input.launchAt === null || !safeTime(input.launchAt) || input.launchAt > now) {
    return unavailable(["confirmed-commercial-launch-unavailable"]);
  }

  try {
    const result = readFinanceDatabase(db => readRows(db, input.launchAt!, now));
    if (!result) return unavailable(["owner-payout-ledger-unavailable"]);
    const { rows, sourceRows, heldCount, heldReasons } = result;
    const inScope = rows.filter(row => row.at >= input.launchAt! && row.receivedAt! >= input.launchAt!);
    const revision = createHash("sha256").update(JSON.stringify(sourceRows.map(row => [row.id,row.reference,row.cents,row.at,
      row.deposit,row.receivedAt,row.confirmedAt,row.reversedAt,row.acceptedAt]))).digest("hex");
    if (input.receiptRef && input.selectionRevision !== revision)
      return unavailable(["receipt-selection-expired-refresh-required"], heldCount);
    const offset = cursorOffset(input.cursor ?? null, revision, limit);
    if (offset === null) return { ...unavailable(["receipt-page-expired-refresh-required"], heldCount), heldReasons };
    const items = inScope.map(row => {
      const receiptRef = digest(`owner-receipt:${row.reference}:${row.id}`);
      return {
        receiptRef, cents: row.cents, ownerConfirmedAt: iso(row.at), bankDepositAt: iso(row.receivedAt!),
        bankReversalAt: row.reversedAt === null ? null : iso(row.reversedAt),
        status: row.reversedAt === null ? "verified" as const : "linked-deposit-reversed" as const,
        sourceRefs: {
          ownerConfirmation: digest(`owner-statement:${row.id}:${row.reference}`),
          bankDeposit: digest(`bank-deposit:${row.deposit}:${row.reference}`),
        },
      };
    });
    const reasons = ["complete-owner-payout-coverage-not-attested", "card-owner-payout-source-unavailable",
      "owner-payout-correction-history-not-recorded", "owner-payout-effective-time-not-separate-from-confirmation",
      "bank-reversal-effective-and-recorded-time-not-separated"];
    if (heldCount) reasons.push("some-owner-records-held-for-review");
    const selected = input.receiptRef ? items.find(item => item.receiptRef === input.receiptRef) ?? null : null;
    const page = items.slice(offset, offset + limit);
    const next = offset + page.length < items.length ? cursorFor(revision, offset + page.length, limit) : null;
    return {
      scope: "local-owner-portfolio", state: "partial", complete: false, totalCents: null,
      verifiedSubsetCents: inScope.reduce((sum, row) => sum + (row.reversedAt === null ? row.cents : 0), 0),
      observedAt: iso(now), checkedAt: iso(now),
      revision, reasons,
      heldCount, heldReasons, receipts: page, nextCursor: next, selected,
    };
  } catch {
    return unavailable(["owner-payout-records-could-not-be-verified"]);
  }
}
