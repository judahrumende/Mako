import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createOrderStore, type OrderJobs, type ReportDelivery } from "../orders.js";
import { withFinance } from "../manual-finance.js";
import { pauseFleet } from "../state/fleet-state.js";
import { confirmOperatingMandate, operatingMandate } from "../operating-mandate.js";

const terms = {
  id: "report-001", optedIn: true, recipient: "fixture-customer", amountAud: "12.50",
  prompt: "Write the quarterly report from approved data.",
};
const catalog = { before: '{"SKU-1":100}', after: '{"SKU-1":125}', maxDirectCostAud: "8" };
const catalogArtifact = '[{"sku":"SKU-1","beforeCents":100,"afterCents":125}]';
const payment = { statementId: "westpac-001", amountCents: 1250, receivedAt: 1_700_000_000_000 };
const bank = { name: "Fixture Owner", bsb: "032001", accountNumber: "123456" };
let directory: string;
let db: Database.Database;
let lostEnqueueReply: boolean;
let jobs: OrderJobs;
let jobRows: Map<string, { prompt: string; state: NonNullable<ReturnType<OrderJobs["get"]>> }>;
let orders: ReturnType<typeof createOrderStore>;

function reopen() {
  db.close();
  db = new Database(join(directory, "bank-orders.db"));
  orders = createOrderStore(db, "alpha", jobs);
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "report-orders-test-"));
  vi.stubEnv("ARCHIPELAGO_HOME", directory);
  db = new Database(join(directory, "bank-orders.db"));
  withFinance(finance => finance.saveBank(bank));
  lostEnqueueReply = false;
  jobRows = new Map();
  jobs = {
    enqueue(key, prompt, verifiedOutput) {
      const job = jobRows.get(key);
      if (job && job.prompt !== prompt) throw new Error("Conflicting job prompt");
      if (!job) jobRows.set(key, { prompt, state: verifiedOutput === undefined
        ? { state: "queued", output: null } : { state: "succeeded", output: verifiedOutput } });
      if (lostEnqueueReply) throw new Error("Lost enqueue response");
      return key;
    },
    get: id => jobRows.get(id)?.state,
  };
  orders = createOrderStore(db, "alpha", jobs);
});

