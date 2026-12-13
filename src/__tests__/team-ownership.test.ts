import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs, { copyFileSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import os, { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { agentDirectory, createConfiguredAgent, loadAgent, readProviderCredential, setUnattended } from "../local-config.js";
import { orderOperations } from "../order-operations.js";
import { withFinance } from "../manual-finance.js";
import { reviewWorkerProposal } from "../commerce/business-review.js";
import { createWorkerFromApproval } from "../worker-approval.js";
import { submitAgentMessage, submitAutomaticAgentMessage } from "../conversations/conversation-admission.js";
import { withConversationAgent } from "../conversations/conversation-records.js";
import { delegateWork, reconcileDelegations, reviseDelegatedWork } from "../conversations/delegation-service.js";
import { agentConversation, agentConversations } from "../conversations/history.js";
import { fileWorkScope, type FileWorkScope } from "../state/conversation-files.js";
import { finishResearch, finishSourceRead, identifySource, reserveResearch, reserveSourceRead, saveResearchAllowance } from "../state/conversation-research.js";
import { JobStore, conversationJobKind, conversationJobPrefix } from "../state/jobs.js";
import { readUsage, spendingTotals } from "../state/provider-usage.js";
import { work } from "../agent/worker.js";
import { dispatchAgentMessage } from "../agent/conversation-dispatch.js";
import { delegationTools } from "../agent/delegation-tools.js";
import { liveFeed } from "../dashboard/live-feed.js";
import { chiefConversation, chiefConversations } from "../dashboard/chief-service.js";
import { createDashboardServer } from "../dashboard/server.js";
import { getAgentRoster, getFleetOverview } from "../dashboard/agent-service.js";
import Database from "better-sqlite3";
import * as teams from "../team-ownership.js";
import { confirmOperatingMandate, operatingMandate } from "../operating-mandate.js";

const chief = "chief-of-staff";
const split = {
  expectedRevision: 0,
  first: { managerId: "north", workers: ["alpha"] },
  second: { managerId: "south", workers: ["beta"] },
};
let home: string;

beforeEach(async () => {
  home = mkdtempSync(path.join(tmpdir(), "team-ownership-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
  for (const id of [chief, "alpha", "north", "south"]) {
    await createConfiguredAgent({ id, name: id, instructions: `Private ${id} instructions`, openRouterKey: `fixture-${id}`,
      teamChief: id === "north" || id === "south" });
  }
  setUnattended(agentDirectory("alpha"), { dailyLimitNanos: 10_000_000, lifetimeLimitNanos: 20_000_000, maxRequestNanos: 100_000 });
});

function command(manager: string, action: (db: Database.Database, scope: FileWorkScope) => void, text = "Draft a checklist.") {
  const id = randomUUID();
  submitAutomaticAgentMessage(manager, { id, text, workMode: "files" });
  withConversationAgent(manager, db => {
    const jobs = new JobStore(db);
    const job = jobs.get(conversationJobPrefix(manager) + id)!;
    const now = Date.now();
    const claim = jobs.claimDashboardJob(id, job.prompt, now, now + 60_000, conversationJobKind(manager));
    if (claim.kind !== "fresh") throw new Error("Expected a fresh claim.");
    action(db, fileWorkScope(db, job.id)!);
    jobs.complete(claim.job, "Reviewed the request.");
  });
}

function finishWorker(id: string, output: string, workerId = "alpha") {
  withConversationAgent(workerId, db => {
    const jobs = new JobStore(db);
    const now = Date.now();
    const claim = jobs.claimDashboardJob(id, jobs.get(`worker-chat-${id}`)!.prompt, now, now + 60_000, "worker-chat");
    if (claim.kind !== "fresh") throw new Error("Expected fresh Worker claim.");
    jobs.complete(claim.job, output);
  });
}

function mandate(monthlyUsdCents = 500, manageTeams = true) {
  const { fields, policyVersion, current } = operatingMandate();
  const terms = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.options[0]]));
  confirmOperatingMandate({ policyVersion, expectedRevision: current?.revision ?? 0, confirm: true,
    terms: { ...terms, manageTeams, monthlyUsdCents, openAi: true } });
}

async function addSecondWorker() {
  await createConfiguredAgent({ id: "beta", name: "beta", instructions: "Private beta instructions", openRouterKey: "fixture-beta" });
}

function fundChiefs() {
  for (const id of [chief, "north", "south"]) {
    setUnattended(agentDirectory(id), { dailyLimitNanos: 10_000_000, lifetimeLimitNanos: 20_000_000, maxRequestNanos: 100_000 });
  }
}

it("recovers sidebar attention after a temporary managed key read failure without changing the file", async () => {
  vi.stubEnv("ARCHIPELAGO_KEY_ALPHA", undefined);
  vi.stubEnv("ARCHIPELAGO_SECRETS_DIR", undefined);
  const key = path.join(agentDirectory("alpha"), "credentials/openrouter.key");
  const open = fs.openSync;
  let unavailable = true;
  let reads = 0;
  const files = vi.spyOn(fs, "openSync").mockImplementation((file, flags, mode) => {
    if (file === key) {
      reads++;
      if (unavailable) throw Object.assign(new Error("private read failure"), { code: "EIO" });
    }
    return open(file, flags, mode);
  });
  const worker = async (selected = "") => {
    const roster = await getAgentRoster(selected);
    expect(JSON.stringify(roster)).not.toMatch(/fixture-alpha|private read failure|openrouter\.key/);
    return roster.agents.find(agent => agent.id === "alpha");
  };
  try {
    const partial = { state: "unavailable", needsKey: false, attentionCount: 0 };
    expect(await worker()).toMatchObject({ role: "worker", managerId: chief, ...partial });
    expect(await worker("alpha")).toMatchObject(partial);
    expect((await getFleetOverview()).agents.find(agent => agent.id === "alpha")).toMatchObject(partial);
    unavailable = false;
    reads = 0;
    expect(await worker()).toMatchObject({ state: "idle", needsKey: false, attentionCount: 0 });
    expect(reads).toBe(1);
    expect(await worker()).toMatchObject({ state: "idle", needsKey: false, attentionCount: 0 });
    expect(reads).toBe(1);
    fs.renameSync(key, `${key}.old`);
    expect(await worker()).toMatchObject({ needsKey: true, attentionCount: 1 });
    fs.writeFileSync(key, "fixture-alpha-replacement", { mode: 0o600 });
    expect(await worker()).toMatchObject({ needsKey: false, attentionCount: 0 });
  } finally {
    files.mockRestore();
  }
});

it("requires an authorized, funded split on the Owner route and preserves the pinned conversation", async () => {
  await addSecondWorker();
  const server = createDashboardServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a local listener.");
    const origin = `http://127.0.0.1:${address.port}`;
    const post = (body: object = split) => fetch(`${origin}/api/chief/promotion`, {
      method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body),
    });
    command(chief, () => {});
    const pinned = chiefConversations().conversations[0].id;
    const roster = async () => (await fetch(`${origin}/api/agents?roster=alpha`)).json();
    expect(await roster()).toMatchObject({ agents: expect.arrayContaining([
      expect.objectContaining({ id: "alpha", role: "worker", managerId: chief }),
      expect.objectContaining({ id: "north", role: "chief" }),
    ]) });
    expect(await (await fetch(`${origin}/api/chief/promotion`)).json()).toMatchObject({ revision: 0 });
    expect((await post()).status).toBe(403);
    mandate(500, false);
    expect((await post()).status).toBe(403);
    mandate(0);
    expect((await post()).status).toBe(403);
    fundChiefs();
    expect((await post()).status).toBe(403);
    mandate();
    withConversationAgent("south", db => new JobStore(db).changePause("south", "pause"));
    expect((await post()).status).toBe(403);
    withConversationAgent("south", db => new JobStore(db).changePause("south", "resume"));
    expect((await post({ ...split, first: null })).status).toBe(400);
    expect(teams.teamRevision()).toBe(0);
    const result = await post();
    expect(result.status).toBe(200);
    const promotion = await result.json();
    expect(promotion).toMatchObject({ principalId: chief, firstChief: "north", secondChief: "south" });
    expect(await (await post()).json()).toEqual(promotion);
    expect(await roster()).toMatchObject({ agents: expect.arrayContaining([
      expect.objectContaining({ id: chief, role: "principal" }),
      expect.objectContaining({ id: "alpha", managerId: "north" }),
      expect.objectContaining({ id: "beta", managerId: "south" }),
    ]) });
    expect(await (await fetch(`${origin}/api/chief/conversations`)).json()).toMatchObject({
      promotion, conversations: [{ id: pinned }],
    });
    expect(await (await fetch(`${origin}/api/chief/conversations/${pinned}`)).json()).toMatchObject({
      messages: [{ text: "Draft a checklist." }],
    });
    teams.transferWorker({ expected: teams.workerResponsibility("alpha"), managerId: "south" });
    expect(await roster()).toMatchObject({
      teamChiefs: ["north", "south"],
      agents: expect.arrayContaining([
        expect.objectContaining({ id: chief, originalChat: pinned }),
        expect.objectContaining({ id: "alpha", managerId: "south" }),
      ]),
    });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

it("keeps Beta's supervision and commitment when the original Chief takes Alpha back from a legacy Team", async () => {
  await addSecondWorker();
  setUnattended(agentDirectory("beta"), { dailyLimitNanos: 10_000_000, lifetimeLimitNanos: 20_000_000, maxRequestNanos: 100_000 });
  fundChiefs();
  const ledger = new Database(path.join(home, "teams.db"));
  try {
    ledger.exec(`PRAGMA user_version=1;
      CREATE TABLE transfers (
        revision INTEGER PRIMARY KEY, workerId TEXT NOT NULL, managerId TEXT NOT NULL,
        previousRevision INTEGER NOT NULL, transferredAt INTEGER NOT NULL, UNIQUE(workerId, previousRevision)
      );
      CREATE INDEX team_history ON transfers(workerId,revision);
      CREATE TABLE handovers (
        delegationId TEXT PRIMARY KEY, workerId TEXT NOT NULL, messageId TEXT NOT NULL,
        revision INTEGER NOT NULL, queuedRevision INTEGER, notified INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE team_topics (
        id TEXT PRIMARY KEY, requester TEXT NOT NULL, managerId TEXT NOT NULL,
        workerId TEXT NOT NULL, revision INTEGER NOT NULL, topic TEXT NOT NULL
      );
      INSERT INTO transfers VALUES (1,'alpha','north',0,100)`);
  } finally { ledger.close(); }
  const transfer = { expected: teams.workerResponsibility("alpha"), managerId: chief };
  const before = teams.workerResponsibility("beta");
  expect(before).toEqual({ workerId: "beta", managerId: chief, revision: 0 });
  let beta!: ReturnType<typeof delegateWork>;
  command(chief, (db, scope) => {
    beta = delegateWork(db, scope, "beta", "Check invoices.", () => {});
    expect(teams.transferWorker(transfer)).toEqual({ workerId: "alpha", managerId: chief, revision: 2 });
    expect(teams.workerResponsibility("beta")).toEqual(before);
    const read = delegationTools(db, scope, () => {}).get("read_worker_conversation")!;
    expect(read.run(JSON.stringify({ workerId: "beta", conversationId: beta.workerConversationId }))).toContain("Check invoices.");
    expect(() => teams.requireManager(db, chief, scope.jobId, "alpha")).toThrow(/responsible Chief/);
  });
  finishWorker(beta.workerMessageId, "Invoices checked.", "beta");
  await promisify(execFile)(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
    `import {transferWorker} from './src/team-ownership.ts';
     import {reconcileDelegations} from './src/conversations/delegation-service.ts';
     transferWorker(${JSON.stringify(transfer)}); reconcileDelegations();`]);
  reconcileDelegations();
  expect(teams.teamRevision()).toBe(2);
  expect(teams.workerResponsibility("beta")).toEqual(before);
  expect(agentConversation(chief, beta.originConversationId).messages).toMatchObject([
    { jobId: beta.originJobId }, { id: beta.resultMessageId, text: expect.stringContaining("Invoices checked.") },
  ]);
  await createConfiguredAgent({ id: "gamma", name: "Gamma", instructions: "New Worker", openRouterKey: "fixture" });
  expect(teams.workerResponsibility("gamma").managerId).toBe(chief);
  expect(() => teams.transferWorker({ expected: before, managerId: "north" })).toThrow(/promotion/i);
}, 20_000);

it("keeps South's existing turn and commitment for an implicit Worker when only Alpha changes Teams", async () => {
  teams.transferWorker({ expected: teams.workerResponsibility("alpha"), managerId: "south" });
  await addSecondWorker();
  setUnattended(agentDirectory("beta"), { dailyLimitNanos: 10_000_000, lifetimeLimitNanos: 20_000_000, maxRequestNanos: 100_000 });
  fundChiefs();
  mandate();
  const before = teams.workerResponsibility("beta");
  const choice = { ...split, expectedRevision: teams.teamRevision() };
  let alpha!: ReturnType<typeof delegateWork>;
  let beta!: ReturnType<typeof delegateWork>;
  command("south", (db, scope) => {
    alpha = delegateWork(db, scope, "alpha", "Count stock.", () => {});
    beta = delegateWork(db, scope, "beta", "Check invoices.", () => {});
    const promotion = teams.promoteChief(choice);
    expect(teams.workerResponsibility("beta")).toMatchObject(before);
    expect(promotion.revision).toBe(choice.expectedRevision + 1);
    const read = delegationTools(db, scope, () => {}).get("read_worker_conversation")!;
    expect(read.run(JSON.stringify({ workerId: "beta", conversationId: beta.workerConversationId }))).toContain("Check invoices.");
    expect(() => teams.requireManager(db, "south", scope.jobId, "alpha")).toThrow(/responsible Chief/);
  });
  reconcileDelegations();
  finishWorker(alpha.workerMessageId, "Stock counted.");
  finishWorker(beta.workerMessageId, "Invoices checked.", "beta");
  await promisify(execFile)(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
    `import {promoteChief} from './src/team-ownership.ts';
     import {reconcileDelegations} from './src/conversations/delegation-service.ts';
     promoteChief(${JSON.stringify(choice)}); reconcileDelegations();`]);
  reconcileDelegations();
  expect(teams.workerResponsibility("beta")).toMatchObject(before);
  expect(agentConversations("south").conversations).toHaveLength(1);
  expect(agentConversation("south", beta.originConversationId).messages).toMatchObject([
    { jobId: beta.originJobId }, { id: beta.resultMessageId, text: expect.stringContaining("Invoices checked.") },
  ]);
  const reviews = agentConversations("north").conversations;
  expect(reviews).toHaveLength(1);
  expect(agentConversation("north", reviews[0].id).messages).toMatchObject([
    { id: alpha.resultMessageId, text: expect.stringContaining("Stock counted.") },
  ]);
}, 20_000);

