import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { jobAttempts, ProviderUsageLedger, readUsage, reconcileUsage, usageToReview } from "../state/provider-usage.js";
import { createOpenRouter, OPENROUTER_MODEL } from "../inference/openrouter.js";
import { createChatGpt, createOpenAi } from "../inference/chatgpt.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { confirmOperatingMandate, operatingMandate } from "../operating-mandate.js";
import { withSalesLock } from "../dispatch-lock.js";
import { businessSalesStatus, matchBusinessCost, provisionBusinessInbox, readBusinessThread, recoverBusinessInbox, searchBusiness } from "../integrations/business-sales.js";
import { spendingTools } from "./fixtures/spending-tools.js";
import { connectionHealth } from "../dashboard/connection-health.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "provider-ledger-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  privateWrite("chatgpt-session.json", JSON.stringify({
    clientId: "fixture", subject: "fixture", email: "fixture@example.com", accessToken: "fixture-plan",
    refreshToken: "fixture", idToken: "fixture", expiresAt: Date.now() + 3_600_000, checkedAt: Date.now(),
    refreshedAt: Date.now(), model: "gpt-6.2-sol", scopes: ["chatgpt.tokens.use.direct"],
  }));
  privateWrite("openai-connection.json", JSON.stringify({ key: "fixture-api", checkedAt: Date.now() }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const messages = [{ role: "user" as const, content: "Draft the local fixture." }];

const confirm = (expectedRevision: number, monthlyUsdCents: number) => confirmOperatingMandate({
  confirm: true, policyVersion: operatingMandate().policyVersion, expectedRevision,
  terms: { research: true, supplierAudits: true, manageTeams: true, customerReplies: true,
    openAi: true, tavily: true, agentMail: true, inboundOnly: true,
    monthlyAudCents: 0, monthlyUsdCents, reserveAudCents: 0, growthPercent: 0 },
});

function connectTools(reservedMills = 0, unreportedReadCalls = 0, mailbox = true) {
  const email = "fixture@composio.agentmail.to";
  privateWrite("business-mcp.json", JSON.stringify({ userId: "fixture", key: "fixture-secret", url: "https://backend.composio.dev/fixture" }));
  privateWrite("business-sales.json", JSON.stringify({ market: "Australia", enabled: true, allowanceMills: 5000,
    reservedMills, reportedMills: reservedMills, unreportedReadCalls,
    mailbox: mailbox ? { id: `${email}.fixture`, email, expiresAt: Date.now() + 86400000 } : null,
    pending: null, mailboxName: null, lastPoll: 0, cursor: null, receivedThrough: new Date().toISOString() }));
}

it("renews only the dated fleet allowance at midnight UTC, not the lifetime tool budget or unknown holds", async () => {
  confirm(0, 500);
  connectTools(1000);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-30T23:59:59Z"));
  const db = createDatabase(":memory:");
  const ledger = new ProviderUsageLedger(db.raw);
  try {
    for (const charge of ["0.008", null]) {
      vi.stubGlobal("fetch", spendingTools(() => {}, charge));
      await withSalesLock(home, lease => searchBusiness(lease, "Australia"));
    }
    expect(ledger.remainingAllowance(5_000_000_000)).toBe(3_984_000_000);
    vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
    expect(ledger.remainingAllowance(5_000_000_000)).toBe(3_992_000_000);
    expect(businessSalesStatus()).toMatchObject({ allowanceMills: 5000, reservedMills: 1016, unreportedCalls: 1 });
    const [reservation] = businessSalesStatus().unmatchedReservations;
    const match = () => withSalesLock(home, lease => matchBusinessCost(lease, {
      reference: reservation.reference, statementLine: "november-search", currency: "USD",
      approved: true, actualMills: 10, creditMills: 1,
    }));
    await match();
    await expect(match()).rejects.toThrow();
    expect(businessSalesStatus()).toMatchObject({ monthlyMills: 1000, undatedMills: 1000, reservedMills: 1018,
      research: { statementMills: 10, creditMills: 1 }, unreportedCalls: 0 });
    expect(ledger.remainingAllowance(5_000_000_000)).toBe(4_000_000_000);
  } finally { db.close(); }
});

it("rechecks USD authority before a mailbox read and blocks unknown, exhausted and zero allowances", async () => {
  confirm(0, 500);
  connectTools();
  const calls: string[] = [];
  const thread = () => withSalesLock(home, lease => readBusinessThread(lease, "fixture", () => {}));
  const record = (name: string) => calls.push(name);
  vi.stubGlobal("fetch", spendingTools(record));
  await thread();
  connectTools(0, 1);
  await expect(thread()).rejects.toThrow(/USD/);
  connectTools(5000);
  await expect(thread()).rejects.toThrow(/USD/);
  connectTools();
  vi.stubGlobal("fetch", spendingTools(record, null, async () => { confirm(1, 0); }));
  await expect(thread()).rejects.toThrow(/USD/);
  expect(calls).toEqual(["AGENT_MAIL_GET_THREAD"]);
});

it("holds a pending inbox across months and allows ownership recovery at zero without a second purchase", async () => {
  confirm(0, 500);
  connectTools(0, 0, false);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-30T23:59:59Z"));
  const calls: string[] = [];
  vi.stubGlobal("fetch", spendingTools(name => calls.push(name)));
  await expect(withSalesLock(home, lease => provisionBusinessInbox(lease, true))).rejects.toThrow();
  vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
  expect(businessSalesStatus()).toMatchObject({ monthlyMills: 2000, mailboxPending: true });
  confirm(1, 0);
  await withSalesLock(home, recoverBusinessInbox);
  expect(calls).toEqual(["AGENT_MAIL_CREATE_INBOX", "AGENT_MAIL_LIST_POD_INBOXES"]);
  expect(businessSalesStatus()).toMatchObject({ monthlyMills: 0, reservedMills: 2000, mailboxActive: true });
});

async function race(...ids: string[]) {
  const outcomes: string[] = [];
  const children = ids.map(id => fork(new URL("./fixtures/spending-process.ts", import.meta.url), [id], {
    execArgv: ["--import", "tsx"], env: { ...process.env, ARCHIPELAGO_HOME: home },
  }));
  try {
    const exits = children.map(child => once(child, "exit"));
    await Promise.all(children.map(async (child, index) => {
      const [message] = await Promise.race([once(child, "message"), exits[index]]);
      expect(message).toBe("ready");
      child.on("message", outcome => outcomes.push(outcome));
    }));
    for (const child of children) child.send("start");
    for (const [code] of await Promise.all(exits)) expect(code).toBe(0);
    return outcomes;
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill();
  }
}

it.each(["analyst", "search"])("admits one process for the final USD 0.008 against %s and none after restart", async competitor => {
  confirm(0, 500);
  connectTools(4992);
  const chief = path.join(home, "agents", "chief-of-staff");
  mkdirSync(chief, { recursive: true });
  createDatabase(path.join(chief, "state.db")).close();
  const outcomes = await race("chief-of-staff", competitor);
  expect(outcomes).toHaveLength(2);
  expect(outcomes).toContain("blocked");
  expect(outcomes).toContainEqual(expect.stringMatching(/^(generation|TAVILY_SEARCH)$/));
  expect(await race("restarted")).toEqual(["blocked"]);
}, 30_000);

it("shares the last request between Jobs and their helpers after reopening the fleet", async () => {
  confirm(0, 500);
  const calls: string[] = [];
  function open(id: string) {
    const directory = path.join(home, "agents", id);
    mkdirSync(directory, { recursive: true });
    const db = createDatabase(path.join(directory, "state.db"));
    const jobId = new JobStore(db.raw).enqueue("Review the local fixture.");
    const inference = createOpenRouter({ db: db.raw, jobId, apiKey: "fixture", dailyLimitNanos: 9_000_000_000,
      lifetimeLimitNanos: 10_000_000_000, requestCeilingNanos: 5_000_000_000, boundRequestCost: true,
      transport: async () => {
        calls.push(id);
        return Response.json({ id, model: OPENROUTER_MODEL, usage: { prompt_tokens: 40, completion_tokens: 5, cost: 4 },
          choices: [{ message: { content: "Done." }, finish_reason: "stop" }] });
      } });
    return { db, inference, jobId };
  }
  const chief = open("chief-of-staff");
  const worker = open("analyst");
  try {
    const race = await Promise.allSettled([chief.inference.chat(messages),
      worker.inference.chat(messages, { purpose: "subagent:review" })]);
    expect(race.map(result => result.status)).toEqual(["fulfilled", "rejected"]);
    expect(jobAttempts(worker.db.raw, worker.jobId)).toEqual([]);
    expect(calls).toEqual(["chief-of-staff"]);
  } finally {
    chief.db.close();
    worker.db.close();
  }
  const next = open("analyst");
  try {
    expect(next.inference.boundedModel?.().remainingAllowanceNanos).toBe(1_000_000_000);
    confirm(1, 0);
    expect(next.inference.boundedModel?.().remainingAllowanceNanos).toBe(0);
    await expect(next.inference.chat(messages)).rejects.toMatchObject({ kind: "auth" });
    expect(calls).toEqual(["chief-of-staff"]);
  } finally { next.db.close(); }
});

it("does not refresh the narrower agent allowance while a prior period request is still pending", () => {
  confirm(0, 500);
  const db = createDatabase(":memory:");
  try {
    const ledger = new ProviderUsageLedger(db.raw);
    ledger.reserve(() => ({ reservation: {
      id: "prior", startedAt: "2020-01-01T00:00:00Z", purpose: "subagent:review",
      provider: "openai", model: "gpt-6-luna", reservedCostNanos: 1_000_000, reservedTokens: 100,
    }, value: null }), true);
    const model = createOpenAi({ db: db.raw }, { monthlyLimitNanos: 1_000_000, maxRequestNanos: 1_000_000 });
    expect(model.boundedModel?.().remainingAllowanceNanos).toBe(0);
    ledger.record("prior", { kind: "accounted", requestId: "fixture", reportedModel: "gpt-6-luna",
      inputTokens: 10, outputTokens: 1, totalTokens: 11, cachedTokens: null, reasoningTokens: null, costNanos: 5000 });
    expect(model.boundedModel?.().remainingAllowanceNanos).toBe(0);
    expect(ledger.remainingAllowance(5_000_000_000)).toBe(4_999_000_000);
    db.raw.prepare("INSERT INTO usage_reconciliations (attempt_id, reconciled_at, cost_nanos) VALUES (?, ?, ?)")
      .run("prior", new Date().toISOString(), 6000);
    expect(model.boundedModel?.().remainingAllowanceNanos).toBe(0);
    db.raw.prepare("UPDATE provider_usage SET cost_nanos = 6000 WHERE attempt_id = 'prior'").run();
    expect(model.boundedModel?.().remainingAllowanceNanos).toBe(1_000_000);
  } finally { db.close(); }
});

it("holds a pending Job through restart and replaces its reservation once after reconciliation", async () => {
  confirm(0, 500);
  const directory = path.join(home, "agents", "analyst");
  mkdirSync(directory, { recursive: true });
  const file = path.join(directory, "state.db");
  const first = createDatabase(file);
  try {
    const jobId = new JobStore(first.raw).enqueue("Review.");
    new ProviderUsageLedger(first.raw).reserve(() => ({ reservation: {
      id: "interrupted", jobId, startedAt: new Date().toISOString(), purpose: "subagent:review",
      provider: "openai", model: "gpt-6-luna", reservedCostNanos: 5_000_000_000, reservedTokens: 100,
    }, value: null }), true);
  } finally { first.close(); }
  const resumed = createDatabase(file);
  const chief = createDatabase(":memory:");
  try {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 429 }));
    const inference = createOpenRouter({ db: chief.raw, apiKey: "fixture", dailyLimitNanos: 5_000_000_000,
      lifetimeLimitNanos: 5_000_000_000, requestCeilingNanos: 1_000_000_000, boundRequestCost: true, transport });
    await expect(inference.chat(messages)).rejects.toMatchObject({ kind: "auth" });
    expect(transport).not.toHaveBeenCalled();
    reconcileUsage(resumed.raw, "interrupted", 4_000_000_000, 0, "interrupted-statement");
    expect(() => reconcileUsage(resumed.raw, "interrupted", 0, 0, "interrupted-statement")).toThrow();
    expect(inference.boundedModel?.().remainingAllowanceNanos).toBe(1_000_000_000);
    await expect(inference.chat(messages)).rejects.toMatchObject({ reason: "definitive-throttle" });
    expect(transport).toHaveBeenCalledOnce();
  } finally {
    resumed.close();
    chief.close();
  }
});

