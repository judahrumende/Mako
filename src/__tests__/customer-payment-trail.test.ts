import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { chromium, webkit } from "playwright";
import { createDashboardServer } from "../dashboard/server.js";
import { readFinanceDatabase, withFinance, withFinanceDatabase } from "../manual-finance.js";
import { merchantVerificationMaxAge } from "../payment-evidence.js";
import { recordVerifiedCustomerPayment, type VerifiedCustomerObservation } from "../commerce/customer-payment-ledger.js";
import { readSales, withSales } from "../sales-store.js";
import { customerPaymentTrail, customerPaymentTrailDetail } from "../commerce/customer-payment-trail.js";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const originalFetch = globalThis.fetch;
const homes: string[] = [];
const servers: ReturnType<typeof createDashboardServer>[] = [];

function disposableHome(prefix = "customer-payment-trail-") {
  const home = mkdtempSync(join(tmpdir(), prefix));
  homes.push(home);
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  return home;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  })));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function observation(change: Partial<VerifiedCustomerObservation> = {}, identity: {
  reference?: string; paymentId?: string; business?: string; amountCents?: number;
} = {}): VerifiedCustomerObservation {
  const amountCents = identity.amountCents ?? 42_000;
  const terms = {
    reference: identity.reference ?? "SYNTH-ORDER-594-PRIVATE",
    business: identity.business ?? "Fixture Business",
    cohort: "finance-fixture",
    sellerAbn: "51824753556",
    currency: "AUD",
    amountCents,
  } as const;
  const base: VerifiedCustomerObservation = {
    terms,
    source: { ...terms },
    paymentId: identity.paymentId ?? "pi_sensitive_fixture_594",
    eventId: "evt_capture_private_594",
    revision: 1,
    paidAt: Date.UTC(2026, 11, 20, 1),
    eventAt: Date.UTC(2026, 11, 20, 1),
    mode: "live",
    independent: true,
    state: "settled",
    capturedCents: amountCents,
    refundedCents: 0,
    reversedCents: 0,
    feeCents: 1_200,
    settlement: { id: "balance-sensitive-594", amountCents: amountCents - 1_200, effectiveAt: Date.UTC(2026, 11, 22, 1) },
  };
  return { ...base, ...change, terms: change.terms ?? terms, source: change.source ?? { ...terms } };
}

async function startServer() {
  const server = createDashboardServer();
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a local TCP address");
  return `http://127.0.0.1:${address.port}`;
}

