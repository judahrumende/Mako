import { hostedStatus } from "./pay-hosted.js";
import { randomInt } from "node:crypto";
import type Database from "better-sqlite3";
import { agentIds } from "../fleet-paths.js";
import { agentDirectory, loadAgent } from "../local-config.js";
import { audCents, cents, readFinanceDatabase, readFinanceOverview, withFinanceDatabase } from "../manual-finance.js";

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

export function walletOverview() {
  const { seedCents, availableCents } = readFinanceOverview(null).budget;
  return { hosted: hostedStatus(), ...(readFinanceDatabase(state) ?? state()), chief: chief(), seedCents, availableCents };
}

function label(value: unknown, required = true) {
  if (typeof value !== "string" || (required && !value.trim()) || value.length > 60 ||
      /[\x00-\x1f\x7f]|(?:\d[ -]*){12}/.test(value)) throw new Error("Enter a short label without card details.");
  return value.trim();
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
    const prior = db.prepare<[string], Entry>("SELECT * FROM owner_transfers WHERE id=?").get(id);
    if (prior) {
      if (prior.kind !== kind || prior.detail !== detail || prior.amount !== amount) throw new Error("This reference is already in use.");
      return { receipt: prior };
    }
    const policy = finance.budget();
    if (before.version !== body.version || policy.seedCents !== body.seed) throw new Error("Balance changed. Check the new totals first.");
    let seed = policy.seedCents;
    let balance = before.balance;
    let recipient = "Owner wallet";
    if (kind === "deposit") {
      if (body.settled !== true) throw new Error("Confirm that these funds are already set aside.");
      if (db.prepare("SELECT 1 FROM owner_transfers WHERE kind='deposit' AND detail=? COLLATE NOCASE").get(detail))
        throw new Error("That deposit is already recorded.");
      if (db.prepare("SELECT 1 FROM bank_receipts WHERE statementId=? COLLATE NOCASE UNION ALL SELECT 1 FROM bank_card_adjustments WHERE statementId=? COLLATE NOCASE").get(detail,detail))
        throw new Error("That deposit is already assigned to a bank transaction.");
      if (body.checkoutId) {
        const settled = db.prepare("UPDATE pay_checkout SET status='settled' WHERE id=? AND amount>=? AND mode='live' AND status='captured'").run(body.checkoutId, amount);
        if (!settled.changes) throw new Error("Check the captured payment and settled amount.");
      }
      balance = cents(balance + amount);
    } else {
      const name = chief();
      if (!name || body.recipient !== name) throw new Error("Check your Chief of Staff before continuing.");
      if (balance < amount) throw new Error("Add funds before allocating this amount.");
      recipient = name;
      balance -= amount;
      seed = cents(seed + amount);
      finance.saveBudget({ ...policy, seedCents: seed });
    }
    const receipt: Entry = { id, kind, amount, detail, recipient, at: Date.now(), last4: before.card.last4, balance, seed };
    db.prepare("INSERT INTO owner_transfers VALUES (@id,@kind,@amount,@detail,@recipient,@at,@last4,@balance,@seed)").run(receipt);
    return { receipt };
  }).immediate());
}