it.each([false, true])("holds the higher helper reservation until reconciliation with mandate %s", async mandated => {
  if (mandated) confirm(0, 500);
  const db = createDatabase(":memory:");
  const generations: string[] = [];
  try {
    const transport: typeof fetch = async url => {
      if (String(url).endsWith("/input_tokens")) return Response.json({ input_tokens: 40 });
      generations.push(String(url));
      return new Response(`data: ${JSON.stringify({ type: "response.completed", response: {
        id: "helper", model: "gpt-6-luna", usage: { input_tokens: 40, output_tokens: 5 },
        output: [{ type: "message", content: [{ type: "output_text", text: "Done." }] }],
      } })}\n\n`);
    };
    const context = { db: db.raw, jobId: new JobStore(db.raw).enqueue("Review."), transport };
    const limits = { monthlyLimitNanos: mandated ? 10_000_000_000 : 5_000_000_000, maxRequestNanos: 1_029_000 };
    const inference = createOpenAi(context, limits);
    await inference.chat(messages, { purpose: "subagent:review" });
    expect(jobAttempts(db.raw, context.jobId)).toMatchObject([{ costNanos: 7500, reservedCostNanos: 1_029_000 }]);
    expect(inference.boundedModel?.().remainingAllowanceNanos).toBe(4_998_971_000);
    const worker = createOpenAi(context, { ...limits, approvedPlanLimitNanos: 1_029_000 });
    expect(worker.boundedModel?.().remainingAllowanceNanos).toBe(0);
    await expect(worker.chat(messages, { maxTokens: 16 })).rejects.toMatchObject({ kind: "budget" });
    expect(generations).toHaveLength(1);
    const [attempt] = jobAttempts(db.raw, context.jobId);
    reconcileUsage(db.raw, attempt.id, 6000, 1000, "helper-statement");
    expect(() => reconcileUsage(db.raw, attempt.id, 0)).toThrow();
    expect(inference.boundedModel?.().remainingAllowanceNanos).toBe(4_999_994_000);
    expect(worker.boundedModel?.().remainingAllowanceNanos).toBe(1_023_000);
  } finally { db.close(); }
});

