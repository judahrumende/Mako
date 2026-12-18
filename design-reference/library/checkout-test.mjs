import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
const origin = process.env.LIBRARY_ORIGIN || "http://127.0.0.1:4174";
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    const context = await browser.newContext({ reducedMotion: "reduce" });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(5000);
    const b = (name) => page.getByRole("button", { name });
    const invoice = {
      mode: "test",
      reference: "AP-DEMO",
      description: "Demo audit",
      amountCents: 29900,
      checkedAt: Date.now(),
      state: "awaiting",
      url: "https://example.invalid/test",
      checkoutId: "test",
    };
    let checks = 0;
    await context.route("https://example.invalid/**", (route) =>
      route.fulfill({ body: "Hosted test" }),
    );
    await page.route("**/api/onlinepay", (route) => {
      if (route.request().method() === "POST") {
        const payload = route.request().postDataJSON();
        assert.equal(payload.action, "check");
        assert.equal(payload.reference, invoice.reference);
        if (++checks === 2)
          Object.assign(invoice, {
            state: "captured",
            transactionId: "test-capture",
          });
      }
      return route.fulfill({
        json: {
          connections: [{ mode: "test" }],
          liveEnabled: false,
          adjustments: [],
          invoices: [invoice],
        },
      });
    });
    await page.goto(origin + "/finance?tab=checkout");
    const pay = page.getByRole("link", { name: /^Pay Demo audit/ });
    assert.equal(await pay.getAttribute("href"), invoice.url);
    assert.equal(await page.locator(".owner-checkout,.ar-reader").count(), 0);
    const popup = page.waitForEvent("popup");
    await pay.click();
    await (await popup).close();
    assert.equal(checks, 0);
    await page.getByText("Details", { exact: true }).click();
    for (let i = 1; i <= 2; i++) {
      const response = page.waitForResponse(
        (r) =>
          r.url().endsWith("/api/onlinepay") && r.request().method() === "POST",
      );
      await b("Check payment").click();
      await response;
      await page
        .getByText(i === 1 ? "Unpaid" : "Paid by card", { exact: true })
        .waitFor();
      assert.equal(
        await page.locator(".owner-checkout,.ar-reader,.ar-paper").count(),
        0,
      );
    }
    assert.deepEqual(errors, []);
    console.log(engine.name(), "checkout fixture passed");
  } finally {
    await browser.close();
  }
}
