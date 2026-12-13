import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "archipelago-centre-", openRouterKeyProbe: true });
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { recordNotifications } = await import("../src/dashboard/workspace-notifications.ts");
  const origin = await fixture.listen(createDashboardServer());
  for (const engine of [chromium, webkit]) {
    const browser = await fixture.launchBrowser(engine);
    for (const [theme, width] of [["light", 1440], ["dark", 320], ["light", 390], ["dark", 1024]]) {
      const context = await fixture.newContext(origin, { viewport: { width, height: 600 }, reducedMotion: "reduce" });
      await context.addInitScript(value => localStorage.setItem("archipelago.theme", value), theme);
      const page = await context.newPage();
      page.setDefaultTimeout(4000);
      page.setDefaultNavigationTimeout(20000);
      await page.goto(`${origin}/settings`);
      const bell = count => page.getByRole("button", { name: `Notifications, ${count} unread`, exact: true, includeHidden: true });
      const modal = page.getByRole("dialog", { name: "Notifications", exact: true });
      const search = modal.getByRole("searchbox", { name: "Search notifications" });
      await bell(0).waitFor();
      if (engine === chromium && width === 1440) {
        await bell(0).click();
        await modal.getByText("No notifications yet.").waitFor();
        await page.keyboard.press("Escape");
        process.env.ARCHIPELAGO_FIXTURE_URL = "http://127.0.0.1:1";
        const response = await fetch(`${origin}/api/agents`, {
          method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
          body: JSON.stringify({ id: "chief-of-staff", name: "Coral", instructions: "Review work.", openRouterKey: "fixture" }),
        });
        delete process.env.ARCHIPELAGO_FIXTURE_URL;
        assert.ok(response.ok, await response.text());
      }
      const name = `${engine.name()} ${width}`;
      const decision = { id: name, kind: "decision", message: `Review ${name}`, occurredAt: Date.now(), reviewUrl: "/inbox" };
      const customer = { ...decision, kind: "customer", id: `customer:${name}`, message: `New buyer ${name}`, reviewUrl: "/work?view=sales" };
      recordNotifications([decision, decision, customer]);
      await page.reload();
      await bell(2).focus();
      await page.keyboard.press("Enter");
      await search.waitFor();
      assert.ok(await search.evaluate(node => node === document.activeElement));
      await modal.getByRole("heading", { name: "Decisions" }).waitFor();
      await modal.getByRole("heading", { name: "New customers" }).waitFor();
      await search.fill(customer.message);
      const dismiss = modal.getByRole("button", { name: "Dismiss", exact: true });
      const markRead = modal.getByRole("button", { name: "Mark as read" });
      for (const [index, control] of [dismiss, markRead].entries()) {
        await control.focus();
        recordNotifications([{ ...customer, id: `other:${name}:${index}`, message: `Other ${index}` }]);
        await page.evaluate(() => window.dispatchEvent(new Event("online")));
        await bell(3 + index).waitFor({ state: "attached" });
        assert.ok(await control.evaluate(node => node === document.activeElement));
      }
      await markRead.press("Enter");
      await modal.getByText(/· Read$/).waitFor();
      assert.ok(await modal.getByRole("link", { name: customer.message }).evaluate(node => node === document.activeElement));
      await search.fill("Other");
      for (const count of [2, 1]) {
        await markRead.first().click();
        await bell(count).waitFor({ state: "attached" });
      }
      await search.fill("unknown");
      await modal.getByText("No matching notifications.").waitFor();
      await search.fill(decision.message.toUpperCase());
      await dismiss.press("Enter");
      await modal.getByText(/Dismissed.*Pending/).waitFor();
      assert.ok(await modal.getByRole("link", { name: decision.message }).evaluate(node => node === document.activeElement));
      await page.keyboard.press("Escape");
      await modal.waitFor({ state: "hidden" });
      assert.ok(await bell(1).evaluate(node => node === document.activeElement));
      await page.goto(`${origin}/agents`);
      await bell(1).focus();
      await page.keyboard.press("Enter");
      await search.fill(decision.message);
      await modal.getByText(/Dismissed.*Pending/).waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await modal.getByRole("link", { name: decision.message }).click();
      await page.waitForURL(`${origin}/inbox`);
      await bell(0).waitFor();
      await page.route("**/api/notifications", route => route.fulfill({ status: 503, json: {} }));
      await page.reload();
      await page.getByRole("button", { name: "Notifications, status unavailable" }).click();
      await modal.getByText("Couldn’t load notifications.").waitFor();
      assert.equal(await modal.getByText("No notifications yet.").count(), 0);
      await page.unroute("**/api/notifications");
      await modal.getByRole("button", { name: "Retry" }).click();
      await modal.getByRole("link", { name: decision.message }).waitFor();
      assert.ok(await search.evaluate(node => node === document.activeElement));
      const briefFailure = { ...decision, id: `brief-failure:${name}`, message: `Notifications survive briefing failure ${name}` };
      recordNotifications([briefFailure]);
      await page.route("**/api/notifications/brief*", route => route.fulfill({ status: 503, json: {} }));
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await bell(1).waitFor();
      await modal.getByText("Daily briefing unavailable.").waitFor();
      const availableNotice = modal.getByRole("link", { name: briefFailure.message });
      await availableNotice.waitFor();
      await modal.getByRole("button", { name: "Mark as read" }).click();
      await bell(0).waitFor();
      await page.unroute("**/api/notifications/brief*");
      await context.close();
      console.log(name, theme, "passed");
    }
    await browser.close();
  }
} finally {
  await fixture.dispose();
}
