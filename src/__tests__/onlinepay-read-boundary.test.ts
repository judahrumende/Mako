import { createServer, type Server } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, expect, it, vi } from "vitest";
import { chromium } from "playwright";
import { checkoutSandbox } from "../dashboard/checkout-sandbox.js";
import { commerceRoutes } from "../dashboard/commerce-routes.js";
import { createDashboardServer } from "../dashboard/server.js";
import { fleetDirectory } from "../fleet-paths.js";
import { settleExistingFinanceCardBatch, withFinance } from "../manual-finance.js";
import { checkOnlinePayInvoices, onlinePay } from "../dashboard/onlinepay.js";
import { withFleetLock } from "../dispatch-lock.js";

let home: string;
let server: Server | undefined;
let origin = "";
let externalRequests = 0;

function onlinePayFile() { return path.join(fleetDirectory(), "onlinepay.db"); }
function credentialsFile() { return path.join(fleetDirectory(), "onlinepay-credentials.db"); }

async function startRouteServer() {
  const sandbox = checkoutSandbox();
  server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", `http://${request.headers.host}`);
    void commerceRoutes({ request, response, pathname: url.pathname, searchParams: url.searchParams }, sandbox);
  });
  await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected local OnlinePay route listener.");
  origin = `http://127.0.0.1:${address.port}`;
}

async function startDashboardServer() {
  server = createDashboardServer();
  await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected local Finance dashboard listener.");
  origin = `http://127.0.0.1:${address.port}`;
}

async function stopRouteServer() {
  const current = server;
  if (!current) return;
  await new Promise<void>(resolve => current.close(() => resolve()));
  current.closeAllConnections();
  server = undefined;
}

async function getOnlinePay() {
  const response = await fetch(`${origin}/api/onlinepay`);
  return { status: response.status, body: await response.json() as unknown };
}

async function postOnlinePay(payload: object) {
  const response = await fetch(`${origin}/api/onlinepay`, {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });
  return { status: response.status, body: await response.json() as unknown };
}

function dbBytes(file: string) { return fs.readFileSync(file); }
function secureDatabase(file: string) { fs.chmodSync(file, 0o600); }

function invoiceSchema(db: Database.Database, current = true) {
  db.exec(`CREATE TABLE merchant_invoices (
    reference TEXT PRIMARY KEY, mode TEXT NOT NULL, entityId TEXT NOT NULL,
    contractId TEXT NOT NULL, threeDsId TEXT NOT NULL, description TEXT NOT NULL,
    amountCents INTEGER NOT NULL, checkoutId TEXT, url TEXT, transactionId TEXT,
    state TEXT NOT NULL, checkedAt INTEGER NOT NULL, message TEXT NOT NULL,
    ${current ? "orderReference TEXT, orderId TEXT, createdAt INTEGER NOT NULL DEFAULT 0, verifiedAt INTEGER NOT NULL DEFAULT 0," : ""}
    UNIQUE(mode, checkoutId), UNIQUE(mode, transactionId)
  )`);
  if (current) db.exec("CREATE UNIQUE INDEX merchant_active_order_reference ON merchant_invoices(orderReference) WHERE orderReference IS NOT NULL AND state <> 'failed'");
}

function insertInvoice(db: Database.Database, input: {
  reference: string; mode: "test" | "live"; entityId: string; contractId: string; threeDsId: string;
}) {
  db.prepare(`INSERT INTO merchant_invoices (
    reference,mode,entityId,contractId,threeDsId,description,amountCents,state,checkedAt,message
  ) VALUES (@reference,@mode,@entityId,@contractId,@threeDsId,'Fixture',100,'awaiting',1,'Waiting for payment.')`).run(input);
}

function createOrderLinkedInvoiceWithoutFinance() {
  const reference = "AP-11111111-1111-4111-8111-111111111111";
  const entityId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const contractId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const threeDsId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const credentials = new Database(credentialsFile());
  try {
    credentials.exec(`CREATE TABLE merchant_connections (
      mode TEXT PRIMARY KEY, userId TEXT NOT NULL, apiKey TEXT NOT NULL,
      entityId TEXT NOT NULL, contractId TEXT NOT NULL, threeDsId TEXT NOT NULL
    )`);
    credentials.prepare("INSERT INTO merchant_connections VALUES ('test','dddddddd-dddd-4ddd-8ddd-dddddddddddd','fixture-key',?,?,?)")
      .run(entityId, contractId, threeDsId);
  } finally { credentials.close(); }
  secureDatabase(credentialsFile());
  const invoices = new Database(onlinePayFile());
  try {
    invoiceSchema(invoices);
    invoices.prepare(`INSERT INTO merchant_invoices (
      reference,mode,entityId,contractId,threeDsId,description,amountCents,state,checkedAt,message,
      orderReference,orderId,createdAt,verifiedAt
    ) VALUES (?, 'test', ?, ?, ?, 'Fixture order invoice', 100, 'awaiting', 1, 'Waiting for payment.', 'ORDER-1', 'order-1', 1, 1)`)
      .run(reference, entityId, contractId, threeDsId);
  } finally { invoices.close(); }
  secureDatabase(onlinePayFile());
  return reference;
}

function fixtureFetch() {
  const nativeFetch = globalThis.fetch;
  externalRequests = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return nativeFetch(input, init);
    externalRequests++;
    throw new Error("OnlinePay GET attempted an external request.");
  });
}

afterEach(async () => {
  await stopRouteServer();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  if (home) fs.rmSync(home, { recursive: true, force: true });
});

it("returns an explicit not-configured state for a missing store without creating files across restart", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-missing-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  fixtureFetch();

  await startRouteServer();
  const first = await getOnlinePay();
  expect(first.status, JSON.stringify(first.body)).toBe(200);
  expect(first.body).toMatchObject({ evidenceStatus: "not-configured", connections: [], invoices: [], adjustments: [] });
  expect(fs.existsSync(onlinePayFile())).toBe(false);
  expect(fs.existsSync(credentialsFile())).toBe(false);
  expect(fs.existsSync(path.join(home, "manual-finance.db"))).toBe(false);
  await stopRouteServer();

  await startRouteServer();
  expect(await getOnlinePay()).toEqual(first);
  expect(fs.existsSync(onlinePayFile())).toBe(false);
  expect(fs.existsSync(credentialsFile())).toBe(false);
  expect(fs.existsSync(path.join(home, "manual-finance.db"))).toBe(false);
  expect(externalRequests).toBe(0);
});

it("shows first-use Connect in Finance while keeping missing-store amounts unknown and files absent", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-first-use-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  fixtureFetch();
  const browser = await chromium.launch({ headless: true,
    executablePath: fs.existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined });
  try {
    await startDashboardServer();
    const page = await browser.newPage();
    const apiStatuses: number[] = [];
    page.on("response", response => {
      if (new URL(response.url()).pathname === "/api/onlinepay") apiStatuses.push(response.status());
    });
    await page.goto(`${origin}/finance?tab=checkout`);
    await page.getByRole("heading", { name: "Billing", exact: true }).waitFor();
    expect(await page.getByRole("button", { name: "Connect Westpac", exact: true }).isVisible()).toBe(true);
    expect(await page.getByText("No local OnlinePay store is configured. Invoice history and past payment amounts are unknown.", { exact: true }).isVisible()).toBe(true);
    expect(await page.getByText("Invoice history is unavailable; past payment amounts are unknown.", { exact: true }).isVisible()).toBe(true);
    expect(apiStatuses).toEqual([200]);
    expect(fs.existsSync(onlinePayFile())).toBe(false);
    expect(fs.existsSync(credentialsFile())).toBe(false);
    expect(fs.existsSync(path.join(home, "manual-finance.db"))).toBe(false);
    expect(externalRequests).toBe(0);
  } finally {
    await browser.close();
    await stopRouteServer();
  }
});