async function stopServer() {
  const server = servers.pop();
  if (!server) return;
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

async function getTrail(origin: string, id: string) {
  const response = await originalFetch(`${origin}/api/customer-payment-trail?id=${encodeURIComponent(id)}`);
  return { status: response.status, body: await response.json() as { trail?: unknown } };
}

it("projects a redacted, read-only customer payment trail from Finance", async () => {
  const home = disposableHome();
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");

  const reference = "SYNTH-ORDER-594-PRIVATE";
  const paymentId = "pi_sensitive_fixture_594";
  const capture = observation();
  const refund = observation({
    eventId: "evt_refund_private_594",
    revision: 2,
    eventAt: Date.UTC(2026, 11, 22, 3),
    state: "refunded",
    refundedCents: 4_000,
  });
  const observedAt = new Map([[refund.eventId, Date.UTC(2026, 11, 23, 1)], [capture.eventId, Date.UTC(2026, 11, 23, 2)]]);
  let currentEventId = "";
  const clock = vi.spyOn(Date, "now").mockImplementation(() => observedAt.get(currentEventId) ?? Date.UTC(2026, 11, 21, 3));
  async function record(event: VerifiedCustomerObservation) {
    currentEventId = event.eventId;
    clock.mockReturnValue(observedAt.get(event.eventId)!);
    return recordVerifiedCustomerPayment({ provider: "fixture-pay", verify: async () => event }, reference);
  }
  // Revision two arrives first. The projection must still rebuild source history in revision order.
  expect(await record(refund)).toBe("recorded");
  expect(await record(capture)).toBe("recorded");
  expect(await record(capture)).toBe("duplicate");
  expect((await import("../commerce/customer-payment-ledger.js")).readCustomerPaymentLedger().payments[0]?.history.map(event => event.state))
    .toEqual(["settled", "refunded"]);

  clock.mockRestore();
  const paidAt = Date.UTC(2026, 11, 20, 1);
  const settlementAt = Date.UTC(2026, 11, 22, 2);
  const bankRefundAt = Date.UTC(2026, 11, 23, 3);
  withFinance(finance => {
    finance.bindCardRoute({ reference, agent: "chief-of-staff", merchantReference: "merchant-sensitive-594", amountCents: 42_000 });
    finance.settleCardBatch({
      batchId: "batch-sensitive-594",
      statementId: "bank-statement-sensitive-594",
      amountCents: 40_800,
      receivedAt: settlementAt,
      rows: [{ reference, merchantReference: "merchant-sensitive-594", transactionId: paymentId,
        grossCents: 42_000, feeCents: 1_200, verifiedAt: Date.now() }],
    });
    finance.recordCardAdjustment({ reference, statementId: "bank-refund-sensitive-594", refundCents: 4_000,
      feeCents: 0, receivedAt: bankRefundAt, evidence: "Fixture bank refund" });
  });

  const origin = await startServer();
  const request = (url: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    import("node:http").then(({ get }) => {
      const req = get(url, response => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", chunk => { body += chunk; });
        response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
      });
      req.on("error", reject);
    }).catch(reject);
  });

  let externalCalls = 0;
  vi.stubGlobal("fetch", (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== origin) {
      externalCalls++;
      throw new Error(`Unexpected non-dashboard request to ${url.origin}`);
    }
    return originalFetch(input, init);
  });

  const before = {
    bytes: { sales: readFileSync(join(home, "sales.db")), finance: readFileSync(join(home, "manual-finance.db")) },
    events: readSales(db => db.prepare("SELECT eventKey, revision, observedAt, payload FROM customer_adapter_events ORDER BY eventKey").all()),
    finance: readFinanceDatabase(db => ({
      receipts: db.prepare("SELECT * FROM bank_receipts ORDER BY reference").all(),
      adjustments: db.prepare("SELECT * FROM bank_card_adjustments ORDER BY statementId").all(),
    })),
  };
  const listResponse = await request(`${origin}/api/customer-payment-trail`);
  expect(listResponse.status).toBe(200);
  const list = JSON.parse(listResponse.body) as { payments: Array<{ id: string; reference: string; netCents: number }> };
  expect(list.payments).toHaveLength(1);
  expect(list.payments[0]).toMatchObject({ netCents: 38_000 });
  expect(list.payments[0]?.id).not.toContain(reference);
  const detailResponse = await request(`${origin}/api/customer-payment-trail?id=${encodeURIComponent(list.payments[0]!.id)}`);
  expect(detailResponse.status).toBe(200);
  const detail = JSON.parse(detailResponse.body) as { trail: {
    business: string; currency: string; customerNetCents: number; bankNetCents: number; feeCents: number;
    ownerPayoutStatus: string; ownerPayoutLabel: string; records: Array<{ kind: string; amountCents: number; reference: string; business: string;
      currency: string; effectiveAt: number | null; observedAt: number | null; status: string }>;
  } };
  expect(detail.trail).toMatchObject({ business: "Fixture Business", currency: "AUD", customerNetCents: 38_000,
    bankNetCents: 36_800, feeCents: 1_200, ownerPayoutStatus: "not-established" });
  expect(detail.trail.records.map(({ kind, amountCents }) => [kind, amountCents])).toEqual([
    ["capture", 42_000], ["provider-fee", -1_200], ["provider-settlement", 40_800], ["bank-receipt", 40_800],
    ["customer-refund", -4_000], ["bank-refund", -4_000],
  ]);
  expect(detail.trail.records.every(record => record.business === "Fixture Business" && record.currency === "AUD" &&
    Number.isSafeInteger(record.effectiveAt) && Number.isSafeInteger(record.observedAt) && record.status.length > 0)).toBe(true);
  const serialized = JSON.stringify(detail);
  for (const privateValue of [reference, paymentId, capture.eventId, refund.eventId,
    "bank-statement-sensitive-594", "bank-refund-sensitive-594", "merchant-sensitive-594"]) {
    expect(serialized).not.toContain(privateValue);
  }
  expect(serialized).toMatch(/Owner payout/);

  const browserEngine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
  const browser = await browserEngine.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 900 } });
    let outsideRequests = 0;
    await page.route("**/*", route => {
      if (new URL(route.request().url()).origin !== origin) {
        outsideRequests++;
        return route.abort();
      }
      return route.continue();
    });
    await page.goto(`${origin}/finance?tab=overview`);
    await page.getByRole("heading", { name: "Customer payment evidence", exact: true })
      .waitFor({ state: "visible", timeout: 1500 });
    const summary = page.locator(".ws-customer-payment-summary").first();
    await summary.waitFor({ state: "visible" });
    await summary.focus();
    expect(await summary.evaluate(element => document.activeElement === element)).toBe(true);
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "Matching bank receipt", exact: true }).waitFor({ state: "visible" });
    const rendered = await page.locator("body").innerText();
    for (const expected of ["A$420.00", "A$12.00", "A$408.00", "A$380.00", "A$368.00",
      "Customer capture", "Provider fee", "Provider settlement", "Customer refund", "Bank refund",
      "Owner payout is not established by customer payment evidence."]) {
      expect(rendered).toContain(expected);
    }
    for (const privateValue of [reference, paymentId, capture.eventId, refund.eventId,
      "bank-statement-sensitive-594", "bank-refund-sensitive-594", "merchant-sensitive-594"]) {
      expect(rendered).not.toContain(privateValue);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(page.url()).toContain("/finance?tab=overview");
    expect(outsideRequests).toBe(0);
  } finally {
    await browser.close();
  }
  await stopServer();
  const restartedOrigin = await startServer();
  const afterRestart = await getTrail(restartedOrigin, list.payments[0]!.id);
  expect(afterRestart.status).toBe(200);
  expect(afterRestart.body.trail).toEqual(detail.trail);
  expect(externalCalls).toBe(0);
  expect({
    bytes: { sales: readFileSync(join(home, "sales.db")), finance: readFileSync(join(home, "manual-finance.db")) },
    events: readSales(db => db.prepare("SELECT eventKey, revision, observedAt, payload FROM customer_adapter_events ORDER BY eventKey").all()),
    finance: readFinanceDatabase(db => ({
      receipts: db.prepare("SELECT * FROM bank_receipts ORDER BY reference").all(),
      adjustments: db.prepare("SELECT * FROM bank_card_adjustments ORDER BY statementId").all(),
    })),
  }).toEqual(before);
  expect(paidAt).toBeLessThan(settlementAt);
});

