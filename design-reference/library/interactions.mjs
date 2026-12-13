import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
for (const type of [chromium, webkit]) {
  const browser = await type.launch();
  try {
    const p = await browser.newPage({ viewport: { width: 1250, height: 840 } });
    p.setDefaultTimeout(7000);
    const errors = [];
    p.on("pageerror", (error) => errors.push(error.message));
    const b = (name) => p.getByRole("button", { name, exact: true });
    await p.goto(new URL("index.html", import.meta.url).href);
    await p.getByRole("searchbox").fill("Composer");
    const trigger = p.locator(".mp-trigger");
    await trigger.click();
    const search = p.getByPlaceholder("Search models");
    await p.locator(".mp-option").filter({ hasText: "Claude" }).hover();
    await p.waitForTimeout(380);
    await p.screenshot({ path: "/tmp/arc-" + type.name() + ".png" });
    const panel = p.locator(".mp-panel:visible");
    await panel.waitFor();
    assert.equal(await panel.locator("i").count(), 40);
    await panel.getByLabel("High").check();
    await panel.getByLabel("Fast").check();
    await search.fill("gemini");
    await panel.waitFor({ state: "hidden" });
    await search.press("ArrowDown");
    await search.press("Enter");
    assert.match(await trigger.innerText(), /Gemini/);
    await trigger.click();
    await p.locator(".mp-option").filter({ hasText: "Claude" }).click();
    assert.match(await trigger.innerText(), /High · Fast/);
    await p.setViewportSize({ width: 320, height: 600 });
    await trigger.click();
    await p.locator(".mp-settings").click();
    await panel.getByLabel("Standard").click();
    assert.doesNotMatch(await trigger.innerText(), /Fast/);
    await p.keyboard.press("Escape");
    await b("Controls").click();
    const hold = b("Hold to delete");
    await hold.focus();
    await p.keyboard.down("Space");
    await p.keyboard.up("Space");
    assert.equal(await hold.getAttribute("aria-busy"), "false");
    await p.keyboard.down("Space");
    await b("↶ Undo").waitFor();
    await p.keyboard.up("Space");
    await b("↶ Undo").click();
    await hold.waitFor();
    await b("Owner checkout").click();
    await b("Mute the chime").click();
    await b("Play the chime").waitFor();
    const card = p.getByRole("button", { name: /^Pay with / });
    for (const last of ["4242", "8210", "1005", "7719"]) {
      assert.ok((await card.getAttribute("aria-label")).endsWith(last));
      await b("Next card").click();
    }
    await card.scrollIntoViewIfNeeded();
    await p.waitForTimeout(600);
    const rect = await card.boundingBox();
    const x = rect.x + rect.width / 2,
      y = rect.y + rect.height / 2;
    await p.mouse.move(x, y);
    await p.mouse.down();
    await p.mouse.move(x, y - 180, { steps: 20 });
    await p.mouse.up();
    const paper = p.locator(".owner-receipt .printer-paper");
    await b("Accept").waitFor();
    assert.equal(await p.locator(".owner-receipt").count(), 0);
    await b("Cancel").click();
    await card.press("Enter");
    await b("Accept").press("Enter");
    await p.locator('[data-stage="processing"]').waitFor();
    await p.locator('[data-stage="printing"]').waitFor();
    const offset = () =>
      paper.evaluate(
        (el) => new DOMMatrix(getComputedStyle(el.parentElement).transform).m42,
      );
    await p.waitForTimeout(360);
    const early = await offset();
    await p.waitForTimeout(720);
    const later = await offset();
    assert.ok(early < later && later < 0, "Paper feeds down in steps");
    await p.locator('[data-stage="complete"]').waitFor();
    await paper.waitFor();
    assert.match(await paper.innerText(), /4242/);
    assert.match(await paper.innerText(), /£24/);
    assert.equal(await b("Get started").count(), 0);
    assert.equal(await offset(), 0);
    await b("Home").click();
    await p.emulateMedia({ reducedMotion: "reduce" });
    await b("Next card").waitFor();
    await p.waitForFunction(
      () => !document.querySelector('[aria-label="Next card"]').disabled,
    );
    await b("Next card").click();
    await card.click();
    await b("Accept").click();
    await paper.waitFor();
    assert.match(await paper.innerText(), /8210/);
    await p.locator('[data-stage="complete"]').waitFor();
    assert.equal(await offset(), 0);
    assert.equal(await p.locator(".ar-reader").count(), 0);
    assert.deepEqual(errors, []);
    console.log(type.name(), "interactions passed");
  } finally {
    await browser.close();
  }
}
