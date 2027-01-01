import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { JobStore } from "../state/jobs.js";
import { readUsage, spendingTotals } from "../state/provider-usage.js";
import { submitAgentMessage } from "../conversations/conversation-admission.js";
import { createConfiguredAgent, stateFile } from "../local-config.js";
import { day, seedScalePortfolio } from "./fixtures/command-scale.js";
import { readPortfolio } from "../conversations/command-portfolio.js";
import { createDashboardServer } from "../dashboard/server.js";

const at = Date.parse("2026-12-15T00:00:00+08:00");
const chief = "chief-of-staff";
const question = "Which Businesses qualify?";
let file: string, cookie: string;
let server: ReturnType<typeof createDashboardServer>, origin: string, home: string;
const outgoing: string[] = [];

async function start() {
  server = createDashboardServer({ disableBackgroundRuntime: true, allocationAuthority: {
    read: request => request.headers.cookie !== cookie ? undefined : {
      localOwner: true, ownerRef: "fixture-owner", sessionRef: "fixture-session", sessionValid: true,
      authorityRevision: "initial", scope: { kind: "portfolio" }, limitCents: 100_000,
      activeExecutor: true, enabled: true, lockdownClear: true, validUntil: at + day,
    },
    withExecutor: run => run(),
  } });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No dashboard port");
  origin = "http://127.0.0.1:" + address.port;
}

async function stop() {
  await new Promise<void>(resolve => server.close(() => resolve()));
}

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "mako-scale-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", undefined);
  vi.stubEnv("ARCHIPELAGO_SECRETS_DIR", undefined);
  cookie = "fixture=" + randomUUID();
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_LOCAL", "1");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_DECISIONS", "1");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_ALLOCATIONS", "0");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_PORTFOLIO", "1");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at);
  outgoing.length = 0;
  const local = fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== origin) {
      outgoing.push(url.hostname);
      throw new Error("Unexpected external request");
    }
    return local(input, { ...init, redirect: "error" });
  });
  file = stateFile(await createConfiguredAgent({ id: chief, name: "Coral", instructions: "Fixture", openRouterKey: "fixture" }));
  await start();
});
afterEach(async () => {
  await stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
  expect(outgoing).toEqual([]);
});