it("projects one customer reversal when checkout reconciliation stores the same reversed Stripe state twice", () => {
  disposableHome("customer-payment-reversal-trail-");
  const reference = "SYNTH-ORDER-594-REPEATED-REVERSAL";
  const paymentId = "pi_repeated_reversal_fixture";
  const acceptedAt = Date.UTC(2026, 11, 20, 1);
  const amountCents = 42_000;
  const binding = { reference, business: "Reversal Fixture", experimentId: 594,
    seller: { abn: "51824753556" }, amountCents, currency: "AUD", acceptedAt };
  const bindingJson = JSON.stringify(binding);
  const bindingHash = createHash("sha256").update(bindingJson).digest("hex");
  const evidence = JSON.stringify({ paymentId, balanceId: "bal_repeated_reversal_fixture", payment: {
    paidAt: acceptedAt, refundedCents: 1_000, feeCents: 1_200, settlementAvailable: true,
    settlementCents: 39_800, settledAt: acceptedAt + 86_400_000,
  } });
  withSales(db => db.exec(`CREATE TABLE customer_checkouts(
    reference TEXT PRIMARY KEY,binding TEXT NOT NULL,bindingHash TEXT NOT NULL,provider TEXT NOT NULL,
    mode TEXT NOT NULL,sellerAccount TEXT NOT NULL,state TEXT NOT NULL,paymentId TEXT);
    CREATE TABLE customer_checkout_observations(
      id INTEGER PRIMARY KEY,reference TEXT NOT NULL,at INTEGER NOT NULL,state TEXT NOT NULL,evidence TEXT NOT NULL);`));
  withSales(db => {
    db.prepare("INSERT INTO customer_checkouts VALUES(?,?,?,?,?,?,?,?)")
      .run(reference, bindingJson, bindingHash, "stripe", "live", "acct_fixture", "reversed", paymentId);
    db.prepare("INSERT INTO customer_checkout_observations(reference,at,state,evidence) VALUES(?,?,?,?)")
      .run(reference, acceptedAt + 2 * 86_400_000, "reversed", evidence);
    db.prepare("INSERT INTO customer_checkout_observations(reference,at,state,evidence) VALUES(?,?,?,?)")
      .run(reference, acceptedAt + 3 * 86_400_000, "reversed", evidence);
    db.prepare("INSERT INTO customer_checkout_observations(reference,at,state,evidence) VALUES(?,?,?,?)")
      .run(reference, acceptedAt + 4 * 86_400_000, "settled", evidence);
  });

  const summary = customerPaymentTrail(acceptedAt + 5 * 86_400_000).payments[0]!;
  const detail = customerPaymentTrailDetail(summary.id, acceptedAt + 5 * 86_400_000)!;
  expect(detail.records.filter(record => record.kind.startsWith("customer-reversal")).map(record => [record.kind, record.amountCents]))
    .toEqual([["customer-reversal", -41_000], ["customer-reversal-correction", 41_000]]);
});

it("counts each checkout reversal cycle once across repeated reverse and correct observations", () => {
  disposableHome("customer-payment-checkout-cycles-");
  const reference = "SYNTH-ORDER-594-CHECKOUT-CYCLES";
  const paymentId = "pi_checkout_cycles_594";
  const acceptedAt = Date.UTC(2026, 11, 20, 1);
  const day = 86_400_000;
  const amountCents = 42_000;
  const binding = { reference, business: "Checkout Cycle Fixture", experimentId: 594,
    seller: { abn: "51824753556" }, amountCents, currency: "AUD", acceptedAt };
  const bindingJson = JSON.stringify(binding);
  const bindingHash = createHash("sha256").update(bindingJson).digest("hex");
  const evidence = (refundedCents: number) => JSON.stringify({ paymentId, balanceId: "bal_checkout_cycles_594", payment: {
    paidAt: acceptedAt, refundedCents, feeCents: 1_200, settlementAvailable: true,
    settlementCents: 40_800, settledAt: acceptedAt + day,
  } });
  withSales(db => db.exec(`CREATE TABLE customer_checkouts(
    reference TEXT PRIMARY KEY,binding TEXT NOT NULL,bindingHash TEXT NOT NULL,provider TEXT NOT NULL,
    mode TEXT NOT NULL,sellerAccount TEXT NOT NULL,state TEXT NOT NULL,paymentId TEXT);
    CREATE TABLE customer_checkout_observations(
      id INTEGER PRIMARY KEY,reference TEXT NOT NULL,at INTEGER NOT NULL,state TEXT NOT NULL,evidence TEXT NOT NULL);`));
  const observations: Array<[number, string]> = [
    [2, "reversed"], [3, "reversed"], [4, "settled"], [5, "reversed"], [6, "settled"],
  ];
  withSales(db => {
    db.prepare("INSERT INTO customer_checkouts VALUES(?,?,?,?,?,?,?,?)")
      .run(reference, bindingJson, bindingHash, "stripe", "live", "acct_fixture", "settled", paymentId);
    for (const [dayOffset, state] of observations) {
      db.prepare("INSERT INTO customer_checkout_observations(reference,at,state,evidence) VALUES(?,?,?,?)")
        .run(reference, acceptedAt + dayOffset * day, state, evidence(0));
    }
  });
  const now = acceptedAt + 10 * day;
  const detail = customerPaymentTrailDetail(customerPaymentTrail(now).payments[0]!.id, now)!;
  expect(detail.records.filter(record => record.kind.startsWith("customer-reversal")).map(record => [record.kind, record.amountCents]))
    .toEqual([
      ["customer-reversal", -42_000], ["customer-reversal-correction", 42_000],
      ["customer-reversal", -42_000], ["customer-reversal-correction", 42_000],
    ]);
});

