import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { captureBrowserFrame, closeBrowserForJob, performBrowserAction, readBrowserView } from "../browser/agent-browser.js";

it.runIf(process.env.ARCHIPELAGO_PUBLIC_BROWSER_CHECK === "1")("reads a public Playwright demo through the production DNS bridge and renders a real frame", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "browser-public-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const scope = { agentId: "alpha", jobId: "public-read" };
  const url = "https://demo.playwright.dev/todomvc/";
  try {
    const result = await performBrowserAction(scope, url, () => {}, { action: "navigate", url });
    expect(result).toContain("todos");
    const view = readBrowserView(scope.agentId);
    expect(view.site).toBe("https://demo.playwright.dev");
    expect((await captureBrowserFrame({ ...scope, generation: view.generation }))?.length).toBeGreaterThan(1000);
  } finally {
    await closeBrowserForJob(scope);
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 45_000);