it("polls configured evidence transitions even when invoice rows stay empty", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-poll-state-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  fixtureFetch();
  const browser = await chromium.launch({ headless: true,
    executablePath: fs.existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined });
  try {
    await startDashboardServer();
    const page = await browser.newPage();
    await page.goto(`${origin}/finance?tab=checkout`);
    await page.getByRole("heading", { name: "Billing", exact: true }).waitFor();
    const firstUse = page.getByText("No local OnlinePay store is configured. Invoice history and past payment amounts are unknown.", { exact: true });
    await firstUse.waitFor();

    const credentials = new Database(credentialsFile());
    try {
      credentials.exec(`CREATE TABLE merchant_connections (
        mode TEXT PRIMARY KEY, userId TEXT NOT NULL, apiKey TEXT NOT NULL,
        entityId TEXT NOT NULL, contractId TEXT NOT NULL, threeDsId TEXT NOT NULL
      )`);
      credentials.prepare("INSERT INTO merchant_connections VALUES ('test','dddddddd-dddd-4ddd-8ddd-dddddddddddd','fixture-key','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','cccccccc-cccc-4ccc-8ccc-cccccccccccc')").run();
    } finally { credentials.close(); }
    secureDatabase(credentialsFile());
    const credentialsBefore = dbBytes(credentialsFile());
    expect((await getOnlinePay()).body).toMatchObject({ evidenceStatus: "incomplete", connections: [{ mode: "test" }], invoices: [] });
    await page.getByText("Saved OnlinePay credentials remain, but invoice history and past payment amounts are unknown. Restore the original OnlinePay store before continuing.", { exact: true }).waitFor();
    expect(await page.getByRole("button", { name: "Connect Westpac", exact: true }).isVisible()).toBe(false);

    const invoices = new Database(onlinePayFile());
    try { invoiceSchema(invoices); } finally { invoices.close(); }
    secureDatabase(onlinePayFile());
    const invoicesBefore = dbBytes(onlinePayFile());
    expect((await getOnlinePay()).body).toMatchObject({ evidenceStatus: "available", connections: [{ mode: "test" }], invoices: [] });
    await page.waitForFunction(() => document.body.innerText.includes("Test mode · No real charges."), undefined, { timeout: 6_000 });
    await page.getByText("Payment settings", { exact: true }).click();
    await page.getByText("API access checked", { exact: true }).waitFor();
    expect(await page.getByText("No invoices yet.", { exact: true }).isVisible()).toBe(true);
    expect(await page.getByText("Invoice history is unavailable; past payment amounts are unknown.", { exact: true }).isVisible()).toBe(false);
    expect(dbBytes(credentialsFile())).toEqual(credentialsBefore);
    expect(dbBytes(onlinePayFile())).toEqual(invoicesBefore);
    expect(externalRequests).toBe(0);
  } finally {
    await browser.close();
    await stopRouteServer();
  }
}, 20_000);

it("holds an order-linked invoice when its Finance source is missing", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-order-no-finance-get-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  fixtureFetch();
  createOrderLinkedInvoiceWithoutFinance();
  const invoiceBefore = dbBytes(onlinePayFile());
  const credentialsBefore = dbBytes(credentialsFile());
  await startRouteServer();

  const result = await getOnlinePay();
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({ evidenceStatus: "incomplete", invoices: [] });
  expect(fs.existsSync(path.join(home, "manual-finance.db"))).toBe(false);
  expect(dbBytes(onlinePayFile())).toEqual(invoiceBefore);
  expect(dbBytes(credentialsFile())).toEqual(credentialsBefore);
  expect(externalRequests).toBe(0);
});

it("does not reconcile or create Finance when a linked invoice lacks its Finance source", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-order-no-finance-poll-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  fixtureFetch();
  createOrderLinkedInvoiceWithoutFinance();
  const invoiceBefore = dbBytes(onlinePayFile());

  await checkOnlinePayInvoices();

  expect({
    providerFixtures: externalRequests,
    financeCreated: fs.existsSync(path.join(home, "manual-finance.db")),
    invoiceUnchanged: dbBytes(onlinePayFile()).equals(invoiceBefore),
  }).toEqual({ providerFixtures: 0, financeCreated: false, invoiceUnchanged: true });
});

it("holds a linked invoice when its Finance source is corrupt", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-order-corrupt-finance-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  fixtureFetch();
  createOrderLinkedInvoiceWithoutFinance();
  fs.writeFileSync(path.join(home, "manual-finance.db"), "corrupt Finance fixture");
  secureDatabase(path.join(home, "manual-finance.db"));
  const financeBefore = dbBytes(path.join(home, "manual-finance.db"));
  const invoiceBefore = dbBytes(onlinePayFile());
  const credentialsBefore = dbBytes(credentialsFile());
  await startRouteServer();

  const result = await getOnlinePay();
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({ evidenceStatus: "incomplete", evidenceReason: "finance-source-unavailable", invoices: [] });
  expect(dbBytes(onlinePayFile())).toEqual(invoiceBefore);
  expect(dbBytes(credentialsFile())).toEqual(credentialsBefore);
  await checkOnlinePayInvoices();
  expect(dbBytes(onlinePayFile())).toEqual(invoiceBefore);
  expect(dbBytes(path.join(home, "manual-finance.db"))).toEqual(financeBefore);
  expect(dbBytes(credentialsFile())).toEqual(credentialsBefore);
  expect(externalRequests).toBe(0);
});

it("holds a linked invoice when an existing Finance SQLite source has incomplete payment coverage", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-order-partial-finance-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  fixtureFetch();
  createOrderLinkedInvoiceWithoutFinance();
  const financeFile = path.join(home, "manual-finance.db");
  const partial = new Database(financeFile);
  try { partial.exec("CREATE TABLE unrelated_fixture (id INTEGER PRIMARY KEY)"); } finally { partial.close(); }
  secureDatabase(financeFile);
  const financeBefore = dbBytes(financeFile);
  const invoiceBefore = dbBytes(onlinePayFile());
  const credentialsBefore = dbBytes(credentialsFile());
  await startRouteServer();

  const result = await getOnlinePay();
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({ evidenceStatus: "incomplete", evidenceReason: "finance-source-unavailable", invoices: [] });
  await checkOnlinePayInvoices();
  expect(dbBytes(financeFile)).toEqual(financeBefore);
  expect(dbBytes(onlinePayFile())).toEqual(invoiceBefore);
  expect(dbBytes(credentialsFile())).toEqual(credentialsBefore);
  expect(externalRequests).toBe(0);
});