it("bounds an ordinary Job by the reserved request even without workspace tools", async () => {
  const db = createDatabase(":memory:");
  try {
    const transport = vi.fn<typeof fetch>();
    const inference = createOpenRouter({ db: db.raw, apiKey: "fixture", dailyLimitNanos: 10_000_000,
      lifetimeLimitNanos: 10_000_000, requestCeilingNanos: 1000, transport });
    await expect(inference.chat(messages)).rejects.toMatchObject({ kind: "budget" });
    expect(transport).not.toHaveBeenCalled();
  } finally { db.close(); }
});

it("shares pending USD reservations across agents and releases a definitive rejection", async () => {
  confirmOperatingMandate({ confirm: true, policyVersion: operatingMandate().policyVersion, expectedRevision: 0,
    terms: { research: true, supplierAudits: true, manageTeams: true, customerReplies: true,
      openAi: true, tavily: true, agentMail: true, inboundOnly: true,
      monthlyAudCents: 5000, monthlyUsdCents: 500, reserveAudCents: 0, growthPercent: 30 } });
  const calls: string[] = [];
  const agents = ["alpha", "beta"].map(id => {
    const directory = path.join(home, "agents", id);
    mkdirSync(directory, { recursive: true });
    const db = createDatabase(path.join(directory, "state.db"));
    const inference = createOpenRouter({ db: db.raw, apiKey: "fixture", dailyLimitNanos: 5_000_000_000,
      lifetimeLimitNanos: 5_000_000_000, requestCeilingNanos: 3_000_000_000, boundRequestCost: true,
      transport: async () => {
        calls.push(id);
        return new Response(null, { status: 429 });
      } });
    return { db, inference };
  });
  try {
    const results = await Promise.allSettled(agents.map(agent => agent.inference.chat(messages)));
    expect(calls).toEqual(["alpha"]);
    expect(results[1]).toMatchObject({ status: "rejected", reason: { message: expect.stringMatching(/revision 1.*USD/) } });
    await expect(agents[1].inference.chat(messages)).rejects.toThrow(/429/);
    expect(calls).toEqual(["alpha", "beta"]);
  } finally {
    for (const agent of agents) agent.db.close();
  }
});

