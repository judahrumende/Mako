import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, webkit } from "playwright";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { createConfiguredAgent } from "../local-config.js";
import { withFinance } from "../manual-finance.js";
import { confirmOperatingMandate } from "../operating-mandate.js";
import { requestOperatingExpense } from "../operating-expense-service.js";

let home: string;
let server: ReturnType<typeof createDashboardServer>;
let origin: string;

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "expense-dashboard-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  const localFetch = globalThis.fetch;
  vi.stubGlobal("fetch", (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith("http://127.0.0.1:")) throw new Error("External requests are disabled in this fixture.");
    return localFetch(input, init);
  });
  await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Review.", openRouterKey: "fixture" });
  confirmOperatingMandate({ confirm: true, expectedRevision: 0, policyVersion: 3, terms: {
    research: true, supplierAudits: false, manageTeams: false, customerReplies: false,
    openAi: true, tavily: false, agentMail: false, inboundOnly: true,
    monthlyAudCents: 5000, monthlyUsdCents: 0, reserveAudCents: 1000, growthPercent: 30,
  } });
  withFinance(finance => finance.saveBudget({ seedCents: 1700, reserveCents: 1000, reinvestPercent: 30, minimumReturnPercent: 200 }));
  requestOperatingExpense({ id: "hosting", service: "Hosting", purpose: "Keep service running", scope: "fleet",
    agent: "chief-of-staff", currency: "AUD", amountCents: 1200, capCents: 1200 });
  server = createDashboardServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing local listener.");
  origin = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(home, { recursive: true, force: true });
});

it("shows one durable funding gap on Home and records a decline without paying", async () => {
  const browser = await (process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium).launch();
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 700 }, reducedMotion: "reduce" });
    await page.goto(`${origin}/workspace`);
    await page.getByRole("heading", { name: "Operating funding requests" }).waitFor();
    await page.getByText("Funding gap", { exact: true }).waitFor();
    for (const theme of ["light", "dark"]) {
      await page.evaluate(value => (window as unknown as { archipelagoTheme: { setPreference: (value: string) => void } }).archipelagoTheme.setPreference(value), theme);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    }
    await page.getByRole("button", { name: "Approve request" }).click();
    await page.getByRole("button", { name: "Check funding and reserve" }).waitFor();
    await page.reload();
    await page.getByRole("button", { name: "Decline request" }).click();
    await page.getByRole("heading", { name: "Operating funding requests" }).waitFor({ state: "hidden" });
    await page.goto(`${origin}/finance`);
    await page.getByRole("heading", { name: "Operating funds and payouts" }).waitFor();
    await page.getByText("Expenses by service and agent").click();
    await page.getByText("declined", { exact: true }).waitFor();
    const denied = await fetch(`${origin}/api/operating-expenses`, { method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://evil.example" },
      body: JSON.stringify({ action: "decide", id: "hosting", decision: "approved", confirm: true }) });
    expect(denied.status).toBe(403);
  } finally { await browser.close(); }
}, 30_000);