it("accepts a complete initialized empty Finance ledger for linked settlement coverage", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-order-empty-finance-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  fixtureFetch();
  const reference = createOrderLinkedInvoiceWithoutFinance();
  withFinance(finance => finance.bindCardRoute({ reference: "ORDER-1", agent: "chief-of-staff", merchantReference: reference, amountCents: 100 }));
  secureDatabase(path.join(home, "manual-finance.db"));
  const financeBefore = dbBytes(path.join(home, "manual-finance.db"));
  await startRouteServer();

  const result = await getOnlinePay();
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({ evidenceStatus: "available", invoices: [{ settled: false }] });
  expect(dbBytes(path.join(home, "manual-finance.db"))).toEqual(financeBefore);
  expect(externalRequests).toBe(0);
});

it("holds a linked invoice when Finance has no matching card route", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-order-no-route-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  fixtureFetch();
  createOrderLinkedInvoiceWithoutFinance();
  withFinance(() => undefined);
  secureDatabase(path.join(home, "manual-finance.db"));
  const invoiceBefore = dbBytes(onlinePayFile());
  const financeBefore = dbBytes(path.join(home, "manual-finance.db"));
  await startRouteServer();

  expect((await getOnlinePay()).body).toMatchObject({ evidenceStatus: "incomplete", evidenceReason: "finance-source-unavailable", invoices: [] });
  await checkOnlinePayInvoices();
  expect(dbBytes(onlinePayFile())).toEqual(invoiceBefore);
  expect(dbBytes(path.join(home, "manual-finance.db"))).toEqual(financeBefore);
  expect(externalRequests).toBe(0);
});

it.each([
  { routeAgent: "other-owner", routeAmountCents: 100, mismatch: "agent" },
  { routeAgent: "chief-of-staff", routeAmountCents: 101, mismatch: "amount" },
])("holds a linked invoice when the Finance route has a mismatched $mismatch", async ({ routeAgent, routeAmountCents }) => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-order-route-mismatch-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  fixtureFetch();
  const reference = createOrderLinkedInvoiceWithoutFinance();
  withFinance(finance => finance.bindCardRoute({
    reference: "ORDER-1", agent: routeAgent, merchantReference: reference, amountCents: routeAmountCents,
  }));
  secureDatabase(path.join(home, "manual-finance.db"));
  const invoiceBefore = dbBytes(onlinePayFile());
  const financeBefore = dbBytes(path.join(home, "manual-finance.db"));
  await startRouteServer();

  expect((await getOnlinePay()).body).toMatchObject({ evidenceStatus: "incomplete", invoices: [] });
  await checkOnlinePayInvoices();
  expect(dbBytes(onlinePayFile())).toEqual(invoiceBefore);
  expect(dbBytes(path.join(home, "manual-finance.db"))).toEqual(financeBefore);
  expect(externalRequests).toBe(0);
});

it.each([
  { changedAgent: "other-owner", changedAmountCents: 100, mismatch: "agent" },
  { changedAgent: "chief-of-staff", changedAmountCents: 101, mismatch: "amount" },
])("holds linked reconciliation when Finance route $mismatch changes during lookup", async ({ changedAgent, changedAmountCents }) => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-order-route-race-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const reference = createOrderLinkedInvoiceWithoutFinance();
  const financeFile = path.join(home, "manual-finance.db");
  withFinance(finance => finance.bindCardRoute({
    reference: "ORDER-1", agent: "chief-of-staff", merchantReference: reference, amountCents: 100,
  }));
  secureDatabase(financeFile);
  const invoiceBefore = dbBytes(onlinePayFile());
  const credentialsBefore = dbBytes(credentialsFile());
  let providerFixtures = 0;
  let financeAfterRouteChange: Buffer | undefined;
  vi.stubGlobal("fetch", async () => {
    providerFixtures++;
    const finance = new Database(financeFile);
    try {
      finance.prepare("UPDATE bank_card_routes SET agent=?,amountCents=? WHERE reference=?")
        .run(changedAgent, changedAmountCents, "ORDER-1");
    } finally { finance.close(); }
    financeAfterRouteChange = dbBytes(financeFile);
    return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
  });

  await checkOnlinePayInvoices();

  expect(providerFixtures).toBe(1);
  expect(dbBytes(onlinePayFile())).toEqual(invoiceBefore);
  expect(dbBytes(credentialsFile())).toEqual(credentialsBefore);
  expect(dbBytes(financeFile)).toEqual(financeAfterRouteChange);
  expect(await onlinePay()).toMatchObject({ evidenceStatus: "incomplete", invoices: [] });
  await checkOnlinePayInvoices();
  expect(providerFixtures).toBe(1);
  expect(dbBytes(onlinePayFile())).toEqual(invoiceBefore);
  expect(dbBytes(financeFile)).toEqual(financeAfterRouteChange);
});

it("does not settle a stale captured invoice after its Finance route owner changes during lookup", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-stale-captured-settlement-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ONLINEPAY_LIVE", "1");
  const reference = createOrderLinkedInvoiceWithoutFinance();
  const financeFile = path.join(home, "manual-finance.db");
  withFinance(finance => finance.bindCardRoute({
    reference: "ORDER-1", agent: "chief-of-staff", merchantReference: reference, amountCents: 100,
  }));
  secureDatabase(financeFile);
  const credentials = new Database(credentialsFile());
  try {
    credentials.prepare(`INSERT INTO merchant_connections
      SELECT 'live',userId,apiKey,entityId,contractId,threeDsId FROM merchant_connections WHERE mode='test'`).run();
  } finally { credentials.close(); }
  const txId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const invoices = new Database(onlinePayFile());
  try {
    invoices.prepare(`UPDATE merchant_invoices SET mode='live',state='captured',transactionId=?,checkedAt=1,verifiedAt=?
      WHERE reference=?`).run(txId, Date.now(), reference);
  } finally { invoices.close(); }
  const invoiceBefore = dbBytes(onlinePayFile());
  const credentialsBefore = dbBytes(credentialsFile());
  let providerFixtures = 0;
  let financeAfterRouteChange: Buffer | undefined;
  vi.stubGlobal("fetch", async () => {
    providerFixtures++;
    const finance = new Database(financeFile);
    try { finance.prepare("UPDATE bank_card_routes SET agent='other-owner' WHERE reference='ORDER-1'").run(); }
    finally { finance.close(); }
    financeAfterRouteChange = dbBytes(financeFile);
    return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
  });

  await expect(onlinePay({
    action: "settle-batch", approved: true, batchId: "fixture-batch", statementId: "fixture-statement",
    amountAud: "1.00", date: "2026-01-01",
    csv: `reference,transactionId,grossAud,feeAud\n${reference},${txId},1.00,0.00`,
  })).rejects.toThrow();

  expect(providerFixtures).toBe(1);
  expect(dbBytes(onlinePayFile())).toEqual(invoiceBefore);
  expect(dbBytes(credentialsFile())).toEqual(credentialsBefore);
  expect(dbBytes(financeFile)).toEqual(financeAfterRouteChange);
  const finance = new Database(financeFile, { readonly: true, fileMustExist: true });
  try {
    expect(finance.prepare("SELECT COUNT(*) AS count FROM bank_receipts").get()).toEqual({ count: 0 });
    expect(finance.prepare("SELECT COUNT(*) AS count FROM bank_card_allocations").get()).toEqual({ count: 0 });
  } finally { finance.close(); }
});

