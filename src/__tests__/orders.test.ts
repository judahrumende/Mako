import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createOrderStore, type OrderJobs, type ReportDelivery } from "../orders.js";
import { withFinance } from "../manual-finance.js";
import { compareOrderExports } from "../skills/supplier-export.js";
import { catalogCurrency } from "../skills/catalog-report.js";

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

it("binds the exact accepted supplier inputs to a stable order identity", () => {
  const acceptedFiles = {
    before: "sku,unit_price\nSKU-1,1.00\n",
    after: "sku,unit_price\nSKU-1,1.25\n",
  };
  const contract = { version: 2 as const, supplier: "Fixture supplier", unit: "each", currency: "USD" as const,
    before: { sku: "sku", price: "unit_price" }, after: { sku: "sku", price: "unit_price" }, rowLimit: 5 };
  const normalized = compareOrderExports(acceptedFiles, "USD", contract);
  const catalogInput = { ...terms, catalog: {
    before: normalized.before, after: normalized.after, maxDirectCostAud: "8", currency: "USD" as const,
    contract, acceptedInputs: acceptedFiles,
  } };
  const accepted = orders.create(catalogInput);
  expect(orders.create(catalogInput)).toEqual(accepted);
  expect(accepted).toMatchObject({ catalog: { inputFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) } });
  expect(accepted.catalog?.inputFingerprint).toBe(normalized.fingerprint);
  expect(accepted.catalog?.acceptedInputHash).toBe(normalized.acceptedInputHash);
  expect(accepted.catalog?.contract).toEqual(contract);
  expect(() => orders.create({ ...catalogInput, catalog: { ...catalogInput.catalog,
    contract: { ...contract, unit: "case" } } })).toThrow("different terms");
  reopen();
  expect(orders.create(catalogInput)).toEqual(accepted);

  // Whitespace does not change the normalized catalog or report, but it is a
  // different accepted file and cannot silently replace the original intent.
  const editedFiles = { ...acceptedFiles, before: "sku,unit_price\nSKU-1,1.00\n\n" };
  const edited = compareOrderExports(editedFiles, "USD", contract);
  expect(edited.before).toEqual(normalized.before);
  expect(edited.fingerprint).toBe(normalized.fingerprint);
  expect(edited.acceptedInputHash).not.toBe(normalized.acceptedInputHash);
  expect(() => orders.create({ ...catalogInput, catalog: {
    ...catalogInput.catalog, acceptedInputs: editedFiles,
  } })).toThrow("different terms");
});

