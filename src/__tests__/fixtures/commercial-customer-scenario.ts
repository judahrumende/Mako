import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { expect, vi } from "vitest";
import { withFinance } from "../../manual-finance.js";
import { salesOrderHistory } from "../../sales.js";
import type { BusinessSalesFixture } from "./business-sales-fixture.js";

export function currentUtcMonthWindow(now: Date) {
  const currentUtcDate = now.toISOString().slice(0, 10);
  const monitoringMonth = currentUtcDate.slice(0, 7);
  const previousMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
  const previousMonitoringMonth = previousMonth.toISOString().slice(0, 7);
  const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const nextMonitoringMonth = nextMonth.toISOString().slice(0, 7);
  return { currentUtcDate, monitoringMonth, previousMonitoringMonth, nextMonitoringMonth };
}

export async function exerciseCustomerOrders(fixture: BusinessSalesFixture) {
  // The journey spans several real minutes. Freeze only Date so its valid
  // current-month offer cannot age during a UTC month rollover; real timers,
  // request timeouts and browser polling continue normally.
  // Start on a whole second so reply timestamps stay in the selected UTC month.
  const scenarioNow = Math.ceil(Date.now() / 1000) * 1000;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(scenarioNow);
  try {
    return await exerciseCustomerOrdersAtFixedClock(fixture);
  } finally {
    vi.useRealTimers();
  }
}

