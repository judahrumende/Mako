import path from "node:path";
import { withHostAuthority } from "./host-authority.js";
import { connectivity, onlineFetch } from "./state/connectivity.js";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { MandateError, requireMandate } from "./operating-mandate.js";
import { AgreementReview, requireReportAgreement, type ReportEvidence } from "./sales-agreement.js";
import Database from "better-sqlite3";
import { agentDirectory, canRunUnattended, fleetDirectory, loadAgent, stateFile } from "./local-config.js";
import { withFleetLock } from "./dispatch-lock.js";
import { createDatabase } from "./state/database.js";
import { JobStore, jobEvidenceFields, jobResolvedByOwner, type Job } from "./state/jobs.js";
import { readBankReconciliation, type BankStatementEntry, type BankStatements } from "./bank-reconciliation.js";
import { audCents, readFinanceDatabase, readFinancePayments } from "./manual-finance.js";
import { createOrderStore, openReportCommitments, readOrderStore, reportEvidence, requireApprovedCatalog, type CatalogExport, type ReportDelivery, type ReportOrderInput } from "./orders.js";
import { catalogInputs } from "./skills/catalog-report.js";
import { openWorkspace } from "./agent/workspace.js";

export const ordersUsage = "orders AGENT accept ORDER | issue FILE | invoice ORDER | confirm-payment ORDER STATEMENT_ID AUD YYYY-MM-DD | " +
  "list | show ORDER | reverse-payment ORDER REASON | reconcile-statement FILE | statement-history | prepare-delivery ORDER | record-delivery ORDER RECEIPT | retry ORDER | tick";

function connector(): ReportDelivery | undefined {
  const endpoint = process.env.ARCHIPELAGO_REPORT_DELIVERY_URL;
  if (!endpoint) return undefined;
  const url = new URL(endpoint);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("Use an HTTPS report connector URL without embedded credentials or query parameters.");
  }
  if (process.env.ARCHIPELAGO_REPORT_DELIVERY_IDEMPOTENT !== "1") {
    throw new Error("Report delivery requires a connector with durable idempotency.");
  }
  const identity = process.env.ARCHIPELAGO_REPORT_DELIVERY_ACCOUNT;
  const token = process.env.ARCHIPELAGO_REPORT_DELIVERY_TOKEN;
  const recipient = process.env.ARCHIPELAGO_REPORT_RECIPIENT;
  if (!identity || !token || !recipient) throw new Error("Configure the report connector account, token and approved recipient.");
  return {
    id: createHash("sha256").update(JSON.stringify([url.href, identity])).digest("hex"),
    mode: "idempotent",
    async deliver(input) {
      if (input.recipient !== recipient) throw new Error("Report recipient does not match the approved destination.");
      const response = await onlineFetch(url, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Idempotency-Key": input.idempotencyKey },
        body: JSON.stringify({ recipient: input.recipient, artifact: input.artifact, audit: input.audit }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`Report connector returned HTTP ${response.status}.`);
      }
      const result: unknown = await response.json();
      if (!result || typeof result !== "object" || !("receipt" in result) ||
          typeof result.receipt !== "string" || !result.receipt.trim() || result.receipt.length > 512) {
        throw new Error("Report connector did not return a valid receipt.");
      }
      return { receipt: result.receipt };
    },
  };
}

function readTerms(filename: string, directory: string, incomingId?: string): ReportOrderInput {
  const file = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(file);
    if (!stat.isFile() || stat.size > 32_000) throw new Error("Expected a small report order file.");
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object") throw new Error("Invalid report order.");
    const fields = parsed as Record<string, unknown>;
    const id = incomingId ?? fields.id;
    const { optedIn, recipient, amountAud, kind, maxDirectCostAud } = fields;
    if (typeof id !== "string" || optedIn !== true || typeof recipient !== "string" ||
        typeof amountAud !== "string") {
      throw new Error("Provide id, optedIn, recipient and amountAud.");
    }
    const terms = { id, optedIn, recipient, amountAud };
    if (kind === "catalog") {
      if (typeof maxDirectCostAud !== "string") throw new Error("Provide maxDirectCostAud for a catalog order.");
      if (fields.prompt !== undefined) throw new Error("Omit prompt for a fixed catalog comparison.");
      const workspace = openWorkspace(path.join(directory, "workspace"));
      const [before, after] = catalogInputs.map(name => workspace.read(name));
      return { ...terms, prompt: "Compare the approved supplier catalogs.", catalog: { before, after, maxDirectCostAud } };
    }
    if (kind !== undefined || maxDirectCostAud !== undefined || typeof fields.prompt !== "string") {
      throw new Error("Use a report prompt or kind: catalog with maxDirectCostAud.");
    }
    return { ...terms, prompt: fields.prompt };
  } finally {
    fs.closeSync(file);
  }
}

