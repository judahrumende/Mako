import path from "node:path";
import fs from "node:fs";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { agentDirectory, canRunUnattended, fleetDirectory, loadAgent, stateFile } from "./local-config.js";
import { withFleetLock } from "./dispatch-lock.js";
import { createDatabase } from "./state/database.js";
import { JobStore } from "./state/jobs.js";
import { audCents, withFinance } from "./manual-finance.js";
import { createOrderStore, type ReportDelivery, type ReportOrderInput } from "./orders.js";
import { catalogInputs } from "./skills/catalog-report.js";
import { openWorkspace } from "./agent/workspace.js";

export const ordersUsage = "orders AGENT accept ORDER | issue FILE | invoice ORDER | confirm-payment ORDER STATEMENT_ID AUD YYYY-MM-DD | " +
  "list | show ORDER | reverse-payment ORDER REASON | prepare-delivery ORDER | record-delivery ORDER RECEIPT | retry ORDER | tick";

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
      const response = await fetch(url, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Idempotency-Key": input.idempotencyKey },
        body: JSON.stringify({ recipient: input.recipient, artifact: input.artifact }),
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
  if (args[0] === "tick" || args[0] === "retry") {
    const result = await withFleetLock(fleetDirectory(), "reports", () => orderCommand(agent, args));
    if (result === undefined && args[0] !== "tick") {
      throw new Error("Another report delivery check is running. Try again.");
    }
    return result;
  }
  return orderCommand(agent, args);
}

export function issueDashboardOrder(agent: string, fields: Record<string, unknown>) {
  const { id, optedIn, recipient, amountAud, prompt } = fields;
  if (typeof id !== "string" || optedIn !== true || typeof recipient !== "string" ||
      typeof amountAud !== "string" || typeof prompt !== "string") throw new Error("Fill in all invoice fields and confirm the customer agreed.");
  return orderCommand(agent, ["draft"], { id, optedIn, recipient, amountAud, prompt });
}

export async function issueCatalogOrder(agent: string, input: ReportOrderInput & { catalog: NonNullable<ReportOrderInput["catalog"]> }) {
  const order = await orderCommand(agent, ["draft"], input);
  if (!order || !("state" in order) || !("invoiceId" in order) || !("recipient" in order)) {
    throw new Error("The report order could not be confirmed.");
  }
  return order;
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

export function reportJobPaymentActive(agent: string, jobId: string) {
  if (!/^AP[0-9A-F]{14}$/.test(jobId)) return true;
  const file = path.join(agentDirectory(agent), "bank-orders.db");
  if (!fs.existsSync(file)) return false;
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const order = db.prepare<[string], { amountCents: number }>("SELECT amountCents FROM bank_report_orders WHERE invoiceId=?").get(jobId);
    return Boolean(order && withFinance(finance => finance.orderPayments(agent).some(payment =>
      payment.reference === jobId && payment.amountCents === order.amountCents)));
  } finally { db.close(); }
}

