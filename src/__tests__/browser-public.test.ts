import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, webkit } from "playwright";
import { createDashboardServer } from "../dashboard/server.js";
import { createConfiguredAgent } from "../local-config.js";
import { expect, it, vi } from "vitest";
import { captureBrowserFrame, closeBrowserForJob, performBrowserAction, readBrowserView } from "../browser/agent-browser.js";

it.runIf(process.env.ARCHIPELAGO_PUBLIC_BROWSER_CHECK === "1")("reads a public Playwright demo through the production DNS bridge and renders a real frame", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "browser-public-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
  const server = createDashboardServer();
  const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
  const client = await engine.launch();
  const scope = { agentId: "alpha", jobId: "public-read" };
  const url = "https://demo.playwright.dev/todomvc/";
  try {
    await createConfiguredAgent({ id: scope.agentId, name: "Alpha", instructions: "Review website", openRouterKey: "fixture" });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw Error("No dashboard address");
    const result = await performBrowserAction(scope, url, () => {}, { action: "navigate", url });
    expect(result).toContain("todos");
    const view = readBrowserView(scope.agentId);
    expect(view.site).toBe("https://demo.playwright.dev");
    expect((await captureBrowserFrame({ ...scope, generation: view.generation }))?.length).toBeGreaterThan(1000);
    const page = await client.newPage({ viewport: { width: 1440, height: 940 }, hasTouch: true });
    await page.goto("http://127.0.0.1:" + address.port + "/agents?bot=alpha");
    const preview = page.getByRole("button", { name: "Open Alpha’s screen" });
    await preview.getByRole("img", { name: "Current browser tab" }).waitFor({ timeout: 6000 });
    if (process.env.ARCHIPELAGO_SCREEN_CAPTURE) await page.screenshot({ path: ".scratch/158-" + engine.name() + "-public-preview.png" });
    await preview.tap();
    const dialog = page.getByRole("dialog", { name: "Alpha’s screen" });
    await dialog.getByText(/demo.playwright.dev/).waitFor({ timeout: 6000 });
    await dialog.evaluate(async node => { await Promise.all(node.getAnimations().map(animation => animation.finished)); });
    if (process.env.ARCHIPELAGO_SCREEN_CAPTURE) await page.screenshot({ path: ".scratch/158-" + engine.name() + "-public-viewer.png" });
    expect(readBrowserView(scope.agentId).control).toBe("agent");
  } finally {
    await client.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await closeBrowserForJob(scope);
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 45_000);