it.each([
  { agent: "other-owner", amountCents: 100, mismatch: "agent" },
  { agent: "chief-of-staff", amountCents: 101, mismatch: "amount" },
])("rejects a Finance batch when its immediate route binding has a mismatched $mismatch", async ({ agent, amountCents }) => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-settlement-route-binding-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const reference = createOrderLinkedInvoiceWithoutFinance();
  withFinance(finance => finance.bindCardRoute({ reference: "ORDER-1", agent: "chief-of-staff", merchantReference: reference, amountCents: 100 }));
  secureDatabase(path.join(home, "manual-finance.db"));
  const financeBefore = dbBytes(path.join(home, "manual-finance.db"));

  expect(() => settleExistingFinanceCardBatch({
    batchId: "fixture-batch", statementId: "fixture-statement", amountCents: 100, receivedAt: Date.now(),
    rows: [{ reference: "ORDER-1", merchantReference: reference, transactionId: "fixture-transaction",
      grossCents: 100, feeCents: 0, verifiedAt: Date.now() }],
    routeBindings: [{ reference: "ORDER-1", merchantReference: reference, agent, amountCents }],
  })).toThrow("Finance card route changed before settlement.");

  expect(dbBytes(path.join(home, "manual-finance.db"))).toEqual(financeBefore);
  const finance = new Database(path.join(home, "manual-finance.db"), { readonly: true, fileMustExist: true });
  try {
    expect(finance.prepare("SELECT COUNT(*) AS count FROM bank_receipts").get()).toEqual({ count: 0 });
    expect(finance.prepare("SELECT COUNT(*) AS count FROM bank_card_allocations").get()).toEqual({ count: 0 });
  } finally { finance.close(); }
});

it("does not initialize a partial Finance ledger during settlement validation", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-partial-settlement-ledger-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const financeFile = path.join(home, "manual-finance.db");
  const finance = new Database(financeFile);
  try {
    finance.exec(`CREATE TABLE bank_receipts (reference TEXT PRIMARY KEY, agent TEXT, statementId TEXT,
      amountCents INTEGER, receivedAt INTEGER, confirmedAt INTEGER);
      CREATE TABLE bank_reversals (reference TEXT PRIMARY KEY, reason TEXT, reversedAt INTEGER);`);
  } finally { finance.close(); }
  secureDatabase(financeFile);
  const before = dbBytes(financeFile);

  expect(settleExistingFinanceCardBatch({
    batchId: "fixture-batch", statementId: "fixture-statement", amountCents: 100, receivedAt: Date.now(),
    rows: [{ reference: "ORDER-1", merchantReference: "AP-11111111-1111-4111-8111-111111111111",
      transactionId: "fixture-transaction", grossCents: 100, feeCents: 0, verifiedAt: Date.now() }],
    routeBindings: [{ reference: "ORDER-1", merchantReference: "AP-11111111-1111-4111-8111-111111111111",
      agent: "chief-of-staff", amountCents: 100 }],
  })).toBeUndefined();
  expect(dbBytes(financeFile)).toEqual(before);
});

it("continues an unrelated eligible invoice while holding a linked invoice without Finance", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-order-unrelated-finance-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  let providerFixtures = 0;
  vi.stubGlobal("fetch", async () => {
    providerFixtures++;
    return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
  });
  const linkedReference = createOrderLinkedInvoiceWithoutFinance();
  const unlinkedReference = "AP-22222222-2222-4222-8222-222222222222";
  const invoices = new Database(onlinePayFile());
  try {
    insertInvoice(invoices, {
      reference: unlinkedReference, mode: "test", entityId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      contractId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", threeDsId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    });
  } finally { invoices.close(); }
  const linkedBefore = dbBytes(onlinePayFile());

  const overview = await onlinePay();
  expect(overview).toMatchObject({ evidenceStatus: "incomplete", invoices: [{ reference: unlinkedReference, settled: false }] });

  await checkOnlinePayInvoices();

  const checked = new Database(onlinePayFile(), { readonly: true, fileMustExist: true });
  try {
    expect(checked.prepare("SELECT state FROM merchant_invoices WHERE reference=?").get(linkedReference)).toEqual({ state: "awaiting" });
    expect(checked.prepare("SELECT state FROM merchant_invoices WHERE reference=?").get(unlinkedReference)).toEqual({ state: "creating" });
  } finally { checked.close(); }
  expect(providerFixtures).toBe(1);
  expect(fs.existsSync(path.join(home, "manual-finance.db"))).toBe(false);
  expect(dbBytes(onlinePayFile()).equals(linkedBefore)).toBe(false);
});

it.each(["remove", "corrupt"] as const)("does not mutate a linked invoice when Finance is %s during the first lookup", async change => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), `mako-606-onlinepay-finance-race-${change}-`));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const reference = createOrderLinkedInvoiceWithoutFinance();
  const financeFile = path.join(home, "manual-finance.db");
  withFinance(finance => finance.bindCardRoute({ reference: "ORDER-1", agent: "chief-of-staff", merchantReference: reference, amountCents: 100 }));
  secureDatabase(financeFile);
  const invoiceBefore = dbBytes(onlinePayFile());
  const credentialsBefore = dbBytes(credentialsFile());
  let providerFixtures = 0;
  const nativeFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return nativeFetch(input, init);
    providerFixtures++;
    if (change === "remove") fs.rmSync(financeFile);
    else {
      fs.writeFileSync(financeFile, "corrupt during mocked lookup");
      secureDatabase(financeFile);
    }
    return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
  });

  await checkOnlinePayInvoices();

  expect(providerFixtures).toBe(1);
  expect(dbBytes(onlinePayFile())).toEqual(invoiceBefore);
  expect(dbBytes(credentialsFile())).toEqual(credentialsBefore);
  if (change === "remove") expect(fs.existsSync(financeFile)).toBe(false);
  else expect(dbBytes(financeFile).toString()).toBe("corrupt during mocked lookup");
  await startRouteServer();
  expect((await getOnlinePay()).body).toMatchObject({ evidenceStatus: "incomplete", invoices: [] });
  await stopRouteServer();
  await startRouteServer();
  expect((await getOnlinePay()).body).toMatchObject({ evidenceStatus: "incomplete", invoices: [] });
  await stopRouteServer();
  await checkOnlinePayInvoices();
  expect(providerFixtures).toBe(1);
  expect(dbBytes(onlinePayFile())).toEqual(invoiceBefore);
  expect(dbBytes(credentialsFile())).toEqual(credentialsBefore);
  if (change === "remove") expect(fs.existsSync(financeFile)).toBe(false);
  else expect(dbBytes(financeFile).toString()).toBe("corrupt during mocked lookup");
});

