import assert from "node:assert/strict";
import { rename } from "node:fs/promises";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "workspace-command-" });
const engines = process.env.PLAYWRIGHT_ENGINE === "webkit" ? [webkit]
  : process.env.PLAYWRIGHT_ENGINE === "chromium" ? [chromium] : [chromium, webkit];
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { agentDirectory, createConfiguredAgent, stateFile } = await import("../src/local-config.ts");
  const { createDatabase } = await import("../src/state/database.ts");
  const { JobStore } = await import("../src/state/jobs.ts");
  const origin = await fixture.listen(createDashboardServer());
  async function seed(id, name) {
    const directory = await createConfiguredAgent({ id, name, instructions: "Prepare a draft.", openRouterKey: "fixture" });
    const db = createDatabase(stateFile(directory));
    try {
      return new JobStore(db.raw).enqueueOnce(`archived-${id}`, "Quarterly review", "Recorded result");
    } finally {
      db.close();
    }
  }
  let alphaJob;
  for (const engine of engines) {
    const browser = await fixture.launchBrowser(engine);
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
        await dialog.getByRole("option", { name: "Home", selected: true }).waitFor();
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
        const hold = sidebar.getByRole("button", { name: /Hold to clear recents/ });
        await hold.press("Space", { delay: 200 });
        await hold.focus();
        await page.keyboard.down("Space");
        const undo = sidebar.getByRole("button", { name: /Undo/ });
        await undo.waitFor();
        await page.keyboard.up("Space");
        await undo.click();
        await sidebar.getByRole("button", { name: "Pin Quarterly review", exact: true }).waitFor();
        await opener.click();
        await input.fill("Alpha");
        await dialog.getByRole("option", { name: /^Alpha/ }).click();
        await page.waitForURL(url => url.pathname === "/agents/alpha");
        await page.goto(`${origin}/jobs/alpha/${alphaJob}`);
        if (narrow) await menu.tap();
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
        await input.fill("Receipts view");
        const receipts = dialog.getByRole("option", { name: "Receipts view", exact: true });
        await receipts.waitFor();
        assert.ok((await receipts.getAttribute("id")).endsWith("-option-/finance/live"));
        const receiptsPage = await context.newPage();
        const receiptsResponse = await receiptsPage.goto(origin + "/finance/live");
        assert.equal(receiptsResponse?.status(), 200);
        await receiptsPage.close();
        await input.fill("Live");
        const live = dialog.getByRole("option", { name: "Live", exact: true });
        await live.waitFor();
        assert.equal(await dialog.getByRole("option", { name: /^Live/ }).count(), 1);
        await live.click();
        await page.waitForURL(`${origin}/live`);
        console.log(engine.name(), theme, width, "passed");
        await context.close();
      }
    }
    await browser.close();
  }
} finally {
  await fixture.dispose();
}
