import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "mako-command-disclosure-", allowPaid: "0" });
const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
for (const feature of ["LOCAL", "SIMULATIONS", "FINANCE", "EVIDENCE"]) {
  process.env["ARCHIPELAGO_COMMAND_CENTRE_" + feature] = "1";
}
try {
  const { createConfiguredAgent } = await import("../src/local-config.ts");
  const { withFinance } = await import("../src/manual-finance.ts");
  const { submitChiefCommand } = await import("../src/conversations/command-records.ts");
  const { operatingFundsSimulation } = await import("../src/conversations/command-simulation.ts");
  const { answerFinanceQuestion } = await import("../src/conversations/command-finance.ts");
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Fixture", openRouterKey: "fixture" });
  const budget = seedCents => withFinance(store => store.saveBudget({
    seedCents, reserveCents: 5000, reinvestPercent: 25, minimumReturnPercent: 200,
  }));
  budget(20_000);
  const record = submitChiefCommand({ requestId: crypto.randomUUID(), conversationId: null,
    text: "What would happen if I gave you A$500 more?", scope: { kind: "portfolio" }, modelSelection: null },
    operatingFundsSimulation);
  const report = submitChiefCommand({ requestId: crypto.randomUUID(), conversationId: null,
    text: "What have I earned, what can I spend and what have I actually received?",
    scope: { kind: "portfolio" }, modelSelection: null }, answerFinanceQuestion);
  const origin = await fixture.listen(createDashboardServer());
  const read = path => fetch(origin + "/api/" + path).then(response => response.json());
  const wallet = await read("pay-wallet");
  const chat = origin + "/chief?chat=" + record.conversationId;
  await fixture.launchBrowser(engine, { headless: true });
  for (const [width, height, theme] of [[1440, 900, "light"], [1024, 768, "dark"], [390, 844, "light"]]) {
    const context = await fixture.newContext(origin, { viewport: { width, height },
      reducedMotion: width === 1440 ? "no-preference" : "reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => { if (request.method() !== "GET") errors.push(request.method() + " " + request.url()); });
    await page.goto(chat + "&theme=" + theme);
    const simulation = page.locator("[data-command-turn='" + record.requestId + "']");
    const claim = simulation.getByRole("button", { name: "Evidence for Operating funds" });
    const inspector = page.getByRole("dialog", { name: "Evidence", exact: true });
    const heading = inspector.getByRole("heading", { name: "Evidence", exact: true });
    const editor = page.getByRole("textbox", { name: "Message your Chief of Staff" });
    await claim.waitFor();
    await editor.fill("Keep this private draft");
    await claim.scrollIntoViewIfNeeded();
    await claim.focus();
    const before = await claim.boundingBox();
    await page.keyboard.press("Enter");
    await inspector.getByText("A$200 + A$500 = A$700", { exact: true }).waitFor();
    assert.equal(await heading.evaluate(node => node === document.activeElement), true);
    assert.equal(await inspector.evaluate(node => node.matches(":modal")), width < 1280);
    assert.match(await inspector.innerText(), /Recorded.*A\$200/s);
    assert.match(await inspector.innerText(), /AWST/);
    assert.match(await inspector.innerText(), /Revision/);
    if (process.env.MAKO_EVIDENCE_CAPTURE) await page.screenshot({
      path: process.env.MAKO_EVIDENCE_CAPTURE + "/" + engine.name() + "-" + width + ".png",
    });
    if (width === 1440) {
      for (const size of [1280, 1279, 1200, 1024, 390, 1440]) {
        await page.setViewportSize({ width: size, height });
        await page.waitForFunction(modal => document.querySelector("dialog[data-evidence][open]")?.matches(":modal") === modal,
          size < 1280);
        assert.equal(await heading.evaluate(node => document.activeElement === node), true);
      }
    }
    await page.keyboard.press("Escape");
    await inspector.waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Evidence for Operating funds");
    assert.ok(Math.abs((await claim.boundingBox()).y - before.y) < 3);
    assert.equal(await editor.inputValue(), "Keep this private draft");
    await claim.click();
    await inspector.getByRole("link", { name: "Open Finance" }).waitFor();
    await page.goBack();
    await inspector.waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Evidence for Operating funds");
    assert.equal(await editor.inputValue(), "Keep this private draft");
    await claim.click();
    await inspector.getByRole("link", { name: "Open Finance" }).click();
    await page.waitForURL("**/finance?tab=overview");
    await page.goBack();
    await inspector.getByText("A$200 + A$500 = A$700", { exact: true }).waitFor();
    await page.reload();
    await inspector.getByText("A$200 + A$500 = A$700", { exact: true }).waitFor();
    await inspector.getByRole("button", { name: "Close" }).click();
    await page.waitForFunction(() => !location.search.includes("source="));
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Evidence for Operating funds");
    assert.equal(await editor.inputValue(), "Keep this private draft");
    if (width === 1440) {
      await page.getByRole("button", { name: /Team activity/ }).click();
      await page.getByRole("dialog", { name: "Team activity" }).getByRole("button", { name: "Close", exact: true }).click();
    }
    await page.goto(origin + "/chief?chat=" + report.conversationId + "&theme=" + theme);
    await page.getByRole("button", { name: "View full table" }).click();
    const table = page.getByRole("dialog", { name: "Comparison" });
    const payout = table.getByRole("button", { name: "Evidence for Verified Owner payouts" });
    await payout.click();
    await inspector.getByText("Commercial launch hasn’t been recorded.").waitFor();
    if (width === 1440) {
      await page.reload();
      await inspector.getByText("Commercial launch hasn’t been recorded.").waitFor();
    }
    await page.goBack();
    await inspector.waitFor({ state: "hidden" });
    await payout.waitFor();
    assert.equal(await payout.evaluate(node => node === document.activeElement), true);
    await page.goBack();
    await table.waitFor({ state: "hidden" });
    if (width === 390) {
      await page.goto(chat);
      await page.setViewportSize({ width: 320, height });
      await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
      budget(30_000);
      await claim.click();
      await inspector.getByText("Updated evidence", { exact: true }).waitFor();
      await inspector.getByRole("button", { name: "Recalculate" }).click();
      await inspector.getByText("A$300 + A$500 = A$800", { exact: true }).waitFor();
      assert.ok(await inspector.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
      await page.keyboard.press("Escape");
      await inspector.waitFor({ state: "hidden" });
      budget(20_000);
    }
    assert.deepEqual(errors, []);
    await context.close();
    console.log(engine.name(), theme, width, "passed");
  }
  assert.deepEqual(await read("pay-wallet"), wallet);
  assert.deepEqual((await read("jobs")).jobs, []);
  assert.equal((await read("chief/conversations/" + record.conversationId)).messages.length,
    record.conversationId === report.conversationId ? 2 : 1);
} finally {
  await fixture.dispose();
}
