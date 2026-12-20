import { expect } from "vitest";
import { withFinance } from "../../manual-finance.js";
import type { BusinessSalesFixture } from "./business-sales-fixture.js";
import type { CustomerScenario } from "./commercial-customer-scenario.js";

export async function exerciseCommercialFinance(fixture: BusinessSalesFixture, customerScenario: CustomerScenario) {
  const { origin, page, post, growth, state, acceptance } = fixture;
  const { lead, invoice, second } = customerScenario;
    withFinance(finance => finance.saveBudget({ seedCents: 2000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 }));
    expect(await (await growth()).json()).toMatchObject({ stage: 1, acceptedCents: 0, growthAvailableCents: 0 });
    await page.goto(`${origin}/finance?tab=growth`);
    const firstAcceptance = page.getByText(`Record acceptance · ${invoice.invoiceId} ·`, { exact: false });
    await firstAcceptance.click();
    const acceptForm = page.locator("form").filter({ has: page.getByRole("button", { name: "Record accepted delivery" }) }).filter({ visible: true });
    await acceptForm.getByLabel("Stable organization identifier").fill("fixture-distributor");
    await acceptForm.getByLabel("Customer acceptance evidence").fill("Fixture buyer confirmed report was correct.");
    await acceptForm.getByLabel("Actual direct cash cost (AUD cents)").fill("1000");
    await acceptForm.getByLabel("Actual GST included in original invoice (AUD cents, 0 if none)").fill("0");
    await acceptForm.getByLabel("Original invoice GST evidence").fill("Fixture original invoice not GST registered.");
    await acceptForm.getByLabel("I confirm these records and this exact action.").check();
    await acceptForm.getByRole("button", { name: "Record accepted delivery" }).click();
    await expect.poll(async () => (await (await growth()).json()).acceptedCents).toBe(29900);
    expect((await growth({ action: "accept", id: second.id, customerId: "different-organization",
      evidence: "Fixture proof", deliveryCostCents: 1000, approved: true })).status).toBe(400);
    expect((await growth({ action: "accept", id: second.id, customerId: "fixture-distributor",
      evidence: "Fixture proof", deliveryCostCents: 1000, legacyGstCents: 0,
      taxEvidence: "Fixture seller is not GST registered", approved: true })).status).toBe(200);
    expect((await growth({ action: "reconcile", evidence: "Fixture charges and bank statement", cashExpensesCents: 2000,
      laborCents: 3000, holdsCents: 5000, otherCommitmentsCents: 0, usdRateCents: 160, approved: true })).status).toBe(200);
    expect(await (await growth()).json()).toMatchObject({ stage: 2, customers: 1, acceptedCents: 54800,
      contributionCents: 49800, productPreorderReady: false, softwareReady: false, reconciled: true });
    expect((await state()).experiments[0].paidCustomers).toBe(1);
    const outcome = { action: "record-outcome", id: lead.id, orderId: second.id, requestId: "fixture-correction",
      kind: "correction", evidence: "Buyer requested a correction.", minutes: 10, approved: true };
    expect((await post(outcome)).status).toBe(200);
    expect((await post(outcome)).status).toBe(200);
    expect((await state()).outcomes).toHaveLength(1);
    expect((await (await growth()).json()).customerCorrections).toBe(1);
    const correctionRequest = { action: "draft-correction", id: lead.id, orderId: second.id,
      evidence: "Buyer approved the corrected price list.", approved: true, approvedFiles: true,
      before: "sku,unit_price\nABC,12.50", after: "sku,unit_price\nABC,13.25" };
    const corrected = await (await post(correctionRequest)).json();
    expect(corrected.body).toContain("ABC,12.50,13.25");
    expect((await (await post(correctionRequest)).json()).id).toBe(corrected.id);
    expect((await post({ action: "send", id: corrected.id, approved: true })).status).toBe(200);
    expect((await post({ ...outcome, requestId: "fixture-resolved", kind: "resolved",
      evidence: "Buyer confirmed correction.", nextUpdateOn: "2026-12-06", followUpPermission: "Buyer requested a follow-up." })).status).toBe(200);
    expect(await (await growth()).json()).toMatchObject({ customerCorrections: 0, dueFollowUps: 1 });
    expect((await (await growth()).json()).reconciled).toBe(false);
    expect((await growth({ action: "reconcile", evidence: "Fixture charges including corrected delivery", cashExpensesCents: 2000,
      laborCents: 3000, holdsCents: 5000, otherCommitmentsCents: 0, usdRateCents: 160, approved: true })).status).toBe(200);
    const expense = { action: "allocate-cost", sourceId: "fixture-bank-charge", target: invoice.invoiceId,
      category: "cash", amountCents: 1000, evidence: "Verified direct cost", approved: true };
    const allocated = await growth(expense);
    expect(allocated.status, await allocated.text()).toBe(200);
    expect((await growth(expense)).status).toBe(200);
    expect((await growth({ ...expense, amountCents: 1001 })).status).toBe(400);
    expect((await growth({ ...expense, sourceId: "fixture-overallocated", amountCents: 1001 })).status).toBe(400);
    expect((await (await growth()).json()).economics.find((row: { reference: string }) => row.reference === invoice.invoiceId))
      .toMatchObject({ acceptedCents: 29900, directCostCents: 1000, contributionBeforeSharedCostsCents: 28900 });
}
