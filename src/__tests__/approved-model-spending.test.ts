import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { enrollManagedBudget, reserveManagedSpend, settleManagedSpend } from "../commerce/managed-budget.js";
import { approvedModelSpending, openAiLimits } from "../inference/approved-model-spending.js";
import { canRunUnattended, createConfiguredAgent, loadAgent, setUnattended, stateFile } from "../local-config.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { createDatabase } from "../state/database.js";
import { checkMonthlySpendingReservation, remainingMonthlyAllowance, jobAttempts } from "../state/provider-usage.js";
import { work } from "../agent/worker.js";
import { agentConversation } from "../conversations/history.js";
import { dispatchAgentMessage } from "../agent/conversation-dispatch.js";
import { submitAgentMessage, updateAgentConversation } from "../conversations/conversation-admission.js";
import { getAgentDetail } from "../dashboard/agent-service.js";

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-model-policy-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  privateWrite("chatgpt-session.json", JSON.stringify({
    clientId: "fixture", subject: "fixture", email: "fixture@example.com", accessToken: "fixture-plan",
    refreshToken: "fixture", idToken: "fixture", expiresAt: Date.now() + 3_600_000, checkedAt: Date.now(),
    refreshedAt: Date.now(), model: "gpt-6.2-sol", scopes: ["chatgpt.tokens.use.direct"],
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

it("normalizes legacy dual order without dropping its saved caps or expanding zero Business ceilings", async () => {
  const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Draft locally.", provider: "openai" });
  const config = loadAgent(directory);
  expect(config.providerChain).toEqual(["chatgpt", "openai"]);
  expect(approvedModelSpending(config)).toMatchObject({
    preferred: "chatgpt", monetary: { provider: "openai", automatic: true, budget: openAiLimits },
  });
  const old = { ...config, providerChain: ["openai", "chatgpt"], lifetimeLimitNanos: 30_000_000,
    dailyLimitNanos: 10_000_000, monthlyLimitNanos: undefined, unattended: { maxRequestNanos: 20_000_000 } };
  const file = path.join(directory, "agent.json");
  fs.writeFileSync(file, JSON.stringify(old));
  expect(loadAgent(directory).providerChain).toEqual(["chatgpt", "openai"]);
  expect(approvedModelSpending(loadAgent(directory)).monetary).toMatchObject({
    budget: { monthlyLimitNanos: 30_000_000, maxRequestNanos: 20_000_000 },
  });
  const assignment = { method: 1, plan: 1, revision: "fixture", procedure: "Draft locally.", lessons: [], workerCapUsdCents: 1 };
  fs.writeFileSync(file, JSON.stringify({ ...old, businessAssignment: assignment }));
  const paid = approvedModelSpending(loadAgent(directory)).monetary;
  if (paid?.provider !== "openai") throw new Error("Expected a Luna budget.");
  expect(paid.budget).toEqual({ monthlyLimitNanos: 30_000_000, approvedPlanLimitNanos: 10_000_000, maxRequestNanos: 10_000_000 });
  const db = createDatabase(stateFile(directory));
  try {
    db.raw.prepare(`INSERT INTO provider_usage(attempt_id,started_at,provider,model,purpose,status,cost_nanos)
      VALUES ('old-api','2020-01-01','openai','gpt-6-luna','agent_turn','actual',4000000),
        ('old-plan','2020-01-01','chatgpt','gpt-6.2-sol','agent_turn','actual',5000000)`).run();
    expect(remainingMonthlyAllowance(db.raw, paid.budget)).toBe(6_000_000);
    expect(() => checkMonthlySpendingReservation(db.raw, paid.budget, 6_000_000)).not.toThrow();
    expect(() => checkMonthlySpendingReservation(db.raw, paid.budget, 6_000_001))
      .toThrow("approved business plan spending limit reached");
    db.raw.prepare(`INSERT INTO provider_usage(attempt_id,started_at,provider,model,purpose,status)
      VALUES ('old-unknown-api','2020-01-01','openai','gpt-6-luna','agent_turn','actual')`).run();
    expect(remainingMonthlyAllowance(db.raw, paid.budget)).toBe(0);
    expect(() => checkMonthlySpendingReservation(db.raw, paid.budget, 1_000_000))
      .toThrow("approved business plan spending limit reached");
  } finally { db.close(); }
  fs.writeFileSync(file, JSON.stringify({ ...old, monthlyLimitNanos: 5_000_000, businessAssignment: assignment }));
  expect(approvedModelSpending(loadAgent(directory)).monetary).toMatchObject({ budget: { maxRequestNanos: 5_000_000 } });
  fs.writeFileSync(file, JSON.stringify({ ...old, monthlyLimitNanos: 5_000_000, unattended: { maxRequestNanos: 100_000 }, businessAssignment: assignment }));
  expect(approvedModelSpending(loadAgent(directory)).monetary).toMatchObject({ budget: { maxRequestNanos: 100_000 } });
  fs.writeFileSync(file, JSON.stringify({ ...old, businessAssignment: { ...assignment, workerCapUsdCents: 0 } }));
  expect(canRunUnattended(loadAgent(directory))).toBe(false);
  expect(approvedModelSpending(loadAgent(directory)).monetary).toMatchObject({ automatic: false, budget: { maxRequestNanos: 0, approvedPlanLimitNanos: 0 } });
  const standalone = await createConfiguredAgent({ id: "plan", name: "Plan", instructions: "Draft locally.", provider: "chatgpt" });
  expect(approvedModelSpending(loadAgent(standalone))).toEqual({ preferred: "chatgpt", monetary: null });
  expect(canRunUnattended(loadAgent(standalone))).toBe(false);
});

it.each([
  { rejection: "ambiguous", expected: "needs_review", status: "unresolved", approved: true, paid: false },
  { rejection: 503, expected: "needs_review", status: "unresolved", approved: true, paid: false },
  { rejection: 429, expected: "failed", status: "rejected", approved: false, paid: false },
  { rejection: 429, expected: "succeeded", status: "rejected", approved: true, paid: true },
] as const)("uses the approved backup only for a definitive plan rejection ($rejection, approved $approved)", async scenario => {
  privateWrite("openai-connection.json", JSON.stringify({ key: "fixture-api", checkedAt: Date.now() }));
  const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Draft locally.", provider: "openai" });
  if (!scenario.approved) {
    const config = path.join(directory, "agent.json");
    fs.writeFileSync(config, JSON.stringify({ ...loadAgent(directory), unattended: false }));
  }
  const providers: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const authorization = new Headers(init?.headers).get("Authorization");
    if (url === "https://api.openai.com/v1/responses/input_tokens" && authorization === "Bearer fixture-api") {
      return Response.json({ input_tokens: 40 });
    }
    if (url !== "https://api.openai.com/v1/responses") throw new Error("Unexpected outbound request.");
    if (authorization === "Bearer fixture-plan") {
      providers.push("chatgpt");
      if (scenario.rejection === "ambiguous") throw new Error("Connection lost after dispatch.");
      return new Response("Rejected", { status: scenario.rejection });
    }
    expect(authorization).toBe("Bearer fixture-api");
    providers.push("openai");
    return new Response(`data: ${JSON.stringify({ type: "response.completed", response: {
      id: "api-answer", model: "gpt-6-luna", usage: { input_tokens: 40, output_tokens: 5 },
      output: [{ type: "message", content: [{ type: "output_text", text: "Confirmed draft." }] }],
    } })}\n\n`);
  });
  const result = await work("alpha", false, { kind: "worker-chat", requestId: "fixture-reply", prompt: "Draft a checklist." });
  expect(result.state).toBe(scenario.expected);
  expect(providers).toEqual(scenario.paid ? ["chatgpt", "openai"] : ["chatgpt"]);
  const db = createDatabase(stateFile(directory));
  try {
    expect(jobAttempts(db.raw, result.jobId!)).toEqual([
      expect.objectContaining({ provider: "chatgpt", status: scenario.status }),
      ...(scenario.paid ? [expect.objectContaining({ provider: "openai", costNanos: 7500, reservedCostNanos: 1_029_000 })] : []),
    ]);
  } finally { db.close(); }
});

it("reports and uses the capped API for a manually reviewed Job while the ChatGPT plan is connected", async () => {
  privateWrite("openai-connection.json", JSON.stringify({ key: "fixture-api", checkedAt: Date.now() }));
  const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Draft locally.", provider: "openai" });
  expect(await getAgentDetail("alpha")).toMatchObject({
    nextProvider: "chatgpt", nextModel: "gpt-6.2-sol",
    nextJob: { provider: "openai", model: "gpt-6-luna", unavailableReason: null },
  });
  let requests = 0;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer fixture-api");
    if (url === "https://api.openai.com/v1/responses/input_tokens") return Response.json({ input_tokens: 40 });
    if (url !== "https://api.openai.com/v1/responses") throw new Error("Unexpected outbound request.");
    requests++;
    return new Response(`data: ${JSON.stringify({ type: "response.completed", response: {
      id: "manual-answer", model: "gpt-6-luna", usage: { input_tokens: 40, output_tokens: 5 },
      output: [{ type: "message", content: [{ type: "output_text", text: "Confirmed draft." }] }],
    } })}\n\n`);
  });
  const result = await work("alpha", false, { requestId: randomUUID(), prompt: "Draft a checklist." });
  expect(result.state).toBe("succeeded");
  expect(requests).toBe(1);
  const db = createDatabase(stateFile(directory));
  try {
    expect(jobAttempts(db.raw, result.jobId!)).toEqual([
      expect.objectContaining({ provider: "openai", requestedModel: "gpt-6-luna", status: "actual" }),
    ]);
  } finally { db.close(); }
});