it("renders configured refund and fee details from an unchanged read-only Finance view", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-adjustment-view-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  fixtureFetch();
  const reference = "AP-11111111-1111-4111-8111-111111111111";
  withFinance(finance => {
    finance.bindCardRoute({ reference: "ORDER-1", agent: "chief-of-staff", merchantReference: reference, amountCents: 1000 });
    finance.settleCardBatch({ batchId: "batch-1", statementId: "BANK-1", amountCents: 900, receivedAt: Date.now(), rows: [{
      reference: "ORDER-1", merchantReference: reference, transactionId: "TX-1", grossCents: 1000, feeCents: 100, verifiedAt: Date.now(),
    }] });
    finance.recordCardAdjustment({ reference: "ORDER-1", statementId: "ADJ-1", refundCents: 100, feeCents: 25,
      receivedAt: Date.now(), evidence: "Fixture adjustment" });
  });
  secureDatabase(path.join(home, "manual-finance.db"));
  const invoices = new Database(onlinePayFile());
  try {
    invoiceSchema(invoices);
    invoices.prepare(`INSERT INTO merchant_invoices (
      reference,mode,entityId,contractId,threeDsId,description,amountCents,state,checkedAt,message,orderReference,orderId,createdAt,verifiedAt
    ) VALUES (?,?,?,?,?, ?,?,'captured',?,?,?, ?,?,?)`).run(reference, "test", "secret-entity", "secret-contract", "secret-3ds",
      "Fixture invoice", 1000, Date.now(), "Captured", "ORDER-1", "order-1", Date.now(), Date.now());
  } finally { invoices.close(); }
  secureDatabase(onlinePayFile());
  const onlinePayBefore = dbBytes(onlinePayFile());
  const financeBefore = dbBytes(path.join(home, "manual-finance.db"));

  const browser = await chromium.launch({ headless: true,
    executablePath: fs.existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined });
  try {
    await startDashboardServer();
    const page = await browser.newPage();
    await page.goto(`${origin}/finance?tab=checkout`);
    await page.getByRole("heading", { name: "Billing", exact: true }).waitFor();
    await page.getByText("Details", { exact: true }).click();
    const adjustment = page.getByText(/Bank debit ADJ-1/);
    await adjustment.waitFor();
    const rendered = await adjustment.textContent();
    expect(rendered).toContain("1.25");
    expect(rendered).not.toContain("undefined");
    expect(rendered).not.toContain("NaN");
    expect(dbBytes(onlinePayFile())).toEqual(onlinePayBefore);
    expect(dbBytes(path.join(home, "manual-finance.db"))).toEqual(financeBefore);
    expect(externalRequests).toBe(0);
  } finally {
    await browser.close();
    await stopRouteServer();
  }
});

it("keeps a missing invoice store incomplete when saved credentials remain", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-missing-with-credentials-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  fixtureFetch();
  const credentials = new Database(credentialsFile());
  try {
    credentials.exec(`CREATE TABLE merchant_connections (
      mode TEXT PRIMARY KEY, userId TEXT NOT NULL, apiKey TEXT NOT NULL,
      entityId TEXT NOT NULL, contractId TEXT NOT NULL, threeDsId TEXT NOT NULL
    )`);
    credentials.prepare("INSERT INTO merchant_connections VALUES ('test','dddddddd-dddd-4ddd-8ddd-dddddddddddd','secret-key','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','cccccccc-cccc-4ccc-8ccc-cccccccccccc')").run();
  } finally { credentials.close(); }
  secureDatabase(credentialsFile());
  const before = dbBytes(credentialsFile());

  await startRouteServer();
  const result = await getOnlinePay();
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({ evidenceStatus: "incomplete", connections: [{ mode: "test" }], invoices: [] });
  const serialized = JSON.stringify(result.body);
  for (const secret of ["dddddddd-dddd-4ddd-8ddd-dddddddddddd", "secret-key", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "cccccccc-cccc-4ccc-8ccc-cccccccccccc"]) expect(serialized).not.toContain(secret);
  expect(dbBytes(credentialsFile())).toEqual(before);
  await expect(checkOnlinePayInvoices()).resolves.toBeUndefined();
  const write = await postOnlinePay({ action: "save-business-identity", name: "Fixture Business", abn: "51824753556",
    contact: "fixture@example.net", gst: "not-registered", approved: true });
  expect(write.status).toBe(400);
  expect(write.body).toMatchObject({ error: "OnlinePay evidence is unavailable or incomplete." });
  expect(fs.existsSync(onlinePayFile())).toBe(false);
  expect(dbBytes(credentialsFile())).toEqual(before);
  expect(fs.existsSync(path.join(home, "manual-finance.db"))).toBe(false);
  expect(externalRequests).toBe(0);
});

it("keeps a missing invoice store incomplete when an empty credentials file remains", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-missing-empty-credentials-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  fixtureFetch();
  const credentials = new Database(credentialsFile());
  try {
    credentials.exec(`CREATE TABLE merchant_connections (
      mode TEXT PRIMARY KEY, userId TEXT NOT NULL, apiKey TEXT NOT NULL,
      entityId TEXT NOT NULL, contractId TEXT NOT NULL, threeDsId TEXT NOT NULL
    )`);
  } finally { credentials.close(); }
  secureDatabase(credentialsFile());
  const before = dbBytes(credentialsFile());

  await startRouteServer();
  const result = await getOnlinePay();
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({ evidenceStatus: "incomplete", evidenceReason: "saved-credentials", connections: [], invoices: [] });
  expect(await postOnlinePay({ action: "save-business-identity", name: "Fixture Business", abn: "51824753556",
    contact: "fixture@example.net", gst: "not-registered", approved: true })).toMatchObject({ status: 400 });
  expect(fs.existsSync(onlinePayFile())).toBe(false);
  expect(dbBytes(credentialsFile())).toEqual(before);
  expect(fs.existsSync(path.join(home, "manual-finance.db"))).toBe(false);
  expect(externalRequests).toBe(0);
});

it("holds malformed saved-credential shape without creating OnlinePay or Finance stores", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-malformed-credentials-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  fixtureFetch();
  const credentials = new Database(credentialsFile());
  try {
    credentials.exec(`CREATE TABLE merchant_connections (
      mode TEXT PRIMARY KEY, userId TEXT NOT NULL, apiKey TEXT NOT NULL,
      entityId TEXT NOT NULL, contractId TEXT NOT NULL, threeDsId TEXT NOT NULL, privateNote TEXT
    )`);
  } finally { credentials.close(); }
  secureDatabase(credentialsFile());
  const before = dbBytes(credentialsFile());

  await startRouteServer();
  const result = await getOnlinePay();
  expect(result.status).toBe(400);
  expect(result.body).toMatchObject({ error: "OnlinePay evidence is unavailable or incomplete." });
  await expect(checkOnlinePayInvoices()).rejects.toThrow("OnlinePay evidence is unavailable or incomplete.");
  expect((await postOnlinePay({ action: "save-business-identity", name: "Fixture Business", abn: "51824753556",
    contact: "fixture@example.net", gst: "not-registered", approved: true })).status).toBe(400);
  expect(fs.existsSync(onlinePayFile())).toBe(false);
  expect(fs.existsSync(path.join(home, "manual-finance.db"))).toBe(false);
  expect(dbBytes(credentialsFile())).toEqual(before);
  expect(externalRequests).toBe(0);
});

it("holds corrupt saved-credential bytes without creating a replacement database", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-corrupt-credentials-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  fixtureFetch();
  fs.writeFileSync(credentialsFile(), "not a sqlite database");
  secureDatabase(credentialsFile());
  const before = dbBytes(credentialsFile());

  await startRouteServer();
  expect((await getOnlinePay()).status).toBe(400);
  await expect(checkOnlinePayInvoices()).rejects.toThrow();
  expect((await postOnlinePay({ action: "save-business-identity", name: "Fixture Business", abn: "51824753556",
    contact: "fixture@example.net", gst: "not-registered", approved: true })).status).toBe(400);
  expect(fs.existsSync(onlinePayFile())).toBe(false);
  expect(dbBytes(credentialsFile())).toEqual(before);
  expect(fs.existsSync(path.join(home, "manual-finance.db"))).toBe(false);
  expect(externalRequests).toBe(0);
});

