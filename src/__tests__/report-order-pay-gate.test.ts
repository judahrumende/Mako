import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createOrderStore, type OrderJobs } from "../orders.js";
import { withFinance } from "../manual-finance.js";

const actions = ["settle-exact", "settle-short", "enqueue", "reverse"] as const;
type Action = typeof actions[number];

function traces(length: number): Action[][] {
  let result: Action[][] = [[]];
  for (let step = 0; step < length; step++) {
    result = result.flatMap(prefix => actions.map(action => [...prefix, action]));
  }
  return result;
}

let home: string;
let db: Database.Database;
let orders: ReturnType<typeof createOrderStore>;
let queueCalls: Array<{ key: string; prompt: string; paid: boolean; reversed: boolean; amountCents?: number }>;
let expectedOrders: Map<string, { id: string; prompt: string }>;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "report-order-pay-gate-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  db = new Database(path.join(home, "orders.db"));
  withFinance(finance => finance.saveBank({
    name: "Fixture Owner", bsb: "032001", accountNumber: "123456",
  }));
  queueCalls = [];
  expectedOrders = new Map();
  const jobs: OrderJobs = {
    enqueue(key, prompt) {
      const receipt = withFinance(finance => finance.receipts("alpha")
        .find(candidate => candidate.reference === key));
      const reversed = withFinance(finance => finance.reversed("alpha").has(key));
      queueCalls.push({ key, prompt, paid: !!receipt, reversed, amountCents: receipt?.amountCents });
      return key;
    },
    get: () => undefined,
  };
  orders = createOrderStore(db, "alpha", jobs);
});

afterEach(() => {
  db.close();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

it("never enqueues an unpaid, short-paid, or reversed report across every four-action trace", () => {
  const tracesToCheck = traces(4);
  for (let index = 0; index < tracesToCheck.length; index++) {
    const id = `trace-${index}`;
    const prompt = `Prepare report ${id}.`;
    const invoice = orders.create({
      id, optedIn: true, recipient: "fixture-customer", amountAud: "12.50",
      prompt,
    });
    expectedOrders.set(invoice.invoiceId, { id, prompt });
    const actionTrace = tracesToCheck[index]!;
    for (const action of actionTrace) {
      try {
        apply(action, id);
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        expect([
          "The Westpac deposit must match the invoice total.",
          "Confirm the bank payment before queuing.",
          "The invoice has no confirmed deposit.",
          "This payment has been reversed. Issue a new invoice if needed.",
        ]).toContain(message);
      }
    }
  }

  expect(tracesToCheck).toHaveLength(4 ** 4);
  expect(queueCalls.length).toBeGreaterThan(0);
  expect(queueCalls.every(call => {
    const expected = expectedOrders.get(call.key);
    return expected !== undefined && call.prompt === expected.prompt && call.paid &&
      !call.reversed && call.amountCents === 1_250;
  })).toBe(true);
});

function apply(action: Action, id: string): void {
  switch (action) {
    case "settle-exact":
      orders.settle(id, {
        statementId: `bank-${id}`, amountCents: 1_250, receivedAt: 1_700_000_000_000,
      });
      return;
    case "settle-short":
      orders.settle(id, {
        statementId: `short-${id}`, amountCents: 1_200, receivedAt: 1_700_000_000_000,
      });
      return;
    case "enqueue":
      orders.enqueue(id);
      return;
    case "reverse":
      orders.reverse(id, "Generated trace reversal.");
      return;
  }
}