async function api(path: string, body?: unknown, status = 200) {
  const response = await fetch(origin + "/api/" + path, {
    headers: { origin, cookie, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
  });
  const result = await response.json();
  expect(response.status, JSON.stringify(result)).toBe(status);
  return result;
}

function ask(text = question, conversationId: string | null = null) {
  return { requestId: randomUUID(), conversationId, text, scope: { kind: "portfolio" }, modelSelection: null };
}

it("shows the Owner complete assessments separately from missing costs in a large portfolio", async () => {
  const fixture = seedScalePortfolio(100, at);
  const original = ask();
  const answer = await api("chief/commands", original);
  expect(answer).toMatchObject({
    status: "accepted", operationType: "portfolio", jobId: null, approvalId: null,
    coverage: { assessed: 97, total: 100, missing: 3 },
    summary: { qualified: 96, declining: 1, weeklyNetCents: null, assessedNetCents: 6_789_999 },
  });
  expect(answer.output).toContain("97 of 100");
  expect(JSON.stringify(answer)).not.toContain("private-");
  fixture.reconcileCost();
  vi.setSystemTime(at + 1);
  const refreshed = await api("chief/commands", ask(question, answer.conversationId));
  expect(refreshed.coverage).toEqual({ assessed: 98, total: 100, missing: 2 });
  expect(refreshed.summary.weeklyNetCents).toBeNull();
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_PORTFOLIO", "0");
  const rejected = await fetch(origin + "/api/chief/commands", {
    method: "POST", headers: { origin, "Content-Type": "application/json" }, body: JSON.stringify(ask()),
  });
  expect([403, 422]).toContain(rejected.status);
  expect((await rejected.json()).rejection).toBe(true);
  expect(await api("chief/commands", original)).toEqual(answer);
  const chat = await api("chief/conversations/" + answer.conversationId);
  expect(chat.messages).toMatchObject([{ command: answer }, { command: refreshed }]);
  expect((await api("chief/commands", ask("What are my operating funds?"))).operationType).toBe("operating_funds");
  expect(await api("jobs?group=all")).toMatchObject({ jobs: [], partial: [] });
});

it("does not start the background runtime when a test server opts out", async () => {
  const onStartupReviewComplete = vi.fn();
  const isolated = createDashboardServer({ disableBackgroundRuntime: true, onStartupReviewComplete });
  try {
    await new Promise<void>(resolve => isolated.listen(0, "127.0.0.1", resolve));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(onStartupReviewComplete).not.toHaveBeenCalled();
  } finally {
    await new Promise<void>(resolve => isolated.close(() => resolve()));
  }
});

it("pages a single assessment and demands a refresh for a changed cost outside the first page", () => {
  const fixture = seedScalePortfolio(100, at);
  const scope = { kind: "portfolio" } as const;
  const first = readPortfolio(scope, at);
  expect(first.summary).toMatchObject({ qualified: 96, declining: 1, weeklyNetCents: null, assessedNetCents: 6_789_999 });
  const ids: string[] = [];
  let page = first;
  for (;;) {
    expect(page.coverage).toEqual({ assessed: 97, total: 100, missing: 3 });
    expect(page.rows).toHaveLength(25);
    ids.push(...page.rows.map(r => r.businessId));
    if (!page.nextPage) break;
    page = readPortfolio(scope, at, page.nextPage);
  }
  expect(new Set(ids).size).toBe(100);
  expect(ids).toHaveLength(100);
  expect(page.rows.filter(r => r.weeklyNetCents === null)).toHaveLength(3);
  fixture.reconcileCost();
  expect(() => readPortfolio(scope, at, first.nextPage!)).toThrow(/refresh/i);
  expect(readPortfolio(scope, at).coverage).toEqual({ assessed: 98, total: 100, missing: 2 });
});

it.each([1, 100] as const)("retains the Owner's receipt, history and active Job after withdrawal with %i Businesses", async size => {
  seedScalePortfolio(size, at);
  await api("payments", { action: "budget", seedCents: 20000, reserveCents: 5000,
    reinvestPercent: 25, minimumReturnPercent: 200 });
  await api("pay-wallet", { kind: "issue", holder: "Fixture Owner" });
  const deposit = randomUUID();
  await api("pay-wallet", { kind: "deposit", id: deposit, amount: "800", settled: true,
    detail: "private-credit", confirmed: true, version: null, seed: 20000 });
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_ALLOCATIONS", "1");
  const proposal = await api("chief/commands", ask("Allocate A$500 from my Owner wallet"));
  const path = "chief/operations/" + proposal.operationId;
  const preview = await api(path + "/preview", { expectedRevision: 1 });
  const approval = { expectedRevision: preview.revision, previewId: preview.previewId, approvalId: randomUUID() };
  const { receipt } = await api(path + "/confirm", approval);
  expect(receipt).toMatchObject({ id: proposal.operationId, amount: 50000, balance: 30000, seed: 70000 });
  const wallet = await api("pay-wallet");
  expect(wallet).toMatchObject({ balance: 30000, seedCents: 70000 });
  const finance = await api("payments");
  const separate = await api("chief/conversations", { id: randomUUID() });
  const request = ask("What are my operating funds?", separate.id);
  const answer = await api("chief/commands", request);
  expect(answer.output).toContain("A$700");
  const job = randomUUID();
  vi.setSystemTime(at + 1);
  submitAgentMessage(chief, answer.conversationId, { id: job, text: "Investigate delivery times" });
  const db = new Database(file);
  try {
    expect(new JobStore(db, false).claim(at + 1, at + 600000, false, "chief-chat-" + job)).toBeTruthy();
  } finally { db.close(); }
  vi.setSystemTime(at + 2);
  const active = await api("chief/commands", ask(request.text, answer.conversationId));
  expect(active).toMatchObject({ jobId: null, approvalId: null, rows: [{ recorded: 70000 }] });
  await stop();
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_LOCAL", "0");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_ALLOCATIONS", "0");
  await start();
  await api("chief/commands", ask(request.text), 403);
  expect(await api("chief/commands/" + request.requestId)).toEqual(answer);
  expect(await api("chief/commands", request)).toEqual(answer);
  const chat = await api("chief/conversations/" + answer.conversationId);
  expect(chat.messages).toMatchObject([
    { id: request.requestId, command: answer }, { id: job, state: "running" }, { id: active.requestId, command: active },
  ]);
  expect(await api("jobs?group=all")).toMatchObject({ jobs: [{ id: "chief-chat-" + job, state: "running" }], partial: [] });
  expect(await api("pay-wallet?receiptId=" + receipt.id)).toMatchObject({ receipt: { ...receipt, kind: "allocate" } });
  expect((await api("chief/commands/" + proposal.requestId)).allocation.receipt).toEqual(receipt);
  expect((await api(path)).receipt).toEqual(receipt);
  expect(await api("pay-wallet")).toEqual(wallet);
  expect((await api("payments")).budget).toEqual(finance.budget);
  const evidence = new Database(file, { readonly: true });
  try {
    expect(readUsage(evidence).attempts).toBe(0);
    expect(spendingTotals(evidence, 1).lifetime).toBe(0);
  } finally { evidence.close(); }
});

