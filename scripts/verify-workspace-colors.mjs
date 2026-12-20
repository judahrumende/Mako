import { chromium, webkit } from "playwright";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import { createBrowserFixture, sendChatCompletion } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "workspace-colors-", allowPaid: "0" });
try {
  await fixture.startProvider(createServer(async (req, res) => {
    for await (const chunk of req) void chunk;
    sendChatCompletion(res, { id: crypto.randomUUID(), model: "z-ai/glm-5.3-flash",
      usage: { prompt_tokens: 20, completion_tokens: 10, cost: 0.0000014 },
      message: { content: "Please attach both supplier lists." } });
  }));
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { createConfiguredAgent } = await import("../src/local-config.ts");
  for (const [id, name] of [["chief-of-staff", "Coral"], ["avery", "Avery"]]) {
    await createConfiguredAgent({ id, name, instructions: "Review supplier records.", openRouterKey: "fixture" });
  }
  const origin = await fixture.listen(createDashboardServer());
  for (const engine of [chromium, webkit]) {
    const browser = await fixture.launchBrowser(engine);
    const context = await fixture.newContext(origin, { reducedMotion: "reduce", viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    for (const path of ["/chief?new=1", "/agents?bot=avery&new=1", "/inbox"]) {
      await page.goto(origin + path);
      const chat = path !== "/inbox";
      if (chat) {
        await page.locator(".mp-composer textarea").fill("Compare my supplier lists");
        await page.getByRole("button", { name: "Send message" }).click();
        await page.locator("[data-cloud=answer]").getByText(/attach both/).first().waitFor();
      }
      for (const theme of ["light", "dark"]) {
        await page.evaluate(theme => window.archipelagoTheme.setPreference(theme), theme);
        const selector = chat ? "[data-cloud=owner], [data-cloud=answer]" : ".ws-empty";
        const contrast = await page.locator(selector).evaluateAll(nodes => {
          function luminance(rgb) {
            const [r,g,b] = rgb.match(/[\d.]+/g).slice(0,3).map(n => n / 255)
              .map(c => c <= .04045 ? c / 12.92 : ((c+.055)/1.055)**2.4);
            return .2126*r + .7152*g + .0722*b;
          }
          return nodes.filter(node => node.offsetWidth).map(node => {
            const text = node.querySelector(".ac-prose p, .ac-prose") ?? node;
            const fg = getComputedStyle(text).color;
            // Borderless empty states inherit the page surface visually.
            let surface = text;
            while (surface && getComputedStyle(surface).backgroundColor === "rgba(0, 0, 0, 0)") {
              surface = surface.parentElement;
            }
            if (!surface) throw new Error("No painted surface for " + text.className);
            const bg = getComputedStyle(surface).backgroundColor;
            const a = luminance(fg), b = luminance(bg);
            return { fg, bg, ratio: (Math.max(a,b)+.05)/(Math.min(a,b)+.05) };
          });
        });
        console.log(engine.name(), path, theme, contrast);
        assert.ok(contrast.length >= (chat ? 2 : 1));
        assert.ok(contrast.every(item => item.ratio >= 4.5));
      }
    }
    await browser.close();
  }
} finally {
  await fixture.dispose();
}