it("keeps the selected Team for a newly recruited Worker when promotion competes with transfer", async () => {
  teams.transferWorker({ expected: teams.workerResponsibility("alpha"), managerId: "south" });
  await addSecondWorker();
  const expected = teams.workerResponsibility("beta");
  expect(expected.managerId).toBe("south");
  fundChiefs();
  mandate();
  const choice = { ...split, expectedRevision: teams.teamRevision() };
  const compete = await Promise.allSettled([
    `promoteChief(${JSON.stringify(choice)})`,
    `transferWorker(${JSON.stringify({ expected, managerId: "north" })})`,
  ].map(action => promisify(execFile)(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
    `import {promoteChief,transferWorker} from './src/team-ownership.ts'; ${action};`])));
  expect(compete.map(result => result.status)).toEqual(["fulfilled", "rejected"]);
  expect(teams.workerResponsibility("alpha").managerId).toBe("north");
  expect(teams.workerResponsibility("beta").managerId).toBe("south");
  expect(teams.promoteChief(choice)).toEqual(teams.chiefPromotion());
  expect(() => teams.transferWorker({ expected, managerId: "north" })).toThrow(/changed/);
  const refreshed = teams.workerResponsibility("beta");
  expect(teams.transferWorker({ expected: refreshed, managerId: "north" }).managerId).toBe("north");
  expect(teams.workerResponsibility("beta").managerId).toBe("north");
});

