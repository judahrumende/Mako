import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "payment-wallet-", allowPaid: "0" });
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const origin = await fixture.listen(createDashboardServer());
  for (const engine of [chromium, webkit]) {
    const browser = await fixture.launchBrowser(engine);
    const context = await fixture.newContext(origin, {
      viewport: { width: 320, height: 760 },
      reducedMotion: engine === webkit ? "reduce" : "no-preference",
    });
    const page = await context.newPage();
    const mutations = [];
    page.on("request", request => {
      if (request.method() !== "GET") mutations.push(request.url());
    });
    await page.addInitScript(() => { window.print = () => { window.printRequested = true; }; });
    await page.goto(origin + "/settings/owner-checkout?from=billing&theme=light");
    const button = name => page.getByRole("button", { name, exact: true });
    assert.equal(await page.getByRole("link", { name: "← Billing" }).getAttribute("href"), "/finance?tab=checkout");
    await button("Mute the chime").click();
    await button("All cards").click();
    await page.locator("#wallet-choices button").nth(1).click();
    const card = page.getByRole("button", { name: /^Pay with .*8210$/ });
    await card.click();
    await button("Cancel").click();
    await card.click();
    await button("Accept").click();
    await page.locator("[data-stage=complete]").waitFor();
    await page.evaluate(() => window.archipelagoTheme.setPreference("dark"));
    const receipt = page.locator(".printer-paper");
    assert.match(await receipt.innerText(), /8210[\s\S]*A\$299[\s\S]*No money was charged/);
    await button("Print receipt").click();
    assert.equal(await page.evaluate(() => window.printRequested), true);
    await page.emulateMedia({ media: "print" });
    assert.ok((await receipt.boundingBox()).width >= 260);
    assert.equal(await page.locator(".printer-home").first().isVisible(), false);
    await page.emulateMedia({ media: "screen" });
    await button("Home").click();
    await card.waitFor();
    assert.deepEqual(mutations, []);
    await browser.close();
    console.log(engine.name(), "Demo payment wallet passed");
  }
} finally {
  await fixture.dispose();
}
