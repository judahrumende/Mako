import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createServer, request as httpRequest, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { withFinance } from "../manual-finance.js";
import { withSales } from "../sales-store.js";
import { demandStore } from "../sales-demand.js";
import { serviceQuoteSchema, serviceQuote } from "../commerce/service-quotes.js";
import { selectServices, catalogueRevision } from "../commerce/service-mandate.js";
import { recordProposalCapacity, initializeProposal, latestProposal } from "../commerce/service-proposals.js";
import * as allocation from "../commerce/doop-allocation.js";
import * as sellers from "../commerce/business-sellers.js";
import * as offers from "../commerce/offer-validation.js";
import * as channels from "../commerce/channel-selection.js";
import { issueServiceOrder } from "../commerce/service-orders.js";
import * as checkouts from "../commerce/customer-checkout.js";
import { operationStore } from "../commerce/commercial-mandate.js";
import * as mandate from "../commerce/commercial-mandate.js";
import { activeCommercialTerm } from "./fixtures/commercial-term-fixture.js";
import { storefrontDesignRoutes } from "../dashboard/storefront-design-routes.js";
import type { RouteContext } from "../dashboard/dashboard-http.js";

let home: string;
let server: Server;
let activeCheckout = false;
let checkoutExpiresAt = Date.now() + 60_000;
let northToken = "";
let northReference = "";
let observedPosts: Array<{ host: string | undefined; origin: string | undefined; site: string | undefined; mode: string | undefined; dest: string | undefined; remote: string | undefined; localPort: number | undefined }> = [];
const brands = {
  "business-north": { brand: "Fixture Seller", experimentId: 1, inbox: "north@example.invalid", offer: "North catalogue", scope: "North inputs" },
  "business-south": { brand: "South Studio", experimentId: 2, inbox: "south@example.invalid", offer: "South catalogue", scope: "South inputs" },
} as const;

