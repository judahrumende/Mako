import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createOrderStore } from "../orders.js";
import { bankAccountFingerprint } from "../bank-reconciliation.js";
import { withFinance } from "../manual-finance.js";
import { pauseFleet as pauseFleetForTest } from "../state/fleet-state.js";

let home: string;
let db: Database.Database;
let orders: ReturnType<typeof createOrderStore>;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "bank-reconciliation-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  db = new Database(path.join(home, "orders.db"));
  withFinance(f => f.saveBank({ name: "Fixture", bsb: "032001", accountNumber: "123456" }));
  orders = createOrderStore(db, "alpha", { enqueue: key => key, get: () => undefined });
});
afterEach(() => {
  db.close();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

it("matches independent statement credits once and reverses the affected order", () => {
  const invoice = orders.create({ id: "audit", optedIn: true, recipient: "fixture", amountAud: "12.50", prompt: "Audit." });
  const credit = { kind: "credit" as const, statementId: "bank-1", reference: invoice.invoiceId,
    amountCents: 1250, receivedAt: 1700000000000 };
  const first = orders.reconcileBankStatement([credit]);
  expect(first).toMatchObject([{ statementId: "BANK-1", outcome: "matched", settlement: "supervised" }]);
  expect(orders.get("audit").state).toBe("queued");
  expect(orders.reconcileBankStatement([credit])).toEqual(first);
  expect(withFinance(f => f.budget().revenueCents)).toBe(1250);
  const reversal = { kind: "debit" as const, statementId: "debit-1", reference: invoice.invoiceId,
    reversesStatementId: "bank-1", amountCents: 1250, receivedAt: 1700000001000 };
  expect(orders.reconcileBankStatement([reversal])).toMatchObject([{ outcome: "reversed" }]);
  expect(orders.reconcileBankStatement([reversal])).toMatchObject([{ outcome: "reversed" }]);
  expect(orders.get("audit").state).toBe("reversed");
  expect(withFinance(f => f.budget().revenueCents)).toBe(0);
});

it("retains exceptions without releasing unpaid work", () => {
  const invoice = orders.create({ id: "blocked", optedIn: true, recipient: "fixture", amountAud: "12.50", prompt: "Audit." });
  const base = { kind: "credit" as const, reference: invoice.invoiceId, receivedAt: 1700000000000 };
  expect(orders.reconcileBankStatement([
    { ...base, statementId: "partial", amountCents: 1200 },
    { ...base, statementId: "excess", amountCents: 1300 },
    { ...base, statementId: "unknown", reference: "UNKNOWN", amountCents: 1250 },
  ]).map(row => row.outcome)).toEqual(["partial", "excess", "unmatched"]);
  expect(orders.get("blocked")?.state).toBe("awaiting_payment");
  expect(withFinance(f => f.budget().revenueCents)).toBe(0);
  expect(orders.reconcileBankStatement([{ ...base, statementId: "partial", amountCents: 1250 }]))
    .toMatchObject([{ outcome: "conflict" }]);
  expect(orders.get("blocked")?.state).toBe("awaiting_payment");
});

it("does not accept a debit for a different credit or amount", () => {
  const invoice = orders.create({ id: "audit", optedIn: true, recipient: "fixture", amountAud: "12.50", prompt: "Audit." });
  const base = { reference: invoice.invoiceId, amountCents: 1250, receivedAt: 1700000000000 };
  expect(orders.reconcileBankStatement([{ ...base, kind: "credit", statementId: "credit" }]))
    .toMatchObject([{ outcome: "matched" }]);
  expect(orders.reconcileBankStatement([
    { ...base, kind: "credit", statementId: "second" },
    { ...base, kind: "debit", statementId: "wrong", reversesStatementId: "other" },
    { ...base, kind: "debit", statementId: "short", reversesStatementId: "credit", amountCents: 100 },
  ]).map(row => row.outcome)).toEqual(["duplicate", "conflict", "conflict"]);
  expect(orders.get("audit")?.state).toBe("queued");
});

it("holds an exact credit for review when earlier unresolved credits exist", () => {
  const invoice = orders.create({ id: "audit", optedIn: true, recipient: "fixture", amountAud: "12.50", prompt: "Audit." });
  const base = { kind: "credit" as const, reference: invoice.invoiceId, receivedAt: 1700000000000 };
  expect(orders.reconcileBankStatement([{ ...base, statementId: "short", amountCents: 1200 }]))
    .toMatchObject([{ outcome: "partial" }]);
  expect(orders.reconcileBankStatement([{ ...base, statementId: "full", amountCents: 1250 }]))
    .toMatchObject([{ outcome: "conflict" }]);
  expect(orders.get("audit")?.state).toBe("awaiting_payment");
  expect(withFinance(f => f.budget().revenueCents)).toBe(0);
});

it("requires independent account and currency evidence before unattended settlement", () => {
  const invoice = orders.create({ id: "verified", optedIn: true, recipient: "fixture", amountAud: "12.50", prompt: "Audit." });
  const entry = { kind: "credit" as const, statementId: "bank-verified", reference: invoice.invoiceId,
    amountCents: 1250, receivedAt: 1700000000000, currency: "AUD", destination: "wrong-account" };
  const provider = { read: (id: string) => id === "bank-verified" ? entry : null };
  expect(() => orders.reconcileVerifiedBankStatement(provider, ["bank-verified"])).toThrow("account");
  expect(orders.get("verified")?.state).toBe("awaiting_payment");
  const destination = bankAccountFingerprint("032001", "123456");
  entry.destination = destination;
  expect(orders.reconcileVerifiedBankStatement(provider, ["bank-verified"]))
    .toMatchObject([{ outcome: "matched", settlement: "unattended" }]);
  expect(orders.get("verified")?.state).toBe("queued");
});

it("imports and reports supervised evidence through the local order command", async () => {
  const { createConfiguredAgent } = await import("../local-config.js");
  const { runOrders } = await import("../order-operations.js");
  await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Prepare reports.", openRouterKey: "fixture" });
  const { orderOperations } = await import("../order-operations.js");
  const issued = await orderOperations("alpha").issue({ id: "command", optedIn: true, recipient: "fixture", amountAud: "12.50", prompt: "Audit." });
  const file = path.join(home, "statement.json");
  fs.writeFileSync(file, JSON.stringify([{ kind: "credit", statementId: "command-bank", reference: issued.invoiceId,
    amountCents: 1250, receivedAt: 1700000000000 }]));
  expect(await runOrders("alpha", ["reconcile-statement", file])).toMatchObject([{ outcome: "matched", settlement: "supervised" }]);
  expect(await runOrders("alpha", ["statement-history"])).toMatchObject([{ outcome: "matched", settlement: "supervised" }]);
});

it("rejects a debit dated before its credit", () => {
  const invoice = orders.create({ id: "audit", optedIn: true, recipient: "fixture", amountAud: "12.50", prompt: "Audit." });
  const base = { reference: invoice.invoiceId, amountCents: 1250 };
  orders.reconcileBankStatement([{ ...base, kind: "credit", statementId: "credit", receivedAt: 1700000000000 }]);
  expect(orders.reconcileBankStatement([{ ...base, kind: "debit", statementId: "debit",
    reversesStatementId: "credit", receivedAt: 1699999999000 }])).toMatchObject([{ outcome: "conflict" }]);
  expect(orders.get("audit")?.state).toBe("queued");
});

it("cannot reuse a recorded reversal debit as another invoice's credit", () => {
  const a = orders.create({ id: "first", optedIn: true, recipient: "fixture", amountAud: "12.50", prompt: "Audit." });
  const b = orders.create({ id: "second", optedIn: true, recipient: "fixture", amountAud: "12.50", prompt: "Audit." });
  const base = { reference: a.invoiceId, amountCents: 1250, receivedAt: 1700000000000 };
  orders.reconcileBankStatement([{ ...base, kind: "credit", statementId: "credit" }]);
  orders.reconcileBankStatement([{ ...base, kind: "debit", statementId: "debit", reversesStatementId: "credit" }]);
  expect(() => orders.settle("second", { statementId: "debit", amountCents: 1250, receivedAt: 1700000000000 })).toThrow();
  expect(orders.get("second")?.state).toBe("awaiting_payment");
  expect(withFinance(f => f.exactPayment({ reference: b.invoiceId, agent: "alpha", amountCents: 1250 }))).toBeUndefined();
});

it("blocks a paid report whose saved approved catalog inputs changed before release", () => {
  const invoice = orders.create({ id: "catalog", optedIn: true, recipient: "fixture",
    amountAud: "299", prompt: "Compare approved exports.",
    catalog: { before: '{"SKU-1":100}', after: '{"SKU-1":125}', maxDirectCostAud: "10" } });
  pauseFleetForTest(true);
  orders.settle("catalog", { statementId: "catalog-bank", amountCents: 29900, receivedAt: 1700000000000 });
  pauseFleetForTest(false);
  db.prepare("UPDATE bank_report_orders SET catalogAfter=? WHERE id=?").run('{"SKU-1":999}', "catalog");
  expect(() => orders.enqueue("catalog")).toThrow(/approved|catalog|inputs|report/i);
  expect(orders.get("catalog")?.state).toBe("paid");
  expect(invoice.invoiceId).toBeTruthy();
});

it("replays settlement through the order service and blocks stale inputs and reversed work at execution", async () => {
  const { createConfiguredAgent, agentDirectory } = await import("../local-config.js");
  const { orderOperations, reportJobExecutionBlock } = await import("../order-operations.js");
  await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Prepare reports.", openRouterKey: "fixture" });
  const service = orderOperations("alpha");
  const invoice = await service.issue({ id: "catalog", optedIn: true, recipient: "fixture",
    amountAud: "299", prompt: "Compare approved exports.",
    catalog: { before: '{"SKU-1":100}', after: '{"SKU-1":125}', maxDirectCostAud: "10" } });
  const payment = { statementId: "catalog-bank", amountCents: 29900, receivedAt: 1700000000000 };
  const results = await Promise.all([service.settle("catalog", payment), service.settle("catalog", payment)]);
  expect(results).toMatchObject([{ state: "queued", jobId: invoice.invoiceId }, { state: "queued", jobId: invoice.invoiceId }]);
  expect(reportJobExecutionBlock("alpha", invoice.invoiceId)).toBeUndefined();
  const file = new Database(path.join(agentDirectory("alpha"), "bank-orders.db"));
  try {
    file.prepare("UPDATE bank_report_orders SET catalogAfter=? WHERE id=?").run('{"SKU-1":999}', "catalog");
    expect(reportJobExecutionBlock("alpha", invoice.invoiceId)).toMatch(/approved catalog inputs/);
    file.prepare("UPDATE bank_report_orders SET catalogAfter=? WHERE id=?").run('{"SKU-1":125}', "catalog");
  } finally {
    file.close();
  }
  await service.reverse("catalog", "Fixture reversal.");
  expect(reportJobExecutionBlock("alpha", invoice.invoiceId)).toMatch(/reversed|settlement/);
  await expect(service.settle("catalog", payment)).rejects.toThrow();
});

it("does not reuse a reversed debit as another receipt or adjustment", () => {
  const invoice = orders.create({ id: "audit", optedIn: true, recipient: "fixture", amountAud: "12.50", prompt: "Audit." });
  const base = { reference: invoice.invoiceId, amountCents: 1250, receivedAt: 1700000000000 };
  orders.reconcileBankStatement([{ ...base, kind: "credit", statementId: "credit" }]);
  expect(orders.reconcileBankStatement([{ ...base, kind: "debit", statementId: "debit",
    reversesStatementId: "credit", receivedAt: 1700000001000 }])).toMatchObject([{ outcome: "reversed" }]);
  withFinance(finance => {
    expect(() => finance.confirm({ ...base, reference: "other", agent: "alpha", statementId: "debit" })).toThrow();
    expect(() => finance.recordCardAdjustment({ reference: "other", statementId: "debit", refundCents: 1,
      feeCents: 0, receivedAt: base.receivedAt, evidence: "fixture" })).toThrow();
  });
});

it("prevents a receipt ID from becoming a reversed debit", () => {
  const invoice = orders.create({ id: "audit", optedIn: true, recipient: "fixture", amountAud: "12.50", prompt: "Audit." });
  const base = { reference: invoice.invoiceId, amountCents: 1250, receivedAt: 1700000000000 };
  orders.reconcileBankStatement([{ ...base, kind: "credit", statementId: "credit" }]);
  withFinance(finance => finance.confirm({ ...base, reference: "other", agent: "alpha", statementId: "other-credit" }));
  expect(orders.reconcileBankStatement([{ ...base, kind: "debit", statementId: "other-credit",
    reversesStatementId: "credit", receivedAt: 1700000001000 }])).toMatchObject([{ outcome: "conflict" }]);
});