it("keeps orphan Finance card routes and adjustments incomplete without changing the ledger", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-orphan-finance-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  fixtureFetch();
  const reference = "AP-11111111-1111-4111-8111-111111111111";
  withFinance(finance => {
    finance.bindCardRoute({ reference: "ORDER-1", agent: "chief-of-staff", merchantReference: reference, amountCents: 1000 });
    finance.settleCardBatch({ batchId: "batch-1", statementId: "BANK-1", amountCents: 900, receivedAt: Date.now(), rows: [{
      reference: "ORDER-1", merchantReference: reference, transactionId: "TX-1", grossCents: 1000, feeCents: 100, verifiedAt: Date.now(),
    }] });
    finance.recordCardAdjustment({ reference: "ORDER-1", statementId: "ADJ-1", refundCents: 100, feeCents: 25,
      receivedAt: Date.now(), evidence: "Fixture adjustment" });
  });
  secureDatabase(path.join(home, "manual-finance.db"));
  const before = dbBytes(path.join(home, "manual-finance.db"));

  await startRouteServer();
  const result = await getOnlinePay();
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({
    evidenceStatus: "incomplete", evidenceReason: "finance-card-records", connections: [], invoices: [],
    adjustments: [{ reference: "ORDER-1", statementId: "ADJ-1", refundCents: 100, feeCents: 25, batchReference: null }],
  });
  expect(await postOnlinePay({ action: "save-business-identity", name: "Fixture Business", abn: "51824753556",
    contact: "fixture@example.net", gst: "not-registered", approved: true })).toMatchObject({ status: 400 });
  expect(fs.existsSync(onlinePayFile())).toBe(false);
  expect(fs.existsSync(credentialsFile())).toBe(false);
  expect(dbBytes(path.join(home, "manual-finance.db"))).toEqual(before);
  expect(externalRequests).toBe(0);
});

it("keeps first-use local setup available without a provider call", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-first-write-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  fixtureFetch();
  await startRouteServer();

  const result = await postOnlinePay({ action: "save-business-identity", name: "Fixture Business", abn: "51824753556",
    contact: "fixture@example.net", gst: "not-registered", approved: true });
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  expect(result.body).toMatchObject({ businessIdentity: { name: "Fixture Business", abn: "51824753556" } });
  expect(fs.existsSync(onlinePayFile())).toBe(true);
  expect(fs.existsSync(credentialsFile())).toBe(true);
  expect(externalRequests).toBe(0);
});

it("returns incomplete for a legacy store without migrating it or creating credentials", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-legacy-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  fixtureFetch();
  const db = new Database(onlinePayFile());
  try { invoiceSchema(db, false); } finally { db.close(); }
  secureDatabase(onlinePayFile());
  const before = dbBytes(onlinePayFile());

  await startRouteServer();
  const first = await getOnlinePay();
  expect(first.status, JSON.stringify(first.body)).toBe(400);
  expect(first.body).toMatchObject({ error: "OnlinePay evidence is unavailable or incomplete." });
  await expect(checkOnlinePayInvoices()).resolves.toBeUndefined();
  const write = await postOnlinePay({ action: "save-business-identity", name: "Fixture Business", abn: "51824753556",
    contact: "fixture@example.net", gst: "not-registered", approved: true });
  expect(write.status).toBe(400);
  expect(write.body).toMatchObject({ error: "OnlinePay evidence is unavailable or incomplete." });
  expect(dbBytes(onlinePayFile())).toEqual(before);
  expect(fs.existsSync(credentialsFile())).toBe(false);
  await stopRouteServer();

  await startRouteServer();
  expect(await getOnlinePay()).toEqual(first);
  expect(dbBytes(onlinePayFile())).toEqual(before);
  expect(fs.existsSync(credentialsFile())).toBe(false);
  expect(externalRequests).toBe(0);
});

it("fails closed on a future schema and keeps its error response free of account details", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-future-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  fixtureFetch();
  const db = new Database(onlinePayFile());
  try {
    invoiceSchema(db);
    db.pragma("user_version = 7");
    db.exec(`INSERT INTO merchant_invoices (
      reference,mode,entityId,contractId,threeDsId,description,amountCents,state,checkedAt,message
    ) VALUES ('AP-11111111-1111-4111-8111-111111111111','test','secret-entity','secret-contract',
      'secret-3ds','Fixture',100,'awaiting',1,'waiting')`);
  } finally { db.close(); }
  secureDatabase(onlinePayFile());
  const before = dbBytes(onlinePayFile());

  await startRouteServer();
  const result = await getOnlinePay();
  expect(result.status, JSON.stringify(result.body)).toBe(400);
  expect(result.body).toMatchObject({ error: "OnlinePay evidence is unavailable or incomplete." });
  expect(JSON.stringify(result.body)).not.toContain("secret-entity");
  expect(JSON.stringify(result.body)).not.toContain("secret-contract");
  expect(JSON.stringify(result.body)).not.toContain("secret-3ds");
  await expect(checkOnlinePayInvoices()).resolves.toBeUndefined();
  const write = await postOnlinePay({ action: "save-business-identity", name: "Fixture Business", abn: "51824753556",
    contact: "fixture@example.net", gst: "not-registered", approved: true });
  expect(write.status).toBe(400);
  expect(write.body).toMatchObject({ error: "OnlinePay evidence is unavailable or incomplete." });
  expect(dbBytes(onlinePayFile())).toEqual(before);
  expect(externalRequests).toBe(0);
});

it("holds a schema-version-zero store with an added column without exposing or migrating it", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-added-column-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  fixtureFetch();
  const db = new Database(onlinePayFile());
  try {
    invoiceSchema(db);
    db.exec("ALTER TABLE merchant_invoices ADD COLUMN privateNote TEXT");
    db.prepare(`INSERT INTO merchant_invoices (
      reference,mode,entityId,contractId,threeDsId,description,amountCents,state,checkedAt,message,privateNote
    ) VALUES ('AP-11111111-1111-4111-8111-111111111111','test','secret-entity','secret-contract',
      'secret-3ds','Fixture',100,'awaiting',1,'waiting','never expose this optional field')`).run();
  } finally { db.close(); }
  secureDatabase(onlinePayFile());
  const before = dbBytes(onlinePayFile());

  await startRouteServer();
  const result = await getOnlinePay();
  expect(result.status).toBe(400);
  expect(result.body).toMatchObject({ error: "OnlinePay evidence is unavailable or incomplete." });
  expect(JSON.stringify(result.body)).not.toContain("never expose this optional field");
  expect(dbBytes(onlinePayFile())).toEqual(before);
  expect(externalRequests).toBe(0);
});

