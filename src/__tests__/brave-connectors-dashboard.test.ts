import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";

it.each(["skip", "connect"])("offers shared Brave Search during Chief setup (%s)", async setup => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-brave-"));
  const home = path.join(directory, "fleet");
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const actualFetch = globalThis.fetch;
  const searches: { key: string | null; query: string | null }[] = [];
  const secret = "fixture-brave-secret";
  const invalid = "fixture-invalid-secret";
  const legacy = "fixture-legacy-secret";
  let outage = false;
  let searchGate: Promise<void> | undefined;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return actualFetch(input, init);
    if (url.hostname !== "api.search.brave.com") throw new Error("Unexpected outbound service.");
    const key = new Headers(init?.headers).get("X-Subscription-Token");
    const query = url.searchParams.get("q");
    searches.push({ key, query });
    await searchGate;
    if (key === invalid) return new Response(invalid, { status: 401 });
    if (outage) throw new Error(secret);
    expect(url.searchParams.get("safesearch")).toBe("strict");
    if (query === "Public search connection check") {
      expect(key).toBe(secret);
      expect(url.searchParams.get("count")).toBe("1");
      return Response.json({ type: "search", web: { results: [{
        title: "Connection check only", url: "https://example.com/check", description: "Not a discovered lead.",
      }] } });
    }
    expect(key).toBe(legacy);
    expect(query).toContain("Australia wholesale distributors");
    expect(url.searchParams.get("count")).toBe("8");
    return Response.json({ web: { results: [{
      title: "Distributor", url: "https://example.com/distributor", description: "Public distribution services.",
    }] } });
  });
  const server = createDashboardServer();
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected local dashboard.");
    const origin = `http://127.0.0.1:${address.port}`;
    const status = async () => {
      const response = await actualFetch(`${origin}/api/connectors`);
      expect(response.ok).toBe(true);
      const text = await response.text();
      for (const key of [secret, invalid, legacy]) expect(text).not.toContain(key);
      return JSON.parse(text).brave;
    };
    const post = (route: string, body: unknown, source = origin) => actualFetch(origin + route, {
      method: "POST", headers: { Origin: source, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1268, height: 789 }, reducedMotion: "reduce" });
    const setupSecret = page.getByLabel("Brave Search API key");
    const panel = page.locator('[data-agents-key="brave-connection"]');
    const approve = page.getByLabel("I approve one connection-check request, which may be billed by Brave.");
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    expect(await status()).toMatchObject({ state: "disconnected", configured: false, providerQuota: null });
    await page.goto(`${origin}/agents/new/chief-of-staff`);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByRole("button", { name: "Continue with this amount" }).click();
    await page.getByRole("button", { name: "Save and continue" }).click();
    await page.getByRole("button", { name: "Save and continue" }).click();
    await page.getByLabel("OpenRouter API key").fill("fixture-model-key");
    await page.getByRole("button", { name: "Continue to shared tools" }).click();
    await page.getByRole("heading", { name: "Connect shared tools" }).waitFor();
    await setupSecret.fill(secret);
    const storedDraft = await page.evaluate(() => JSON.stringify({ session: sessionStorage, local: localStorage }));
    expect(storedDraft).not.toContain(secret);
    if (setup === "skip") {
      await page.getByRole("button", { name: "Skip for now" }).click();
      expect(await setupSecret.inputValue()).toBe("");
      expect(searches).toHaveLength(0);
      expect(await status()).toMatchObject({ state: "disconnected", configured: false });
    } else {
      const before = searches.length;
      await page.getByRole("button", { name: "Check and save Brave Search" }).click();
      await page.getByText("Confirm the connection check before continuing.").waitFor();
      expect(searches).toHaveLength(before);
      await approve.check();
      await page.getByRole("button", { name: "Check and save Brave Search" }).click();
      await page.getByRole("button", { name: "Reconnect Brave Search" }).waitFor();
      expect(await setupSecret.inputValue()).toBe("");
      expect(await status()).toMatchObject({ state: "connected", configured: true, enabled: false, operation: "connection check" });
      await page.getByRole("button", { name: "Review setup" }).click();
      await page.getByText("Brave Search · Connected", { exact: true }).waitFor();
    }
    await page.getByRole("button", { name: "Create Chief of Staff" }).click();
    await page.getByRole("heading", { name: "What can I help with?", exact: true, level: 1 }).waitFor();
    await page.goto(`${origin}/agents?bot=chief-of-staff`);
    await page.getByRole("button", { name: "Open agent context" }).click();
    await page.getByRole("tab", { name: "Connectors" }).click();
    await panel.getByText(setup === "skip" ? "Disconnected" : "Connected", { exact: true }).waitFor();
    if (setup === "skip") {
      await panel.getByRole("link", { name: "Manage shared Brave Search" }).click();
      await page.getByLabel("Brave Search API key").fill(invalid);
      expect((await post("/api/connectors", { action: "connect-brave", key: secret, approved: true }, "http://example.net")).status).toBe(403);
      expect((await post("/api/connectors", { action: "connect-brave", key: secret, approved: false })).status).toBe(400);
      expect(searches).toHaveLength(0);
      await approve.check();
      await page.getByRole("button", { name: "Check and save Brave Search" }).click();
      await page.locator("#brave-connection").getByText("Unavailable", { exact: true }).waitFor();
      expect(await status()).toMatchObject({ state: "unavailable", configured: true, enabled: false });
      await page.reload();
      await page.locator("#brave-connection").getByText("Unavailable", { exact: true }).waitFor();
      expect((await post("/api/sales", { action: "save-search", key: legacy, market: "Australia", enabled: true })).status).toBe(200);
      expect(await status()).toMatchObject({ state: "unverified", configured: true, enabled: true, checkedAt: null });
      await page.reload();
      await page.locator("#brave-connection").getByText("Unverified", { exact: true }).waitFor();
      expect((await post("/api/sales", { action: "restart-demand-test", hypothesis: "Australia: supplier price audit",
        channel: "introductions", approved: true })).status).toBe(200);
      expect(await status()).toMatchObject({ permissions: { salesDiscovery: true, ordinaryResearch: false },
        salesDiscovery: { available: 1, dailyLimit: 1, claimedToday: 0 } });
      expect((await post("/api/sales", { action: "discover" })).status).toBe(200);
      expect(await status()).toMatchObject({ state: "connected", operation: "sales discovery", salesDiscovery: { available: 0, claimedToday: 1 } });
      await setupSecret.fill(secret);
      await approve.check();
      await page.getByRole("button", { name: "Reconnect Brave Search" }).click();
      await page.locator("#brave-connection").getByText("Connected", { exact: true }).waitFor();
      expect(await status()).toMatchObject({ state: "connected", enabled: true, salesDiscovery: { available: 0, claimedToday: 1 } });
      await setupSecret.fill(invalid);
      await approve.check();
      await page.getByRole("button", { name: "Reconnect Brave Search" }).click();
      await page.getByText(/Your previous key has been kept/).waitFor();
      expect(await status()).toMatchObject({ state: "connected" });
      outage = true;
      let releaseSearch = () => {};
      searchGate = new Promise<void>(resolve => { releaseSearch = resolve; });
      await approve.check();
      try {
        await page.getByRole("button", { name: "Reconnect Brave Search" }).click();
        await page.getByText("Checking Brave Search…", { exact: true }).waitFor();
        await page.getByRole("button", { name: "Refresh" }).click();
        await page.locator("#sales-status").getByText("Saved.", { exact: true }).waitFor();
        expect(await page.getByRole("button", { name: "Reconnect Brave Search" }).isDisabled()).toBe(true);
        await page.getByText("Checking Brave Search…", { exact: true }).waitFor();
      } finally {
        releaseSearch();
      }
      searchGate = undefined;
      await page.locator("#brave-connection").getByText("Unavailable", { exact: true }).waitFor();
      expect(await status()).toMatchObject({ state: "unavailable" });
      outage = false;
      await approve.check();
      await page.getByRole("button", { name: "Reconnect Brave Search" }).click();
      await page.locator("#brave-connection").getByText("Connected", { exact: true }).waitFor();
      expect((await post("/api/sales", { action: "discover" })).status).toBe(200);
      expect(searches.filter(call => call.query !== "Public search connection check")).toHaveLength(1);
      expect(await status()).toMatchObject({ operation: "connection check", salesDiscovery: { available: 0, claimedToday: 1 } });
      const sales = await (await actualFetch(`${origin}/api/sales`)).json();
      expect(sales.leads).toHaveLength(1);
      expect(sales.leads[0]).toMatchObject({ organization: "Distributor", stage: "found", email: null });
    } else {
      expect(searches).toEqual([{ key: secret, query: "Public search connection check" }]);
      expect(await status()).toMatchObject({ permissions: { salesDiscovery: false, ordinaryResearch: false }, salesDiscovery: { available: 0, claimedToday: 0 } });
    }
    expect((await post("/api/agents", { id: "worker", name: "Worker", instructions: "Research supplier prices.", openRouterKey: "fixture-worker-key" })).status).toBe(201);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${origin}/agents?bot=worker`);
    await page.getByRole("button", { name: "Open agent context" }).click();
    await page.getByRole("tab", { name: "Connectors" }).click();
    await panel.getByText("Connected", { exact: true }).waitFor();
    await panel.getByText("Brave account quota and billing are not reported here.").waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const calls = searches.length;
    await page.reload();
    await page.getByRole("button", { name: "Open agent context" }).click();
    await page.getByRole("tab", { name: "Connectors" }).click();
    await panel.getByText("Connected", { exact: true }).waitFor();
    expect(searches).toHaveLength(calls);
    expect(await panel.innerText()).not.toContain(secret);
    expect(fs.statSync(path.join(home, "sales-search.json")).mode & 0o777).toBe(0o600);
    const backup = path.join(directory, "backup");
    execFileSync(process.execPath, ["scripts/backup-restore.mjs", "backup-fleet", home, backup]);
    expect(fs.existsSync(path.join(backup, "sales-search.json"))).toBe(false);
    const allFiles = fs.readdirSync(backup, { recursive: true, withFileTypes: true });
    for (const entry of allFiles.filter(entry => entry.isFile())) {
      expect(fs.readFileSync(path.join(entry.parentPath, entry.name)).includes(secret)).toBe(false);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser?.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
