import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { chromium } from "playwright";
import Database from "better-sqlite3";
import { agentDirectory, createConfiguredAgent, setUnattended, stateFile } from "../local-config.js";
import { createDashboardServer } from "../dashboard/server.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { issueDashboardOrder, runOrders } from "../order-operations.js";
import { withFinance } from "../manual-finance.js";
import { confirmOperatingMandate, operatingMandate } from "../operating-mandate.js";

async function listen(server: ReturnType<typeof createServer>) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected local address.");
  return `http://127.0.0.1:${address.port}`;
}

async function close(server: ReturnType<typeof createServer>) {
  await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
}

it.each(["restart", "revocation"])("delegates real routine work and tracks the Worker after %s", async scenario => {
  const home = mkdtempSync(path.join(process.cwd(), ".scratch", "delegation-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const task = "Draft a concise outline of the stocktake checklist.\nPreserve this exact instruction.";
  const requests: string[] = [];
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const fixture = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    requests.push(raw);
    const worker = raw.includes("You are Alpha.");
    const continuation = raw.includes("Three verified checklist items.");
    const firstChief = !worker && !continuation && !raw.includes('"role":"tool"');
    const call = (workerId: string) => ({
      id: randomUUID(), type: "function", function: { name: "delegate_work", arguments: JSON.stringify({ workerId, task }) },
    });
    const calls = firstChief ? [call("alpha"), call("alpha"), call("beta"), call("gamma")] : [];
    if (worker) await hold;
    if (worker && scenario === "revocation" && !raw.includes('"role":"tool"')) {
      calls.push({ id: randomUUID(), type: "function", function: { name: "list_files", arguments: '{"path":"."}' } });
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({
      id: `delegation-fixture-${requests.length}`, model: "z-ai/glm-5.3-flash-20260826",
      usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.0000014 },
      choices: [{ finish_reason: calls.length ? "tool_calls" : "stop", message: calls.length
        ? { tool_calls: calls }
        : { content: worker ? "Three verified checklist items." : continuation ? "Reviewed the returned checklist." : "Assignment queued." } }],
    }));
  });
  let server = createDashboardServer();
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", await listen(fixture));
    for (const [id, instruction] of [["chief-of-staff", "Chief supervisory role"], ["alpha", "Alpha private role"], ["beta", "Beta private role"]]) {
      await createConfiguredAgent({ id, name: id === "alpha" ? "Alpha" : id, instructions: instruction, openRouterKey: "fixture" });
      if (id !== "beta") setUnattended(agentDirectory(id), { dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 1_000_000 });
    }
    privateWrite("chatgpt-session.json", JSON.stringify({
      clientId: "fixture", subject: "fixture", email: "fixture@example.com", accessToken: "fixture-plan",
      refreshToken: "fixture", idToken: "fixture", expiresAt: Date.now() + 3_600_000, checkedAt: Date.now(),
      refreshedAt: Date.now(), model: "gpt-6.2-sol", scopes: ["chatgpt.tokens.use.direct"],
    }));
    await createConfiguredAgent({ id: "gamma", name: "Gamma", instructions: "Gamma private role", provider: "openai" });
    let origin = await listen(server);
    const read = async (route: string) => {
      const response = await fetch(origin + route);
      expect(response.status).toBe(200);
      return response.json();
    };
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1268, height: 789 }, reducedMotion: "reduce" });
    await page.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
    await page.goto(`${origin}/chief`);
    await expect.poll(async () => page.getByLabel("Conversation work mode").inputValue()).toBe("files");
    await page.getByLabel("Message your Chief of Staff").fill("Ask Alpha to prepare our stocktake checklist outline.");
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    await vi.waitFor(async () => {
      expect(requests.some(raw => raw.includes("You are Alpha."))).toBe(true);
    }, { timeout: 10000 });
    const chief = (await read("/api/chief/conversations")).conversations[0].id;
    const chiefPath = `/api/chief/conversations/${chief}`;
    await vi.waitFor(async () => {
      const conversation = await read(chiefPath);
      expect(conversation.workSession.active).toBe(true);
      expect(conversation.messages[0].state).toBe("succeeded");
    }, { timeout: 4000 });
    const delegation = (await read(chiefPath)).messages[0].delegations;
    expect(delegation).toHaveLength(3);
    expect(delegation).toEqual(expect.arrayContaining([
      expect.objectContaining({ workerId: "alpha", task, state: "running", workerConversationId: expect.any(String) }),
      expect.objectContaining({ workerId: "beta", task, state: "blocked", error: "Worker has no approved monetary request limit.",
        recovery: { label: "Open agent settings", href: "/agents/beta?tab=settings" } }),
      expect.objectContaining({ workerId: "gamma", task, state: "blocked", error: "Connect the capped OpenAI API backup in Settings.",
        workerConversationId: null, recovery: { label: "Open connection settings", href: "/settings#connections" } }),
    ]));
    const assigned = delegation.find((row: { workerId: string }) => row.workerId === "alpha");
    const workerPath = `/api/agents/alpha/conversations/${assigned.workerConversationId}`;
    expect(await read(workerPath)).toMatchObject({ messages: [
      expect.objectContaining({ text: task, sender: "Chief of Staff", delegation: expect.objectContaining({ id: assigned.id, originConversationId: chief,
        originJobId: assigned.originJobId }), state: "running" }),
    ] });
    const workerRequest = requests.find(raw => raw.includes("You are Alpha."))!;
    expect(requests[0]).toContain("worker-proposal");
    expect(requests[0]).toContain('"name":"growth_status"');
    expect(JSON.parse(workerRequest).messages.at(-1).content).toContain(task);
    expect(workerRequest).not.toContain("Beta private role");
    expect(workerRequest).not.toContain('"name":"delegate_work"');
    if (scenario === "revocation") {
      confirmOperatingMandate({ policyVersion: operatingMandate().policyVersion, expectedRevision: 0, confirm: true,
        terms: { research: true, supplierAudits: true, manageTeams: false, customerReplies: true,
          openAi: true, tavily: true, agentMail: true, inboundOnly: true,
          monthlyAudCents: 5000, monthlyUsdCents: 1000, reserveAudCents: 0, growthPercent: 30 } });
      release();
      await expect.poll(async () => (await read(workerPath)).messages[0].error, { timeout: 5000 })
        .toMatch(/mandate revision 1.*Manage exclusive Teams/);
      expect(requests.filter(raw => raw.includes("You are Alpha."))).toHaveLength(1);
      return;
    }
    await page.getByRole("link", { name: "View Alpha conversation" }).click();
    await page.getByText(/^Chief of Staff ·/).first().waitFor();
    await page.getByRole("link", { name: "View originating Chief conversation" }).click();
    await close(server);
    // Simulate interruption after the Worker transaction committed but before the
    // Chief transaction recorded its linked conversation and session.
    const db = new Database(stateFile(agentDirectory("chief-of-staff")));
    db.prepare("UPDATE chief_delegations SET state='pending',workerConversationId=NULL,workerSessionId=NULL WHERE id=?").run(assigned.id);
    db.close();
    release();
    server = createDashboardServer();
    origin = await listen(server);
    await vi.waitFor(async () => {
      expect(await read(chiefPath)).toMatchObject({ messages: [
        expect.objectContaining({ delegations: expect.arrayContaining([expect.objectContaining({ id: assigned.id, state: "succeeded", output: "Three verified checklist items." })]) }),
        expect.objectContaining({ state: "succeeded", output: "Reviewed the returned checklist." }),
      ] });
    }, { timeout: 10000 });
    expect((await read(workerPath)).messages).toHaveLength(1);
    const chiefMessage = (await read(chiefPath)).messages[0];
    expect((await fetch(`${origin}${chiefPath}/messages`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ id: chiefMessage.id, text: chiefMessage.text, workMode: "files" }),
    })).status).toBe(400); // An automatic request cannot be replayed as a selected-chat request.
    expect((await fetch(`${origin}/api/chief/conversations/messages`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ id: chiefMessage.id, text: chiefMessage.text, workMode: "files", contextConversationId: null }),
    })).status).toBe(202);
    expect((await read(`/api/jobs/alpha/${assigned.workerJobId}`)).attempts).toEqual([
      expect.objectContaining({ reservedCostNanos: 1_000_000, status: "actual" }),
    ]);
    await page.setViewportSize({ width: 390, height: 720 });
    await page.goto(`${origin}/chief?chat=${chief}`);
    await page.getByRole("link", { name: "View Alpha conversation" }).waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally {
    release();
    await browser?.close();
    await close(server);
    await close(fixture);
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 30000);

