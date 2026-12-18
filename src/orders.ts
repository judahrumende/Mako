import { bankAccountFingerprint, type BankStatementEntry, type BankStatements } from "./bank-reconciliation.js";
import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { audCents, readFinancePayments, withFinance, withFinanceDatabase, type BankDetails, type financeStore } from "./manual-finance.js";
import { exactPayment } from "./payment-evidence.js";
import { AgreementReview, requireReportAgreement, requireReportSources } from "./sales-agreement.js";
import { MandateError, requireDispatch } from "./operating-mandate.js";
import { jobResolvedByOwner, type Job } from "./state/jobs.js";
import { supplierReport } from "./skills/supplier-report.js";
import type { SupplierReport } from "./skills/supplier-accuracy.js";
import { catalogCurrency, compareOrderCatalog, supplierContract, type CatalogCurrency, type SupplierContract } from "./skills/catalog-report.js";

const manualConnectorId = "manual";

export interface ReportOrderInput {
  id: string;
  optedIn: boolean;
  recipient: string;
  amountAud: string;
  prompt: string;
  catalog?: { before: string; after: string; maxDirectCostAud: string; currency?: CatalogCurrency; contract?: SupplierContract; sourceDigest?: string };
}

export interface OrderJobs {
  /** Atomically create one job per key or return the existing job ID. Reject a changed prompt. */
  enqueue(key: string, prompt: string, verifiedOutput?: string): string;
  get(id: string): (Pick<Job, "state" | "output"> & Partial<Pick<Job, "error" | "failureKind" | "resolution">>) | undefined;
}

export function requireCurrentReportJob(artifact: string, job: ReturnType<OrderJobs["get"]>) {
  if (!job || job.state !== "succeeded" ||
      jobResolvedByOwner({ ...job, error: job.error ?? null }) || job.output !== artifact) {
    throw new Error("The current successful report output does not match the verified catalog report.");
  }
}

export interface ReportDelivery {
  /** Pins retries to the same connector, account and idempotency namespace. */
  id: string;
  mode: "idempotent";
  /**
   * Atomically deduplicate by key, including concurrent calls and lost responses.
   * A replay with the same payload returns the original durable receipt.
   * A key with a different payload must be rejected without delivering.
   */
  deliver(input: {
    idempotencyKey: string;
    recipient: string;
    artifact: string;
    audit?: SupplierReport;
  }): Promise<{ receipt: string }>;
}

type Terms = Omit<ReportOrderInput, "optedIn" | "catalog" | "amountAud"> & { invoiceId: string; amountCents: number };
type CatalogTerms = { inputFingerprint: string; maxDirectCostCents: number; projectedContributionCents: number; currency: CatalogCurrency; contract?: SupplierContract };
type Progress =
  | { state: "awaiting_payment" }
  | { state: "reversed" }
  | { state: "paid"; blocker?: string }
  | { state: "queued"; jobId: string }
  | { state: "delivering"; jobId: string; connectorId: string }
  | { state: "delivered"; jobId: string; connectorId: string; deliveryReceipt: string };

export type ReportOrder = Terms & Progress & { bank: BankDetails; catalog?: CatalogTerms; cardReference?: string };
export type CatalogExport = {
  orderId: string; recipient: string; inputFingerprint: string; format?: "json" | "csv" | "printable";
};
type PaymentStatus = { state: "paid" | "reversed" | "awaiting"; cardReference?: string };

type OrderRow = Terms & {
  paid: number;
  bankName: string;
  bankBsb: string;
  bankAccount: string;
  jobId: string | null;
  deliveryKey: string;
  connectorId: string | null;
  artifact: string | null;
  deliveryReceipt: string | null;
  catalogFingerprint: string | null;
  catalogArtifact: string | null;
  maxDirectCostCents: number | null;
  catalogCurrency: CatalogCurrency;
  catalogContract: string | null;
  catalogBefore: string | null;
  catalogAfter: string | null;
  catalogSourceDigest: string | null;
  deliveryDigest: string | null;
};

type NewCatalogFields = "catalogCurrency" | "catalogContract" | "catalogBefore" | "catalogAfter" | "catalogSourceDigest" | "deliveryDigest";
type SavedOrderRow = Omit<OrderRow, NewCatalogFields> & Partial<Pick<OrderRow, NewCatalogFields>>;