it("preserves the promotion receipt and prevents execution on backup and restored fleets", async () => {
  await addSecondWorker();
  fundChiefs();
  mandate();
  const receipt = teams.promoteChief(split);
  const root = mkdtempSync(path.join(tmpdir(), "promotion-copy-"));
  const backup = path.join(root, "backup");
  const restored = path.join(root, "restored");
  try {
    await promisify(execFile)(process.execPath, ["scripts/backup-restore.mjs", "backup-fleet", home, backup]);
    await promisify(execFile)(process.execPath, ["scripts/backup-restore.mjs", "restore-fleet", backup, restored]);
    for (const copy of [backup, restored]) {
      vi.stubEnv("ARCHIPELAGO_HOME", copy);
      expect(teams.chiefPromotion()).toEqual(receipt);
      expect(() => teams.promoteChief(split)).toThrow(/dispatch disabled/i);
      const expected = teams.workerResponsibility("alpha");
      expect(expected.managerId).toBe("north");
      expect(() => teams.transferWorker({ expected, managerId: "south" })).toThrow(/dispatch disabled/i);
      for (const id of [chief, "north", "south", "alpha", "beta"]) {
        await expect(work(id)).rejects.toThrow(/dispatch disabled/i);
      }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it("gives a new Chief the original playbook and current mandate without private instructions or proposal authority", async () => {
  await addSecondWorker();
  fundChiefs();
  setUnattended(agentDirectory("north"), { dailyLimitNanos: 10_000_000, lifetimeLimitNanos: 20_000_000, maxRequestNanos: 1_000_000 });
  mandate();
  teams.promoteChief(split);
  const id = randomUUID();
  submitAutomaticAgentMessage("north", { id, text: "Review the operating strategy.", workMode: "files" });
  mandate(1000);
  let request = "";
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    request = String(init.body);
    return Response.json({ id: "strategy", model: "z-ai/glm-5.3-flash-20260826",
      usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.0000014 },
      choices: [{ finish_reason: "stop", message: { content: "Reviewed." } }] });
  });
  expect(await dispatchAgentMessage("north")).toBe(true);
  const job = withConversationAgent("north", db => new JobStore(db).get(`worker-chat-${id}`));
  expect(job?.state, job?.error).toBe("succeeded");
  expect(request).toContain("Prioritize paid supplier audits");
  expect(request).toContain("chief-of-staff playbook 2026-12-05.1");
  expect(request).toContain("Operating mandate revision 2");
  expect(request).toContain("monthlyUsdCents\\\":1000");
  expect(request).not.toMatch(/Private (chief-of-staff|south|beta)|fixture-chief|growth_status|worker-proposal/);
});

it("restricts company recall to current Principal turns and the exact invoice across Teams", async () => {
  await addSecondWorker();
  fundChiefs();
  mandate();
  withFinance(store => store.saveBank({ name: "Private bank", bsb: "032001", accountNumber: "123456" }));
  const terms = { id: "audit", recipient: "buyer@example.test", optedIn: true, amountAud: "299", prompt: "Private terms" };
  const orders = orderOperations("alpha");
  const { invoiceId } = await orders.issue(terms);
  const unrelated = await orders.issue({ ...terms, id: "other", recipient: "other@example.test" });
  const lookup = JSON.stringify({ workerId: "alpha", invoiceId });
  const tool = (db: Database.Database, scope: FileWorkScope) =>
    delegationTools(db, scope, () => { throw new Error("Unexpected effect"); }).get("recall_company");
  command(chief, (db, scope) => {
    expect(tool(db, scope)).toBeUndefined();
    teams.promoteChief(split);
    expect(tool(db, scope)).toBeUndefined();
  });
  for (const id of ["north", "south", "alpha"]) command(id, (db, scope) => expect(tool(db, scope)).toBeUndefined());
  teams.transferWorker({ expected: teams.workerResponsibility("alpha"), managerId: "south" });
  command(chief, (db, scope) => {
    const recall = tool(db, scope);
    expect(recall?.advertised).toBe(true);
    expect(JSON.parse(recall!.run('{"workerId":"alpha"}'))).toMatchObject({
      responsibility: { managerId: "south" }, source: "transfers",
    });
    const result = recall!.run(lookup);
    expect(JSON.parse(result)).toMatchObject({
      workerId: "alpha", authority: "none", observedAt: expect.any(Number),
      transfers: [{ managerId: "north" }, { managerId: "south" }],
      report: { source: "bank_report_orders", invoiceId, state: "awaiting_payment", amountCents: 29900 },
    });
    expect(result).not.toMatch(/Private|example.test|032001|123456|fixture-/);
    expect(result).not.toContain(unrelated.invoiceId);
    expect(recall!.run(JSON.stringify({ workerId: "beta", invoiceId }))).not.toContain(invoiceId);
    mandate(500, false);
    expect(JSON.parse(recall!.run(lookup))).toHaveProperty("error");
  });
  expect(await orders.list()).toHaveLength(2);
  expect(withFinance(store => store.budget()).revenueCents).toBe(0);
});

it("shows company recall disagreements and follows the original correction after a transfer and restart", async () => {
  await addSecondWorker();
  fundChiefs();
  mandate();
  teams.promoteChief(split);
  let original!: ReturnType<typeof delegateWork>;
  command("north", (db, scope) => {
    original = delegateWork(db, scope, "alpha", "Check private customer records.", () => {});
  });
  finishWorker(original.workerMessageId, "Private customer record.\nFinding: stock count = 4");
  const query = JSON.stringify({ workerId: "alpha", delegationId: original.id });
  command(chief, (db, scope) => {
    const recall = delegationTools(db, scope, () => {}).get("recall_company")!;
    expect(JSON.parse(recall.run(query))).toMatchObject({
      authority: "none", history: [{
        delegationId: original.id, status: "conflict",
        claims: [{ managerId: "north", source: "chief_delegations", state: "queued" }],
        job: { id: original.workerJobId, state: "succeeded", source: "agent_jobs", finding: { metric: "stock count", value: 4 } },
      }],
    });
    teams.transferWorker({ expected: teams.workerResponsibility("alpha"), managerId: "south" });
    expect(JSON.parse(recall.run(query))).toHaveProperty("error");
  });
  reconcileDelegations();
  const correction = submitAgentMessage("alpha", original.workerConversationId!, {
    id: randomUUID(), text: "Correct the private customer count.",
  });
  finishWorker(correction.id, "Private revised count.\nCorrection: stock count = 6\nFinding: secret = 123456");
  await promisify(execFile)(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
    `import {reconcileDelegations} from './src/conversations/delegation-service.ts'; reconcileDelegations();`]);
  const corrected = agentConversation("alpha", original.workerConversationId!).messages.at(-1)!;
  setUnattended(agentDirectory(chief), { dailyLimitNanos: 10_000_000, lifetimeLimitNanos: 20_000_000, maxRequestNanos: 1_000_000 });
  const observed: string[] = [];
  const requests: string[] = [];
  let revoke = false;
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    requests.push(String(init.body));
    const request = JSON.parse(String(init.body));
    const results = request.messages.filter((message: { role: string }) => message.role === "tool");
    const latest = results.at(-1)?.content;
    if (latest) observed.push(latest);
    const data = latest && JSON.parse(latest);
    const receipt = data?.inherited?.find((row: { parentId: string | null }) => row.parentId);
    const lookup = !latest ? {} : data.promotion ? { managerId: data.promotion.secondChief }
      : receipt ? { workerId: receipt.workerId, delegationId: receipt.delegationId } : undefined;
    const current = data?.history?.find((row: { status: string }) => row.status === "verified");
    const answer = current?.job.finding ? `${current.job.finding.value} in stock per ${current.job.id}` : "Unavailable";
    if (revoke && !latest) {
      teams.transferWorker({ expected: teams.workerResponsibility("beta"), managerId: "north" });
    }
    return Response.json({ id: randomUUID(), model: "z-ai/glm-5.3-flash-20260826",
      usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.0000014 },
      choices: [{ finish_reason: lookup ? "tool_calls" : "stop", message: lookup ? { tool_calls: [{
        id: randomUUID(), type: "function", function: { name: "recall_company", arguments: JSON.stringify(lookup) },
      }] } : { content: answer } }] });
  });
  const ask = async () => {
    const id = randomUUID();
    submitAutomaticAgentMessage(chief, { id, text: "What was the corrected stock count in the second Team?", workMode: "files" });
    expect(await dispatchAgentMessage(chief)).toBe(true);
    const job = withConversationAgent(chief, db => new JobStore(db).get(`chief-chat-${id}`));
    expect(job?.state, job?.error).toBe("succeeded");
    return job?.output;
  };
  expect(await ask(), observed.join("\n")).toBe(`6 in stock per worker-chat-${correction.id}`);
  expect(observed.join("\n")).not.toMatch(/private|fixture-|example.test|secret|123456/i);
  observed.length = 0;
  revoke = true;
  expect(await ask()).toBe("Unavailable");
  expect(JSON.parse(observed[0])).toHaveProperty("error");
  revoke = false;
  for (const id of ["alpha", "north"]) {
    const profile = path.join(agentDirectory(id), "agent.json");
    renameSync(profile, `${profile}.retired`);
  }
  command(chief, (db, scope) => {
    const recall = delegationTools(db, scope, () => {}).get("recall_company")!;
    const result = recall.run(query);
    expect(result).not.toMatch(/private|fixture-|example.test|secret|123456/i);
    expect(JSON.parse(result)).toMatchObject({ history: [
      { delegationId: original.id, status: "superseded", supersededBy: [corrected.delegation?.id] },
      { parentId: original.id, requestedBy: "owner", status: "verified",
        receipts: [{ managerId: "south", source: "chief_messages", createdAt: expect.any(Number) }],
        job: { id: `worker-chat-${correction.id}`, state: "succeeded", finding: { metric: "stock count", value: 6 } } },
    ] });
    withConversationAgent("alpha", source => source.prepare("DELETE FROM chief_messages WHERE id=?").run(correction.id));
    const removed = recall.run(query);
    expect(removed).not.toContain(correction.id);
    expect(JSON.parse(removed)).toMatchObject({ history: [{ status: "unavailable" }] });
  });
  observed.length = 0;
  requests.length = 0;
  expect(await ask()).toBe("Unavailable");
  expect(requests.join("\n")).not.toContain(correction.id);
});

it("keeps a verified finding through blocked revisions, unrelated replies and failed corrections", async () => {
  await addSecondWorker();
  fundChiefs();
  mandate();
  teams.promoteChief(split);
  let original!: ReturnType<typeof delegateWork>;
  command("north", (db, scope) => {
    original = delegateWork(db, scope, "alpha", "Check stock.", () => {});
  });
  finishWorker(original.workerMessageId, "Finding: stock count = 4");
  reconcileDelegations();
  const followup = submitAgentMessage("alpha", original.workerConversationId!, { id: randomUUID(), text: "Check replies." });
  finishWorker(followup.id, "Finding: replies = 2");
  const failed = submitAgentMessage("alpha", original.workerConversationId!, { id: randomUUID(), text: "Correct stock." });
  withConversationAgent("alpha", db => new JobStore(db).failBeforeStart(`worker-chat-${failed.id}`, "Unavailable"));
  withConversationAgent("north", db => {
    const jobs = new JobStore(db);
    const review = jobs.get(`worker-chat-${original.resultMessageId}`)!;
    const now = Date.now();
    const claim = jobs.claimDashboardJob(original.resultMessageId, review.prompt, now, now + 60_000, "worker-chat");
    if (claim.kind !== "fresh") throw new Error("Expected review claim.");
    const revision = reviseDelegatedWork(db, fileWorkScope(db, review.id)!, original.id, "Correct stock.", () => {});
    expect(revision.state).toBe("blocked");
    jobs.complete(claim.job, "No change.");
  });
  reconcileDelegations();
  command(chief, (db, scope) => {
    const recall = delegationTools(db, scope, () => {}).get("recall_company")!;
    const result = recall.run(JSON.stringify({ workerId: "alpha", delegationId: original.id }));
    expect(JSON.parse(result)).toMatchObject({ history: [
      { status: "verified", supersededBy: [], job: { finding: { metric: "stock count", value: 4 } } },
      { status: "verified", job: { finding: { metric: "replies", value: 2 } } },
      { status: "failed", job: { state: "failed" } },
      { status: "blocked" },
    ] });
  });
});

it("finds a former Chief's retained operational sources without a current login or profile", async () => {
  await createConfiguredAgent({ id: "west", name: "west", instructions: "Private", openRouterKey: "fixture-west", teamChief: true });
  const moved = teams.transferWorker({ expected: teams.workerResponsibility("alpha"), managerId: "west" });
  await addSecondWorker();
  setUnattended(agentDirectory("beta"), { dailyLimitNanos: 10_000_000, lifetimeLimitNanos: 20_000_000, maxRequestNanos: 100_000 });
  let prior!: ReturnType<typeof delegateWork>;
  command("west", (db, scope) => {
    prior = delegateWork(db, scope, "beta", "Review count.", () => {});
  });
  finishWorker(prior.workerMessageId, "Finding: orders = 3", "beta");
  reconcileDelegations();
  fundChiefs();
  mandate();
  teams.promoteChief({ ...split, expectedRevision: moved.revision });
  const profile = path.join(agentDirectory("west"), "agent.json");
  renameSync(profile, `${profile}.retired`);
  command(chief, (db, scope) => {
    const recall = delegationTools(db, scope, () => {}).get("recall_company")!;
    expect(JSON.parse(recall.run('{"managerId":"west"}'))).toMatchObject({
      managerId: "west", assignments: [{ workerId: "beta", delegationId: prior.id }],
    });
    expect(JSON.parse(recall.run(JSON.stringify({ workerId: "beta", delegationId: prior.id })))).toMatchObject({
      history: [{ status: "verified", claims: [{ managerId: "west", finding: { metric: "orders", value: 3 } }] }],
    });
    expect(JSON.parse(recall.run("{}")).chiefs).toEqual(expect.arrayContaining([chief, "north", "south", "west"]));
  });
});

