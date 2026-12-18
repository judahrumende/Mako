import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chromium } from "playwright";
import { agentDirectory, createConfiguredAgent, setUnattended } from "../local-config.js";
import { agentConversation } from "../conversations/history.js";
import { chiefConversation } from "../dashboard/chief-service.js";
import { liveFeed } from "../dashboard/live-feed.js";
import { submitAgentMessage, updateAgentConversation } from "../conversations/conversation-admission.js";
import { withConversationAgent } from "../conversations/conversation-records.js";
import { delegateWork, reconcileDelegations, reviseDelegatedWork } from "../conversations/delegation-service.js";
import { inspectDelegatedFile } from "../conversations/delegated-files.js";
import { conversationFileExecutor } from "../agent/conversation-files.js";
import { JobStore } from "../state/jobs.js";
import { fileWorkScope } from "../state/conversation-files.js";
import { sessionInactivityMs } from "../conversations/work-sessions.js";
import { createDashboardServer } from "../dashboard/server.js";
import { work } from "../agent/worker.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { confirmOperatingMandate, operatingMandate } from "../operating-mandate.js";
import { promoteChief, transferWorker, workerResponsibility } from "../team-ownership.js";

const chief = "chief-of-staff";
let home: string;
let chat: string;

beforeEach(async () => {
  home = mkdtempSync(path.join(tmpdir(), "archipelago-delegation-records-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
  for (const id of [chief, "alpha"]) {
    await createConfiguredAgent({ id, name: id, instructions: "Routine local work.", openRouterKey: "fixture" });
    setUnattended(agentDirectory(id), { dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 1_000_000 });
  }
  chat = randomUUID();
  updateAgentConversation(chief, { id: chat });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

function assign(task: string, conversationId = chat, worker = "alpha") {
  const id = randomUUID();
  submitAgentMessage(chief, conversationId, { id, text: task, workMode: "files" });
  return withConversationAgent(chief, db => {
    const jobs = new JobStore(db);
    const job = jobs.get(`chief-chat-${id}`)!;
    const now = Date.now();
    const receipt = jobs.claimDashboardJob(id, job.prompt, now, now + 60_000, "chief-chat");
    if (receipt.kind !== "fresh") throw new Error("Expected a fresh claim.");
    const claim = receipt.job;
    const scope = fileWorkScope(db, claim.id)!;
    const assignment = delegateWork(db, scope, worker, task, () => jobs.markEffect(claim));
    expect(assignment.state).toBe("queued");
    expect(delegateWork(db, scope, worker, task, () => {
      throw new Error("An accepted assignment must not run its effect twice.");
    }).id).toBe(assignment.id);
    jobs.complete(claim, "Assignment accepted.");
    return assignment;
  });
}

it.each(["mandate", "transfer"])("stops a delegated generation on a %s change during token counting", async change => {
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  privateWrite("chatgpt-session.json", JSON.stringify({
    clientId: "fixture", subject: "fixture", email: "fixture@example.com", accessToken: "fixture-plan",
    refreshToken: "fixture", idToken: "fixture", expiresAt: Date.now() + 3_600_000, checkedAt: Date.now(),
    refreshedAt: Date.now(), model: "gpt-6.2-sol", scopes: ["chatgpt.tokens.use.direct"],
  }));
  privateWrite("openai-connection.json", JSON.stringify({ key: "fixture-api", checkedAt: Date.now() }));
  await createConfiguredAgent({ id: "beta", name: "Beta", instructions: "Draft locally.", provider: "openai" });
  await createConfiguredAgent({ id: "north", name: "North", instructions: "Supervise.", teamChief: true, openRouterKey: "fixture" });
  if (change === "transfer") {
    await createConfiguredAgent({ id: "south", name: "South", instructions: "Supervise.", teamChief: true, openRouterKey: "fixture" });
    for (const id of ["north", "south"]) {
      setUnattended(agentDirectory(id), { dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 1_000_000 });
    }
    confirmOperatingMandate({ policyVersion: operatingMandate().policyVersion, expectedRevision: 0, confirm: true,
      terms: { research: true, supplierAudits: true, manageTeams: true, customerReplies: true,
        openAi: true, tavily: true, agentMail: true, inboundOnly: true,
        monthlyAudCents: 5000, monthlyUsdCents: 1000, reserveAudCents: 0, growthPercent: 30 } });
  }
  const assignment = assign("Draft checklist.", chat, "beta");
  const prompt = withConversationAgent("beta", db => new JobStore(db).get(assignment.workerJobId)!.prompt);
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    requests.push(String(url));
    if (!String(url).endsWith("/input_tokens")) return new Response(null, { status: 403 });
    if (change === "transfer") promoteChief({ expectedRevision: 0,
      first: { managerId: "north", workers: ["beta"] }, second: { managerId: "south", workers: ["alpha"] } });
    else confirmOperatingMandate({ policyVersion: operatingMandate().policyVersion, expectedRevision: 0, confirm: true,
      terms: { research: true, supplierAudits: true, manageTeams: false, customerReplies: true,
        openAi: true, tavily: true, agentMail: true, inboundOnly: true,
        monthlyAudCents: 5000, monthlyUsdCents: 1000, reserveAudCents: 0, growthPercent: 30 } });
    return Response.json({ input_tokens: 40 });
  });
  const result = await work("beta", false, { kind: "worker-chat", requestId: assignment.workerMessageId, prompt });
  expect(result.error).toMatch(change === "transfer" ? /responsibility changed/ : /revision 1.*Manage exclusive Teams/);
  if (change === "mandate") {
    expect(() => transferWorker({ expected: workerResponsibility("beta"), managerId: "north" })).toThrow(/Manage exclusive Teams/);
    expect(workerResponsibility("beta").managerId).toBe(chief);
  }
  expect(requests).toEqual(["https://api.openai.com/v1/responses/input_tokens"]);
});

it("links a Worker’s delegation to the originating Chief job without mixing in fleet commentary", () => {
  const assignment = assign("Research Acme suppliers.");
  expect(liveFeed("alpha").events).toMatchObject([{
    workerId: "alpha", kind: "delegation", label: expect.stringContaining("queued"),
    href: `/jobs/chief-of-staff/${assignment.originJobId}`,
  }]);
});

it("groups related reworded assignments without merging unrelated work or a separate Chief chat", () => {
  const initial = assign("Research Acme supplier prices.");
  const followup = assign("Summarize Acme supplier prices.");
  const moreSpecific = assign("Investigate monthly Acme supplier prices.");
  const refinement = assign("Add shipping terms to Acme supplier prices.");
  const different = assign("Draft Northwind launch announcement.");
  const other = randomUUID();
  updateAgentConversation(chief, { id: other });
  const independent = assign("Research Acme supplier prices.", other);
  expect(followup.workerConversationId).toBe(initial.workerConversationId);
  expect(moreSpecific.workerConversationId).toBe(initial.workerConversationId);
  expect(refinement.workerConversationId).toBe(initial.workerConversationId);
  expect(different.workerConversationId).not.toBe(initial.workerConversationId);
  expect(independent.workerConversationId).not.toBe(initial.workerConversationId);
});

it("does not merge ambiguous independent assignment identities", () => {
  const first = assign("Research Acme suppliers.");
  assign("Draft Northwind launch announcement.");
  const separate = assign("Investigate Acme supplier pricing.");
  const ambiguous = assign("Summarize Acme suppliers.");
  expect(separate.workerConversationId).not.toBe(first.workerConversationId);
  expect(ambiguous.workerConversationId).not.toBe(first.workerConversationId);
  expect(ambiguous.workerConversationId).not.toBe(separate.workerConversationId);
});

it.each(["same Team", "transfer"])("recovers an interrupted Chief link under the original identity after %s", async scenario => {
  const id = randomUUID();
  const task = "Prepare office inventory notes.";
  submitAgentMessage(chief, chat, { id, text: task, workMode: "files" });
  const assignment = withConversationAgent(chief, db => {
    const jobs = new JobStore(db);
    const queued = jobs.get(`chief-chat-${id}`)!;
    const now = Date.now();
    const receipt = jobs.claimDashboardJob(id, queued.prompt, now, now + 60_000, "chief-chat");
    if (receipt.kind !== "fresh") throw new Error("Expected a fresh claim.");
    const claim = receipt.job;
    const scope = fileWorkScope(db, claim.id)!;
    const row = delegateWork(db, scope, "alpha", task, () => {
      jobs.markEffect(claim);
      db.exec(`CREATE TRIGGER interrupt_link BEFORE UPDATE OF workerConversationId ON chief_delegations
        BEGIN SELECT RAISE(ABORT, 'Link temporarily unavailable'); END;`);
    });
    expect(row).toMatchObject({ state: "pending", workerConversationId: null });
    jobs.complete(claim, "Assignment requested.");
    return row;
  });
  withConversationAgent("alpha", db => {
    expect(new JobStore(db).get(assignment.workerJobId)?.state).toBe("queued");
    expect(db.prepare("SELECT COUNT(*) FROM chief_messages").pluck().get()).toBe(1);
  });
  withConversationAgent(chief, db => db.exec("DROP TRIGGER interrupt_link"));
  if (scenario === "transfer") {
    await createConfiguredAgent({ id: "north", name: "North", instructions: "Supervise.", teamChief: true, openRouterKey: "fixture" });
    transferWorker({ expected: workerResponsibility("alpha"), managerId: "north" });
  }
  reconcileDelegations();
  reconcileDelegations();
  const linked = chiefConversation(chat).messages[0]?.delegations[0];
  expect(linked).toMatchObject({ id: assignment.id, state: "queued", workerConversationId: expect.any(String) });
  if (scenario === "transfer") {
    expect(agentConversation("alpha", linked!.workerConversationId!).messages).toMatchObject([{ jobId: assignment.workerJobId }]);
    expect(chiefConversation(chat).messages).toHaveLength(1);
    return;
  }
  writeOutput(assignment, "inventory.md", "Inventory complete.");
  reconcileDelegations();
  reconcileDelegations();
  const messages = chiefConversation(chat).messages;
  expect(messages).toHaveLength(2);
  expect(messages[0]?.delegations[0]).toMatchObject({ id: assignment.id, state: "succeeded", output: "Output written." });
  expect(messages[1]).toMatchObject({ id: assignment.resultMessageId, jobExists: true });
  withConversationAgent("alpha", db => {
    expect(db.prepare("SELECT COUNT(*) FROM chief_messages").pluck().get()).toBe(1);
    expect(db.prepare("SELECT COUNT(*) FROM agent_jobs").pluck().get()).toBe(1);
  });
});

it("retains a confirmed outcome when result notification fails and retries the same review", () => {
  const assignment = assign("Prepare stockroom notes.");
  writeOutput(assignment, "notes.md", "Stockroom notes.");
  withConversationAgent(chief, db => db.exec(`
    CREATE TRIGGER interrupt_review_scope BEFORE INSERT ON conversation_file_work
      BEGIN SELECT RAISE(ABORT, 'Review scope temporarily unavailable'); END;
  `));
  reconcileDelegations();
  withConversationAgent(chief, db => {
    expect(db.prepare("SELECT state,output FROM chief_delegations WHERE id=?").get(assignment.id))
      .toEqual({ state: "succeeded", output: "Output written." });
    expect(db.prepare("SELECT 1 FROM chief_messages WHERE id=?").get(assignment.resultMessageId)).toBeUndefined();
    expect(new JobStore(db, false).get(`chief-chat-${assignment.resultMessageId}`)).toBeUndefined();
    db.exec("DROP TRIGGER interrupt_review_scope");
  });
  reconcileDelegations();
  reconcileDelegations();
  expect(chiefConversation(chat).messages.map(message => message.id)).toEqual([
    assignment.originJobId.replace(/^chief-chat-/, ""), assignment.resultMessageId,
  ]);
  withConversationAgent(chief, db => {
    const id = `chief-chat-${assignment.resultMessageId}`;
    expect(new JobStore(db, false).get(id)?.state).toBe("queued");
    expect(fileWorkScope(db, id)).toEqual({ agentId: chief, conversationId: chat, jobId: id });
  });
});

it("links direct owner intervention and records a stale Chief revision as blocked without creating a job", () => {
  const assignment = assign("Prepare office inventory notes.");
  writeOutput(assignment, "inventory.md", "Initial notes.");
  reconcileDelegations();
  const conversationId = assignment.workerConversationId!;
  const owner = { id: randomUUID(), text: "Include the supplies in the back room.", workMode: "files" };
  expect(submitAgentMessage("alpha", conversationId, owner)).toEqual({ id: owner.id, conversationId });
  expect(submitAgentMessage("alpha", conversationId, owner)).toEqual({ id: owner.id, conversationId });

  const revision = withConversationAgent(chief, db => {
    const jobs = new JobStore(db);
    const review = jobs.get(`chief-chat-${assignment.resultMessageId}`)!;
    const now = Date.now();
    const receipt = jobs.claimDashboardJob(assignment.resultMessageId, review.prompt, now, now + 60_000, "chief-chat");
    if (receipt.kind !== "fresh") throw new Error("Expected a fresh claim.");
    const claim = receipt.job;
    const scope = fileWorkScope(db, claim.id)!;
    const row = reviseDelegatedWork(db, scope, assignment.id, "Add the cupboard count.", () => jobs.markEffect(claim));
    expect(row).toMatchObject({ parentId: assignment.id, state: "blocked", workerConversationId: conversationId });
    expect(row.error).toContain("no longer the latest completed Worker turn");
    expect(reviseDelegatedWork(db, scope, assignment.id, row.task, () => {
      throw new Error("A retry must not record another effect.");
    }).id).toBe(row.id);
    jobs.complete(claim, "Owner instruction takes precedence.");
    return row;
  });
  reconcileDelegations();
  reconcileDelegations();
  const worker = agentConversation("alpha", conversationId).messages;
  expect(worker).toHaveLength(3);
  expect(worker[1]).toMatchObject({ id: owner.id, sender: "You", delegation: { parentId: assignment.id } });
  expect(worker[2]).toMatchObject({ id: revision.workerMessageId, state: "failed", jobExists: false, delegation: { parentId: assignment.id } });
  withConversationAgent("alpha", db => {
    expect(new JobStore(db).get(revision.workerJobId)).toBeUndefined();
    expect(fileWorkScope(db, revision.workerJobId)).toBeUndefined();
  });
  const recorded = chiefConversation(chat).messages[0]?.delegations;
  expect(recorded).toContainEqual(expect.objectContaining({
    requestedBy: "owner", parentId: assignment.id, workerMessageId: owner.id, workerConversationId: conversationId,
  }));
});

it("records an owner-resolved Worker job without inventing a committed Worker response", async () => {
  const assignment = assign("Prepare the stocktake checklist.");
  withConversationAgent("alpha", db => {
    const jobs = new JobStore(db);
    const now = Date.now();
    const queued = jobs.get(assignment.workerJobId)!;
    const receipt = jobs.claimDashboardJob(assignment.workerMessageId, queued.prompt, now, now + 60_000, "worker-chat");
    if (receipt.kind !== "fresh") throw new Error("Expected a fresh claim.");
    const claim = receipt.job;
    jobs.markEffect(claim);
    expect(jobs.interrupt(claim, "Outcome needs owner confirmation.", "fail")).toBe("needs_review");
    jobs.review(claim.id, "succeeded");
    expect(jobs.get(claim.id)).toMatchObject({ state: "succeeded", output: null });
  });
  reconcileDelegations();
  reconcileDelegations();
  const messages = chiefConversation(chat).messages;
  expect(messages).toHaveLength(2);
  expect(messages[1]?.text).toContain("Resolved by owner");
  expect(messages[1]?.text).toContain("No committed Worker response.");
  expect(messages[1]?.text).not.toContain("reported a result");
  expect(messages[1]?.sender).toBe("Archipelago");
  expect(messages[0]?.delegations[0]).toMatchObject({ state: "succeeded", output: null, ownerResolved: true });
  expect(agentConversation("alpha", assignment.workerConversationId!).messages[0]).toMatchObject({
    state: "succeeded", output: null, ownerResolved: true,
  });
  withConversationAgent(chief, db => {
    const job = new JobStore(db).get(`chief-chat-${assignment.resultMessageId}`)!;
    expect(job.prompt).toContain("No committed Worker response.");
    expect(job.prompt).not.toContain("reported the following actual outcome");
  });
  const server = createDashboardServer();
  const browser = await chromium.launch({ headless: true });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a local dashboard address.");
    const origin = `http://127.0.0.1:${address.port}`;
    const page = await browser.newPage({ reducedMotion: "reduce" });
    await page.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
    await page.goto(`${origin}/agents?bot=alpha&chat=${assignment.workerConversationId}`);
    await page.getByText("Marked succeeded by owner · No committed response", { exact: true }).waitFor();
    expect(await page.getByText("Response completed", { exact: true }).count()).toBe(0);
    await page.goto(`${origin}/jobs/alpha/${assignment.workerJobId}`);
    await expect.poll(() => page.locator(".ws-run-label").textContent()).toBe("Marked succeeded by owner · No committed response");
    expect(await page.getByRole("button", { name: "Copy result" }).isVisible()).toBe(false);
    await page.goto(`${origin}/jobs?agent=alpha&group=finished`);
    await page.locator(".ws-status").filter({ hasText: /^Resolved by owner$/ }).waitFor();
  } finally {
    await browser.close();
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  }
});

function writeOutput(assignment: ReturnType<typeof assign>, filename: string, contents: string) {
  withConversationAgent("alpha", db => {
    const jobs = new JobStore(db);
    const now = Date.now();
    const queued = jobs.get(assignment.workerJobId)!;
    const receipt = jobs.claimDashboardJob(assignment.workerMessageId, queued.prompt, now, now + 60_000, "worker-chat");
    if (receipt.kind !== "fresh") throw new Error("Expected a fresh claim.");
    const claim = receipt.job;
    const execute = conversationFileExecutor({
      db, jobId: claim.id, workspace: path.join(agentDirectory("alpha"), "workspace"),
      beforeEffect: () => jobs.markEffect(claim), readOnlyFiles: [],
    });
    expect(execute("write_file", JSON.stringify({ path: filename, content: contents }))).toBe(`Saved ${filename}`);
    jobs.complete(claim, "Output written.");
  });
}

it("starts a related session after inactivity and keeps it open while work is outstanding", () => {
  const initial = assign("Research Acme supplier prices.");
  writeOutput(initial, "prices.md", "Acme prices");
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + sessionInactivityMs + 1);
  try {
    const later = assign("Review Acme supplier prices.");
    expect(later.workerConversationId).not.toBe(initial.workerConversationId);
    expect(later.workIdentity).toBe(initial.workIdentity);
    expect(agentConversation("alpha", later.workerConversationId!).workSession).toMatchObject({
      grouping: "inactivity", relatedConversationId: initial.workerConversationId,
    });
    clock.mockReturnValue(now + 2 * sessionInactivityMs + 2);
    expect(assign("Summarize Acme supplier prices.").workerConversationId).toBe(later.workerConversationId);
  } finally {
    clock.mockRestore();
  }
});

