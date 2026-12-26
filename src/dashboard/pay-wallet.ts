import { hostedStatus } from "./pay-hosted.js";
import { randomInt } from "node:crypto";
import type Database from "better-sqlite3";
import { agentIds } from "../fleet-paths.js";
import { agentDirectory, loadAgent } from "../local-config.js";
import { audCents, cents, type financeStore, readFinanceDatabase, readFinanceOverview,
  readFinanceProjection, withFinanceDatabase } from "../manual-finance.js";
import { approvalFingerprint, checkAuthority, validReview, digest, walletAllocationFingerprint, WalletAllocationError,
  type WalletAllocationIntent, type WalletAllocationAuthority } from "./pay-wallet-review.js";
export { walletAllocationFingerprint, WalletAllocationError, type WalletAllocationReview,
  type WalletAllocationIntent, type WalletAllocationAuthority } from "./pay-wallet-review.js";

type Entry = { id: string; kind: "deposit" | "allocate"; amount: number; detail: string;
  recipient: string; at: number; last4: string; balance: number; seed: number };
type Card = { holder: string; last4: string };
const chiefId = "chief-of-staff";
function chief() {
  return agentIds().includes(chiefId) ? loadAgent(agentDirectory(chiefId)).name : null;
}

function state(db?: Database.Database) {
  const exists = db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='owner_wallet'").get();
  const card = exists ? db!.prepare<[], Card>("SELECT holder,last4 FROM owner_wallet WHERE id=1").get() : null;
  const entries = exists ? db!.prepare<[], Entry>("SELECT * FROM owner_transfers ORDER BY rowid DESC LIMIT 50").all() : [];
  return { card, entries, balance: entries[0]?.balance ?? 0, version: entries[0]?.id ?? null };
}

function hasBindings(db: Database.Database) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='owner_allocation_bindings'").get());
}

function receiptById(db: Database.Database, id: string) {
  return db.prepare<[string], Entry>("SELECT * FROM owner_transfers WHERE id=?").get(id);
}

export function walletReceipt(id: string) {
  return readFinanceDatabase(db => db.prepare("SELECT 1 FROM sqlite_schema WHERE name='owner_transfers'").get()
    ? receiptById(db, id) : undefined);
}

export function walletOverview() {
  const { seedCents, availableCents } = readFinanceOverview(null).budget;
  return { hosted: hostedStatus(), ...(readFinanceDatabase(state) ?? state()), chief: chief(), seedCents, availableCents };
}

function label(value: unknown, required = true) {
  if (typeof value !== "string" || (required && !value.trim()) || value.length > 60 ||
      /[\x00-\x1f\x7f]|(?:\d[ -]*){12}/.test(value)) throw new Error("Enter a short label without card details.");
  return value.trim();
}

type Finance = ReturnType<typeof financeStore>;
type Budget = ReturnType<Finance["budget"]>;

function budgetRevision(b: Budget) {
  return digest([b.seedCents, b.reserveCents, b.reinvestPercent, b.minimumReturnPercent,
    b.committedCents, b.spentCents, b.revenueCents, b.availableCents, b.reserveShortfallCents]);
}

export function walletAllocationSnapshot() {
  return readFinanceProjection((db, finance) => {
    const wallet = state(db);
    const { budget } = finance.cashCapital();
    return { walletVersion: wallet.version, walletCents: wallet.balance, seedCents: budget.seedCents,
      reserveCents: budget.reserveCents, budgetRevision: budgetRevision(budget),
      recipientId: chiefId, recipientName: chief() } as const;
  });
}

function saveReceipt(db: Database.Database, receipt: Entry) {
  db.prepare("INSERT INTO owner_transfers VALUES (@id,@kind,@amount,@detail,@recipient,@at,@last4,@balance,@seed)").run(receipt);
  return receipt;
}

