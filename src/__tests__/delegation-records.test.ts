import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chromium } from "playwright";
import { agentDirectory, createConfiguredAgent, setUnattended } from "../local-config.js";
import { agentConversation, chiefConversation, submitChiefMessage, updateChiefConversation, withConversationAgent } from "../dashboard/chief-service.js";
import { delegateWork, reconcileDelegations } from "../dashboard/delegation-service.js";
import { inspectDelegatedFile } from "../dashboard/delegated-files.js";
import { conversationFileExecutor } from "../agent/conversation-files.js";
import { JobStore } from "../state/jobs.js";
import { fileWorkScope } from "../state/conversation-files.js";
import { sessionInactivityMs } from "../dashboard/work-sessions.js";
import { createDashboardServer } from "../dashboard/server.js";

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
  updateChiefConversation({ id: chat });
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

function assign(task: string, conversationId = chat) {
  const id = randomUUID();
  submitChiefMessage(conversationId, { id, text: task, workMode: "files" });
  return withConversationAgent(chief, db => {
    const jobs = new JobStore(db);
    const job = jobs.get(`chief-chat-${id}`)!;
    const now = Date.now();
    const claim = jobs.claimDashboardJob(id, job.prompt, now, now + 60_000, "chief-chat")!;
    const scope = fileWorkScope(db, claim.id)!;
    const assignment = delegateWork(db, scope, "alpha", task, () => jobs.markEffect(claim));
    expect(assignment.state).toBe("queued");
    expect(delegateWork(db, scope, "alpha", task, () => {
      throw new Error("An accepted assignment must not run its effect twice.");
    }).id).toBe(assignment.id);
    jobs.complete(claim, "Assignment accepted.");
    return assignment;
  });
}

it("groups related reworded assignments without merging unrelated work or a separate Chief chat", () => {
  const initial = assign("Research Acme supplier prices.");
  const followup = assign("Summarize Acme supplier prices.");
  const moreSpecific = assign("Investigate monthly Acme supplier prices.");
  const refinement = assign("Add shipping terms to Acme supplier prices.");
  const different = assign("Draft Northwind launch announcement.");
  const other = randomUUID();
  updateChiefConversation({ id: other });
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

it("records an owner-resolved Worker job without inventing a committed Worker response", async () => {
  const assignment = assign("Prepare the stocktake checklist.");
  withConversationAgent("alpha", db => {
    const jobs = new JobStore(db);
    const now = Date.now();
    const queued = jobs.get(assignment.workerJobId)!;
    const claim = jobs.claimDashboardJob(assignment.workerMessageId, queued.prompt, now, now + 60_000, "worker-chat")!;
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
    const claim = jobs.claimDashboardJob(assignment.workerMessageId, queued.prompt, now, now + 60_000, "worker-chat")!;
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
