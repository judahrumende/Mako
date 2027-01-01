import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit, type Locator } from "playwright";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { createDashboardServer } from "../dashboard/server.js";
import { catalogueRevision } from "../commerce/service-mandate.js";
import { withSales } from "../sales-store.js";
import { demandStore } from "../sales-demand.js";
import { refreshOfferDecisions } from "../commerce/offer-validation.js";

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
    const orderId = "business-home-order-evidence";
    const buyer = "fixture-buyer@example.test";
    const quote = {
      id: orderId, kind: "audit", rail: "bank", buyer, source: "owner-business-home-fixture",
      mappingId: "supplier-map-fixture", scope: "One supplier comparison", priceCents: 29_900,
      maxCostCents: 10_000, requireReceipt: true,
    };
    const before = "sku,unit_price\nSKU-1,10.00";
    const after = "sku,unit_price\nSKU-1,12.50";
    const draft = await post("/api/work", {
      kind: "save-draft", id: orderId, destination: "new", revision: 0,
      fields: { buyer, source: quote.source, mappingId: quote.mappingId, scope: quote.scope,
        price: "299.00", budget: "100.00", rail: quote.rail },
    });
    expect(draft).toMatchObject({ id: orderId, revision: 1 });
    const opened = await post("/api/work", {
      kind: "open", quote, draftRevision: draft.revision, approvedFiles: true, before, after,
    });
    expect(opened.order).toMatchObject({ id: orderId, buyer, priceCents: 29_900, scope: quote.scope });
    const persisted = await (await fetch(origin + "/api/work")).json() as {
      orders: Array<{ order: { id: string; buyer: string; priceCents: number }; accepted: boolean | null; money: { netCashCents: number } }>;
    };
    expect(persisted.orders).toHaveLength(1);
    expect(persisted.orders[0]).toMatchObject({
      order: { id: orderId, buyer, priceCents: 29_900 }, accepted: null, money: { netCashCents: 0 },
    });
    const current = await (await fetch(origin + "/api/commercial-operation/services")).json() as { version: number };
    await post("/api/commercial-operation/services", { action: "select", ids: ["csv-cleanup"], version: current.version,
      catalogue: catalogueRevision, confirmed: true });
    const assessedAt = Date.now();
    withSales(db => {
      demandStore(db);
      db.prepare("INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes,serviceId,automatic) VALUES (42,'CSV cleanup','Operations','buyer-requests',?,60,'csv-cleanup',1)").run(assessedAt - 1_000);
      db.prepare("INSERT INTO demand_observations(id,experimentId,kind,sourceUrl,evidence,recordedAt,details) VALUES ('business-home-offer',42,'buyer-request','https://example.invalid/csv','Need CSV cleanup this week',?,?)")
        .run(assessedAt - 500, JSON.stringify({ fit: "supported", responseRoute: "Reply to the request" }));
      db.prepare("INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes,serviceId,automatic) VALUES (43,'CSV cleanup','Operations','buyer-requests',?,60,'csv-cleanup',1)").run(assessedAt - 1_000);
      db.prepare("INSERT INTO demand_observations(id,experimentId,kind,sourceUrl,evidence,recordedAt,details) VALUES ('business-home-stale-offer',43,'buyer-request','https://example.invalid/csv','Need CSV cleanup this week',?,?)")
        .run(assessedAt - 500, JSON.stringify({ fit: "supported", responseRoute: "Reply to the request" }));
    });
    refreshOfferDecisions(assessedAt);
    const withdrawnAt = Date.now();
    withSales(db => db.prepare("INSERT INTO demand_observations(id,experimentId,kind,sourceUrl,evidence,recordedAt) VALUES ('business-home-offer-withdrawn',43,'loss','https://example.invalid/csv','Buyer withdrew request',?)").run(withdrawnAt));
    const commercial = await (await fetch(origin + "/api/commercial-operation")).json() as {
      enabled: boolean; running: boolean;
      readiness: { items: Array<{ id: string; status: string; scope: string }> };
      offerDecisions: { total: number; items: Array<{ experimentId: number; decision: string; current: boolean; checkedAt: number; nextStep: string; commitmentAuthorized: boolean }> };
    };
    expect(commercial).toMatchObject({ enabled: false, running: false });
    expect(commercial.readiness.items.find(item => item.id === "delivery")).toMatchObject({ status: "configured", scope: "Services · csv-cleanup" });
    expect(commercial.offerDecisions.total).toBe(2);
    const currentOffer = commercial.offerDecisions.items.find(item => item.experimentId === 42);
    const staleOffer = commercial.offerDecisions.items.find(item => item.experimentId === 43);
    expect(currentOffer).toMatchObject({ experimentId: 42, decision: "test", current: true, checkedAt: assessedAt, commitmentAuthorized: false });
    expect(staleOffer).toMatchObject({ experimentId: 43, decision: "test", current: false, checkedAt: assessedAt, commitmentAuthorized: false });
    expect(currentOffer?.nextStep).toBeTruthy();
    expect(staleOffer?.nextStep).toBeTruthy();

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
          await visible(evidence.getByText("Private offer research", { exact: true }));
          const offerRows = evidence.getByRole("listitem").filter({ hasText: "Offer assessment · test" });
          expect(await offerRows.count()).toBe(2);
          const currentOfferRow = offerRows.filter({ hasText: "Private research" });
          const staleOfferRow = offerRows.filter({ hasText: "Not current · expired, withdrawn or superseded" });
          await visible(currentOfferRow);
          await visible(staleOfferRow);
          await visible(currentOfferRow.getByText(currentOffer!.nextStep));
          await visible(staleOfferRow.getByText(staleOffer!.nextStep));
          expect(await evidence.getByText("Research only · commitment not authorized").count()).toBe(2);
          const assessed = (checkedAt: number) => page.evaluate(time => `Assessed ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(time)}`, checkedAt);
          expect(await currentOfferRow.innerText()).toContain(await assessed(currentOffer!.checkedAt));
          expect(await staleOfferRow.innerText()).toContain(await assessed(staleOffer!.checkedAt));
          expect(await evidence.innerText()).not.toMatch(/(?:^|\n)null(?:\n|$)/);
          const recentOrders = page.getByRole("table", { name: "Recent orders" });
          await visible(recentOrders);
          const orderRow = recentOrders.getByRole("row").filter({ hasText: buyer });
          await visible(orderRow);
          const orderText = await orderRow.innerText();
          expect(orderText).toContain(buyer);
          expect(orderText).toMatch(/USD[\s\u00a0]*299\.00/);
          expect(orderText).toContain("Waiting for payment");
          const orderLink = orderRow.getByRole("link", { name: `Order ${orderId}` });
          await visible(orderLink);
          expect(await orderLink.getAttribute("href")).toBe(`/jobs/order?order=${encodeURIComponent(orderId)}`);
          expect(await page.locator("html").getAttribute("data-theme")).toBe(theme);
          expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
          await page.keyboard.press("Tab");
          expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
          await page.reload({ waitUntil: "domcontentloaded" });
          await visible(evidence.getByRole("listitem").filter({ hasText: "Private research" }));
          const staleAfterReload = evidence.getByRole("listitem").filter({ hasText: "Not current · expired, withdrawn or superseded" });
          await visible(staleAfterReload);
          await visible(staleAfterReload.getByText(staleOffer!.nextStep));
          expect(await staleAfterReload.innerText()).toContain(await assessed(staleOffer!.checkedAt));
          await visible(recentOrders.getByRole("row").filter({ hasText: buyer }));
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