async function orderCommand(agent: string, args: string[], draft?: ReportOrderInput) {
  const [command, id, value, amount, date] = args;
  if (args.length > (command === "confirm-payment" ? 5 : 3)) throw new Error(`Use ${ordersUsage}.`);
  const directory = agentDirectory(agent);
  const config = loadAgent(directory);
  const orderFile = path.join(directory, "bank-orders.db");
  if (command === "tick" && !fs.existsSync(orderFile)) return null;
  const state = createDatabase(stateFile(directory));
  let revenue: Database.Database | undefined;
  try {
    const fd = fs.openSync(orderFile, fs.constants.O_CREAT | fs.constants.O_NOFOLLOW | fs.constants.O_RDONLY, 0o600);
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1) throw new Error("Use a dedicated orders database file.");
    } finally {
      fs.closeSync(fd);
    }
    revenue = new Database(orderFile);
    const jobs = new JobStore(state.raw);
    const orders = createOrderStore(revenue, agent, {
      enqueue: (key, prompt, verifiedOutput) => jobs.enqueueOnce(key, prompt, verifiedOutput),
      get: key => jobs.get(key),
    });
    revenue.exec(`CREATE TABLE IF NOT EXISTS report_delivery_retries (
      order_id TEXT PRIMARY KEY REFERENCES bank_report_orders(id), checks INTEGER NOT NULL, next_check INTEGER NOT NULL
    );`);
    if (draft) return orders.create(draft);
    if (command === "list" && !id) return orders.list();
    if (command === "issue" && id && !value) return orders.create(readTerms(id, directory));
    if (command === "accept" && id && !value) {
      return orders.create(readTerms(path.join(directory, "report-offer.json"), directory, id));
    }
    if (command === "invoice" && id && !value) {
      const order = orders.get(id);
      if (!order) throw new Error("Issue the order before sharing its invoice.");
      return { orderId: id, reference: order.invoiceId, currency: "AUD", amountCents: order.amountCents,
        ...(order.cardReference ? { cardReference: order.cardReference } : { bank: order.bank }) };
    }
    if (command === "confirm-payment" && id && value && amount && date) {
      return orders.settle(id, bankPayment(value, amount, date));
    }
    if (command === "reverse-payment" && id && value) return orders.reverse(id, value);
    if (command === "prepare-delivery" && id && !value) return orders.prepareManualDelivery(id);
    if (command === "record-delivery" && id && value) return orders.recordManualDelivery(id, value);
    if (command === "show" && id && !value) {
      const order = orders.get(id);
      if (!order) throw new Error("Report order not found.");
      const job = "jobId" in order ? jobs.get(order.jobId) : undefined;
      const attempts = job ? state.raw.prepare(`SELECT COUNT(*) AS requests,
        COALESCE(SUM(cost_nanos), 0) AS knownCostNanos,
        COALESCE(SUM(cost_nanos IS NULL), 0) AS unknownCosts
        FROM provider_usage WHERE job_id = ? AND status <> 'rejected'`).get(job.id) : null;
      return { ...order, jobState: job?.state, usage: attempts,
        deliveryStatus: revenue.prepare("SELECT checks, next_check AS nextCheck FROM report_delivery_retries WHERE order_id = ?").get(id) };
    }
    if (command === "retry" && id && !value) {
      const order = orders.get(id);
      if (order && "jobId" in order) jobs.retryThrottled(order.jobId);
      if (order?.state === "paid") orders.enqueue(id);
      revenue.prepare("DELETE FROM report_delivery_retries WHERE order_id = ?").run(id);
      return { retried: true };
    }
    if (command !== "tick" || id) throw new Error(`Use ${ordersUsage}.`);
    if (jobs.pauseReason() || !canRunUnattended(config)) return null;
    for (const order of orders.list().filter(order => order.state === "paid")) orders.enqueue(order.id);
    const delivery = connector();
    if (!delivery) return null;
    for (const order of orders.awaitingDelivery()) {
      if (order.state !== "queued" && order.state !== "delivering") continue;
      const job = jobs.get(order.jobId);
      if (job?.state !== "succeeded") continue;
      const retry = revenue.prepare(`SELECT checks, next_check AS nextCheck FROM report_delivery_retries WHERE order_id = ?`)
        .get(order.id) as { checks: number; nextCheck: number } | undefined;
      if (retry && (retry.checks >= 5 || retry.nextCheck > Date.now())) continue;
      try {
        const delivered = await orders.deliver(order.id, delivery);
        revenue.prepare("DELETE FROM report_delivery_retries WHERE order_id = ?").run(order.id);
        return delivered;
      } catch {
        const checks = (retry?.checks ?? 0) + 1;
        revenue.prepare(`INSERT INTO report_delivery_retries VALUES (?, ?, ?)
          ON CONFLICT(order_id) DO UPDATE SET checks = excluded.checks, next_check = excluded.next_check`)
          .run(order.id, checks, Date.now() + 15_000 * 2 ** checks);
        if (checks === 5) console.error(`Delivery for report order ${order.id} needs review.`);
      }
      return null;
    }
    return null;
  } finally {
    state.close();
    revenue?.close();
  }
}
