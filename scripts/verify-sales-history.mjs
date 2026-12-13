import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
const fixture = await createBrowserFixture({ prefix: "sales-history-", allowPaid: "0" });
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { addSalesLead, qualifySalesLead, recordDemandEvidence } = await import("../src/sales.ts");
  const origin = await fixture.listen(createDashboardServer());
  await fixture.launchBrowser(engine);
  const context = await fixture.newContext(origin, { reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`${origin}/work?view=sales`);
  await page.getByText(/No prospects yet/).waitFor();
  const [a, b] = ["alex", "sam"].map(name => {
    const { lead } = addSalesLead({ organization: "Fixture Co", sourceUrl: `https://${name}.example`, evidence: "Referral" });
    return qualifySalesLead(lead.id, `${name}@example.org`, "Requested an audit").id;
  });
  recordDemandEvidence({ action: "link-demand-organization", leadId: b, organizationId: a, evidence: "Registry", approved: true });
  await page.goto(`${origin}/work?view=sales&lead=${a}`);
  const panel = page.locator(`[data-lead-id="${a}"]`);
  const toggle = panel.getByText("Organization history", { exact: true });
  await toggle.press("Enter");
  await panel.getByText("sam@example.org", { exact: true }).waitFor();
  await panel.getByText("Record opportunity", { exact: true }).press("Enter");
  await panel.getByLabel("Opportunity name").fill("February audit");
  await panel.getByLabel("Buyer requirement").fill("Review two exports");
  await panel.getByLabel("Next action", { exact: true }).fill("Check file formats");
  await panel.getByLabel("Action due").fill("2027-01-01");
  await panel.getByRole("button", { name: "Save opportunity" }).click();
  await panel.getByText(/Check file formats.*2027-01-01/).waitFor();
  assert.ok(await toggle.evaluate(node => node === document.activeElement), "Return focus to saved history");
  await page.reload();
  await toggle.press("Enter");
  await panel.getByText(/Check file formats.*2027-01-01/).waitFor();
  for (const theme of ["light", "dark"]) {
    await page.evaluate(value => window.archipelagoTheme.setPreference(value), theme);
    for (const width of [1440, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 600 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${theme} ${width}`);
    }
  }
  await page.route("**/api/sales?history=*", route => route.fulfill({ status: 503, json: { error: "Unavailable" } }));
  await toggle.press("Enter");
  await toggle.press("Enter");
  await panel.getByText(/History may be out of date/).waitFor();
  assert.equal(await panel.getByText("sam@example.org", { exact: true }).isVisible(), true);
  assert.deepEqual(errors, []);
  console.log(engine.name(), "Sales history passed");
} finally {
  await fixture.dispose();
}
