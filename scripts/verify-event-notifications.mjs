import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

for (const engine of [chromium, webkit]) {
  const fixture = await createBrowserFixture({ prefix: "archipelago-events-" });
  try {
    const { createDashboardServer } = await import("../src/dashboard/server.ts");
    const { createConfiguredAgent, stateFile } = await import("../src/local-config.ts");
    const { createDatabase } = await import("../src/state/database.ts");
    const { JobStore } = await import("../src/state/jobs.ts");
    const { withSales } = await import("../src/sales-store.ts");
    const { withFinance } = await import("../src/manual-finance.ts");
    const origin = await fixture.listen(createDashboardServer());
    const browser = await fixture.launchBrowser(engine);
    const context = await fixture.newContext(origin, { viewport: { width: 1440, height: 800 }, hasTouch: true });
    await context.addInitScript(() => {
      window.tones = [];
      const start = OscillatorNode.prototype.start;
      OscillatorNode.prototype.start = function (...args) {
        window.tones.push(this.frequency.value);
        return start.apply(this, args);
      };
    });
    const page = await context.newPage();
    page.setDefaultTimeout(4000);
    page.setDefaultNavigationTimeout(20000);
    const bell = count => page.getByRole("button", { name: `Notifications, ${count} unread`, exact: true });
    const reconnect = () => page.evaluate(() => window.dispatchEvent(new Event("online")));
    const tones = () => page.evaluate(() => window.tones);
    const sounds = page.getByRole("switch", { name: "Notification sounds" });
    await page.goto(`${origin}/settings`);
    await bell(0).waitFor();
    const dir = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Review catalogs.", openRouterKey: "fixture" });
    createDatabase(stateFile(dir)).close();
    const settle = (reference, amountCents) => withFinance(finance => finance.confirm({
      reference, agent: "alpha", amountCents, receivedAt: Date.now(), statementId: `bank-${reference}`,
    }));
    settle("AP01", 5000);
    await reconnect();
    await bell(1).waitFor();
    const payment = page.getByRole("img", { name: /AUD\s*50\.00/ });
    await payment.waitFor();
    const rect = await payment.boundingBox();
    assert.ok(rect.x < 320 && rect.y > 600);
    assert.deepEqual(await tones(), []);
    await page.reload();
    await bell(1).waitFor();
    assert.equal(await payment.count(), 0);
    await bell(1).click();
    assert.equal(await sounds.isChecked(), false);
    await sounds.check();
    await page.keyboard.press("Escape");
    settle("AP02", 95000);
    await reconnect();
    await bell(3).waitFor();
    const milestoneToast = page.locator("[data-sonner-toast]");
    await milestoneToast.getByText(/Revenue milestone.*1 week/).waitFor();
    await milestoneToast.getByText(/AUD\s*950\.00/).waitFor();
    await page.waitForFunction(() => window.tones.length >= 2);
    assert.equal(new Set(await tones()).size, 2);
    await reconnect();
    await bell(3).click();
    await page.getByRole("heading", { name: "Milestones", exact: true }).waitFor();
    assert.equal((await tones()).length, 2);
    const paymentTones = await tones();
    await page.keyboard.press("Escape");
    await page.goto(`${origin}/agents`);
    await bell(3).click();
    assert.ok(await sounds.isChecked());
    await page.keyboard.press("Escape");
    assert.deepEqual(await tones(), []);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 390, height: 780 });
    await page.evaluate(() => localStorage.setItem("archipelago.theme", "light"));
    await page.reload();
    await bell(3).click();
    await page.keyboard.press("Escape");
    const db = createDatabase(stateFile(dir));
    try {
      const jobs = new JobStore(db.raw);
      jobs.enqueue("Routine job");
      jobs.complete(jobs.claim(Date.now(), Date.now() + 60000), "Done");
      withSales(store => {
        store.prepare(`INSERT INTO sales_leads (id,organization,sourceUrl,evidence,discoveredAt,stage)
          VALUES ('buyer','Northwind','https://fixture.invalid','Agreed audit',?,'qualified')`).run(Date.now());
        store.prepare(`INSERT INTO sales_replies VALUES ('reply','buyer','buyer@fixture.invalid','approved',?)`).run(Date.now());
        store.prepare(`INSERT INTO sales_orders (orderId,leadId,replyId,offer,acceptedAt,amountCents,scope)
          VALUES ('audit','buyer','reply','audit',?,29900,'Supplier audit')`).run(Date.now());
      });
      await reconnect();
      await bell(4).waitFor();
      await page.getByText(/New customer.*Northwind/).waitFor();
      assert.deepEqual(await tones(), []);
      withFinance(finance => finance.propose({ id: "alpha:one", merchant: "Coral", agent: "alpha",
        reason: "Catalog", checkout: "https://fixture.invalid", amountCents: 500, expectedRevenueCents: 1000 }));
      await reconnect();
      await bell(5).waitFor();
      const purchase = page.getByRole("listitem").filter({ hasText: "Review purchase" });
      await purchase.waitFor();
      assert.equal(await purchase.getByRole("link", { name: "Review" }).getAttribute("href"),
        `${origin}/finance?tab=purchases&agent=alpha`);
      await page.waitForFunction(() => window.tones.length === 1);
      assert.equal(new Set([...paymentTones, ...await tones()]).size, 3);
      for (const control of [purchase.getByRole("button", { name: "Close toast" }), purchase.getByRole("link", { name: "Review" })]) {
        const box = await control.boundingBox();
        assert.ok(box.width >= 44 && box.height >= 44, `Toast control ${box.width} × ${box.height}`);
      }
      await purchase.getByRole("button", { name: "Close toast" }).click();
      await purchase.waitFor({ state: "hidden" });
      await page.reload();
      await bell(5).click();
      await page.getByText(/Dismissed.*Pending/).waitFor();
      assert.equal(withFinance(finance => finance.purchases()[0].status), "pending");
      await page.keyboard.press("Escape");
      withFinance(finance => finance.decide("alpha:one", "declined"));
      const id = jobs.enqueue("Interrupted job");
      const claim = jobs.claim(Date.now(), Date.now() + 60000);
      jobs.markEffect(claim);
      jobs.interrupt(claim, "Unknown effect", "retry");
      await reconnect();
      await bell(6).waitFor();
      const failure = page.getByRole("link", { name: "Review", exact: true });
      assert.equal(await failure.getAttribute("href"), `${origin}/jobs/alpha/${id}`);
      await page.reload();
      await failure.waitFor();
      assert.deepEqual(await tones(), []);
      jobs.review(id, "failed");
      await reconnect();
      await failure.waitFor({ state: "hidden" });
      await bell(6).click();
      await page.getByText(/Dismissed.*Resolved/).waitFor();
      await page.keyboard.press("Escape");
      settle("AP03", 7300);
      withFinance(finance => {
        finance.reverse("AP03", "alpha", "Correction");
        finance.bindCardRoute({ reference: "AP04", agent: "alpha", merchantReference: "checkout", amountCents: 5000 });
      });
      settle("AP05", 9900);
      await reconnect();
      await bell(7).waitFor();
      await page.getByRole("img", { name: /AUD\s*99\.00/ }).waitFor();
      assert.equal(await page.getByText(/AUD\s*73\.00/).count(), 0);
      await bell(7).click();
      await sounds.uncheck();
      await page.keyboard.press("Escape");
      await page.reload();
      await bell(7).waitFor();
      withFinance(finance => {
        for (let i = 1; i <= 65; i++) {
          finance.confirm({ reference: `BATCH${i}`, agent: "alpha", amountCents: 100,
            receivedAt: Date.now(), statementId: `bank-batch-${i}` });
        }
      });
      await reconnect();
      await bell(72).waitFor();
      await page.getByRole("img", { name: /AUD\s*65\.00/ }).waitFor();
      await page.getByText("65 payments confirmed").waitFor();
      assert.deepEqual(await tones(), []);
      await bell(72).click();
      assert.equal(await sounds.isChecked(), false);
      await page.getByRole("searchbox", { name: "Search notifications" }).fill("BATCH");
      assert.equal(await page.getByRole("link", { name: /BATCH/ }).count(), 65);
      await page.getByRole("searchbox", { name: "Search notifications" }).fill("");
      await page.keyboard.press("Escape");
      const peer = await context.newPage();
      await peer.goto(`${origin}/settings`);
      await peer.getByRole("button", { name: "Notifications, 72 unread" }).waitFor();
      const { recordNotifications } = await import("../src/dashboard/workspace-notifications.ts");
      recordNotifications(["month", "year"].map(id => ({ id, message: `Late milestone ${id}`, kind: "milestone",
        occurredAt: Date.now() - 120000, reviewUrl: "/finance?tab=goals" })));
      await reconnect();
      await page.getByRole("listitem").getByText("Late milestone year").waitFor();
      await page.getByRole("listitem").getByText("Late milestone month").waitFor();
      await peer.evaluate(() => window.dispatchEvent(new Event("online")));
      await peer.getByRole("button", { name: "Notifications, 74 unread" }).waitFor();
      assert.equal(await peer.getByText(/Late milestone/).count(), 0);
      await peer.close();
      const clock = Date.now;
      try {
        Date.now = () => clock() - 120000;
        settle("LATE1", 2400);
        settle("LATE2", 1250);
      } finally {
        Date.now = clock;
      }
      await reconnect();
      await bell(76).waitFor();
      await page.getByRole("img", { name: /AUD\s*36\.50/ }).waitFor();
      await page.getByText("2 payments confirmed").waitFor();
    } finally {
      db.close();
    }
    await context.close();
    console.log(engine.name(), "event notifications passed");
  } finally {
    await fixture.dispose();
  }
}