function start(server: Server) {
  return new Promise<string>(resolve => server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Fixture route listener unavailable.");
    resolve("http://127.0.0.1:" + address.port);
  }));
}
function stop(server: Server) {
  server.closeAllConnections();
  return new Promise<void>(resolve => server.close(() => resolve()));
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "private-storefront-route-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  activeCheckout = false;
  checkoutExpiresAt = Date.now() + 60_000;
  northToken = "";
  northReference = "";
  observedPosts = [];
  operationStore(true, db => {
    db.exec("CREATE TABLE ventures(id TEXT PRIMARY KEY,key TEXT NOT NULL,state TEXT NOT NULL)");
    db.prepare("INSERT INTO ventures VALUES(?,?,'active')").run("business-north", "demand:1");
    db.prepare("INSERT INTO ventures VALUES(?,?,'active')").run("business-south", "demand:2");
    db.prepare("INSERT INTO ventures VALUES(?,?,'active')").run("business-ineligible", "demand:3");
  });
  withFinance(finance => {
    finance.saveBank({ name: "Fixture", bsb: "032001", accountNumber: "123456" });
    finance.saveBusinessIdentity({ name: "Fixture Seller", abn: "51824753556", contact: "seller@example.invalid", gst: "not-registered", approved: true });
  });
  vi.spyOn(mandate, "commercialEnabled").mockReturnValue(true);
  vi.spyOn(mandate, "commercialMandate").mockReturnValue(activeCommercialTerm());
  selectServices(["csv-cleanup"], 0, catalogueRevision, true);
  recordProposalCapacity({ serviceId: "csv-cleanup", minutes: 20, hourlyCents: 6000, otherCents: 200,
    availableMinutes: 40, turnaroundHours: 48, validUntil: Date.now() + 86_400_000, evidence: "Synthetic fixture capacity", approved: true });
  withSales(db => db.transaction(() => {
    demandStore(db);
    serviceQuoteSchema(db);
    const issued = Date.now(), expires = issued + 3_600_000, quote = serviceQuote("csv-cleanup", expires);
    db.prepare("INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes,automatic,serviceId) VALUES (1,'synthetic','AU','inbound',?,60,1,'csv-cleanup')").run(issued - 9000);
    db.prepare("INSERT INTO sales_leads(id,organization,sourceUrl,evidence,discoveredAt,stage,email,consentAt) VALUES ('buyer-north','Synthetic','https://example.invalid','fixture',?,'qualified','buyer@example.invalid',?)").run(issued - 9000, issued - 8000);
    db.prepare("INSERT INTO demand_parallel_leads VALUES ('buyer-north',1)").run();
    db.prepare("INSERT INTO sales_messages(id,leadId,subject,body,state,createdAt,kind) VALUES ('north-draft','buyer-north',?,?,'draft',?,'quote')").run(quote.subject, quote.body, issued - 7000);
    db.prepare("INSERT INTO service_quotes VALUES ('north-draft',1,'csv-cleanup',?,?)").run(quote.priceCents, expires);
    initializeProposal(db, "north-draft", "buyer-north", 1, "csv-cleanup", expires);
  })());
  let buyerReply = "";
  withSales(db => db.transaction(() => {
    const proposal = latestProposal(db, "north-draft")!;
    db.prepare("UPDATE sales_messages SET state='sent',sentAt=? WHERE id='north-draft'").run(Date.now() - 3000);
    buyerReply = proposal.acceptance;
    db.prepare("INSERT INTO sales_replies VALUES ('north-reply','buyer-north','buyer@example.invalid',?,?)").run(proposal.acceptance, Date.now() - 1000);
  })());
  const order = issueServiceOrder({ leadId: "buyer-north", replyId: "north-reply", experimentId: 1,
    serviceId: "csv-cleanup", input: "city,total\nNorth,1", approved: true, inputApproved: true });
  northToken = order.token;
  northReference = order.reference;
  expect(buyerReply).toContain("csv-cleanup");

  vi.spyOn(allocation, "siteAuthorityFor").mockImplementation(id => brands[id as keyof typeof brands]
    ? { revision: "fixture-current-" + id } : undefined);
  vi.spyOn(sellers, "businessSellerSummary").mockImplementation(id => {
    const fixture = brands[id as keyof typeof brands];
    return fixture ? { seller: { brand: fixture.brand, inbox: fixture.inbox,
      catalogue: [{ id: "catalogue", name: fixture.offer, scope: fixture.scope, priceCents: 2900 }] } } as ReturnType<typeof sellers.businessSellerSummary> : null;
  });
  vi.spyOn(offers, "offerDecisionFor").mockImplementation(experimentId => ({ decision: "test", sample: "Synthetic sample" } as ReturnType<typeof offers.offerDecisionFor>));
  vi.spyOn(channels, "channelSelectionFor").mockImplementation(experimentId => ({ selected: "direct",
    comparisons: [{ id: "direct", status: "supported" }] } as ReturnType<typeof channels.channelSelectionFor>));
  vi.spyOn(checkouts, "customerCheckout").mockImplementation(reference => {
    if (!activeCheckout || reference !== northReference) return null;
    const order = checkouts.customerAcceptedBinding(reference);
    if (!order) return null;
    return { reference, binding: order, bindingHash: "fixture", provider: "stripe", mode: "test", sellerAccount: "fixture",
      state: "open", hostedUrl: "https://checkout.stripe.com/c/pay/fixture", sessionId: "fixture-session",
      paymentId: null, verifiedAt: null, createdAt: Date.now(), expiresAt: checkoutExpiresAt, balanceId: null } as ReturnType<typeof checkouts.customerCheckout>;
  });

  server = createServer((request, response) => {
    if (request.method === "POST") observedPosts.push({ host: request.headers.host, origin: request.headers.origin,
      site: request.headers["sec-fetch-site"], mode: request.headers["sec-fetch-mode"], dest: request.headers["sec-fetch-dest"],
      remote: request.socket.remoteAddress, localPort: request.socket.localPort });
    const url = new URL(request.url ?? "/", "http://" + request.headers.host);
    const context: RouteContext = { request, response, pathname: url.pathname, searchParams: url.searchParams };
    void storefrontDesignRoutes(context).then(handled => {
      if (handled === false && !response.writableEnded) response.writeHead(404).end();
    }).catch(() => { if (!response.writableEnded) response.writeHead(500).end(); });
  });
});