it("allocates batched bank receipts per active payment and keeps pending settlements out of bank totals", async () => {
  const home = disposableHome("customer-payment-batch-trail-");
  const now = Date.UTC(2026, 11, 31, 1);
  vi.spyOn(Date, "now").mockReturnValue(now);

  const payments = [
    observation({ eventId: "evt_batch_one", settlement: { id: "balance-batch-one", amountCents: 40_800, effectiveAt: now - 20_000 } },
      { reference: "SYNTH-ORDER-594-BATCH-ONE", paymentId: "pi_batch_one", business: "Batch Business", amountCents: 42_000 }),
    observation({ eventId: "evt_batch_two", feeCents: 500,
      settlement: { id: "balance-batch-two", amountCents: 29_500, effectiveAt: now - 20_000 } },
      { reference: "SYNTH-ORDER-594-BATCH-TWO", paymentId: "pi_batch_two", business: "Batch Business", amountCents: 30_000 }),
    observation({ eventId: "evt_batch_inactive", feeCents: 500,
      settlement: { id: "balance-batch-inactive", amountCents: 9_500, effectiveAt: now - 20_000 } },
      { reference: "SYNTH-ORDER-594-BATCH-INACTIVE", paymentId: "pi_batch_inactive", business: "Batch Business", amountCents: 10_000 }),
    observation({ eventId: "evt_batch_stale", feeCents: 300,
      settlement: { id: "balance-batch-stale", amountCents: 11_700, effectiveAt: now - 20_000 } },
      { reference: "SYNTH-ORDER-594-BATCH-STALE", paymentId: "pi_batch_stale", business: "Batch Business", amountCents: 12_000 }),
    observation({ eventId: "evt_pending_settlement", state: "held", feeCents: 600,
      settlement: { id: "balance-pending", amountCents: 14_400, effectiveAt: now - 20_000 } },
      { reference: "SYNTH-ORDER-594-PENDING", paymentId: "pi_pending", business: "Pending Business", amountCents: 15_000 }),
  ];
  for (const payment of payments) {
    await recordVerifiedCustomerPayment({ provider: "fixture-pay", verify: async () => payment }, payment.terms.reference);
  }

  const receivedAt = now - 10_000;
  const bind = (index: number, amountCents: number) => ({ reference: payments[index]!.terms.reference,
    agent: "chief-of-staff", merchantReference: `merchant-batch-${index}`, amountCents });
  const allocation = (index: number, grossCents: number, feeCents: number) => ({
    reference: payments[index]!.terms.reference, merchantReference: `merchant-batch-${index}`,
    transactionId: payments[index]!.paymentId, grossCents, feeCents, verifiedAt: now,
  });
  withFinance(finance => {
    finance.bindCardRoute(bind(0, 42_000));
    finance.bindCardRoute(bind(1, 30_000));
    finance.bindCardRoute(bind(2, 10_000));
    finance.bindCardRoute(bind(3, 12_000));
    finance.settleCardBatch({ batchId: "shared-batch-594", statementId: "bank-statement-shared-594",
      amountCents: 70_300, receivedAt, rows: [allocation(0, 42_000, 1_200), allocation(1, 30_000, 500)] });
    finance.settleCardBatch({ batchId: "inactive-batch-594", statementId: "bank-statement-inactive-594",
      amountCents: 9_500, receivedAt, rows: [allocation(2, 10_000, 500)] });
    finance.settleCardBatch({ batchId: "stale-batch-594", statementId: "bank-statement-stale-594",
      amountCents: 11_700, receivedAt, rows: [allocation(3, 12_000, 300)] });
    finance.markCardPayment("merchant-batch-2", false);
  });
  withFinanceDatabase(db => db.prepare("UPDATE bank_card_allocations SET verifiedAt=? WHERE reference=?")
    .run(now - merchantVerificationMaxAge - 1, payments[3]!.terms.reference));

  const beforeReads = {
    sales: readFileSync(join(home, "sales.db")),
    finance: readFileSync(join(home, "manual-finance.db")),
  };
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
    throw new Error("Finance evidence reads must not call a provider.");
  });
  const { customerPaymentTrail, customerPaymentTrailDetail } = await import("../commerce/customer-payment-trail.js");
  const summaries = customerPaymentTrail().payments;
  const detailFor = (index: number) => {
    const summary = summaries.find(item => item.business === payments[index]!.terms.business && item.amountCents === payments[index]!.terms.amountCents);
    expect(summary).toBeDefined();
    return customerPaymentTrailDetail(summary!.id)!;
  };
  const first = detailFor(0);
  const second = detailFor(1);
  expect(first.bankNetCents).toBe(40_800);
  expect(second.bankNetCents).toBe(29_500);
  expect(first.records.find(record => record.kind === "bank-receipt")?.amountCents).toBe(40_800);
  expect(second.records.find(record => record.kind === "bank-receipt")?.amountCents).toBe(29_500);
  const sharedReceipt = readFinanceDatabase(db => db.prepare<[string], { amountCents: number }>(
    "SELECT amountCents FROM bank_receipts WHERE statementId=?").get("BANK-STATEMENT-SHARED-594")?.amountCents);
  expect(sharedReceipt).toBe(70_300);
  expect(first.bankNetCents! + second.bankNetCents!).toBe(sharedReceipt);

  const inactive = detailFor(2);
  const stale = detailFor(3);
  for (const detail of [inactive, stale]) {
    expect(detail.bankNetCents).toBeNull();
    expect(detail.records.some(record => record.kind === "bank-receipt")).toBe(false);
  }
  const pending = detailFor(4);
  expect(pending).toMatchObject({ status: "Held", customerNetCents: 0, bankNetCents: null,
    bankStatus: "Provider settlement is not confirmed." });
  expect(pending.records).toContainEqual(expect.objectContaining({ kind: "provider-settlement", amountCents: 14_400, status: "Held" }));
  expect(pending.records.some(record => record.kind.startsWith("bank-") || record.movement === "bank")).toBe(false);
  expect(fetchSpy).not.toHaveBeenCalled();
  expect({ sales: readFileSync(join(home, "sales.db")), finance: readFileSync(join(home, "manual-finance.db")) }).toEqual(beforeReads);
});

