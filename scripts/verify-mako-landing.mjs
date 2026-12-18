import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
const fixture = await createBrowserFixture({
  prefix: "mako-landing-",
  allowPaid: "0",
});
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const origin = await fixture.listen(createDashboardServer());
  await fixture.launchBrowser(engine);
  const context = await fixture.newContext(origin, { reducedMotion: "reduce" });
  const p = await context.newPage();
  p.setDefaultTimeout(6000);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  p.on("response", (r) => {
    if (r.status() >= 400) errors.push(r.url());
  });
  p.on("request", (r) => {
    if (r.method() !== "GET" || !r.url().startsWith(origin + "/"))
      errors.push(r.url().slice(0, 90));
  });
  for (const theme of ["light", "dark"]) {
    await p.goto(origin + "/landing?theme=" + theme);
    await p.evaluate(() => document.fonts.ready);
    assert.equal(await p.locator(".screen .mkview").count(), 26);
    for (const width of [320, 390, 768, 820, 1024, 1440]) {
      await p.setViewportSize({ width, height: 900 });
      await p.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(done)),
          ),
      );
      assert.ok(
        await p.evaluate(
          () =>
            document.body.scrollWidth <= innerWidth &&
            document.querySelector(".mnav").scrollWidth <=
              document.querySelector(".mnav").clientWidth + 1,
        ),
        "overflow at " + width,
      );
    }
    await p.click("header [data-view=Home] [data-open=Agents]");
    assert.ok(await p.isVisible("header [data-view=Agents]"));
    for (const tab of await p.locator("[data-tab]").all()) {
      await tab.click();
      assert.equal(await tab.getAttribute("aria-pressed"), "true");
    }
    await p.click("[data-next]");
    assert.match(await p.innerText("[data-log]"), /connect/);
    await p.click("[data-approve]");
    assert.match(await p.innerText("[data-decision]"), /No email/);
    await p.click("[data-reset]");
    await p.click("[data-revise]");
    await p.locator("[data-chat] input").press("Enter");
    assert.match(await p.innerText("[data-reply]"), /Sample/);
    await p.click(".theme-switch");
    assert.notEqual(await p.getAttribute("html", "data-theme"), theme);
    assert.ok(await p.isVisible("header [data-view=Agents]"));
    assert.deepEqual(errors, []);
  }
  await p.click(".mnav .primary");
  await p.waitForURL(origin + "/agents/new/chief-of-staff");
  console.log(engine.name(), "Mako tour passed");
} finally {
  await fixture.dispose();
}
