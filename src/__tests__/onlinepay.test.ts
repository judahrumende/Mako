import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { fixtureContract } from "./fixtures/supplier-contract.js";
import { verifyFixtureTradingIdentity } from "./fixtures/trading-evidence.js";
import { salesService } from "../dashboard/sales-service.js";
import { checkOnlinePayInvoices } from "../dashboard/onlinepay.js";
import { withFinance } from "../manual-finance.js";
import Database from "better-sqlite3";
import { chromium, webkit } from "playwright";
import { createConfiguredAgent } from "../local-config.js";
import { addSalesLead, claimSalesMail, defaultSalesDraft, finishSalesMail, qualifySalesLead, recordSalesReply, salesLead, setSalesCardInvoice } from "../sales.js";
import { runOrders } from "../order-operations.js";
import { privateWrite } from "../private-storage.js";

describe("OnlinePay checkout", () => {
  let home: string;
  let server: ReturnType<typeof createDashboardServer>;
  let origin: string;
  const entityId = randomUUID();
  const checkoutId = randomUUID();
  const transactionId = randomUUID();
  const connection = {
    action: "connect", mode: "test", userId: randomUUID(), apiKey: "fixture-merchant-key",
    entityId, contractId: randomUUID(), threeDsId: randomUUID(),
  };
  let checkout: Record<string, unknown>;
  let transaction: Record<string, unknown>;
  let related: Record<string, unknown>[];
  let creates: number;
  let lostResponse: boolean;
  let expectedAmount: number;
  let pathChanged: (online: boolean) => void;

  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-onlinepay-"));
    vi.stubEnv("ARCHIPELAGO_HOME", home);
    vi.stubEnv("ARCHIPELAGO_ONLINEPAY_LIVE", "");
    creates = 0;
    lostResponse = false;
    expectedAmount = 1250;
    checkout = {};
    transaction = {};
    related = [];
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.hostname === "127.0.0.1") return realFetch(input, init);
      expect(url.origin).toBe(process.env.ARCHIPELAGO_ONLINEPAY_LIVE === "1"
        ? "https://au.gsc.verifone.cloud" : "https://cst.test-gsc.vfims.com");
      expect(new Headers(init?.headers).get("Authorization")).toBe(
        `Basic ${Buffer.from(`${connection.userId}:${connection.apiKey}`).toString("base64")}`);
      if (url.pathname.endsWith("/v2/checkout") && init?.method === "POST") {
        creates++;
        const body = JSON.parse(String(init.body));
        expect(body).toMatchObject({ entity_id: entityId, currency_code: "AUD", amount: expectedAmount, interaction_type: "PAYMENT_LINK",
          configurations: {
            card: { payment_contract_id: connection.contractId, capture_now: true,
              threed_secure: { enabled: true, threeds_contract_id: connection.threeDsId } },
            apple_pay: { capture_now: true, card: { payment_contract_id: connection.contractId, sca_compliance_level: "NONE" } },
            google_pay: { capture_now: true, card: { payment_contract_id: connection.contractId, sca_compliance_level: "WALLET",
              threed_secure: { threeds_contract_id: connection.threeDsId } } },
          } });
        checkout = { ...body, id: checkoutId, url: `https://cst.checkout.verifone.cloud/v2/checkout/${checkoutId}/view` };
        if (lostResponse) throw new Error("Fixture lost the response after creating a checkout.");
        return Response.json({ id: checkout.id, url: checkout.url });
      }
      if (url.pathname.endsWith("/v2/checkout")) {
        return Response.json(String(url.searchParams.get("search")).includes(String(checkout.merchant_reference)) ? [checkout] : []);
      }
      if (url.pathname.endsWith(`/v2/checkout/${checkoutId}`)) return Response.json(checkout);
      if (url.pathname.endsWith(`/v2/transaction/${transactionId}`)) return Response.json(transaction);
      if (url.pathname.endsWith("/v2/transactions")) return Response.json([transaction, ...related]);
      throw new Error(`Unexpected fixture request: ${url.pathname}`);
    });
    server = createDashboardServer({
      online: () => true,
      watch(change) { pathChanged = change; return () => {}; },
      notify() {},
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected the dashboard port.");
    origin = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    vi.useRealTimers();
    await new Promise<void>(resolve => server.close(() => resolve()));
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  });

  const post = (payload: object, source = origin) => fetch(`${origin}/api/onlinepay`, {
    method: "POST", headers: { Origin: source, "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });

  async function continueAfterLostCheckout() {
    expect((await post(connection, "https://example.test")).status).toBe(403);
    expect((await post({ ...connection, mode: "live" })).status).toBe(400);
    const connected = await (await post(connection)).json();
    expect(connected.connections).toEqual([{ mode: "test", entityId }]);
    expect(JSON.stringify(connected)).not.toContain(connection.apiKey);
    const draft = { action: "create", mode: "test", id: randomUUID(), description: "Fixture invoice", amountAud: "12.50" };
    lostResponse = true;
    const first = await (await post(draft)).json();
    expect(first.invoices[0].state).toBe("creating");
    pathChanged(false);
    pathChanged(true);
    const url = `${origin}/api/connectivity`;
    const { outage } = await (await fetch(url)).json();
    const continued = await fetch(url, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ outage }) });
    expect(await continued.json()).toMatchObject({ state: "online", review: { pendingCheckouts: 1 } });
    expect(creates).toBe(1);
    return draft;
  }

  it.each([chromium, webkit])("warns on opening Home and Live after Continue with an uncertain checkout", async engine => {
    await continueAfterLostCheckout();
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 320, height: 600 } });
      await page.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
      for (const route of ["/workspace", "/live"]) {
        await page.goto(origin + route);
        const warning = page.getByText(/Check unconfirmed payment links in Finance/);
        await warning.waitFor({ timeout: 7000 });
        for (const theme of ["dark", "light"]) {
          await page.evaluate(value => Reflect.get(window, "archipelagoTheme").setPreference(value), theme);
          expect(await warning.isVisible()).toBe(true);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        }
        expect(await page.getByRole("button", { name: "Continue", exact: true }).isVisible()).toBe(false);
      }
      expect(creates).toBe(1);
    } finally { await browser.close(); }
  }, 40_000);

  it("recovers a lost creation response and verifies only an exact, active captured sale", async () => {
    const draft = await continueAfterLostCheckout();
    expect((await post({ ...draft, id: randomUUID() })).status).toBe(400);
    const recovered = await (await post(draft)).json();
    expect(recovered.invoices[0].state).toBe("awaiting");
    expect(creates).toBe(1);
    const reference = recovered.invoices[0].reference;
    const check = () => post({ action: "check", reference }).then(response => response.json());
    checkout.transaction_id = transactionId;
    transaction = {
      id: transactionId, entity_id: entityId, merchant_reference: reference, currency_code: "AUD",
      amount: "12.50", transaction_type: "SALE", transaction_status: "APPROVED",
      payment_summary: { captured_amount: "12.49" },
    };
    expect((await check()).invoices[0].state).toBe("review");
    transaction.payment_summary = { captured_amount: "12.50" };
    transaction.entity_id = randomUUID();
    expect((await check()).invoices[0].state).toBe("review");
    transaction.entity_id = entityId;
    transaction.transaction_status = "AUTHORISED";
    transaction.payment_summary = { captured_amount: "0.00" };
    expect((await check()).invoices[0].state).toBe("review");
    transaction.payment_summary = { captured_amount: "12.50" };
    expect((await check()).invoices[0].state).toBe("captured");
    expect((await check()).invoices[0].state).toBe("captured");
    related = [{ id: randomUUID(), parent_id: transactionId, transaction_type: "REFUND", transaction_status: "APPROVED" }];
    const db = new Database(path.join(home, "onlinepay.db"));
    db.prepare("UPDATE merchant_invoices SET checkedAt = 0").run();
    db.close();
    await checkOnlinePayInvoices();
    const latest = await (await fetch(`${origin}/api/onlinepay`)).json();
    expect(latest.invoices[0].state).toBe("held");
    related = [];
    expect((await check()).invoices[0].state).toBe("held");
    expect(withFinance(finance => finance.budget()).revenueCents).toBe(0);
    expect(creates).toBe(1);
    expect(fs.statSync(path.join(home, "onlinepay-credentials.db")).mode & 0o777).toBe(0o600);
  });

  const identity = { action: "save-business-identity", name: "Fixture Business", tradingName: "Fixture Trading",
    abn: "51824753556", contact: "fixture@example.net", gst: "not-registered", approved: true };
  const keys = { register: generateKeyPairSync("ed25519"), adviser: generateKeyPairSync("ed25519") };
  function signed(kind: keyof typeof keys, fields: object) {
    vi.stubEnv(`ARCHIPELAGO_${kind.toUpperCase()}_PUBLIC_KEY`, keys[kind].publicKey.export({ type: "spki", format: "pem" }));
    const payload = JSON.stringify({ kind, name: identity.name, tradingName: identity.tradingName, contact: identity.contact,
      abn: identity.abn, gst: identity.gst, ...fields });
    return { payload, signature: sign(null, Buffer.from(payload), keys[kind].privateKey).toString("base64") };
  }

  async function importCheck(kind: keyof typeof keys, fields: object, revision = 1) {
    const evidence = signed(kind, { gst: "registered-taxable", ...fields });
    const result = await post({ action: "import-trading-evidence", evidence, approved: true, expectedRevision: revision });
    expect(result.status).toBe(200);
  }

  it("imports only trusted evidence and dates checks independently from Owner confirmation", async () => {
    const evidence = signed("register", { checkedAt: Date.now() - 86400000, reference: "ABR-1", active: true, gstRegistered: false });
    const input = { action: "import-trading-evidence", evidence, approved: true, expectedRevision: null };
    expect((await post({ ...input, evidence: { ...evidence, payload: evidence.payload.replace("Fixture", "Other") } })).status).toBe(400);
    const saved = await (await post(input)).json();
    expect(saved.tradingIdentity).toMatchObject({ owner: "confirmed", external: { status: "verified", expired: false } });
    expect((await post(input)).status).toBe(200);
    const adviser = signed("adviser", { checkedAt: Date.now(), reference: "Review-1", registerReference: "ABR-1", outcome: "reviewed" });
    expect((await post({ ...input, evidence: adviser, expectedRevision: 1 })).status).toBe(200);
    vi.setSystemTime(Date.now() + 179 * 86400000);
    const latest = await (await fetch(`${origin}/api/onlinepay`)).json();
    expect(latest.tradingIdentity).toMatchObject({ owner: "confirmed", external: { expired: true }, professional: { expired: false } });
    const { capabilities } = await (await fetch(`${origin}/api/workspace-readiness`)).json();
    expect(capabilities.unattended.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: "Register evidence", freshness: "stale", lastSuccessAt: JSON.parse(evidence.payload).checkedAt }),
      expect.objectContaining({ source: "Adviser review", freshness: "current", lastSuccessAt: JSON.parse(adviser.payload).checkedAt }),
    ]));
  });

  it("keeps undated legacy details for review without inventing a confirmation date", async () => {
    const legacy = new Database(path.join(home, "manual-finance.db"));
    legacy.exec(`CREATE TABLE business_identity (id INTEGER PRIMARY KEY, name TEXT, abn TEXT, contact TEXT, gst TEXT);
      INSERT INTO business_identity VALUES (1, 'Legacy', '51824753556', 'legacy@example.net', 'not-registered')`);
    legacy.close();
    const saved = await (await fetch(`${origin}/api/onlinepay`)).json();
    expect(saved.businessIdentity).toMatchObject({ name: "Legacy", tradingName: null });
    expect(saved.tradingIdentity).toMatchObject({ owner: "undated", confirmedAt: null, invoiceBlocked: true });
    expect(withFinance(finance => finance.businessIdentity())).toBeUndefined();
    await post(identity);
    expect(withFinance(finance => finance.businessIdentity()?.name)).toBe(identity.name);
  });

  it("shows only Owner confirmation after saving a non-GST identity, even with forged checks", async () => {
    const read = async () => (await fetch(`${origin}/api/onlinepay`)).json();
    expect((await read()).tradingIdentity).toMatchObject({ owner: "missing", revision: null });
    expect((await post({ ...identity, external: "verified", professional: "reviewed" })).status).toBe(200);
    const saved = await read();
    expect(saved.tradingIdentity).toMatchObject({ owner: "confirmed", revision: 1,
      external: null, professional: null, unresolved: [expect.stringMatching(/ABN/), expect.stringMatching(/adviser/)] });
    expect(saved.businessIdentity).toMatchObject({ name: identity.name, tradingName: identity.tradingName,
      abn: identity.abn, contact: identity.contact, gst: "not-registered" });
    expect(saved.invoices).toEqual([]);
    expect(creates).toBe(0);
  });

  it("blocks conflicting GST evidence, requires a fresh review on change and expires after 180 days", async () => {
    const saved = await (await post({ ...identity, gst: "registered-taxable" })).json();
    const revision = saved.tradingIdentity.revision;
    const observed = { revision, name: identity.name, tradingName: identity.tradingName, abn: identity.abn,
      active: true, gstRegistered: false, reference: "fixture-register-1", checkedAt: Date.now() };
    const read = async () => (await (await fetch(`${origin}/api/onlinepay`)).json()).tradingIdentity;
    await importCheck("register", observed);
    expect(await read()).toMatchObject({ external: { status: "conflict" }, unresolved: expect.arrayContaining([expect.stringMatching(/conflict/)]) });
    expect(withFinance(finance => finance.businessIdentity())).toBeUndefined();
    await post({ ...identity, gst: "registered-taxable" });
    expect((await read()).revision).toBe(revision);
    const matching = { ...observed, reference: "fixture-register-2", gstRegistered: true, checkedAt: Date.now() + 1 };
    vi.setSystemTime(matching.checkedAt);
    await importCheck("register", matching);
    const review = { registerReference: matching.reference, reference: "fixture-review", checkedAt: Date.now(), outcome: "reviewed" };
    await importCheck("adviser", review);
    expect(await read()).toMatchObject({ external: { status: "verified", reference: matching.reference },
      professional: { status: "reviewed", reference: review.reference }, unresolved: [] });
    expect(withFinance(finance => finance.businessIdentity())?.gst).toBe("registered-taxable");
    await importCheck("register", { ...matching, reference: "fixture-register-3" });
    expect(await read()).toMatchObject({ professional: null });
    await importCheck("adviser", { ...review, registerReference: "fixture-register-3",
      reference: "fixture-concern", outcome: "concern" });
    await post({ ...identity, contact: "changed@example.net" });
    expect(await read()).toMatchObject({ revision: 2, external: null, professional: null });
    expect(withFinance(finance => finance.businessIdentity())).toBeUndefined();
    expect((await post({ ...identity, expectedRevision: 1 })).status).toBe(400);
    expect((await post({ action: "import-trading-evidence", approved: true, expectedRevision: 2,
      evidence: signed("adviser", review) })).status).toBe(400);
    const changed = { gst: "not-registered", contact: "changed@example.net", checkedAt: Date.now() };
    await importCheck("register", { ...changed, reference: "fixture-register-4", active: true, gstRegistered: false }, 2);
    expect((await read()).invoiceBlocked).toBe(true);
    const correction = { ...changed, registerReference: "fixture-register-4", reference: "fixture-resolution", outcome: "reviewed" };
    const forged = signed("register", { ...correction, kind: "adviser" });
    expect((await post({ action: "import-trading-evidence", approved: true, expectedRevision: 2, evidence: forged })).status).toBe(400);
    expect((await read()).invoiceBlocked).toBe(true);
    await importCheck("adviser", correction, 2);
    expect(await read()).toMatchObject({ invoiceBlocked: false, unresolved: [] });
    vi.setSystemTime(Date.now() + 180 * 86400000);
    expect(await read()).toMatchObject({ owner: "stale" });
    expect(withFinance(finance => finance.businessIdentity())).toBeUndefined();
  });

  it("records an unresolved ABN without claiming registration or permitting a tax invoice", async () => {
    const draft = { ...identity, abn: "", abnUnresolved: true };
    expect((await post({ ...draft, gst: "registered-taxable" })).status).toBe(400);
    expect((await post({ ...draft, abn: identity.abn })).status).toBe(400);
    const saved = await (await post(draft)).json();
    expect(saved.businessIdentity).toMatchObject({ abn: null, gst: "not-registered" });
    expect(saved.tradingIdentity.unresolved).toContainEqual(expect.stringMatching(/ABN applies/));
    expect(withFinance(finance => finance.businessIdentity())).toBeUndefined();
  });

  it("holds a contradictory invoice and prints both names and the confirmed GST treatment after correction", async () => {
    await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Review orders.", openRouterKey: "fixture" });
    withFinance(finance => finance.saveBank({ name: "Fixture", bsb: "123456", accountNumber: "123456789" }));
    await post({ ...identity, gst: "registered-taxable" });
    const { id } = addSalesLead({ organization: "Fixture buyer", sourceUrl: "https://example.net", evidence: "Requested an offer." }).lead;
    qualifySalesLead(id, "buyer@example.net", "Requested this offer.", { requestedAt: Date.now() }, "mail@example.net");
    const quote = defaultSalesDraft(id, "USD", "2027-01-15");
    claimSalesMail(quote.id, "mail@example.net", true);
    finishSalesMail(quote.id, { id: "sent-quote", threadId: "thread" });
    recordSalesReply(id, { id: "reply", from: "buyer@example.net", text: `I accept quote ${quote.id}`, receivedAt: Date.now() },
      { account: "mail@example.net", threadId: "thread", mode: "all" });
    const issue = () => salesService({ action: "invoice", id, replyId: "reply", approved: true, approvedFiles: true, contract: fixtureContract,
      beforeName: "old.csv", afterName: "new.csv",
      before: "sku,unit_price\nABC,1.00", after: "sku,unit_price\nABC,2.00" });
    const observed = { revision: 1, name: identity.name, tradingName: identity.tradingName, abn: identity.abn,
      active: true, gstRegistered: false, reference: "fixture-conflict", checkedAt: Date.now() };
    await importCheck("register", observed);
    await expect(issue()).rejects.toThrow(/identity/);
    expect(salesLead(id).orderHistory).toEqual([]);
    await importCheck("register", { ...observed, gstRegistered: true, reference: "fixture-corrected", checkedAt: Date.now() });
    verifyFixtureTradingIdentity({ ...identity, gst: "registered-taxable" });
    await issue();
    const draft = salesLead(id).messages[1];
    expect(draft.body).toContain("Tax invoice\nFixture Business\nTrading as: Fixture Trading\nABN: 51824753556");
    expect(draft.body).toContain("GST included: AUD $27.18");
    expect(draft.state).toBe("draft");
    await importCheck("register", { ...observed, reference: "fixture-dispute", checkedAt: Date.now() });
    await expect(salesService({ action: "send", id: draft.id, approved: true })).rejects.toThrow(/identity/);
    await expect(salesService({ action: "card-checkout", id: draft.id, approved: true })).rejects.toThrow(/identity/);
    await importCheck("register", { ...observed, gstRegistered: true, reference: "fixture-resolved", checkedAt: Date.now() });
    await post({ ...identity, contact: "changed@example.net" });
    await expect(salesService({ action: "send", id: draft.id, approved: true })).rejects.toThrow(/identity/);
    await expect(salesService({ action: "card-checkout", id: draft.id, approved: true })).rejects.toThrow(/identity/);
    expect(() => claimSalesMail(draft.id, "mail@example.net", true)).toThrow(/identity/);
    expect(() => setSalesCardInvoice(draft.id, { reference: "fixture", url: "https://example.net", amountCents: 29900 })).toThrow(/identity/);
    expect(salesLead(id).messages[1]).toMatchObject({ state: "draft", body: draft.body });
    expect(creates).toBe(0);
  });

  it.each(["chromium", "webkit"])("reviews signed trading files without typing in %s", async name => {
    const engine = name === "chromium" ? chromium : webkit;
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 900 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(6000);
      await page.goto(`${origin}/finance?tab=checkout`);
      await page.getByText("Payment settings", { exact: true }).press("Enter");
      const file = page.getByLabel("Signed trading evidence");
      const select = (evidence: object) => file.setInputFiles({ name: "signed.json", mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(evidence)) });
      await select(signed("register", { checkedAt: Date.now() - 86400000, reference: "Register-1", active: true, gstRegistered: false }));
      await page.getByText(/Fixture Business.*51824753556/).waitFor();
      expect(await page.getByLabel("Legal business name").inputValue()).toBe("");
      await page.getByRole("button", { name: "Confirm identity and register check" }).press("Enter");
      await page.getByText(/External verification · verified/).waitFor();
      expect(await page.getByLabel("Legal business name").inputValue()).toBe(identity.name);
      await select(signed("adviser", { checkedAt: Date.now(), reference: "Review-1", registerReference: "Register-1", outcome: "reviewed" }));
      await page.getByRole("button", { name: "Record professional review" }).press("Enter");
      await page.getByText(/Professional review · reviewed/).waitFor();
      vi.setSystemTime(Date.now() + 179 * 86400000);
      await page.reload();
      await page.getByText("Payment settings", { exact: true }).press("Enter");
      await page.getByText(/External verification · expired/).waitFor();
      await page.getByText(/Professional review · reviewed/).waitFor();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally { await browser.close(); }
  }, 45000);

  it.each(["chromium", "webkit"])("shows dated trading checks and no default GST choice in Billing (%s)", async name => {
    const engine = name === "chromium" ? chromium : webkit;
    const browser = await engine.launch();
    try {
      for (const theme of ["light", "dark"]) {
        const page = await browser.newPage({ viewport: { width: theme === "light" ? 390 : 1280, height: 900 }, reducedMotion: "reduce" });
        await page.addInitScript(value => localStorage.setItem("archipelago.theme", value), theme);
        await page.goto(`${origin}/finance?tab=checkout`);
        await page.getByText("Payment settings", { exact: true }).press("Enter");
        const form = page.locator("form").filter({ hasText: "Invoice identity" });
        if (theme === "light") {
          expect(await form.getByLabel("GST treatment").inputValue()).toBe("");
          await form.getByLabel("Legal business name").fill(identity.name);
          await form.getByLabel("Trading name").fill(identity.tradingName);
          await form.getByLabel(/^ABN/).fill("12345678901");
          await form.getByLabel("Business contact details").fill(identity.contact);
          await form.getByLabel("GST treatment").selectOption("registered-taxable");
          await form.getByRole("checkbox").check();
          await form.getByRole("button").click();
          await page.getByText("Enter a valid 11-digit ABN.").waitFor();
          await form.getByLabel(/^ABN/).fill(identity.abn);
          await form.getByRole("button").click();
          await form.getByText(/Owner confirmed/).waitFor();
          vi.setSystemTime(Date.now() + 181 * 86400000);
        } else {
          await form.getByText(/Owner confirmation expired/).waitFor();
          expect(await form.getByLabel("Trading name").inputValue()).toBe(identity.tradingName);
        }
        expect(await form.innerText()).toContain("External verification pending");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.close();
      }
    } finally { await browser.close(); }
  }, 45000);

  it("requires explicit live approval and keeps merchant card receipts separate from bank deposits", async () => {
    vi.stubEnv("ARCHIPELAGO_ONLINEPAY_LIVE", "1");
    expect((await post({ ...connection, mode: "live" })).status).toBe(200);
    const draft = { action: "create", mode: "live", id: randomUUID(), description: "Fixture invoice", amountAud: "12.50" };
    expect((await post(draft)).status).toBe(400);
    expect(creates).toBe(0);
    const opened = await (await post({ ...draft, approved: true })).json();
    expect(opened.invoices[0]).toMatchObject({ mode: "live", state: "awaiting" });
    checkout.transaction_id = transactionId;
    transaction = {
      id: transactionId, entity_id: entityId, merchant_reference: checkout.merchant_reference, currency_code: "AUD",
      amount: "12.50", transaction_type: "SALE", transaction_status: "APPROVED",
      payment_summary: { captured_amount: "12.50" },
    };
    const checked = await (await post({ action: "check", reference: opened.invoices[0].reference })).json();
    expect(checked.invoices[0].state).toBe("captured");
    expect(withFinance(finance => finance.budget()).revenueCents).toBe(0);
  });

  it("reconciles a combined bank payout once and holds a charged-back order", async () => {
    vi.stubEnv("ARCHIPELAGO_ONLINEPAY_LIVE", "1");
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
    const fallback = globalThis.fetch;
    const checkouts = new Map<string, Record<string, unknown>>();
    const transactions = new Map<string, Record<string, unknown>>();
    const chargebacks = new Set<string>();
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.hostname !== "au.gsc.verifone.cloud") return fallback(input, init);
      if (url.pathname.endsWith("/v2/checkout") && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        const id = randomUUID(), tx = randomUUID();
        const item = { ...body, id, transaction_id: tx, url: `https://cst.checkout.verifone.cloud/v2/checkout/${id}/view` };
        checkouts.set(id, item);
        transactions.set(tx, { id: tx, entity_id: entityId, merchant_reference: body.merchant_reference,
          currency_code: "AUD", amount: "299.00", transaction_type: "SALE", transaction_status: "APPROVED",
          payment_summary: { captured_amount: "299.00" } });
        return Response.json(item);
      }
      const checkoutMatch = url.pathname.match(/\/checkout\/([a-f0-9-]+)$/);
      if (checkoutMatch) return Response.json(checkouts.get(checkoutMatch[1]));
      const transactionMatch = url.pathname.match(/\/transaction\/([a-f0-9-]+)$/);
      if (transactionMatch) return Response.json(transactions.get(transactionMatch[1]));
      if (url.pathname.endsWith("/v2/transactions")) {
        const reference = url.searchParams.get("merchant_reference");
        const sale = [...transactions.values()].find(item => item.merchant_reference === reference);
        return Response.json([sale, ...(chargebacks.has(String(reference))
          ? [{ id: randomUUID(), parent_id: sale?.id, merchant_reference: reference,
            transaction_type: "CHARGEBACK", transaction_status: "APPROVED" }] : [])]);
      }
      return fallback(input, init);
    });
    await createConfiguredAgent({ id: "chief-of-staff", name: "Chief of Staff", instructions: "Review paid work.", openRouterKey: "fixture-model" });
    withFinance(finance => finance.saveBank({ name: "Fixture Business", bsb: "123456", accountNumber: "123456789" }));
    expect((await post({ action: "save-business-identity", name: "Fixture Business", abn: "51824753556",
      contact: "fixture@example.net", gst: "not-registered", approved: true })).status).toBe(200);
    verifyFixtureTradingIdentity({ name: "Fixture Business", abn: "51824753556", contact: "fixture@example.net", gst: "not-registered" });
    expect((await post({ ...connection, mode: "live" })).status).toBe(200);
    const api = (route: string, body: object) => fetch(`${origin}${route}`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const orders = [];
    for (const name of ["First", "Second"]) {
      const lead = addSalesLead({ organization: name, sourceUrl: `https://example.net/${name}`, evidence: "Requested a quote.", buyerRequest: true }).lead;
      qualifySalesLead(lead.id, `${name.toLowerCase()}@example.net`, "Buyer requested this specific offer.", { requestedAt: Date.now() }, "sales@example.net");
      const quote = defaultSalesDraft(lead.id, "USD", "2027-01-15");
      claimSalesMail(quote.id, "sales@example.net", true);
      finishSalesMail(quote.id, { id: `sent-${name}`, threadId: `thread-${name}` });
      recordSalesReply(lead.id, { id: `accepted-${name}`, from: `${name.toLowerCase()}@example.net`, text: `I accept quote ${quote.id}`, receivedAt: Date.now() },
        { account: "sales@example.net", threadId: `thread-${name}`, mode: "all" });
      const invoice = await api("/api/sales", { action: "invoice", id: lead.id, replyId: `accepted-${name}`, contract: fixtureContract,
        approved: true, approvedFiles: true, beforeName: "old.csv", afterName: "new.csv", before: "sku,unit_price\nABC,1.00", after: "sku,unit_price\nABC,2.00" });
      expect(invoice.status).toBe(200);
      const order = await invoice.json();
      const sales = await (await fetch(`${origin}/api/sales`)).json();
      const draft = sales.leads.find((item: { id: string }) => item.id === lead.id).messages.find((message: { orderId: string }) => message.orderId === order.id);
      expect((await api("/api/sales", { action: "card-checkout", id: draft.id, approved: true })).status).toBe(200);
      orders.push(order.id);
    }
    const sales = [...transactions.values()];
    expect(sales).toHaveLength(2);
    const rows = sales.map(sale => `${sale.merchant_reference},${sale.id},299.00,4.19`);
    for (const id of orders) expect(await runOrders("chief-of-staff", ["show", id])).toMatchObject({ state: "awaiting_payment" });
    const batch = { action: "settle-batch", batchId: "combined", statementId: "combined-bank", amountAud: "589.62", date: "2026-12-06",
      csv: ["reference,transactionId,grossAud,feeAud", ...rows].join("\n"), approved: true };
    expect((await post({ ...batch, amountAud: "598.00" })).status).toBe(400);
    expect((await post({ ...batch, csv: [batch.csv, rows[0]].join("\n") })).status).toBe(400);
    expect(withFinance(finance => finance.receipts("chief-of-staff"))).toEqual([]);
    expect((await post(batch)).status).toBe(200);
    expect((await post(batch)).status).toBe(200);
    expect(withFinance(finance => finance.receipts("chief-of-staff"))).toMatchObject([{ amountCents: 58962 }]);
    expect(withFinance(finance => finance.cardAllocations())).toHaveLength(2);
    for (const engine of [chromium, webkit]) {
      const browser = await engine.launch();
      try {
        const page = await browser.newPage({ viewport: { width: 320, height: 600 }, reducedMotion: "reduce" });
        await page.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
        await page.goto(`${origin}/finance?tab=checkout`);
        await page.getByLabel("Payment environment").selectOption("live");
        const details = page.getByText("Details", { exact: true }).first();
        await details.click();
        for (const theme of ["dark", "light"]) {
          await page.evaluate(value => Reflect.get(window, "archipelagoTheme").setPreference(value), theme);
          expect(await page.getByText(/Gross.*Fee.*Net/).first().isVisible()).toBe(true);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        }
      } finally { await browser.close(); }
    }
    const reference = String(sales[0].merchant_reference);
    chargebacks.add(reference);
    const checked = await (await post({ action: "check", reference })).json();
    expect(checked.invoices.find((item: { reference: string }) => item.reference === reference).state).toBe("held");
    expect((await post(batch)).status).toBe(400);
    expect(withFinance(finance => finance.orderPayments("chief-of-staff"))).toHaveLength(1);
    expect(withFinance(finance => finance.receipts("chief-of-staff"))).toHaveLength(1);
  }, 60_000);

  it("links a live checkout to an accepted report and queues only after an exact net bank settlement", async () => {
    vi.stubEnv("ARCHIPELAGO_ONLINEPAY_LIVE", "1");
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
    expectedAmount = 29900;
    await createConfiguredAgent({ id: "chief-of-staff", name: "Chief of Staff", instructions: "Review paid work.", openRouterKey: "fixture-model" });
    withFinance(finance => finance.saveBank({ name: "Fixture Business", bsb: "123456", accountNumber: "123456789" }));
    expect((await post({ action: "save-business-identity", name: "Fixture Business", abn: "51824753556",
      contact: "fixture@example.net", gst: "not-registered", approved: true })).status).toBe(200);
    verifyFixtureTradingIdentity({ name: "Fixture Business", abn: "51824753556", contact: "fixture@example.net", gst: "not-registered" });
    const lead = addSalesLead({ organization: "Fixture buyer", sourceUrl: "https://example.net", evidence: "Requested a quote." }).lead;
    qualifySalesLead(lead.id, "buyer@example.net", "Buyer requested this specific offer.", { requestedAt: Date.now() }, "sales@example.net");
    const quote = defaultSalesDraft(lead.id, "USD", "2027-01-15");
    claimSalesMail(quote.id, "sales@example.net", true);
    finishSalesMail(quote.id, { id: "sent-quote", threadId: "thread" });
    recordSalesReply(lead.id, { id: "fixture-accepted", from: "buyer@example.net", text: `I accept quote ${quote.id}`, receivedAt: Date.now() },
      { account: "sales@example.net", threadId: "thread", mode: "all" });
    const api = (route: string, body: object) => fetch(`${origin}${route}`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const order = await (await api("/api/sales", { action: "invoice", id: lead.id, replyId: "fixture-accepted", contract: fixtureContract,
      approved: true, approvedFiles: true, beforeName: "old.csv", afterName: "new.csv", before: "sku,unit_price\nABC,1.00", after: "sku,unit_price\nABC,2.00" })).json();
    const sales = await (await fetch(`${origin}/api/sales`)).json();
    const draft = sales.leads[0].messages.find((message: { orderId: string }) => message.orderId === order.id);
    expect(draft.body).toContain("No GST charged.");
    expect((await post({ ...connection, mode: "live" })).status).toBe(200);
    expect((await api("/api/sales", { action: "card-checkout", id: draft.id, approved: false })).status).toBe(400);
    lostResponse = true;
    expect((await api("/api/sales", { action: "card-checkout", id: draft.id, approved: true })).status).toBe(400);
    const recovered = await (await api("/api/sales", { action: "card-checkout", id: draft.id, approved: true })).json();
    expect(recovered.body).toContain(checkout.url);
    expect(recovered.body).not.toContain("Account number");
    expect(creates).toBe(1);
    expect(await runOrders("chief-of-staff", ["show", order.id])).toMatchObject({ state: "awaiting_payment" });
    expect((await api("/api/payments/chief-of-staff", { action: "confirm", id: order.id, statementId: "direct-bank",
      amount: "299.00", date: "2026-12-06", confirmed: true })).status).toBe(400);
    const reference = String(checkout.merchant_reference);
    checkout.transaction_id = transactionId;
    transaction = { id: transactionId, entity_id: entityId, merchant_reference: reference, currency_code: "AUD",
      amount: "299.00", transaction_type: "SALE", transaction_status: "APPROVED", payment_summary: { captured_amount: "299.00" } };
    expect((await (await post({ action: "check", reference })).json()).invoices[0]).toMatchObject({ state: "captured", settled: false });
    expect(withFinance(finance => finance.receipts("chief-of-staff"))).toEqual([]);
    const batch = { action: "settle-batch", batchId: "batch-1", statementId: "bank-1", amountAud: "294.81", date: "2026-12-06",
      csv: `reference,transactionId,grossAud,feeAud\n${reference},${transactionId},299.00,4.19`, approved: true };
    expect((await post({ ...batch, amountAud: "299.00" })).status).toBe(400);
    expect(withFinance(finance => finance.receipts("chief-of-staff"))).toEqual([]);
    expect((await post({ ...batch, csv: `reference,transactionId,grossAud,feeAud\n${reference},${transactionId},299.00,` })).status).toBe(400);
    expect((await post(batch)).status).toBe(200);
    expect((await post(batch)).status).toBe(200);
    const settlement = await (await fetch(`${origin}/api/onlinepay`)).json();
    expect(settlement.allocations).toEqual([expect.objectContaining({
      merchantReference: reference, transactionId, grossCents: 29900, feeCents: 419,
      netCents: 29481, statementId: "BANK-1", batchId: "batch-1",
    })]);
    expect(withFinance(finance => finance.receipts("chief-of-staff"))).toMatchObject([{ amountCents: 29481, statementId: "BANK-1" }]);
    expect(await runOrders("chief-of-staff", ["show", order.id])).toMatchObject({ state: "queued", jobState: "succeeded" });
    const prepared = await runOrders("chief-of-staff", ["prepare-delivery", order.id]);
    expect(prepared).toMatchObject({ recipient: "buyer@example.net" });
    const delivery = await (await api("/api/sales", { action: "draft-delivery", id: lead.id })).json();
    privateWrite("sales-mail-session.json", JSON.stringify({ clientId: "fixture", clientSecret: "fixture",
      email: "sales@example.net", accessToken: "old", refreshToken: "fixture", expiresAt: Date.now() }));
    const merchantFetch = globalThis.fetch;
    let sends = 0;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.href === "https://oauth2.googleapis.com/token") {
        vi.setSystemTime(Date.now() + 6 * 60_000);
        return Promise.resolve(Response.json({ access_token: "new", expires_in: 3600, token_type: "Bearer" }));
      }
      if (url.hostname === "gmail.googleapis.com" && url.pathname.endsWith("/threads/thread")) {
        return Promise.resolve(Response.json({ id: "thread", messages: [
          { id: "sent-quote", internalDate: String(Date.now()), payload: {
            headers: [{ name: "From", value: "sales@example.net" }, { name: "Message-ID", value: "<sent-quote@example.net>" }],
          } },
        ] }));
      }
      if (url.hostname === "gmail.googleapis.com" && url.pathname.endsWith("/messages/send")) {
        sends++;
        return Promise.resolve(Response.json({ id: "fixture-delivery", threadId: "thread" }));
      }
      return merchantFetch(input, init);
    });
    const send = () => api("/api/sales", { action: "send", id: delivery.id, approved: true });
    const expired = await send();
    expect(sends).toBe(0);
    expect(await expired.text()).toMatch(/payment/i);
    expect(salesLead(lead.id).messages).toContainEqual(expect.objectContaining({ id: delivery.id, state: "draft" }));
    expect((await post({ action: "check", reference })).status).toBe(200);
    expect((await send()).status).toBe(200);
    expect(sends).toBe(1);
    expect((await api("/api/growth", { action: "accept", id: order.id, customerId: "fixture-independent",
      evidence: "Buyer confirmed delivery.", deliveryCostCents: 0, approved: true })).status).toBe(200);
    const growth = await (await fetch(`${origin}/api/growth`)).json();
    expect(growth).toMatchObject({ acceptedCents: 29900, revenueCents: 29481, contributionCents: 29481 });
    withFinance(finance => {
      finance.saveBudget({ seedCents: 50000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 });
      finance.propose({ id: "campaign", agent: "chief-of-staff", merchant: "Ads", checkout: "https://example.com",
        reason: "Campaign", amountCents: 5000, expectedRevenueCents: 15000 });
      finance.decide("campaign", "approved");
      finance.decide("campaign", "paid", 5000);
    });
    const results = async () => (await (await fetch(`${origin}/api/finance-position`)).json()).results;
    expect((await api("/api/growth", { action: "reconcile", approved: true, evidence: "Statement",
      cashExpensesCents: 200, laborCents: 25000, holdsCents: 0, otherCommitmentsCents: 0 })).status).toBe(200);
    for (const [target, sourceId, amountCents, category] of [
      ["shared", "subscription", 200, "cash"], [order.invoiceId, "time", 25000, "labor"],
    ]) expect((await api("/api/growth", { action: "allocate-cost", approved: true, category,
      target, sourceId, amountCents, evidence: "Statement" })).status).toBe(200);
    expect((await results()).orders[0].contributionCents).toBeNull();
    const assign = { action: "assign-cost", approved: true, sourceId: "purchase:campaign",
      target: `acquisition:${order.invoiceId}`, evidence: "Campaign invoice" };
    expect((await api("/api/growth", assign)).status).toBe(200);
    expect((await api("/api/growth", assign)).status).toBe(200);
    expect((await api("/api/growth", { ...assign, target: "shared" })).status).toBe(400);
    expect(await results()).toMatchObject({ profitCents: -719, orders: [{ contributionCents: -519, feesCents: 419 }] });
    related = [{ id: randomUUID(), parent_id: transactionId, transaction_type: "REFUND", transaction_status: "APPROVED" }];
    expect((await (await post({ action: "check", reference })).json()).invoices[0]).toMatchObject({ state: "held", settled: false });
    expect(await runOrders("chief-of-staff", ["show", order.id])).toMatchObject({ state: "reversed" });
    expect((await (await fetch(`${origin}/api/growth`)).json()).acceptedCents).toBe(0);
    expect(await results()).toMatchObject({ profitCents: null, orders: [{ contributionCents: null, accepted: false }] });
    const adjustment = { action: "record-adjustment", reference, statementId: "refund-1", refundAud: "299.00",
      feeAud: "5.00", date: "2026-12-06", evidence: "Actual merchant debit", approved: true };
    expect((await post(adjustment)).status).toBe(200);
    expect((await post(adjustment)).status).toBe(200);
    expect(withFinance(finance => finance.budget())).toMatchObject({ revenueCents: -919, cardDebitsCents: 30400 });
    expect((await (await fetch(`${origin}/api/growth`)).json())).toMatchObject({
      acceptedCents: 0, contributionCents: -31119, cardFeesCents: 919,
    });
    expect(await results()).toMatchObject({ profitCents: -31119, orders: [{ accepted: false, contributionCents: -30919 }] });
  });

  it("connects and reconciles a test invoice from the responsive Finance view", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
      const pageErrors: string[] = [];
      page.on("pageerror", error => pageErrors.push(error.message));
      await page.goto(`${origin}/finance?tab=checkout`);
      await page.getByRole("heading", { name: "Billing", exact: true }).waitFor();
      expect(await page.getByLabel("API key", { exact: true }).isVisible()).toBe(false);
      await page.getByRole("button", { name: "Connect Westpac", exact: true }).click();
      await page.getByText("Not connected", { exact: true }).waitFor();
      for (const [label, value] of [
        ["User ID", connection.userId], ["API key", connection.apiKey], ["Entity ID", entityId],
        ["Payment provider contract ID", connection.contractId], ["3D Secure contract ID", connection.threeDsId],
      ]) await page.getByLabel(label, { exact: true }).fill(value);
      await page.getByRole("button", { name: "Check and save connection" }).click();
      await page.getByText("Connected.", { exact: true }).waitFor();
      await page.getByText("Payment settings", { exact: true }).click();
      await page.getByText("API access checked", { exact: true }).waitFor();
      expect(await page.getByLabel("API key", { exact: true }).inputValue()).toBe("");
      await page.getByText("Payment settings", { exact: true }).click();
      await page.getByText("New invoice", { exact: true }).click();
      await page.getByLabel("Amount (AUD)", { exact: true }).fill("12.50");
      await page.getByRole("button", { name: "Create test invoice" }).click();
      const pay = page.getByRole("link", { name: /Pay Supplier price audit/ });
      await pay.waitFor();
      const checkoutUrl = `https://cst.checkout.verifone.cloud/v2/checkout/${checkoutId}/view`;
      expect(await pay.getAttribute("href")).toBe(checkoutUrl);
      expect(await pay.textContent()).toBe("Pay");
      await page.getByText("Payment settings", { exact: true }).click();
      await page.route("**/api/onlinepay", async route => {
        await post(identity);
        const response = await route.fetch();
        await pay.focus();
        await route.fulfill({ response });
      }, { times: 1 });
      await page.getByText(/saved trading identity changed/).waitFor({ timeout: 12000 });
      expect(await pay.evaluate(link => link === document.activeElement)).toBe(true);
      expect(await page.getByRole("button", { name: "Check payment" }).isVisible()).toBe(false);
      await page.context().route(checkoutUrl, route => route.fulfill({ status: 200, contentType: "text/html", body: "<h1>Hosted checkout fixture</h1>" }));
      const popupPromise = page.waitForEvent("popup");
      await pay.click();
      const popup = await popupPromise;
      await popup.getByRole("heading", { name: "Hosted checkout fixture" }).waitFor();
      expect(popup.url()).toBe(checkoutUrl);
      await popup.close();
      checkout.transaction_id = transactionId;
      transaction = {
        id: transactionId, entity_id: entityId, merchant_reference: checkout.merchant_reference, currency_code: "AUD",
        amount: "12.50", transaction_type: "SALE", transaction_status: "APPROVED",
        payment_summary: { captured_amount: "12.50" },
      };
      await page.getByText("Details", { exact: true }).click();
      await page.getByRole("button", { name: "Check payment" }).click();
      await page.getByText("Paid by card", { exact: true }).waitFor();
      expect(await pay.isVisible()).toBe(false);
      await page.reload();
      await page.getByText("Paid by card", { exact: true }).waitFor();
      await page.getByText("Checkout preview", { exact: true }).click();
      await page.locator("#onlinepay-walkthrough .ss-stage[data-still]").waitFor();
      await page.locator("#onlinepay-walkthrough .ap-checkout-result[data-verified]").waitFor();
      for (const width of [1440, 390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        if (width < 620) await page.locator("#onlinepay-walkthrough .ss-stage[data-layout=compact]").waitFor();
        await page.waitForFunction(() => {
          const stage = document.querySelector("#onlinepay-walkthrough .ss-stage");
          const frame = document.querySelector("#onlinepay-walkthrough .ss-fit");
          return stage && frame && stage.getBoundingClientRect().width <= frame.getBoundingClientRect().width + 1;
        });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
        expect(await page.locator("#onlinepay-walkthrough .ap-checkout-title").evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
        const proof = process.env.ONLINEPAY_PROOF_DIR;
        if (proof) {
          await page.screenshot({ path: path.join(proof, `finance-${width}.png`), fullPage: true });
          await page.locator("#onlinepay-walkthrough .ss-fit").screenshot({ path: path.join(proof, `example-${width}.png`) });
        }
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.getByRole("button", { name: "Replay checkout example" }).click();
      await page.locator("#onlinepay-walkthrough [data-target=create]").waitFor();
      await page.locator("#onlinepay-walkthrough [data-target=check]").waitFor();
      await page.locator("#onlinepay-walkthrough .ap-checkout-result[data-verified]").waitFor({ timeout: 15000 });
      expect(pageErrors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 30_000);
});
