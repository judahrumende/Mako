import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, webkit } from "playwright";
import { expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { createConfiguredAgent } from "../local-config.js";

async function fleet(check: (origin: string) => Promise<void>) {
  const home = mkdtempSync(path.join(tmpdir(), "screen-test-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
  const server = createDashboardServer();
  try {
    await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Inspect a catalogue", openRouterKey: "fixture" });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw Error("No dashboard");
    await check("http://127.0.0.1:" + address.port);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}

it("shows the selected agent's idle browser without starting work or accepting cross-origin control", async () => {
  await fleet(async origin => {
    const url = origin + "/api/agent-screen/alpha";
    expect(await (await fetch(url)).json()).toMatchObject({ status: "idle", jobId: null });
    expect((await fetch(url, { method: "POST", headers: { Origin: "https://other.invalid" } })).status).toBe(403);
    expect((await fetch(url, { headers: { "Sec-Fetch-Site": "cross-site" } })).status).toBe(403);
    expect((await fetch(origin + "/api/agent-screen/nonexistent")).status).toBe(404);
    const browser = await (process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium).launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1320, height: 850 } });
      await page.goto(origin + "/agents?bot=alpha");
      await page.getByRole("button", { name: "Alpha’s screen", exact: true }).getByText("Browser idle", { exact: true }).waitFor({ timeout: 8000 });
      expect(await (await fetch(url)).json()).toMatchObject({ status: "idle", jobId: null });
    } finally { await browser.close(); }
  });
}, 20000);