it("rebuilds the same customer trail from clean in-order and out-of-order replays after restart", async () => {
  const reference = "SYNTH-ORDER-594-REPLAY";
  const paymentId = "pi_replay_sensitive_594";
  const capture = observation({ eventId: "evt_replay_capture", revision: 1 }, { reference, paymentId, business: "Replay Business" });
  const refund = observation({ eventId: "evt_replay_refund", revision: 2, state: "refunded", refundedCents: 4_000,
    eventAt: Date.UTC(2026, 11, 22, 3) }, { reference, paymentId, business: "Replay Business" });
  const observedAt = new Map([[capture.eventId, Date.UTC(2026, 11, 23, 2)], [refund.eventId, Date.UTC(2026, 11, 23, 1)]]);
  const replayNow = Date.UTC(2026, 11, 24, 1);
  const clock = vi.spyOn(Date, "now").mockReturnValue(replayNow);

  async function replay(events: VerifiedCustomerObservation[]) {
    disposableHome("customer-payment-replay-");
    for (const event of events) {
      clock.mockReturnValue(observedAt.get(event.eventId)!);
      await recordVerifiedCustomerPayment({ provider: "fixture-pay", verify: async () => event }, reference);
    }
    clock.mockReturnValue(replayNow);
    const origin = await startServer();
    const listResponse = await originalFetch(`${origin}/api/customer-payment-trail`);
    const list = await listResponse.json() as { payments: Array<{ id: string; netCents: number }> };
    expect(listResponse.status).toBe(200);
    expect(list.payments).toHaveLength(1);
    expect(list.payments[0]?.netCents).toBe(38_000);
    const beforeRestart = await getTrail(origin, list.payments[0]!.id);
    expect(beforeRestart.status).toBe(200);
    await stopServer();
    const restartedOrigin = await startServer();
    const afterRestart = await getTrail(restartedOrigin, list.payments[0]!.id);
    expect(afterRestart).toEqual(beforeRestart);
    return beforeRestart.body.trail;
  }

  const inOrder = await replay([capture, refund]);
  const outOfOrder = await replay([refund, capture]);
  expect(outOfOrder).toEqual(inOrder);
  expect(JSON.stringify(outOfOrder)).not.toContain(reference);
  expect(JSON.stringify(outOfOrder)).not.toContain(paymentId);
});

it("keeps conflicting source payloads visible and preserves later correction history", async () => {
  disposableHome("customer-payment-history-");
  const reference = "SYNTH-ORDER-594-CONFLICT";
  const paymentId = "pi_conflict_sensitive_594";
  const correctionReference = "SYNTH-ORDER-594-CORRECTION";
  const correctionPaymentId = "pi_correction_sensitive_594";
  const knownAt = Date.UTC(2026, 11, 24, 1);
  const clock = vi.spyOn(Date, "now").mockReturnValue(knownAt);
  async function recordAt(event: VerifiedCustomerObservation, at: number) {
    clock.mockReturnValue(at);
    return recordVerifiedCustomerPayment({ provider: "fixture-pay", verify: async () => event }, event.terms.reference);
  }

  const conflictCapture = observation({ eventId: "evt_conflict_original", revision: 1 },
    { reference, paymentId, business: "Conflict Business" });
  expect(await recordAt(conflictCapture, knownAt - 5_000)).toBe("recorded");
  await expect(recordAt(observation({ ...conflictCapture, feeCents: 1_500 },
    { reference, paymentId, business: "Conflict Business" }), knownAt - 4_000))
    .rejects.toThrow("Conflicting payment evidence requires review.");

  const originalCapture = observation({ eventId: "evt_correction_capture", revision: 1 },
    { reference: correctionReference, paymentId: correctionPaymentId, business: "Correction Business" });
  const originalRefund = observation({ eventId: "evt_correction_refund", revision: 2, state: "refunded", refundedCents: 4_000,
    eventAt: Date.UTC(2026, 11, 22, 2) },
    { reference: correctionReference, paymentId: correctionPaymentId, business: "Correction Business" });
  const correctedRefund = observation({ eventId: "evt_correction_refund_v2", revision: 3, state: "refunded", refundedCents: 3_000,
    eventAt: Date.UTC(2026, 11, 23, 2) },
    { reference: correctionReference, paymentId: correctionPaymentId, business: "Correction Business" });
  expect(await recordAt(originalCapture, knownAt - 3_000)).toBe("recorded");
  expect(await recordAt(originalRefund, knownAt - 2_000)).toBe("recorded");
  expect(await recordAt(correctedRefund, knownAt - 1_000)).toBe("recorded");
  clock.mockReturnValue(knownAt);

  const { customerPaymentTrail, customerPaymentTrailDetail } = await import("../commerce/customer-payment-trail.js");
  const summaries = customerPaymentTrail().payments;
  const conflictSummary = summaries.find(payment => payment.business === "Conflict Business");
  const correctionSummary = summaries.find(payment => payment.business === "Correction Business");
  expect(conflictSummary).toMatchObject({ state: "unverified", netCents: 0, status: "Needs review" });
  const conflict = customerPaymentTrailDetail(conflictSummary!.id)!;
  expect(conflict.records.map(record => record.kind)).toContain("conflict");
  expect(conflict.review.length).toBeGreaterThan(0);
  const conflictJson = JSON.stringify(conflict);
  for (const privateValue of [reference, paymentId, "evt_conflict_original"]) expect(conflictJson).not.toContain(privateValue);

  const correction = customerPaymentTrailDetail(correctionSummary!.id)!;
  expect(correction).toMatchObject({ customerNetCents: 39_000, bankNetCents: null, bankStatus: "Unavailable",
    ownerPayoutStatus: "not-established" });
  const refundRecords = correction.records.filter(record => record.kind.startsWith("customer-refund"));
  expect(refundRecords.map(record => [record.kind, record.amountCents])).toEqual([
    ["customer-refund", -4_000], ["customer-refund-correction", 1_000],
  ]);
  expect(refundRecords[1]?.correctionOf).toBe(refundRecords[0]?.id);
  expect(correction.records.some(record => record.kind === "capture" && record.amountCents === 42_000)).toBe(true);
});

