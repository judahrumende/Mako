import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit, type Locator } from "playwright";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { createDashboardServer } from "../dashboard/server.js";
import { catalogueRevision } from "../commerce/service-mandate.js";

vi.mock("../dashboard/dashboard-runtime.js", () => ({ startDashboardRuntime: () => {} }));

const visible = async (locator: Locator) => locator.waitFor({ state: "visible" });

it("shows saved service scope separately from commercial readiness and offer evidence on Business Home", async () => {
  const home = mkdtempSync(join(tmpdir(), "business-home-scope-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", undefined);
  const server = createDashboardServer();
  try {
    await createConfiguredAgent({ id: "chief-of-staff", name: "Fixture Chief", instructions: "Review saved evidence.", openRouterKey: "fixture" });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Dashboard did not bind.");
    const origin = `http://127.0.0.1:${address.port}`;
    const post = async (path: string, body: object) => {
      const response = await fetch(origin + path, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const value = await response.json() as Record<string, unknown>;
      expect(response.status, JSON.stringify(value)).toBe(200);
      return value;
    };
    const current = await (await fetch(origin + "/api/commercial-operation/services")).json() as { version: number };
    await post("/api/commercial-operation/services", { action: "select", ids: ["csv-cleanup"], version: current.version,
      catalogue: catalogueRevision, confirmed: true });
    const commercial = await (await fetch(origin + "/api/commercial-operation")).json() as {
      enabled: boolean; running: boolean;
      readiness: { items: Array<{ id: string; status: string; scope: string }> };
      offerDecisions: { total: number };
    };
    expect(commercial).toMatchObject({ enabled: false, running: false });
    expect(commercial.readiness.items.find(item => item.id === "delivery")).toMatchObject({ status: "configured", scope: "Services · csv-cleanup" });
    expect(commercial.offerDecisions.total).toBe(0);

    for (const engine of [chromium, webkit]) {
      const browser = await engine.launch();
      try {
        for (const theme of ["light", "dark"]) for (const width of [390, 1280]) {
          const context = await browser.newContext({ viewport: { width, height: 820 } });
          await context.addInitScript(value => localStorage.setItem("archipelago.theme", value), theme);
          const page = await context.newPage();
          page.setDefaultTimeout(5_000);
          const errors: string[] = [];
          page.on("pageerror", error => errors.push(String(error)));
          page.on("console", message => { if (message.type() === "error" && !message.text().includes("status of 503")) errors.push(message.text()); });
          await page.goto(origin + "/workspace?business=1", { waitUntil: "domcontentloaded" });
          await page.waitForFunction(expected => document.documentElement.dataset.theme === expected, theme);
          const evidence = page.getByRole("region", { name: "Permitted work and offer evidence" });
          await visible(evidence);
          await visible(evidence.getByText("Commercial operation · Not active", { exact: true }));
          await visible(evidence.getByText(/csv-cleanup/));
          await visible(evidence.getByText("Delivery scope", { exact: true }));
          await visible(evidence.getByText("Configured", { exact: true }));
          await visible(evidence.getByText("No current offer decision is recorded."));
          expect(await evidence.innerText()).not.toMatch(/(?:^|\n)null(?:\n|$)/);
          expect(await page.locator("html").getAttribute("data-theme")).toBe(theme);
          expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
          await page.keyboard.press("Tab");
          expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
          await page.reload({ waitUntil: "domcontentloaded" });
          await visible(evidence.getByText("No current offer decision is recorded."));
          await page.route("**/api/commercial-operation", route => route.fulfill({ status: 503, contentType: "application/json", body: "{}" }));
          const failedRefresh = page.waitForResponse(response => response.url().includes("/api/commercial-operation") && response.status() === 503);
          await page.evaluate(() => window.dispatchEvent(new Event("focus")));
          await failedRefresh;
          await visible(evidence.getByText("Refresh unavailable. Showing the last confirmed scope and evidence.", { exact: true }));
          await visible(evidence.getByText(/csv-cleanup/));
          await context.close();
          expect(errors).toEqual([]);
        }
      } finally { await browser.close(); }
    }
  } finally {
    server.closeAllConnections();
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 90_000);