function hasCatalog(order: SavedOrderRow): order is SavedOrderRow & { catalogArtifact: string } {
  if (order.catalogArtifact !== null) return true;
  if (order.catalogFingerprint || order.catalogBefore || order.catalogAfter || order.catalogContract || order.catalogSourceDigest ||
      order.maxDirectCostCents !== null || order.deliveryDigest) throw new Error("Review the missing catalog report.");
  return false;
}

function auditFor(order: SavedOrderRow, artifact: string) {
  if (!order.catalogBefore || !order.catalogAfter || !order.catalogFingerprint) {
    throw new Error("Review and resubmit the original approved exports. Source evidence is incomplete.");
  }
  return supplierReport({ orderId: order.id, currency: catalogCurrency(order.catalogCurrency),
    contract: supplierContract(order.catalogContract ? JSON.parse(order.catalogContract) : undefined),
    before: order.catalogBefore, after: order.catalogAfter, fingerprint: order.catalogFingerprint, artifact });
}

/** Recompute the approved comparison before releasing or executing paid work. */
export function requireApprovedCatalog(order: {
  catalogArtifact: string | null; catalogFingerprint: string | null;
  catalogBefore: string | null; catalogAfter: string | null;
  catalogCurrency: CatalogCurrency; catalogContract: string | null;
}) {
  if (order.catalogArtifact === null && !order.catalogFingerprint && !order.catalogBefore &&
      !order.catalogAfter && !order.catalogContract) return;
  try {
    if (!order.catalogBefore || !order.catalogAfter || !order.catalogFingerprint) throw new Error();
    const contract = supplierContract(order.catalogContract ? JSON.parse(order.catalogContract) : undefined);
    const comparison = compareOrderCatalog(order.catalogBefore, order.catalogAfter, order.catalogCurrency, contract);
    if (comparison.fingerprint !== order.catalogFingerprint || comparison.artifact !== order.catalogArtifact) throw new Error();
  } catch {
    throw new AgreementReview("Review the approved catalog inputs and report before releasing work.");
  }
}

function deliveryDigest(order: SavedOrderRow, audit: SupplierReport) {
  return createHash("sha256").update(JSON.stringify([order.recipient, order.catalogArtifact, audit])).digest("hex");
}

function pinnedReport(order: SavedOrderRow) {
  if (!order.artifact || order.artifact !== order.catalogArtifact) {
    throw new Error("Pinned delivery does not match the verified catalog report.");
  }
  const report = auditFor(order, order.artifact);
  if (order.deliveryDigest && order.deliveryDigest !== deliveryDigest(order, report.audit)) throw new Error("The reserved report has changed.");
  return { ...report, artifact: order.artifact };
}

function orderView(row: SavedOrderRow, payment: PaymentStatus): ReportOrder {
  const { id, recipient, amountCents, prompt, invoiceId,
    jobId, connectorId, deliveryReceipt } = row;
  const { catalogFingerprint, maxDirectCostCents } = row;
  const terms = {
    id, recipient, amountCents, prompt, invoiceId,
    ...(payment.cardReference && { cardReference: payment.cardReference }),
    bank: { name: row.bankName, bsb: row.bankBsb, accountNumber: row.bankAccount },
    ...(catalogFingerprint !== null && maxDirectCostCents !== null && { catalog: {
      inputFingerprint: catalogFingerprint, maxDirectCostCents, currency: row.catalogCurrency ?? "USD",
      ...(row.catalogContract && { contract: supplierContract(JSON.parse(row.catalogContract)) }),
      projectedContributionCents: amountCents - maxDirectCostCents,
    } }),
  };
  if (payment.state === "reversed") return { ...terms, state: "reversed" };
  if (payment.state === "awaiting") return { ...terms, state: "awaiting_payment" };
  if (jobId === null) return { ...terms, state: "paid" };
  const queued = { ...terms, jobId };
  if (connectorId === null) return { ...queued, state: "queued" };
  const delivering = { ...queued, connectorId };
  if (deliveryReceipt === null) return { ...delivering, state: "delivering" };
  return { ...delivering, state: "delivered", deliveryReceipt };
}