it("keeps missing or malformed comparison contracts explicitly unavailable in durable artifact evidence", () => {
  const noContract = orders.create({ ...terms, id: "report-no-contract", catalog: {
    before: '{"SKU-1":100}', after: '{"SKU-1":125}', maxDirectCostAud: "8", currency: "USD",
  } });
  expect(noContract.catalogEvidence).toMatchObject({ contractStatus: "unavailable", objective: null,
    artifactStatus: "pending", expectedArtifactSha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
  db.prepare("UPDATE bank_report_orders SET catalogArtifact=? WHERE id=?").run("{malformed", "report-no-contract");
  expect(() => orders.get("report-no-contract")).not.toThrow();
  expect(orders.get("report-no-contract")?.catalogEvidence).toMatchObject({
    contractStatus: "unavailable", objective: null, artifactStatus: "unavailable", expectedChangeCount: null,
  });

  const acceptedFiles = { before: "sku,unit_price\nSKU-1,1.00\n", after: "sku,unit_price\nSKU-1,1.25\n" };
  const contract = { version: 2 as const, supplier: "Fixture supplier", unit: "each", currency: "USD" as const,
    before: { sku: "sku", price: "unit_price" }, after: { sku: "sku", price: "unit_price" }, rowLimit: 5 };
  const normalized = compareOrderExports(acceptedFiles, "USD", contract);
  orders.create({ ...terms, id: "report-malformed-contract", catalog: {
    before: normalized.before, after: normalized.after, maxDirectCostAud: "8", currency: "USD", contract,
  } });
  db.prepare("UPDATE bank_report_orders SET catalogContract=? WHERE id=?").run("{malformed", "report-malformed-contract");
  expect(() => orders.get("report-malformed-contract")).not.toThrow();
  expect(orders.get("report-malformed-contract")?.catalogEvidence).toMatchObject({
    contractStatus: "mismatch", objective: null, artifactStatus: "unavailable",
  });
});

it("replays a legacy semantic match without claiming an unavailable raw-input hash", () => {
  const acceptedFiles = { before: "sku,unit_price\nSKU-1,1.00\n", after: "sku,unit_price\nSKU-1,1.25\n" };
  const normalized = compareOrderExports(acceptedFiles, "USD");
  const accepted = orders.create({ ...terms, catalog: { before: normalized.before, after: normalized.after,
    maxDirectCostAud: "8", currency: "USD", acceptedInputs: acceptedFiles } });
  db.exec("ALTER TABLE bank_report_orders DROP COLUMN catalogInputHash");
  reopen();

  const equivalentFiles = { ...acceptedFiles, before: "sku,unit_price\nSKU-1,1.00\n\n" };
  const equivalent = compareOrderExports(equivalentFiles, "USD");
  const replay = orders.create({ ...terms, catalog: { before: equivalent.before, after: equivalent.after,
    maxDirectCostAud: "8", currency: "USD", acceptedInputs: equivalentFiles } });
  expect(replay.id).toBe(accepted.id);
  expect(replay.catalog?.inputFingerprint).toBe(accepted.catalog?.inputFingerprint);
  expect(replay.catalog?.acceptedInputHash).toBeNull();
});

it("rejects empty, oversized, formula-like, mixed-unit and duplicate supplier input", () => {
  const after = "sku,unit_price\nSKU-1,1.25\n";
  expect(() => compareOrderExports({ before: "", after }, "USD")).toThrow("item rows");
  expect(() => compareOrderExports({ before: "sku,unit_price\n", after }, "USD")).toThrow("item rows");
  expect(() => compareOrderExports({ before: `sku,unit_price\n${"X".repeat(256 * 1024)}\n`, after }, "USD"))
    .toThrow("256 KB");
  expect(() => compareOrderExports({ before: 'sku,unit_price\n=HYPERLINK("https://bad.example",1),1.00\n', after }, "USD"))
    .toThrow("invalid SKU");
  expect(() => compareOrderExports({ before: "sku,unit_price\nSKU-1,=1+1\n", after }, "USD"))
    .toThrow("unit price");
  expect(() => compareOrderExports({ before: "sku,unit_price\nSKU-1,1.00 kg\n", after }, "USD"))
    .toThrow("unit price");
  expect(() => compareOrderExports({ before: "sku,unit_price\nSKU-1,1.00\nSKU-1,1.25\n", after }, "USD"))
    .toThrow("duplicate SKU");
  expect(() => catalogCurrency("EUR")).toThrow("Choose USD or AUD");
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
  job.state = { state: "succeeded", output: null };
  await expect(orders.deliver(terms.id, connector)).rejects.toThrow("verified catalog report");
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
  const duplicates = await Promise.all([orders.deliver(terms.id, connector), orders.deliver(terms.id, connector)]);
  expect(duplicates).toEqual([orders.get(terms.id), orders.get(terms.id)]);
  expect(duplicates[0]).toMatchObject({
    state: "delivered", deliveryReceipt: "fixture-receipt-001", jobId: queued.jobId,
  });
  expect([...delivered.values()]).toEqual([{
    idempotencyKey: expect.any(String), recipient: terms.recipient, artifact: catalogArtifact,
  }]);
  reopen();
  const attemptsBeforeReplay = attempts.length;
  expect(await orders.deliver(terms.id, connector)).toEqual(duplicates[0]);
  expect(attempts).toHaveLength(attemptsBeforeReplay);
});

it("holds supplier delivery when the accepted comparison contract changes across restart", async () => {
  const acceptedFiles = { before: "sku,unit_price\nSKU-1,1.00\n", after: "sku,unit_price\nSKU-1,1.25\n" };
  const contract = { version: 2 as const, supplier: "Fixture supplier", unit: "each", currency: "USD" as const,
    before: { sku: "sku", price: "unit_price" }, after: { sku: "sku", price: "unit_price" }, rowLimit: 5 };
  const normalized = compareOrderExports(acceptedFiles, "USD", contract);
  const input = { ...terms, catalog: { before: normalized.before, after: normalized.after, maxDirectCostAud: "8",
    currency: "USD" as const, contract, acceptedInputs: acceptedFiles } };
  const accepted = orders.create(input);
  const queued = orders.settle(accepted.id, payment);
  if (queued.state !== "queued") throw new Error("Expected the paid supplier report to queue.");

  db.prepare("UPDATE bank_report_orders SET catalogContract=? WHERE id=?")
    .run(JSON.stringify({ ...contract, unit: "case" }), accepted.id);
  reopen();

  const attempts: string[] = [];
  await expect(orders.deliver(accepted.id, {
    id: "contract-integrity-check", mode: "idempotent", async deliver({ artifact }) {
      attempts.push(artifact);
      return { receipt: "fixture-receipt-contract-integrity" };
    },
  })).rejects.toThrow(/contract/i);
  expect(attempts).toEqual([]);
  expect(orders.get(accepted.id)?.state).toBe("queued");
  expect(orders.get(accepted.id)?.catalogEvidence).toMatchObject({ contractStatus: "mismatch", artifactStatus: "unavailable" });
});

it("holds a contracted supplier order when its stored contract and checksum are both removed", async () => {
  const acceptedFiles = { before: "sku,unit_price\nSKU-1,1.00\n", after: "sku,unit_price\nSKU-1,1.25\n" };
  const contract = { version: 2 as const, supplier: "Fixture supplier", unit: "each", currency: "USD" as const,
    before: { sku: "sku", price: "unit_price" }, after: { sku: "sku", price: "unit_price" }, rowLimit: 5 };
  const normalized = compareOrderExports(acceptedFiles, "USD", contract);
  const accepted = orders.create({ ...terms, id: "report-contract-cleared", catalog: {
    before: normalized.before, after: normalized.after, maxDirectCostAud: "8", currency: "USD", contract, acceptedInputs: acceptedFiles,
  } });
  db.prepare("UPDATE bank_report_orders SET catalogContract=NULL, catalogContractSha256=NULL WHERE id=?").run(accepted.id);
  reopen();

  expect(() => orders.settle(accepted.id, payment)).toThrow(/contract/i);
  expect(jobRows.size).toBe(0);
  const attempts: string[] = [];
  await expect(orders.deliver(accepted.id, {
    id: "contract-cleared-check", mode: "idempotent", async deliver({ artifact }) {
      attempts.push(artifact);
      return { receipt: "fixture-contract-cleared-receipt" };
    },
  })).rejects.toThrow(/contract/i);
  expect(attempts).toEqual([]);
  expect(orders.get(accepted.id)?.catalogEvidence).toMatchObject({
    contractStatus: "mismatch", objective: null, artifactStatus: "unavailable",
  });
});

it("does not enqueue a supplier artifact whose accepted checksum changed across restart", () => {
  orders.create({ ...terms, id: "report-artifact-integrity", catalog });
  db.prepare("UPDATE bank_report_orders SET catalogArtifact=? WHERE id=?").run("[]", "report-artifact-integrity");
  reopen();

  expect(() => orders.settle("report-artifact-integrity", payment)).toThrow(/artifact.*checksum/i);
  expect(jobRows.size).toBe(0);
  expect(orders.get("report-artifact-integrity")?.state).toBe("paid");
  expect(orders.get("report-artifact-integrity")?.catalogEvidence).toMatchObject({
    artifactStatus: "unavailable", expectedChangeCount: 0,
  });
});

it("does not re-pin changed supplier bytes when an accepted checksum is cleared before restart", () => {
  orders.create({ ...terms, id: "report-cleared-checksum", catalog });
  db.prepare("UPDATE bank_report_orders SET catalogArtifact=?, catalogArtifactSha256=NULL WHERE id=?")
    .run("[]", "report-cleared-checksum");
  reopen();

  expect(() => orders.settle("report-cleared-checksum", payment)).toThrow(/artifact.*checksum/i);
  expect(jobRows.size).toBe(0);
  expect(orders.get("report-cleared-checksum")?.catalogEvidence).toMatchObject({
    expectedArtifactSha256: null, artifactStatus: "unavailable", expectedChangeCount: 0,
  });
});

it("holds tampered legacy supplier records on their first checksum schema upgrade", () => {
  const acceptedFiles = { before: "sku,unit_price\nSKU-1,1.00\n", after: "sku,unit_price\nSKU-1,1.25\n" };
  const contract = { version: 2 as const, supplier: "Fixture supplier", unit: "each", currency: "USD" as const,
    before: { sku: "sku", price: "unit_price" }, after: { sku: "sku", price: "unit_price" }, rowLimit: 5 };
  const normalized = compareOrderExports(acceptedFiles, "USD", contract);
  const accepted = orders.create({ ...terms, id: "report-legacy-unpinned", catalog: {
    before: normalized.before, after: normalized.after, maxDirectCostAud: "8", currency: "USD", contract, acceptedInputs: acceptedFiles,
  } });
  db.exec("ALTER TABLE bank_report_orders DROP COLUMN catalogArtifactSha256");
  db.exec("ALTER TABLE bank_report_orders DROP COLUMN catalogContractSha256");
  db.prepare("UPDATE bank_report_orders SET catalogArtifact=? WHERE id=?").run("[]", accepted.id);
  reopen();

  expect(() => orders.settle(accepted.id, payment)).toThrow(/artifact.*checksum/i);
  expect(jobRows.size).toBe(0);
  expect(orders.get(accepted.id)?.catalogEvidence).toMatchObject({
    expectedArtifactSha256: null, contractStatus: "mismatch", artifactStatus: "unavailable", expectedChangeCount: 0,
  });
});

it("keeps legacy contractless supplier evidence unavailable after the checksum schema upgrade", () => {
  orders.create({ ...terms, id: "report-legacy-no-contract", catalog });
  db.exec("ALTER TABLE bank_report_orders DROP COLUMN catalogArtifactSha256");
  db.exec("ALTER TABLE bank_report_orders DROP COLUMN catalogContractSha256");
  reopen();

  expect(() => orders.settle("report-legacy-no-contract", payment)).toThrow(/artifact.*checksum/i);
  expect(jobRows.size).toBe(0);
  expect(orders.get("report-legacy-no-contract")?.catalogEvidence).toMatchObject({
    expectedArtifactSha256: null, contractStatus: "mismatch", artifactStatus: "unavailable",
  });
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