it("reads a current saved store without exposing merchant identifiers or changing either database", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-valid-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  fixtureFetch();
  const db = new Database(onlinePayFile());
  try {
    invoiceSchema(db);
    db.prepare(`INSERT INTO merchant_invoices (
      reference,mode,entityId,contractId,threeDsId,description,amountCents,state,checkedAt,message
    ) VALUES ('AP-11111111-1111-4111-8111-111111111111','test','secret-entity','secret-contract',
      'secret-3ds','Fixture',100,'awaiting',1,'Waiting for payment.')`).run();
  } finally { db.close(); }
  secureDatabase(onlinePayFile());
  const credentials = new Database(credentialsFile());
  try {
    credentials.exec(`CREATE TABLE merchant_connections (
      mode TEXT PRIMARY KEY, userId TEXT NOT NULL, apiKey TEXT NOT NULL,
      entityId TEXT NOT NULL, contractId TEXT NOT NULL, threeDsId TEXT NOT NULL
    )`);
    credentials.prepare("INSERT INTO merchant_connections VALUES ('test','dddddddd-dddd-4ddd-8ddd-dddddddddddd','secret-api-key','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','cccccccc-cccc-4ccc-8ccc-cccccccccccc')").run();
  } finally { credentials.close(); }
  secureDatabase(credentialsFile());
  const invoiceBefore = dbBytes(onlinePayFile());
  const credentialsBefore = dbBytes(credentialsFile());

  await startRouteServer();
  const result = await getOnlinePay();
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({ connections: [{ mode: "test" }], invoices: [{ reference: "AP-11111111-1111-4111-8111-111111111111" }] });
  const serialized = JSON.stringify(result.body);
  for (const secret of ["dddddddd-dddd-4ddd-8ddd-dddddddddddd", "secret-api-key", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "cccccccc-cccc-4ccc-8ccc-cccccccccccc"]) {
    expect(serialized).not.toContain(secret);
  }
  expect(dbBytes(onlinePayFile())).toEqual(invoiceBefore);
  expect(dbBytes(credentialsFile())).toEqual(credentialsBefore);
  expect(fs.existsSync(path.join(home, "manual-finance.db"))).toBe(false);
  const savedIdentity = await postOnlinePay({ action: "save-business-identity", name: "Fixture Business", abn: "51824753556",
    contact: "fixture@example.net", gst: "not-registered", approved: true });
  expect(savedIdentity.status).toBe(200);
  expect(savedIdentity.body).toMatchObject({ evidenceStatus: "available", connections: [{ mode: "test" }] });
  const mutationResponse = JSON.stringify(savedIdentity.body);
  for (const secret of ["dddddddd-dddd-4ddd-8ddd-dddddddddddd", "secret-api-key", "secret-entity", "secret-contract", "secret-3ds",
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "cccccccc-cccc-4ccc-8ccc-cccccccccccc"]) {
    expect(mutationResponse).not.toContain(secret);
  }
  expect(dbBytes(onlinePayFile())).toEqual(invoiceBefore);
  expect(dbBytes(credentialsFile())).toEqual(credentialsBefore);
  expect(externalRequests).toBe(0);
});

it("does not create a credentials database when the poller has no saved connection", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-poller-no-credentials-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  fixtureFetch();
  const db = new Database(onlinePayFile());
  try {
    invoiceSchema(db);
    db.prepare(`INSERT INTO merchant_invoices (
      reference,mode,entityId,contractId,threeDsId,description,amountCents,state,checkedAt,message
    ) VALUES ('AP-11111111-1111-4111-8111-111111111111','test','secret-entity','secret-contract',
      'secret-3ds','Fixture',100,'awaiting',1,'Waiting for payment.')`).run();
  } finally { db.close(); }
  secureDatabase(onlinePayFile());
  const before = dbBytes(onlinePayFile());

  await expect(checkOnlinePayInvoices()).resolves.toBeUndefined();
  expect(dbBytes(onlinePayFile())).toEqual(before);
  expect(fs.existsSync(credentialsFile())).toBe(false);
  expect(externalRequests).toBe(0);
});

it("only reconciles a due invoice with the exact saved mode and merchant binding", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-poller-binding-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  let providerRequests = 0;
  const matchedReference = "AP-11111111-1111-4111-8111-111111111111";
  const wrongMerchantReference = "AP-22222222-2222-4222-8222-222222222222";
  const wrongModeReference = "AP-33333333-3333-4333-8333-333333333333";
  const entityId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const contractId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const threeDsId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const userId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const nativeFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return nativeFetch(input, init);
    providerRequests++;
    expect(url.searchParams.get("search")).toContain(matchedReference);
    return Response.json([]);
  });
  const credentials = new Database(credentialsFile());
  try {
    credentials.exec(`CREATE TABLE merchant_connections (
      mode TEXT PRIMARY KEY, userId TEXT NOT NULL, apiKey TEXT NOT NULL,
      entityId TEXT NOT NULL, contractId TEXT NOT NULL, threeDsId TEXT NOT NULL
    )`);
    credentials.prepare("INSERT INTO merchant_connections VALUES ('test',?,'fixture-key',?,?,?)").run(userId, entityId, contractId, threeDsId);
  } finally { credentials.close(); }
  secureDatabase(credentialsFile());
  const db = new Database(onlinePayFile());
  try {
    invoiceSchema(db);
    insertInvoice(db, { reference: matchedReference, mode: "test", entityId, contractId, threeDsId });
    insertInvoice(db, { reference: wrongMerchantReference, mode: "test", entityId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", contractId, threeDsId });
    insertInvoice(db, { reference: wrongModeReference, mode: "live", entityId, contractId, threeDsId });
  } finally { db.close(); }
  secureDatabase(onlinePayFile());
  const credentialsBefore = dbBytes(credentialsFile());

  await checkOnlinePayInvoices();

  const verified = new Database(onlinePayFile(), { readonly: true, fileMustExist: true });
  try {
    const rows = verified.prepare<[], { reference: string; state: string; checkedAt: number }>(
      "SELECT reference,state,checkedAt FROM merchant_invoices ORDER BY reference").all();
    expect(rows.find(row => row.reference === matchedReference)?.state).toBe("creating");
    expect(rows.find(row => row.reference === wrongMerchantReference)).toMatchObject({ state: "awaiting", checkedAt: 1 });
    expect(rows.find(row => row.reference === wrongModeReference)).toMatchObject({ state: "awaiting", checkedAt: 1 });
  } finally { verified.close(); }
  expect(providerRequests).toBe(1);
  expect(dbBytes(credentialsFile())).toEqual(credentialsBefore);
  expect(fs.existsSync(path.join(home, "manual-finance.db"))).toBe(false);
});

it("revalidates after a busy lock and source removal without recreating credentials or reconciling", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-poller-revoke-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  let providerRequests = 0;
  vi.stubGlobal("fetch", async () => { providerRequests++; throw new Error("Unexpected provider fixture call."); });
  const reference = "AP-11111111-1111-4111-8111-111111111111";
  const entityId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const contractId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const threeDsId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const credentials = new Database(credentialsFile());
  try {
    credentials.exec(`CREATE TABLE merchant_connections (
      mode TEXT PRIMARY KEY, userId TEXT NOT NULL, apiKey TEXT NOT NULL,
      entityId TEXT NOT NULL, contractId TEXT NOT NULL, threeDsId TEXT NOT NULL
    )`);
    credentials.prepare("INSERT INTO merchant_connections VALUES ('test','dddddddd-dddd-4ddd-8ddd-dddddddddddd','fixture-key',?,?,?)")
      .run(entityId, contractId, threeDsId);
  } finally { credentials.close(); }
  secureDatabase(credentialsFile());
  const db = new Database(onlinePayFile());
  try { invoiceSchema(db); insertInvoice(db, { reference, mode: "test", entityId, contractId, threeDsId }); }
  finally { db.close(); }
  secureDatabase(onlinePayFile());
  const before = dbBytes(onlinePayFile());

  const result = await withFleetLock(fleetDirectory(), "onlinepay", async () => {
    await checkOnlinePayInvoices();
    fs.rmSync(credentialsFile());
    return "lock-held";
  });
  expect(result).toBe("lock-held");
  await checkOnlinePayInvoices();
  expect(dbBytes(onlinePayFile())).toEqual(before);
  expect(fs.existsSync(credentialsFile())).toBe(false);
  expect(providerRequests).toBe(0);
});

