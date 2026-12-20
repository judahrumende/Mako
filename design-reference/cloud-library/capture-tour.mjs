import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createBrowserFixture } from "../../scripts/verification-fixture.mjs";

const directory = new URL("./tour/", import.meta.url);
await mkdir(directory, { recursive: true });
const fixture = await createBrowserFixture({ prefix: "archipelago-tour-", allowPaid: "0" });
try {
  const { createDashboardServer } = await import("../../src/dashboard/server.ts");
  const { createConfiguredAgent } = await import("../../src/local-config.ts");
  const origin = await fixture.listen(createDashboardServer());
  await fixture.launchBrowser(chromium);
  const context = await fixture.newContext(origin, { reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const capture = async name => {
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => document.fonts.ready);
      const overflow = await page.evaluate(() => {
        const panels = [...document.querySelectorAll("*")].filter(element =>
          element.clientHeight && ["auto", "scroll"].includes(getComputedStyle(element).overflowY));
        for (const panel of panels) panel.scrollTop = 0;
        return Math.max(0, document.documentElement.scrollHeight - innerHeight,
          ...panels.map(panel => panel.scrollHeight - panel.clientHeight));
      });
      if (overflow) await page.setViewportSize({ width, height: height + overflow + 16 });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await page.screenshot({
        path: fileURLToPath(new URL(`${name}-${width}.jpg`, directory)),
        quality: 91, animations: "disabled",
      });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  };
  await page.goto(origin + "/agents/new");
  await page.locator("#owner-api-key").waitFor();
  await capture("connect");
  await page.route("**/api/chatgpt", route => route.fulfill({
    json: { connected: true, email: "owner@example.test", model: "gpt-6-luna" },
  }));
  await page.route("**/api/openai", route => route.fulfill({ json: { connected: true } }));
  await page.reload();
  const click = name => page.getByRole("button", { name, exact: true }).click();
  await click("Continue to invest");
  await page.getByLabel("Starting funds (AUD)").waitFor();
  await capture("invest");
  await click("Save and continue");
  await page.getByText("Research-only launch", { exact: true }).waitFor();
  await capture("enable");
  await click("Continue with research only");
  await page.getByRole("heading", { name: "Launch your Chief of Staff" }).waitFor();
  await capture("launch");
  await page.unroute("**/api/chatgpt");
  await page.unroute("**/api/openai");
  for (const [id, name] of [["chief-of-staff", "Chief of Staff"], ["avery", "Avery"]]) {
    await createConfiguredAgent({ id, name, instructions: "Review supplier prices.", openRouterKey: "fixture" });
  }
  for (const [name, path] of Object.entries({
    home: "/", chief: "/chief?new=1", agents: "/agents", finance: "/finance", settings: "/settings",
  })) {
    await page.goto(origin + path, { waitUntil: "networkidle" });
    await capture(name);
  }
} finally {
  await fixture.dispose();
}