it("keeps every reversal cycle once and rebuilds it identically from out-of-order replay", async () => {
  const reference = "SYNTH-ORDER-594-REVERSAL-CYCLES";
  const paymentId = "pi_reversal_cycles_594";
  const identity = { reference, paymentId, business: "Cycle Business" };
  const day = 86_400_000;
  const base = Date.UTC(2026, 11, 20, 1);
  const events = [
    observation({ eventId: "evt_cycle_capture", revision: 1, eventAt: base }, identity),
    observation({ eventId: "evt_cycle_reverse_1", revision: 2, state: "reversed", reversedCents: 42_000, eventAt: base + day }, identity),
    observation({ eventId: "evt_cycle_correct_1", revision: 3, state: "settled", reversedCents: 0, eventAt: base + 2 * day }, identity),
    observation({ eventId: "evt_cycle_reverse_2", revision: 4, state: "reversed", reversedCents: 42_000, eventAt: base + 3 * day }, identity),
  ];
  const observedAt = new Map(events.map(event => [event.eventId, base + 5 * day]));
  const replayNow = base + 10 * day;
  const clock = vi.spyOn(Date, "now").mockReturnValue(replayNow);

  async function replay(order: VerifiedCustomerObservation[]) {
    disposableHome("customer-payment-cycles-");
    for (const event of order) {
      clock.mockReturnValue(observedAt.get(event.eventId)!);
      await recordVerifiedCustomerPayment({ provider: "fixture-pay", verify: async () => event }, reference);
    }
    clock.mockReturnValue(replayNow);
    const origin = await startServer();
    const list = await (await originalFetch(`${origin}/api/customer-payment-trail`)).json() as
      { payments: Array<{ id: string; netCents: number }> };
    expect(list.payments).toHaveLength(1);
    expect(list.payments[0]?.netCents).toBe(0);
    const trail = await getTrail(origin, list.payments[0]!.id);
    expect(trail.status).toBe(200);
    return trail.body.trail as { records: Array<{ kind: string; amountCents: number | null; correctionOf?: string; id: string }> };
  }

  const inOrder = await replay(events);
  const outOfOrder = await replay([events[3]!, events[0]!, events[2]!, events[1]!]);
  expect(outOfOrder).toEqual(inOrder);
  const cycle = inOrder.records.filter(record => record.kind.startsWith("customer-reversal"));
  expect(cycle.map(record => [record.kind, record.amountCents])).toEqual([
    ["customer-reversal", -42_000], ["customer-reversal-correction", 42_000], ["customer-reversal", -42_000],
  ]);
  expect(cycle[1]?.correctionOf).toBe(cycle[0]?.id);
  expect(cycle[2]?.correctionOf).toBe(cycle[1]?.id);
});

