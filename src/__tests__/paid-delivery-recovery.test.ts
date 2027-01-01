import Database from "better-sqlite3";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { salesTick } from "../dashboard/sales-service.js";
import { runOrders } from "../order-operations.js";
import { recordSalesReply } from "../sales.js";
import { createBusinessSalesFixture } from "./fixtures/business-sales-fixture.js";

const receiptId = "<sent-3@example.net>";

// Stops at the crash boundary: the provider accepted the report and Sales saved
// the exact receipt, but the paid order never recorded its delivery.
async function interruptedDelivery() {
  const fixture = await createBusinessSalesFixture();
  const { post, payment, state, customer, home } = fixture;
  try {
    const ok = async (response: Response) => {
      const body = await response.json();
      expect(response.status, JSON.stringify(body)).toBe(200);
      return body;
    };
    const ordersDb = <T>(action: (db: Database.Database) => T) => {
      const db = new Database(path.join(home, "agents/chief-of-staff/bank-orders.db"));
      try { return action(db); } finally { db.close(); }
    };
    await ok(await post({ action: "connect-business", key: fixture.key }));
    await ok(await post({ action: "configure-business", market: "Australia", allowance: "2.50", enabled: true, approved: true }));
    await ok(await post({ action: "restart-demand-test", hypothesis: "Australian supplier audits", market: "Australia",
      channel: "introductions", timeLimitMinutes: 360, lossLimitAud: "10.00", usdRateCents: 160, fxEvidence: "Fixture rate", approved: true }));
    // This fixture omits the inbox expiry on creation, so recovery confirms it.
    await post({ action: "provision-business-inbox", approved: true });
    fixture.replacementCharge = "0";
    await ok(await post({ action: "recover-business-inbox" }));
    const { lead } = await ok(await post({ action: "add-lead", organization: "Buyer", sourceUrl: "https://buyer.example.net/",
      evidence: "Buyer requested an audit" }));
    await ok(await post({ action: "qualify", id: lead.id, email: customer, consent: "Buyer requested the audit", approved: true }));
    await ok(await post({ action: "record-demand-evidence", kind: "conversation", leadId: lead.id,
      evidence: "Buyer requested the fixed audit", approved: true }));
    const quote = await ok(await post({ action: "draft", id: lead.id }));
    await ok(await post({ action: "send", id: quote.id, approved: true, qualifiedQuote: true }));
    expect(recordSalesReply(lead.id, { id: "accept", from: customer, text: "We accept the AUD 299 audit.", receivedAt: Date.now() })).toBe(true);
    const order = await ok(await post({ action: "invoice", id: lead.id, replyId: "accept", approved: true, approvedFiles: true,
      before: "sku,unit_price\nABC,10.00", after: "sku,unit_price\nABC,12.50" }));
    const messages = async () => (await state()).leads.find((item: { id: string }) => item.id === lead.id).messages;
    await ok(await post({ action: "send", id: (await messages()).at(-1).id, approved: true }));
    await ok(await payment({ action: "confirm", id: order.id, statementId: "bank", amount: "299.00",
      date: new Date().toISOString().slice(0, 10), confirmed: true }));
    const delivery = await ok(await post({ action: "draft-delivery", id: lead.id, orderId: order.id }));
    ordersDb(db => db.exec(`CREATE TRIGGER lose_receipt BEFORE UPDATE OF deliveryReceipt ON bank_report_orders
      BEGIN SELECT RAISE(ABORT, 'fixture write failure'); END`));
    expect((await post({ action: "send", id: delivery.id, approved: true })).status).toBe(400);
    const saved = () => ordersDb(db => db.prepare<[string], { connectorId: string; deliveryReceipt: string | null }>(
      "SELECT connectorId,deliveryReceipt FROM bank_report_orders WHERE id=?").get(order.id));
    expect((await messages()).at(-1)).toMatchObject({ id: delivery.id, kind: "delivery", state: "sent", providerId: receiptId });
    expect(saved()).toEqual({ connectorId: "manual", deliveryReceipt: null });
    expect(fixture.sends).toBe(3);

    // From here the mailbox is unreachable. Recovery must use saved evidence.
    const providerCalls = { count: 0 };
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.hostname === "127.0.0.1") return fixture.actualFetch(input, init);
      providerCalls.count++;
      throw new Error("Fixture provider is offline.");
    });
    return { ...fixture, close: fixture.close, sends: () => fixture.sends, order, delivery, saved, ordersDb, providerCalls,
      orderState: async () => (await state()).orders.find((item: { id: string }) => item.id === order.id).state,
      restoreWrites: () => ordersDb(db => db.exec("DROP TRIGGER lose_receipt")) };
  } catch (error) {
    await fixture.close();
    throw error;
  }
}

