import { it, expect, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { createDashboardServer } from "../dashboard/server.js";
import { pauseFleet } from "../state/fleet-state.js";

vi.mock("../dashboard/dashboard-runtime.js", () => ({ startDashboardRuntime: () => {} }));

it.each([chromium, webkit])("shows honest Settings readiness states across route reloads and layouts", async engine => {
  const home = mkdtempSync(join(tmpdir(), "settings-readiness-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", undefined);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN", undefined);
  const server = createDashboardServer();
  const browser = await engine.launch();
  let mode: "connected" | "empty" | "fixture" | "unavailable" = "connected";
  try {
    pauseFleet(true);
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Missing server address");
    const origin = "http://127.0.0.1:" + address.port;
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(15000);
    const errors: string[] = [];
    const visible = async (text: string, exact = false) => {
      const item = page.getByText(text, { exact });
      await item.waitFor({ state: "visible" });
      expect(await item.isVisible()).toBe(true);
    };
    const buttonDisabled = async (name: string) => {
      const item = page.getByRole("button", { name });
      await item.waitFor({ state: "visible" });
      expect(await item.isDisabled()).toBe(true);
    };
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/api/chatgpt", route => mode === "unavailable"
      ? route.fulfill({ status: 503, json: { error: "Connection check unavailable" } })
      : route.fulfill({ json: mode === "connected" ? { connected: true, email: "owner@example.invalid", model: "GPT-6 Luna" }
        : mode === "fixture" ? { connected: false, fixture: true } : { connected: false } }));
    await page.route("**/api/openai", route => mode === "unavailable"
      ? route.fulfill({ status: 503, json: { error: "Connection check unavailable" } })
      : route.fulfill({ json: mode === "connected" ? { connected: true }
        : mode === "fixture" ? { connected: false } : { connected: false } }));
    await page.route("**/api/workspace-readiness", route => mode === "unavailable"
      ? route.fulfill({ status: 503, json: { error: "Readiness check unavailable" } })
      : route.fulfill({ json: { mode: mode === "fixture" ? "fixture" : "off" } }));

    await page.goto(origin + "/settings?theme=light#connections", { waitUntil: "domcontentloaded" });
    expect(await page.locator("html").getAttribute("data-theme")).toBe("light");
    await visible("AI connections ready: 2 of 2");
    await visible("Connected as owner@example.invalid · GPT-6 Luna");
    await visible("GPT-6 Luna access checked.");
    await visible("Jobs are turned off.");
    expect(await page.getByRole("button", { name: "Launch commercial reviews" }).count()).toBe(0);

    const nav = page.getByRole("navigation", { name: "Settings sections" });
    expect(await nav.getByRole("link", { name: "Connections" }).isVisible()).toBe(true);
    await page.getByLabel("OpenAI API key").focus();
    expect(await page.getByLabel("OpenAI API key").evaluate(el => el === document.activeElement)).toBe(true);
    await page.reload({ waitUntil: "domcontentloaded" });
    await visible("AI connections ready: 2 of 2");

    await page.goto(origin + "/settings?theme=light#commercial", { waitUntil: "domcontentloaded" });
    await visible("Commercial readiness");
    await visible("Resume fleet automation");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(origin + "/settings?theme=dark#connections", { waitUntil: "domcontentloaded" });
    expect(await page.locator("html").getAttribute("data-theme")).toBe("dark");
    await visible("Connected as owner@example.invalid · GPT-6 Luna");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);

    mode = "empty";
    await page.reload({ waitUntil: "domcontentloaded" });
    await visible("AI connections ready: 0 of 2");
    await visible("Not connected", true);
    await visible("Not connected. Connect to run jobs.");

    mode = "fixture";
    await page.reload({ waitUntil: "domcontentloaded" });
    await visible("AI connections ready: Unavailable of 2");
    await visible("ChatGPT is disabled in fixture mode.");
    await visible("OpenAI API is disabled in fixture mode.");
    await buttonDisabled("Connect ChatGPT");
    await buttonDisabled("Check and save API key");
    await visible("This workspace uses a test fixture for jobs.");

    mode = "unavailable";
    await page.reload({ waitUntil: "domcontentloaded" });
    await visible("AI connections ready: Unavailable of 2");
    await visible("Couldn’t check ChatGPT.");
    await visible("Couldn’t check OpenAI API.");
    await visible("Couldn’t check job availability.");
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).not.toBe("");
    expect(errors).toEqual([]);
  } finally {
    pauseFleet(false);
    await browser.close();
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 60000);