function allocate(db: Database.Database, finance: Finance, policy: Budget, before: ReturnType<typeof state>,
  id: string, amount: number, detail: string, recipient: unknown) {
  const name = chief();
  if (!before.card || !name || recipient !== name) throw new Error("Check your Chief of Staff before continuing.");
  if (before.balance < amount) throw new Error("Add funds before allocating this amount.");
  const seed = cents(policy.seedCents + amount);
  finance.saveBudget({ ...policy, seedCents: seed });
  return saveReceipt(db, { id, kind: "allocate", amount, detail, recipient: name, at: Date.now(),
    last4: before.card.last4, balance: before.balance - amount, seed });
}

export function updateWallet(body: Record<string, unknown>) {
  return withFinanceDatabase((db, finance) => db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS owner_wallet(id INTEGER PRIMARY KEY CHECK(id=1),holder TEXT NOT NULL,last4 TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS owner_transfers(id TEXT PRIMARY KEY,kind TEXT NOT NULL,amount INTEGER NOT NULL,
      detail TEXT NOT NULL,recipient TEXT NOT NULL,at INTEGER NOT NULL,last4 TEXT NOT NULL,balance INTEGER NOT NULL,seed INTEGER NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS wallet_deposit_ref ON owner_transfers(detail COLLATE NOCASE) WHERE kind='deposit';
      CREATE TRIGGER IF NOT EXISTS wallet_receipt_unique BEFORE INSERT ON bank_receipts
        WHEN EXISTS(SELECT 1 FROM owner_transfers WHERE kind='deposit' AND detail=NEW.statementId COLLATE NOCASE)
        BEGIN SELECT RAISE(ABORT,'That bank transaction is assigned to the owner wallet.'); END;
      CREATE TRIGGER IF NOT EXISTS wallet_adjustment_unique BEFORE INSERT ON bank_card_adjustments
        WHEN EXISTS(SELECT 1 FROM owner_transfers WHERE kind='deposit' AND detail=NEW.statementId COLLATE NOCASE)
        BEGIN SELECT RAISE(ABORT,'That bank transaction is assigned to the owner wallet.'); END;`);
    const before = state(db);
    if (body.kind === "issue") {
      const holder = label(body.holder);
      if (!/^[\p{L}\p{M} .’'-]{2,36}$/u.test(holder)) throw new Error("Enter the name to print on the card.");
      if (!before.card) db.prepare("INSERT INTO owner_wallet VALUES (1,?,?)").run(holder, String(randomInt(1000,10000)));
      return { issued: true };
    }
    const { id, kind } = body;
    if (!before.card || body.confirmed !== true || (kind !== "deposit" && kind !== "allocate") ||
        typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)) throw new Error("Review this transfer and tap the card again.");
    const amount = audCents(body.amount);
    const detail = label(body.detail, kind === "deposit");
    const prior = receiptById(db, id);
    if (prior) {
      if (prior.kind !== kind || prior.detail !== detail || prior.amount !== amount ||
          (hasBindings(db) && db.prepare("SELECT 1 FROM owner_allocation_bindings WHERE operationId=?").get(id))) {
        throw new Error("This reference is already in use.");
      }
      return { receipt: prior };
    }
    const policy = finance.budget();
    if (before.version !== body.version || policy.seedCents !== body.seed) throw new Error("Balance changed. Check the new totals first.");
    if (kind === "allocate") return { receipt: allocate(db, finance, policy, before, id, amount, detail, body.recipient) };
    if (body.settled !== true) throw new Error("Confirm that these funds are already set aside.");
    if (db.prepare("SELECT 1 FROM owner_transfers WHERE kind='deposit' AND detail=? COLLATE NOCASE").get(detail))
      throw new Error("That deposit is already recorded.");
    if (db.prepare("SELECT 1 FROM bank_receipts WHERE statementId=? COLLATE NOCASE UNION ALL SELECT 1 FROM bank_card_adjustments WHERE statementId=? COLLATE NOCASE").get(detail,detail))
      throw new Error("That deposit is already assigned to a bank transaction.");
    if (body.checkoutId) {
      const settled = db.prepare("UPDATE pay_checkout SET status='settled' WHERE id=? AND amount>=? AND mode='live' AND status='captured'").run(body.checkoutId, amount);
      if (!settled.changes) throw new Error("Check the captured payment and settled amount.");
    }
    return { receipt: saveReceipt(db, { id, kind, amount, detail, recipient: "Owner wallet", at: Date.now(),
      last4: before.card.last4, balance: cents(before.balance + amount), seed: policy.seedCents }) };
  }).immediate());
}

type Recovery = { status: "committed"; receipt: Entry } | { status: "absent" | "unconfirmed" | "conflict" };

function allocationEvidence(db: Database.Database, intent: WalletAllocationIntent): Recovery {
  if (!validReview(intent) || intent.reviewedTermsFingerprint !== walletAllocationFingerprint(intent)) return { status: "conflict" };
  const receipt = receiptById(db, intent.operationId);
  const binding = hasBindings(db) && db.prepare<[string, string, string], { operationId: string; fingerprint: string }>(
    "SELECT operationId,fingerprint FROM owner_allocation_bindings WHERE operationId=? OR previewId=? OR approvalId=?"
  ).get(intent.operationId, intent.previewId, intent.approvalId);
  if (!binding) return { status: receipt ? "conflict" : "absent" };
  if (binding.operationId !== intent.operationId || binding.fingerprint !== approvalFingerprint(intent)) return { status: "conflict" };
  if (!receipt || receipt.kind !== "allocate" || receipt.amount !== intent.amountCents ||
      receipt.recipient !== intent.recipientName || receipt.balance !== intent.after.walletCents ||
      receipt.seed !== intent.after.budgetCents) return { status: "unconfirmed" };
  return { status: "committed", receipt };
}

export function recoverWalletAllocation(intent: WalletAllocationIntent): Recovery {
  try {
    return readFinanceDatabase(db => allocationEvidence(db, intent)) ?? { status: "unconfirmed" };
  } catch {
    return { status: "unconfirmed" };
  }
}

function priorAllocation(evidence: Recovery) {
  if (evidence.status === "committed") return { receipt: evidence.receipt, replayed: true };
  if (evidence.status !== "absent") throw new WalletAllocationError(evidence.status, "Check the original allocation receipt.");
}

// Only a saved Chief intent can enter here. The HTTP Pay form has no authority callback.
export function allocateReviewedWallet(saved: WalletAllocationIntent, readAuthority: () => WalletAllocationAuthority) {
  const intent = structuredClone(saved);
  // Keep retries read-only after rollback and never initialise a missing ledger during recovery.
  const existing = priorAllocation(recoverWalletAllocation(intent));
  if (existing) return existing;
  return withFinanceDatabase((db, finance) => db.transaction(() => {
    // Another process could have committed since the read-only lookup.
    const prior = priorAllocation(allocationEvidence(db, intent));
    if (prior) return prior;
    const before = state(db);
    const policy = finance.budget();
    if (!before.card || before.version !== intent.walletVersion || before.balance !== intent.before.walletCents ||
        chief() !== intent.recipientName || policy.seedCents !== intent.seedCents ||
        budgetRevision(policy) !== intent.budgetRevision) throw new WalletAllocationError("conflict", "Your balance has changed.");
    checkAuthority(intent, readAuthority());
    if (before.balance < intent.amountCents) throw new WalletAllocationError("insufficient", "Add funds before allocating this amount.");
    db.exec(`CREATE TABLE IF NOT EXISTS owner_allocation_bindings(
      operationId TEXT PRIMARY KEY REFERENCES owner_transfers(id), previewId TEXT UNIQUE NOT NULL,
      approvalId TEXT UNIQUE NOT NULL, fingerprint TEXT NOT NULL)`);
    const receipt = allocate(db, finance, policy, before, intent.operationId, cents(intent.amountCents),
      "Operating budget", intent.recipientName);
    db.prepare("INSERT INTO owner_allocation_bindings VALUES (?,?,?,?)")
      .run(intent.operationId, intent.previewId, intent.approvalId, approvalFingerprint(intent));
    // The Chief profile and runtime authority are outside the finance writer lock.
    checkAuthority(intent, readAuthority());
    if (chief() !== intent.recipientName) throw new WalletAllocationError("conflict", "Check your Chief of Staff again.");
    return { receipt, replayed: false };
  }).immediate());
}
