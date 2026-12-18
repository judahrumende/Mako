import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";

it("shows the private inbox setup in both workspace themes and narrow layouts", async () => {
  const home = mkdtempSync(join(tmpdir(), "mail-settings-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
  const server = createDashboardServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address(); if (!address || typeof address === "string") throw new Error();
    for (const engine of [chromium, webkit]) {
      const browser = await engine.launch();
      try {
        for (const width of [320, 1280]) {
          const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
          await page.goto(`http://127.0.0.1:${address.port}/settings#agent-inboxes`);
          for (const theme of ["Light", "Dark"]) {
            await page.getByRole("radio", { name: theme }).check();
            const section = page.locator("#agent-inboxes");
            await expect.poll(() => section.textContent()).toContain("Not connected");
            expect(await section.getByLabel("Gateway API token").getAttribute("type")).toBe("password");
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
          }
          await page.close();
        }
      } finally { await browser.close(); }
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true });
  }
}, 90000);
