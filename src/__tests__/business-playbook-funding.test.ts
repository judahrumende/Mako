import Database from "better-sqlite3";
import fs from "node:fs";
import { chromium } from "playwright";
import { describe,expect,it,vi } from "vitest";
import { growthWorkerActive } from "../commerce/growth-service.js";
import { agentDirectory } from "../fleet-paths.js";
import { growthAccounting } from "../growth-accounting.js";
import { createConfiguredAgent,loadAgent,stateFile } from "../local-config.js";
import { withFinance,withFinanceDatabase } from "../manual-finance.js";
import { orderOperations } from "../order-operations.js";
import { withSales } from "../sales-store.js";
import { JobStore } from "../state/jobs.js";
import { useBusinessPlaybookFixture } from "./fixtures/business-playbook.js";

describe("business playbook", () => {
  const fixture = useBusinessPlaybookFixture();
  it("releases the still-funded invoice and Worker ID only for a new exact approval", async () => {
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
    const origin = await fixture.start();
    const chiefId = "chief-of-staff";
    const chief = await createConfiguredAgent({ id: chiefId, name: "Chief of Staff", instructions: "Plan work.",
      openRouterKey: "fixture-key" });
    withFinance(finance => {
      finance.saveBank({ name: "Fixture Business", bsb: "123456", accountNumber: "123456789" });
      finance.saveBudget({ seedCents: 5000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 });
    });
    const orders = orderOperations(chiefId);
    const buyer = "buyer@fixture.invalid";
    const invoice = await orders.issue({ id: "fixture-sale", optedIn: true, recipient: buyer, amountAud: "299.00",
      prompt: "Compare the approved supplier catalogs.", catalog: { before: '{"ABC":1250}',
        after: '{"ABC":1350}', maxDirectCostAud: "10.00" } });
    const now = Date.now();
    withSales(db => {
      db.prepare(`INSERT INTO sales_leads (id,organization,sourceUrl,evidence,discoveredAt,stage,email)
        VALUES ('buyer','Fixture Buyer','https://fixture.invalid','Agreed audit',?,'invoiced',?)`).run(now, buyer);
      db.prepare(`INSERT INTO sales_replies VALUES ('buyer-reply','buyer',?,'Approved exact AUD 299 scope',?)`).run(buyer, now);
      db.prepare(`INSERT INTO sales_orders (orderId,leadId,replyId,offer,acceptedAt,amountCents,scope,issuedAt)
        VALUES (?,'buyer','buyer-reply','audit',?,?, 'Supplier audit',?)`).run(invoice.id, now, invoice.amountCents, now);
    });
    await orders.settle(invoice.id, { statementId: "fixture-bank-transfer", amountCents: invoice.amountCents, receivedAt: now });
    const agentId = "replacement";
    const oldJob = "historical-approval";
    const newJob = "fresh-approval";
    const proposal = { name: "Replacement Worker", instructions: "Prepare the approved report.", business: {
      availableBudget: 100, maxLoss: 200, candidates: [{ method: 9, plan: 1, evidence: "funded",
        evidenceRef: invoice.invoiceId, assessedOn: new Date(now).toISOString().slice(0, 10),
        expectedReceipts: 1000, downsideReceipts: 0, maxSpend: 100, workerCap: 100, daysToCash: 14,
        costs: { workerOpenRouter: 100, managementOpenRouter: 0, acquisition: 0, tools: 0, fees: 0,
          refunds: 0, laborAndSupport: 0, other: 0 } }],
    } };
    const chiefDb = new Database(stateFile(chief));
    try {
      const jobs = new JobStore(chiefDb, false);
      jobs.enqueueOnce(oldJob, "Historical proposal.", "Only the funding commitment was recorded.");
      jobs.enqueueOnce(newJob, "Review the funded work anew.", `\`\`\`worker-proposal\n${JSON.stringify(proposal)}\n\`\`\``);
      chiefDb.prepare(`INSERT INTO provider_usage (attempt_id, started_at, job_id, purpose, model, status, answered, cost_nanos)
        VALUES ('fixture-proposal-cost', ?, ?, 'agent_turn', 'fixture', 'actual', 1, 0)`).run(new Date(now).toISOString(), newJob);
    } finally { chiefDb.close(); }
    withFinanceDatabase(db => growthAccounting(db).reserveWorker(oldJob, agentId, invoice.invoiceId, 160));

    const post = (route: string, body: unknown) => fetch(origin + route, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const get = async (route: string) => {
      const response = await fetch(origin + route);
      expect(response.status).toBe(200);
      return response.json();
    };
    const proposalRoute = (id: string) => `/api/playbook-proposals/${id}`;
    const retire = () => post(proposalRoute(oldJob), { action: "retire", approved: true });
    expect((await post("/api/growth", { action: "reconcile", approved: true, evidence: "Fixture bank and charge records.",
      cashExpensesCents: 0, laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0, usdRateCents: 160 })).status).toBe(200);
    const getJobs = (directory: string) => {
      const db = new Database(stateFile(directory), { readonly: true });
      try { return new JobStore(db, false).recent().map(job => job.id); }
      finally { db.close(); }
    };
    const chiefJobs = getJobs(chief);
    const before = await get("/api/growth");
    expect(before.orders).toContainEqual(expect.objectContaining({ invoiceId: invoice.invoiceId, paid: true }));
    expect(await get(proposalRoute(newJob))).toMatchObject({ kind: "business", recommended: null });
    expect((await retire()).status).toBe(200);
    expect(fs.existsSync(agentDirectory(agentId))).toBe(false);
    const review = await get(proposalRoute(newJob));
    expect(review.recommended).toEqual({ method: 9, plan: 1 });
    const afterRetirement = await get("/api/growth");
    expect(afterRetirement.availableCents).toBe(before.availableCents + 160);
    const input = { id: agentId, name: proposal.name, instructions: proposal.instructions, openRouterKey: "fixture-key",
      proposalApproval: { ...review.recommended, jobId: newJob, fingerprint: review.fingerprint, lessonIds: [] } };
    const replayRetired = () => post("/api/agents", { ...input, proposalApproval: { ...input.proposalApproval, jobId: oldJob } });
    expect(await (await replayRetired()).json()).toMatchObject({ error: expect.stringContaining("was retired") });
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await post("/api/agents", input);
      expect(response.status, await response.text()).toBe(201);
    }
    expect(await (await replayRetired()).json()).toMatchObject({ error: expect.stringContaining("was retired") });
    expect(await (await retire()).json()).toEqual({ state: "retired", id: agentId });
    expect(await get(proposalRoute(oldJob))).toEqual({ kind: "creation", state: "retired", id: agentId });
    expect(await get(proposalRoute(newJob))).toMatchObject({ state: "created", id: agentId });
    const staleCost = { action: "worker-cost", agentId, actualCents: 25, evidence: "Stale fixture form.", approved: true };
    expect((await post("/api/growth", staleCost)).status).toBe(400);
    expect((await post("/api/growth", { ...staleCost, jobId: oldJob })).status).toBe(400);
    const staleClose = await post("/api/growth", { ...staleCost, action: "close-worker", jobId: oldJob });
    expect(staleClose.status).toBe(400);
    expect(await staleClose.json()).toMatchObject({ error: expect.stringContaining("Reload Finance before updating costs") });
    const afterReplacement = await get("/api/growth");
    expect(afterReplacement.orders).toEqual(before.orders);
    expect(afterReplacement.availableCents).toBe(before.availableCents);
    expect(afterReplacement.workers).toHaveLength(2);
    expect(afterReplacement.workers).toEqual(expect.arrayContaining([
      expect.objectContaining({ jobId: oldJob, agentId, reference: invoice.invoiceId, amountCents: 160,
        actualCents: 0, releasedAt: expect.any(Number) }),
      expect.objectContaining({ jobId: newJob, agentId, reference: invoice.invoiceId, amountCents: 160,
        actualCents: 0, closedAt: null, releasedAt: null }),
    ]));
    expect(loadAgent(agentDirectory(agentId)).proposalJobId).toBe(newJob);
    expect(growthWorkerActive(agentId)).toBe(true);
    expect(getJobs(agentDirectory(agentId))).toEqual([]);
    expect(getJobs(chief)).toEqual(chiefJobs);

    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      page.setDefaultTimeout(5000);
      await page.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
      await page.goto(`${origin}/finance?tab=growth`);
      const retired = page.locator("details").filter({ has: page.getByText(`Retired Worker approval · ${agentId}`, { exact: true }) });
      await retired.locator("summary").click();
      expect(await retired.getByRole("link", { name: "View originating proposal" }).getAttribute("href"))
        .toBe(`/inbox/worker-proposals/${oldJob}`);
      expect(await retired.getByText(invoice.invoiceId, { exact: true }).isVisible()).toBe(true);
      expect(await retired.locator("form").count()).toBe(0);
      const current = page.locator("details").filter({ has: page.getByText(`Worker allocation · ${agentId}`, { exact: true }) });
      await current.locator("summary").click();
      const costForm = current.locator("form").filter({ has: page.getByRole("button", { name: "Record cumulative worker cost" }) });
      await costForm.getByLabel("Verified bank charge evidence").fill("Confirmed fixture replacement cost.");
      await costForm.getByLabel("Confirmed cumulative AUD cost (cents)").fill("25");
      await costForm.getByLabel("I confirm these records and this exact action.").check();
      const saved = page.waitForResponse(response => response.url().endsWith("/api/growth") && response.request().method() === "POST");
      await costForm.getByRole("button", { name: "Record cumulative worker cost" }).click();
      expect((await saved).status()).toBe(200);
      expect((await get("/api/growth")).workers).toEqual(expect.arrayContaining([
        expect.objectContaining({ jobId: oldJob, actualCents: 0 }),
        expect.objectContaining({ jobId: newJob, actualCents: 25 }),
      ]));
    } finally { await browser.close(); }
    await orders.reverse(invoice.id, "Fixture payment reversal");
    expect(growthWorkerActive(agentId)).toBe(false);
  });
});
