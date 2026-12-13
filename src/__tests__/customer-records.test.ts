import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { withFinance } from "../manual-finance.js";
import { salesService } from "../dashboard/sales-service.js";
import { addSalesLead, claimSalesMail, finishSalesMail, qualifySalesLead, recordSalesReply, salesLead, salesOutcomes } from "../sales.js";
import { customerRecords } from "../customer-records.js";
import { orderOperations } from "../order-operations.js";
import { growthService } from "../commerce/growth-service.js";

let home: string;
beforeEach(async () => {
  home = mkdtempSync(path.join(tmpdir(), "customer-records-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Review orders.", openRouterKey: "fixture" });
  withFinance(finance => {
    finance.saveBank({ name: "Fixture", bsb: "123456", accountNumber: "123456789" });
    finance.saveBusinessIdentity({ name: "Fixture", abn: "51824753556", contact: "owner@example.net", gst: "not-registered", approved: true });
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

async function issue(name: string) {
  const { lead } = addSalesLead({ organization: name, sourceUrl: `https://${name}.example.org`, evidence: "Private referral" });
  const email = `${name}@example.org`;
  qualifySalesLead(lead.id, email, "Requested an offer");
  const replyId = `reply-${name}`;
  recordSalesReply(lead.id, { id: replyId, from: email, receivedAt: Date.now(), text: `${name} accepts AUD 299` });
  await salesService({ action: "invoice", id: lead.id, replyId, approved: true, approvedFiles: true,
    before: `sku,unit_price\n${name},10`, after: `sku,unit_price\n${name},12` });
  const [order] = salesLead(lead.id).orderHistory;
  if (!order.inputFingerprint) throw new Error("Missing approved inputs");
  return { actor: { kind: "customer", leadId: lead.id, email } as const,
    key: { leadId: lead.id, orderId: order.orderId }, fingerprint: order.inputFingerprint };
}

it("counts two linked contacts and one independent buyer as two customers after delivery acceptance", async () => {
  const first = await issue("first");
  const linked = await issue("linked");
  const independent = await issue("independent");
  await salesService({ action: "link-demand-organization", leadId: linked.key.leadId,
    organizationId: first.key.leadId, evidence: "Verified registry number", approved: true });
  const reports = orderOperations("chief-of-staff");
  for (const buyer of [first, linked, independent]) {
    const { orderId, leadId } = buyer.key;
    await reports.settle(orderId, { statementId: `payment-${leadId}`, amountCents: 29900, receivedAt: Date.now() - 1 });
    await reports.prepareDelivery(orderId);
    await reports.recordDelivery(orderId, `receipt-${leadId}`);
    const accept = (customerId: string) => growthService({ action: "accept", id: orderId, customerId,
      evidence: "Buyer accepted the report", deliveryCostCents: 0, approved: true });
    if (buyer === linked) expect(() => accept("another")).toThrow(/same organization/);
    accept(buyer === independent ? "independent" : "shared");
    await expect(salesService()).resolves.toMatchObject({ customers: buyer === independent ? 2 : 1 });
  }
  recordSalesReply(first.key.leadId, { id: "opt-out", from: first.actor.email, text: "Unsubscribe", receivedAt: Date.now() });
  await expect(salesService()).resolves.toMatchObject({ customers: 2 });
  await expect(salesService({ action: "qualify", id: first.key.leadId, email: first.actor.email,
    consent: "Original referral", approved: true })).rejects.toThrow(/opted out/);
});

it("binds the issued order, acceptance and approved exports to the same customer", async () => {
  const a = await issue("alpha");
  const b = await issue("beta");
  for (const [own, other] of [[a, b], [b, a]]) {
    const records = customerRecords(own.actor);
    const order = await records.order(own.key);
    expect(order).toMatchObject({ ...own.key, amountCents: 29900, inputFingerprint: own.fingerprint,
      acceptance: { from: own.actor.email, text: `${own.actor.email.split("@")[0]} accepts AUD 299` } });
    expect(JSON.stringify(order)).not.toMatch(/123456789|Private referral|owner@example/);
    await expect(records.order(other.key)).rejects.toThrow("Record unavailable");
    await expect(records.order({ ...own.key, orderId: other.key.orderId })).rejects.toThrow("Record unavailable");
    await expect(customerRecords({ ...own.actor, email: other.actor.email }).order(own.key)).rejects.toThrow("Record unavailable");
  }
});

it("exports only the delivered file with its matching source and active payment", async () => {
  const a = await issue("alpha");
  const b = await issue("beta");
  const records = customerRecords(a.actor);
  const file = { ...a.key, inputFingerprint: a.fingerprint };
  const reports = orderOperations("chief-of-staff");
  await expect(records.exportReport(file)).rejects.toThrow("Record unavailable");
  await reports.settle(a.key.orderId, { statementId: "alpha-payment", amountCents: 29900, receivedAt: Date.now() - 1 });
  await reports.prepareDelivery(a.key.orderId);
  await reports.recordDelivery(a.key.orderId, "receipt-alpha");
  expect(JSON.parse(await customerRecords(a.actor).exportReport(file))).toEqual([
    { sku: "alpha", beforeCents: 1000, afterCents: 1200 },
  ]);
  await expect(records.exportReport({ ...file, inputFingerprint: b.fingerprint })).rejects.toThrow("Record unavailable");
  await expect(customerRecords(b.actor).exportReport(file)).rejects.toThrow("Record unavailable");
  await reports.reverse(a.key.orderId, "Bank reversal");
  await expect(records.exportReport(file)).rejects.toThrow("Record unavailable");
});

it("rejects another buyer's complete order key even with a valid approved outcome", async () => {
  const a = await issue("alpha");
  const b = await issue("beta");
  const reports = orderOperations("chief-of-staff");
  for (const [own, other] of [[a, b], [b, a]]) {
    const { leadId, orderId } = other.key;
    await reports.settle(orderId, { statementId: `payment-${leadId}`, amountCents: 29900, receivedAt: Date.now() - 1 });
    await reports.prepareDelivery(orderId);
    await reports.recordDelivery(orderId, `receipt-${leadId}`);
    const outcome = { approved: true, requestId: `feedback-${leadId}`, kind: "feedback", evidence: "Buyer accepted", minutes: 0 };
    const records = customerRecords(own.actor);
    const before = salesOutcomes();
    await expect(records.recordOutcome(other.key, outcome)).rejects.toThrow("Record unavailable");
    await expect(records.recordOutcome({ leadId, orderId: "missing" }, outcome)).rejects.toThrow("Record unavailable");
    expect(salesOutcomes()).toEqual(before);
    await expect(salesService({ action: "record-outcome", id: leadId, orderId, ...outcome })).resolves.toMatchObject({ orderId });
  }
});

it("keeps a customer's reply bound to the original address even before an outgoing draft", () => {
  const { lead } = addSalesLead({ organization: "Alpha", sourceUrl: "https://alpha.example.org", evidence: "Referral" });
  qualifySalesLead(lead.id, "alpha@example.org", "Requested an offer");
  const reply = { id: "reply", from: "alpha@example.org", text: "Private request", receivedAt: Date.now() };
  expect(recordSalesReply(lead.id, reply)).toBe(true);
  expect(recordSalesReply(lead.id, reply)).toBe(false);
  expect(recordSalesReply(lead.id, { ...reply, id: "foreign", from: "beta@example.org", text: "unsubscribe" })).toBe(false);
  expect(() => qualifySalesLead(lead.id, "beta@example.org", "New contact")).toThrow();
  expect(salesLead(lead.id)).toMatchObject({ email: "alpha@example.org", replies: [reply] });
});

it("returns only the buyer's own sent correspondence without mailbox or draft details", async () => {
  const a = await issue("alpha");
  const b = await issue("beta");
  const records = customerRecords(a.actor);
  const [invoice] = salesLead(a.key.leadId).messages;
  const key = { ...a.key, messageId: invoice.id };
  await expect(records.message(key)).rejects.toThrow("Record unavailable");
  claimSalesMail(invoice.id, "sales@example.net", true);
  finishSalesMail(invoice.id, { id: "private-provider-id", threadId: "private-thread" });
  const sent = await records.message(key);
  expect(sent).toMatchObject({ id: invoice.id, kind: "invoice", body: invoice.body, sentAt: expect.any(Number) });
  expect(JSON.stringify(sent)).not.toMatch(/private-thread|private-provider-id|sales@example.net/);
  await expect(customerRecords(b.actor).message(key)).rejects.toThrow("Record unavailable");
  await expect(customerRecords(b.actor).message({ ...b.key, messageId: invoice.id })).rejects.toThrow("Record unavailable");
});