it("rechecks the fleet mandate after token counting and before a new agent spends", async () => {
  const terms = { research: true, supplierAudits: true, manageTeams: true, customerReplies: true,
    openAi: true, tavily: true, agentMail: true, inboundOnly: true,
    monthlyAudCents: 5000, monthlyUsdCents: 500, reserveAudCents: 0, growthPercent: 30 };
  const confirm = (expectedRevision: number, changes = {}) => confirmOperatingMandate({
    confirm: true, policyVersion: operatingMandate().policyVersion, expectedRevision, terms: { ...terms, ...changes },
  });
  confirm(0);
  const requests: string[] = [];
  const transport: typeof fetch = async url => {
    requests.push(String(url));
    if (requests.length === 1) confirm(1, { openAi: false });
    return Response.json({ input_tokens: 40 });
  };
  for (const revision of [2, 3]) {
    const db = createDatabase(":memory:");
    try {
      const jobId = new JobStore(db.raw).enqueue("Continue the previous Chief's approved work.");
      const inference = createOpenAi({ db: db.raw, jobId, transport }, { monthlyLimitNanos: 10_000_000, maxRequestNanos: 20_000 });
      if (revision === 3) confirm(2, { monthlyUsdCents: 0 });
      await expect(inference.chat(messages)).rejects.toMatchObject({ kind: "auth", message: expect.stringContaining(`mandate revision ${revision}`) });
      expect(jobAttempts(db.raw, jobId)).toEqual([]);
    } finally { db.close(); }
  }
  expect(requests).toEqual(["https://api.openai.com/v1/responses/input_tokens"]);
});

