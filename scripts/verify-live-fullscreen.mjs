import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "archipelago-fullscreen-", allowPaid: "0" });
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { createConfiguredAgent } = await import("../src/local-config.ts");
  const { withFinance } = await import("../src/manual-finance.ts");
  const origin = await fixture.listen(createDashboardServer());
  await fixture.launchBrowser(process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium);
  const pages = [];
  for (const [theme, width] of [["dark", 1440], ["light", 320]]) {
    const context = await fixture.newContext(origin, {
      hasTouch: true, reducedMotion: "reduce", viewport: { width, height: 900 },
    });
    await context.addInitScript(value => {
      localStorage.setItem("archipelago.theme", value);
      if (value === "light") Object.defineProperty(document, "fullscreenEnabled", { value: false });
    }, theme);
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(origin + "/live");
    await page.getByRole("main").getByRole("link", { name: "Set up an agent" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Enter fullscreen" }).count(), 0);
    pages.push(page);
  }
  await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Review catalogs.", openRouterKey: "fixture" });
  withFinance(f => f.saveBudget({ seedCents: 10000, reserveCents: 100, reinvestPercent: 50, minimumReturnPercent: 200 }));
  for (const [index, page] of pages.entries()) {
    await page.reload();
    const main = page.getByRole("main");
    await main.getByText("No agents working.").waitFor();
    const enter = main.getByRole("button", { name: "Enter fullscreen" });
    const exit = main.getByRole("button", { name: "Exit fullscreen" });
    const navigation = index ? page.getByRole("button", { name: "Menu" }) : page.getByRole("navigation", { name: "Main navigation" });
    await navigation.waitFor();
    await enter.press("Enter");
    await exit.waitFor();
    await navigation.waitFor({ state: "hidden" });
    await page.keyboard.press("Escape");
    await navigation.waitFor();
    assert.ok(await enter.evaluate(node => node === document.activeElement));

    const choices = [/Alpha/, "Confirmed revenue", "1W", "Money"];
    for (const name of choices) await main.getByRole("button", { name }).click();
    await enter.focus();
    const scroll = await page.evaluate(() => {
      window.scrollTo(0, 40);
      return scrollY;
    });
    await page.keyboard.press("Enter");
    await exit.waitFor();
    await main.getByRole("slider", { name: /Confirmed revenue · 1W/ }).waitFor();
    await main.getByText("1W · By confirmation time").waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const { x, y, width, height } = await exit.boundingBox();
    const expectExit = visible => page.waitForFunction(([x, y, visible]) => {
      const target = document.elementFromPoint(x, y)?.closest("button");
      return (target?.innerText === "Exit fullscreen") === visible;
    }, [x + width / 2, y + height / 2, visible]);
    await expectExit(false);
    withFinance(f => f.confirm({ reference: `AP0${index}`, agent: "alpha", amountCents: index ? 6000 : 5000,
      receivedAt: Date.now(), statementId: `payment-${index}` }));
    const amount = index ? /AUD\s*60\.00/ : /AUD\s*50\.00/;
    const feed = main.getByRole("region", { name: "Activity feed" });
    await feed.getByRole("link", { name: amount }).waitFor({ timeout: 15000 });
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    const payment = page.getByRole("listitem").getByRole("img", { name: amount });
    await payment.waitFor();
    assert.ok(await payment.evaluate(node => node.getBoundingClientRect().top < innerHeight));
    await expectExit(false);
    await page.mouse.move(30, 200);
    await expectExit(true);
    await expectExit(false);
    await page.touchscreen.tap(4, 100);
    await expectExit(true);
    await main.focus();
    await expectExit(false);
    await exit.focus();
    await expectExit(true);
    assert.ok(await exit.evaluate(node => node === document.activeElement));
    await exit.click();
    await navigation.waitFor();
    assert.equal(await page.evaluate(() => scrollY), scroll);
    assert.ok(await enter.evaluate(node => node === document.activeElement));
    for (const name of choices) await main.getByRole("button", { name, pressed: true }).waitFor();
  }
} finally {
  await fixture.dispose();
}