afterEach(async () => {
  if (server) await stop(server);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it("routes local enquiries and checkout by Business and denies stale or cross-Business capabilities", async () => {
  const base = await start(server);
  const north = await fetch(base + "/buyer/business-north/enquiry");
  const south = await fetch(base + "/buyer/business-south/enquiry");
  expect(north.status).toBe(200);
  const northPage = await north.text();
  expect(northPage).toContain("Fixture Seller");
  expect(northPage).toContain("north@example.invalid");
  expect(northPage).not.toContain("South Studio");
  expect(south.status).toBe(200);
  const southPage = await south.text();
  expect(southPage).toContain("South catalogue");
  expect(southPage).toContain("south@example.invalid");
  expect(southPage).not.toContain("North Studio");
  expect((await fetch(base + "/buyer/business-ineligible/enquiry")).status).toBe(404);

  const checkoutPage = await fetch(base + "/buyer/business-north/checkout");
  expect(checkoutPage.status).toBe(200);
  expect(checkoutPage.headers.get("referrer-policy")).toBe("same-origin");
  expect(await checkoutPage.text()).toContain("Private invoice code");
  const post = (business: string, token: string, origin = base, extraHeaders: Record<string, string> = {}) => fetch(base + "/buyer/" + business + "/checkout", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin, ...extraHeaders },
    body: new URLSearchParams({ token }),
  });

  const inactive = await post("business-north", northToken);
  expect(inactive.status).toBe(200);
  expect(await inactive.text()).toContain("Checkout unavailable");
  expect((await post("business-south", northToken)).status).toBe(404);
  expect((await post("business-north", northToken.slice(0, -1) + (northToken.endsWith("a") ? "b" : "a"))).status).toBe(404);
  const originalTerms = withSales(db => db.prepare<[string], { terms: string }>("SELECT terms FROM accepted_proposals WHERE reference=?").get(northReference)!.terms);
  try {
    withSales(db => {
      const terms = JSON.parse(originalTerms) as { expiresAt: number };
      terms.expiresAt = Date.now() - 1;
      db.prepare("UPDATE accepted_proposals SET terms=? WHERE reference=?").run(JSON.stringify(terms), northReference);
    });
    expect((await post("business-north", northToken)).status).toBe(404);
  } finally {
    withSales(db => db.prepare("UPDATE accepted_proposals SET terms=? WHERE reference=?").run(originalTerms, northReference));
  }
  expect((await post("business-north", northToken, "http://other.example.invalid")).status).toBe(403);
  expect((await post("business-north", northToken, "null")).status).toBe(403);
  expect((await post("business-north", northToken, base, { "x-forwarded-host": new URL(base).host })).status).toBe(403);
  expect((await post("business-north", northToken, base, { "x-forwarded-server": new URL(base).host })).status).toBe(403);
  expect((await post("business-north", northToken, base, { "cf-connecting-ip": "127.0.0.1" })).status).toBe(403);
  for (const header of ["x-mako-forwarded", "x-mako-remote", "x-archipelago-forwarded", "x-original-host"]) {
    expect((await fetch(base + "/buyer/business-north/enquiry", { headers: { [header]: "1" } })).status).toBe(403);
    expect((await post("business-north", northToken, base, { [header]: "1" })).status).toBe(403);
  }
  const wrongPort = await new Promise<number>((resolve, reject) => {
    const request = httpRequest(new URL(base + "/buyer/business-north/checkout"), { method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: "http://127.0.0.1:1", host: "127.0.0.1:1" } }, response => {
      response.resume();
      response.on("end", () => resolve(response.statusCode ?? 0));
    });
    request.on("error", reject);
    request.end(new URLSearchParams({ token: northToken }).toString());
  });
  expect(wrongPort).toBe(403);
  expect((await fetch(base + "/buyer/business-north/enquiry", { method: "POST", headers: { origin: base } })).status).toBe(403);

  activeCheckout = true;
  const active = await post("business-north", northToken);
  expect(active.status).toBe(200);
  expect(await active.text()).toContain("https://checkout.stripe.com/c/pay/fixture");
  expect(vi.mocked(checkouts.customerCheckout).mock.calls.length).toBe(2);

  const browser = await chromium.launch();
  try {
    for (const width of [390, 1440]) {
      const page = await browser.newPage({ viewport: { width, height: 850 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(5000);
      page.setDefaultNavigationTimeout(5000);
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.route("**/*", route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
      await page.goto(base + "/buyer/business-north/enquiry");
      expect(await page.locator("h1").textContent()).toBe("Enquiry");
      expect(await page.locator("a").getAttribute("href")).toContain("north@example.invalid");
      await page.goto(base + "/buyer/business-north/checkout");
      expect(await page.evaluate(() => location.origin)).toBe(base);
      await page.locator("input[name=token]").fill(northToken);
      const beforeNativePost = observedPosts.length;
      const [activeResponse] = await Promise.all([
        page.waitForNavigation(),
        page.getByRole("button", { name: "Find accepted checkout" }).click(),
      ]);
      expect(activeResponse?.status()).toBe(200);
      expect(observedPosts[beforeNativePost]).toMatchObject({ host: new URL(base).host, origin: base,
        site: "same-origin", mode: "navigate", dest: "document", remote: "127.0.0.1", localPort: Number(new URL(base).port) });
      expect(activeResponse?.headers()["referrer-policy"]).toBe("no-referrer");
      const link = page.getByRole("link", { name: "Continue to hosted checkout" });
      expect(await link.getAttribute("href")).toBe("https://checkout.stripe.com/c/pay/fixture");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.goto(base + "/buyer/business-south/checkout");
      await page.locator("input[name=token]").fill(northToken);
      const [wrongScope] = await Promise.all([
        page.waitForNavigation(),
        page.getByRole("button", { name: "Find accepted checkout" }).click(),
      ]);
      expect(wrongScope?.status()).toBe(404);
      expect(await page.locator("body").textContent()).toContain("Checkout unavailable");

      const opaque = await browser.newPage({ viewport: { width, height: 850 } });
      const opaqueHtml = `<form method="post" action="${base}/buyer/business-north/checkout"><input name="token" value="${northToken}"><button>Submit</button></form>`;
      await opaque.goto("data:text/html," + encodeURIComponent(opaqueHtml));
      expect(await opaque.evaluate(() => location.origin)).toBe("null");
      const beforeOpaquePost = observedPosts.length;
      const [opaqueResponse] = await Promise.all([
        opaque.waitForNavigation(),
        opaque.getByRole("button", { name: "Submit" }).click(),
      ]);
      expect(opaqueResponse?.status()).toBe(403);
      expect(observedPosts[beforeOpaquePost]?.origin).toBe("null");
      expect(observedPosts[beforeOpaquePost]?.site).not.toBe("same-origin");
      await opaque.close();
      expect(errors).toEqual([]);
      await page.close();
    }
  } finally {
    await browser.close();
  }
  checkoutExpiresAt = Date.now() - 1;
  const expiredCheckout = await post("business-north", northToken);
  expect(expiredCheckout.status).toBe(200);
  expect(await expiredCheckout.text()).toContain("Checkout unavailable");
});