type CheckoutSeedRow={at:number;state:string;evidence:Record<string,unknown>};
const checkoutDay=86_400_000;
const checkoutAcceptedAt=Date.UTC(2026,11,20,1);
function seedCheckoutRows(prefix:string,rows:CheckoutSeedRow[]){
  disposableHome(prefix);
  const reference="SYNTH-ORDER-594-CHECKOUT-ORDER";
  const paymentId="pi_checkout_order_594";
  const binding={reference,business:"Checkout Order Fixture",experimentId:594,seller:{abn:"51824753556"},
    amountCents:42_000,currency:"AUD",acceptedAt:checkoutAcceptedAt};
  const bindingJson=JSON.stringify(binding);
  const bindingHash=createHash("sha256").update(bindingJson).digest("hex");
  withSales(db=>db.exec(`CREATE TABLE customer_checkouts(
    reference TEXT PRIMARY KEY,binding TEXT NOT NULL,bindingHash TEXT NOT NULL,provider TEXT NOT NULL,
    mode TEXT NOT NULL,sellerAccount TEXT NOT NULL,state TEXT NOT NULL,paymentId TEXT);
    CREATE TABLE customer_checkout_observations(
      id INTEGER PRIMARY KEY,reference TEXT NOT NULL,at INTEGER NOT NULL,state TEXT NOT NULL,evidence TEXT NOT NULL);`));
  withSales(db=>{
    db.prepare("INSERT INTO customer_checkouts VALUES(?,?,?,?,?,?,?,?)")
      .run(reference,bindingJson,bindingHash,"stripe","live","acct_fixture","settled",paymentId);
    for(const row of rows) db.prepare("INSERT INTO customer_checkout_observations(reference,at,state,evidence) VALUES(?,?,?,?)")
      .run(reference,row.at,row.state,JSON.stringify({paymentId,balanceId:"bal_checkout_order_594",...row.evidence}));
  });
  return {now:checkoutAcceptedAt+30*checkoutDay};
}
// A poll snapshot: cumulative provider state as of a request that started at `started`.
function checkoutSnapshot(started:number,refundedCents=0,extra:Record<string,unknown>={}){
  return {requestStartedAt:started,payment:{paidAt:checkoutAcceptedAt,refundedCents,feeCents:1_200,
    settlementAvailable:true,settlementCents:40_800,settledAt:checkoutAcceptedAt+checkoutDay},...extra};
}
// Seeds one disposable home and reads the full list and detail from it before returning,
// so a later seed can never redirect these reads.
function checkoutReplay(prefix:string,rows:CheckoutSeedRow[]){
  const {now}=seedCheckoutRows(prefix,rows);
  const list=customerPaymentTrail(now);
  const detail=customerPaymentTrailDetail(list.payments[0]!.id,now)!;
  return {list,detail};
}
function checkoutTrail(now:number){
  const summary=customerPaymentTrail(now).payments[0]!;
  return customerPaymentTrailDetail(summary.id,now)!;
}

it("orders reordered checkout observations by request start and replays them to the same history", () => {
  const day=(n:number)=>checkoutAcceptedAt+n*checkoutDay;
  // The slow poll (started day 3) was recorded after the day-4 and day-5 polls.
  const capture={at:day(2),state:"settled",evidence:checkoutSnapshot(day(2))};
  const reversalOne={at:day(6),state:"reversed",evidence:checkoutSnapshot(day(3))};
  const correction={at:day(4),state:"settled",evidence:checkoutSnapshot(day(4))};
  const reversalTwo={at:day(5),state:"reversed",evidence:checkoutSnapshot(day(5))};

  const chronological=checkoutReplay("checkout-order-chronological-",[capture,reversalOne,correction,reversalTwo]);
  const scrambled=checkoutReplay("checkout-order-scrambled-",[reversalTwo,reversalOne,capture,correction]);
  expect(scrambled).toEqual(chronological);
  const trail=scrambled.detail;
  const cycle=trail.records.filter(record=>record.kind.startsWith("customer-reversal"));
  // History follows request start (day 3, 4, 5), not recording time (day 6, 4, 5).
  expect(cycle.map(record=>[record.kind,record.amountCents])).toEqual([
    ["customer-reversal",-42_000],["customer-reversal-correction",42_000],["customer-reversal",-42_000],
  ]);
  expect(cycle.map(record=>record.observedAt)).toEqual([day(6),day(4),day(5)]);
  expect(cycle[1]?.correctionOf).toBe(cycle[0]?.id);
  expect(cycle[2]?.correctionOf).toBe(cycle[1]?.id);
  expect(trail.customerNetCents).toBe(0);
});

it("counts duplicate checkout observations once and ignores explicitly superseded ones", () => {
  const day=(n:number)=>checkoutAcceptedAt+n*checkoutDay;
  const reversal={at:day(3),state:"reversed",evidence:checkoutSnapshot(day(3))};
  const { now } = seedCheckoutRows("checkout-order-duplicate-",[
    {at:day(2),state:"settled",evidence:checkoutSnapshot(day(2))},
    reversal,
    reversal,
    {at:day(4),state:"settled",evidence:checkoutSnapshot(day(4),4_000,{superseded:true})},
    {at:day(5),state:"settled",evidence:checkoutSnapshot(day(5))},
  ]);
  const trail=checkoutTrail(now);
  expect(trail.records.filter(record=>record.kind.startsWith("customer-reversal")).map(record=>[record.kind,record.amountCents])).toEqual([
    ["customer-reversal",-42_000],["customer-reversal-correction",42_000],
  ]);
  expect(trail.records.some(record=>record.kind.startsWith("customer-refund"))).toBe(false);
  expect(trail.customerNetCents).toBe(42_000);
});

it("keeps same-start checkout observations with different payloads as a conflict instead of guessing an order", () => {
  const day=(n:number)=>checkoutAcceptedAt+n*checkoutDay;
  const { now } = seedCheckoutRows("checkout-order-tie-",[
    {at:day(2),state:"settled",evidence:checkoutSnapshot(day(2))},
    {at:day(3),state:"settled",evidence:checkoutSnapshot(day(3),0)},
    {at:day(3),state:"settled",evidence:checkoutSnapshot(day(3),4_000)},
  ]);
  const trail=checkoutTrail(now);
  expect(trail.records.map(record=>record.kind)).toContain("conflict");
  expect(trail.records.some(record=>record.kind.startsWith("customer-refund"))).toBe(false);
  expect(trail.records.filter(record=>record.kind==="capture")).toHaveLength(1);
});

const checkoutPermutations=(items:CheckoutSeedRow[]):CheckoutSeedRow[][]=>
  items.length<=1?[items]:items.flatMap((item,index)=>checkoutPermutations([...items.slice(0,index),...items.slice(index+1)]).map(rest=>[item,...rest]));

