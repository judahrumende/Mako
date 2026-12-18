import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import { macBrowserIsolationCandidate } from "../browser/mac-isolation.js";

it.skipIf(process.platform !== "darwin" || process.env.ARCHIPELAGO_TEST_MAC_SANDBOX !== "1")("launches sandboxed Chromium with private files denied", async () => {
  const root = mkdtempSync(join(tmpdir(), "arch-isolation-"));
  const privateRoot = join(root, "private");
  mkdirSync(privateRoot);
  const secret = join(privateRoot, "personal.txt");
  writeFileSync(secret, "fixture personal content");
  const profile = join(root, "profile");
  try {
    const isolation = macBrowserIsolationCandidate(profile, chromium.executablePath(), [privateRoot]);
    const context = await chromium.launchPersistentContext(profile, {
      headless: true, chromiumSandbox: true, ...isolation, timeout: 10000,
    });
    try {
      const page = await context.newPage();
      await page.setContent("<h1>Local fixture</h1>");
      expect(await page.locator("h1").textContent()).toBe("Local fixture");
      await expect(page.goto("file://" + secret)).rejects.toThrow();
    } finally { await context.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
