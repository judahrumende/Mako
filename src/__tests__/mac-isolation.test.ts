import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { expect, it, vi } from "vitest";
import { macBrowserEnvironment } from "../browser/mac-isolation.js";

it.skipIf(process.platform !== "darwin")("launches Chromium with a private allowlisted subprocess environment", async () => {
  const root = mkdtempSync(join(tmpdir(), "arch-isolation-"));
  vi.stubEnv("ARCHIPELAGO_TEST_SECRET", "fixture-secret");
  try {
    const profile = join(root, "profile");
    const env = macBrowserEnvironment(profile);
    expect(Object.keys(env).sort()).toEqual(["HOME", "LANG", "PATH", "TMPDIR"]);
    expect(env.HOME.startsWith(root)).toBe(true);
    expect(env.TMPDIR.startsWith(root)).toBe(true);
    expect(statSync(env.HOME).mode & 0o077).toBe(0);
    const context = await chromium.launchPersistentContext(profile, { headless: true, chromiumSandbox: true, env, timeout: 15000 });
    try {
      const page = await context.newPage();
      await page.setContent("<h1>Local fixture</h1>");
      expect(await page.locator("h1").textContent()).toBe("Local fixture");
    } finally { await context.close(); }
  } finally { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); }
}, 30000);