export async function runOrders(agent: string, args: string[]): Promise<unknown> {
  const [command, id, value, amount, date] = args;
  if (args.length > (command === "confirm-payment" ? 5 : 3)) throw new Error(`Use ${ordersUsage}.`);
  const orders = orderOperations(agent);
  if (command === "list" && !id) return orders.list();
  if (command === "statement-history" && !id) return orders.statementHistory();
  if (command === "reconcile-statement" && id && !value) {
    const fd = fs.openSync(id, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW);
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.size > 256_000) throw new Error("Use a bank statement JSON file under 256 KiB.");
      const entries: unknown = JSON.parse(fs.readFileSync(fd, "utf8"));
      if (!Array.isArray(entries)) throw new Error("Provide an array of bank statement entries.");
      return await orders.reconcileStatement(entries as BankStatementEntry[]);
    } finally { fs.closeSync(fd); }
  }
  if (command === "issue" && id && !value) return orders.issue(readTerms(id, agentDirectory(agent)));
  if (command === "accept" && id && !value) {
    const directory = agentDirectory(agent);
    return orders.issue(readTerms(path.join(directory, "report-offer.json"), directory, id));
  }
  if (command === "invoice" && id && !value) return orders.invoice(id);
  if (command === "show" && id && !value) return orders.show(id);
  if (command === "confirm-payment" && id && value && amount && date) return orders.settle(id, bankPayment(value, amount, date));
  if (command === "reverse-payment" && id && value) return orders.reverse(id, value);
  if (command === "prepare-delivery" && id && !value) return orders.prepareDelivery(id);
  if (command === "record-delivery" && id && value) return orders.recordDelivery(id, value);
  if (command === "retry" && id && !value) return orders.retry(id);
  if (command === "tick" && !id) return orders.tick();
  throw new Error(`Use ${ordersUsage}.`);
}

export function issueDashboardOrder(agent: string, fields: Record<string, unknown>) {
  const { id, optedIn, recipient, amountAud, prompt } = fields;
  if (typeof id !== "string" || optedIn !== true || typeof recipient !== "string" ||
      typeof amountAud !== "string" || typeof prompt !== "string") throw new Error("Fill in all invoice fields and confirm the customer agreed.");
  return orderOperations(agent).issue({ id, optedIn, recipient, amountAud, prompt });
}

export function bankPayment(statementId: string, amount: unknown, date: unknown) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Enter the deposit date as YYYY-MM-DD.");
  // Bank dates are calendar dates. Interpret them at the start of the day in Sydney.
  const timezone = new Intl.DateTimeFormat("en", { timeZone: "Australia/Sydney", timeZoneName: "longOffset" });
  const utc = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(utc.getTime()) || utc.toISOString().slice(0, 10) !== date) throw new Error("Enter a valid deposit date.");
  const offset = timezone.formatToParts(new Date(utc.getTime() - 12 * 3_600_000)).find(part => part.type === "timeZoneName")?.value.slice(3);
  return { statementId, amountCents: audCents(amount), receivedAt: Date.parse(`${date}T00:00:00${offset}`) };
}

export function reportJobPaymentActive(agent: string, jobId: string, purpose: "execution" | "settlement" = "settlement") {
  if (!/^AP[0-9A-F]{14}$/.test(jobId)) return true;
  const file = path.join(agentDirectory(agent), "bank-orders.db");
  return readOrdersDb(file, db => {
    if (!hasTable(db, "bank_report_orders")) return false;
    const order = db.prepare<[string], ReportEvidence & Parameters<typeof requireApprovedCatalog>[0] & { catalog: number }>(
      "SELECT *, catalogArtifact IS NOT NULL AS catalog FROM bank_report_orders WHERE invoiceId=?").get(jobId);
    if (purpose === "execution" && order?.catalog) requireMandate({ auditCents: order.amountCents });
    if (!order || !readFinancePayments(finance => finance.exactPayment({ agent, reference: jobId, amountCents: order.amountCents }))) return false;
    if (purpose === "execution") {
      requireReportAgreement(agent, order);
      requireApprovedCatalog(order);
    }
    return true;
  }) ?? false;
}

