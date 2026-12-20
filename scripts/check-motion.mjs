import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    for (const reducedMotion of ["no-preference", "reduce"]) {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion });
      page.setDefaultTimeout(5000);
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      const button = name => page.getByRole("button", { name, exact: true });
      await page.goto(new URL("../design-reference/cloud-library/owner-checkout.html", import.meta.url).href);
      const card = page.getByRole("button", { name: /^Pay with / });
      await button("Mute the chime").tap();
      await card.scrollIntoViewIfNeeded();
      if (engine === chromium) {
        const cdp = await page.context().newCDPSession(page);
        const touch = (type, ...touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
        const box = await card.boundingBox();
        const x = box.x + box.width / 2, y = box.y + box.height / 2;
        await touch("touchStart", {x,y});
        await touch("touchMove", {x:x+23,y:y-52});
        await page.waitForFunction(({x,y}) => {
          const r = document.querySelector('[aria-label^="Pay with "]').getBoundingClientRect();
          return Math.abs(r.x+r.width/2-x)<4 && Math.abs(r.y+r.height/2-y)<4;
        }, {x:x+23,y:y-52});
        await touch("touchCancel");
        if (reducedMotion === "no-preference") {
          const returning = await card.boundingBox();
          const grabX = returning.x + returning.width * .3;
          const grabY = returning.y + returning.height * .6;
          await touch("touchStart", {x:grabX, y:grabY});
          await touch("touchMove", {x:grabX-14, y:grabY+18});
          await touch("touchEnd");
        }
        await page.waitForFunction(y => {
          const r = document.querySelector('[aria-label^="Pay with "]')?.getBoundingClientRect();
          return r && Math.abs(r.y+r.height/2-y)<1;
        }, y);
        assert.equal(await button("Accept").count(),0);
        await touch("touchStart",{x,y});
        await touch("touchMove",{x,y:y-200});
        await touch("touchEnd");
      } else await card.tap();
      await button("Accept").waitFor();
      assert.equal(await page.locator(".printer-paper").count(),0);
      await page.keyboard.press("Escape");
      await card.press("Enter");
      await button("Cancel").tap();
      await card.tap();
      await button("Accept").tap();
      await button("Home").tap();
      await card.waitFor();
      await page.goto(new URL("../design-reference/cloud-library/index.html", import.meta.url).href);
      for (let i=0;i<3;i++) {
        await page.locator("#chat .pick").tap();
        await page.keyboard.press("Escape");
      }
      await page.setViewportSize({width:320,height:580});
      const long = "東京".repeat(80) + "supplier".repeat(60);
      await page.locator("#chat textarea").fill(long);
      await page.keyboard.press("Enter");
      await page.getByText(long, {exact:true}).waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.deepEqual(errors,[]);
      console.log(engine.name(),reducedMotion,"passed");
      await page.close();
    }
  } finally { await browser.close(); }
}
