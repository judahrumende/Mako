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
  const { connectionEvidence } = await import("../connection-evidence.js");
  connectionEvidence("chatgpt", "fixture-subject", "fixture-client", "owner@example.test", "fixture-access", "fixture-refresh").record("verified");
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
    try {
      await page.getByRole("heading", { name: "Connect your AI" }).waitFor({ timeout: 12_000 });
    } catch (error) {
      throw new Error(`Setup did not mount: ${errors.join("; ")} · ${(await page.locator("body").innerText()).slice(0, 1200)}`, { cause: error });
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
    const checked = await actualFetch(`${origin}/api/openai/check`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: "{}",
    });
    expect(checked.status).toBe(200);
    expect(await checked.text()).not.toContain("fixture-luna-key");
    expect(keyChecks).toBe(2);

    await page.getByRole("button", { name: "Continue to invest" }).click();
    const funds = page.getByLabel("Starting funds (AUD)");
    expect(await funds.inputValue()).toBe("20.00");
    await page.getByRole("button", { name: "AUD 0", exact: true }).press("Enter");
    expect(await funds.inputValue()).toBe("0.00");
    for (const theme of ["light", "dark"]) {
      await page.evaluate(value => localStorage.setItem("archipelago.theme", value), theme);
      await page.reload();
      await page.getByRole("heading", { name: "Invest in your workspace" }).waitFor();
      expect(await funds.inputValue()).toBe("0.00");
      expect(await page.getByRole("button", { name: "AUD 0", exact: true }).getAttribute("aria-pressed")).toBe("true");
    }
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
    expect(await page.locator("#owner-next").isDisabled()).toBe(true);
    await page.getByRole("button", { name: "Edit mandate" }).click();
    await page.getByLabel("Research public opportunities").check();
    const mandateReserve = page.getByLabel("Protected reserve (AUD)");
    await mandateReserve.selectOption({ label: "0.00" });
    await page.getByRole("button", { name: "Review terms" }).click();
    await page.reload();
    await page.getByRole("heading", { name: "Enable business operations" }).waitFor();
    expect(await page.getByRole("button", { name: "Confirm mandate" }).count()).toBe(0);
    await page.getByLabel("Research public opportunities").waitFor({ timeout: 3000 });
    expect(await page.getByLabel("Research public opportunities").isChecked()).toBe(true);
    expect(await mandateReserve.inputValue()).toBe("0.00");
    const mandate = () => actualFetch(`${origin}/api/operating-mandate`).then(response => response.json());
    expect((await mandate()).current).toBeNull();
    await page.getByRole("button", { name: "Review terms" }).click();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.reload();
    await page.getByText("No mandate confirmed").waitFor();
    await page.getByRole("button", { name: "Edit mandate" }).click();
    expect(await page.getByLabel("Research public opportunities").isChecked()).toBe(false);
    await page.getByRole("button", { name: "Research only", exact: true }).click();
    expect(await page.getByLabel("Research public opportunities").isChecked()).toBe(true);
    expect(await page.getByLabel("OpenAI API", { exact: true }).isChecked()).toBe(true);
    await page.getByLabel("OpenAI API", { exact: true }).check();
    await page.getByLabel("Fleet monthly ceiling (USD)").selectOption({ label: "10.00" });
    await page.getByRole("button", { name: "Review terms" }).click();
    await page.getByRole("button", { name: "Confirm mandate" }).click();
    await page.getByText(/Effective revision 1/).waitFor();
    await page.reload();
    await page.getByText(/Effective revision 1/).waitFor();
    expect(await page.getByText(/draft.*changed/i).count()).toBe(0);
    await page.getByRole("button", { name: "Edit mandate" }).click();
    await mandateReserve.selectOption({ label: "0.00" });
    const saved = (await mandate()).current;
    const newer = await actualFetch(`${origin}/api/operating-mandate`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: true, expectedRevision: 1, policyVersion: saved.policyVersion,
        terms: { ...saved.terms, reserveAudCents: 2000 } }),
    });
    expect(newer.status).toBe(200);
    await page.reload();
    await page.getByText(/Effective revision 2/).waitFor();
    await page.getByText(/draft.*changed/i).waitFor();
    await page.getByRole("button", { name: "Edit mandate" }).click();
    expect(await mandateReserve.inputValue()).toBe("20.00");
    await mandateReserve.selectOption({ label: "0.00" });
    await page.evaluate(() => {
      const key = `archipelago.setup-draft:${location.pathname}`;
      const draft = JSON.parse(sessionStorage.getItem(key) ?? "{}");
      draft.mandate.policyVersion = 1;
      sessionStorage.setItem(key, JSON.stringify(draft));
    });
    await page.reload();
    await page.getByText(/draft.*changed/i).waitFor();
    await page.getByRole("button", { name: "Edit mandate" }).click();
    expect(await mandateReserve.inputValue()).toBe("20.00");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    expect((await mandate()).current.revision).toBe(2);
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
    expect(await page.locator("#owner-review").textContent()).toContain("Bank receipts require manual confirmation");
    expect(await page.locator("#owner-review").textContent()).toContain("cumulative minimum");
    const setup = await actualFetch(`${origin}/api/autopilot-setup`).then(response => response.json());
    expect(setup.bank.state).toBe("manual");
    await page.getByRole("button", { name: "Edit receiving payments" }).click();
    if (!await page.locator("#owner-bank-editor").evaluate(node => (node as HTMLDetailsElement).open)) {
      await page.getByText("Edit receiving details").click();
    }
    await page.getByRole("button", { name: "Confirm saved bank details" }).click();
    await page.getByText("Confirm the saved details against your bank first.").waitFor();
    await page.getByLabel("I checked these saved details against my bank.").check();
    await page.getByRole("button", { name: "Confirm saved bank details" }).click();
    await page.getByText("Saved bank details confirmed.").waitFor();
    await page.getByRole("button", { name: "Continue with research only" }).click();
    await page.getByRole("heading", { name: "Launch your Chief of Staff" }).waitFor();

    let launchRequests = 0;
    await page.route("**/api/agents", async route => {
      if (route.request().method() !== "POST") return route.continue();
      launchRequests++;
      expect(route.request().postDataJSON()).toMatchObject({
        id: "chief-of-staff", name: "Chief of Staff", provider: "openai", launchAutopilot: true, mandateRevision: 2,
      });
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      await route.abort();
    });
    await page.getByRole("button", { name: "Launch Archipelago" }).click();
    await page.getByRole("button", { name: "Check creation" }).waitFor();
    expect(await page.getByRole("button", { name: "Launch Archipelago" }).isDisabled()).toBe(true);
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
