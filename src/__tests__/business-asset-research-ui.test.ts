import { chromium, webkit, type BrowserType } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { refreshBusinessAssetSources } from "../commerce/business-asset-refresh.js";
import { grantBusinessAssetSource } from "../commerce/business-asset-research.js";
import { createDashboardServer } from "../dashboard/server.js";

const originalHome = process.env.ARCHIPELAGO_HOME;
const originalFixture = process.env.ARCHIPELAGO_FIXTURE_URL;
const home = mkdtempSync(join(tmpdir(), "mako-business-asset-ui-"));
process.env.ARCHIPELAGO_HOME = home;
process.env.ARCHIPELAGO_FIXTURE_URL = "http://127.0.0.1:1";

afterEach(() => {
  if (originalHome === undefined) delete process.env.ARCHIPELAGO_HOME;
  else process.env.ARCHIPELAGO_HOME = originalHome;
  if (originalFixture === undefined) delete process.env.ARCHIPELAGO_FIXTURE_URL;
  else process.env.ARCHIPELAGO_FIXTURE_URL = originalFixture;
  rmSync(home, { recursive: true, force: true });
});

test("populated Business asset research stays legible, local and keyboard reachable in Chromium and WebKit", async () => {
  const now = Date.now();
  const expiry = now + 30 * 86_400_000;
  const listingUrl = "https://assets.example/public-catalogue";
  const assetUrl = "https://assets.example/listings/northstar";
  await grantBusinessAssetSource({ url: listingUrl, role: "listing", expiresAt: expiry, comparisonCapAudCents: 300_000,
    confirmReadOnly: true, confirmNoSellerContact: true, confirmNoPurchaseAuthority: true }, now);
  await grantBusinessAssetSource({ url: "https://evidence.example/public-records", role: "independent-evidence", expiresAt: expiry,
    confirmReadOnly: true, confirmNoSellerContact: true, confirmNoPurchaseAuthority: true, confirmIndependent: true }, now);
  const listing = { "@type": "ItemList", itemListElement: [{ "@type": "ListItem", item: {
    "@type": "BusinessAssetListing", url: assetUrl, name: "Northstar Notes",
    description: "Public asset listing with monthly totals and a documented transfer guide.",
    offers: { "@type": "Offer", price: "20000.00", priceCurrency: "AUD", priceValidUntil: new Date(now + 7 * 86_400_000).toISOString() },
    seller: { "@type": "Organization", name: "Public Seller 47", email: "owner-contact@private.example" },
    additionalProperty: [
      { name: "revenueHistory", value: [{ amount: "15000.00", currency: "AUD", periodStart: "2026-06-01", periodEnd: "2026-11-30", evidence: "seller screenshot" }] },
      { name: "trafficClaims", value: ["2,000 visits per month claimed"] },
      { name: "seasonality", value: ["December has more visits"] },
      { name: "immediateMoneyRequired", value: false },
    ],
  } }] };
  const start = new Date(now - 365 * 86_400_000).toISOString().slice(0, 10);
  const end = new Date(now).toISOString().slice(0, 10);
  const independent = { "@type": "ItemList", itemListElement: [{ "@type": "ListItem", item: {
    "@type": "BusinessAssetEvidence", about: assetUrl,
    additionalProperty: [
      { name: "sellerAuthorityStatus", value: "verified" },
      { name: "verifiedNetOwnerEarningsHistory", value: [{ amount: "10000.00", currency: "AUD", periodStart: start, periodEnd: end, netOf: ["refunds", "fees", "taxes", "operating-costs"] }] },
      { name: "liabilities", value: { status: "known", amount: "1000.00", currency: "AUD" } },
      { name: "transferCosts", value: { status: "known", amount: "500.00", currency: "AUD" } },
      ...["requiresStaff", "debt", "physicalInventory", "regulated", "materialContracts", "materialObligations", "customerDataTransfer", "permissionTransfer"].map(name => ({ name, value: false })),
      { name: "licenceTransferable", value: true }, { name: "contractsTransferable", value: true },
      { name: "maintenanceHoursPerWeek", value: 2 }, { name: "dependencies", value: ["Managed hosting"] },
      { name: "supportExpectations", value: "Two hours of monthly maintenance." }, { name: "runbookAvailable", value: true },
    ],
  } }] };
  const reads: string[] = [];
  await refreshBusinessAssetSources({ now, trigger: "schedule", readPage: async url => {
    reads.push(url);
    return { contentType: "application/ld+json", body: new TextEncoder().encode(JSON.stringify(url === listingUrl ? listing : independent)) };
  } });
  expect(reads).toEqual([listingUrl, "https://evidence.example/public-records"]);

  const server = createDashboardServer({ disableBackgroundRuntime: true });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected an ephemeral local dashboard port.");
  const origin = `http://127.0.0.1:${address.port}`;
  const externalAttempts: string[] = [];
  const browserErrors: string[] = [];
  const engines: Array<[string, BrowserType<unknown>]> = process.env.BUSINESS_ASSET_BROWSER === "chromium"
    ? [["Chromium", chromium as BrowserType<unknown>]]
    : [["Chromium", chromium as BrowserType<unknown>], ["WebKit", webkit as BrowserType<unknown>]];
  try {
    for (const [engineName, engine] of engines) {
      const browser = await engine.launch({ headless: true });
      try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
        page.setDefaultTimeout(10_000);
        page.on("pageerror", error => browserErrors.push(`${engineName}: ${error.message}`));
        await page.route("**/*", route => {
          if (route.request().url().startsWith(`${origin}/`)) return route.continue();
          externalAttempts.push(route.request().url());
          return route.abort();
        });
        await page.goto(`${origin}/chief/acquisitions`);
        await page.getByRole("heading", { level: 1, name: "Business asset research" }).waitFor();
        await page.getByRole("heading", { level: 3, name: "Northstar Notes" }).waitFor();
        await page.getByText("Fixture workspace", { exact: false }).waitFor();
        await page.getByText("No seller contact or purchase authority", { exact: true }).waitFor();
        await page.getByText("Indicative screening ceiling", { exact: true }).waitFor();
        expect(await page.locator("body").innerText()).not.toContain("owner-contact@private.example");
        expect(await page.locator("body").innerText()).toContain("not verified profit");

        let urlFieldReached = false;
        for (let press = 0; press < 48 && !urlFieldReached; press++) {
          await page.keyboard.press("Tab");
          urlFieldReached = await page.evaluate(() => document.activeElement?.id === "ba-url");
        }
        expect(urlFieldReached, `${engineName} reaches the exact source field by keyboard`).toBe(true);
        await page.keyboard.press("Tab");
        expect(await page.evaluate(() => document.activeElement?.id)).toBe("ba-role");
        const dimensions = [
          { width: 1440, height: 900, columns: 2 },
          { width: 1024, height: 768, columns: 2 },
          { width: 390, height: 844, columns: 1 },
          { width: 320, height: 640, columns: 1 },
        ];
        for (const colorScheme of ["light", "dark"] as const) {
          await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, colorScheme);
          for (const viewport of dimensions) {
            await page.setViewportSize({ width: viewport.width, height: viewport.height });
            // The shell reconciles the docked sidebar from an asynchronous media-query change event.
            await page.waitForFunction(() => document.body.classList.contains("ws-sidebar-docked") === matchMedia("(min-width: 68.75em)").matches);
            const layout = await page.evaluate(() => ({
              width: window.innerWidth,
              scrollWidth: document.documentElement.scrollWidth,
              gridColumns: getComputedStyle(document.querySelector(".ba-columns")!).gridTemplateColumns.trim().split(/\s+/).length,
              titleWidth: document.querySelector("#ba-title")!.getBoundingClientRect().width,
              geometry: (() => {
                const describe = (element: Element | null) => {
                  if (!element) return null;
                  const rect = element.getBoundingClientRect();
                  const style = getComputedStyle(element);
                  return { width: rect.width, height: rect.height, display: style.display, visibility: style.visibility,
                    position: style.position, minWidth: style.minWidth, maxWidth: style.maxWidth, flex: style.flex,
                    flexBasis: style.flexBasis, gridColumns: style.gridTemplateColumns, overflowX: style.overflowX };
                };
                const title = document.querySelector("#ba-title")!;
                const ancestors = [];
                let ancestor: Element | null = document.querySelector("#main-content");
                for (let depth = 0; ancestor && depth < 8; depth++, ancestor = ancestor.parentElement) {
                  const rect = ancestor.getBoundingClientRect();
                  const style = getComputedStyle(ancestor);
                  ancestors.push({ tag: ancestor.tagName.toLowerCase(), id: ancestor.id, className: typeof ancestor.className === "string" ? ancestor.className : "",
                    width: rect.width, display: style.display, position: style.position, minWidth: style.minWidth,
                    maxWidth: style.maxWidth, flex: style.flex, flexBasis: style.flexBasis, gridColumns: style.gridTemplateColumns,
                    overflowX: style.overflowX });
                }
                return { title: describe(title), copy: describe(title.closest(".ba-heading-copy")),
                  heading: describe(title.closest(".ba-heading")), page: describe(title.closest(".ba-page")),
                  main: describe(document.querySelector("#main-content")), ancestors };
              })(),
            }));
            expect(layout.scrollWidth, `${engineName} ${colorScheme} at ${viewport.width}px`).toBeLessThanOrEqual(layout.width + 1);
            expect(layout.gridColumns, `${engineName} ${colorScheme} columns at ${viewport.width}px`).toBe(viewport.columns);
            expect(layout.titleWidth, `${engineName} ${colorScheme} title at ${viewport.width}px ${JSON.stringify(layout)}`).toBeGreaterThan(0);
          }
        }
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.evaluate(() => { document.documentElement.style.zoom = "2"; });
        const zoomed = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth }));
        expect(zoomed.scrollWidth, `${engineName} at 200% zoom`).toBeLessThanOrEqual(zoomed.width + 1);
        await page.emulateMedia({ reducedMotion: "reduce" });
        expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(true);
        expect(await page.locator(".ba-record-card").count()).toBe(1);
        await page.close();
      } finally { await browser.close(); }
    }
    expect(externalAttempts).toEqual([]);
    expect(browserErrors).toEqual([]);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