it("keeps the original decline deadline through seven Perth days without Owner action", async () => {
  seedScalePortfolio(100, at);
  vi.setSystemTime(at - 7 * day);
  const prior = await api("chief/commands", ask());
  const deadline = { failedOn: "2026-12-07", dueOn: "2026-12-14" };
  expect(prior.rows[1]).toMatchObject({ status: "improving", weeklyNetCents: 69_999, recovery: deadline });
  const wallet = await api("pay-wallet");
  await stop();
  vi.setSystemTime(at);
  await start();
  const current = await api("chief/commands", ask(question, prior.conversationId));
  expect(current.rows[0]).toMatchObject({ status: "qualified", weeklyNetCents: 70_000, recovery: null });
  expect(current.rows[1]).toMatchObject({ status: "review_due", weeklyNetCents: 69_999, recovery: deadline });
  expect(current.coverage).toEqual({ assessed: 97, total: 100, missing: 3 });
  expect(await api("chief/commands/" + prior.requestId)).toEqual(prior);
  expect(await api("pay-wallet")).toEqual(wallet);
  expect(await api("jobs?group=all")).toMatchObject({ jobs: [], partial: [] });
});

it.each([1, 100] as const)("preserves one funding hold while unrelated accepted work completes in %i Businesses", async size => {
  seedScalePortfolio(size, at);
  const departure = at - 7 * day;
  vi.setSystemTime(departure);
  await api("payments", { action: "budget", seedCents: 20000, reserveCents: 5000,
    reinvestPercent: 25, minimumReturnPercent: 200 });
  await api("pay-wallet", { kind: "issue", holder: "Fixture Owner" });
  await api("pay-wallet", { kind: "deposit", id: randomUUID(), amount: "200", settled: true,
    detail: "private-credit", confirmed: true, version: null, seed: 20000 });
  const wallet = await api("pay-wallet");
  const proposal = await api("chief/commands", ask("Allocate A$500 from my Owner wallet"));
  const path = "chief/operations/" + proposal.operationId;
  let revision = 1;
  for (let n = 0; n < 5; n++) {
    const gap = await api(path + "/preview", { expectedRevision: revision });
    expect(gap).toMatchObject({ state: "shortfall", canConfirm: false, shortfallCents: 30000 });
    revision = gap.revision;
  }
  const { items } = await api("inbox/funding");
  expect(items).toMatchObject([{ state: "open", held: true, shortfallCents: 30000 }]);
  const [{ id, unresolvedAt }] = items;
  // Queue the entire independent obligation before departure. Only the
  // disposable executor advances the accepted Job while the Owner is away.
  const db = new Database(file);
  const completed: string[] = [];
  try {
    const jobs = new JobStore(db);
    const ids = Array.from({ length: 7 }, (_, i) => jobs.enqueue("Existing delivery " + i, departure + (i + 1) * day));
    for (const jobId of ids) {
      vi.setSystemTime(Date.now() + day);
      const job = jobs.claim(Date.now(), Date.now() + 60000, false, jobId)!;
      jobs.complete(job, "Delivery checked");
      completed.push(jobId);
    }
  } finally { db.close(); }
  await stop();
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_DECISIONS", "0");
  await start();
  expect((await api("inbox/funding")).items).toMatchObject([{ id, unresolvedAt, state: "open", held: true }]);
  expect((await api("inbox/funding/" + id)).evidence).toHaveLength(5);
  expect((await api("notifications")).items.filter((n: { kind: string }) => n.kind === "decision")).toHaveLength(1);
  expect(await api(path)).toMatchObject({ state: "shortfall", canConfirm: false, revision });
  expect(await api("pay-wallet")).toEqual(wallet);
  const observed = await api("jobs?group=all");
  expect(observed.jobs).toHaveLength(7);
  expect(observed.jobs).toEqual(expect.arrayContaining(completed.map(jobId =>
    expect.objectContaining({ id: jobId, state: "succeeded" }))));
  expect((await api("chief/commands", ask())).coverage).toMatchObject({ total: size, assessed: size === 1 ? 1 : 97 });
});
