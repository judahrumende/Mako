import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";
import { captureCloudScreenshot } from "./cloud-screenshot.mjs";

const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
const fixture = await createBrowserFixture({ prefix: "archipelago-csp-", allowPaid: "0" });
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const origin = await fixture.listen(createDashboardServer());
  await fixture.launchBrowser(engine);
  const context = await fixture.newContext(origin, { reducedMotion: "reduce" });
  const page = await context.newPage();
  const errors = [];
  page.on("console", message => {
    if (message.type() === "error") errors.push(message.text());
  });
  const response = await page.goto(origin + "/");
  assert.match(response.headers()["content-security-policy"], /style-src 'self'/);
  await page.waitForLoadState("networkidle");
  const image = await captureCloudScreenshot(page, { quality: 85, type: "jpeg" });
  assert.equal(image.subarray(0, 2).toString("hex"), "ffd8", "Capture must return a JPEG");
  await page.waitForTimeout(100);
  assert.deepEqual(errors, [], "Cloud screenshots must respect the dashboard CSP");
  // The same page must still reject an actual inline stylesheet.
  const violation = await page.evaluate(() => new Promise(resolve => {
    document.addEventListener("securitypolicyviolation", event => resolve(event.violatedDirective), { once: true });
    const style = document.createElement("style");
    style.textContent = "body { color: red }";
    document.head.append(style);
    style.remove();
  }));
  assert.match(violation, /^style-src/);
  await context.close();
} finally {
  await fixture.dispose();
}