it.each(["busy", "abort", "ignore", "undo"] as const)("requires a persisted Finance mark before settling a prior capture (%s)", async failure => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-onlinepay-failed-mark-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ONLINEPAY_LIVE", "1");
  const reference = createOrderLinkedInvoiceWithoutFinance();
  const financeFile = path.join(home, "manual-finance.db");
  withFinance(finance => finance.bindCardRoute({
    reference: "ORDER-1", agent: "chief-of-staff", merchantReference: reference, amountCents: 100,
  }));
  secureDatabase(financeFile);
  const credentials = new Database(credentialsFile());
  try {
    credentials.prepare(`INSERT INTO merchant_connections
      SELECT 'live',userId,apiKey,entityId,contractId,threeDsId FROM merchant_connections WHERE mode='test'`).run();
  } finally { credentials.close(); }
  const txId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const invoices = new Database(onlinePayFile());
  try {
    invoices.prepare(`UPDATE merchant_invoices SET mode='live',state='captured',transactionId=?,checkedAt=1,verifiedAt=?
      WHERE reference=?`).run(txId, Date.now(), reference);
  } finally { invoices.close(); }
  const invoiceBefore = dbBytes(onlinePayFile());
  const credentialsBefore = dbBytes(credentialsFile());
  let providerFixtures = 0;

  const ledger = new Database(financeFile, { fileMustExist: true });
  try {
    withFinance(finance => finance.settleCardBatch({
      batchId: "original", statementId: "original-statement", amountCents: 100, receivedAt: Date.now(),
      rows: [{ reference: "ORDER-1", merchantReference: reference, transactionId: txId, grossCents: 100,
        feeCents: 0, verifiedAt: Date.now() }],
    }));
    if (failure === "busy") ledger.exec("BEGIN IMMEDIATE");
    else if (failure === "undo") ledger.exec(`CREATE TRIGGER undo_mark AFTER UPDATE ON bank_card_allocations
      WHEN NEW.active=0 BEGIN UPDATE bank_card_allocations SET active=1 WHERE reference=NEW.reference; END`);
    else ledger.exec(`CREATE TRIGGER stop_mark BEFORE UPDATE ON bank_card_allocations
      BEGIN SELECT RAISE(${failure === "abort" ? "ABORT,'fixture'" : "IGNORE"}); END`);
    const before = dbBytes(financeFile);
    vi.stubGlobal("fetch", async () => {
      providerFixtures++;
      return Response.json([]);
    });
    await expect(onlinePay({
      action: "settle-batch", approved: true, batchId: "fixture-batch", statementId: "fixture-statement",
      amountAud: "1.00", date: "2026-01-01",
      csv: `reference,transactionId,grossAud,feeAud\n${reference},${txId},1.00,0.00`,
    })).rejects.toThrow("Settlement row does not match");
    expect(providerFixtures).toBe(1);
    expect(dbBytes(credentialsFile())).toEqual(credentialsBefore);
    expect(dbBytes(financeFile).equals(before)).toBe(true);
    expect(await onlinePay()).toMatchObject({ invoices: [{ reference, state: "review", settled: false }] });
    expect(dbBytes(onlinePayFile()).equals(invoiceBefore)).toBe(false);
  } finally { ledger.close(); }
});

it.each(["paused", "revoked"] as const)("stops an in-flight poll when the source is %s", async reason => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-authority-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const reference = createOrderLinkedInvoiceWithoutFinance();
  withFinance(finance => finance.bindCardRoute({ reference: "ORDER-1", agent: "chief-of-staff", merchantReference: reference, amountCents: 100 }));
  const before = dbBytes(onlinePayFile());
  const ledger = dbBytes(path.join(home, "manual-finance.db"));
  let calls = 0;
  vi.stubGlobal("fetch", async () => {
    calls++;
    if (reason === "paused") fs.writeFileSync(path.join(home, "automation.paused"), "");
    else fs.rmSync(credentialsFile());
    return Response.json([]);
  });
  await checkOnlinePayInvoices();
  await checkOnlinePayInvoices();
  expect(calls).toBe(1);
  expect(dbBytes(onlinePayFile()).equals(before)).toBe(true);
  expect(dbBytes(path.join(home, "manual-finance.db")).equals(ledger)).toBe(true);
});

it("rolls back a batch when the saved allocation differs from the verified sale", () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-incomplete-write-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const route = { reference: "ORDER-1", agent: "chief-of-staff", merchantReference: "fixture", amountCents: 100 };
  withFinance(finance => finance.bindCardRoute(route));
  const file = path.join(home, "manual-finance.db");
  const db = new Database(file, { fileMustExist: true });
  try {
    db.exec(`CREATE TRIGGER incomplete AFTER INSERT ON bank_card_allocations BEGIN
      UPDATE bank_card_allocations SET transactionId='different' WHERE reference=NEW.reference; END`);
    const before = dbBytes(file);
    expect(() => settleExistingFinanceCardBatch({
      batchId: "batch", statementId: "deposit", amountCents: 100, receivedAt: Date.now(), routeBindings: [route],
      rows: [{ reference: route.reference, merchantReference: route.merchantReference, transactionId: "expected",
        grossCents: 100, feeCents: 0, verifiedAt: Date.now() }],
    })).toThrow(/persist/);
    expect(dbBytes(file).equals(before)).toBe(true);
  } finally { db.close(); }
});

it("retains a healthy linked invoice when a different route has the wrong owner", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-606-independent-routes-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const reference = createOrderLinkedInvoiceWithoutFinance();
  const healthy = "AP-22222222-2222-4222-8222-222222222222";
  const db = new Database(onlinePayFile(), { fileMustExist: true });
  try {
    db.prepare(`INSERT INTO merchant_invoices (reference,mode,entityId,contractId,threeDsId,description,
      amountCents,state,checkedAt,message,orderReference,orderId)
      SELECT ?,mode,entityId,contractId,threeDsId,description,amountCents,state,checkedAt,message,'ORDER-2','order-2'
      FROM merchant_invoices WHERE reference=?`).run(healthy, reference);
  } finally { db.close(); }
  withFinance(finance => {
    finance.bindCardRoute({ reference: "ORDER-1", agent: "other-owner", merchantReference: reference, amountCents: 100 });
    finance.bindCardRoute({ reference: "ORDER-2", agent: "chief-of-staff", merchantReference: healthy, amountCents: 100 });
  });
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => { calls.push(url); return Response.json([]); });
  expect(await onlinePay()).toMatchObject({ evidenceStatus: "incomplete", invoices: [{ reference: healthy }] });
  await checkOnlinePayInvoices();
  expect(calls).toHaveLength(1);
  expect(calls[0]).toContain(healthy);
});
