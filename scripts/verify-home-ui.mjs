import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium, webkit } from "playwright";
import { moneyPreview } from "./money-preview.mjs";

const { fixture, origin } = await moneyPreview();
try {
  const agent = await build({
    stdin: { contents: 'import "./scripts/workspace-interactions.tsx"; import { createAgent } from "@ui-sdk/web/agent"; window.homeAgent = createAgent();', resolveDir: process.cwd() },
    bundle: true, write: false, format: "iife", outdir:"out",
  });
  for (const engine of [chromium, webkit]) {
    const browser = await fixture.launchBrowser(engine);
    const context = await fixture.newContext(origin, { reducedMotion: "reduce" });
    await context.route("**/workspace-interactions.js", route => route.fulfill({
      contentType: "text/javascript", body: agent.outputFiles.find(f => f.path.endsWith(".js")).text,
    }));
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(origin + "/workspace", { waitUntil: "networkidle" });
    const main = page.getByRole("main");
    assert.equal(await main.getByRole("heading", {level:1}).count(), 1);
    assert.equal(await main.getByText("Overview", {exact:true}).count(), 0);
    const entries = await page.evaluate(() => window.homeAgent.snapshot());
    for (const label of ["Cost details", "Operating details"]) {
      const item = entries.find(entry => entry.label === label);
      assert.ok(item, JSON.stringify(entries));
      const result = await page.evaluate(ref => window.homeAgent.act({
        steps: [{ ref, action: "setOpen", args: [true] }],
      }), item.ref);
      assert.ok(result.ok, JSON.stringify(result));
      const control = main.getByRole("button", {name:label});
      assert.equal(await control.getAttribute("aria-expanded"), "true");
      await control.press("Space");
      assert.equal(await control.getAttribute("aria-expanded"), "false");
    }
    await page.reload({waitUntil:"networkidle"});
    for (const theme of ["light","dark"]) {
      await page.evaluate(t => window.archipelagoTheme.setPreference(t), theme);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const contrasts = await main.evaluate(el => {
        function light(color) {
          const [r, g, b] = color.match(/[\d.]+/g).slice(0, 3).map(Number)
            .map(c => c / 255 <= 0.04045 ? c / 3294.6 : ((c / 255 + 0.055) / 1.055) ** 2.4);
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        }
        return Array.from(el.querySelectorAll(".home-top h1, .home-top button, .owner-home-metrics dt, .ws-disclose, .money-modes [role=radio], .owner-home-period select"), node => {
          let surface = node;
          while (getComputedStyle(surface).backgroundColor === "rgba(0, 0, 0, 0)") surface = surface.parentElement;
          const a = light(getComputedStyle(node).color);
          const b = light(getComputedStyle(surface).backgroundColor);
          return [node.textContent, (Math.max(a,b)+.05)/(Math.min(a,b)+.05)];
        });
      });
      assert.ok(contrasts.length >= 9 && contrasts.every(([,ratio]) => ratio >= 4.5), JSON.stringify(contrasts));
      for (const width of [1440, 1024, 768, 650, 390, 320]) {
        await page.setViewportSize({width,height:900});
        const layout = await main.evaluate(el => {
          const pause = el.querySelector(".owner-home-control button").getBoundingClientRect();
          const title = el.querySelector("h1").getBoundingClientRect();
          return { overflow: el.scrollWidth > el.clientWidth + 1, collision: title.right > pause.left && title.bottom > pause.top && getComputedStyle(el.querySelector("h1")).paddingRight === "0px" };
        });
        assert.deepEqual(layout,{overflow:false,collision:false},engine.name()+" "+width);
        if (process.argv[2] && [1440,390].includes(width)) {
          await page.screenshot({path:process.argv[2]+"/"+engine.name()+"-"+theme+"-"+width+".png"});
        }
      }
    }
    assert.deepEqual(errors, []);
    await browser.close();
    console.log(engine.name(), "Home checks passed");
  }
} finally { await fixture.dispose(); }