it("repairs a paid delivery from its saved receipt when sent mail is checked", async () => {
  const run = await interruptedDelivery();
  try {
    const check = () => run.post({ action: "check-sent", id: run.delivery.id });
    expect((await check()).status).toBe(400);
    expect(run.saved()?.deliveryReceipt).toBeNull();
    run.restoreWrites();
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await check();
      const body = await response.json();
      expect(response.status, JSON.stringify(body)).toBe(200);
      expect(body).toMatchObject({ id: receiptId, threadId: "first-thread" });
      expect(run.saved()).toEqual({ connectorId: "manual", deliveryReceipt: receiptId });
    }
    expect(await run.orderState()).toBe("delivered");
    expect((await run.post({ action: "send", id: run.delivery.id, approved: true })).status).toBe(400);
    expect(run.sends()).toBe(3);
  } finally { await run.close(); }
}, 30_000);

it("makes no provider call while checking a saved sent delivery", async () => {
  const run = await interruptedDelivery();
  try {
    run.restoreWrites();
    expect((await run.post({ action: "check-sent", id: run.delivery.id })).status).toBe(200);
    expect(run.providerCalls.count).toBe(0);
  } finally { await run.close(); }
}, 30_000);

it("repairs a paid delivery on the normal sales tick without the mailbox", async () => {
  const run = await interruptedDelivery();
  try {
    await salesTick();
    expect(run.saved()?.deliveryReceipt).toBeNull();
    run.restoreWrites();
    await salesTick();
    await salesTick();
    expect(run.saved()).toEqual({ connectorId: "manual", deliveryReceipt: receiptId });
    expect(await run.orderState()).toBe("delivered");
    expect(run.sends()).toBe(3);
  } finally { await run.close(); }
}, 30_000);

it("never offers a dispatched report for another manual send", async () => {
  const run = await interruptedDelivery();
  try {
    const prepare = () => run.payment({ action: "prepare-delivery", id: run.order.id });
    const salesDb = new Database(path.join(run.home, "sales.db"));
    try {
      for (const state of ["sending", "unconfirmed"]) {
        salesDb.prepare("UPDATE sales_messages SET state=? WHERE id=?").run(state, run.delivery.id);
        const held = await prepare();
        expect(held.status).toBe(400);
        expect(await held.text()).not.toContain("beforeCents");
        await expect(runOrders("chief-of-staff", ["prepare-delivery", run.order.id])).rejects.toThrow("Check the original mailbox");
      }
      salesDb.prepare("UPDATE sales_messages SET state='sent' WHERE id=?").run(run.delivery.id);
    } finally { salesDb.close(); }
    // The receipt still cannot be written, so the report stays withheld.
    expect((await prepare()).status).toBe(400);
    expect(run.saved()?.deliveryReceipt).toBeNull();
    run.restoreWrites();
    await expect(runOrders("chief-of-staff", ["prepare-delivery", run.order.id])).rejects.toThrow("already delivered");
    expect(run.saved()?.deliveryReceipt).toBe(receiptId);
    expect(run.providerCalls.count).toBe(0);
    expect(run.sends()).toBe(3);
  } finally { await run.close(); }
}, 30_000);

it("holds a sent delivery whose payment was reversed", async () => {
  const run = await interruptedDelivery();
  try {
    expect((await run.payment({ action: "reverse", id: run.order.id, reason: "Fixture refund", confirmed: true })).status).toBe(200);
    run.restoreWrites();
    await salesTick();
    expect((await run.post({ action: "check-sent", id: run.delivery.id })).status).toBe(400);
    expect((await run.payment({ action: "prepare-delivery", id: run.order.id })).status).toBe(400);
    expect(run.saved()?.deliveryReceipt).toBeNull();
    expect(await run.orderState()).toBe("reversed");
    expect(run.sends()).toBe(3);
  } finally { await run.close(); }
}, 30_000);

it("holds conflicting receipts and mismatched recipients", async () => {
  const run = await interruptedDelivery();
  try {
    const held = async () => {
      await salesTick();
      expect((await run.post({ action: "check-sent", id: run.delivery.id })).status).toBe(400);
      expect((await run.payment({ action: "prepare-delivery", id: run.order.id })).status).toBe(400);
    };
    run.restoreWrites();
    const setRecipient = (value: string) => run.ordersDb(db =>
      db.prepare("UPDATE bank_report_orders SET recipient=? WHERE id=?").run(value, run.order.id));
    setRecipient("other@example.net");
    await held();
    expect(run.saved()?.deliveryReceipt).toBeNull();
    run.ordersDb(db => db.prepare("UPDATE bank_report_orders SET recipient=?,deliveryReceipt='other-receipt' WHERE id=?")
      .run(run.customer, run.order.id));
    await held();
    expect(run.saved()?.deliveryReceipt).toBe("other-receipt");
    expect(run.sends()).toBe(3);
  } finally { await run.close(); }
}, 30_000);
