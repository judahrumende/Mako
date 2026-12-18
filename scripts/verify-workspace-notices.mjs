import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "archipelago-notices-", openRouterKeyProbe: true });
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const origin = await fixture.listen(createDashboardServer());
  for (const populated of [false, true]) {
    if (populated) {
      process.env.ARCHIPELAGO_FIXTURE_URL = "http://127.0.0.1:1";
      const response = await fetch(`${origin}/api/agents`, {
        method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ id: "chief-of-staff", name: "Coral", instructions: "Review work.", openRouterKey: "fixture" }),
      });
      delete process.env.ARCHIPELAGO_FIXTURE_URL;
      assert.ok(response.ok, await response.text());
    }
    for (const engine of [chromium, webkit]) {
      const browser = await fixture.launchBrowser(engine);
      const layouts = populated ? [["Light", 320], ["Dark", 1440]] : [["Light", 1440], ["Dark", 320]];
      for (const [theme, width] of layouts) {
        await verifyNotices(origin, theme, width);
        console.log(engine.name(), theme, width, populated ? "populated" : "fresh", "passed");
      }
      await browser.close();
    }
  }
} finally {
  await fixture.dispose();
}

async function verifyNotices(origin, theme, width) {
  const context = await fixture.newContext(origin, {
    viewport: { width, height: 600 }, reducedMotion: "reduce",
  });
  const page = await context.newPage();
  await page.clock.install();
  page.setDefaultTimeout(5000);
  await page.goto(`${origin}/settings`);
  if (theme === "Dark") await page.getByText("Light", { exact: true }).click();
  await page.getByText(theme, { exact: true }).click();
  const notices = page.getByRole("region", { name: /Notifications/ });
  const saved = notices.getByText(`${theme} theme saved.`);
  await saved.waitFor();
  const box = await saved.boundingBox();
  assert.ok(box.x < 100 && box.x + box.width <= width && box.y > 450);
  const dismiss = notices.getByRole("button", { name: "Close toast" });
  await dismiss.focus();
  await page.keyboard.press("Enter");
  await saved.waitFor({ state: "hidden" });
  await page.reload();
  const choice = page.getByRole("radio", { name: theme });
  await choice.waitFor({ state: "attached" });
  assert.ok(await choice.isChecked());
  await page.evaluate(() => {
    Storage.prototype.setItem = () => { throw new DOMException("Storage unavailable"); };
  });
  await page.getByText("System", { exact: true }).click();
  await notices.getByText("Couldn’t save theme.").waitFor();
  assert.ok(await choice.isChecked());
  await dismiss.click();
  await page.getByText("Allow browser storage to save your theme.").waitFor();
  await dismiss.waitFor({ state: "hidden" });
  const key = page.getByLabel("OpenAI API key", { exact: true });
  await key.fill("unsaved");
  const pending = Promise.withResolvers();
  await page.route("**/api/openai", pending.resolve, { times: 1 });
  await page.getByRole("button", { name: "Check and save API key" }).click();
  const request = await pending.promise;
  await page.getByText("Checking GPT-6 Luna access…").waitFor();
  await request.fulfill({ status: 400, json: { error: "Invalid fixture key." } });
  await notices.getByText("Couldn’t save API key.").waitFor();
  await dismiss.click();
  await page.getByText("Invalid fixture key.").waitFor();
  await dismiss.waitFor({ state: "hidden" });
  await key.focus();
  await page.evaluate(async () => {
    const { notify } = await import("/workspace-notices.js");
    const notice = { id: "review-1", message: "Review required", kind: "critical", reviewUrl: "/agents" };
    notify(notice);
    notify(notice);
  });
  const review = notices.getByRole("link", { name: "Review", exact: true });
  await review.waitFor();
  assert.equal(await notices.getByText("Review required").count(), 1);
  await page.keyboard.type("-draft");
  assert.equal(await key.inputValue(), "unsaved-draft");
  await page.clock.fastForward(6000);
  assert.ok(await review.isVisible());
  await review.focus();
  await page.keyboard.press("Enter");
  await page.waitForURL(`${origin}/agents`);
  await context.close();
}