export function reportJobExecutionBlock(agent: string, jobId: string) {
  try {
    if (!reportJobPaymentActive(agent, jobId, "execution")) return "The report payment is reversed or needs settlement review.";
  } catch (error) {
    if (error instanceof AgreementReview) return error.message;
    throw error;
  }
}

function hasTable(db: Database.Database, name: string) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name));
}

export function readReportEvidence(agent: string, invoiceId: string) {
  const file = path.join(agentDirectory(agent), "bank-orders.db");
  return readOrdersDb(file, db => reportEvidence(db, agent, invoiceId));
}

export function reportCommitments(agent: string, before?: string) {
  const file = path.join(agentDirectory(agent), "bank-orders.db");
  return readOrdersDb(file, db => openReportCommitments(db, agent, before)) ?? { commitments: [] };
}

export function deliveryReview(agent: string, jobs: JobStore, invoiceId: string): { output: string } | { blocker: string } | undefined {
  const file = path.join(agentDirectory(agent), "bank-orders.db");
  const job = jobs.get(invoiceId);
  const output = job?.state === "succeeded" && !jobResolvedByOwner(job) ? job.output : null;
  const blocked = (reason = "The order evidence is unavailable.") =>
    ({ blocker: `Delivery blocked for ${invoiceId}. ${reason} This review sent no message.` });
  try {
    const status = readOrdersDb(file, db => readOrderStore(db, agent).reviewCatalog(invoiceId, output));
    if (status === "delivered") return;
    if (status !== "verified") return blocked(status);
    return { output: `Paid report ${invoiceId} matches the approved comparison. No delivery receipt. Delivery still requires approval and a fresh payment check. This review sent no message.` };
  } catch (error) {
    return blocked(error instanceof AgreementReview ? error.message : undefined);
  }
}

export function invoiceJobReferences(agent: string) {
  const file = path.join(agentDirectory(agent), "bank-orders.db");
  return readOrdersDb(file, db => hasTable(db, "bank_report_orders")
    ? db.prepare<[], { invoiceId: string; jobId: string | null }>("SELECT invoiceId, jobId FROM bank_report_orders").all()
    : []) ?? [];
}

function checkOrderFile(file: string, flags: number) {
  const fd = fs.openSync(file, flags | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK | fs.constants.O_RDONLY, 0o600);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("Use a dedicated orders database file.");
  } finally {
    fs.closeSync(fd);
  }
}

function readOrdersDb<T>(file: string, read: (db: Database.Database) => T) {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) return undefined;
  checkOrderFile(file, 0);
  return readLocalDb(file, read);
}

export function verifiedSalesReport(id: string, recipient: string, fingerprint: string | null, state: "delivering" | "delivered") {
  const agent = "chief-of-staff";
  const getJob = (jobId: string) => {
    const file = stateFile(agentDirectory(agent));
    if (!fs.lstatSync(file, { throwIfNoEntry: false })) return undefined;
    return readLocalDb(file, db => reportJobEvidence(db, jobId));
  };
  return readOrdersDb(path.join(agentDirectory(agent), "bank-orders.db"),
    db => readOrderStore(db, agent).verifiedReport(id, recipient, fingerprint, state, getJob));
}

// Read only a delivered, currently paid catalog whose pinned artifact still
// verifies against its approved inputs. The sales reader supplies the recipient.
export function verifiedCommercialDelivery(orderId: string, recipient: string, fingerprint: string | null) {
  const file = path.join(agentDirectory("chief-of-staff"), "bank-orders.db");
  return readOrdersDb(file, db => {
    if (!hasTable(db, "bank_report_orders")) return;
    const row = db.prepare<[string], { invoiceId: string }>("SELECT invoiceId FROM bank_report_orders WHERE id=?").get(orderId);
    if (!row || reportEvidence(db, "chief-of-staff", row.invoiceId)?.state !== "delivered") return;
    const getJob = (jobId: string) => {
      const state = stateFile(agentDirectory("chief-of-staff"));
      if (!fs.existsSync(state)) return undefined;
      return readLocalDb(state, db => reportJobEvidence(db, jobId));
    };
    const report = readOrderStore(db, "chief-of-staff").verifiedReport(orderId, recipient, fingerprint, "delivered", getJob);
    return report ? row.invoiceId : undefined;
  });
}