it.each(["incomplete", "completed"])("keeps a valid %s response verified when a limit stops the Job", async status => {
  const db = createDatabase(":memory:");
  try {
    const jobId = new JobStore(db.raw).enqueue("Draft the local fixture.");
    const transport: typeof fetch = async () => new Response(`data: ${JSON.stringify({
      type: `response.${status}`, response: { status, id: "fixture", model: "gpt-6.2-sol",
        usage: { input_tokens: 100, output_tokens: 50 } },
    })}\n\n`);
    const jobBudget = { maxCalls: 3, maxTokens: status === "completed" ? 140 : 500,
      used: () => {
        const { calls, inputTokens, outputTokens } = readUsage(db.raw);
        return { calls, tokens: inputTokens + outputTokens };
      } };
    const inference = createChatGpt({ db: db.raw, jobId, transport, jobBudget });
    await expect(inference.chat(messages)).rejects.toMatchObject({ kind: "limit" });
    expect(jobAttempts(db.raw, jobId)).toMatchObject([{ status: "actual", answered: 0, outputTokens: 50 }]);
    expect(connectionHealth().text.state).toBe("verified");
  } finally {
    db.close();
  }
});

it.each(["count", "response", "timeout"])("distinguishes a worker stop from provider timeout during %s", async stage => {
  const db = createDatabase(":memory:");
  try {
    const jobId = new JobStore(db.raw).enqueue("Draft the local fixture.");
    const worker = new AbortController();
    const transport: typeof fetch = async input => {
      if (stage !== "count" && String(input).endsWith("/input_tokens")) return Response.json({ input_tokens: 40 });
      if (stage === "timeout") throw new DOMException("Timed out", "TimeoutError");
      worker.abort();
      throw worker.signal.reason;
    };
    const inference = createOpenAi({ db: db.raw, jobId, signal: worker.signal, transport },
      { monthlyLimitNanos: 10_000_000, maxRequestNanos: 20_000 });
    await expect(inference.chat(messages)).rejects.toMatchObject({ kind: stage === "count" ? "transport" : "usage" });
    expect(readUsage(db.raw).unresolved).toBe(stage === "count" ? 0 : 1);
    expect(connectionHealth().api.state).toBe(stage === "timeout" ? "unavailable" : "unverified");
  } finally {
    db.close();
  }
});

