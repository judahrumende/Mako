import assert from "node:assert/strict";
import { rename } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "workspace-command-", openRouterKeyProbe: true });
try {
  await fixture.startProvider(createServer(() => assert.fail("Search must not call a provider")));
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { agentDirectory, stateFile } = await import("../src/local-config.ts");
  const { createDatabase } = await import("../src/state/database.ts");
  const { JobStore } = await import("../src/state/jobs.ts");
  const origin = await fixture.listen(createDashboardServer());
  async function seed(id, name) {
    const response = await fetch(origin + "/api/agents", {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ id, name, instructions: "Prepare a draft.", openRouterKey: `${id}-fixture` }),
    });
    assert.ok(response.ok, await response.text());
    const db = createDatabase(stateFile(agentDirectory(id)));
    try {
      return new JobStore(db.raw).enqueueOnce(`archived-${id}`, "Quarterly review", "Recorded result");
    } finally {
      db.close();
    }
  }
  let alphaJob;
  for (const engine of [chromium, webkit]) {
    const browser = await fixture.launchBrowser(engine, engine === chromium ? { channel: "chrome" } : {});
    for (const theme of ["dark", "light"]) {
      for (const width of [1280, 320]) {
        const narrow = width < 768;
        const context = await fixture.newContext(origin, {
          viewport: { width, height: narrow ? 568 : 800 }, reducedMotion: "reduce", hasTouch: narrow,
        });
        await context.addInitScript(choice => localStorage.setItem("archipelago.theme", choice), theme);
        const page = await context.newPage();
        page.setDefaultTimeout(5000);
        await page.goto(origin + "/workspace");
        const menu = page.getByRole("button", { name: "Menu", exact: true });
        if (narrow) await menu.tap();
        const opener = page.getByRole("button", { name: "Search workspace" });
        const dialog = page.getByRole("dialog", { name: "Search workspace" });
        const input = dialog.getByRole("combobox");
        for (const shortcut of [null, "Meta+k", "Control+k"]) {
          if (shortcut) await opener.press(shortcut);
          else if (narrow) await opener.tap();
          else await opener.click();
          await input.waitFor();
          await page.keyboard.press("Control+k");
          assert.equal(await dialog.count(), 1);
          await input.and(page.locator(":focus")).waitFor();
          assert.equal(await input.inputValue(), "");
          await input.fill("nothing matches this");
          await dialog.getByText(/No matching/).waitFor();
          await page.keyboard.press("Escape");
          await opener.and(page.locator(":focus")).waitFor();
        }
        await opener.press("Control+k");
        await input.fill("e");
        await page.keyboard.press("ArrowDown");
        const selected = dialog.getByRole("option", { selected: true });
        assert.notEqual(await selected.innerText(), "Home");
        await page.keyboard.press("ArrowUp");
        await dialog.getByRole("option", { name: "Home", selected: true }).waitFor();
        await input.fill("Finance");
        await dialog.getByRole("option", { name: "Finance", selected: true }).waitFor();
        await page.keyboard.press("Enter");
        await page.waitForURL(origin + "/finance");
        if (!alphaJob) {
          alphaJob = await seed("alpha", "Alpha");
          await seed("beta", "Beta");
        }
        await page.goto(origin + "/workspace");
        if (narrow) await menu.tap();
        const sidebar = page.getByRole("complementary", { name: "Workspace shortcuts" });
        await sidebar.getByRole("button", { name: "Pin Alpha", exact: true }).click();
        await opener.click();
        await input.fill("quarterly");
        await dialog.getByRole("option", { name: /Quarterly review.*Beta/ }).waitFor();
        await dialog.getByRole("option", { name: /Quarterly review.*Alpha/ }).click();
        await page.waitForURL(`${origin}/jobs/alpha/${alphaJob}`);
        if (narrow) await menu.tap();
        await sidebar.getByRole("button", { name: "Unpin Alpha", exact: true }).click();
        await sidebar.getByRole("button", { name: "Pin Quarterly review", exact: true }).click();
        await opener.click();
        await dialog.getByRole("option", { name: /Quarterly review.*Alpha/ }).waitFor();
        await page.keyboard.press("Escape");
        await sidebar.getByRole("button", { name: "Unpin Quarterly review", exact: true }).click();
        if (await page.getByRole("link", { name: "Live", exact: true }).count()) {
          await opener.click();
          await input.fill("Live");
          await dialog.getByRole("option", { name: "Live", exact: true }).waitFor();
          await dialog.getByRole("option", { name: /Live.*Alpha/ }).click();
          await page.waitForURL(url => url.pathname === "/live" && url.searchParams.get("business") === "alpha");
          await page.goto(`${origin}/jobs/alpha/${alphaJob}`);
          if (narrow) await menu.tap();
        }
        await opener.click();
        await input.fill("Beta");
        const beta = dialog.getByRole("option", { name: /^Beta/ });
        await beta.waitFor();
        const removed = join(fixture.fleet, "removed-beta");
        await rename(agentDirectory("beta"), removed);
        await beta.click();
        await dialog.getByText(/agent is no longer available/i).waitFor();
        assert.equal(page.url(), `${origin}/jobs/alpha/${alphaJob}`);
        await rename(removed, agentDirectory("beta"));
        console.log(engine.name(), theme, width, "passed");
        await context.close();
      }
    }
    await browser.close();
  }
} finally {
  await fixture.dispose();
}