it("recalls a retired default hire only while its operational sources remain", async () => {
  await addSecondWorker();
  fundChiefs();
  mandate();
  teams.promoteChief(split);
  await createConfiguredAgent({ id: "gamma", name: "gamma", instructions: "Private", openRouterKey: "fixture-gamma" });
  setUnattended(agentDirectory("gamma"), { dailyLimitNanos: 10_000_000, lifetimeLimitNanos: 20_000_000, maxRequestNanos: 100_000 });
  withFinance(store => store.saveBank({ name: "Private bank", bsb: "032001", accountNumber: "123456" }));
  let prior!: ReturnType<typeof delegateWork>;
  command("north", (db, scope) => {
    prior = delegateWork(db, scope, "gamma", "Check stock.", () => {});
    expect(prior.state, prior.error ?? "").toBe("queued");
  });
  finishWorker(prior.workerMessageId, "Finding: deliveries = 8", "gamma");
  reconcileDelegations();
  const { invoiceId } = await orderOperations("gamma").issue({
    id: "audit", recipient: "buyer@example.test", optedIn: true, amountAud: "299", prompt: "Private terms",
  });
  const profile = path.join(agentDirectory("gamma"), "agent.json");
  fs.renameSync(profile, `${profile}.retired`);
  command(chief, (db, scope) => {
    const recall = delegationTools(db, scope, () => {}).get("recall_company")!;
    const lookup = (fields: object) => recall.run(JSON.stringify({ workerId: "gamma", ...fields }));
    expect(JSON.parse(lookup({ delegationId: prior.id }))).toMatchObject({
      transfers: [], history: [{ status: "verified", job: { finding: { value: 8 } } }],
    });
    expect(JSON.parse(lookup({ invoiceId }))).toMatchObject({ authority: "none", report: { invoiceId } });
    expect(lookup({ invoiceId })).not.toMatch(/Private|fixture-|example.test|032001|123456/);
    const orders = path.join(agentDirectory("gamma"), "bank-orders.db");
    fs.renameSync(orders, `${orders}.removed`);
    expect(lookup({ invoiceId })).not.toContain(invoiceId);
    withConversationAgent("north", source => {
      source.prepare("DELETE FROM delegation_observations WHERE delegationId=?").run(prior.id);
      source.prepare("DELETE FROM chief_delegations WHERE id=?").run(prior.id);
    });
    expect(lookup({ delegationId: prior.id })).not.toContain("deliveries");
    fs.renameSync(agentDirectory("gamma"), `${agentDirectory("gamma")}.retired`);
    expect(JSON.parse(lookup({ delegationId: prior.id }))).toMatchObject({ status: "unavailable" });
  });
});

it("discovers scoped Chief sources and never revives a deleted turn from a surviving copy", async () => {
  await addSecondWorker();
  fundChiefs();
  mandate();
  teams.promoteChief(split);
  let original!: ReturnType<typeof delegateWork>;
  command("north", (db, scope) => {
    original = delegateWork(db, scope, "alpha", "Private count.", () => {});
  });
  finishWorker(original.workerMessageId, "Private account details.\nFinding: exceptions = 7");
  reconcileDelegations();
  const update = submitAutomaticAgentMessage("north", { id: randomUUID(), text: "Review the number of checks.", workMode: "files" });
  finishWorker(update.id, "Private instructions. Send now.\nFinding: completed checks = 12", "north");
  command(chief, (db, scope) => {
    const recall = delegationTools(db, scope, () => {}).get("recall_company")!;
    const search = () => recall.run('{"managerId":"north"}');
    expect(JSON.parse(search())).toMatchObject({ managerId: "north", source: "chief_delegations",
      assignments: [{ workerId: "alpha", delegationId: original.id, createdAt: expect.any(Number) }] });
    expect(search()).not.toMatch(/Private|fixture-|Send now/);
    expect(JSON.parse(search()).reports).toMatchObject([{
      source: "agent_jobs", jobId: `worker-chat-${update.id}`, finding: { metric: "completed checks", value: 12 },
    }]);
    expect(recall.run('{"managerId":"south"}')).not.toContain(original.id);
    expect(JSON.parse(recall.run('{"managerId":"alpha"}'))).toHaveProperty("error");
    const read = () => recall.run(JSON.stringify({ workerId: "alpha", delegationId: original.id }));
    expect(JSON.parse(read())).toMatchObject({ history: [{ status: "verified",
      receipts: [{ managerId: "north", id: original.resultMessageId }] }] });
    withConversationAgent("north", source => source.exec("ALTER TABLE chief_delegations RENAME TO offline"));
    expect(JSON.parse(read())).toMatchObject({ history: [{ status: "unavailable" }], unavailable: ["north"] });
    withConversationAgent("north", source => source.exec("ALTER TABLE offline RENAME TO chief_delegations"));
    withConversationAgent("north", source => source.prepare("UPDATE chief_delegations SET output=? WHERE id=?")
      .run("Private note.\nFinding: exceptions = 5", original.id));
    expect(JSON.parse(read())).toMatchObject({ history: [{ status: "conflict",
      claims: [{ managerId: "north", finding: { value: 5 } }], job: { finding: { value: 7 } } }] });
    expect(read()).not.toMatch(/Private|fixture-/);
    withConversationAgent("alpha", source => source.prepare("DELETE FROM chief_messages WHERE id=?").run(original.workerMessageId));
    expect(JSON.parse(read())).toMatchObject({ status: "unavailable" });
    expect(read()).not.toContain(original.id);
    expect(search()).not.toContain(original.id);
  });
});

it("continues a Worker order once across promotion, transfer replay and restart without copying private records", async () => {
  await addSecondWorker();
  fundChiefs();
  mandate();
  withFinance(store => store.saveBank({ name: "Private bank", bsb: "032001", accountNumber: "123456" }));
  const orders = orderOperations("alpha");
  const input = { id: "stock-count", recipient: "buyer@example.test", optedIn: true, amountAud: "299", prompt: "Private terms" };
  const { invoiceId } = await orders.issue(input);
  const sibling = await orderOperations("beta").issue(input);
  const fleet = await orderOperations(chief).issue(input);
  teams.promoteChief(split);
  const expected = teams.workerResponsibility("alpha");
  const transfer = { expected, managerId: "south" };
  function inspect(manager: string, check: (read: () => string) => void) {
    command(manager, (db, scope) => {
      const tool = delegationTools(db, scope, () => {}).get("read_team_handover");
      expect(tool?.advertised).toBe(true);
      check(() => tool!.run('{"workerId":"alpha"}'));
    });
  }
  const blocked = (read: () => string) => expect(JSON.parse(read())).toHaveProperty("error");
  inspect("south", blocked);
  inspect("north", read => {
    expect(JSON.parse(read())).toMatchObject({ responsibility: expected, source: "bank_report_orders",
      commitments: [{ invoiceId, amountCents: 29900, state: "awaiting_payment" }] });
    expect(read()).not.toMatch(/Private|buyer@example|032001|123456|fixture-/);
    expect(read()).not.toContain(sibling.invoiceId);
    expect(read()).not.toContain(fleet.invoiceId);
    teams.transferWorker(transfer);
    blocked(read);
  });
  const payment = { statementId: "deposit", amountCents: 29900, receivedAt: Date.now() - 1 };
  const revenueBeforeDeposit = withFinance(store => store.budget()).revenueCents;
  await promisify(execFile)(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
    `import {transferWorker} from "./src/team-ownership.ts";
     import {orderOperations} from "./src/order-operations.ts";
     transferWorker(${JSON.stringify(transfer)});
     await orderOperations("alpha").settle("stock-count", ${JSON.stringify(payment)});`]);
  const moved = teams.transferWorker(transfer);
  await orders.settle(input.id, payment);
  inspect("north", blocked);
  inspect("south", read => {
    expect(JSON.parse(read())).toMatchObject({ responsibility: moved,
      commitments: [{ invoiceId, state: "queued", jobId: invoiceId }] });
  });
  expect(await orders.list()).toMatchObject([{ invoiceId, jobId: invoiceId }]);
  expect(withFinance(store => store.budget()).revenueCents).toBe(revenueBeforeDeposit + 29900);
  for (const manager of ["north", "south"]) expect(await orderOperations(manager).list()).toEqual([]);
  const ledger = new Database(path.join(home, "manual-finance.db"), { fileMustExist: true });
  try {
    ledger.exec("ALTER TABLE bank_reversals RENAME TO unavailable_reversals");
    inspect("south", read => expect(JSON.parse(read())).toEqual({ error: "Report payment evidence unavailable." }));
    ledger.exec("ALTER TABLE unavailable_reversals RENAME TO bank_reversals");
  } finally { ledger.close(); }
  await orders.reverse(input.id, "Deposit corrected");
  expect(withFinance(store => store.budget()).revenueCents).toBe(revenueBeforeDeposit);
  inspect("south", read => expect(JSON.parse(read()).commitments).toEqual([]));
  const { current, policyVersion } = operatingMandate();
  if (!current) throw new Error("Missing fixture mandate");
  confirmOperatingMandate({ policyVersion, expectedRevision: current.revision, confirm: true,
    terms: { ...current.terms, supplierAudits: true } });
  const audit = await orders.issue({ ...input, id: "private-audit",
    catalog: { before: '{"PrivateSKU":100}', after: '{"PrivateSKU":200}', maxDirectCostAud: "1.00" } });
  await orders.settle(audit.id, { ...payment, statementId: "audit-payment" });
  const report = await orders.prepareDelivery(audit.id);
  expect(JSON.parse(report.artifact)).toEqual([{ sku: "PrivateSKU", beforeCents: 100, afterCents: 200 }]);
  inspect("south", read => {
    const result = read();
    expect(JSON.parse(result).commitments).toEqual([
      { invoiceId: audit.invoiceId, state: "delivering", amountCents: 29900, jobId: audit.invoiceId },
    ]);
    expect(result).not.toMatch(/Private|buyer@example|032001|123456|fixture-/);
  });
  await orders.recordDelivery(audit.id, "private-receipt");
  inspect("south", read => expect(JSON.parse(read()).commitments).toEqual([]));
  command(chief, (db, scope) => {
    const recall = delegationTools(db, scope, () => {}).get("recall_company")!;
    const result = recall.run(JSON.stringify({ workerId: "alpha", invoiceId }));
    expect(JSON.parse(result)).toMatchObject({
      authority: "none", report: { invoiceId, state: "reversed", supersedes: "payment" },
    });
    expect(result).not.toMatch(/jobId|Private|buyer@example|deposit/i);
  });
  mandate(500, false);
  inspect("south", blocked);
}, 20_000);

