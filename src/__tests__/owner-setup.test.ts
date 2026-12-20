import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, webkit } from "playwright";
import { expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { privateWrite } from "../inference/chatgpt-session.js";

it("launches a single real Chief after inline capped API setup and recovers a lost creation response", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-owner-setup-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  const now = Date.now();
  privateWrite("chatgpt-session.json", JSON.stringify({
    clientId: "fixture-client", subject: "fixture-subject", email: "owner@example.test",
    accessToken: "fixture-access", refreshToken: "fixture-refresh", idToken: "fixture-id",
    model: "gpt-6-luna", scopes: ["chatgpt.tokens.use.direct"],
    expiresAt: now + 60_000, checkedAt: now, refreshedAt: now,
  }));
  const actualFetch = globalThis.fetch;
  let keyChecks = 0;
  vi.stubGlobal("fetch", async (input: Request | URL | string, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return actualFetch(input, init);
    if (url.href === "https://api.openai.com/v1/models/gpt-6-luna") {
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer fixture-luna-key");
      keyChecks++;
      return Response.json({ id: "gpt-6-luna" });
    }
    throw new Error("No external provider activity is authorized in this test.");
  });
  const server = createDashboardServer();
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a local dashboard.");
    const origin = `http://127.0.0.1:${address.port}`;
    browser = await (process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium).launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1268, height: 789 }, reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
    await page.goto(`${origin}/agents/new/chief-of-staff`);
    await page.getByRole("heading", { name: "Connect your AI" }).waitFor();
    for (const theme of ["light", "dark"]) {
      const contrast = await page.evaluate(theme => {
        document.documentElement.dataset.theme = theme;
        function luminance(rgb: string) {
          const [r, g, b] = rgb.match(/[0-9.]+/g)!.map(value => {
            const channel = Number(value) / 255;
            return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        }
        const panel = document.querySelector(".owner-setup-content")!;
        const background = luminance(getComputedStyle(panel).backgroundColor);
        return Array.from(panel.querySelectorAll('[data-owner-page="connect"] :is(h2,h3,summary,a)'), element => {
          const ink = luminance(getComputedStyle(element).color);
          return (Math.max(ink, background) + 0.05) / (Math.min(ink, background) + 0.05);
        });
      }, theme);
      expect(contrast.length).toBeGreaterThanOrEqual(5);
      expect(Math.min(...contrast)).toBeGreaterThanOrEqual(4.5);
    }
    expect(await page.locator(".owner-setup-stages li").allTextContents()).toEqual(["Connect", "Invest", "Enable", "Launch"]);
    expect(await page.getByText("Connected as owner@example.test", { exact: false }).isVisible()).toBe(true);
    await page.getByRole("button", { name: "Continue to invest" }).click();
    await page.getByText("Connect both ChatGPT and the capped OpenAI API before continuing.").waitFor();
    const key = page.getByLabel("OpenAI API key");
    await key.fill("fixture-luna-key");
    await page.getByRole("button", { name: "Check and save API key" }).click();
    await page.getByText("GPT-6 Luna access checked.", { exact: false }).waitFor();
    expect(keyChecks).toBe(1);
    expect(await key.inputValue()).toBe("");

    await page.getByRole("button", { name: "Continue to invest" }).click();
    const funds = page.getByLabel("Starting funds (AUD)");
    expect(await funds.inputValue()).toBe("20.00");
    await funds.fill("0.00");
    await page.getByRole("button", { name: "Back" }).click();
    await page.reload();
    await page.getByRole("button", { name: "Continue to invest" }).click();
    expect(await funds.inputValue()).toBe("0.00");
    await page.getByText("See an illustrative 90-day forecast").click();
    expect(await page.locator("#owner-forecast-summary").textContent()).toContain("With no sales");
    await page.getByText("How your investment could become revenue").click();
    await page.getByRole("button", { name: "Replay illustration" }).waitFor();
    await page.locator(".owner-model-receipt[data-confirmed=true]").waitFor();
    for (const width of [1268, 390, 320]) {
      await page.setViewportSize({ width, height: 789 });
      await expect.poll(() => page.evaluate(() => ({ content: document.documentElement.scrollWidth, viewport: innerWidth })),
        { timeout: 5_000 }).toMatchObject({ content: width, viewport: width });
    }
    await page.getByRole("button", { name: "Replay illustration" }).click();
    await page.locator(".owner-model-receipt[data-confirmed=true]").waitFor();
    await page.getByRole("button", { name: "Save and continue" }).click();
    await page.getByRole("heading", { name: "Enable business operations" }).waitFor();
    expect(await page.getByRole("link", { name: "set up Westpac OnlinePay" }).getAttribute("href")).toBe("/finance?tab=checkout");
    await page.getByText("Research-only launch", { exact: true }).waitFor();
    const sales = await actualFetch(`${origin}/api/sales`).then(response => response.json());
    const salesRoute = `${origin}/api/sales`;
    await page.route(salesRoute, route => route.fulfill({ json: {
      ...sales, business: { ...sales.business, connected: true, enabled: true, allowanceMills: 10000 },
      search: { ...sales.search, enabled: true, demandTest: null },
    } }));
    await page.reload();
    await page.getByText("Approve an active, funded demand test before purchasing the inbox.").waitFor();
    expect(await page.getByRole("button", { name: "Create business inbox" }).count()).toBe(0);
    await page.unroute(salesRoute);
    await page.reload();
    await page.getByText("Research-only launch", { exact: true }).waitFor();
    const payment = () => actualFetch(`${origin}/api/payments`).then(response => response.json());
    expect((await payment()).budget).toMatchObject({ configured: true, seedCents: 0, reserveCents: 1000 });
    await page.getByLabel("Account name").fill("Fixture bank");
    await page.getByLabel("BSB").fill("123-456");
    await page.getByLabel("Account number").fill("123456789");
    await page.getByLabel("Composio project API key").fill("fixture-business-key");
    const storage = () => page.evaluate(() => JSON.stringify({ sessionStorage, localStorage }));
    for (const secret of ["fixture-luna-key", "fixture-business-key", "Fixture bank", "123456789"]) {
      expect(await storage()).not.toContain(secret);
    }
    await page.reload();
    await page.getByRole("heading", { name: "Enable business operations" }).waitFor();
    expect(await page.getByLabel("Composio project API key").inputValue()).toBe("");
    expect(await page.getByLabel("Account number").inputValue()).toBe("");
    await page.getByLabel("Account name").fill("Fixture bank");
    await page.getByLabel("BSB").fill("123-456");
    await page.getByLabel("Account number").fill("123456789");
    await page.getByRole("button", { name: "Continue with research only" }).click();
    await page.getByRole("heading", { name: "Launch your Chief of Staff" }).waitFor();
    expect((await payment()).bank).toEqual({ name: "Fixture bank", bsb: "123456", accountNumber: "123456789" });
    expect(await page.locator("#owner-review").textContent()).toContain("Research only");
    expect(await page.locator("#owner-review").textContent()).toContain("account ending 6789");
    expect(await page.locator("#owner-review").textContent()).not.toContain("123456789");

    let launchRequests = 0;
    await page.route("**/api/agents", async route => {
      if (route.request().method() !== "POST") return route.continue();
      launchRequests++;
      expect(route.request().postDataJSON()).toMatchObject({
        id: "chief-of-staff", name: "Chief of Staff", provider: "openai", launchAutopilot: true,
      });
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      await route.abort();
    });
    await page.getByRole("button", { name: "Launch Mako" }).click();
    await page.getByRole("button", { name: "Check creation" }).waitFor();
    expect(await page.getByRole("button", { name: "Launch Mako" }).isDisabled()).toBe(true);
    await page.getByRole("button", { name: "Check creation" }).click();
    await page.waitForURL(`${origin}/chief?launch=1`);
    expect(launchRequests).toBe(1);
    const agent = await actualFetch(`${origin}/api/agents/chief-of-staff`).then(response => response.json());
    expect(agent.providerChain).toEqual(["chatgpt", "openai"]);
    expect(agent.jobs.map((job: { id: string }) => job.id)).toEqual(["initial-review"]);
    expect(await storage()).not.toContain("archipelago.setup-draft:/agents/new/chief-of-staff");
    expect(errors).toEqual([]);
  } finally {
    await browser?.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
}, 45_000);
