import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "enquiry-site-", allowPaid: "0" });
let site;
try {
  const { createConfiguredAgent } = await import("../src/local-config.ts");
  const { withFinance } = await import("../src/manual-finance.ts");
  const { previewEnquiries } = await import("../src/public-enquiry.ts");
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Review.", openRouterKey: "fixture" });
  withFinance(finance => finance.saveBusinessIdentity({
    name: "Private Fixture", abn: "51824753556", contact: "billing@example.net", gst: "not-registered", approved: true,
  }));
  site = await previewEnquiries();
  const dashboard = await fixture.listen(createDashboardServer());
  const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
  await fixture.launchBrowser(engine);
  for (const colorScheme of ["light", "dark"]) {
    const context = await fixture.newContext(site.origin, { colorScheme, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(site.origin);
    await page.locator(`html[data-theme="${colorScheme}"]`).waitFor({ state: "attached" });
    assert(await page.evaluate(async () => (await document.fonts.load("16px Geist")).length > 0));
    for (const width of [1440, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 600 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `overflow at ${width}`);
      for (const target of await page.locator("a, summary, label:has(input[type=checkbox]), button").all()) {
        const box = await target.boundingBox();
        assert(box.width >= 44 && box.height >= 44, `${await target.innerText()} at ${width}: ${box.width} × ${box.height}`);
      }
    }
    if (colorScheme === "light") await page.setViewportSize({ width: 1440, height: 900 });
    const details = page.locator("details").last();
    const summary = details.locator("summary");
    await summary.press("Enter");
    assert(await details.evaluate(node => node.open && node.getAnimations({ subtree: true }).length === 0));
    await summary.press("Space");
    assert(await details.evaluate(node => !node.open && node.getAnimations({ subtree: true }).length === 0));
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const durations = await details.evaluate(async node => {
      const trigger = node.querySelector("summary");
      const toggle = () => {
        trigger.click();
        return node.getAnimations({ subtree: true }).find(a => a.transitionProperty === "grid-template-rows");
      };
      const closed = node.offsetHeight;
      const expand = toggle();
      if (!expand) return [];
      await expand.finished;
      const opened = node.offsetHeight;
      const collapse = toggle();
      if (!collapse) return [];
      while (node.offsetHeight === opened && collapse.playState === "running") {
        await new Promise(requestAnimationFrame);
      }
      const before = node.offsetHeight;
      const reverse = toggle();
      const after = node.offsetHeight;
      await reverse?.finished;
      return [expand.effect.getTiming().duration, collapse.effect.getTiming().duration,
        Math.abs(before - after) <= 1, node.open, closed < before && before < opened, document.activeElement === trigger];
    });
    assert.deepEqual(durations, [200, 160, true, true, true, true]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await summary.press("Enter");
    await page.getByRole("button", { name: "Request a quote" }).press("Enter");
    assert(await page.getByLabel("Organisation").evaluate(input => input.matches(":invalid")));
    await page.getByLabel("Organisation").fill("Fixture Parts");
    await page.getByLabel("Email address").fill(`${colorScheme}@example.org`);
    await page.keyboard.press(engine === webkit ? "Alt+Tab" : "Tab");
    await page.keyboard.press("Space");
    assert(await page.getByRole("checkbox").isChecked());
    await page.route("**/enquiries", route => route.fulfill({ status: 503 }), { times: 1 });
    const submit = page.getByRole("button", { name: "Request a quote" });
    await submit.press("Enter");
    await page.getByRole("alert").waitFor();
    assert.equal(await page.getByLabel("Email address").inputValue(), `${colorScheme}@example.org`);
    await submit.press("Enter");
    await page.getByText("Request received.", { exact: false }).waitFor();
    assert.equal(await page.locator("form").count(), 0);
    await context.close();
  }
  const sales = await (await fetch(`${dashboard}/api/sales`)).json();
  assert.equal(sales.leads.length, 2);
  assert(sales.leads.every(lead => lead.stage === "found" && !lead.consentAt && lead.messages.length === 0));
  assert.equal(sales.orders.length, 0);
  assert.equal(sales.customers, 0);
  for (const lead of sales.leads) {
    const colorScheme = lead.email.split("@")[0];
    const context = await fixture.newContext(dashboard, { colorScheme, reducedMotion: "reduce",
      viewport: { width: colorScheme === "light" ? 1280 : 390, height: 844 } });
    await context.addInitScript(theme => localStorage.setItem("archipelago.theme", theme), colorScheme);
    const page = await context.newPage();
    await page.goto(`${dashboard}/work?view=sales&lead=${lead.id}`);
    await page.locator(`html[data-theme="${colorScheme}"]`).waitFor({ state: "attached" });
    const panel = page.locator(".sales-lead[open]").first();
    await panel.getByText(`Requested address: ${lead.email}`).waitFor();
    assert(!(await panel.innerText()).includes("Approved recipient:"));
    await context.close();
  }
  console.log(`${engine.name()} verified private Sales intake, keyboard, retry and both themes.`);
} finally {
  await site?.close();
  await fixture.dispose();
}