it("streams a real tab, fences competing input, and keeps the job open when the viewer collapses", async () => {
  const { browserForJob, closeBrowserForJob, performBrowserAction } = await import("../browser/agent-browser.js");
  const scope = { agentId: "alpha", jobId: "catalogue-review" };
  const url = "https://catalogue.example.com/list";
  await fleet(async origin => {
    const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
    const browser = await engine.launch();
    try {
      const session = await browserForJob(scope, url, () => {}, async () => ({
        status: 200, headers: { "content-type": "text/html" },
        body: Buffer.from('<button style="position:fixed;inset:0;width:100%;height:100%" onclick="this.textContent=123">Compare</button>'),
      }));
      await performBrowserAction(scope, url, () => {}, { action: "navigate", url });
      const inactive = await fetch(origin + "/api/agent-screen/alpha?job=finished");
      expect(inactive.status).toBe(200);
      expect(await inactive.json()).toMatchObject({ status: "idle", jobId: null, site: null, actions: [] });
      const { requestBrowserRegistration } = await import("../browser/records.js");
      requestBrowserRegistration(scope, "https://catalogue.example.com/register", "Registration complete");
      const page = await browser.newPage({ viewport: { width: 1360, height: 850 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(7000);
      await page.goto(origin + "/agents?bot=alpha");
      await page.getByRole("button", { name: "Open Alpha’s screen" }).click();
      const viewer = page.getByRole("dialog", { name: "Alpha’s screen" });
      if (process.env.ARCHIPELAGO_SCREEN_CAPTURE) await page.screenshot({ path: ".scratch/158-viewer.png" });
      await viewer.getByText("https://catalogue.example.com/register", { exact: true }).waitFor();
      await viewer.getByRole("button", { name: "Decline registration" }).click();
      await viewer.getByRole("button", { name: "Decline registration" }).waitFor({ state: "hidden" });
      await viewer.getByRole("button", { name: "Take control" }).click();
      await viewer.getByRole("button", { name: "Hand back" }).waitFor();
      const screen = viewer.getByRole("img", { name: "Current browser tab" });
      await screen.waitFor();
      if (process.env.ARCHIPELAGO_SCREEN_CAPTURE) await page.screenshot({ path: ".scratch/158-live.png" });
      await viewer.getByRole("button", { name: "Teach a task" }).click();
      await viewer.getByRole("button", { name: "End recording" }).waitFor();
      await screen.click();
      await session.page.getByText("123", { exact: true }).waitFor({ timeout: 4000 });
      await viewer.getByRole("button", { name: "End recording" }).click();
      await viewer.getByRole("button", { name: "Save workflow" }).click();
      await viewer.getByText("Workflow saved.", { exact: true }).waitFor();
      const api = origin + "/api/agent-screen/alpha";
      const history = async () => (await (await fetch(api + "?history=1")).json()).screenshots;
      expect(await history()).toEqual([]);
      await viewer.getByRole("button", { name: "Save screenshot" }).click();
      await vi.waitFor(async () => expect(await history()).toHaveLength(1), { timeout: 4000 });
      await viewer.getByRole("button", { name: "Delete screenshots" }).click();
      await vi.waitFor(async () => expect(await history()).toEqual([]), { timeout: 4000 });
      const view = await (await fetch(api)).json();
      expect(view.control).toBe("owner");
      const other = await fetch(api, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify({ ...scope, generation: view.generation, action: "takeover", client: crypto.randomUUID() }) });
      expect(other.status).toBe(409);
      await viewer.getByRole("button", { name: "Hand back" }).click();
      await viewer.getByRole("button", { name: "Take control" }).waitFor();
      await page.setViewportSize({ width: 320, height: 740 });
      for (const theme of ["light", "dark"]) {
        await page.evaluate(mode => window.archipelagoTheme.setPreference(mode), theme);
        expect(await viewer.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
      }
      if (process.env.ARCHIPELAGO_SCREEN_CAPTURE) await page.screenshot({ path: ".scratch/158-narrow.png" });
      await page.keyboard.press("Escape");
      await viewer.waitFor({ state: "hidden" });
      expect(await (await fetch(api)).json()).toMatchObject({ control: "agent", jobId: scope.jobId });
      await page.setViewportSize({ width: 1360, height: 850 });
      if (process.env.ARCHIPELAGO_SCREEN_CAPTURE) await page.screenshot({ path: ".scratch/158-preview.png" });
      await page.getByRole("button", { name: "Open Alpha’s screen" }).click();
      await viewer.getByRole("button", { name: "Take control" }).click();
      await viewer.getByRole("button", { name: "Hand back" }).waitFor();
      await viewer.getByRole("button", { name: "Teach a task" }).click();
      await viewer.getByRole("button", { name: "End recording" }).waitFor();
      await page.goto("about:blank");
      await vi.waitFor(async () => expect(await (await fetch(api)).json()).toMatchObject({ control: "waiting", teaching: false }), { timeout: 4000 });
      expect((await fetch(api + "?job=wrong&frame=" + view.generation)).status).toBe(404);
    } finally {
      await browser.close();
      await closeBrowserForJob(scope);
    }
  });
}, 45000);

it("surfaces a verification request on Home, hides codes, and waits for the site to clear it without replay", async () => {
  const { browserForJob, closeBrowserForJob, performBrowserAction, readBrowserView } = await import("../browser/agent-browser.js");
  const scope = { agentId: "alpha", jobId: "website-access" };
  const url = "https://catalogue.example.com/access";
  await fleet(async origin => {
    const browser = await (process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium).launch();
    const calls: string[] = [];
    const session = await browserForJob(scope, url, () => {}, async request => {
      calls.push(request.method);
      return { status: 200, headers: { "content-type": "text/html" },
        body: Buffer.from('<h1>Enter verification code</h1><input autocomplete="one-time-code" value="987654"><p>987654</p>') };
    });
    const running = performBrowserAction(scope, url, () => {}, { action: "navigate", url });
    try {
      await vi.waitFor(() => expect(readBrowserView("alpha")).toMatchObject({ status: "paused", sensitive: true, verification: "authentication" }));
      const page = await browser.newPage({ viewport: { width: 390, height: 830 } });
      page.setDefaultTimeout(7000);
      await page.goto(origin + "/workspace");
      const link = page.getByRole("link", { name: "Review verification" });
      await link.waitFor();
      expect(await link.getAttribute("href")).toContain("run=website-access");
      await link.click();
      const viewer = page.getByRole("dialog", { name: "Alpha’s screen" });
      await viewer.getByText(/trusted device/).waitFor();
      expect(await viewer.innerText()).not.toContain("987654");
      expect(await viewer.getByRole("button", { name: "Save screenshot" }).count()).toBe(0);
      const v = readBrowserView("alpha");
      const api = origin + "/api/agent-screen/alpha";
      expect((await fetch(api + "?job=website-access&frame=" + v.generation)).status).toBe(409);
      await session.page.setContent("<h1>Catalogue</h1>");
      const result = await running;
      expect(result).toContain("Inspect");
      expect(result).not.toContain("987654");
      expect(calls).toEqual(["GET"]);
      expect(readBrowserView("alpha").control).toBe("agent");
      expect((await (await fetch(origin + "/api/browser-attention")).json()).requests).toEqual([]);
    } finally {
      await closeBrowserForJob(scope);
      await running;
      await browser.close();
    }
  });
}, 30000);

it("cancels a pending screen read when the dashboard leaves and resumes it when restored", async () => {
  await fleet(async origin => {
    const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
    const browser = await engine.launch();
    const page = await browser.newPage();
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    try {
      let requests = 0;
      await page.route("**/api/agent-screen/alpha", async route => {
        requests++;
        if (requests === 1) {
          await held;
          await route.abort().catch(() => {});
        } else await route.continue();
      });
      const started = page.waitForRequest("**/api/agent-screen/alpha");
      await page.goto(origin + "/agents?bot=alpha");
      await started;
      const failed = page.waitForEvent("requestfailed", {
        predicate: request => request.url().endsWith("/api/agent-screen/alpha"), timeout: 3000,
      });
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
      await failed;
      release();
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
      await page.getByRole("button", { name: "Alpha’s screen", exact: true }).getByText("Browser idle", { exact: true }).waitFor();
      expect(requests).toBeGreaterThan(1);
    } finally {
      release();
      await browser.close();
    }
  });
}, 15000);