it("keeps an expanded assignment summary focused as its worker completes", async () => {
  const home = mkdtempSync(path.join(process.cwd(), ".scratch", "delegation-focus-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const releases = new Map<string, () => void>();
  const holds = new Map(["Alpha", "Beta"].map(name => [
    name, new Promise<void>(resolve => releases.set(name, resolve)),
  ]));
  const fixture = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const worker = [...holds.keys()].find(name => raw.includes(`You are ${name}.`));
    const initial = !worker && !raw.includes('"role":"tool"') && !raw.includes("Verified checklist.");
    const calls = initial ? ["alpha", "beta"].map(workerId => ({
      id: randomUUID(), type: "function", function: { name: "delegate_work", arguments: JSON.stringify({
        workerId, task: `Draft the ${workerId} stocktake checklist.`,
      }) },
    })) : [];
    if (worker) await holds.get(worker);
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({
      id: randomUUID(), model: "z-ai/glm-5.3-flash-20260826",
      usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.0000014 },
      choices: [{ finish_reason: calls.length ? "tool_calls" : "stop", message: calls.length
        ? { tool_calls: calls }
        : { content: worker ? "Verified checklist." : "Assignment update." } }],
    }));
  });
  const server = createDashboardServer();
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", await listen(fixture));
    for (const [id, name] of [["chief-of-staff", "Chief of Staff"], ["alpha", "Alpha"], ["beta", "Beta"]]) {
      const directory = await createConfiguredAgent({ id, name, instructions: "Draft stocktake checklists.", openRouterKey: "fixture" });
      setUnattended(directory, { dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 1_000_000 });
    }
    const origin = await listen(server);
    browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
    const page = await browser.newPage({ viewport: { width: 1268, height: 789 }, reducedMotion: "reduce" });
    await page.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
    await page.goto(`${origin}/chief`);
    await page.getByLabel("Message your Chief of Staff").fill("Ask Alpha and Beta for their own stocktake checklist.");
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    for (const [name, width] of [["Alpha", 1268], ["Beta", 390]] as const) {
      await page.setViewportSize({ width, height: 789 });
      const card = page.locator(".chief-approval").filter({ hasText: new RegExp(`${name} · Worker is working`) });
      await card.waitFor({ timeout: 15000 });
      const summary = card.locator("summary");
      await summary.focus();
      await summary.press("Enter");
      expect(await summary.evaluate(node => node.parentElement instanceof HTMLDetailsElement && node.parentElement.open)).toBe(true);
      releases.get(name)?.();
      const completed = page.locator(".chief-approval").filter({ hasText: new RegExp(`${name} · Worker completed`) });
      await completed.waitFor({ timeout: 15000 });
      expect(await completed.locator("summary").evaluate(node =>
        node === document.activeElement && node.parentElement instanceof HTMLDetailsElement && node.parentElement.open)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  } finally {
    for (const release of releases.values()) release();
    await browser?.close();
    await close(server);
    await close(fixture);
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 45000);

it("blocks unapproved work and returns genuine failures; older scoped Worker chats are readable only by the Chief", async () => {
  const home = mkdtempSync(path.join(process.cwd(), ".scratch", "delegation-gates-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const older = randomUUID();
  const paidTask = "Prepare the customer report from the approved report terms.";
  const failedTask = "Draft a local checklist; deliberately reject this fixture.";
  const requests: string[] = [];
  const fixture = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    requests.push(raw);
    const chief = raw.includes("You are Chief of Staff.");
    const call = (name: string, args: object) => ({
      id: randomUUID(), type: "function", function: { name, arguments: JSON.stringify(args) },
    });
    const afterTools = raw.includes('"role":"tool"');
    const continuation = raw.includes("Observed state: failed");
    const calls = chief && !afterTools && !continuation ? [
      call("list_worker_conversations", { workerId: "alpha", archive: true }),
      call("read_worker_conversation", { workerId: "alpha", conversationId: older }),
      call("read_worker_conversation", { workerId: "beta", conversationId: older }),
      call("delegate_work", { workerId: "alpha", task: failedTask }),
      call("delegate_work", { workerId: "beta", task: "Routine local work." }),
      call("delegate_work", { workerId: "gamma", task: "Routine local work." }),
      call("delegate_work", { workerId: "delta", task: "Make the buyer's final report using the contracted scope." }),
    ] : !chief && raw.includes(failedTask) && !afterTools ? [
      call("delegate_work", { workerId: "beta", task: "Unauthorized peer assignment." }),
    ] : [];
    if (!chief && raw.includes(failedTask) && afterTools) {
      response.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { message: "Fixture rejected." } }));
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      id: `gate-fixture-${requests.length}`, model: "z-ai/glm-5.3-flash-20260826",
      usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.0000014 },
      choices: [{ finish_reason: calls.length ? "tool_calls" : "stop", message: calls.length ? { tool_calls: calls }
        : { content: continuation ? "The assignment failed; do not claim completion." : raw.includes("Historic checklist") ? "Historic checklist result." : "Observed local response." } }],
    }));
  });
  const server = createDashboardServer();
  try {
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", await listen(fixture));
    for (const id of ["chief-of-staff", "alpha", "beta", "gamma", "delta"]) {
      await createConfiguredAgent({ id, name: id === "chief-of-staff" ? "Chief of Staff" : id, instructions: `Private ${id} role.`, openRouterKey: "fixture" });
      setUnattended(agentDirectory(id), { dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 1_000_000 });
    }
    withFinance(finance => finance.saveBank({ name: "Fixture Business", bsb: "123456", accountNumber: "123456789" }));
    const order = await issueDashboardOrder("delta", { id: "unpaid-fixture", optedIn: true, recipient: "buyer@example.com", amountAud: "12.50", prompt: paidTask });
    if (!order || !("invoiceId" in order)) throw new Error("Expected the unpaid order.");
    const origin = await listen(server);
    const post = (route: string, body: object) => fetch(origin + route, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const read = (route: string) => fetch(origin + route).then(response => response.json());
    const send = async (agent: string, chat: string, text: string, mode = "text") => {
      const base = agent === "chief-of-staff" ? "/api/chief/conversations" : `/api/agents/${agent}/conversations`;
      expect((await post(base, { id: chat })).status).toBe(200);
      expect((await post(`${base}/${chat}/messages`, { id: randomUUID(), text, workMode: mode })).status).toBe(202);
      return `${base}/${chat}`;
    };
    const old = await send("alpha", older, "Historic checklist.");
    await vi.waitFor(async () => expect((await read(old)).messages[0].state).toBe("succeeded"), { timeout: 7000 });
    expect((await post("/api/agents/alpha/conversations", { id: older, archive: true })).status).toBe(200);
    const gamma = await send("gamma", randomUUID(), "Initial local effort.");
    await vi.waitFor(async () => expect((await read(gamma)).messages[0].state).toBe("succeeded"), { timeout: 7000 });
    setUnattended(agentDirectory("gamma"), { dailyLimitNanos: 1400, lifetimeLimitNanos: 1400, maxRequestNanos: 1000 });
    expect((await post("/api/agents/beta/pause", {})).status).toBe(200);
    const chief = await send("chief-of-staff", randomUUID(), "Review past work and assign routine tasks.", "files");
    await vi.waitFor(async () => {
      const snapshot = await read(chief);
      expect(snapshot.messages).toMatchObject([
        expect.objectContaining({ delegations: expect.arrayContaining([
          expect.objectContaining({ workerId: "alpha", state: "failed", error: expect.any(String) }),
          expect.objectContaining({ workerId: "beta", state: "blocked", error: expect.stringContaining("paused"),
            recovery: { label: "Open agent settings", href: "/agents/beta?tab=settings" } }),
          expect.objectContaining({ workerId: "gamma", state: "blocked", error: expect.stringContaining("budget exhausted"),
            recovery: { label: "Review spending", href: "/agents/gamma?tab=money" } }),
          expect.objectContaining({ workerId: "delta", state: "blocked", error: expect.stringContaining("payment"),
            recovery: { label: "Review work", href: "/work" } }),
        ]) }),
        expect.objectContaining({ state: "succeeded", output: "The assignment failed; do not claim completion." }),
      ]);
    }, { timeout: 13000 });
    const chiefTools = requests.find(raw => raw.includes("You are Chief of Staff.") && raw.includes('"role":"tool"'))!;
    expect(chiefTools).toContain("Historic checklist result.");
    const historicRead = JSON.parse(chiefTools).messages.find((message: { role: string; content: string }) =>
      message.role === "tool" && message.content.includes("Historic checklist result."));
    expect(JSON.parse(historicRead.content)).toMatchObject({ messages: [{
      state: "succeeded", jobExists: true, jobId: expect.stringMatching(/^worker-chat-/),
      ownerResolved: false, hasCommittedOutput: true, output: "Historic checklist result.", execution: "inactive",
      startedAt: expect.any(Number), finishedAt: expect.any(Number), attempts: [{ provider: "openrouter", status: "actual" }],
    }] });
    expect(chiefTools).toContain("Conversation not found.");
    expect(requests.some(raw => raw.includes("You are beta."))).toBe(false);
    expect(requests.some(raw => raw.includes("You are delta."))).toBe(false);
    expect(requests.filter(raw => JSON.parse(raw).messages[0].content.includes("Private gamma role."))).toHaveLength(1);
    expect((await read("/api/agents/beta/conversations")).conversations).toEqual([]);
    expect(await runOrders("delta", ["show", "unpaid-fixture"])).toMatchObject({ state: "awaiting_payment" });
  } finally {
    await close(server);
    await close(fixture);
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 25000);
