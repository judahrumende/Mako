import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "workspace-numbers-", allowPaid: "0" });
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { createConfiguredAgent } = await import("../src/local-config.ts");
  const origin = await fixture.listen(createDashboardServer());
  for (const engine of [chromium, webkit]) {
    const browser = await fixture.launchBrowser(engine, engine === chromium ? { channel: "chrome" } : {});
    for (const [theme, reducedMotion] of [["light", "reduce"], ["dark", "no-preference"], ["dark", "reduce"], ["light", "no-preference"]]) {
      const context = await fixture.newContext(origin, {
        locale: "en-AU", reducedMotion,
        viewport: { width: reducedMotion === "reduce" ? 390 : 1360, height: 900 },
      });
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      page.on("console", message => {
        if (/content security policy|style-src/i.test(message.text())) errors.push(message.text());
      });
      await page.goto(`${origin}/settings`);
      await page.getByText(theme === "light" ? "Light" : "Dark", { exact: true }).click();
      await page.route("**/api/agents", route => route.fulfill({ json: {
        agents: [], finances: { grossCents: 0, spentCents: 123456, netCents: -123456 },
      } }));
      await page.route("**/api/finance-receipts-trend?*", route => route.fulfill({ json: {
        points: [999, 1000].map((cents, index) => ({ date: Date.UTC(2026, 11, index + 1), cents })),
      } }));
      await page.goto(`${origin}/finance`);
      const main = page.getByRole("main");
      await main.getByText("Receipts less purchases", { exact: true }).waitFor();
      const amount = async (name, scope = main) => {
        await scope.getByRole("img", { name, exact: true }).first().waitFor();
        await scope.getByText(name, { exact: true }).first().waitFor();
      };
      await amount("-AUD 1,234.56");
      await amount("AUD 0.00");
      const day = main.getByRole("slider", { name: "Day on the money received chart" });
      await day.press("Home");
      await amount("AUD 9.99");
      await day.press("End");
      await amount("AUD 10.00");
      assert.equal(await day.evaluate(input => input === document.activeElement), true);
      await page.unroute("**/api/finance-receipts-trend?*");
      let connected = true;
      await page.route(/\/api\/(chatgpt|openai)$/, route => route.fulfill({ json: { connected } }));
      await page.goto(`${origin}/agents/new/chief-of-staff`);
      await page.getByRole("button", { name: "Continue to invest" }).click();
      await amount("AUD 20.00");
      await page.getByText(/^Operating limits/).first().click();
      const reserve = page.getByLabel("Protected cash reserve (AUD)");
      await reserve.fill("");
      await page.keyboard.type("19");
      await amount("AUD 30.00");
      assert.equal(await reserve.evaluate(input => input === document.activeElement), true);
      await page.keyboard.type(".123");
      await page.getByText(/Invalid reserve/).waitFor();
      await main.getByText("Unavailable", { exact: true }).waitFor();
      assert.equal(await reserve.inputValue(), "19.123");
      await page.unroute("**/api/agents");
      if (engine === chromium && theme === "light" && reducedMotion === "reduce") {
        for (const id of ["chief-of-staff", "ledger"]) {
          await createConfiguredAgent({ id, name: id, instructions: "Review records.", openRouterKey: "fixture" });
        }
      }
      const fleet = await (await fetch(`${origin}/api/agents`)).json();
      await page.route("**/api/agents", route => route.fulfill({ json: fleet }));
      await page.route("**/api/growth", route => route.fulfill({ json: {
        providerCosts: [{ costNanos: 1234567 }],
      } }));
      await page.goto(`${origin}/workspace`);
      await amount("USD 0.001234567");
      await amount("AUD 0.00");
      fleet.finances.grossCents = 100001;
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await amount("AUD 1,000.01");
      const costs = main.getByRole("img", { name: "USD 0.001234567" });
      assert.equal(await costs.evaluate(el => el.getBoundingClientRect().right <= innerWidth), true);
      await page.goto(`${origin}/agents`);
      if (page.viewportSize().width < 768) await page.getByRole("button", { name: "Menu", exact: true }).click();
      else await page.getByRole("button", { name: "Expand sidebar", exact: true }).click();
      await page.getByText("Filters", { exact: true }).click();
      const search = page.getByRole("searchbox", { name: "Search agents" });
      await search.pressSequentially("ledger");
      await amount("1", page);
      assert.equal(await search.evaluate(input => input === document.activeElement), true);
      await search.pressSequentially("x");
      await amount("0", page);
      await page.goto(`${origin}/settings`);
      await amount("2");
      const key = page.getByLabel("OpenAI API key", { exact: true });
      await key.fill("unsaved");
      connected = false;
      await page.getByRole("button", { name: "Check again" }).click();
      await amount("0");
      assert.equal(await key.inputValue(), "unsaved");
      assert.deepEqual(errors, []);
      await context.close();
      console.log(engine.name(), theme, reducedMotion, "passed");
    }
    await browser.close();
  }
} finally {
  await fixture.dispose();
}
