import { chromium } from "playwright";
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { once } from "node:events";
import assert from "node:assert/strict";
import { createBrowserFixture, sendChatCompletion } from "./verification-fixture.mjs";

const label = process.argv[2] || "after";
const out = `artifacts/motion/${label}`;
await mkdir(out, { recursive: true });
const fixture = await createBrowserFixture({ prefix: "archipelago-motion-", allowPaid: "0" });
const results = {};
try {
  await fixture.startProvider(createServer(async (req, res) => {
    for await (const chunk of req) void chunk;
    await new Promise(resolve => setTimeout(resolve, 750));
    sendChatCompletion(res, { id: crypto.randomUUID(), model: "z-ai/glm-5.3-flash",
      usage: { prompt_tokens: 20, completion_tokens: 10, cost: 0.0000014 },
      message: { content: process.env.LONG_REPLY
        ? ("**Supplier** 東京 " + "supplier".repeat(40) + "\n\n").repeat(25)
        : "I can compare unit prices and flag changes. Please attach both supplier lists." } });
  }));
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { createConfiguredAgent } = await import("../src/local-config.ts");
  const origin = await fixture.listen(createDashboardServer());
  const browser = await fixture.launchBrowser(chromium);
  async function film(name, url, play, width = 1280, height = 900) {
    if (process.argv[3] && !process.argv.slice(3).includes(name)) return;
    const viewport = { width, height };
    const options = { viewport, recordVideo: { dir: out, size: viewport }, reducedMotion: "no-preference" };
    const local = url.startsWith("/");
    const context = local ? await fixture.newContext(origin, options) : await browser.newContext(options);
    const p = await context.newPage();
    const video = p.video();
    const cdp = await context.newCDPSession(p);
    if (process.env.SLOW_NETWORK) {
      await cdp.send("Network.enable");
      await cdp.send("Network.setCacheDisabled", {cacheDisabled:true});
      await cdp.send("Network.emulateNetworkConditions", {
        offline:false, latency:120, downloadThroughput:650000, uploadThroughput:200000,
      });
      p.setDefaultNavigationTimeout(45000);
    }
    p.setDefaultTimeout(7500);
    const errors = [];
    p.on("pageerror", e => errors.push(e.message));
    await p.addInitScript(() => {
      window.motionAudit = { frames: [], shifts: [], long: [] };
      for (const [type, key] of [["layout-shift", "shifts"], ["longtask", "long"]]) {
        new PerformanceObserver(list => {
          for (const e of list.getEntries()) window.motionAudit[key].push({
            t: Math.round(e.startTime), duration: e.duration, score: e.value, input: e.hadRecentInput,
            nodes: e.sources?.map(s => s.node?.id || s.node?.className || s.node?.nodeName),
          });
        }).observe({ type, buffered: true });
      }
      let prev;
      function frame(t) {
        if (prev) window.motionAudit.frames.push(Math.round(t - prev));
        prev = t;
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    });
    try {
      await p.goto(local ? origin + url : pathToFileURL(url).href);
      await p.evaluate(() => document.fonts.ready);
      if (process.env.PROFILE_FLAT) {
        await cdp.send("DOM.enable");
        await cdp.send("CSS.enable");
        const { frameTree } = await cdp.send("Page.getFrameTree");
        const { styleSheetId } = await cdp.send("CSS.createStyleSheet", { frameId:frameTree.frame.id });
        await cdp.send("CSS.setStyleSheetText", {
          styleSheetId,
          text:"body *,body *::before,body *::after{backdrop-filter:none!important;box-shadow:none!important}",
        });
      }
      const costs = {};
      cdp.on("Tracing.dataCollected", ({value}) => {
        for (const event of value) {
          if (!["Paint","Layout","PrePaint","RasterTask","UpdateLayoutTree","CompositeLayers"].includes(event.name)) continue;
          const entry = costs[event.name] ??= {count:0, totalUs:0, maxUs:0};
          entry.count++;
          entry.totalUs += event.dur ?? 0;
          entry.maxUs = Math.max(entry.maxUs, event.dur ?? 0);
        }
      });
      await cdp.send("Tracing.start", { categories:"devtools.timeline,disabled-by-default-devtools.timeline" });
      await play(p, name => p.getByRole("button", { name, exact: true }), ms => p.waitForTimeout(ms));
      await p.waitForTimeout(400);
      const complete = once(cdp, "Tracing.tracingComplete");
      await cdp.send("Tracing.end");
      await complete;
      results[name] = await p.evaluate(() => window.motionAudit);
      results[name].costs = costs;
      results[name].glass = await p.evaluate(() => [...document.querySelectorAll("body *")]
        .filter(el => el.offsetWidth && getComputedStyle(el).backdropFilter !== "none")
        .map(el => [el.id || el.className,el.offsetWidth,el.offsetHeight,getComputedStyle(el).backdropFilter]));
      console.log(name, results[name].frames.length, "samples", results[name].shifts.length, "shifts", errors);
      if (errors.length) throw Error(errors.join("\n"));
    } finally {
      await context.close();
      await video.saveAs(`${out}/${name}.webm`);
      await video.delete();
    }
  }
  await film("checkout", "/settings/owner-checkout", async (p, button, pause) => {
    await button("Mute the chime").click();
    await button("Next card").click();
    await pause(500);
    const card = p.getByRole("button", { name: /8210$/ });
    await card.scrollIntoViewIfNeeded();
    const r = await card.boundingBox();
    const x = r.x + r.width * .37, y = r.y + r.height * .6;
    for (const distance of [48, 225]) {
      await p.mouse.move(x, y);
      await p.mouse.down();
      await p.mouse.move(x + 24, y - distance, { steps: 24 });
      await pause(120);
      await p.mouse.up();
      await pause(600);
    }
    if (label !== "before") await button("Accept").click();
    await p.locator('[data-stage="complete"]').waitFor();
    await pause(550);
    await button("Home").click();
    await button("Next card").waitFor();
  }, 720, 1040);
  await film("library", "design-reference/library/index.html", async (p, button, pause) => {
    await p.locator(".mp-trigger").click();
    await p.locator(".mp-option").filter({hasText:"Claude"}).hover();
    await pause(500);
    await p.keyboard.press("Escape");
    await button("Controls").click();
    const hold = button("Hold to delete");
    await hold.hover();
    await p.mouse.down(); await pause(460); await p.mouse.up(); await pause(250);
    await p.mouse.down(); await button("↶ Undo").waitFor(); await p.mouse.up();
    await button("↶ Undo").click();
    await button("View code for Buttons").click();
    await pause(150);
    await p.keyboard.press("Escape");
  });
  await film("cloud", "design-reference/cloud-library/index.html", async (p, button, pause) => {
    await p.locator("#chat summary").first().click();
    await p.locator("#chat .pick").click();
    await p.keyboard.press("Escape");
    await p.locator("textarea").fill("What are the model costs?");
    await p.keyboard.press("Enter");
    await p.locator(".thread .pricing").waitFor();
    await p.locator("#library").click(); await pause(300);
  });
  await film("setup", "/agents/new/chief-of-staff", async (p, button, pause) => {
    await p.route("**/api/chatgpt", r => r.fulfill({ json: { connected: true, email:"owner@example.test", model:"gpt-6-luna" } }));
    await p.route("**/api/openai", r => r.fulfill({ json:{connected:true} }));
    await p.reload();
    await button("Continue to invest").waitFor();
    const footer = p.locator("#owner-setup-form .ws-guide-controls");
    const start = await footer.boundingBox();
    for (const name of ["Continue to invest", "Back", "Continue to invest", "Save and continue", "Continue with research only"]) {
      await button(name).click();
      await pause(480);
      const box = await footer.boundingBox();
      assert.ok(Math.abs(start.y-box.y)<2 && box.y+box.height<=900, `Footer moved after ${name}: ${start.y} to ${box.y}`);
    }
  });
  for (const [id,name] of [["chief-of-staff","Chief of Staff"],["avery","Avery"]]) {
    await createConfiguredAgent({id,name,instructions:"Review supplier prices.",openRouterKey:"fixture"});
  }
  await film("drawer", "/workspace", async (p, button, pause) => {
    for (const time of [80, 460]) {
      await p.locator("#ws-menu").click();
      await pause(time); await p.keyboard.press("Escape"); await pause(280);
    }
  }, 390, 844);
  for (const [name, path] of [["chief","/chief?new=1"],["worker","/agents?bot=avery&new=1"]]) {
    await film(name, path, async (p, button, pause) => {
      const editor = p.locator(".mp-composer textarea");
      await editor.fill("Please compare the following:\n1. Prices\n2. Discounts\n3. Unit sizes");
      await pause(350);
      await button("Send message").click();
      await p.locator("[data-cloud=answer]").waitFor();
      if (process.env.LONG_REPLY) {
        await p.locator("[data-cloud=answer]").getByText(/東京/).first().waitFor();
        await p.setViewportSize({width:390,height:844});
        assert.ok(await p.evaluate(() => document.body.scrollWidth <= innerWidth));
        await p.setViewportSize({width:1440,height:900});
      }
      const summary = p.locator(".ws-run-toggle").first();
      for (const wait of [70,90,360,260]) { await summary.click(); await pause(wait); }
      const panel = p.locator(name === "chief" ? "#chief-card-open" : ".agents-context-trigger");
      for (const wait of [90,120,400,300]) { await panel.click(); await pause(wait); }
    }, 1440, 900);
  }
} finally {
  await writeFile(`${out}/metrics.json`, JSON.stringify(results));
  await fixture.dispose();
}
