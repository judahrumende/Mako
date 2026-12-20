import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { expect } from "vitest";
import { salesTick } from "../../dashboard/sales-service.js";
import type { BusinessSalesFixture } from "./business-sales-fixture.js";
import type { CustomerScenario } from "./commercial-customer-scenario.js";
import type { TeamScenario } from "./commercial-team-scenario.js";

export async function connectBusinessTools(fixture: BusinessSalesFixture) {
  const { origin, page, browser, actualFetch, key, post, state } = fixture;
    await page.goto(`${origin}/work?view=sales`);
    await page.getByLabel("Composio project API key").fill(key);
    await page.getByRole("button", { name: "Connect business tools" }).click();
    await page.getByLabel("Total approved business tool allowance (USD)").waitFor();
    expect(fixture.connections).toBe(1);
    expect((await post({ action: "provision-business-inbox", approved: true })).status).toBe(400);
    expect(fixture.inboxes).toBe(0);
    await page.getByLabel("Total approved business tool allowance (USD)").fill("2.50");
    await page.getByLabel("Enable one public search per UTC day").check();
    await page.getByLabel("I approve the allowance and published tool rates.").check();
    await page.getByRole("button", { name: "Save business tool allowance" }).click();
    await expect.poll(async () => (await state()).business.allowanceMills).toBe(2500);
    await expect.poll(async () => page.locator("#sales-status").textContent()).toBe("Saved.");
    await page.getByLabel("Hypothesis", { exact: true }).fill("Australia: supplier price audit");
    await page.getByLabel("Conservative AUD cents per USD 1").fill("160");
    await page.getByLabel("Dated exchange-rate evidence").fill("Fixture verified conversion");
    await page.getByLabel("I approve this 14-day test and the existing spending allowance.").check();
    await page.getByRole("button", { name: "Start demand test" }).click();
    await expect.poll(async () => (await state()).search.demandTest?.hypothesis).toBe("Australia: supplier price audit");
    await salesTick();
    await post({ action: "discover" });
    expect(fixture.searches).toBe(1);
    expect((await state()).leads[0]).toMatchObject({ stage: "found", email: null });
    expect(await (await actualFetch(`${origin}/api/chief/overview`)).json()).toMatchObject({
      searchStatus: { state: "complete" },
      sources: expect.arrayContaining([
        { title: "Example distributor", url: "https://example.org/business", snippet: "Public business evidence." },
        { title: "Another source", url: "https://example.net/source", snippet: "" },
      ]),
    });
    const chiefPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await chiefPage.route("**/*", route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
    await chiefPage.goto(`${origin}/chief?new=1`);
    await chiefPage.locator("#chief-card-open").click();
    await chiefPage.locator("#chief-sources summary").filter({ hasText: "2 results" }).click();
    await chiefPage.locator("#chief-sources").getByText("Public business evidence.", { exact: true }).waitFor();
    expect(await chiefPage.locator("#chief-sources").getByRole("link", { name: /^Open source:/ }).count()).toBe(2);
    expect(await chiefPage.locator("#chief-sources").locator('a[href="https://example.org/business"]').count()).toBe(1);
    await chiefPage.locator("#chief-sources").getByText("No excerpt provided.", { exact: true }).waitFor();
    const recordedOverview = await (await actualFetch(`${origin}/api/chief/overview`)).json();
    let disconnected = false;
    await chiefPage.route(`${origin}/api/chief/overview`, route => disconnected ? route.abort() : route.fulfill({
      json: { ...recordedOverview, searchStatus: { ...recordedOverview.searchStatus, state: "running" } },
    }));
    await chiefPage.reload();
    await chiefPage.locator("#chief-card-open").click();
    await chiefPage.locator("#chief-sources details[data-active=true] > summary").click();
    disconnected = true;
    await chiefPage.locator("#chief-sources details[data-active=false]").waitFor();
    expect(await chiefPage.locator("#chief-status").textContent()).toBe("Status unavailable");
    expect(await chiefPage.locator("#chief-sources details").evaluate(details => (details as HTMLDetailsElement).open)).toBe(true);
    expect(await chiefPage.locator("#chief-sources").getByRole("link", { name: /^Open source:/ }).count()).toBe(2);
    await chiefPage.close();
    expect(fixture.searches).toBe(1);
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await page.getByLabel("I approve the one-month inbox charge.").check();
    await page.getByRole("button", { name: "Create inbox for US$2" }).click();
    await expect.poll(async () => (await state()).business.mailboxPending).toBe(true);
    const beforeRecovery = (await state()).business;
    // The remaining finance scenarios require a reported charge for every read.
    fixture.replacementCharge = "0";
    expect((await post({ action: "recover-business-inbox" })).status).toBe(200);
    expect((await state()).business).toMatchObject({ email: fixture.email, expiresAt: fixture.inboxExpiry, mailboxActive: true, pending: null,
      unreportedReadCalls: beforeRecovery.unreportedReadCalls, reservedMills: beforeRecovery.reservedMills });
    expect(fixture.inboxes).toBe(1);
    expect((await post({ action: "provision-business-inbox", approved: true })).status).toBe(400);

}

export async function recoverBusinessTools(fixture: BusinessSalesFixture, customerScenario: CustomerScenario, teamScenario: TeamScenario) {
  const { page, key, replacementKey, post, state, home } = fixture;
  const { lead, appendReply } = customerScenario;
  const { thirdDelivery } = teamScenario;
    await appendReply("<unsubscribe@example.net>", "Unsubscribe");
    expect((await post({ action: "send", id: thirdDelivery.id, approved: true })).status).toBe(400);
    expect((await state()).leads.find((item: { id: string }) => item.id === lead.id).stage).toBe("declined");
    const demandDb = new Database(path.join(home, "sales.db"));
    demandDb.prepare("UPDATE demand_experiments SET startedAt=?").run(Date.now() - 15 * 86_400_000);
    demandDb.close();
    expect((await state()).search.demandTest.blocker).toContain("14-day");
    expect(await (await post({ action: "discover" })).json()).toMatchObject({ skipped: true });
    expect((await post({ action: "restart-demand-test", hypothesis: "Australia: supplier price audit", approved: true, freeOnly: true })).status).toBe(400);
    expect((await post({ action: "restart-demand-test", hypothesis: "Validate requested introductions from industrial suppliers", approved: true, freeOnly: true })).status).toBe(200);
    expect((await state()).experiments).toHaveLength(2);
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    const beforeReconnect = (await state()).business;
    fixture.replacementCharge = "0.005";
    expect((await post({ action: "connect-business", key: replacementKey })).status).toBe(400);
    expect((await state()).business).toMatchObject({
      email: fixture.email, enabled: false, pending: { operation: "Unexpected charge for inbox read", mills: 5 },
      reservedMills: beforeReconnect.reservedMills + 5, reportedMills: beforeReconnect.reportedMills + 5,
    });
    expect(JSON.parse(fs.readFileSync(path.join(home, "business-mcp.json"), "utf8")).key).toBe(key);
    const beforeBlockedReconnect = fixture.connections;
    expect((await post({ action: "connect-business", key: replacementKey })).status).toBe(400);
    expect(fixture.connections).toBe(beforeBlockedReconnect);
    expect((await post({ action: "acknowledge-business-cost", approved: true })).status).toBe(200);
    fixture.replacementCharge = null;
    expect((await post({ action: "connect-business", key: replacementKey })).status).toBe(200);
    expect((await state()).business).toMatchObject({ email: fixture.email, pending: null, unreportedReadCalls: beforeReconnect.unreportedReadCalls + 1 });
    expect(fixture.inboxes).toBe(1);
    expect((await post({ action: "configure-business", market: "Australia", allowance: "5", enabled: false, approved: true })).status).toBe(200);
    expect((await post({ action: "renew-business-inbox", approved: true })).status).toBe(400);
    const beforeRenewalRecovery = (await state()).business;
    expect(beforeRenewalRecovery.pending).toEqual({ operation: "Renew inbox", mills: 2000 });
    expect((await post({ action: "recover-business-inbox" })).status).toBe(200);
    expect((await state()).business).toMatchObject({ email: fixture.email, expiresAt: fixture.inboxExpiry, pending: null,
      unreportedReadCalls: beforeRenewalRecovery.unreportedReadCalls + 1, reservedMills: beforeRenewalRecovery.reservedMills });
}