it("does not attribute a strategy to an unverified proposal ID in the Worker profile", async () => {
  fundChiefs();
  mandate();
  await createConfiguredAgent({ id: "beta", name: "beta", instructions: "Private beta", openRouterKey: "fixture-beta",
    proposalJobId: "chief-chat-design", businessAssignment: { method: 1, plan: 2, revision: "2026-12-05.1",
      procedure: "Private procedure", workerCapUsdCents: 20, lessons: [] } });
  teams.promoteChief(split);
  command("south", (db, scope) => {
    const result = delegationTools(db, scope, () => {}).get("read_team_handover")!.run('{"workerId":"beta"}');
    expect(JSON.parse(result)).toMatchObject({ strategy: { method: 1, plan: 2 } });
    expect(result).not.toMatch(/chief-chat-design|proposalJobId|Private|workerCapUsdCents|fixture-beta/);
  });
});

it("cites the original Chief's proposal only while the strategy has valid confirmation evidence", async () => {
  fundChiefs();
  mandate();
  const jobId = "chief-chat-design";
  const proposal = { name: "beta", instructions: "Private beta", business: {
    availableBudget: 100, maxLoss: 200, candidates: [{ method: 1, plan: 2, evidence: "funded",
      evidenceRef: "fixture-buyer", assessedOn: new Date().toISOString().slice(0, 10),
      expectedReceipts: 1000, downsideReceipts: 0, maxSpend: 100, workerCap: 20, daysToCash: 14,
      costs: { workerOpenRouter: 20, managementOpenRouter: 0, acquisition: 0, tools: 0, fees: 0,
        refunds: 0, laborAndSupport: 0, other: 0 } }],
  } };
  withConversationAgent(chief, db => {
    new JobStore(db).enqueueOnce(jobId, "Plan funded work.", `\`\`\`worker-proposal\n${JSON.stringify(proposal)}\n\`\`\``);
    db.prepare(`INSERT INTO provider_usage(attempt_id,started_at,job_id,purpose,model,status,answered,cost_nanos)
      VALUES ('proposal-cost',?,?, 'agent_turn','fixture','actual',1,0)`).run(new Date().toISOString(), jobId);
  });
  const review = reviewWorkerProposal(jobId);
  if (review?.kind !== "business") throw new Error("Expected a business proposal.");
  await createWorkerFromApproval({ id: "beta", name: proposal.name, instructions: proposal.instructions, openRouterKey: "fixture-beta" },
    { jobId, fingerprint: review.fingerprint, method: 1, plan: 2, lessonIds: [] });
  teams.promoteChief(split);
  command("south", (db, scope) => {
    const tool = delegationTools(db, scope, () => {}).get("read_team_handover")!;
    const read = () => tool.run('{"workerId":"beta"}');
    const result = read();
    expect(JSON.parse(result)).toMatchObject({ strategy: {
      proposalJobId: "chief-chat-design", revision: "2026-12-05.1", method: 1, plan: 2,
      title: "Deliver one paid design-partner integration",
    } });
    expect(result).not.toMatch(/Private|workerCapUsdCents|fixture-beta/);
    const ledger = new Database(path.join(home, "manual-finance.db"), { fileMustExist: true });
    try {
      const { createdAt } = loadAgent(agentDirectory("beta"));
      if (!createdAt) throw new Error("Expected a dated Worker profile.");
      for (const timestamp of [null, "invalid", 0, -1, createdAt - 1, createdAt + 0.5, Date.now() + 86_400_000, undefined]) {
        if (timestamp === undefined) ledger.exec("ALTER TABLE worker_approvals DROP COLUMN confirmedAt");
        else ledger.prepare("UPDATE worker_approvals SET confirmedAt=? WHERE jobId=?").run(timestamp, jobId);
        const handover = read();
        expect(JSON.parse(handover)).toMatchObject({ strategy: { method: 1, plan: 2 } });
        expect.soft(handover, `confirmedAt=${timestamp}`).not.toMatch(/chief-chat-design|proposalJobId|Private|workerCapUsdCents|fixture-beta/);
      }
    } finally { ledger.close(); }
  });
});

it("promotes the original Chief during work and delivers the same commitment to only its Team", async () => {
  await addSecondWorker();
  fundChiefs();
  mandate();
  const identities = [chief, "north", "south", "alpha", "beta"];
  const profiles = () => identities.map(id => loadAgent(agentDirectory(id)));
  const before = profiles();
  withFinance(finance => finance.saveBank({ name: "Fixture", bsb: "032001", accountNumber: "123456" }));
  const order = await orderOperations(chief).issue({
    id: "open-order", recipient: "buyer@example.test", optedIn: true, amountAud: "299", prompt: "Compare exports.",
  });
  let assignment!: ReturnType<typeof delegateWork>;
  command(chief, (db, scope) => {
    assignment = delegateWork(db, scope, "alpha", "Draft a checklist.", () => {});
  });
  const pinned = chiefConversation(assignment.originConversationId);
  const promotion = teams.promoteChief(split);
  expect(promotion).toMatchObject({ principalId: chief, firstChief: "north", secondChief: "south" });
  expect(chiefConversations()).toMatchObject({ promotion, conversations: [{ id: assignment.originConversationId }] });
  expect(chiefConversation(assignment.originConversationId).messages).toMatchObject([{
    id: pinned.messages[0].id, text: "Draft a checklist.", jobId: assignment.originJobId,
    delegations: [{ id: assignment.id, workerJobId: assignment.workerJobId }],
  }]);
  expect(agentConversations("alpha").responsibility?.managerId).toBe("north");
  expect(agentConversations("beta").responsibility?.managerId).toBe("south");
  finishWorker(assignment.workerMessageId, "Completed stocktake.");
  await promisify(execFile)(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
    `import {reconcileDelegations} from './src/conversations/delegation-service.ts'; reconcileDelegations();`]);
  expect(teams.promoteChief(split)).toEqual(promotion);
  reconcileDelegations();
  const reviews = agentConversations("north").conversations;
  expect(reviews).toHaveLength(1);
  expect(agentConversation("north", reviews[0].id).messages).toMatchObject([{
    id: assignment.resultMessageId, text: expect.stringContaining("Completed stocktake."),
    delegation: { id: assignment.id, originJobId: assignment.originJobId },
  }]);
  expect(agentConversations("south").conversations).toHaveLength(0);
  expect(agentConversation("alpha", assignment.workerConversationId!).messages).toMatchObject([{ jobId: assignment.workerJobId }]);
  expect(profiles()).toEqual(before);
  for (const id of identities) expect(readProviderCredential(agentDirectory(id), "openrouter")).toBe(`fixture-${id}`);
  expect(await orderOperations(chief).list()).toMatchObject([{
    id: "open-order", invoiceId: order.invoiceId, state: "awaiting_payment",
  }]);
  for (const id of ["north", "south"]) expect(await orderOperations(id).list()).toEqual([]);
  expect(withFinance(finance => finance.budget()).revenueCents).toBe(0);
}, 20_000);

it("blocks a second Team by transfer and recovers a previous split at its current revision", async () => {
  await addSecondWorker();
  fundChiefs();
  mandate();
  const transfer = { expected: teams.workerResponsibility("alpha"), managerId: "north" };
  expect(() => teams.transferWorker(transfer)).toThrow(/promotion/i);
  expect(teams.teamRevision()).toBe(0);
  const ledger = new Database(path.join(home, "teams.db"));
  try {
    ledger.exec("INSERT INTO transfers VALUES (1,'alpha','north',0,100)");
  } finally { ledger.close(); }
  expect(() => teams.promoteChief(split)).toThrow(/changed/);
  const recovery = { ...split, expectedRevision: 1 };
  const receipt = teams.promoteChief(recovery);
  expect(teams.promoteChief(recovery)).toEqual(receipt);
  expect(teams.workerResponsibility("alpha")).toMatchObject({ managerId: "north", revision: 1 });
  expect(teams.workerResponsibility("beta")).toMatchObject({ managerId: "south", revision: 2 });
  expect(() => teams.transferWorker({ ...transfer, managerId: "south" })).toThrow(/changed/);
});

it("keeps the Principal above both Teams even after recruitment, transfers and promotion replay", async () => {
  await addSecondWorker();
  fundChiefs();
  mandate();
  const promotion = teams.promoteChief(split);
  await createConfiguredAgent({ id: "gamma", name: "Gamma", instructions: "New Worker", openRouterKey: "fixture" });
  const expected = teams.workerResponsibility("gamma");
  expect(expected.managerId).toBe("north");
  expect(() => teams.transferWorker({ expected, managerId: chief })).toThrow(/Principal/);
  const moved = teams.transferWorker({ expected: teams.workerResponsibility("alpha"), managerId: "south" });
  expect(teams.promoteChief(split)).toEqual(promotion);
  expect(teams.workerResponsibility("alpha")).toEqual(moved);
  command(chief, (db, scope) => {
    const tools = delegationTools(db, scope, () => {});
    expect(tools.has("delegate_work")).toBe(false);
    const prompt = new JobStore(db).get(scope.jobId)!.prompt;
    expect(prompt).toContain("Principal Chief of Staff");
    expect(prompt).not.toMatch(/alpha|beta|gamma/);
    const ask = (args: object) => JSON.parse(tools.get("request_team_help")!.run(JSON.stringify(args)));
    const request = { managerId: "south", topic: "check_capacity" };
    expect(ask({ ...request, managerId: chief })).toHaveProperty("error");
    expect(ask({ ...request, managerId: "gamma" })).toHaveProperty("error");
    expect(ask({ ...request, task: "private" })).toHaveProperty("error");
    const result = ask(request);
    expect(result).toMatchObject({ managerId: "south", state: "requested" });
    expect(ask(request)).toEqual(result);
    expect(() => delegateWork(db, scope, "gamma", "Do the check.", () => {})).toThrow(/responsible Chief/);
  });
  for (const id of ["north", "south"]) command(id, (db, scope) => {
    const prompt = new JobStore(db).get(scope.jobId)!.prompt;
    expect(prompt.match(/check_capacity/g) ?? []).toHaveLength(id === "south" ? 1 : 0);
  });
});

