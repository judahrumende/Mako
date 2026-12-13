import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent, stateFile } from "../local-config.js";
import { agentDirectory } from "../fleet-paths.js";
import { JobStore } from "../state/jobs.js";
import { work } from "../agent/worker.js";
import { growthReviewPrompt, growthService, growthSnapshot, recordGrowthReview } from "../commerce/growth-service.js";
import { withFinance, withFinanceDatabase } from "../manual-finance.js";
import { growthAccounting } from "../growth-accounting.js";
import { addSalesLead, claimSalesMail, defaultSalesDraft, finishSalesMail, qualifySalesLead, recordDemandEvidence, recordSalesReply, restartSalesDemandTest } from "../sales.js";
import { withSales } from "../sales-store.js";
import * as businessSales from "../integrations/business-sales.js";

it("records growth decisions without spending on inference or invalidating a fresh cost review", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-growth-review-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
  try {
    await createConfiguredAgent({ id: "chief-of-staff", name: "Chief of Staff", instructions: "Review growth.", openRouterKey: "fixture-key" });
    withFinance(finance => finance.saveBudget({ seedCents: 2000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 }));
    const reconciliation = { action: "reconcile", approved: true, evidence: "Verified fixture costs",
      cashExpensesCents: 0, laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0 };
    growthService(reconciliation);
    growthService(reconciliation);
    recordGrowthReview();
    const file = stateFile(agentDirectory("chief-of-staff"));
    let db = new Database(file);
    try {
      const jobs = new JobStore(db);
      const rows = db.prepare<[], { state: string; output: string }>("SELECT state,output FROM agent_jobs WHERE prompt=?").all(growthReviewPrompt);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ state: "succeeded", output: expect.stringContaining("No model inference was needed") });
      jobs.enqueueOnce("sales-legacy-growth-review", growthReviewPrompt);
    } finally {
      db.close();
    }
    expect(await work("chief-of-staff")).toMatchObject({ state: "succeeded", jobId: "sales-legacy-growth-review" });
    db = new Database(file);
    try {
      expect(db.prepare("SELECT COUNT(*) AS count FROM provider_usage").get()).toMatchObject({ count: 0 });
      const jobs = new JobStore(db);
      jobs.enqueueOnce("sales-previously-rejected-review", growthReviewPrompt);
      db.prepare(`INSERT INTO provider_usage (attempt_id,started_at,job_id,purpose,model,status)
        VALUES (?,?,?,'agent_turn','fixture','rejected')`).run("prior-rejection", new Date().toISOString(), "sales-previously-rejected-review");
    } finally {
      db.close();
    }
    expect(await work("chief-of-staff")).toMatchObject({ state: "succeeded", jobId: "sales-previously-rejected-review" });
    db = new Database(file);
    try {
      expect(db.prepare("SELECT attempt_id,status FROM provider_usage ORDER BY started_at").all())
        .toEqual([{ attempt_id: "prior-rejection", status: "rejected" }]);
    } finally {
      db.close();
    }
    expect(growthSnapshot().reconciled).toBe(true);
    withFinanceDatabase((db, finance) => {
      growthAccounting(db).reserveWorker("fixture-reservation", "reserved-worker", "fixture-order", 500);
      expect(() => finance.saveBudget({ seedCents: 1200, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 }))
        .toThrow("existing growth commitments");
      expect(finance.budget()).toMatchObject({ seedCents: 2000, reserveShortfallCents: 0 });
    });
    await createConfiguredAgent({ id: "idle-worker", name: "Idle worker", instructions: "Wait.", openRouterKey: "fixture-worker" });
    expect(growthSnapshot().reconciled).toBe(true);
    db = new Database(file);
    try {
      db.prepare(`INSERT INTO provider_usage (attempt_id,started_at,purpose,model,status,cost_nanos)
        VALUES (?,?,'agent_turn','fixture','actual',?)`).run("new-charge", new Date().toISOString(), 1000000);
    } finally {
      db.close();
    }
    expect(growthSnapshot()).toMatchObject({ reconciled: false, growthAvailableCents: 0, availableCents: 0 });
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