function paymentProjection(agent: string, finance: Pick<ReturnType<typeof financeStore>, "cardRoutes" | "orderPayments" | "orderReversals">) {
  const now = Date.now();
  const routes = new Map(finance.cardRoutes(agent).map(route => [route.reference, route.merchantReference]));
  const payments = finance.orderPayments(agent, now);
  const reversed = finance.orderReversals(agent, now);
  return (order: Pick<Terms, "invoiceId" | "amountCents">): PaymentStatus => ({
    cardReference: routes.get(order.invoiceId),
    state: reversed.has(order.invoiceId) ? "reversed" :
      exactPayment(payments, { agent, reference: order.invoiceId, amountCents: order.amountCents }) ? "paid" : "awaiting",
  });
}

type ReportReference = Pick<OrderRow, "id" | "invoiceId" | "amountCents" | "jobId"> & { delivering: number };
const reportFields = "id, invoiceId, amountCents, jobId, connectorId IS NOT NULL AS delivering";

function verifyReference(agent: string, { id, invoiceId, jobId }: ReportReference) {
  if (invoiceId !== orderInvoiceId(agent, id) || (jobId !== null && jobId !== invoiceId)) {
    throw new Error("Unverified report identity.");
  }
}

export function reportEvidence(db: Database.Database, agent: string, invoiceId: string) {
  const row = db.prepare<[string], ReportReference & { delivered: number }>(
    `SELECT ${reportFields}, deliveryReceipt IS NOT NULL AS delivered FROM bank_report_orders WHERE invoiceId=?`).get(invoiceId);
  if (!row) return;
  verifyReference(agent, row);
  const payment = readFinancePayments(finance => paymentProjection(agent, finance)(row));
  if (!payment) return;
  const source = { source: "bank_report_orders", invoiceId, amountCents: row.amountCents };
  if (payment.state === "reversed") return { ...source, state: "reversed", supersedes: "payment" };
  if (payment.state === "awaiting") return { ...source, state: "awaiting_payment" };
  if (!row.jobId) return { ...source, state: "paid" };
  return { ...source, jobId: row.jobId, state: row.delivered ? "delivered" : row.delivering ? "delivering" : "queued" };
}

export function openReportCommitments(db: Database.Database, agent: string, before?: string) {
  type Commitment = Pick<ReportReference, "invoiceId" | "amountCents"> & (
    Extract<Progress, { state: "awaiting_payment" | "paid" | "queued" }> | { state: "delivering"; jobId: string });
  const commitments: Commitment[] = [];
  const payment = readFinancePayments(finance => paymentProjection(agent, finance));
  if (!payment) throw new Error("Report payment evidence unavailable.");
  const records = db.prepare<[string | null, string | null], ReportReference>(`
    SELECT ${reportFields} FROM bank_report_orders
    WHERE deliveryReceipt IS NULL AND (? IS NULL OR invoiceId < ?) ORDER BY invoiceId DESC`);
  for (const row of records.iterate(before ?? null, before ?? null)) {
    const { invoiceId, amountCents, jobId } = row;
    verifyReference(agent, row);
    const { state } = payment(row);
    if (state === "reversed") continue;
    if (commitments.length === 20) return { commitments, next: commitments.at(-1)?.invoiceId };
    if (state === "awaiting") commitments.push({ invoiceId, amountCents, state: "awaiting_payment" });
    else if (!jobId) commitments.push({ invoiceId, amountCents, state: "paid" });
    else commitments.push({ invoiceId, amountCents, jobId, state: row.delivering ? "delivering" : "queued" });
  }
  return { commitments };
}

