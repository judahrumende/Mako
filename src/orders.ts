import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { audCents, readFinancePayments, withFinance, withFinanceDatabase, type BankDetails, type financeStore } from "./manual-finance.js";
import { paymentEvidence } from "./payment-evidence.js";
import type { Job } from "./state/jobs.js";
import { catalogCurrency, compareOrderCatalog, supplierContract, type CatalogCurrency, type SupplierContract } from "./skills/catalog-report.js";
import { acceptedSupplierInputHash, compareOrderExports } from "./skills/supplier-export.js";

const manualConnectorId = "manual";

export interface ReportOrderInput {
  id: string;
  optedIn: boolean;
  recipient: string;
  amountAud: string;
  prompt: string;
  catalog?: { before: string; after: string; maxDirectCostAud: string; currency?: CatalogCurrency; contract?: SupplierContract;
    acceptedInputs?: { before: string; after: string } };
}

export interface OrderJobs {
  /** Atomically create one job per key or return the existing job ID. Reject a changed prompt. */
  enqueue(key: string, prompt: string, verifiedOutput?: string): string;
  get(id: string): Pick<Job, "state" | "output"> | undefined;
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
  }): Promise<{ receipt: string }>;
}

type Terms = Omit<ReportOrderInput, "optedIn" | "catalog" | "amountAud"> & { invoiceId: string; amountCents: number };
type CatalogTerms = { inputFingerprint: string; acceptedInputHash: string | null; maxDirectCostCents: number;
  projectedContributionCents: number; currency: CatalogCurrency; contract?: SupplierContract };
type Progress =
  | { state: "awaiting_payment" }
  | { state: "reversed" }
  | { state: "paid" }
  | { state: "queued"; jobId: string }
  | { state: "delivering"; jobId: string; connectorId: string }
  | { state: "delivered"; jobId: string; connectorId: string; deliveryReceipt: string };

export type ReportOrder = Terms & Progress & { bank: BankDetails; catalog?: CatalogTerms; cardReference?: string };
export type CatalogEvidence = {
  contractStatus: "available" | "unavailable" | "mismatch";
  objective: {
    id: "supplier-price-differences-v1";
    supplier: string;
    unit: string;
    currency: CatalogCurrency;
    rowLimit: number;
    schema: readonly ["sku", "beforeCents", "afterCents"];
  } | null;
  inputFingerprint: string;
  acceptedInputHash: string | null;
  expectedArtifactSha256: string | null;
  artifactSha256: string | null;
  artifactStatus: "pending" | "verified" | "mismatch" | "unavailable";
  expectedChangeCount: number | null;
};
export type ReportOrderWithEvidence = ReportOrder & { catalogEvidence?: CatalogEvidence };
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
  catalogInputHash: string | null;
  catalogArtifact: string | null;
  catalogArtifactSha256: string | null;
  catalogContractSha256: string | null;
  maxDirectCostCents: number | null;
  catalogCurrency: CatalogCurrency;
  catalogContract: string | null;
};

type SavedOrderRow = Omit<OrderRow, "catalogCurrency" | "catalogContract" | "catalogArtifactSha256" | "catalogContractSha256"> &
  Partial<Pick<OrderRow, "catalogCurrency" | "catalogContract" | "catalogArtifactSha256" | "catalogContractSha256">>;