it("replays every arrival permutation of checkout polls to the same list and detail", () => {
  const day=(n:number)=>checkoutAcceptedAt+n*checkoutDay;
  const polls:CheckoutSeedRow[]=[
    {at:day(2),state:"settled",evidence:checkoutSnapshot(day(2))},
    {at:day(6),state:"reversed",evidence:checkoutSnapshot(day(3))},
    {at:day(4),state:"settled",evidence:checkoutSnapshot(day(4))},
    {at:day(5),state:"reversed",evidence:checkoutSnapshot(day(5))},
  ];
  const expected=checkoutReplay("checkout-permutation-chronological-",[polls[0]!,polls[1]!,polls[2]!,polls[3]!]);
  const permutations=checkoutPermutations(polls);
  expect(permutations).toHaveLength(24);
  permutations.forEach((order,index)=>{
    expect(checkoutReplay(`checkout-permutation-${index}-`,order)).toEqual(expected);
  });
});

it("reports same-start conflicts identically in both arrival orders and never applies either payload", () => {
  const day=(n:number)=>checkoutAcceptedAt+n*checkoutDay;
  const start={at:day(2),state:"settled",evidence:checkoutSnapshot(day(2))};
  const zeroRefund={at:day(3),state:"settled",evidence:checkoutSnapshot(day(3),0)};
  const fourThousand={at:day(3),state:"settled",evidence:checkoutSnapshot(day(3),4_000)};
  const forward=checkoutReplay("checkout-tie-forward-",[start,zeroRefund,fourThousand]);
  const backward=checkoutReplay("checkout-tie-backward-",[start,fourThousand,zeroRefund]);
  expect(backward).toEqual(forward);
  expect(forward.detail.records.map(record=>record.kind)).toContain("conflict");
  expect(forward.detail.records.some(record=>record.kind.startsWith("customer-refund"))).toBe(false);
  // Conservative: unresolved same-time evidence cannot prove a settled payment, so the ledger holds it for review.
  expect(forward.list.payments[0]).toMatchObject({ state: "unverified", netCents: 0, status: "Needs review" });
  expect(forward.detail.review).toContain("Conflicting checkout observations require review.");
});

async function recordAdapterEvent(event: VerifiedCustomerObservation) {
  return recordVerifiedCustomerPayment({ provider: "fixture-pay", verify: async () => event }, event.terms.reference);
}

function adapterTrailRecords() {
  const [payment] = customerPaymentTrail().payments;
  return customerPaymentTrailDetail(payment!.id)!.records;
}

it("keeps test and other-seller adapter events out of a live payment trail", async () => {
  disposableHome();
  await recordAdapterEvent(observation());
  await recordAdapterEvent(observation({ mode: "test", eventId: "evt_test_refund", revision: 2,
    state: "refunded", refundedCents: 4_000 }));
  // The recorder rejects a second seller on one live order, so seed an inconsistent store directly.
  withSales(db => {
    const row = db.prepare("SELECT payload FROM customer_adapter_events WHERE json_extract(payload,'$.mode')='live'")
      .get() as { payload: string };
    const other = JSON.parse(row.payload);
    other.terms.sellerAbn = "53004085616";
    Object.assign(other, { eventId: "evt_other_seller", revision: 3, state: "refunded", refundedCents: 5_000 });
    db.prepare("INSERT INTO customer_adapter_events VALUES(?,?,?,?,?,?,?)").run("other-seller-event",
      "other-seller-payment", "fixture-pay", other.terms.reference, 3, Date.now(), JSON.stringify(other));
  });

  const records = adapterTrailRecords();

  expect(records.map(record => record.kind)).toEqual(["capture", "provider-fee", "provider-settlement"]);
});

it("retains the last known provider fee across a snapshot that omits it", async () => {
  disposableHome();
  await recordAdapterEvent(observation());
  await recordAdapterEvent(observation({ eventId: "evt_fee_unknown", revision: 2, feeCents: null }));
  await recordAdapterEvent(observation({ eventId: "evt_fee_returned", revision: 3 }));

  const fees = adapterTrailRecords().filter(record => record.kind.startsWith("provider-fee"));

  expect(fees.map(record => [record.kind, record.amountCents])).toEqual([["provider-fee", -1_200]]);
});

it("keeps corrections after their originals when revisions arrive reversed without event times", async () => {
  disposableHome();
  const clock = vi.spyOn(Date, "now");
  const untimed = (change: Partial<VerifiedCustomerObservation>) =>
    observation({ eventAt: undefined, settlement: undefined, state: "refunded", ...change });
  clock.mockReturnValue(Date.UTC(2026, 11, 21));
  await recordAdapterEvent(observation({ settlement: undefined }));
  clock.mockReturnValue(Date.UTC(2026, 11, 23));
  await recordAdapterEvent(untimed({ eventId: "evt_r3", revision: 3, refundedCents: 1_000, feeCents: 900 }));
  clock.mockReturnValue(Date.UTC(2026, 11, 24));
  await recordAdapterEvent(untimed({ eventId: "evt_r2", revision: 2, refundedCents: 4_000, feeCents: 1_100 }));
  clock.mockRestore();

  const records = adapterTrailRecords();

  expect(records.map(record => [record.kind, record.amountCents])).toEqual([
    ["capture", 42_000], ["provider-fee", -1_200],
    ["provider-fee-correction", 100], ["customer-refund", -4_000],
    ["provider-fee-correction", 200], ["customer-refund-correction", 3_000],
  ]);
});