async function exerciseCustomerOrdersAtFixedClock(fixture: BusinessSalesFixture) {
  const { page, key, customer, post, payment, state, acceptance, repeatReplies, home } = fixture;
  const { currentUtcDate, monitoringMonth, previousMonitoringMonth, nextMonitoringMonth } = currentUtcMonthWindow(new Date());
    fixture.received = true;
    fixture.firstAt = new Date().toISOString();
    expect((await post({ action: "check-replies" })).status).toBe(200);
    expect((await post({ action: "check-replies" })).status).toBe(200);
    const current = await state();
    const lead = current.leads.find((item: { enquiry: unknown }) => item.enquiry);
    expect(lead.stage).toBe("found");
    expect(lead.enquiry.from).toBe(customer);
    expect(current.leads.filter((item: { enquiry: unknown }) => item.enquiry)).toHaveLength(1);
    expect((await post({ action: "qualify", id: lead.id, email: customer, consent: "Customer requested information", approved: false })).status).toBe(400);
    expect((await post({ action: "qualify", id: lead.id, email: customer, consent: "Customer requested information", approved: true })).status).toBe(200);
    const draft = await (await post({ action: "draft", id: lead.id })).json();
    expect((await post({ action: "send", id: draft.id, approved: false })).status).toBe(400);
    expect(fixture.sends).toBe(0);
    expect((await post({ action: "record-demand-evidence", kind: "conversation", leadId: lead.id,
      evidence: "Buyer requested the fixed scope and has a pending supplier update.", approved: true })).status).toBe(200);
    expect((await state()).experiments[0].conversations).toBe(1);
    fixture.uncertain = true;
    expect((await post({ action: "send", id: draft.id, approved: true, qualifiedQuote: true })).status).toBe(400);
    expect((await post({ action: "send", id: draft.id, approved: true })).status).toBe(400);
    expect(fixture.sends).toBe(1);
    expect((await post({ action: "check-sent", id: draft.id })).status).toBe(200);
    const final = await state();
    expect(final.leads.find((item: { id: string }) => item.id === lead.id).messages[0].state).toBe("sent");
    expect(final.business.pending).toBeNull();
    expect(final.business.reservedMills).toBe(2010);
    expect(final.business.reportedMills).toBe(2008);
    expect(final.experiments[0]).toMatchObject({ offers: 1, accepted: 0, paidCustomers: 0 });
    expect(JSON.stringify(final)).not.toContain(key);
    expect(JSON.stringify(final)).not.toContain(fixture.signedId);
    expect(fs.statSync(path.join(home, "business-mcp.json")).mode & 0o077).toBe(0);
    fixture.uncertain = false;
    fixture.accepted = true;
    fixture.acceptanceAt = new Date().toISOString();
    await post({ action: "check-replies" });
    expect((await state()).leads.find((item: { id: string }) => item.id === lead.id).replies).toHaveLength(1);
    const invoice = await (await post({ action: "invoice", id: lead.id, replyId: acceptance().message_id,
      approved: true, approvedFiles: true, before: "sku,unit_price\nABC,10.00", after: "sku,unit_price\nABC,12.50" })).json();
    expect(invoice).toMatchObject({ state: "awaiting_payment", amountCents: 29900 });
    expect((await state()).experiments[0]).toMatchObject({ offers: 1, accepted: 1, paidCustomers: 0 });
    const invoiceDraft = (await state()).leads.find((item: { id: string }) => item.id === lead.id).messages.at(-1);
    expect((await post({ action: "send", id: invoiceDraft.id, approved: true })).status).toBe(200);
    expect((await post({ action: "draft-delivery", id: lead.id })).status).toBe(400);
    expect((await payment({ action: "confirm", id: invoice.id, statementId: "fixture-bank", amount: "298.00", date: currentUtcDate, confirmed: true })).status).toBe(400);
    expect((await payment({ action: "confirm", id: invoice.id, statementId: "fixture-bank", amount: "299.00", date: currentUtcDate, confirmed: true })).status).toBe(200);
    const delivery = await (await post({ action: "draft-delivery", id: lead.id })).json();
    expect(delivery.body).toContain("ABC,10.00,12.50");
    expect((await post({ action: "send", id: delivery.id, approved: true })).status).toBe(200);
    expect((await state()).orders[0].state).toBe("delivered");
    expect(fixture.sends).toBe(3);
    expect(withFinance(finance => finance.budget()).revenueCents).toBe(29900);
    // Recreate the legacy schema after the first delivered order, then check migration.
    const legacy = new Database(path.join(home, "sales.db"));
    legacy.pragma("foreign_keys = OFF");
    legacy.exec("ALTER TABLE sales_messages DROP COLUMN orderId; ALTER TABLE sales_messages DROP COLUMN repeatOffer; DROP TABLE sales_orders");
    legacy.close();
    const legacyBytes = fs.readFileSync(path.join(home, "sales.db"));
    expect(salesOrderHistory()).toEqual([{ leadId: lead.id, orderId: invoice.id, replyId: acceptance().message_id, kind: "audit", period: null }]);
    expect(fs.readFileSync(path.join(home, "sales.db"))).toEqual(legacyBytes);
    const initialTerms = { action: "invoice", id: lead.id, replyId: acceptance().message_id, approved: true, approvedFiles: true,
      before: "sku,unit_price\nABC,10.00", after: "sku,unit_price\nABC,12.50" };
    expect((await (await post(initialTerms)).json()).id).toBe(invoice.id);
    expect((await post({ ...initialTerms, after: "sku,unit_price\nABC,13.00" })).status).toBe(400);
    const appendReply = async (id: string, text: string) => {
      if (vi.isFakeTimers()) vi.setSystemTime(Date.now() + 10);
      else await new Promise(resolve => setTimeout(resolve, 10));
      repeatReplies.push({ ...acceptance(), message_id: id, extracted_text: text, timestamp: new Date().toISOString() });
      const r = await post({ action: "check-replies" });
      expect(r.status, await r.text()).toBe(200);
    };
    await appendReply("<repeat-request@example.net>", "Please quote one prepaid monitoring month.");
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    const card = page.locator(`[data-lead-id="${lead.id}"]`);
    await expect.poll(async () => await card.getByText("Prepare a repeat offer", { exact: true }).count()).toBe(1);
    if (!await card.evaluate(node => (node as HTMLDetailsElement).open)) await card.locator(":scope > summary").click();
    await card.getByText("Prepare a repeat offer", { exact: true }).click();
    const offerForm = card.locator("form").filter({ has: page.getByRole("button", { name: "Prepare repeat offer draft" }) });
    await offerForm.locator("select[name=offer]").selectOption("monitoring");
    await offerForm.getByLabel("Monitoring month (UTC)").fill(monitoringMonth);
    await offerForm.getByLabel("The buyer requested another offer.").check();
    await offerForm.getByRole("button", { name: "Prepare repeat offer draft" }).click();
    await expect.poll(async () => (await state()).leads.find((item: { id: string }) => item.id === lead.id).messages.at(-1).repeatOffer).toBeTruthy();
    const offerDraft = await (await post({ action: "draft-repeat", id: lead.id, offer: "monitoring", period: monitoringMonth, approved: true })).json();
    expect(offerDraft.body).toContain("249.00");
    expect((await post({ action: "send", id: offerDraft.id, approved: true })).status).toBe(200);
    // A dispatched offer cannot be returned as a new draft on a repeated request.
    expect((await post({ action: "draft-repeat", id: lead.id, offer: "monitoring", period: monitoringMonth, approved: true })).status).toBe(400);
    await appendReply("<repeat-accept@example.net>", `We accept one prepaid monitoring comparison for ${monitoringMonth} at AUD 249.`);
    const monitoring = { ...initialTerms, offer: "monitoring", period: monitoringMonth, replyId: "<repeat-accept@example.net>" };
    expect((await post(monitoring)).status).toBe(400);
    const freshMonitoring = { ...monitoring, before: "sku,unit_price\nABC,12.50", after: "sku,unit_price\nABC,13.50" };
    const acceptedAt = new Date();
    const nextMonth = Date.UTC(acceptedAt.getUTCFullYear(), acceptedAt.getUTCMonth() + 1, 1);
    const priorOrders = salesOrderHistory();
    vi.setSystemTime(nextMonth);
    try {
      expect((await post(freshMonitoring)).status).toBe(400);
      expect(salesOrderHistory()).toEqual(priorOrders);
    } finally {
      vi.setSystemTime(acceptedAt);
    }
    const second = await (await post(freshMonitoring)).json();
    expect(second).toMatchObject({ amountCents: 24900, state: "awaiting_payment" });
    expect(second.id).not.toBe(invoice.id);
    expect((await (await post(freshMonitoring)).json()).id).toBe(second.id);
    expect((await post({ ...freshMonitoring, period: previousMonitoringMonth })).status).toBe(400);
    expect((await post({ ...freshMonitoring, period: nextMonitoringMonth })).status).toBe(400);
    expect((await post({ action: "draft-delivery", id: lead.id })).status).toBe(400);
    expect((await post({ action: "draft-delivery", id: lead.id, orderId: second.id })).status).toBe(400);
    const secondInvoiceDraft = (await state()).leads.find((item: { id: string }) => item.id === lead.id).messages.at(-1);
    expect(secondInvoiceDraft.orderId).toBe(second.id);
    expect((await post({ action: "send", id: secondInvoiceDraft.id, approved: true })).status).toBe(200);
    expect((await payment({ action: "confirm", id: second.id, statementId: "second-bank", amount: "249.00", date: currentUtcDate, confirmed: true })).status).toBe(200);
    const secondDelivery = await (await post({ action: "draft-delivery", id: lead.id, orderId: second.id })).json();
    expect(secondDelivery).toMatchObject({ orderId: second.id });
    expect(secondDelivery.body).toContain("ABC,12.50,13.50");
    expect((await post({ action: "send", id: secondDelivery.id, approved: true })).status).toBe(200);
    expect((await state()).orders.filter((order: { state: string }) => order.state === "delivered")).toHaveLength(2);
    expect((await state()).leads.filter((item: { email: string }) => item.email === customer)).toHaveLength(1);
    expect(salesOrderHistory()).toHaveLength(2);
    expect(withFinance(finance => finance.budget()).revenueCents).toBe(54800);
  return { lead, invoice, second, initialTerms, freshMonitoring, appendReply };
}
export type CustomerScenario = Awaited<ReturnType<typeof exerciseCustomerOrders>>;
