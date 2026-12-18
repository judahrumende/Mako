import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { agentDirectory, stateFile } from "../local-config.js";
import { reportJobPaymentActive, runOrders, orderOperations } from "../order-operations.js";
import { withFinance } from "../manual-finance.js";
import { confirmOperatingMandate, operatingMandate } from "../operating-mandate.js";

const agent = "chief-of-staff";
const bank = { name: "Fixture Business", bsb: "032001", accountNumber: "123456" };
let home: string;
let orderFile: string;
let financeFile: string;
let state: string;
let server: ReturnType<typeof createDashboardServer>;
let origin: string;

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-order-reads-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  server = createDashboardServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected local listener");
  origin = `http://127.0.0.1:${address.port}`;
  const directory = agentDirectory(agent);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, "agent.json"), JSON.stringify({
    name: "Chief of Staff", instructions: "", keyEnv: "ARCHIPELAGO_KEY_CHIEF", createdAt: 1_700_000_000_000,
    lifetimeLimitNanos: 1000, dailyLimitNanos: 1000, maxTurns: 1,
  }));
  orderFile = path.join(directory, "bank-orders.db");
  financeFile = path.join(home, "manual-finance.db");
  state = stateFile(directory);
});

afterEach(async () => {
  await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

async function payments() {
  const response = await fetch(`${origin}/api/payments/${agent}`);
  const body: unknown = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  return body;
}

function exec(file: string, sql: string) {
  const db = new Database(file);
  try { db.exec(sql); } finally { db.close(); }
}

it("rechecks supplier authority on a settled queued audit without reversing the receipt", async () => {
  withFinance(finance => finance.saveBank(bank));
  const orders = orderOperations(agent);
  const invoice = await orders.issue({ id: "fixture-order", recipient: "buyer@example.net", optedIn: true,
    amountAud: "299", prompt: "Compare exports.",
    catalog: { before: '{"SKU":100}', after: '{"SKU":200}', maxDirectCostAud: "1.00" } });
  await orders.settle(invoice.id, { statementId: "bank", amountCents: 29900, receivedAt: Date.now() - 1000 });
  expect(reportJobPaymentActive(agent, invoice.invoiceId, "execution")).toBe(true);
  confirmOperatingMandate({ policyVersion: operatingMandate().policyVersion, expectedRevision: 0, confirm: true,
    terms: { research: false, supplierAudits: false, manageTeams: false, customerReplies: true,
      openAi: false, tavily: false, agentMail: false, inboundOnly: false,
      monthlyAudCents: 1000, monthlyUsdCents: 0, reserveAudCents: 0, growthPercent: 0 } });
  expect(() => reportJobPaymentActive(agent, invoice.invoiceId, "execution")).toThrow(/revision 1.*supplier audits/);
  expect(withFinance(finance => finance.budget()).revenueCents).toBe(29900);
});

it("reads missing reports through the CLI and dashboard without creating any databases", async () => {
  await expect(runOrders(agent, ["list"])).resolves.toEqual([]);
  await expect(runOrders(agent, ["show", "missing"])).rejects.toThrow("Report order not found.");
  await expect(runOrders(agent, ["invoice", "missing"])).rejects.toThrow("Issue the order before sharing its invoice.");
  expect(await payments()).toMatchObject({
    orders: [], bank: null, purchases: [], budget: { configured: false, availableCents: 0 },
  });
  expect((await fetch(`${origin}/api/agents`)).status).toBe(200);
  expect((await fetch(`${origin}/api/purchase-notifications`)).status).toBe(200);
  expect((await fetch(`${origin}/api/finance-receipts-trend?days=7`)).status).toBe(200);
  expect([orderFile, state, financeFile, path.join(home, "sales.db")].filter(file => fs.existsSync(file))).toEqual([]);
  expect((await fetch(`${origin}/api/sales/attention`)).status).toBe(200);
  expect(fs.existsSync(financeFile)).toBe(false);
});

it("observes unlinked receipts without creating goal settings or inventing a job", async () => {
  withFinance(finance => finance.confirm({ agent, reference: "AP01", statementId: "private",
    amountCents: 5000, receivedAt: Date.now() }));
  const response = await fetch(`${origin}/api/tracked-funds`);
  const body = await response.json();
  expect(body).toMatchObject({ events: [{ type: "payment", reference: "AP01" }], milestones: [] });
  expect(body.events[0]).not.toHaveProperty("job");
  expect([orderFile, state, path.join(home, "revenue-goals.db")].filter(file => fs.existsSync(file))).toEqual([]);
});

it("reads legacy order and finance records without migrations or trusting the old paid flag", async () => {
  withFinance(finance => finance.saveBank(bank));
  const order = await orderOperations(agent).issue({
    id: "fixture-order", recipient: "buyer@example.net", optedIn: true, amountAud: "12.50", prompt: "Compare exports.",
    catalog: { before: '{"SKU":100}', after: '{"SKU":200}', maxDirectCostAud: "1.00" },
  });
  fs.unlinkSync(state);
  exec(orderFile, `
    ALTER TABLE bank_report_orders DROP COLUMN catalogCurrency;
    ALTER TABLE bank_report_orders DROP COLUMN catalogContract;
    DROP TABLE report_delivery_retries;
    UPDATE bank_report_orders SET paid=1;
  `);
  exec(financeFile, `
    DROP TABLE bank_card_allocations;
    DROP TABLE bank_card_adjustments;
    DROP TABLE bank_card_routes;
    DROP TABLE growth_acceptances;
    DROP TABLE growth_card_acceptances;
    DROP TABLE growth_sale_tax;
  `);
  const orderBefore = fs.readFileSync(orderFile);
  const financeBefore = fs.readFileSync(financeFile);
  const listed = { id: order.id, state: "awaiting_payment", catalog: { currency: "USD" }, bank };
  fs.renameSync(financeFile, `${financeFile}.saved`);
  expect(await payments()).toMatchObject({ orders: [listed], bank: null });
  expect(fs.existsSync(financeFile)).toBe(false);
  expect(fs.existsSync(path.join(home, "sales.db"))).toBe(false);
  fs.renameSync(`${financeFile}.saved`, financeFile);
  const salesFile = path.join(home, "sales.db");
  const invoiceBody = "Use the invoice reference.\nBank: Westpac\n";
  const oldMessageId = `invoice-${createHash("sha256").update("lead-one").digest("hex").slice(0, 32)}`;
  exec(salesFile, `
    CREATE TABLE sales_leads(id TEXT PRIMARY KEY, orderId TEXT, acceptedReplyId TEXT);
    CREATE TABLE sales_replies(id TEXT PRIMARY KEY, leadId TEXT);
    CREATE TABLE sales_messages(id TEXT PRIMARY KEY, leadId TEXT, body TEXT);
    INSERT INTO sales_leads VALUES ('lead-one', '${order.id}', 'accepted-reply');
    INSERT INTO sales_replies VALUES ('accepted-reply', 'lead-one');
    INSERT INTO sales_messages VALUES ('${oldMessageId}', 'lead-one', '${invoiceBody}');
  `);
  fs.chmodSync(salesFile, 0o600);
  const salesBefore = fs.readFileSync(salesFile);
  await expect(runOrders(agent, ["list"])).resolves.toMatchObject([listed]);
  await expect(runOrders(agent, ["show", order.id])).resolves.toMatchObject(listed);
  await expect(runOrders(agent, ["invoice", order.id])).resolves.toEqual({
    orderId: order.id, reference: order.invoiceId, currency: "AUD", amountCents: 1250, bank,
  });
  expect(await payments()).toMatchObject({ orders: [{ ...listed, invoiceText: invoiceBody }], bank, budget: { revenueCents: 0 } });
  expect(reportJobPaymentActive(agent, order.invoiceId)).toBe(false);
  expect(fs.readFileSync(orderFile).equals(orderBefore)).toBe(true);
  expect(fs.readFileSync(financeFile).equals(financeBefore)).toBe(true);
  expect(fs.readFileSync(salesFile).equals(salesBefore)).toBe(true);
  expect(fs.existsSync(state)).toBe(false);

  exec(financeFile, `INSERT INTO bank_receipts VALUES ('${order.invoiceId}', '${agent}', 'actual-deposit', 1250, 1700000000000, 1700000000000)`);
  const withDeposit = fs.readFileSync(financeFile);
  await expect(runOrders(agent, ["show", order.id])).resolves.toMatchObject({ state: "paid" });
  expect(await payments()).toMatchObject({ orders: [{ state: "paid" }], budget: { revenueCents: 1250 } });
  expect(fs.readFileSync(financeFile).equals(withDeposit)).toBe(true);

  exec(orderFile, `UPDATE bank_report_orders SET jobId='${order.invoiceId}'`);
  exec(state, `CREATE TABLE agent_jobs(id TEXT PRIMARY KEY, state TEXT NOT NULL);
    INSERT INTO agent_jobs VALUES ('${order.invoiceId}', 'succeeded')`);
  const stateBefore = fs.readFileSync(state);
  await expect(runOrders(agent, ["show", order.id])).resolves.toMatchObject({
    state: "queued", jobState: "succeeded", usage: null,
  });
  expect(reportJobPaymentActive(agent, order.invoiceId)).toBe(true);
  expect(fs.readFileSync(state).equals(stateBefore)).toBe(true);
  exec(financeFile, `INSERT INTO bank_reversals VALUES ('${order.invoiceId}', 'buyer reversal', 1700000000000)`);
  await expect(runOrders(agent, ["show", order.id])).resolves.toMatchObject({ state: "reversed" });
  expect(reportJobPaymentActive(agent, order.invoiceId)).toBe(false);

  exec(financeFile, "DROP TABLE bank_reversals");
  const withoutReversals = fs.readFileSync(financeFile);
  expect(await payments()).toMatchObject({
    orders: [{ state: "awaiting_payment" }],
    budget: { revenueCents: null, availableCents: 0, reserveShortfallCents: null },
  });
  expect((await fetch(`${origin}/api/finance-receipts-trend?days=7`)).status).toBe(503);
  expect(reportJobPaymentActive(agent, order.invoiceId)).toBe(false);
  expect(fs.readFileSync(financeFile).equals(withoutReversals)).toBe(true);
});

it("rejects a linked orders database instead of treating it as absent", async () => {
  const foreign = path.join(home, "foreign.db");
  exec(foreign, "CREATE TABLE unrelated (id INTEGER)");
  fs.symlinkSync(foreign, orderFile);
  await expect(runOrders(agent, ["list"])).rejects.toThrow();
  fs.unlinkSync(orderFile);
  fs.linkSync(foreign, orderFile);
  await expect(runOrders(agent, ["list"])).rejects.toThrow("dedicated orders database");
});
