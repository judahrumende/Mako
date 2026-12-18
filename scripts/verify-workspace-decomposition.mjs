import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
const fixture = await createBrowserFixture({ prefix: "mako-workspace-layout-", allowPaid: "1", openRouterKeyProbe: true });
try {
  await fixture.startProvider(createServer((_request, response) => { response.writeHead(503); response.end(); }));
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const origin = await fixture.listen(createDashboardServer());
  await fixture.launchBrowser(engine, {});
  const response = await fetch(origin + "/api/agents", {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ id: "supplier-scout", name: "Supplier Scout", instructions: "Review supplier evidence.", openRouterKey: "fixture" }),
  });
  assert.ok(response.ok, await response.clone().text());
  for (const theme of ["light", "dark"]) {
    const context = await fixture.newContext(origin, { viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => { errors.push(error.message); console.error(error); });
    await page.goto(origin + "/agents?bot=supplier-scout&view=overview&theme=" + theme);
    await page.locator(".agents-observation").getByText("Review supplier evidence.", { exact: true }).waitFor();
    assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
    for (const width of [1280, 800, 390]) {
      await page.setViewportSize({ width, height: 800 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `Agents overflow at ${width}`);
      const trigger = page.getByRole("button", { name: "Open agent context" });
      if (width < 1200) await trigger.click();
      const sources = page.getByRole("tab", { name: "Sources" });
      await sources.focus();
      await page.keyboard.press("End");
      assert.equal(await page.getByRole("tab", { name: "Files" }).getAttribute("aria-selected"), "true");
      for (const name of ["Connectors", "Chats", "Sources"]) {
        const tab = page.getByRole("tab", { name, exact: true });
        await tab.click();
        assert.equal(await tab.getAttribute("aria-selected"), "true");
      }
      await sources.press("Home");
      assert.equal(await page.getByRole("tab", { name: "Home", exact: true }).getAttribute("aria-selected"), "true");
      if (width < 1200) {
        await page.keyboard.press("Escape");
        assert.equal(await trigger.evaluate(node => document.activeElement === node), true);
      }
    }
    await page.goto(origin + "/settings/owner-checkout?theme=" + theme);
    const wallet = page.getByLabel("Saved cards");
    await wallet.waitFor();
    const frontCard = wallet.locator('button[aria-label^="Pay with "][tabindex="0"]');
    const firstCard = await frontCard.getAttribute("aria-label");
    await frontCard.focus();
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(label => document.activeElement?.getAttribute("aria-label") !== label, firstCard);
    await page.keyboard.press("Enter");
    await page.getByRole("region", { name: "Review payment" }).waitFor();
    await page.keyboard.press("Escape");
    await wallet.waitFor();
    const next = page.getByRole("button", { name: "Next card" });
    const previous = page.getByRole("button", { name: "Previous card" });
    for (const width of [1280, 800, 390]) {
      await page.setViewportSize({ width, height: 800 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `Checkout overflow at ${width}`);
      await next.focus();
      await page.keyboard.press("Enter");
      await previous.focus();
      await page.keyboard.press("Space");
      assert.equal(await previous.evaluate(node => document.activeElement === node), true);
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
    }
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log(`Workspace and checkout layout checks passed in ${engine.name()}`);
} finally {
  await fixture.dispose();
}