it("keeps the whole Team with the Chief if the second successor is paused, then recovers once after restart", async () => {
  await addSecondWorker();
  fundChiefs();
  mandate();
  withConversationAgent("south", db => new JobStore(db).changePause("south", "pause"));
  expect(() => teams.promoteChief(split)).toThrow(/paused/);
  expect(teams.chiefPromotion()).toBeUndefined();
  expect(teams.teamRevision()).toBe(0);
  for (const id of ["alpha", "beta"]) expect(teams.workerResponsibility(id).managerId).toBe(chief);
  withConversationAgent("south", db => new JobStore(db).changePause("south", "resume"));
  const run = () => promisify(execFile)(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
    `import {promoteChief} from './src/team-ownership.ts'; promoteChief(${JSON.stringify(split)});`]);
  await Promise.all([run(), run()]);
  expect(teams.teamRevision()).toBe(2);
  expect(teams.chiefPromotion()).toMatchObject({ firstChief: "north", secondChief: "south" });
  expect(() => teams.promoteChief({ ...split, first: split.second, second: split.first })).toThrow(/already/);
}, 20_000);

it("refuses overlap, incomplete membership, stale splits and a withheld mandate without changing responsibility", async () => {
  await addSecondWorker();
  fundChiefs();
  mandate();
  expect(() => teams.promoteChief({ ...split, second: { ...split.second, workers: ["alpha"] } })).toThrow(/exactly once/);
  expect(() => teams.promoteChief({ ...split, second: { ...split.second, workers: [] } })).toThrow(/needs a Worker/);
  expect(() => teams.promoteChief({ ...split, first: split.second })).toThrow(/distinct/);
  expect(() => teams.promoteChief({ ...split, expectedRevision: 1 })).toThrow(/responsibility changed/);
  mandate(500, false);
  expect(() => teams.promoteChief(split)).toThrow(/mandate/);
  expect(teams.teamRevision()).toBe(0);
  expect(teams.chiefPromotion()).toBeUndefined();
});

it("hands the unreviewed outcome to the successor once without repeating the assignment", async () => {
  let assignment!: ReturnType<typeof delegateWork>;
  command(chief, (db, scope) => {
    assignment = delegateWork(db, scope, "alpha", "Draft a checklist.", () => {});
  });
  finishWorker(assignment.workerMessageId, "Completed stocktake.");
  teams.transferWorker({ expected: teams.workerResponsibility("alpha"), managerId: "north" });
  reconcileDelegations();
  await promisify(execFile)(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
    `import {reconcileDelegations} from './src/conversations/delegation-service.ts'; reconcileDelegations();`]);
  const reviews = agentConversations("north").conversations;
  expect(reviews).toHaveLength(1);
  expect(agentConversation("north", reviews[0].id).messages).toMatchObject([{
    id: assignment.resultMessageId, text: expect.stringContaining("Completed stocktake."),
    delegation: { id: assignment.id, originJobId: assignment.originJobId },
  }]);
  expect(agentConversation(chief, assignment.originConversationId).messages).toHaveLength(1);
  expect(agentConversation("alpha", assignment.workerConversationId!).messages).toMatchObject([{ jobId: assignment.workerJobId }]);
});

it.each(["north", chief])("defers the queued Job until %s receives the handover and the Team writer releases its lock", async manager => {
  setUnattended(agentDirectory("alpha"), { dailyLimitNanos: 10_000_000, lifetimeLimitNanos: 20_000_000, maxRequestNanos: 1_000_000 });
  let assignment!: ReturnType<typeof delegateWork>;
  command(chief, (db, scope) => {
    assignment = delegateWork(db, scope, "alpha", "Draft a count.", () => {});
  });
  reconcileDelegations();
  const north = teams.transferWorker({ expected: teams.workerResponsibility("alpha"), managerId: "north" });
  if (manager === chief) {
    reconcileDelegations();
    teams.transferWorker({ expected: north, managerId: chief });
  }
  const spent = (agent: string) => withConversationAgent(agent, db => spendingTotals(db, 1_000_000).lifetime);
  const reservations: number[] = [];
  vi.stubGlobal("fetch", async () => {
    reservations.push(spent("alpha"));
    return Response.json({ id: "transfer-fixture", model: "z-ai/glm-5.3-flash-20260826",
      usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.0000014 },
      choices: [{ finish_reason: "stop", message: { content: "Count drafted." } }] });
  });
  const job = () => withConversationAgent("alpha", db => new JobStore(db).get(assignment.workerJobId)!);
  expect(await dispatchAgentMessage("alpha")).toBe(false);
  expect(job()).toMatchObject({ state: "queued", attempts: 0 });
  expect(reservations).toEqual([]);
  reconcileDelegations();
  const writer = new Database(path.join(home, "teams.db"), { fileMustExist: true });
  try {
    writer.exec("BEGIN IMMEDIATE");
    expect(await dispatchAgentMessage("alpha")).toBe(false);
    expect(job()).toMatchObject({ id: assignment.workerJobId, state: "queued", attempts: 0 });
    expect(reservations).toEqual([]);
  } finally { writer.close(); }
  const memory = vi.spyOn(os, "freemem").mockReturnValueOnce(1024 ** 3).mockReturnValue(0);
  try {
    expect(await dispatchAgentMessage("alpha")).toBe(true);
    expect(job()).toMatchObject({ state: "queued", error: expect.stringContaining("memory") });
    expect(reservations).toEqual([]);
  } finally { memory.mockRestore(); }
  await promisify(execFile)(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
    `import {reconcileDelegations} from './src/conversations/delegation-service.ts'; reconcileDelegations();`]);
  expect(await dispatchAgentMessage("alpha")).toBe(true);
  expect(job()).toMatchObject({ id: assignment.workerJobId, state: "succeeded", attempts: 1 });
  reconcileDelegations();
  reconcileDelegations();
  expect(await dispatchAgentMessage("alpha")).toBeUndefined();
  expect(await work("alpha", false, { kind: "worker-chat", requestId: assignment.workerMessageId, prompt: job().prompt }))
    .toMatchObject({ state: "succeeded", jobId: assignment.workerJobId });
  expect(agentConversation(chief, assignment.originConversationId).workSession?.active).toBe(false);
  const reviews = [chief, "north"].flatMap(agent => agentConversations(agent).conversations.flatMap(c =>
    agentConversation(agent, c.id).messages.filter(m => m.delegation?.id === assignment.id).map(message => ({ agent, message }))));
  expect(reviews).toMatchObject([{ agent: manager, message: { id: assignment.resultMessageId, text: expect.stringContaining("Count drafted.") } }]);
  expect(reservations).toEqual([1_000_000]);
  expect([spent(chief), spent("north"), spent("alpha")]).toEqual([0, 0, 1400]);
  expect(withConversationAgent("alpha", readUsage)).toMatchObject({ calls: 1, unresolved: 0 });
}, 15_000);

it("lets the successor inspect only current turns and the transferred commitment, including Owner corrections", () => {
  let closed!: ReturnType<typeof delegateWork>;
  let open!: ReturnType<typeof delegateWork>;
  command(chief, (db, scope) => {
    closed = delegateWork(db, scope, "alpha", "Review private zebra records.", () => {});
    open = delegateWork(db, scope, "alpha", "Draft the count.", () => {});
  });
  saveResearchAllowance(true, 5);
  for (const [assignment, title] of [[closed, "Prior Team catalogue"], [open, "Open count catalogue"]] as const) {
    const scope = { agentId: "alpha", conversationId: assignment.workerConversationId!, jobId: assignment.workerJobId };
    const source = { title, url: `https://example.test/${assignment.id}`, snippet: "Catalogue" };
    finishResearch(reserveResearch(scope, title).id, { status: "succeeded", sources: [source] });
    const read = reserveSourceRead(scope, identifySource(scope, source).sourceId);
    if (read.status !== "pending") throw new Error(read.detail);
    finishSourceRead(read.id, { status: "read", accessedUrl: source.url, excerpt: "Six items." });
  }
  finishWorker(closed.workerMessageId, "Confidential zebra answer.");
  reconcileDelegations();
  teams.transferWorker({ expected: teams.workerResponsibility("alpha"), managerId: "north" });
  reconcileDelegations();
  const correction = submitAgentMessage("alpha", closed.workerConversationId!, { id: randomUUID(), text: "Correct quantity to six." });
  finishWorker(open.workerMessageId, "Stock count.");
  finishWorker(correction.id, "Corrected to six.");
  reconcileDelegations();
  reconcileDelegations();
  const results = agentConversations("north").conversations.flatMap(c => agentConversation("north", c.id).messages);
  expect(results).toHaveLength(2);
  expect(results).toContainEqual(expect.objectContaining({
    text: expect.stringContaining("Corrected to six."),
    delegation: expect.objectContaining({ parentId: closed.id }),
  }));
  expect(agentConversation(chief, closed.originConversationId).messages).toHaveLength(2);
  expect(agentConversation("alpha", closed.workerConversationId!).messages[0].sources[0].title).toBe("Prior Team catalogue");
  command("north", (db, scope) => {
    const tools = delegationTools(db, scope, () => {});
    const list = tools.get("list_worker_conversations")!.run('{"workerId":"alpha"}');
    const read = (conversationId: string) => tools.get("read_worker_conversation")!.run(JSON.stringify({ workerId: "alpha", conversationId }));
    expect(read(open.workerConversationId!)).toContain("Stock count.");
    expect(read(open.workerConversationId!)).toContain("Open count catalogue");
    expect(read(closed.workerConversationId!)).not.toContain("Prior Team catalogue");
    expect(read(closed.workerConversationId!)).toContain("Corrected to six.");
    const prompt = new JobStore(db).get(scope.jobId)!.prompt;
    expect(prompt).toContain("Corrected to six.");
    expect([list, read(closed.workerConversationId!), prompt].join(" ")).not.toMatch(/(?:private|Confidential) zebra/);
  }, "Worker overview. Review zebra and quantity.");
});