afterEach(() => {
  db.close();
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

it("pins invoice terms and payment instructions and requires payment before queuing", () => {
  expect(() => orders.create({ ...terms, optedIn: false })).toThrow("opt in");
  const invoice = orders.create(terms);
  expect(invoice).toMatchObject({ state: "awaiting_payment", amountCents: 1250, bank });
  expect(invoice.invoiceId).toMatch(/^AP[A-F0-9]{14}$/);
  withFinance(finance => finance.saveBank({ ...bank, accountNumber: "999999" }));
  expect(orders.create({ ...terms, amountAud: "12.5" })).toEqual(invoice);
  expect(() => orders.create({ ...terms, amountAud: "20" })).toThrow("different terms");
  expect(() => orders.enqueue(terms.id)).toThrow("payment");
  expect(() => orders.settle(terms.id, { ...payment, amountCents: 1200 })).toThrow("match");
  expect(jobRows.size).toBe(0);
});

it("retains settlement during a pause without issuing or dispatching new work", () => {
  const invoice = orders.create(terms);
  pauseFleet(true);
  expect(orders.create(terms)).toEqual(invoice);
  expect(() => orders.create({ ...terms, id: "another" })).toThrow(/fleet paused/i);
  expect(orders.settle(terms.id, payment)).toMatchObject({ state: "paid", blocker: expect.stringMatching(/fleet paused/i) });
  reopen();
  expect(orders.enqueue(terms.id).state).toBe("paid");
  expect(jobRows.size).toBe(0);
  pauseFleet(false);
  expect(orders.enqueue(terms.id).state).toBe("queued");
  expect(jobRows.size).toBe(1);
});

it("survives a lost enqueue reply and rejects a duplicate bank receipt across agents", () => {
  orders.create(terms);
  lostEnqueueReply = true;
  expect(() => orders.settle(terms.id, payment)).toThrow("Lost enqueue response");
  reopen();
  expect(orders.get(terms.id)?.state).toBe("paid");
  lostEnqueueReply = false;
  expect(orders.settle(terms.id, payment).state).toBe("queued");
  expect(jobRows.size).toBe(1);
  const betaDb = new Database(join(directory, "beta.db"));
  try {
    const beta = createOrderStore(betaDb, "beta", jobs);
    expect(beta.create(terms).invoiceId).not.toEqual(orders.get(terms.id)?.invoiceId);
    expect(() => beta.settle(terms.id, { ...payment, statementId: "Westpac-001" })).toThrow("already assigned");
  } finally {
    betaDb.close();
  }
  expect(withFinance(finance => finance.budget()).revenueCents).toBe(1250);
});

it("retains settlement but stops newly prohibited audit work and delivery after restart", async () => {
  const revise = (supplierAudits: boolean) => {
    const { policyVersion, current } = operatingMandate();
    confirmOperatingMandate({ policyVersion, confirm: true, expectedRevision: current?.revision ?? 0,
      terms: { research: false, supplierAudits, manageTeams: false, customerReplies: true,
        openAi: false, tavily: false, agentMail: false, inboundOnly: false,
        monthlyAudCents: 1000, monthlyUsdCents: 0, reserveAudCents: 0, growthPercent: 0 } });
  };
  const invoice = orders.create({ ...terms, amountAud: "299.00", catalog });
  revise(false);
  expect(orders.settle(terms.id, { ...payment, amountCents: invoice.amountCents }))
    .toMatchObject({ state: "paid", blocker: expect.stringMatching(/mandate revision 1/) });
  expect(orders.get(terms.id)?.state).toBe("paid");
  expect(jobRows.size).toBe(0);
  revise(true);
  orders.enqueue(terms.id);
  revise(false);
  reopen();
  const received: string[] = [];
  const connector: ReportDelivery = { mode: "idempotent", id: "fixture", async deliver(input) {
    received.push(input.recipient);
    return { receipt: "fixture-receipt" };
  } };
  await expect(orders.deliver(terms.id, connector)).rejects.toThrow(/mandate revision 3.*supplier audits/);
  expect(received).toEqual([]);
  revise(true);
  await orders.deliver(terms.id, connector);
  revise(false);
  expect((await orders.deliver(terms.id, connector)).state).toBe("delivered");
  expect(received).toEqual(["fixture-customer"]);
});

it("blocks delivery without a successful valid artifact and recovers a lost receipt without sending again", async () => {
  orders.create({ ...terms, catalog });
  const queued = orders.settle(terms.id, payment);
  if (queued.state !== "queued") throw new Error("Expected a queued job");
  const job = jobRows.get(queued.jobId);
  if (!job) throw new Error("Expected an enqueued job");
  type DeliveryInput = Parameters<ReportDelivery["deliver"]>[0];
  const delivered = new Map<string, DeliveryInput>();
  const attempts: DeliveryInput[] = [];
  const connector: ReportDelivery = {
    mode: "idempotent",
    id: "fixture-v1",
    async deliver(input) {
      attempts.push(input);
      const previous = delivered.get(input.idempotencyKey);
      if (!previous) {
        delivered.set(input.idempotencyKey, input);
        throw new Error("Lost delivery response");
      }
      expect(input).toEqual(previous);
      return { receipt: "fixture-receipt-001" };
    },
  };
  expect(job.state).toEqual({ state: "succeeded", output: catalogArtifact });
  job.state = { state: "failed", output: "some partial text" };
  await expect(orders.deliver(terms.id, connector)).rejects.toThrow("successful");
  job.state = { state: "succeeded", output: " \n " };
  await expect(orders.deliver(terms.id, connector)).rejects.toThrow("verified catalog report");
  job.state = { state: "succeeded", output: "Plausible but incorrect" };
  await expect(orders.deliver(terms.id, connector)).rejects.toThrow("verified catalog report");
  expect(attempts).toHaveLength(0);

  job.state = { state: "succeeded", output: catalogArtifact };
  await expect(Reflect.apply(orders.deliver, undefined, [terms.id, { ...connector, mode: "best-effort" }]))
    .rejects.toThrow("durable idempotency");
  expect(attempts).toHaveLength(0);
  await expect(orders.deliver(terms.id, connector)).rejects.toThrow("Lost delivery response");
  reopen();
  expect(orders.get(terms.id)).toMatchObject({ state: "delivering", connectorId: connector.id });
  expect(() => orders.prepareManualDelivery(terms.id)).toThrow("original connector");
  await expect(orders.deliver(terms.id, { ...connector, id: "another-account" })).rejects.toThrow("original connector");
  job.state = { state: "succeeded", output: "Different text after delivery preparation" };
  await expect(orders.deliver(terms.id, connector)).rejects.toThrow("current successful report");
  expect(attempts).toHaveLength(1);
  job.state = { state: "succeeded", output: catalogArtifact };
  const duplicates = await Promise.all([orders.deliver(terms.id, connector), orders.deliver(terms.id, connector)]);
  expect(duplicates).toEqual([orders.get(terms.id), orders.get(terms.id)]);
  expect(duplicates[0]).toMatchObject({
    state: "delivered", deliveryReceipt: "fixture-receipt-001", jobId: queued.jobId,
  });
  expect([...delivered.values()]).toEqual([{
    idempotencyKey: expect.any(String), recipient: terms.recipient, artifact: catalogArtifact,
    audit: {
      summary: expect.stringContaining("1 changed, 0 added, 0 removed, 0 unchanged"),
      printable: expect.stringContaining("SKU-1 | Changed | 1.00 | 1.25"),
      csv: expect.stringContaining("SKU-1,1.00,1.25,Changed"),
    },
  }]);
  reopen();
  const attemptsBeforeReplay = attempts.length;
  expect(await orders.deliver(terms.id, connector)).toEqual(duplicates[0]);
  expect(attempts).toHaveLength(attemptsBeforeReplay);
});

it("preserves the report reserved for manual delivery and excludes it from automatic delivery", async () => {
  orders.create(terms);
  const queued = orders.settle(terms.id, payment);
  if (queued.state !== "queued") throw new Error("Expected a queued job");
  const job = jobRows.get(queued.jobId);
  if (!job) throw new Error("Expected an enqueued job");
  job.state = { state: "succeeded", output: "Reviewed report" };
  expect(orders.awaitingDelivery()).toEqual([]);
  const prepared = orders.prepareManualDelivery(terms.id);
  job.state = { state: "succeeded", output: "Changed report" };
  reopen();
  expect(orders.prepareManualDelivery(terms.id)).toEqual(prepared);
  expect(prepared).toMatchObject({ artifact: "Reviewed report" });
  expect(orders.awaitingDelivery()).toEqual([]);
  await expect(orders.deliver(terms.id, {
    id: "automatic", mode: "idempotent", deliver: async () => { throw new Error("Unexpected send"); },
  })).rejects.toThrow("require manual review");
  expect(() => orders.recordManualDelivery(terms.id, " ")).toThrow("non-empty");
  expect(orders.recordManualDelivery(terms.id, "sent-message")).toMatchObject({ state: "delivered" });
});

it("lets operators reconcile a legacy report already reserved by a connector without sending again", async () => {
  orders.create(terms);
  orders.settle(terms.id, payment);
  db.prepare("UPDATE bank_report_orders SET connectorId = ?, artifact = ? WHERE id = ?")
    .run("old-connector", "Previously reserved report", terms.id);
  reopen();
  expect(orders.awaitingDelivery()).toEqual([]);
  expect(orders.prepareManualDelivery(terms.id)).toMatchObject({ artifact: "Previously reserved report" });
  expect(orders.recordManualDelivery(terms.id, "existing-receipt")).toMatchObject({
    state: "delivered", connectorId: "old-connector", deliveryReceipt: "existing-receipt",
  });
});

it("rejects a job adapter that returns an identity other than the invoice identity", () => {
  orders = createOrderStore(db, "alpha", { enqueue: () => "different-job", get: () => undefined });
  orders.create(terms);
  expect(() => orders.settle(terms.id, payment)).toThrow(/job.*identity/i);
  expect(orders.get(terms.id)?.state).toBe("paid");
  reopen();
  expect(orders.enqueue(terms.id)).toMatchObject({ state: "queued", jobId: orders.get(terms.id)?.invoiceId });
});

it("blocks a prepared report when the current successful job revision changes before release", () => {
  orders.create({ ...terms, catalog });
  const queued = orders.settle(terms.id, payment);
  if (queued.state !== "queued") throw new Error("Expected a queued job");
  const job = jobRows.get(queued.jobId)!;
  expect(orders.prepareManualDelivery(terms.id).artifact).toBe(catalogArtifact);
  job.state = { state: "succeeded", output: "Changed report" };
  expect(() => orders.prepareManualDelivery(terms.id)).toThrow(/report|output/i);
  expect(() => orders.recordManualDelivery(terms.id, "fixture")).toThrow(/report|output/i);
  job.state = { state: "succeeded", output: catalogArtifact };
  expect(orders.recordManualDelivery(terms.id, "fixture").state).toBe("delivered");
});

it("does not release a catalog report marked successful by an owner resolution", () => {
  orders.create({ ...terms, catalog });
  const queued = orders.settle(terms.id, payment);
  if (queued.state !== "queued") throw new Error("Expected a queued job");
  const job = jobRows.get(queued.jobId)!;
  job.state = { state: "succeeded", output: catalogArtifact, resolution: "owner", error: null };
  expect(() => orders.prepareManualDelivery(terms.id)).toThrow(/successful report/i);
  expect(orders.get(terms.id)?.state).toBe("queued");
});