function reportJobEvidence(db: Database.Database, jobId: string) {
  return hasTable(db, "agent_jobs")
    ? db.prepare<[string], Pick<Job, "state" | "output" | "error" | "failureKind" | "resolution">>(
      `SELECT state,output,error,${jobEvidenceFields(db)} FROM agent_jobs WHERE id=?`).get(jobId)
    : undefined;
}

function readLocalDb<T>(file: string, read: (db: Database.Database) => T) {
  const db = new Database(file, { readonly: true, fileMustExist: true, timeout: 100 });
  try {
    return db.transaction(() => read(db))();
  } finally {
    db.close();
  }
}

function readJobDetails(directory: string, jobId: string) {
  const file = stateFile(directory);
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) return { usage: null };
  return readLocalDb(file, db => {
    const job = hasTable(db, "agent_jobs") ? db.prepare<[string], Pick<Job, "state">>("SELECT state FROM agent_jobs WHERE id=?").get(jobId) : undefined;
    const usage = job && hasTable(db, "provider_usage")
      ? db.prepare<[string], { requests: number; knownCostNanos: number; unknownCosts: number }>(`SELECT COUNT(*) AS requests,
          COALESCE(SUM(cost_nanos), 0) AS knownCostNanos, COALESCE(SUM(cost_nanos IS NULL), 0) AS unknownCosts
          FROM provider_usage WHERE job_id = ? AND status <> 'rejected'`).get(jobId) : null;
    return { jobState: job?.state, usage };
  });
}

type OrderWriteContext = {
  orders: ReturnType<typeof createOrderStore>;
  jobs: JobStore;
  revenue: Database.Database;
  config: ReturnType<typeof loadAgent>;
};

async function writeOrders<T>(agent: string, action: (context: OrderWriteContext) => T | Promise<T>): Promise<T> {
  const directory = agentDirectory(agent);
  const config = loadAgent(directory);
  const orderFile = path.join(directory, "bank-orders.db");
  const state = createDatabase(stateFile(directory));
  let revenue: Database.Database | undefined;
  try {
    checkOrderFile(orderFile, fs.constants.O_CREAT);
    revenue = new Database(orderFile);
    const jobs = new JobStore(state.raw, false);
    const orders = createOrderStore(revenue, agent, {
      enqueue: (key, prompt, verifiedOutput) => jobs.enqueueOnce(key, prompt, verifiedOutput),
      get: key => reportJobEvidence(state.raw, key),
    });
    revenue.exec(`CREATE TABLE IF NOT EXISTS report_delivery_retries (
      order_id TEXT PRIMARY KEY REFERENCES bank_report_orders(id), checks INTEGER NOT NULL, next_check INTEGER NOT NULL
    );`);
    return await action({ orders, jobs, revenue, config });
  } finally {
    state.close();
    revenue?.close();
  }
}