export function readOrderStore(db: Database.Database, agent: string) {
  const exists = Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='bank_report_orders'").get());
  function project(rows: SavedOrderRow[]) {
    if (!rows.length) return [];
    const payment = readFinancePayments(finance => paymentProjection(agent, finance));
    return rows.map(order => orderView(order, payment?.(order) ?? { state: "awaiting" }));
  }
  return {
    deliveryEvidence(id: string, recipient: string) {
      const row = exists && db.prepare<[string], SavedOrderRow>("SELECT * FROM bank_report_orders WHERE id=?").get(id);
      if (!row || row.recipient !== recipient || !row.deliveryReceipt || !row.connectorId) return null;
      if (hasCatalog(row)) pinnedReport(row);
      return { receipt: row.deliveryReceipt, connectorId: row.connectorId, revision: row.deliveryDigest ?? null };
    },
    verifiedReport(id: string, recipient: string, fingerprint: string | null, state: "delivering" | "delivered",
      getJob?: OrderJobs["get"]) {
      const row = exists && db.prepare<[string], SavedOrderRow>("SELECT * FROM bank_report_orders WHERE id=?").get(id);
      if (!row || (state === "delivering" && row.connectorId !== manualConnectorId) || row.recipient !== recipient ||
          !fingerprint || row.catalogFingerprint !== fingerprint ||
          project([row])[0].state !== state) throw new AgreementReview("Review the reserved report and active payment.");
      requireReportSources(agent, row);
      const report = pinnedReport(row);
      if (state === "delivering") requireCurrentReportJob(report.artifact, row.jobId ? getJob?.(row.jobId) : undefined);
      return report;
    },
    reviewCatalog(invoiceId: string, output: Job["output"]) {
      const row = exists && db.prepare<[string], SavedOrderRow>("SELECT * FROM bank_report_orders WHERE invoiceId=?").get(invoiceId);
      if (!row || invoiceId !== orderInvoiceId(agent, row.id)) return "The original order could not be verified.";
      if (row.deliveryReceipt) return "delivered";
      if (row.jobId !== invoiceId || !output || output !== row.catalogArtifact ||
          (row.artifact !== null && row.artifact !== output)) return "No successful report matches the approved comparison.";
      if (!row.catalogBefore || !row.catalogAfter) return "An approved file is missing. Restore both original exports.";
      requireReportAgreement(agent, row);
      try {
        const audit = auditFor(row, output);
        if (row.deliveryDigest && row.deliveryDigest !== deliveryDigest(row, audit.audit)) return "The reserved report cannot be verified.";
      } catch {
        return "The files or results no longer match the approved comparison. Check the original exports.";
      }
      const payment = readFinancePayments(finance => paymentProjection(agent, finance)(row));
      return payment?.state === "paid" ? "verified" : "No active payment could be verified.";
    },
    deliveredCatalog(input: CatalogExport) {
      const row = exists && db.prepare<[string], SavedOrderRow>("SELECT * FROM bank_report_orders WHERE id=?").get(input.orderId);
      if (!row || row.recipient !== input.recipient || row.catalogFingerprint !== input.inputFingerprint ||
          !row.artifact || row.artifact !== row.catalogArtifact || project([row])[0].state !== "delivered") return;
      requireReportSources(agent, row);
      const { audit } = pinnedReport(row);
      if (input.format === "csv" || input.format === "printable") return audit[input.format];
      return row.artifact;
    },
    get(id: string) {
      const row = exists && db.prepare<[string], SavedOrderRow>("SELECT * FROM bank_report_orders WHERE id=?").get(id);
      return row ? project([row])[0] : undefined;
    },
    list: () => exists
      ? project(db.prepare<[], SavedOrderRow>("SELECT * FROM bank_report_orders ORDER BY rowid DESC").all()) : [],
  };
}

function orderInvoiceId(agent: string, id: string) {
  return `AP${createHash("sha256").update(JSON.stringify([agent, id])).digest("hex").slice(0, 14).toUpperCase()}`;
}

export function verifyOrderOwnership(db: Database.Database, agent: string) {
  db.prepare(`
    SELECT recipient, amountCents, prompt, bankName, bankBsb, bankAccount,
           paid, jobId, deliveryKey, connectorId, artifact, deliveryReceipt, catalogFingerprint,
           catalogArtifact, maxDirectCostCents
    FROM bank_report_orders LIMIT 0
  `);
  const orders = db.prepare<[], Pick<Terms, "id" | "invoiceId">>("SELECT id, invoiceId FROM bank_report_orders");
  for (const { id, invoiceId } of orders.iterate()) {
    if (typeof id !== "string" || invoiceId !== orderInvoiceId(agent, id)) {
      throw new Error("Report order does not belong to its agent.");
    }
  }
}

