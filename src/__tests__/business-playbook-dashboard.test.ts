import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { chromium } from "playwright";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { createConfiguredAgent, loadAgent, stateFile } from "../local-config.js";
import { agentDirectory } from "../fleet-paths.js";
import { JobStore } from "../state/jobs.js";
import { parseCreateAgentPayload } from "../dashboard/agent-service.js";
import { prepareWorkerCreation, workerCreation } from "../worker-approval.js";
import { withFinance, withFinanceDatabase } from "../manual-finance.js";
import { growthAccounting } from "../growth-accounting.js";
import { recordChiefActivity } from "../state/chief-activity.js";
import { orderOperations } from "../order-operations.js";
import { withSales } from "../sales-store.js";
import { growthWorkerActive } from "../commerce/growth-service.js";

describe("business playbook approval and successor lessons", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-business-playbook-"));
  const servers: ReturnType<typeof createDashboardServer>[] = [];
  const oldHome = process.env.ARCHIPELAGO_HOME;
  process.env.ARCHIPELAGO_HOME = home;

  afterEach(async () => {
    await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    })));
    fs.rmSync(path.join(home, "agents"), { recursive: true, force: true });
    fs.rmSync(path.join(home, "manual-finance.db"), { force: true });
    fs.rmSync(path.join(home, "sales.db"), { force: true });
    process.env.ARCHIPELAGO_HOME = home;
    vi.unstubAllEnvs();
  });

  afterAll(() => {
    if (oldHome === undefined) delete process.env.ARCHIPELAGO_HOME;
    else process.env.ARCHIPELAGO_HOME = oldHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  async function start() {
    const server = createDashboardServer();
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing loopback port.");
    return `http://127.0.0.1:${address.port}`;
  }

  function insertSucceededJob(id: string, output: string) {
    const db = new Database(stateFile(agentDirectory(id)));
    try {
      new JobStore(db);
      const job = new JobStore(db).enqueue("Prepare a business plan.");
      db.prepare("UPDATE agent_jobs SET state = 'succeeded', output = ? WHERE id = ?").run(output, job);
      return job;
    } finally {
      db.close();
    }
  }

  it("lets the owner choose a ranked plan and explicit same-method lessons without queuing work", async () => {
    process.env.ARCHIPELAGO_HOME = home;
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
    const origin = await start();
    const post = (route: string, body: unknown) => fetch(origin + route, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const assignment = { method: 1, plan: 3, revision: "2026-12-05.1", procedure: "Prior approved plan.",
      lessons: [], workerCapUsdCents: 100 };
    await createConfiguredAgent({ id: "previous", name: "Previous", instructions: "Do the assigned work.",
      openRouterKey: "fixture-key", businessAssignment: assignment });
    insertSucceededJob("previous", [
      "PRIVATE_CANARY_FROM_OTHER_WORKER",
      "```workflow-lessons",
      JSON.stringify([{ challenge: "A repeated request delayed the task.", improvement: "Check for a prior result before retrying.", verification: "Confirm the original request ID before sending again." }]),
      "```",
    ].join("\n"));
    const predecessorDb = new Database(stateFile(agentDirectory("previous")));
    const { jobId: predecessorJob } = predecessorDb.prepare("SELECT id AS jobId FROM agent_jobs LIMIT 1").get() as { jobId: string };
    predecessorDb.prepare(`INSERT INTO provider_usage (attempt_id, started_at, job_id, purpose, model, status, answered, cost_nanos)
      VALUES (?, ?, ?, 'agent_turn', 'fixture', 'actual', 1, 1)`).run("previous-attempt", new Date().toISOString(), predecessorJob);
    predecessorDb.close();
    await createConfiguredAgent({ id: "other-method", name: "Other method", instructions: "Do the assigned work.",
      openRouterKey: "fixture-key", businessAssignment: { ...assignment, method: 2, plan: 1 } });
    insertSucceededJob("other-method", [
      "PRIVATE_OTHER_METHOD_CANARY",
      "```workflow-lessons",
      JSON.stringify([{ challenge: "The install scope changed after pricing.", improvement: "Confirm the accepted scope before preparation.", verification: "Compare the order with the delivered checklist." }]),
      "```",
    ].join("\n"));

    const chief = await createConfiguredAgent({
      id: "chief-of-staff", name: "Chief of Staff", instructions: "Plan work.",
      openRouterKey: "fixture-key",
    });
    expect(loadAgent(chief).providerChain).toEqual(["openrouter"]);
    const candidates = [
      { method: 1, plan: 1, evidence: "qualified", expectedReceipts: 20_000 },
      { method: 1, plan: 2, evidence: "funded", expectedReceipts: 30_000 },
      { method: 1, plan: 3, evidence: "renewed", expectedReceipts: 40_000 },
      { method: 2, plan: 1, evidence: "qualified", expectedReceipts: 10_000 },
    ].map(({ method, plan, evidence, expectedReceipts }) => ({
      method, plan, evidence, evidenceRef: `approved-buyer-${method}`, assessedOn: new Date().toISOString().slice(0, 10),
      expectedReceipts, downsideReceipts: 1_000,
      costs: { workerOpenRouter: 100, managementOpenRouter: 100, acquisition: 100, tools: 100,
        fees: 100, refunds: 100, laborAndSupport: 100, other: 100 },
      maxSpend: 900, workerCap: 100, daysToCash: 14,
    }));
    const output = `Proposal follows.\n\`\`\`worker-proposal\n${JSON.stringify({
      name: "New worker", instructions: "Work on the approved method.", business: {
        availableBudget: 2_000, maxLoss: 2_000, candidates,
      },
    })}\n\`\`\``;
    const chiefJob = insertSucceededJob("chief-of-staff", output);
    const chiefDb = new Database(stateFile(agentDirectory("chief-of-staff")));
    chiefDb.prepare(`INSERT INTO provider_usage (attempt_id, started_at, job_id, purpose, model, status, answered, cost_nanos)
      VALUES (?, ?, ?, 'agent_turn', 'fixture', 'actual', 1, 5_000_000)`)
      .run("chief-attempt", new Date().toISOString(), chiefJob);
    chiefDb.close();

    let approvedPayload: Record<string, unknown> | undefined;
    const response = await fetch(`${origin}/api/playbook-proposals/${chiefJob}`);
    expect(response.status).toBe(200);
    const review = await response.json();
    expect(review.kind).toBe("business");
    expect(review.recommended).toMatchObject({ method: 1, plan: 3 });
    expect(review.lessons).toHaveLength(2);
    expect(JSON.stringify(review)).not.toContain("PRIVATE_CANARY_FROM_OTHER_WORKER");
    expect(JSON.stringify(review)).not.toContain("PRIVATE_OTHER_METHOD_CANARY");
    expect(JSON.stringify(review)).not.toContain('"source":"previous"');
    expect(JSON.stringify(review)).not.toContain("previous-attempt");

    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(5_000);
      await page.route("**/*", route => route.request().url().startsWith(origin)
        ? route.continue() : route.abort());
      await page.goto(`${origin}/?workerProposal=${encodeURIComponent(chiefJob)}`, { waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { name: "Review suggested agent" }).waitFor();
      await page.locator("#business-plan-choice").waitFor();
      expect(await page.locator("#business-plan-choice").inputValue()).toBe("1:3");
      expect(await page.locator("#business-plan-details").textContent()).toContain("Expected net after estimated costs");
      await page.locator("#business-plan-choice").selectOption("2:1");
      await expectText(page, "#business-plan-lessons", "The install scope changed");
      await expectNotText(page, "#business-plan-lessons", "A repeated request delayed");
      await page.locator("#business-plan-choice").selectOption("1:3");
      await expectText(page, "#business-plan-lessons", "A repeated request delayed");
      await expectNotText(page, "#business-plan-lessons", "The install scope changed");
      await page.locator("#business-plan-lessons input[type=checkbox]").check();
      await page.getByRole("button", { name: "Use this plan" }).click();
      await page.getByLabel("Agent name", { exact: true }).fill("Successor");
      await page.getByRole("button", { name: "Continue to connection" }).click();
      await page.getByLabel("OpenRouter API key", { exact: true }).fill("fixture-key");
      await page.getByRole("button", { name: "Review setup" }).click();
      await page.getByRole("button", { name: "Edit instructions" }).click();
      await page.getByLabel("Instructions", { exact: true }).fill("Run the approved plan.");
      await page.getByRole("button", { name: "Save and return to review" }).click();
      const created = page.waitForResponse(response => response.url().endsWith("/api/agents") &&
        response.request().method() === "POST");
      await page.locator("#next-step").click();
      const creation = await created;
      expect(creation.status()).toBe(201);
      approvedPayload = creation.request().postDataJSON();
      await expectAgentCreated(page);
    } finally {
      await browser.close();
    }
    const successor = loadAgent(agentDirectory("successor"));
    expect(successor.proposalJobId).toBe(chiefJob);
    const chiefOverview = await (await fetch(`${origin}/api/chief/overview`)).json();
    expect(chiefOverview.attention.some((item: { href: string }) => item.href === `/inbox/worker-proposals/${chiefJob}`)).toBe(false);
    expect((await post("/api/agents", { ...approvedPayload, id: "duplicate-successor" })).status).toBe(400);
    expect(fs.existsSync(agentDirectory("duplicate-successor"))).toBe(false);
    expect(successor.businessAssignment).toMatchObject({
      method: 1, plan: 3, workerCapUsdCents: 100,
      lessons: [{ challenge: "A repeated request delayed the task." }],
    });
    expect(successor.lifetimeLimitNanos).toBeLessThanOrEqual(1_000_000_000);
    const successorDb = new Database(stateFile(agentDirectory("successor")));
    expect(successorDb.prepare("SELECT COUNT(*) AS jobs FROM agent_jobs").get()).toMatchObject({ jobs: 0 });
    successorDb.close();

    const forged = await post("/api/agents", {
      id: "forged", name: "Forged", instructions: "No assignment.", openRouterKey: "fixture-key",
      proposalApproval: { jobId: chiefJob, fingerprint: "0".repeat(64), method: 1, plan: 3, lessonIds: [] },
    });
    expect(forged.status).toBe(400);
    expect(fs.existsSync(agentDirectory("forged"))).toBe(false);

    const resumedJob = insertSucceededJob("chief-of-staff", output);
    const evidence = new Database(stateFile(chief));
    try {
      evidence.prepare(`INSERT INTO provider_usage (attempt_id, started_at, job_id, purpose, model, status, answered, cost_nanos)
        VALUES (?, ?, ?, 'agent_turn', 'fixture', 'actual', 1, 5000000)`).run("resumed-attempt", new Date().toISOString(), resumedJob);
    } finally { evidence.close(); }
    const resumedReview = await (await fetch(`${origin}/api/playbook-proposals/${resumedJob}`)).json();
    const retry = {
      id: "resumed", name: "Resumed", instructions: "Work on the approved method.", openRouterKey: "fixture-key",
      proposalApproval: { jobId: resumedJob, fingerprint: resumedReview.fingerprint, method: 1, plan: 3, lessonIds: [] },
    };
    const parsed = parseCreateAgentPayload(retry);
    if (!parsed.proposalApproval) throw new Error("Expected a parsed proposal approval.");
    prepareWorkerCreation(parsed, parsed.proposalApproval);
    expect(workerCreation(resumedJob)).toMatchObject({ confirmedAt: null, reserved: false, request: { id: "resumed" } });
    expect(fs.existsSync(agentDirectory("resumed"))).toBe(false);
    expect((await post("/api/agents", { ...retry, id: "different" })).status).toBe(400);
    fs.mkdirSync(agentDirectory("resumed"));
    expect(await (await fetch(`${origin}/api/playbook-proposals/${resumedJob}`)).json())
      .toEqual({ kind: "creation", state: "needs_review", id: "resumed" });
    expect((await post("/api/agents", retry)).status).toBe(400);
    expect(workerCreation(resumedJob)?.confirmedAt).toBeNull();
    fs.rmdirSync(agentDirectory("resumed"));
    const resumeBrowser = await chromium.launch({ headless: true });
    try {
      const page = await resumeBrowser.newPage();
      await page.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
      await page.route("**/api/chatgpt", route => route.fulfill({ json: { connected: false, fixture: false } }));
      await page.goto(`${origin}/inbox/worker-proposals/${resumedJob}`);
      await page.getByText("This recorded approval uses a legacy provider.", { exact: false }).waitFor();
      await page.getByRole("button", { name: "Retire unpublished approval" }).waitFor();
      await page.unroute("**/api/chatgpt");
      await page.reload();
      await page.getByRole("heading", { name: "Resume approved agent setup" }).waitFor();
      await page.getByRole("button", { name: "Retire unpublished approval" }).waitFor();
      await page.getByLabel("OpenRouter API key", { exact: true }).fill("fixture-key");
      await page.getByRole("button", { name: "Review setup" }).click();
      expect(await page.locator("#review-name").textContent()).toBe("Resumed");
      const saved = page.waitForResponse(response => response.url().endsWith("/api/agents") && response.request().method() === "POST");
      await page.getByRole("button", { name: "Resume approved setup" }).click();
      const result = await saved;
      expect(result.status()).toBe(201);
      expect(result.request().postDataJSON()).toMatchObject(retry);
      await page.getByRole("heading", { name: "Resumed", exact: true }).waitFor();
    } finally {
      await resumeBrowser.close();
    }
    expect(loadAgent(agentDirectory("resumed")).proposalJobId).toBe(resumedJob);
    withFinanceDatabase(db => db.prepare("UPDATE worker_approvals SET confirmedAt=NULL WHERE jobId=?").run(resumedJob));
    expect(await (await fetch(`${origin}/api/playbook-proposals/${resumedJob}`)).json())
      .toEqual({ kind: "creation", state: "created", id: "resumed" });
    await vi.waitFor(() => expect(workerCreation(resumedJob)?.confirmedAt).toEqual(expect.any(Number)), { timeout: 5000 });
    expect((await post("/api/agents", retry)).status).toBe(201);
    expect(workerCreation(resumedJob)?.confirmedAt).toEqual(expect.any(Number));
    expect(fs.existsSync(agentDirectory("different"))).toBe(false);
  });

  it("offers explicit retirement only for a legacy approval with no publication or cost evidence", async () => {
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
    let origin = await start();
    const pending = "abandoned-legacy";
    const charged = "charged-legacy";
    const occupied = "occupied-legacy";
    const previous = "previous-legacy";
    const published = "published-legacy";
    const moved = "moved-legacy";
    const liable = "liable-legacy";
    const closed = "closed-legacy";
    const retiredBeforeUpgrade = "retired-before-upgrade";
    const zeroCostEvidence = "zero-cost-evidence";
    const cardLiability = "card-liability";
    const blocked = [charged, occupied, previous, moved, liable, closed, zeroCostEvidence, cardLiability];
    const proposals = [pending, published, retiredBeforeUpgrade, ...blocked];
    const chief = await createConfiguredAgent({
      id: "chief-of-staff", name: "Chief of Staff", instructions: "Plan work.", openRouterKey: "fixture-key",
    });
    const chiefDb = new Database(stateFile(chief));
    try {
      const jobs = new JobStore(chiefDb, false);
      for (const id of proposals) jobs.enqueueOnce(id, "Propose a Worker.",
        `\`\`\`worker-proposal\n${JSON.stringify({ name: id, instructions: "Plan work." })}\n\`\`\``);
      recordChiefActivity(chiefDb, previous, "created");
    } finally { chiefDb.close(); }
    withFinanceDatabase(db => {
      const accounting = growthAccounting(db);
      for (const id of proposals) accounting.reserveWorker(id, id, `${id}-funding`, 160);
      accounting.recordWorkerCost(charged, 25, "Fixture bank cost.");
      accounting.recordWorkerCost(zeroCostEvidence, 0, "Prior cost review.");
      accounting.closeWorker(closed);
      accounting.closeWorker(retiredBeforeUpgrade);
      db.exec(`CREATE TABLE legacy_worker_approval_retirements (
        jobId TEXT PRIMARY KEY REFERENCES growth_worker_commitments(jobId), retiredAt INTEGER NOT NULL
      )`);
      db.prepare("INSERT INTO legacy_worker_approval_retirements VALUES (?,?)").run(retiredBeforeUpgrade, Date.now());
      db.prepare("INSERT INTO bank_card_routes VALUES (?,?,'fixture-card',25)").run(`${cardLiability}-invoice`, cardLiability);
      db.prepare(`INSERT INTO purchase_requests VALUES (?, ?, 'Fixture merchant', 'https://example.test/checkout',
        'Fixture unpaid purchase', 25, 100, 'approved', ?, NULL)`).run(`${liable}:order`, liable, Date.now());
    });
    for (const [id, proposalJobId] of [[published, published], ["different-legacy", moved], [occupied, undefined]]) {
      await createConfiguredAgent({ id, proposalJobId, name: id, instructions: "Plan work.", openRouterKey: "fixture-key" });
    }

    const detail = async (id: string) => {
      const response = await fetch(`${origin}/api/playbook-proposals/${id}`);
      expect(response.status).toBe(200);
      return response.json();
    };
    const retire = (id: string, approved = true, source = origin) => fetch(`${origin}/api/playbook-proposals/${id}`, {
      method: "POST", headers: { Origin: source, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "retire", approved }),
    });
    const inbox = async () => (await (await fetch(`${origin}/api/inbox/proposals`)).json()).proposals;
    const requestedSetup = () => fetch(`${origin}/api/agents`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ id: pending, name: "Not the approved name", instructions: "Plan work.", openRouterKey: "fixture-key",
        proposalApproval: { jobId: pending, fingerprint: "0".repeat(64), method: 1, plan: 1, lessonIds: [] } }),
    });

    expect(await detail(pending)).toMatchObject({ kind: "creation", state: "needs_review", id: pending, reason: "legacy_commitment", canRetire: true });
    expect((await (await requestedSetup()).json()).error).toContain("cannot be resumed");
    expect(await inbox()).toContainEqual(expect.objectContaining({ id: pending, needsResolution: true }));
    const overview = await (await fetch(`${origin}/api/chief/overview`)).json();
    expect(overview.attention).toContainEqual(expect.objectContaining({ href: `/inbox/worker-proposals/${pending}`, action: "Resolve Worker approval" }));
    expect(await detail(published)).toMatchObject({ state: "created", id: published });
    expect(await detail(retiredBeforeUpgrade)).toMatchObject({ state: "retired", id: retiredBeforeUpgrade });
    expect((await retire(retiredBeforeUpgrade)).status).toBe(200);
    for (const id of blocked) {
      expect(await detail(id)).toMatchObject({ state: "needs_review", reason: "legacy_commitment", canRetire: false });
    }
    expect((await retire(pending, false)).status).toBe(400);
    expect((await retire(pending, true, "http://foreign.example")).status).toBe(403);
    for (const id of [...blocked, published]) expect((await retire(id)).ok, id).toBe(false);

    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      page.setDefaultTimeout(5_000);
      await page.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
      await page.goto(`${origin}/inbox/worker-proposals/${charged}`);
      await page.getByText("Check the originating job and the Worker’s funding before taking further action.", { exact: false }).waitFor();
      expect(await page.getByRole("button", { name: "Retire unpublished approval" }).count()).toBe(0);
      await page.goto(`${origin}/inbox?group=proposals`);
      const item = page.getByRole("link", { name: `Suggested agent: ${pending}`, exact: false });
      await item.getByText("Needs review").waitFor();
      // Wait for the notification refresh before dismissing the persistent notices
      // that can cover the Inbox rows on a narrow screen.
      await page.getByRole("button", { name: /Notifications, \d+ unread/ }).waitFor();
      const frontToast = page.locator('[data-sonner-toast][data-front="true"]');
      while (await frontToast.count()) {
        const toast = await frontToast.elementHandle();
        if (!toast) throw new Error("Missing front notification.");
        await frontToast.getByRole("button", { name: "Close toast" }).click();
        await toast.waitForElementState("hidden");
      }
      await item.click();
      await page.getByText("This older approval is missing the exact setup and can’t be resumed.", { exact: false }).waitFor();
      const retireButton = page.getByRole("button", { name: "Retire unpublished approval" });
      expect(await page.getByRole("button", { name: "Resume approved setup" }).count()).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      page.once("dialog", dialog => dialog.accept());
      await retireButton.click();
      await page.getByText("This Worker approval was retired.", { exact: false }).waitFor();
      await page.getByRole("link", { name: "Return to Inbox" }).click();
      await page.getByRole("link", { name: `Suggested agent: ${charged}`, exact: false }).waitFor();
      expect(await page.getByRole("link", { name: `Suggested agent: ${pending}`, exact: false }).count()).toBe(0);
    } finally { await browser.close(); }

    const audit = () => withFinanceDatabase(db => growthAccounting(db).workerCommitmentHistory());
    const afterRetirement = audit();
    expect(afterRetirement.find(row => row.jobId === pending))
      .toMatchObject({ agentId: pending, amountCents: 160, actualCents: 0, closedAt: expect.any(Number), releasedAt: expect.any(Number) });
    expect(afterRetirement.find(row => row.jobId === charged)).toMatchObject({ actualCents: 25, closedAt: null });
    expect(afterRetirement.filter(row => row.closedAt !== null && row.releasedAt === null).map(row => row.jobId))
      .toEqual([closed, retiredBeforeUpgrade]);
    expect(workerCreation(pending)).toBeUndefined();
    expect(fs.existsSync(agentDirectory(pending))).toBe(false);

    const original = servers.pop();
    if (!original) throw new Error("Missing dashboard server.");
    await new Promise<void>(resolve => { original.close(() => resolve()); original.closeAllConnections(); });
    origin = await start();
    expect(await detail(pending)).toEqual({ kind: "creation", state: "retired", id: pending });
    expect(await (await retire(pending)).json()).toEqual({ state: "retired", id: pending });
    expect(audit()).toEqual(afterRetirement);
    expect(await inbox()).not.toContainEqual(expect.objectContaining({ id: pending }));
    expect((await (await requestedSetup()).json()).error).toContain("was retired");
  });

  it("releases the still-funded invoice and Worker ID only for a new exact approval", async () => {
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
    const origin = await start();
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

async function expectAgentCreated(page: import("playwright").Page): Promise<void> {
  await page.getByRole("heading", { name: "Successor", exact: true }).waitFor();
}

async function expectText(page: import("playwright").Page, selector: string, value: string): Promise<void> {
  await page.locator(selector).getByText(value).waitFor({ state: "visible" });
}

async function expectNotText(page: import("playwright").Page, selector: string, value: string): Promise<void> {
  expect(await page.locator(selector).textContent()).not.toContain(value);
}