it("records an over-reservation actual in Manager accounting and keeps the Job for review", async () => {
  privateWrite("openai-connection.json", JSON.stringify({ key: "fixture-api", checkedAt: Date.now() }));
  const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Draft locally.", provider: "openai" });
  setUnattended(directory, { monthlyLimitNanos: 10_000_000, maxRequestNanos: 1_029_000 });
  const source = new Database(":memory:");
  source.exec("CREATE TABLE provider_usage(attempt_id TEXT,provider TEXT,status TEXT,cost_nanos INTEGER,reserved_cost_nanos INTEGER)");
  source.prepare("INSERT INTO provider_usage VALUES('old','openai','actual',500_000,NULL)").run();
  try {
    enrollManagedBudget("manager", "alpha", 2_500_000, 1_029_000, source);
  } finally { source.close(); }

  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = String(input);
    if (url === "https://api.openai.com/v1/responses/input_tokens") return Response.json({ input_tokens: 40 });
    if (url !== "https://api.openai.com/v1/responses") throw new Error("Unexpected outbound request.");
    return new Response(`data: ${JSON.stringify({ type: "response.completed", response: {
      id: "over-reservation-response", model: "gpt-6-luna", usage: { input_tokens: 40, output_tokens: 3000 },
      output: [{ type: "message", content: [{ type: "output_text", text: "Provider exceeded the reserved output." }] }],
    } })}\n\n`);
  });

  const result = await work("alpha", false, { requestId: randomUUID(), prompt: "Draft a checklist." });
  expect(result.state).toBe("needs_review");
  expect(result.error).toContain("OpenAI API exceeded its reservation");
  const db = createDatabase(stateFile(directory));
  try {
    const attempt = jobAttempts(db.raw, result.jobId!)[0];
    expect(attempt).toMatchObject({
      provider: "openai", status: "actual", reservedCostNanos: 1_029_000, costNanos: 1_505_000,
    });
    expect(()=>reserveManagedSpend("alpha", "after-overrun", 1)).toThrow("Shared Manager allowance exhausted.");
    expect(()=>enrollManagedBudget("manager", "too-much", 2_500_000, 495_001, db.raw)).toThrow("Insufficient approved Manager allowance.");
    enrollManagedBudget("manager", "other", 2_500_000, 495_000, db.raw);
    reserveManagedSpend("other", "remaining", 495_000);
    settleManagedSpend("remaining", 495_000);
    expect(()=>reserveManagedSpend("other", "past-remaining", 1)).toThrow("Shared Manager allowance exhausted.");
    expect(()=>reserveManagedSpend("manager", "no-headroom", 1)).toThrow("Shared Manager allowance exhausted.");
  } finally { db.close(); }
});