function orderTerms(input: ReportOrderInput, agent: string): Terms {
  if (input.optedIn !== true) throw new Error("The report customer must opt in before ordering.");
  const { id, prompt } = input;
  const recipient = input.recipient.trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id)) throw new Error("Invalid report order ID.");
  if (!recipient || recipient.length > 512) throw new Error("Supply a report recipient of up to 512 characters.");
  if (!prompt.trim() || prompt.length > 4_000) throw new Error("Report prompt must be 1 to 4,000 characters.");
  const amountCents = audCents(input.amountAud);
  const invoiceId = orderInvoiceId(agent, id);
  return { id, recipient, amountCents, prompt, invoiceId };
}

export function createOrderStore(db: Database.Database, agent: string, jobs: OrderJobs) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS bank_report_orders (
      id TEXT PRIMARY KEY NOT NULL,
      recipient TEXT NOT NULL,
      amountCents INTEGER NOT NULL,
      prompt TEXT NOT NULL,
      invoiceId TEXT UNIQUE NOT NULL,
      bankName TEXT NOT NULL,
      bankBsb TEXT NOT NULL,
      bankAccount TEXT NOT NULL,
      paid INTEGER NOT NULL DEFAULT 0,
      jobId TEXT UNIQUE,
      deliveryKey TEXT UNIQUE NOT NULL,
      connectorId TEXT,
      artifact TEXT,
      deliveryReceipt TEXT,
      catalogFingerprint TEXT,
      catalogArtifact TEXT,
      maxDirectCostCents INTEGER,
      catalogCurrency TEXT NOT NULL DEFAULT 'USD' CHECK(catalogCurrency IN ('USD','AUD')),
      catalogContract TEXT,
      catalogBefore TEXT,
      catalogAfter TEXT,
      CHECK (jobId IS NULL OR paid = 1),
      CHECK ((connectorId IS NULL) = (artifact IS NULL)),
      CHECK (artifact IS NULL OR jobId IS NOT NULL),
      CHECK (deliveryReceipt IS NULL OR artifact IS NOT NULL)
    )
  `);
  if (!db.prepare<[], { name: string }>("PRAGMA table_info(bank_report_orders)").all().some(column => column.name === "catalogCurrency")) {
    db.exec("ALTER TABLE bank_report_orders ADD COLUMN catalogCurrency TEXT NOT NULL DEFAULT 'USD' CHECK(catalogCurrency IN ('USD','AUD'))");
  }
  for (const column of ["catalogContract", "catalogBefore", "catalogAfter", "catalogSourceDigest", "deliveryDigest"]) {
    if (!db.prepare<[], { name: string }>("PRAGMA table_info(bank_report_orders)").all().some(field => field.name === column)) {
      db.exec(`ALTER TABLE bank_report_orders ADD COLUMN ${column} TEXT`);
    }
  }
  const find = db.prepare<[string], OrderRow>("SELECT * FROM bank_report_orders WHERE id = ?");
  const insert = db.prepare<[Omit<OrderRow, "paid" | "jobId" | "connectorId" | "artifact" | "deliveryReceipt" | "deliveryDigest">]>(`
    INSERT INTO bank_report_orders (id, recipient, amountCents, prompt, invoiceId, bankName, bankBsb, bankAccount, deliveryKey,
      catalogFingerprint, catalogArtifact, maxDirectCostCents, catalogCurrency, catalogContract, catalogBefore, catalogAfter, catalogSourceDigest)
    VALUES (@id, @recipient, @amountCents, @prompt, @invoiceId, @bankName, @bankBsb, @bankAccount, @deliveryKey,
      @catalogFingerprint, @catalogArtifact, @maxDirectCostCents, @catalogCurrency, @catalogContract, @catalogBefore, @catalogAfter, @catalogSourceDigest)
    ON CONFLICT(id) DO NOTHING
  `);

  function requireOrder(id: string): OrderRow {
    const row = find.get(id);
    if (!row) throw new Error(`Unknown report order: ${id}`);
    return row;
  }

  function paymentState(order: OrderRow, finance?: ReturnType<typeof financeStore>): PaymentStatus {
    return finance ? paymentProjection(agent, finance)(order) : withFinance(store => paymentProjection(agent, store)(order));
  }

  function bankInvoices() {
    return db.prepare<[], { id: string; reference: string; amountCents: number; bankBsb: string; bankAccount: string }>(
      "SELECT id, invoiceId AS reference, amountCents, bankBsb, bankAccount FROM bank_report_orders").all();
  }

  function reconcile(entries: BankStatementEntry[], settlement: "supervised" | "unattended" = "supervised") {
    const invoices = bankInvoices();
    const results = withFinance(finance => finance.reconcileBankStatement(agent, invoices, entries, settlement));
    for (const result of results) {
      if (result.outcome !== "matched") continue;
      const invoice = invoices.find(row => row.reference === result.reference);
      if (invoice && withFinance(finance => finance.exactPayment({ reference: invoice.reference, agent, amountCents: invoice.amountCents }))) {
        enqueue(invoice.id);
      }
    }
    return results;
  }

  function enqueue(id: string): ReportOrder {
    return withFinanceDatabase((financeDb, finance) => financeDb.transaction(() => {
      const order = requireOrder(id);
      const payment = paymentState(order, finance);
      if (payment?.state !== "paid") throw new Error("Confirm the bank payment before queuing.");
      db.prepare("UPDATE bank_report_orders SET paid = 1 WHERE id = ? AND paid = 0").run(id);
      if (!order.jobId) {
        requireReportAgreement(agent, order);
        requireApprovedCatalog(order);
        try {
          if (order.catalogArtifact !== null) requireDispatch(agent, { auditCents: order.amountCents });
          else requireDispatch(agent);
        } catch (error) {
          if (!(error instanceof MandateError)) throw error;
          return { ...orderView(order, payment), state: "paid" as const, blocker: error.message };
        }
        const jobId = jobs.enqueue(order.invoiceId, order.prompt, order.catalogArtifact ?? undefined);
        if (jobId !== order.invoiceId) throw new Error("The job identity does not match the report invoice.");
        db.prepare("UPDATE bank_report_orders SET jobId = ? WHERE id = ? AND jobId IS NULL").run(jobId, id);
      }
      return orderView(requireOrder(id), payment);
    }).immediate());
  }

  const prepareDelivery = db.transaction((id: string, connectorId: string, finance: ReturnType<typeof financeStore>) => {
    const order = requireOrder(id);
    if (paymentState(order, finance).state !== "paid") throw new Error("The invoice has no active bank payment.");
    requireReportAgreement(agent, order);
    if (order.connectorId !== null && order.connectorId !== connectorId) {
      throw new Error("Delivery must resume with the original connector ID.");
    }
    if (order.artifact !== null) {
      const report = hasCatalog(order) ? pinnedReport(order) : undefined;
      if (report && !order.deliveryReceipt) requireCurrentReportJob(report.artifact, order.jobId ? jobs.get(order.jobId) : undefined);
      const legacyConnectorRetry = !order.deliveryDigest && connectorId !== manualConnectorId;
      return { ...order, audit: legacyConnectorRetry ? undefined : report?.audit, accuracy: report?.accuracy };
    }
    const report = hasCatalog(order) ? auditFor(order, order.catalogArtifact) : undefined;
    const job = order.jobId ? jobs.get(order.jobId) : undefined;
    if (job?.state !== "succeeded") throw new Error("Only a successful report job can be delivered.");
    if (order.catalogArtifact !== null) requireCurrentReportJob(order.catalogArtifact, job);
    const artifact = job.output;
    if (order.catalogArtifact !== null && artifact !== order.catalogArtifact) {
      throw new Error("Job output does not match the verified catalog report.");
    }
    if (!artifact?.trim() || artifact.includes("\0") || Buffer.byteLength(artifact) > 64 * 1024) {
      throw new Error("The successful job must provide a non-empty text report up to 64 KiB.");
    }
    db.prepare("UPDATE bank_report_orders SET connectorId = ?, artifact = ?, deliveryDigest = ? WHERE id = ?")
      .run(connectorId, artifact, report ? deliveryDigest(order, report.audit) : null, id);
    return { ...order, connectorId, artifact, audit: report?.audit, accuracy: report?.accuracy };
  });
  const prepareWithPayment = (id: string, connectorId: string) =>
    withFinanceDatabase((financeDb, finance) => financeDb.transaction(() => prepareDelivery.immediate(id, connectorId, finance)).immediate());

  function recordReceipt(id: string, connectorId: string, receipt: string): ReportOrder {
    if (typeof receipt !== "string" || !receipt.trim() || receipt.length > 512) {
      throw new Error("Supply a non-empty delivery receipt of up to 512 characters.");
    }
    db.prepare(`UPDATE bank_report_orders SET deliveryReceipt = ?
      WHERE id = ? AND connectorId = ? AND deliveryReceipt IS NULL`).run(receipt, id, connectorId);
    const order = requireOrder(id);
    if (order.connectorId !== connectorId) throw new Error("Delivery must use the original connector ID.");
    if (order.deliveryReceipt !== receipt) throw new Error("Conflicting receipts for one report delivery.");
    return orderView(order, paymentState(order));
  }

  return {
    ...readOrderStore(db, agent),
    create(input: ReportOrderInput): ReportOrder {
      const terms = orderTerms(input, agent);
      const catalog = input.catalog;
      const currency = catalogCurrency(catalog?.currency);
      const contract = supplierContract(catalog?.contract);
      const catalogContract = contract ? JSON.stringify(contract) : null;
      let maxDirectCostCents: number | null = null;
      let catalogFingerprint: string | null = null;
      let catalogArtifact: string | null = null;
      if (catalog) {
        const cost = audCents(catalog.maxDirectCostAud, 0);
        if (cost >= terms.amountCents) {
          throw new Error("The order price must exceed the declared direct-cost ceiling.");
        }
        const { fingerprint, artifact } = compareOrderCatalog(catalog.before, catalog.after, currency, contract);
        catalogFingerprint = fingerprint;
        catalogArtifact = artifact;
        maxDirectCostCents = cost;
      }
      if (!find.get(terms.id)) {
        if (catalog) requireDispatch(agent, { auditCents: terms.amountCents });
        else requireDispatch(agent);
        const bank = withFinance(finance => finance.bank());
        if (!bank) throw new Error("Enter your Westpac deposit details before creating invoices.");
        insert.run({ ...terms, bankName: bank.name, bankBsb: bank.bsb, bankAccount: bank.accountNumber,
          deliveryKey: `archipelago-report-${randomUUID()}`, catalogFingerprint, catalogArtifact, maxDirectCostCents, catalogCurrency: currency, catalogContract,
          catalogBefore: catalog?.before ?? null, catalogAfter: catalog?.after ?? null, catalogSourceDigest: catalog?.sourceDigest ?? null });
      }
      const order = requireOrder(terms.id);
      if (order.amountCents !== terms.amountCents ||
          order.recipient !== terms.recipient || order.prompt !== terms.prompt ||
          order.catalogFingerprint !== catalogFingerprint || order.catalogArtifact !== catalogArtifact ||
          (order.catalogSourceDigest !== null && order.catalogSourceDigest !== catalog?.sourceDigest) ||
          order.maxDirectCostCents !== maxDirectCostCents || order.catalogCurrency !== currency || order.catalogContract !== catalogContract) {
        throw new Error("Report order ID already exists with different terms.");
      }
      if (catalog && (order.catalogBefore !== catalog.before || order.catalogAfter !== catalog.after ||
          order.catalogSourceDigest !== (catalog.sourceDigest ?? null))) {
        const source = catalog.sourceDigest ?? null;
        requireReportSources(agent, { ...order, catalogSourceDigest: source });
        db.prepare(`UPDATE bank_report_orders SET catalogBefore=?, catalogAfter=?, catalogSourceDigest=?
          WHERE id=?`).run(catalog.before, catalog.after, source, terms.id);
      }
      return orderView(order, paymentState(order));
    },
    awaitingDelivery(): ReportOrder[] {
      return withFinance(finance => {
        const payment = paymentProjection(agent, finance);
        return db.prepare<[string], OrderRow>(`SELECT * FROM bank_report_orders WHERE jobId IS NOT NULL
        AND catalogArtifact IS NOT NULL AND deliveryReceipt IS NULL AND connectorId IS NOT ?
        ORDER BY rowid`).all(manualConnectorId).map(order => orderView(order, payment(order)))
          .filter(order => order.state !== "reversed" && order.state !== "awaiting_payment");
      });
    },
    reconcileBankStatement(entries: BankStatementEntry[]) {
      return reconcile(entries);
    },
    reconcileVerifiedBankStatement(provider: BankStatements, ids: string[]) {
      if (!Array.isArray(ids) || ids.length > 1000) throw new Error("Import at most 1,000 bank entries.");
      const invoices = bankInvoices();
      const entries = ids.map(id => {
        const row = provider.read(id);
        if (!row || row.statementId.trim().toUpperCase() !== id.trim().toUpperCase() || row.currency !== "AUD") {
          throw new Error("No matching verified AUD bank statement.");
        }
        const invoice = invoices.find(item => item.reference === row.reference);
        if (!invoice || row.destination !== bankAccountFingerprint(invoice.bankBsb, invoice.bankAccount)) {
          throw new Error("Bank statement account does not match the invoice account.");
        }
        return row;
      });
      return reconcile(entries, "unattended");
    },
    settle(id: string, payment: { statementId: string; amountCents: number; receivedAt: number }): ReportOrder {
      const order = requireOrder(id);
      if (payment.amountCents !== order.amountCents) throw new Error("The Westpac deposit must match the invoice total.");
      withFinance(finance => finance.confirm({ ...payment, agent, reference: order.invoiceId }));
      return enqueue(id);
    },
    reverse(id: string, reason: string): ReportOrder {
      const order = requireOrder(id);
      withFinance(finance => finance.reverse(order.invoiceId, agent, reason));
      return orderView(order, { state: "reversed" });
    },
    enqueue,
    prepareManualDelivery(id: string) {
      const existing = requireOrder(id);
      if (!existing.deliveryReceipt) {
        if (existing.catalogArtifact !== null) requireDispatch(agent, { auditCents: existing.amountCents });
        else requireDispatch(agent);
      }
      const connectorId = existing.catalogArtifact === null ? existing.connectorId ?? manualConnectorId : manualConnectorId;
      const order = prepareWithPayment(id, connectorId);
      if (order.deliveryReceipt !== null) throw new Error("This report was already delivered.");
      if (order.artifact === null) throw new Error("No report artifact is ready for delivery.");
      const contract = supplierContract(order.catalogContract ? JSON.parse(order.catalogContract) : undefined);
      return { id, recipient: order.recipient, artifact: order.artifact, contract, audit: order.audit, accuracy: order.accuracy };
    },
    recordManualDelivery(id: string, receipt: string): ReportOrder {
      const order = requireOrder(id);
      if (paymentState(order).state !== "paid") throw new Error("The invoice has no active bank payment.");
      if (order.connectorId === null || (order.catalogArtifact !== null && order.connectorId !== manualConnectorId)) {
        throw new Error("First prepare manual delivery for this order.");
      }
      if (!order.deliveryReceipt && hasCatalog(order)) {
        requireReportSources(agent, order);
        const report = pinnedReport(order);
        requireCurrentReportJob(report.artifact, order.jobId ? jobs.get(order.jobId) : undefined);
      }
      return recordReceipt(id, order.connectorId, receipt);
    },
    async deliver(id: string, connector: ReportDelivery): Promise<ReportOrder> {
      const order = requireOrder(id);
      if (order.deliveryReceipt !== null) return orderView(order, paymentState(order));
      if (order.catalogArtifact === null) throw new Error("Reports without catalog verification require manual review and delivery.");
      if (connector.mode !== "idempotent" || !connector.id.trim() || connector.id === manualConnectorId) {
        throw new Error("Report delivery requires a named connector with durable idempotency.");
      }
      requireDispatch(agent, { auditCents: order.amountCents }, "customerReplies", "outboundContact");
      const prepared = prepareWithPayment(id, connector.id);
      if (prepared.deliveryReceipt !== null) return orderView(prepared, paymentState(prepared));
      if (prepared.artifact === null) throw new Error("No report artifact is ready for delivery.");
      const { receipt } = await connector.deliver({
        idempotencyKey: prepared.deliveryKey, recipient: prepared.recipient, artifact: prepared.artifact,
        audit: prepared.audit,
      });
      return recordReceipt(id, connector.id, receipt);
    },
  };
}
