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
import { withFinanceDatabase } from "../manual-finance.js";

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