it.each(["openrouter", "openai", "chatgpt"] as const)("retains attempt and review evidence on %s across all completion states", async provider => {
  const db = createDatabase(":memory:");
  try {
    const jobs = new JobStore(db.raw);
    const jobId = jobs.enqueue("Draft the local fixture.");
    const model = provider === "openrouter" ? OPENROUTER_MODEL : provider === "openai" ? "gpt-6-luna" : "gpt-6.2-sol";
    for (const result of ["rejected", "answered", "unusable", "partial"] as const) {
      const requestId = `${provider}-${result}`;
      const transport: typeof fetch = async input => {
        if (String(input).endsWith("/input_tokens")) return Response.json({ input_tokens: 40 });
        if (result === "rejected") return new Response(null, { status: 429 });
        if (provider === "openrouter") return Response.json({
          id: requestId, model, usage: {
            prompt_tokens: 40, completion_tokens: result === "partial" ? undefined : 5,
            cost: 0.0000075, prompt_tokens_details: { cached_tokens: 2 },
          }, choices: result === "unusable" ? [] : [{ message: { content: "Done." }, finish_reason: "stop" }],
        });
        return new Response(`data: ${JSON.stringify({
          type: "response.completed", response: {
            id: requestId, model,
            usage: { input_tokens: 40, output_tokens: result === "partial" ? undefined : 5, input_tokens_details: { cached_tokens: 2 } },
            output: result === "unusable" ? [] : [{ type: "message", content: [{ type: "output_text", text: "Done." }] }],
          },
        })}\n\n`);
      };
      const context = { db: db.raw, jobId, transport };
      const inference = provider === "openrouter"
        ? createOpenRouter({ ...context, apiKey: "fixture", dailyLimitNanos: 10_000_000, lifetimeLimitNanos: 10_000_000 })
        : provider === "openai"
          ? createOpenAi(context, { monthlyLimitNanos: 10_000_000, maxRequestNanos: 20_000 })
          : createChatGpt(context);
      const request = inference.chat(messages);
      if (result === "answered") await expect(request).resolves.toMatchObject({ message: { content: "Done." } });
      else if (result === "rejected") await expect(request).rejects.toMatchObject({ reason: "definitive-throttle" });
      else await expect(request).rejects.toMatchObject({ kind: result === "partial" ? "usage" : "transport" });
      if (provider !== "openrouter") {
        const health = connectionHealth()[provider === "openai" ? "api" : "text"];
        expect(health.state).toBe(result === "answered" ? "verified" : "unavailable");
        if (result !== "rejected") expect(health.lastSuccessAt).toEqual(expect.any(Number));
      }
      const attempts = jobAttempts(db.raw, jobId);
      const attempt = attempts.at(-1)!;
      const charged = provider === "chatgpt" ? null : 7_500;
      expect(attempt).toMatchObject({ provider, requestedModel: model, purpose: "agent_turn",
        status: result === "rejected" ? "rejected" : result === "partial" ? "unresolved" : "actual",
        answered: result === "answered" ? 1 : 0,
      });
      if (result === "answered" || result === "unusable") {
        expect(attempt).toMatchObject({ requestId, reportedModel: model, recordedModel: model,
          costNanos: charged, inputTokens: 40, outputTokens: 5, cachedTokens: 2 });
      }
      if (result === "partial" && provider === "openrouter") {
        expect(attempt).toMatchObject({ requestId, reportedModel: model, inputTokens: 40, outputTokens: null, costNanos: 7_500 });
      }
      if (result === "partial" && provider !== "openrouter") {
        expect(attempt).toMatchObject({ requestId: null, reportedModel: null, costNanos: null });
      }
      const reviews = usageToReview(db.raw);
      expect(reviews.some(row => row.attemptId === attempt.id))
        .toBe(result === "partial" || provider !== "openrouter" && result !== "rejected");
      expect(attempt.failureReason !== null).toBe(result !== "answered");
      if (result === "partial") {
        await expect(inference.chat(messages)).rejects.toMatchObject({ kind: "usage" });
        expect(jobAttempts(db.raw, jobId)).toHaveLength(4);
        reconcileUsage(db.raw, attempt.id, 7_500, 0, "fixture-statement");
        expect(jobAttempts(db.raw, jobId).at(-1)).toMatchObject({ status: "actual", answered: 0, costNanos: 7_500 });
      }
    }
    expect(readUsage(db.raw)).toMatchObject({ attempts: 4, calls: 1, unresolved: 0 });
  } finally {
    db.close();
  }
});