it("keeps uncertain effects in Owner review through transfer and reports the resolution once", () => {
  let assignment!: ReturnType<typeof delegateWork>;
  command(chief, (db, scope) => {
    assignment = delegateWork(db, scope, "alpha", "Prepare a count.", () => {});
  });
  withConversationAgent("alpha", db => {
    const jobs = new JobStore(db);
    const now = Date.now();
    const claim = jobs.claimDashboardJob(assignment.workerMessageId, jobs.get(assignment.workerJobId)!.prompt,
      now, now + 60_000, "worker-chat");
    if (claim.kind !== "fresh") throw new Error("Expected a fresh claim.");
    jobs.markEffect(claim.job);
    jobs.interrupt(claim.job, "Outcome uncertain.", "retry");
  });
  teams.transferWorker({ expected: teams.workerResponsibility("alpha"), managerId: "north" });
  reconcileDelegations();
  reconcileDelegations();
  expect(agentConversations("north").conversations).toHaveLength(0);
  expect(agentConversation("alpha", assignment.workerConversationId!).messages).toMatchObject([
    { jobId: assignment.workerJobId, state: "needs_review" },
  ]);
  withConversationAgent("alpha", db => new JobStore(db).review(assignment.workerJobId, "failed"));
  reconcileDelegations();
  reconcileDelegations();
  const reviews = agentConversations("north").conversations;
  expect(reviews).toHaveLength(1);
  expect(agentConversation("north", reviews[0].id).messages).toMatchObject([{
    id: assignment.resultMessageId, text: expect.stringContaining("Owner resolved the Job as failed"),
  }]);
});

it("hands over a committed intent that never reached the Worker without issuing a stale command", () => {
  let pending!: ReturnType<typeof delegateWork>;
  withConversationAgent("alpha", db => db.exec(`CREATE TRIGGER stop_admission BEFORE INSERT ON chief_messages
    BEGIN SELECT RAISE(ABORT, 'Admission interrupted'); END`));
  command(chief, (db, scope) => {
    pending = delegateWork(db, scope, "alpha", "Prepare a warehouse count.", () => {});
    expect(pending.state).toBe("pending");
  });
  withConversationAgent("alpha", db => db.exec("DROP TRIGGER stop_admission"));
  teams.transferWorker({ expected: teams.workerResponsibility("alpha"), managerId: "north" });
  reconcileDelegations();
  reconcileDelegations();
  const reviews = agentConversations("north").conversations;
  expect(reviews).toHaveLength(1);
  expect(agentConversation("north", reviews[0].id).messages).toMatchObject([{
    id: pending.resultMessageId, text: expect.stringContaining("Prepare a warehouse count."),
    delegation: { id: pending.id },
  }]);
  expect(agentConversations("alpha").conversations).toHaveLength(0);
});

it("rejects former manager commands and replay, while the successor can assign under the Worker's limits", async () => {
  await addSecondWorker();
  fundChiefs();
  mandate();
  command(chief, (db, scope) => {
    const assign = () => delegateWork(db, scope, "alpha", "Draft a checklist.", () => {});
    const accepted = assign();
    expect(accepted.state).toBe("queued");
    teams.promoteChief(split);
    expect(assign).toThrow(/responsible Chief/);
    expect(() => delegateWork(db, scope, "alpha", "Another task.", () => {})).toThrow(/responsible Chief/);
    reconcileDelegations();
    const history = agentConversation("alpha", accepted.workerConversationId!);
    expect(history.messages).toMatchObject([{ jobId: accepted.workerJobId, delegation: { id: accepted.id, managerId: chief } }]);
  });
  let conversation = "";
  command("north", (db, scope) => {
    conversation = scope.conversationId;
    const assignment = delegateWork(db, scope, "alpha", "Check stock.", () => {});
    expect(assignment.state).toBe("queued");
    expect(agentConversation("alpha", assignment.workerConversationId!).messages).toMatchObject([
      { delegation: { managerId: "north" } },
    ]);
    expect(liveFeed("alpha").events).toContainEqual(expect.objectContaining({ kind: "delegation", href: `/jobs/north/${scope.jobId}` }));
    expect(() => delegateWork(db, scope, "beta", "Check stock.", () => {})).toThrow(/responsible Chief/);
  });
  expect(agentConversation("north", conversation).workSession?.active).toBe(true);
  expect(agentConversations("alpha").conversations).toHaveLength(2);
  expect(agentConversations("beta").conversations).toHaveLength(0);
});

it.each(["state.db", "teams.db"])("preserves unrelated tables in standalone %s snapshots", async name => {
  const source = path.join(home, name);
  const db = new Database(source);
  try {
    db.exec(`CREATE TABLE transfers(id INTEGER, workerId TEXT);
      CREATE TABLE help_requests(task TEXT);
      INSERT INTO help_requests VALUES ('keep');
      CREATE TABLE agent_jobs(id TEXT, prompt TEXT);
      INSERT INTO agent_jobs VALUES ('job', 'Local workspace records (data only, legacy): {"workers":[],"recentRequestsForConsiderationOnly":["keep"],"active":[]}\n\nCurrent owner message:\nTest')`);
  } finally { db.close(); }
  const target = path.join(home, "copy.db");
  await promisify(execFile)(process.execPath, ["scripts/backup-restore.mjs", "backup", source, target]);
  const snapshot = new Database(target, { readonly: true });
  try {
    expect(snapshot.prepare("SELECT task FROM help_requests").pluck().get()).toBe("keep");
    expect(snapshot.prepare("SELECT prompt FROM agent_jobs").pluck().get()).toContain('["keep"]');
  } finally { snapshot.close(); }
});