function orderView(row: SavedOrderRow, payment: PaymentStatus): ReportOrderWithEvidence {
  const { id, recipient, amountCents, prompt, invoiceId,
    jobId, connectorId, deliveryReceipt } = row;
  const { catalogFingerprint, maxDirectCostCents } = row;
  let expectedArtifact: unknown;
  try { expectedArtifact = row.catalogArtifact === null ? undefined : JSON.parse(row.catalogArtifact); }
  catch { expectedArtifact = undefined; }
  const expectedChangeCount = Array.isArray(expectedArtifact) ? expectedArtifact.length : null;
  const expectedArtifactValid = expectedChangeCount !== null;
  const expectedArtifactSha256 = row.catalogArtifactSha256 ?? null;
  const expectedArtifactMatches = !!row.catalogArtifact && !!expectedArtifactSha256 &&
    createHash("sha256").update(row.catalogArtifact).digest("hex") === expectedArtifactSha256;
  const contractMatches = row.catalogContract == null
    ? row.catalogContractSha256 == null
    : !!row.catalogContractSha256 && createHash("sha256").update(row.catalogContract).digest("hex") === row.catalogContractSha256;
  const validContract = (() => {
    try { return row.catalogContract ? supplierContract(JSON.parse(row.catalogContract)) : undefined; }
    catch { return undefined; }
  })();
  const catalogEvidence: CatalogEvidence | undefined = catalogFingerprint !== null
    ? {
        contractStatus: !contractMatches ? "mismatch" : validContract ? "available" : "unavailable",
        objective: validContract && contractMatches ? {
          id: "supplier-price-differences-v1", supplier: validContract.supplier, unit: validContract.unit,
          currency: validContract.currency, rowLimit: validContract.rowLimit,
          schema: ["sku", "beforeCents", "afterCents"],
        } : null,
        inputFingerprint: catalogFingerprint,
        acceptedInputHash: row.catalogInputHash ?? null,
        expectedArtifactSha256,
        artifactSha256: row.artifact === null ? null : createHash("sha256").update(row.artifact).digest("hex"),
        artifactStatus: !expectedArtifactMatches || !contractMatches ? "unavailable"
          : !expectedArtifactValid ? "unavailable"
          : row.artifact === null ? "pending" : row.artifact === row.catalogArtifact ? "verified" : "mismatch",
        expectedChangeCount,
      }
    : undefined;
  const terms = {
    id, recipient, amountCents, prompt, invoiceId,
    ...(payment.cardReference && { cardReference: payment.cardReference }),
    bank: { name: row.bankName, bsb: row.bankBsb, accountNumber: row.bankAccount },
    ...(catalogFingerprint !== null && maxDirectCostCents !== null && { catalog: {
      inputFingerprint: catalogFingerprint, acceptedInputHash: row.catalogInputHash ?? null,
      maxDirectCostCents, currency: row.catalogCurrency ?? "USD",
      ...(validContract && contractMatches && { contract: validContract }),
      projectedContributionCents: amountCents - maxDirectCostCents,
    } }),
    ...(catalogEvidence && { catalogEvidence }),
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
  return (order: SavedOrderRow): PaymentStatus => {
    const evidence=paymentEvidence(payments,reversed,{agent,reference:order.invoiceId,amountCents:order.amountCents});
    return {cardReference:routes.get(order.invoiceId),state:evidence.reversed?"reversed":evidence.active?"paid":"awaiting"};
  };
}

export function readOrderStore(db: Database.Database, agent: string) {
  const exists = Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='bank_report_orders'").get());
  function project(rows: SavedOrderRow[]) {
    if (!rows.length) return [];
    const payment = readFinancePayments(finance => paymentProjection(agent, finance));
    return rows.map(order => orderView(order, payment?.(order) ?? { state: "awaiting" }));
  }
  return {
    get(id: string) {
      const row = exists && db.prepare<[string], SavedOrderRow>("SELECT * FROM bank_report_orders WHERE id=?").get(id);
      return row ? project([row])[0] : undefined;
    },
    list: () => exists
      ? project(db.prepare<[], SavedOrderRow>("SELECT * FROM bank_report_orders ORDER BY rowid DESC").all()) : [],
  };
}

function orderTerms(input: ReportOrderInput, agent: string): Terms {
  if (input.optedIn !== true) throw new Error("The report customer must opt in before ordering.");
  const { id, prompt } = input;
  const recipient = input.recipient.trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id)) throw new Error("Invalid report order ID.");
  if (!recipient || recipient.length > 512) throw new Error("Supply a report recipient of up to 512 characters.");
  if (!prompt.trim() || prompt.length > 4_000) throw new Error("Report prompt must be 1 to 4,000 characters.");
  const amountCents = audCents(input.amountAud);
  const invoiceId = `AP${createHash("sha256").update(JSON.stringify([agent, id])).digest("hex").slice(0, 14).toUpperCase()}`;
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
      catalogInputHash TEXT,
      catalogArtifact TEXT,
      catalogArtifactSha256 TEXT,
      catalogContractSha256 TEXT,
      maxDirectCostCents INTEGER,
      catalogCurrency TEXT NOT NULL DEFAULT 'USD' CHECK(catalogCurrency IN ('USD','AUD')),
      catalogContract TEXT,
      CHECK (jobId IS NULL OR paid = 1),
      CHECK ((connectorId IS NULL) = (artifact IS NULL)),
      CHECK (artifact IS NULL OR jobId IS NOT NULL),
      CHECK (deliveryReceipt IS NULL OR artifact IS NOT NULL)
    )
  `);
  if (!db.prepare<[], { name: string }>("PRAGMA table_info(bank_report_orders)").all().some(column => column.name === "catalogCurrency")) {
    db.exec("ALTER TABLE bank_report_orders ADD COLUMN catalogCurrency TEXT NOT NULL DEFAULT 'USD' CHECK(catalogCurrency IN ('USD','AUD'))");
  }
  if (!db.prepare<[], { name: string }>("PRAGMA table_info(bank_report_orders)").all().some(column => column.name === "catalogContract")) {
    db.exec("ALTER TABLE bank_report_orders ADD COLUMN catalogContract TEXT");
  }
  if (!db.prepare<[], { name: string }>("PRAGMA table_info(bank_report_orders)").all().some(column => column.name === "catalogInputHash")) {
    db.exec("ALTER TABLE bank_report_orders ADD COLUMN catalogInputHash TEXT");
  }
  const orderColumns = db.prepare<[], { name: string }>("PRAGMA table_info(bank_report_orders)").all();
  if (!orderColumns.some(column => column.name === "catalogArtifactSha256")) {
    db.exec("ALTER TABLE bank_report_orders ADD COLUMN catalogArtifactSha256 TEXT");
  }
  if (!orderColumns.some(column => column.name === "catalogContractSha256")) {
    db.exec("ALTER TABLE bank_report_orders ADD COLUMN catalogContractSha256 TEXT");
  }
  const missingChecksums = db.prepare<[], Pick<OrderRow, "id" | "catalogArtifact" | "catalogContract">>(`
    SELECT id, catalogArtifact, catalogContract FROM bank_report_orders
    WHERE (catalogArtifact IS NOT NULL AND catalogArtifactSha256 IS NULL)
       OR (catalogContract IS NOT NULL AND catalogContractSha256 IS NULL)
  `).all();
  const saveChecksums = db.prepare<[string | null, string | null, string]>(`
    UPDATE bank_report_orders SET catalogArtifactSha256=COALESCE(catalogArtifactSha256, ?),
      catalogContractSha256=COALESCE(catalogContractSha256, ?) WHERE id=?
  `);
  for (const row of missingChecksums) {
    saveChecksums.run(
      row.catalogArtifact === null ? null : createHash("sha256").update(row.catalogArtifact).digest("hex"),
      row.catalogContract === null ? null : createHash("sha256").update(row.catalogContract).digest("hex"),
      row.id,
    );
  }
  const find = db.prepare<[string], OrderRow>("SELECT * FROM bank_report_orders WHERE id = ?");
  const insert = db.prepare<[Terms & Pick<OrderRow, "bankName" | "bankBsb" | "bankAccount" | "deliveryKey" | "catalogFingerprint" | "catalogInputHash" | "catalogArtifact" | "catalogArtifactSha256" | "catalogContractSha256" | "maxDirectCostCents" | "catalogCurrency" | "catalogContract">]>(`
    INSERT INTO bank_report_orders (id, recipient, amountCents, prompt, invoiceId, bankName, bankBsb, bankAccount, deliveryKey,
      catalogFingerprint, catalogInputHash, catalogArtifact, catalogArtifactSha256, catalogContractSha256,
      maxDirectCostCents, catalogCurrency, catalogContract)
    VALUES (@id, @recipient, @amountCents, @prompt, @invoiceId, @bankName, @bankBsb, @bankAccount, @deliveryKey,
      @catalogFingerprint, @catalogInputHash, @catalogArtifact, @catalogArtifactSha256, @catalogContractSha256,
      @maxDirectCostCents, @catalogCurrency, @catalogContract)
    ON CONFLICT(id) DO NOTHING
  `);

  function requireOrder(id: string): OrderRow {
    const row = find.get(id);
    if (!row) throw new Error(`Unknown report order: ${id}`);
    return row;
  }

  function verifyCatalogIntegrity(order: OrderRow): void {
    if (order.catalogFingerprint === null) return;
    if (order.catalogArtifact === null) throw new Error("The accepted supplier artifact is unavailable.");
    const artifactHash = createHash("sha256").update(order.catalogArtifact).digest("hex");
    if (!order.catalogArtifactSha256 || artifactHash !== order.catalogArtifactSha256) {
      throw new Error("The saved supplier artifact failed its accepted checksum.");
    }
    if (order.catalogContract === null) {
      if (order.catalogContractSha256 !== null) throw new Error("The saved supplier contract failed its accepted checksum.");
      return;
    }
    if (!order.catalogContractSha256 || createHash("sha256").update(order.catalogContract).digest("hex") !== order.catalogContractSha256) {
      throw new Error("The saved supplier contract failed its accepted checksum.");
    }
    try { supplierContract(JSON.parse(order.catalogContract)); }
    catch { throw new Error("The saved supplier contract is unavailable."); }
  }

  function paymentState(order: OrderRow, finance?: ReturnType<typeof financeStore>): PaymentStatus {
    return finance ? paymentProjection(agent, finance)(order) : withFinance(store => paymentProjection(agent, store)(order));
  }

  function enqueue(id: string): ReportOrder {
    return withFinanceDatabase((financeDb, finance) => financeDb.transaction(() => {
      const order = requireOrder(id);
      const payment = paymentState(order, finance);
      if (payment?.state !== "paid") throw new Error("Confirm the bank payment before queuing.");
      verifyCatalogIntegrity(order);
      db.prepare("UPDATE bank_report_orders SET paid = 1 WHERE id = ? AND paid = 0").run(id);
      if (!order.jobId) {
        const jobId = jobs.enqueue(order.invoiceId, order.prompt, order.catalogArtifact ?? undefined);
        if (!jobId.trim()) throw new Error("The job store did not return a job ID.");
        db.prepare("UPDATE bank_report_orders SET jobId = ? WHERE id = ? AND jobId IS NULL").run(jobId, id);
      }
      return orderView(requireOrder(id), payment);
    }).immediate());
  }

  const prepareDelivery = db.transaction((id: string, connectorId: string, finance: ReturnType<typeof financeStore>) => {
    const order = requireOrder(id);
    if (paymentState(order, finance).state !== "paid") throw new Error("The invoice has no active bank payment.");
    verifyCatalogIntegrity(order);
    if (order.catalogArtifact !== null && order.artifact !== null && order.artifact !== order.catalogArtifact) {
      throw new Error("Pinned delivery does not match the verified catalog report.");
    }
    if (order.connectorId !== null && order.connectorId !== connectorId) {
      throw new Error("Delivery must resume with the original connector ID.");
    }
    if (order.artifact !== null) return order;
    const job = order.jobId ? jobs.get(order.jobId) : undefined;
    if (job?.state !== "succeeded") throw new Error("Only a successful report job can be delivered.");
    const artifact = job.output;
    if (order.catalogArtifact !== null && artifact !== order.catalogArtifact) {
      throw new Error("Job output does not match the verified catalog report.");
    }
    if (!artifact?.trim() || artifact.includes("\0") || Buffer.byteLength(artifact) > 64 * 1024) {
      throw new Error("The successful job must provide a non-empty text report up to 64 KiB.");
    }
    db.prepare("UPDATE bank_report_orders SET connectorId = ?, artifact = ? WHERE id = ?").run(connectorId, artifact, id);
    return { ...order, connectorId, artifact };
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
      let catalogInputHash: string | null = null;
      let catalogArtifact: string | null = null;
      let catalogArtifactSha256: string | null = null;
      const catalogContractSha256 = catalogContract === null ? null : createHash("sha256").update(catalogContract).digest("hex");
      if (catalog) {
        const cost = audCents(catalog.maxDirectCostAud, 0);
        if (cost >= terms.amountCents) {
          throw new Error("The order price must exceed the declared direct-cost ceiling.");
        }
        const { fingerprint: comparisonFingerprint, artifact } = compareOrderCatalog(catalog.before, catalog.after, currency, contract);
        if (Buffer.byteLength(artifact) > 64 * 1024) {
          throw new Error("The verified catalog report exceeds 64 KiB.");
        }
        catalogFingerprint = comparisonFingerprint;
        // Exact accepted bytes remain a separate provenance check from the
        // semantic fingerprint used for order/correction deduplication.
        if (catalog.acceptedInputs) {
          const accepted = compareOrderExports(catalog.acceptedInputs, currency, contract);
          if (accepted.before !== catalog.before || accepted.after !== catalog.after) {
            throw new Error("Accepted supplier files do not match the normalized order inputs.");
          }
          if (accepted.fingerprint !== comparisonFingerprint) {
            throw new Error("Accepted supplier files do not match the comparison contract.");
          }
          catalogInputHash = accepted.acceptedInputHash;
        } else {
          catalogInputHash = acceptedSupplierInputHash(catalog.before, catalog.after, currency, contract, comparisonFingerprint);
        }
        catalogArtifact = artifact;
        catalogArtifactSha256 = createHash("sha256").update(artifact).digest("hex");
        maxDirectCostCents = cost;
      }
      if (!find.get(terms.id)) {
        const bank = withFinance(finance => finance.bank());
        if (!bank) throw new Error("Enter your Westpac deposit details before creating invoices.");
        insert.run({ ...terms, bankName: bank.name, bankBsb: bank.bsb, bankAccount: bank.accountNumber,
          deliveryKey: `archipelago-report-${randomUUID()}`, catalogFingerprint, catalogInputHash, catalogArtifact,
          catalogArtifactSha256, catalogContractSha256, maxDirectCostCents, catalogCurrency: currency, catalogContract });
      }
      const order = requireOrder(terms.id);
      if (order.amountCents !== terms.amountCents ||
          order.recipient !== terms.recipient || order.prompt !== terms.prompt ||
          order.catalogFingerprint !== catalogFingerprint || order.catalogArtifact !== catalogArtifact ||
          order.catalogArtifactSha256 !== catalogArtifactSha256 || order.catalogContractSha256 !== catalogContractSha256 ||
          order.maxDirectCostCents !== maxDirectCostCents || order.catalogCurrency !== currency || order.catalogContract !== catalogContract ||
          (order.catalogInputHash !== null && order.catalogInputHash !== catalogInputHash)) {
        throw new Error("Report order ID already exists with different terms.");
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
      const connectorId = existing.catalogArtifact === null ? existing.connectorId ?? manualConnectorId : manualConnectorId;
      const order = prepareWithPayment(id, connectorId);
      if (order.deliveryReceipt !== null) throw new Error("This report was already delivered.");
      if (order.artifact === null) throw new Error("No report artifact is ready for delivery.");
      return { id, recipient: order.recipient, artifact: order.artifact,
        ...(order.catalogContract && { contract: supplierContract(JSON.parse(order.catalogContract)) }) };
    },
    recordManualDelivery(id: string, receipt: string): ReportOrder {
      const order = requireOrder(id);
      if (paymentState(order).state !== "paid") throw new Error("The invoice has no active bank payment.");
      if (order.connectorId === null || (order.catalogArtifact !== null && order.connectorId !== manualConnectorId)) {
        throw new Error("First prepare manual delivery for this order.");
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
      const prepared = prepareWithPayment(id, connector.id);
      if (prepared.deliveryReceipt !== null) return orderView(prepared, paymentState(prepared));
      if (prepared.artifact === null) throw new Error("No report artifact is ready for delivery.");
      const { receipt } = await connector.deliver({
        idempotencyKey: prepared.deliveryKey, recipient: prepared.recipient, artifact: prepared.artifact,
      });
      return recordReceipt(id, connector.id, receipt);
    },
  };
}