it("reports an expired experiment as stopped without inventing complete costs or contribution", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-growth-experiment-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
  try {
    withFinance(finance => finance.saveBudget({ seedCents: 2000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 }));
    restartSalesDemandTest({ hypothesis: "Try a bounded distributor audit", channel: "buyer-requests", approved: true });
    vi.setSystemTime(new Date("2026-12-16T12:00:00Z"));

    const snapshot = growthService();
    expect(snapshot.experimentEconomics[0]).toMatchObject({
      id: 1,
      hypothesis: "Try a bounded distributor audit",
      channel: "buyer-requests",
      metrics: {
        research: 0,
        buyerRequests: 0,
        discoveredOrganizations: 0,
        permissionedOrganizations: 0,
        respondedOrganizations: 0,
        conversations: 0,
        offers: 0,
        acceptedQuotes: 0,
        acceptedSales: 0,
        refundedOrders: 0,
        refundsCents: 0,
        repeatBuyers: 0,
      },
      costs: { complete: false, acquisitionCents: null, contributionBeforeSharedCostsCents: null },
      recommendation: { action: "stop", reason: "The 14-day discovery test ended." },
    });
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

it("keeps a zero-tool pilot distinct from an exhausted paid allowance", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-growth-funding-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  try {
    const initialTools = businessSales.businessSalesStatus();
    const tools = vi.spyOn(businessSales, "businessSalesStatus").mockReturnValue({
      ...initialTools, connected: true, enabled: true, allowanceMills: 1000, reservedMills: 1000,
      pending: null, costs: { ...initialTools.costs, search: 8 },
    });
    restartSalesDemandTest({ hypothesis: "Use the approved paid search allowance", channel: "introductions", approved: true });
    growthService({ action: "reconcile", approved: true, evidence: "Verified test expenses", cashExpensesCents: 0,
      laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0 });
    const paid = growthService().experimentEconomics[0];
    expect(paid.limits.businessCeilingMills).toBe(1000);
    expect(paid).toMatchObject({
      costs: { complete: true },
      limits: { businessToolFunding: "exhausted" },
      recommendation: { action: "blocked", reason: "The approved business-tool ceiling is exhausted." },
    });

    recordDemandEvidence({ action: "close-demand-test", approved: true, evidence: "Owner closes the paid test before starting a distinct pilot." });
    restartSalesDemandTest({ hypothesis: "Try a free, zero-tool pilot", channel: "introductions", freeOnly: true, approved: true });
    growthService({ action: "reconcile", approved: true, evidence: "Verified zero-tool pilot costs", cashExpensesCents: 0,
      laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0 });
    const free = growthService().experimentEconomics[0];
    expect(free).toMatchObject({
      costs: { complete: true },
      limits: { businessCeilingMills: 1000, businessToolFunding: "free" },
      recommendation: { action: "continue", reason: "Continue the free pilot without paid business-tool spend." },
    });
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

it("counts only acquisition quote permission and replies anchored to a quote in this experiment", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-growth-funnel-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  try {
    restartSalesDemandTest({ hypothesis: "Measure new buyer demand", channel: "introductions", freeOnly: true, approved: true });
    const buyer = (name: string) => {
      const { lead } = addSalesLead({ organization: name, sourceUrl: `https://${name}.example`, evidence: "Owner verified the organization." });
      const email = `${name}@example.net`;
      qualifySalesLead(lead.id, email, "Buyer requested a quote.", { requestedAt: Date.now() }, "fixture@example.net");
      recordDemandEvidence({ action: "record-demand-evidence", kind: "conversation", leadId: lead.id,
        evidence: "Buyer confirmed the current purchasing need.", approved: true });
      return { leadId: lead.id, email };
    };

    const acquired = buyer("new-buyer");
    const quote = defaultSalesDraft(acquired.leadId);
    claimSalesMail(quote.id, "fixture@example.net", true, true);
    finishSalesMail(quote.id, { id: "acquisition-sent", threadId: "acquisition-thread" });
    recordSalesReply(acquired.leadId, { id: "acquisition-reply", from: acquired.email,
      text: `I accept quote ${quote.id}`, receivedAt: Date.now() }, { account: "fixture@example.net", threadId: "acquisition-thread", mode: "all" });

    const unanchored = buyer("unanchored-buyer");
    const unanchoredQuote = defaultSalesDraft(unanchored.leadId);
    claimSalesMail(unanchoredQuote.id, "fixture@example.net", true, true);
    finishSalesMail(unanchoredQuote.id, { id: "unanchored-sent", threadId: "unanchored-thread" });
    recordSalesReply(unanchored.leadId, { id: "unanchored-reply", from: unanchored.email,
      text: "Thanks for your note.", receivedAt: Date.now() },
    { account: "fixture@example.net", threadId: "unanchored-thread", mode: "all" });

    const existing = buyer("existing-buyer");
    withSales(db => {
      db.prepare(`INSERT INTO sales_replies (id,leadId,"from",text,receivedAt)
        VALUES ('existing-reply',?,?,'Thanks for the update',?)`).run(existing.leadId, existing.email, Date.now());
      db.prepare(`INSERT INTO sales_orders (orderId,leadId,replyId,offer,acceptedAt,amountCents,scope)
        VALUES ('existing-order',?,'existing-reply','audit',?,29900,'Existing approved audit')`).run(existing.leadId, Date.now());
      db.prepare(`INSERT INTO sales_messages (id,leadId,subject,body,state,createdAt,sentAt,providerId,threadId,account,kind,orderId)
        VALUES ('existing-update',?,'Order update','Update to your existing order','sent',?,?,?,'existing-thread','fixture@example.net','quote','existing-order')`)
        .run(existing.leadId, Date.now(), Date.now(), "existing-provider");
      db.prepare(`INSERT INTO sales_response_permissions
        (messageId,recipient,sender,channel,purpose,basis,proof,requestedAt,expiresAt)
        VALUES ('existing-update',?,'fixture@example.net','email','renewal','existing order','Owner approved update',?,?)`)
        .run(existing.email, Date.now(), Date.now() + 86_400_000);
      db.prepare("INSERT INTO sales_reply_quotes (replyId,quoteId,evidence) VALUES ('existing-reply','existing-update','fixture evidence')").run();
    });

    expect(growthService().experimentEconomics[0].metrics).toMatchObject({
      permissionedOrganizations: 2,
      respondedOrganizations: 1,
    });

    recordDemandEvidence({ action: "close-demand-test", evidence: "The quote window ended.", approved: true });
    restartSalesDemandTest({ hypothesis: "Test a separate quote cohort", channel: "introductions", freeOnly: true, approved: true });
    withSales(db => db.prepare("UPDATE demand_quotes SET experimentId=2 WHERE messageId=?").run(unanchoredQuote.id));
    const priorExperiment = growthService().experimentEconomics.find(test => test.id === 1);
    expect(priorExperiment?.metrics.permissionedOrganizations).toBe(1);
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

it("projects only verified cash refunds linked to an experiment cohort", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-growth-refunds-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
  try {
    await createConfiguredAgent({ id: "chief-of-staff", name: "Chief of Staff", instructions: "Review growth.", openRouterKey: "fixture-key" });
    restartSalesDemandTest({ hypothesis: "Verify actual refund evidence", channel: "introductions", freeOnly: true, approved: true });
    const customers = ["refund", "fee-only", "stale-refund"].map(name => {
      const { lead } = addSalesLead({ organization: name, sourceUrl: `https://${name}.example`, evidence: "Owner verified the organization." });
      const email = `${name}@example.net`;
      qualifySalesLead(lead.id, email, "Buyer requested a quote.", { requestedAt: Date.now() }, "fixture@example.net");
      recordDemandEvidence({ action: "record-demand-evidence", kind: "conversation", leadId: lead.id,
        evidence: "Buyer confirmed the purchasing need.", approved: true });
      return { name, leadId: lead.id, email, orderId: `order-${name}`, invoiceId: `invoice-${name}`, quoteId: `quote-${name}`, replyId: `reply-${name}` };
    });
    withSales(db => {
      for (const customer of customers) {
        const now = Date.now();
        db.prepare(`INSERT INTO sales_messages (id,leadId,subject,body,state,createdAt,sentAt,providerId,threadId,account,kind)
          VALUES (?,?,'Quote','Approved quote','sent',?,?,?,?,?,'quote')`)
          .run(customer.quoteId, customer.leadId, now, now, `provider-${customer.name}`, `thread-${customer.name}`, "fixture@example.net");
        db.prepare(`INSERT INTO sales_response_permissions
          (messageId,recipient,sender,channel,purpose,basis,proof,requestedAt,expiresAt)
          VALUES (?,?,?,'email','quote','request','Buyer request',?,?)`)
          .run(customer.quoteId, customer.email, "fixture@example.net", now, now + 86_400_000);
        db.prepare("INSERT INTO demand_quotes (messageId,experimentId,organizationId,amountCents,scope,expiresAt) VALUES (?,?,?,?,?,?)")
          .run(customer.quoteId, 1, customer.leadId, 29900, "Audit", now + 86_400_000);
        db.prepare(`INSERT INTO sales_replies (id,leadId,"from",text,receivedAt) VALUES (?,?,?,'I accept',?)`)
          .run(customer.replyId, customer.leadId, customer.email, now);
        db.prepare(`INSERT INTO sales_orders (orderId,leadId,replyId,offer,acceptedAt,amountCents,scope,issuedAt)
          VALUES (?,?,?,'audit',?,29900,'Audit',?)`).run(customer.orderId, customer.leadId, customer.replyId, now, now);
        db.prepare("INSERT INTO demand_order_links (orderId,messageId) VALUES (?,?)").run(customer.orderId, customer.quoteId);
      }
    });

    const directory = agentDirectory("chief-of-staff");
    fs.mkdirSync(directory, { recursive: true });
    const orderDb = new Database(path.join(directory, "bank-orders.db"));
    try {
      orderDb.exec(`CREATE TABLE bank_report_orders (
        id TEXT PRIMARY KEY, recipient TEXT NOT NULL, amountCents INTEGER NOT NULL, prompt TEXT NOT NULL,
        invoiceId TEXT NOT NULL, bankName TEXT NOT NULL, bankBsb TEXT NOT NULL, bankAccount TEXT NOT NULL,
        paid INTEGER NOT NULL DEFAULT 0, jobId TEXT, deliveryKey TEXT NOT NULL, connectorId TEXT, artifact TEXT,
        deliveryReceipt TEXT, catalogFingerprint TEXT, catalogArtifact TEXT, maxDirectCostCents INTEGER,
        catalogCurrency TEXT DEFAULT 'AUD', catalogContract TEXT, catalogBefore TEXT, catalogAfter TEXT
      )`);
      for (const customer of customers) orderDb.prepare(`INSERT INTO bank_report_orders
        (id,recipient,amountCents,prompt,invoiceId,bankName,bankBsb,bankAccount,deliveryKey,catalogFingerprint)
        VALUES (?,?,29900,'Fixture order',?,'Fixture','000000','00000000',?,'catalog')`)
        .run(customer.orderId, customer.email, customer.invoiceId, `delivery-${customer.name}`);
    } finally { orderDb.close(); }

    const refs = customers.map((customer, index) => ({
      reference: customer.invoiceId, agent: "chief-of-staff", merchantReference: `merchant-${customer.name}`,
      amountCents: 29900, transactionId: `transaction-${customer.name}`, grossCents: 29900, feeCents: 100,
      verifiedAt: Date.now(),
    }));
    withFinance(finance => {
      for (const row of refs) finance.bindCardRoute(row);
      finance.settleCardBatch({ batchId: "growth-refund-capture", statementId: "capture-statement", amountCents: 89400,
        receivedAt: Date.now(), rows: refs });
    });
    const acceptedOrder = customers[0];
    const activeOrderDb = new Database(path.join(directory, "bank-orders.db"));
    try {
      activeOrderDb.prepare("UPDATE bank_report_orders SET deliveryReceipt='fixture-delivery' WHERE id=?").run(acceptedOrder.orderId);
    } finally { activeOrderDb.close(); }
    growthService({ action: "accept", approved: true, id: acceptedOrder.orderId, customerId: "fixture-customer",
      evidence: "Buyer accepted the verified report.", deliveryCostCents: 0, legacyGstCents: 0,
      taxEvidence: "Verified GST-free invoice." });
    growthService({ action: "reconcile", approved: true, evidence: "Verified fixture costs",
      cashExpensesCents: 0, laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0 });
    expect(growthService().experimentEconomics[0]).toMatchObject({
      costs: { complete: true, contributionBeforeSharedCostsCents: 29600 },
      recommendation: { action: "continue" },
    });

    withFinance(finance => {
      finance.recordCardAdjustment({ reference: refs[0].reference, statementId: "verified-refund", refundCents: 29900,
        feeCents: 100, receivedAt: Date.now(), evidence: "Verified bank refund" });
      finance.recordCardAdjustment({ reference: refs[1].reference, statementId: "fee-only", refundCents: 0,
        feeCents: 250, receivedAt: Date.now(), evidence: "Verified bank fee adjustment" });
      finance.recordCardAdjustment({ reference: refs[2].reference, statementId: "stale-refund", refundCents: 3000,
        feeCents: 0, receivedAt: Date.now(), evidence: "Unreconciled refund against stale capture" });
    });
    expect(growthService().experimentEconomics[0].metrics).toMatchObject({
      refundedOrders: 2,
      refundsCents: 32900,
    });
    expect(growthService().experimentEconomics[0]).toMatchObject({
      metrics: { acceptedSales: 0, refundedOrders: 2, refundsCents: 32900 },
      costs: { complete: true, contributionBeforeSharedCostsCents: -650 },
      contributionBeforeSharedCostsCents: -650,
      recommendation: { action: "revise" },
    });

    const pinnedTax = withFinanceDatabase(db => db.prepare<[], { reference: string; gstCents: number; evidence: string }>(
      "SELECT reference,gstCents,evidence FROM growth_sale_tax WHERE reference=?").get(acceptedOrder.invoiceId));
    withFinanceDatabase(db => db.prepare("DELETE FROM growth_sale_tax WHERE reference=?").run(acceptedOrder.invoiceId));
    expect(growthService().experimentEconomics[0]).toMatchObject({
      contributionBeforeSharedCostsCents: null,
      recommendation: { action: "inconclusive", reason: "Experiment GST allocation is unresolved." },
    });
    if (pinnedTax) withFinanceDatabase(db => db.prepare("INSERT INTO growth_sale_tax (reference,gstCents,evidence) VALUES (?,?,?)")
      .run(pinnedTax.reference, pinnedTax.gstCents, pinnedTax.evidence));

    withFinanceDatabase(db => {
      db.prepare("UPDATE bank_card_allocations SET verifiedAt=? WHERE reference=?")
        .run(Date.now() - 6 * 60_000, refs[2].reference);
    });

    expect(growthService().experimentEconomics[0].metrics).toMatchObject({
      refundedOrders: 1,
      refundsCents: null,
    });
    expect(growthService().experimentEconomics[0]).toMatchObject({
      costs: { contributionBeforeSharedCostsCents: null },
      contributionBeforeSharedCostsCents: null,
      recommendation: { action: "inconclusive", reason: "Experiment refund evidence is incomplete." },
    });
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
