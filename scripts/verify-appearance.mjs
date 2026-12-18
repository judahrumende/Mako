import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const { outputFiles } = await build({
  stdin: {
    contents: `
      import { mountAppearance, mountThemePicker } from "./scripts/workspace-appearance";
      import { createAgent } from "@ui-sdk/react/agent";
      const agent = createAgent();
      const save = theme => {
        document.documentElement.dataset.theme = theme;
        document.dispatchEvent(new Event("workspace:theme"));
        return true;
      };
      mountAppearance(document.querySelector("main"), save);
      mountThemePicker(document.querySelector("aside"), () => document.documentElement.dataset.theme, save);
      window.agent = agent;
    `,
    resolveDir: process.cwd(),
  },
  bundle: true, write: false, jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' },
});
const fixture = await createBrowserFixture({ prefix: "appearance-", allowPaid: "0" });
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const origin = await fixture.listen(createDashboardServer());
  for (const engine of [chromium, webkit]) {
    const browser = await fixture.launchBrowser(engine);
    const context = await fixture.newContext(origin, { viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await page.setContent('<html data-theme="light"><main></main><aside></aside></html>');
    await page.addScriptTag({ content: outputFiles[0].text });
    const control = page.getByRole("switch", { name: "Dark mode" });
    await control.waitFor();
    const components = await page.evaluate(() => window.agent.snapshot());
    console.log(engine.name(), components);
    assert.ok(components.some(c => c.label === "Dark mode"));
    const result = await page.evaluate(() => window.agent.act({
      steps: [{ ref: "Dark mode", action: "setChecked", args: [true] }],
    }));
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(await control.getAttribute("aria-checked"), "true");
    const selection = await page.evaluate(() => window.agent.act({
      steps: [{ ref: "Theme", action: "setValue", args: ["light"] }],
    }));
    assert.equal(selection.ok, true, JSON.stringify(selection));
    assert.equal(await control.getAttribute("aria-checked"), "false");
    await page.goto(origin + "/settings?theme=light", { waitUntil: "domcontentloaded" });
    await control.press("Space");
    await page.locator('html[data-theme="dark"]').waitFor({state:"attached"});
    await page.reload();
    assert.equal(await control.getAttribute("aria-checked"), "true");
    await page.locator(".ws-appearance-row").click();
    await page.locator('html[data-theme="light"]').waitFor({state:"attached"});
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator("#ws-menu").click();
    await control.click();
    await page.locator('html[data-theme="dark"]').waitFor({state:"attached"});
    await page.keyboard.press("Escape");
    await page.locator("#ws-drawer").waitFor({state:"hidden"});
    await context.close();
    await browser.close();
  }
} finally {
  await fixture.dispose();
}
