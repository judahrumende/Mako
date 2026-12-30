import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { chromium, webkit } from "playwright";
import { createConfiguredAgent, setUnattended } from "../local-config.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { withFinance } from "../manual-finance.js";
import { decideOperation } from "../commerce/commercial-mandate.js";
import { restartSalesDemandTest } from "../sales.js";
import { commercialReadiness, confirmCommercialReadiness } from "../commerce/commercial-readiness.js";
import { commercialTick } from "../dashboard/commercial-operation.js";
import { createDashboardServer } from "../dashboard/server.js";
import { catalogueRevision, selectServices } from "../commerce/service-mandate.js";
import { recordVerifiedCustomerPayment } from "../commerce/customer-payment-ledger.js";
import { launchDeadline } from "../commerce/owner-clock.js";

vi.mock("../dashboard/dashboard-runtime.js", () => ({ startDashboardRuntime: () => {} }));

it("renders USD customer targets separately from AUD Owner goals and the USD bank objective in both themes", async () => {
  const home = mkdtempSync(join(tmpdir(), "commercial-target-view-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", undefined);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN", undefined);
  const launch = Date.now();
  try {
    const dir = await createConfiguredAgent({ id: "chief-of-staff", name: "Fixture Chief", instructions: "Review fixture work.", openRouterKey: "fixture" });
    const agentFile = join(dir, "agent.json");
    writeFileSync(agentFile, JSON.stringify({ ...JSON.parse(readFileSync(agentFile, "utf8")), providerChain: ["chatgpt", "openai"], unattended: false }));
    setUnattended(dir, { monthlyLimitNanos: 100_000_000, maxRequestNanos: 2_000_000 });
    privateWrite("openai-connection.json", JSON.stringify({ key: "fixture", checkedAt: launch }));
    privateWrite("sales-mail-session.json", JSON.stringify({ clientId: "fixture", clientSecret: "fixture", accessToken: "fixture",
      refreshToken: "fixture", expiresAt: launch + 3_600_000, email: "seller@example.invalid" }));
    withFinance(finance => {
      finance.saveBusinessIdentity({ name: "Fixture seller", abn: "51824753556", contact: "seller@example.invalid", gst: "not-registered", approved: true });
      finance.saveBank({ name: "Fixture account", bsb: "123456", accountNumber: "123456789" });
      finance.saveBudget({ seedCents: 10_000, reserveCents: 1_000, reinvestPercent: 50, minimumReturnPercent: 200 });
    });
    selectServices(["csv-cleanup"], 0, catalogueRevision, true);
    restartSalesDemandTest({ hypothesis: "Fixture CSV cleanup", channel: "introductions", serviceOnly: true, approved: true });
    for (const item of commercialReadiness(launch).items)
      confirmCommercialReadiness(item.id, "Fixture target-view evidence for " + item.id, true, launch, item.binding);
    decideOperation(true, 0, true, launch);
    await commercialTick(launch);

    const payment = { reference: "fixture-usd-order", business: "fixture-business", cohort: "1", sellerAbn: "51824753556",
      currency: "USD" as const, amountCents: 2_500 };
    await recordVerifiedCustomerPayment({ provider: "fixture", verify: async () => ({
      terms: payment, source: payment, paymentId: "fixture-pay-1", eventId: "fixture-event-1", revision: 1, paidAt: launch,
      mode: "live" as const, independent: true, state: "settled" as const, capturedCents: 2_500,
      refundedCents: 0, reversedCents: 0, feeCents: 100,
    }) }, "target-view-fixture");

    const server = createDashboardServer();
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Dashboard did not bind.");
      const origin = "http://127.0.0.1:" + address.port;
      const profitDeadline = launchDeadline(launch, 3);
      const operationData = await (await fetch(origin + "/api/commercial-operation")).json() as { progress: { profitDeadline: number } };
      expect(operationData.progress.profitDeadline).toBe(profitDeadline);
      const pageData = await (await fetch(origin + "/api/portfolio-scoreboard")).json() as {
        milestones: Array<{ days: number; targetCents: number }>;
        customer: { currency: string; netCents: number | null };
        bankGoal: { targetCents: number; balanceGapCents: number | null };
        economics: { profitCents: number | null; ownerPayoutCents: number | null };
        reviewCount: number;
      };
      expect(pageData.milestones.map(row => [row.days, row.targetCents])).toEqual([
        [7, 1_000_000], [30, 20_000_000], [90, 100_000_000], [180, 300_000_000], [365, 600_000_000],
      ]);
      expect(pageData.customer).toMatchObject({ currency: "USD", netCents: 2_500 });
      expect(pageData.bankGoal).toMatchObject({ targetCents: 600_000_000, balanceGapCents: null });
      expect(pageData.economics.ownerPayoutCents).toBe(0);
      expect(pageData.reviewCount).toBe(0);

      for (const engine of [chromium, webkit]) {
        const browser = await engine.launch();
        try {
          const page = await browser.newPage();
          page.setDefaultTimeout(15_000);
          const errors: string[] = [];
          page.on("pageerror", error => errors.push(String(error)));
          page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
          page.on("response", response => { if (response.status() >= 400) errors.push(response.status() + " " + response.url()); });
          await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
          for (const theme of ["light", "dark"]) {
            await page.goto(origin + "/settings?theme=" + theme + "#commercial", { waitUntil: "domcontentloaded" });
            await page.waitForFunction(expected => document.documentElement.dataset.theme === expected, theme);
            expect(await page.locator("html").getAttribute("data-theme")).toBe(theme);
            await page.getByRole("heading", { name: "Commercial launch targets" }).waitFor();
            for (const target of [
              "Day 7 · US$10,000", "Day 30 · US$200,000", "Day 90 · US$1,000,000",
              "Day 180 · US$3,000,000", "Day 365 · US$6,000,000",
            ]) expect(await page.getByText(target, { exact: false }).isVisible()).toBe(true);

            await page.getByText("Owner goals", { exact: true }).click();
            for (const target of [/AUD\s1,000\.00/, /AUD\s10,000\.00/, /AUD\s100,000\.00/, /AUD\s1,000,000\.00/])
              expect(await page.getByText(target).count()).toBeGreaterThan(0);
            const profitDateLabel = await page.evaluate(date => new Date(date).toLocaleDateString(), profitDeadline);
            const escapedProfitDate = profitDateLabel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            expect(await page.getByText(new RegExp("Profit target AUD\\s100,000\\.00 by " + escapedProfitDate + "$" )).isVisible()).toBe(true);

            await page.getByText("Portfolio financial scoreboard", { exact: true }).click();
            await page.getByText("Customer payments", { exact: true }).waitFor();
            expect(await page.getByText("Customer payments", { exact: true }).isVisible()).toBe(true);
            expect(await page.getByText(/USD net · US\$25\.00/).isVisible()).toBe(true);
            expect(await page.getByText("Separate AUD accounting", { exact: true }).isVisible()).toBe(true);
            expect(await page.getByText(/Verified Owner payouts/).count()).toBeGreaterThan(0);
            expect(await page.getByText("USD bank evidence", { exact: true }).isVisible()).toBe(true);
            expect(await page.getByText(/Day 365 bank balance goal · US\$6,000,000\.00/).isVisible()).toBe(true);
            expect(await page.getByText("Evidence requiring review · 0", { exact: true }).isVisible()).toBe(true);
            expect(errors).toEqual([]);
          }
        } finally { await browser.close(); }
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 90_000);