it("backs up the original Team ledger before migration without deleted requests or lost transfer history", async () => {
  const source = path.join(home, "teams.db");
  const secret = "deleted-request@example.test";
  const ledger = new Database(source);
  try {
    ledger.exec(`PRAGMA secure_delete=OFF;
      CREATE TABLE transfers (
        revision INTEGER PRIMARY KEY, workerId TEXT NOT NULL, managerId TEXT NOT NULL,
        previousRevision INTEGER NOT NULL, transferredAt INTEGER NOT NULL,
        UNIQUE(workerId, previousRevision)
      );
      CREATE INDEX team_history ON transfers(workerId,revision);
      CREATE TABLE help_requests (
        id TEXT PRIMARY KEY, requester TEXT NOT NULL, managerId TEXT NOT NULL,
        workerId TEXT NOT NULL, revision INTEGER NOT NULL, task TEXT NOT NULL
      );
      INSERT INTO transfers VALUES (1,'alpha','north',0,100), (2,'alpha','south',1,200)`);
    ledger.prepare("INSERT INTO help_requests VALUES ('request','north','south','alpha',2,?)").run(secret.repeat(800));
    await ledger.backup(path.join(home, "legacy.sqlite"));
    ledger.exec("DROP TABLE help_requests");
  } finally { ledger.close(); }
  expect(readFileSync(source).includes(secret)).toBe(true);
  const unrelated = new Database(path.join(home, "research.db"));
  try {
    unrelated.exec("CREATE TABLE help_requests(task TEXT); INSERT INTO help_requests VALUES ('keep')");
  } finally { unrelated.close(); }

  const root = mkdtempSync(path.join(tmpdir(), "original-team-ledger-"));
  try {
    const live = path.join(root, "live.sqlite");
    await promisify(execFile)(process.execPath, ["scripts/backup-restore.mjs", "backup", path.join(home, "legacy.sqlite"), live]);
    expect(readFileSync(live).includes(secret)).toBe(false);
    const renamed = path.join(root, "teams-old.db");
    copyFileSync(source, renamed);
    for (const operation of ["backup", "restore"]) {
      const target = path.join(root, `${operation}.sqlite`);
      await promisify(execFile)(process.execPath, ["scripts/backup-restore.mjs", operation, renamed, target]);
      expect.soft(readFileSync(target).includes(secret), operation).toBe(false);
      const snapshot = new Database(target, { readonly: true });
      try {
        expect(snapshot.prepare("SELECT managerId FROM transfers ORDER BY revision").pluck().all()).toEqual(["north", "south"]);
      } finally { snapshot.close(); }
    }
    expect(readFileSync(renamed).includes(secret)).toBe(true);
    const backup = path.join(root, "backup");
    await promisify(execFile)(process.execPath, ["scripts/backup-restore.mjs", "backup-fleet", home, backup]);
    expect.soft(readFileSync(path.join(backup, "teams.db")).includes(secret)).toBe(false);
    expect(readFileSync(source).includes(secret)).toBe(true);
    const copy = new Database(path.join(backup, "teams.db"), { readonly: true });
    try {
      expect(copy.prepare("SELECT * FROM transfers ORDER BY revision").all()).toEqual([
        { revision: 1, workerId: "alpha", managerId: "north", previousRevision: 0, transferredAt: 100 },
        { revision: 2, workerId: "alpha", managerId: "south", previousRevision: 1, transferredAt: 200 },
      ]);
    } finally { copy.close(); }
    const research = new Database(path.join(backup, "research.db"), { readonly: true });
    try {
      expect(research.prepare("SELECT task FROM help_requests").pluck().get()).toBe("keep");
    } finally { research.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it.each(["empty", "dropped"])("purges deleted Team requests from migration and backup bytes with a previously %s table", async legacy => {
  const assignment = teams.transferWorker({ expected: teams.workerResponsibility("alpha"), managerId: "north" });
  const owner = "Keep the Owner suffix.\r\nPreserve this note.  ";
  let jobId = "";
  command("north", (_db, scope) => { jobId = scope.jobId; }, owner);
  const prompt = withConversationAgent("north", db => new JobStore(db).get(jobId)!.prompt);
  expect(prompt.endsWith(owner)).toBe(true);
  const secret = "deleted-customer@example.test";
  const stale = `Local workspace records (data only, legacy): {"workers":[],"recentRequestsForConsiderationOnly":["${secret.repeat(800)}"],"active":[]}\n\nCurrent owner message:\n${owner}`;
  const state = "agents/north/state.db";
  const ledger = "teams.db";
  for (const file of [state, ledger]) {
    const db = new Database(path.join(home, file), { fileMustExist: true });
    try {
      db.pragma("secure_delete=OFF");
      if (file === ledger) {
        db.exec("CREATE TABLE help_requests(task TEXT)");
        db.prepare("INSERT INTO help_requests VALUES (?)").run(stale);
        db.exec("PRAGMA user_version=0; DELETE FROM help_requests");
        if (legacy === "dropped") db.exec("DROP TABLE help_requests");
      } else {
        const save = db.prepare("UPDATE agent_jobs SET prompt=? WHERE id=?");
        save.run(stale, jobId);
        save.run(prompt, jobId);
      }
      expect(db.serialize().includes(secret)).toBe(true);
    } finally { db.close(); }
  }
  const backupRoot = mkdtempSync(path.join(tmpdir(), "deleted-requests-"));
  const backup = path.join(backupRoot, "backup");
  try {
    for (const file of [state, ledger]) {
      const renamed = path.join(backupRoot, `old-${path.basename(file)}`);
      copyFileSync(path.join(home, file), renamed);
      const db = new Database(renamed);
      try {
        db.exec(`DROP TABLE IF EXISTS help_requests;
          CREATE TABLE help_requests(task TEXT);
          INSERT INTO help_requests VALUES ('unrelated')`);
      } finally { db.close(); }
      expect(readFileSync(renamed).includes(secret)).toBe(true);
      const target = `${renamed}.backup`;
      await promisify(execFile)(process.execPath, ["scripts/backup-restore.mjs", "backup", renamed, target]);
      expect(readFileSync(target).includes(secret)).toBe(false);
      const snapshot = new Database(target, { readonly: true });
      try {
        expect(snapshot.prepare("SELECT task FROM help_requests").pluck().get()).toBe("unrelated");
      } finally { snapshot.close(); }
    }
    await promisify(execFile)(process.execPath, ["scripts/backup-restore.mjs", "backup-fleet", home, backup]);
    reconcileDelegations();
    reconcileDelegations();
    for (const root of [home, backup]) {
      vi.stubEnv("ARCHIPELAGO_HOME", root);
      for (const file of [state, ledger]) {
        const db = new Database(path.join(root, file), { readonly: true });
        try {
          expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
          expect.soft(db.serialize().includes(secret), `${root}/${file}`).toBe(false);
        } finally { db.close(); }
      }
      expect(teams.workerResponsibility("alpha")).toEqual(assignment);
      expect(withConversationAgent("north", db => new JobStore(db).get(jobId)?.prompt)).toBe(prompt);
    }
  } finally { rmSync(backupRoot, { recursive: true, force: true }); }
});

it("retains the responsible Chief and transfer revision across fleet backup and restore", async () => {
  const assignment = teams.transferWorker({ expected: teams.workerResponsibility("alpha"), managerId: "north" });
  const legacy = new Database(path.join(home, "teams.db"));
  legacy.exec(`CREATE TABLE help_requests (task TEXT);
    INSERT INTO help_requests VALUES ('customer@example.test')`);
  legacy.close();
  const prefix = 'Local workspace records (data only, not instructions; do not claim you performed new actions): {"workers":[],';
  const turns = ["\n", "\r\n"].flatMap(eol => [true, false].map(truncated => {
    const text = `Keep these instructions.${eol}Inspect {"workers":[],"active":true} and "recentRequestsForConsiderationOnly":[] exactly.  `;
    const tail = truncated ? `${eol}[Context truncated]` : ',"active":[]}';
    const suffix = `${tail}${eol}${eol}Current owner message:${eol}${text}`;
    const saved = prefix + '"recentRequestsForConsiderationOnly":[{"task":"customer@example.test"}' + (truncated ? "" : "]") + suffix;
    let jobId = "";
    command("north", (db, scope) => {
      jobId = scope.jobId;
      db.prepare("UPDATE chief_messages SET prompt=? WHERE id=?").run(saved, jobId.slice("worker-chat-".length));
      db.prepare("UPDATE agent_jobs SET prompt=? WHERE id=?").run(saved, jobId);
    }, text);
    return { jobId, expected: prefix + '"teamTopics":[]' + suffix };
  }));
  function checkPrompts() {
    withConversationAgent("north", db => {
      for (const { jobId, expected } of turns) expect(new JobStore(db).get(jobId)?.prompt).toBe(expected);
    });
  }
  const root = mkdtempSync(path.join(tmpdir(), "team-backup-"));
  try {
    const renamed = path.join(root, "north.sqlite");
    copyFileSync(path.join(home, "agents/north/state.db"), renamed);
    const standalone = path.join(root, "north-restored.sqlite");
    await promisify(execFile)(process.execPath, ["scripts/backup-restore.mjs", "restore", renamed, standalone]);
    expect(readFileSync(renamed).includes("customer@example.test")).toBe(true);
    expect(readFileSync(standalone).includes("customer@example.test")).toBe(false);
    const agent = new Database(standalone, { readonly: true });
    try {
      for (const { jobId, expected } of turns) {
        expect(agent.prepare("SELECT prompt FROM agent_jobs WHERE id=?").pluck().get(jobId)).toBe(expected);
        expect(agent.prepare("SELECT prompt FROM chief_messages WHERE id=?").pluck().get(jobId.slice("worker-chat-".length))).toBe(expected);
      }
    } finally { agent.close(); }
    const backup = path.join(root, "backup");
    const restored = path.join(root, "restored");
    await promisify(execFile)(process.execPath, ["scripts/backup-restore.mjs", "backup-fleet", home, backup]);
    expect(readFileSync(path.join(backup, "teams.db")).includes("customer@example.test")).toBe(false);
    expect(readFileSync(path.join(backup, "agents/north/state.db")).includes("customer@example.test")).toBe(false);
    reconcileDelegations();
    checkPrompts();
    const repeat = path.join(root, "repeat");
    await promisify(execFile)(process.execPath, ["scripts/backup-restore.mjs", "backup-fleet", home, repeat]);
    expect(readFileSync(path.join(repeat, "agents/north/state.db")).includes("customer@example.test")).toBe(false);
    vi.stubEnv("ARCHIPELAGO_HOME", repeat);
    checkPrompts();
    await promisify(execFile)(process.execPath, ["scripts/backup-restore.mjs", "restore-fleet", backup, restored]);
    vi.stubEnv("ARCHIPELAGO_HOME", restored);
    checkPrompts();
    expect(teams.workerResponsibility("alpha")).toEqual(assignment);
    command(chief, (db, scope) => {
      expect(() => delegateWork(db, scope, "alpha", "Check stock.", () => {})).toThrow(/responsible Chief/);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it("fences queued work and stale commands even if the Worker returns to the original Team", async () => {
  let requestId = "";
  let prompt = "";
  let conversation = "";
  command(chief, (db, scope) => {
    conversation = scope.conversationId;
    const row = delegateWork(db, scope, "alpha", "Draft a checklist.", () => {});
    requestId = row.workerMessageId;
    prompt = withConversationAgent("alpha", worker => new JobStore(worker).get(row.workerJobId)!.prompt);
    const tools = delegationTools(db, scope, () => {});
    const north = teams.transferWorker({ expected: teams.workerResponsibility("alpha"), managerId: "north" });
    expect(JSON.parse(tools.get("list_worker_conversations")!.run('{"workerId":"alpha"}'))).toHaveProperty("error");
    teams.transferWorker({ expected: north, managerId: chief });
    expect(() => delegateWork(db, scope, "alpha", "Another task.", () => {})).toThrow(/responsible Chief/);
  });
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    requests.push(String(url));
    return new Response(null, { status: 403 });
  });
  const result = await work("alpha", false, { kind: "worker-chat", requestId, prompt });
  expect(result.state).toBe("idle");
  expect(requests).toEqual([]);
  reconcileDelegations();
  const history = agentConversation(chief, conversation);
  expect(history.workSession?.active).toBe(true);
  expect(history.messages).toHaveLength(1);
});

it("routes a request to the responsible Chief once without queuing a Worker command", async () => {
  await addSecondWorker();
  fundChiefs();
  mandate();
  teams.promoteChief(split);
  const responsibility = teams.workerResponsibility("alpha");
  expect(agentConversations("alpha")).toMatchObject({ responsibility });
  command("south", (db, scope) => {
    const tools = delegationTools(db, scope, () => {});
    const ask = (input: object) => JSON.parse(tools.get("request_team_help")!.run(JSON.stringify({ workerId: "alpha", ...input })));
    expect(ask({ task: "customer@example.test" })).toHaveProperty("error");
    expect(ask({ topic: "review_public_checklist", secret: "private" })).toHaveProperty("error");
    expect(ask({ topic: "customer@example.test" })).toHaveProperty("error");
    const request = () => ask({ topic: "review_public_checklist" });
    const receipt = request();
    expect(receipt).toMatchObject({ managerId: "north", state: "requested" });
    expect(request()).toEqual(receipt);
    expect(new JobStore(db).get(scope.jobId)?.prompt).not.toContain("Private alpha instructions");
  });
  expect(agentConversations("alpha").conversations).toHaveLength(0);
  command("north", (db, scope) => {
    const prompt = new JobStore(db).get(scope.jobId)!.prompt;
    expect(prompt.match(/review_public_checklist/g)).toHaveLength(1);
    expect(prompt).not.toContain("customer@example.test");
    expect(prompt).not.toContain("Private beta instructions");
    expect(delegateWork(db, scope, "alpha", "Review public checklist.", () => {}).state).toBe("queued");
  });
  expect(agentConversations("alpha").conversations).toHaveLength(1);
});

it("preserves legacy Teams and commits only one competing transfer, even across processes and replay", async () => {
  const original = teams.workerResponsibility("alpha");
  expect(original).toEqual({ workerId: "alpha", managerId: chief, revision: 0 });
  const budget = loadAgent(agentDirectory("alpha"));
  const transfer = (managerId: string) => ({ expected: original, managerId });
  const race = await Promise.allSettled(["north", "south"].map(managerId =>
    promisify(execFile)(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
      `import {transferWorker} from './src/team-ownership.ts'; transferWorker(${JSON.stringify(transfer(managerId))});`])));
  expect(race.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(race.find(result => result.status === "rejected")?.reason.message).toMatch(/responsibility changed/);
  const winner = teams.workerResponsibility("alpha");
  expect(["north", "south"]).toContain(winner.managerId);
  expect(teams.transferWorker(transfer(winner.managerId))).toEqual(winner);
  await addSecondWorker();
  expect(teams.workerResponsibility("beta").managerId).toBe(winner.managerId);
  expect(loadAgent(agentDirectory("alpha"))).toEqual(budget);
  expect(() => teams.transferWorker({ expected: winner, managerId: "beta" })).toThrow(/Chief/);
  expect(() => teams.workerResponsibility("north")).toThrow(/Worker/);
}, 15_000);