it("keeps recorded output references but authorizes only their verified current contents", () => {
  const filename = "stocktake.md";
  const content = "Count stock at closing.";
  const assignment = assign("Write stocktake instructions.");
  writeOutput(assignment, filename, content);
  const inspect = (id: string) => withConversationAgent(chief, db => inspectDelegatedFile(db, id, filename));
  expect(inspect(assignment.id)).toMatchObject({ status: "read", text: content });
  writeFileSync(path.join(agentDirectory("alpha"), "workspace", filename), "Updated stocktake notes.");
  expect(inspect(assignment.id)).toMatchObject({ status: "restricted", reference: { delegationId: assignment.id } });

  const later = assign("Prepare next quarter inventory instructions.");
  writeOutput(later, filename, content);
  expect(inspect(later.id)).toMatchObject({ status: "read", text: content });
  expect(inspect(assignment.id)).toMatchObject({ status: "restricted" });
});

it("retains legacy write history without assuming the present file was written by that assignment", () => {
  const assignment = assign("Write a stocktake list.");
  const filename = "stocktake.md";
  writeOutput(assignment, filename, "Stocktake list");
  withConversationAgent("alpha", db => db.exec("ALTER TABLE conversation_file_operations DROP COLUMN contentSha256"));
  const inspect = () => withConversationAgent(chief, db => inspectDelegatedFile(db, assignment.id, filename));
  expect(inspect()).toMatchObject({ status: "unavailable", reference: { delegationId: assignment.id } });
  withConversationAgent("alpha", () => {});
  expect(inspect()).toMatchObject({ status: "unavailable", reference: { delegationId: assignment.id } });
});