it("delegates bounded work with the same tighter saved request cap at admission and execution", async () => {
  privateWrite("openai-connection.json", JSON.stringify({ key: "fixture-api", checkedAt: Date.now() }));
  await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Coordinate local work.", provider: "openai" });
  const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Draft locally.", provider: "openai" });
  fs.writeFileSync(path.join(directory, "agent.json"), JSON.stringify({
    ...loadAgent(directory), monthlyLimitNanos: 20_000, unattended: { maxRequestNanos: 20_000_000 },
  }));
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer fixture-api");
    if (String(input) === "https://api.openai.com/v1/responses/input_tokens") return Response.json({ input_tokens: 40 });
    if (String(input) !== "https://api.openai.com/v1/responses") throw new Error("Unexpected outbound request.");
    const raw = String(init?.body);
    requests.push(raw);
    const worker = raw.includes("You are Alpha.");
    const output = requests.length === 1 ? [{
      type: "function_call", namespace: "workspace", call_id: "fixture-assignment", name: "delegate_work",
      arguments: JSON.stringify({ workerId: "alpha", task: "Draft three stocktake checklist items." }),
    }] : [{ type: "message", content: [{ type: "output_text", text: worker ? "Three checklist items." : "Assignment queued." }] }];
    if (worker) expect(JSON.parse(raw).max_output_tokens).toBe(30);
    return new Response(`data: ${JSON.stringify({ type: "response.completed", response: {
      id: `response-${requests.length}`, model: "gpt-6-luna", usage: { input_tokens: 40, output_tokens: 5 }, output,
    } })}\n\n`);
  });
  const chat = randomUUID();
  updateAgentConversation("chief-of-staff", { id: chat });
  submitAgentMessage("chief-of-staff", chat, { id: randomUUID(), text: "Ask Alpha to draft our stocktake checklist.", workMode: "files" });
  expect(await dispatchAgentMessage("chief-of-staff")).toBe(true);
  const delegation = agentConversation("chief-of-staff", chat).messages[0].delegations[0];
  expect(delegation).toMatchObject({ workerId: "alpha", state: "queued", workerConversationId: expect.any(String) });
  expect(await dispatchAgentMessage("alpha")).toBe(true);
  expect(agentConversation("alpha", delegation.workerConversationId!).messages[0]).toMatchObject({
    state: "succeeded", output: "Three checklist items.",
  });
  expect(requests).toHaveLength(3);
  const db = createDatabase(stateFile(directory));
  try {
    expect(jobAttempts(db.raw, delegation.workerJobId)).toEqual([
      expect.objectContaining({ provider: "openai", reservedCostNanos: 20_000, costNanos: 7_500 }),
    ]);
  } finally { db.close(); }
});