export function orderOperations(agent: string) {
  const write = <T>(action: (context: OrderWriteContext) => T | Promise<T>) => withHostAuthority(() => writeOrders(agent, action));
  const read = async <T>(action: (orders: ReturnType<typeof readOrderStore>, db: Database.Database, directory: string) => T) => {
    const directory = agentDirectory(agent);
    loadAgent(directory);
    return readOrdersDb(path.join(directory, "bank-orders.db"), db => action(readOrderStore(db, agent), db, directory));
  };
  return {
    issue: (input: ReportOrderInput) => write(({ orders }) => orders.create(input)),
    reconcileStatement: (entries: BankStatementEntry[]) => write(({ orders }) => orders.reconcileBankStatement(entries)),
    reconcileVerifiedStatement: (provider: BankStatements, ids: string[]) => write(({ orders }) => orders.reconcileVerifiedBankStatement(provider, ids)),
    statementHistory: () => {
      loadAgent(agentDirectory(agent));
      return readFinanceDatabase(db => readBankReconciliation(db, agent)) ?? [];
    },
    list: async () => await read(orders => orders.list()) ?? [],
    deliveryEvidence: async (id: string, recipient: string) => await read(orders => orders.deliveryEvidence(id, recipient)) ?? null,
    deliveredCatalog: (input: CatalogExport) => read(orders => orders.deliveredCatalog(input)),
    async invoice(id: string) {
      const order = await read(orders => orders.get(id));
      if (!order) throw new Error("Issue the order before sharing its invoice.");
      return { orderId: id, reference: order.invoiceId, currency: "AUD", amountCents: order.amountCents,
        ...(order.cardReference ? { cardReference: order.cardReference } : { bank: order.bank }) };
    },
    settle: (id: string, payment: ReturnType<typeof bankPayment>) => write(({ orders }) => orders.settle(id, payment)),
    reverse: (id: string, reason: string) => write(({ orders }) => orders.reverse(id, reason)),
    prepareDelivery: (id: string) => write(({ orders }) => orders.prepareManualDelivery(id)),
    recordDelivery: (id: string, receipt: string) => write(({ orders }) => orders.recordManualDelivery(id, receipt)),
    async show(id: string) {
      const result = await read((orders, db, directory) => {
        const order = orders.get(id);
        if (!order) return undefined;
        const job = "jobId" in order ? readJobDetails(directory, order.jobId) : { usage: null };
        const deliveryStatus = hasTable(db, "report_delivery_retries")
          ? db.prepare<[string], { checks: number; nextCheck: number }>("SELECT checks, next_check AS nextCheck FROM report_delivery_retries WHERE order_id = ?").get(id)
          : undefined;
        return { ...order, ...job, deliveryStatus };
      });
      if (!result) throw new Error("Report order not found.");
      return result;
    },
    async retry(id: string) {
      const result = await withFleetLock(fleetDirectory(), "reports", () => write(({ orders, jobs, revenue }) => {
        const order = orders.get(id);
        if (order && "jobId" in order) jobs.retryThrottled(order.jobId);
        if (order?.state === "paid") orders.enqueue(id);
        revenue.prepare("DELETE FROM report_delivery_retries WHERE order_id = ?").run(id);
        return { retried: true };
      }));
      if (result === undefined) throw new Error("Another report delivery check is running. Try again.");
      return result;
    },
    tick: () => withFleetLock(fleetDirectory(), "reports", () => {
      const directory = agentDirectory(agent);
      loadAgent(directory);
      if (!fs.existsSync(path.join(directory, "bank-orders.db"))) return Promise.resolve(null);
      return write(tickReports);
    }),
  };
}

async function tickReports({ orders, jobs, revenue, config }: OrderWriteContext) {
  if (jobs.pauseReason() || !canRunUnattended(config)) return null;
  for (const order of orders.list().filter(order => order.state === "paid")) {
    try { orders.enqueue(order.id); }
    catch (error) {
      if (!(error instanceof AgreementReview)) throw error;
    }
  }
  if (connectivity()) return null;
  const delivery = connector();
  if (!delivery) return null;
  for (const order of orders.awaitingDelivery()) {
    if (order.state !== "queued" && order.state !== "delivering") continue;
    const job = jobs.get(order.jobId);
    if (job?.state !== "succeeded") continue;
    const retry = revenue.prepare<[string], { checks: number; nextCheck: number }>(`SELECT checks, next_check AS nextCheck FROM report_delivery_retries WHERE order_id = ?`)
      .get(order.id);
    if (retry && (retry.checks >= 5 || retry.nextCheck > Date.now())) continue;
    try {
      const delivered = await orders.deliver(order.id, delivery);
      revenue.prepare("DELETE FROM report_delivery_retries WHERE order_id = ?").run(order.id);
      return delivered;
    } catch (error) {
      if (error instanceof MandateError) throw error;
      if (error instanceof AgreementReview) continue;
      const checks = (retry?.checks ?? 0) + 1;
      revenue.prepare(`INSERT INTO report_delivery_retries VALUES (?, ?, ?)
        ON CONFLICT(order_id) DO UPDATE SET checks = excluded.checks, next_check = excluded.next_check`)
        .run(order.id, checks, Date.now() + 15_000 * 2 ** checks);
      if (checks === 5) console.error(`Delivery for report order ${order.id} needs review.`);
    }
    return null;
  }
  return null;
}
