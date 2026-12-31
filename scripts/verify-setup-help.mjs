import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { chromium } from "playwright";

const root = dirname(fileURLToPath(import.meta.url));
const files = new Map([
  ["/Setup Help.html", [join(root, "..", "Setup Help.html"), "text/html; charset=utf-8"]],
  ["/scripts/setup-help/style.css", [join(root, "setup-help", "style.css"), "text/css; charset=utf-8"]],
  ["/scripts/setup-help/guide.js", [join(root, "setup-help", "guide.js"), "text/javascript; charset=utf-8"]],
]);
const server = createServer(async (request, response) => {
  const path = decodeURIComponent(new URL(request.url ?? "/", "http://127.0.0.1").pathname);
  const file = files.get(path);
  if (!file) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { "content-type": file[1] });
  response.end(await readFile(file[0]));
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (!address || typeof address === "string") throw new Error("Could not start the local Setup Help fixture.");
const helpUrl = `http://127.0.0.1:${address.port}/Setup%20Help.html`;
const browser = await chromium.launch({
  headless: true,
  ...(process.env.PLAYWRIGHT_CHROMIUM_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } : {}),
});

try {
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ javaScriptEnabled: false, viewport });
    const page = await context.newPage();
    await page.goto(helpUrl);
    await page.getByRole("heading", { name: "Setup help needs JavaScript" }).waitFor();
    assert.equal(await page.getByRole("link", { name: "the operator guide" }).getAttribute("href"), "DOCUMENTATION.md");
    assert.equal(await page.locator("main > label, main > select").evaluateAll(nodes => nodes.every(node => getComputedStyle(node).display === "none")), true);
    assert.equal(await page.getByRole("button").count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    await context.close();
  }

  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ javaScriptEnabled: true, viewport });
    const page = await context.newPage();
    await page.goto(helpUrl);
    await page.getByLabel("What went wrong?").selectOption("node-version");
    await page.getByRole("heading", { name: "Node.js is the wrong version" }).waitFor();
    await page.getByRole("button", { name: "Fix it", exact: true }).click();
    await page.getByRole("heading", { name: "Install Node.js 22" }).waitFor();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByRole("heading", { name: "Check your version" }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    await context.close();
  }
} finally {
  await browser.close();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

console.log("Setup Help fallback and scripted guide verified at desktop and phone widths.");
