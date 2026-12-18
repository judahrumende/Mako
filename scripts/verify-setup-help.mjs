import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const help = new URL("../Setup Help.html", import.meta.url);
const guide = new URL("../DOCUMENTATION.md", import.meta.url);
await access(fileURLToPath(guide));
const browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
try {
  for (const width of [390, 1280]) {
    for (const javaScriptEnabled of [false, true]) {
      const context = await browser.newContext({ viewport: { width, height: 800 }, javaScriptEnabled, offline: true });
      try {
        const page = await context.newPage();
        await page.goto(help.href);
        if (javaScriptEnabled) {
          assert.equal(await page.locator("#issue option").count(), 12);
          await page.getByRole("button", { name: "Fix it" }).click();
          assert.equal(await page.getByRole("heading", { name: "Run the setup check" }).isVisible(), true);
          assert.equal(await page.getByText("Setup help needs JavaScript").isVisible(), false);
        } else {
          assert.equal(await page.getByRole("heading", { name: "Setup help needs JavaScript" }).isVisible(), true);
          assert.equal(await page.locator("#issue").isVisible(), false);
          assert.equal(await page.locator("#next").isVisible(), false);
          assert.equal(await page.getByRole("link", { name: "the operator guide" }).getAttribute("href"), "DOCUMENTATION.md");
          const bounds = await page.getByRole("heading", { name: "Setup help needs JavaScript" }).boundingBox();
          assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width);
        }
      } finally {
        await context.close();
      }
    }
  }
  console.log("Setup Help verified offline at phone and desktop widths with scripting enabled and disabled.");
} finally {
  await browser.close();
}
