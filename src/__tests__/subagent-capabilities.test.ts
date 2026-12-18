import { randomUUID } from "node:crypto";
import { createServer, request as localRequest } from "node:http";
import https from "node:https";
import dns from "node:dns/promises";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { chromium, webkit } from "playwright";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent, setUnattended } from "../local-config.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { saveResearchAllowance, researchAllowance } from "../state/conversation-research.js";
import { agentConversation } from "../conversations/history.js";
import { dispatchAgentMessage } from "../agent/conversation-dispatch.js";
import { submitAgentMessage, updateAgentConversation } from "../conversations/conversation-admission.js";
import { workspaceAgentWork } from "../jobs/workspace-reads.js";
import { createDashboardServer } from "../dashboard/server.js";
import type { ChatMessage, InferenceToolDefinition } from "../types.js";

const tool = (name: string, args: object) => ({
  id: randomUUID(), type: "function", function: { name, arguments: JSON.stringify(args) },
});
const query = "Public office stationery catalogue";
const draft = { to: "colleague@example.net", subject: "Meeting confirmation", body: "Tuesday at 2 pm works for the meeting." };
const authorizedTask = `Email ${draft.to} confirming the meeting.`;
const sourceUrl = "https://catalogue.example.com/products";
const mailbox = "shared@example.net";
const secret = "fixture-private-credential";
const fixtureUrl = "http://127.0.0.1:12345";
const researchTools = ["cite_source", "web_read", "web_search"];
const mailTools = ["gmail_prepare_draft", "gmail_read_thread", "gmail_search"];

// The combined journey covers multiple capability and mail scenarios, two browser
// navigations and a reload. Give the full journey extra time on hosted runners.
it("inherits only requested, connected research and mail tools under the parent work and durable send authority", async () => {
  const home = mkdtempSync(path.join(process.cwd(), ".scratch", "subagent-capabilities-"));
  const outbound: string[] = [];
  const modelRequests: { messages: ChatMessage[]; tools: InferenceToolDefinition[] }[] = [];
  const page = createServer((request, response) => {
    outbound.push(`page:${request.url}`);
    response.writeHead(200, { "Content-Type": "text/html" }).end("<p>Catalogue lists twelve boxes.</p>");
  });
  let dashboard: ReturnType<typeof createDashboardServer> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", fixtureUrl);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  type Scenario = {
    task: string;
    access: object;
    calls: (results: string[]) => ReturnType<typeof tool>[];
    parallel?: boolean;
  };
  let scenario: Scenario;
  let childTools: string[] = [];
  let parentResult = "";
  let inspectPending: ((operation: string) => void) | undefined;
  const parsed = (value: string) => JSON.parse(value);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin === fixtureUrl) {
      const data = JSON.parse(String(init?.body));
      expect(String(init?.body)).not.toContain(secret);
      modelRequests.push(data);
      const child = data.messages[0].content.startsWith("You are a temporary helper");
      const outcomes = data.messages.filter((message: ChatMessage) => message.role === "tool").map((message: ChatMessage) => message.content);
      let calls: ReturnType<typeof tool>[];
      if (child) {
        childTools = data.tools.map((definition: InferenceToolDefinition) => definition.function.name).sort();
        calls = scenario.calls(outcomes);
      } else {
        parentResult = outcomes.at(-1) ?? "";
        calls = outcomes.length ? [] : (scenario.parallel ? ["First review", "Second review"] : ["Specific business task"])
          .map(title => tool("spawn_subagent", { title, task: scenario.task, fileAccess: "none", ...scenario.access }));
      }
      return Response.json({
        id: randomUUID(), model: "z-ai/glm-5.3-flash-20260826", usage: { prompt_tokens: 200, completion_tokens: 50, cost: 0.0000014 },
        choices: [{ finish_reason: calls.length ? "tool_calls" : "stop",
          message: calls.length ? { tool_calls: calls } : { content: child ? "Child completed its assigned review." : "Parent reviewed the result." } }],
      });
    }
    if (url.origin === "https://api.search.brave.com") {
      expect(new Headers(init?.headers).get("X-Subscription-Token")).toBe(secret);
      outbound.push(`search:${url.searchParams.get("q")}`);
      inspectPending?.("Searched public web");
      return Response.json({ web: { results: [{ title: "Catalogue", url: sourceUrl, description: "Search excerpt only" }] } });
    }
    expect(url.origin).toBe("https://gmail.googleapis.com");
    expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${secret}`);
    if (url.pathname.endsWith("/threads")) {
      outbound.push(`mail-search:${url.searchParams.get("q")}`);
      return Response.json({ threads: [{ id: "meeting-thread", snippet: "Meeting time" }] });
    }
    if (url.pathname.endsWith("/threads/meeting-thread")) {
      outbound.push("mail-read:meeting-thread");
      inspectPending?.("Read Gmail thread");
      return Response.json({ id: "meeting-thread", messages: [{
        id: "meeting-message", threadId: "meeting-thread", internalDate: "1730000000000", payload: {
          mimeType: "text/plain", headers: [{ name: "From", value: draft.to }, { name: "Subject", value: draft.subject }],
          body: { data: Buffer.from("Could we meet Tuesday?").toString("base64url") },
        },
      }] });
    }
    if (url.pathname.endsWith("/messages/send")) {
      const raw = Buffer.from(JSON.parse(String(init?.body)).raw, "base64url").toString("utf8");
      expect(raw).toContain(`To: ${draft.to}\r\n`);
      expect(raw).toContain(`Subject: ${draft.subject}\r\n`);
      expect(Buffer.from(raw.split("\r\n\r\n")[1], "base64").toString("utf8")).toBe(draft.body);
      outbound.push("mail-send");
      inspectPending?.("Send ordinary email");
      return Response.json({ id: "sent-message", threadId: "sent-thread" });
    }
    throw new Error(`Unexpected fixture request: ${url.origin}${url.pathname}`);
  });
  try {
    await new Promise<void>(resolve => page.listen(0, "127.0.0.1", resolve));
    const address = page.address();
    if (!address || typeof address === "string") throw new Error("Expected fixture address.");
    vi.spyOn(dns, "lookup").mockImplementation(async hostname => {
      expect(hostname).toBe("catalogue.example.com");
      return [{ address: "93.184.216.34", family: 4 }];
    });
    vi.spyOn(https, "request").mockImplementation((destination, options, callback) => {
      expect(String(destination)).toBe(sourceUrl);
      expect(options.method).toBe("GET");
      inspectPending?.("Access public page");
      return localRequest(`http://127.0.0.1:${address.port}/products`, { method: "GET", headers: options.headers }, callback);
    });
    for (const id of ["chief-of-staff", "alpha"]) {
      const directory = await createConfiguredAgent({ id, name: id, instructions: "Complete authorized office work.", openRouterKey: "fixture" });
      setUnattended(directory, { dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 1_000_000 });
    }
    const run = async (agent: string, owner: string, next: Scenario, existingConversation?: string) => {
      scenario = next;
      childTools = [];
      parentResult = "";
      const conversationId = existingConversation ?? randomUUID(), id = randomUUID();
      if (!existingConversation) updateAgentConversation(agent, { id: conversationId });
      submitAgentMessage(agent, conversationId, { id, text: owner, workMode: "files" });
      const pending: { operation: string; activity: { label: string; status?: string }[] }[] = [];
      inspectPending = operation => {
        const running = agentConversation(agent, conversationId).messages.at(-1)!;
        const activeChildren = running.subagents.filter(child => child.status === "running");
        pending.push({ operation, activity: activeChildren.flatMap(child => child.activity) });
      };
      try { expect(await dispatchAgentMessage(agent)).toBe(true); }
      finally { inspectPending = undefined; }
      for (const { operation, activity } of pending) {
        expect(activity).toContainEqual(expect.objectContaining({ label: operation, status: "Outcome unconfirmed" }));
      }
      const message = agentConversation(agent, conversationId).messages.at(-1)!;
      expect(message.state).toBe("succeeded");
      const child = message.subagents[0]!;
      expect(child.status).toBe("succeeded");
      expect(parsed(parentResult)).toMatchObject({
        subagentId: message.subagents.at(-1)!.id, result: message.subagents.at(-1)!.result,
      });
      const work = workspaceAgentWork(agent, { kind: "job", id: message.jobId });
      return { child, work, message, conversationId };
    };
    const forbidden = (results: string[]) => results.length ? [] : [
      tool("web_search", { query }), tool("gmail_search", { query: "meeting" }),
      tool("spawn_subagent", { title: "Nested", task: "Review", fileAccess: "none" }),
    ];
    const disconnected = { task: "Check meeting mail and catalogue.", access: { researchAccess: "public", mailAccess: "draft" }, calls: forbidden };
    saveResearchAllowance(true, 1);
    const absent = await run("alpha", disconnected.task, disconnected);
    expect(childTools).toEqual([]);
    expect(absent.child.messages.filter(item => item.role === "tool").map(item => item.tool)).toEqual(Array(3).fill("Unavailable tool"));
    expect(absent.work.research).toEqual([]);
    expect(absent.work.mail).toEqual([]);
    expect(outbound).toEqual([]);

    privateWrite("sales-search.json", JSON.stringify({ key: secret, market: "Australia", enabled: false }));
    privateWrite("sales-mail-session.json", JSON.stringify({
      clientId: "fixture", clientSecret: secret, accessToken: secret, refreshToken: secret,
      email: mailbox, expiresAt: Date.now() + 3600_000, check: { state: "connected", at: Date.now() },
    }));
    saveResearchAllowance(false, 1);
    const denied = await run("alpha", "Check public stationery.", {
      task: "Check public stationery.", access: { researchAccess: "public" }, calls: forbidden,
    });
    expect(childTools).toEqual([]);
    expect(denied.work.research).toEqual([]);
    expect(outbound).toEqual([]);
    saveResearchAllowance(true, 1);
    const defaultRun = await run("alpha", "Check a supplied note.", { task: "Check a note.", access: {}, calls: forbidden });
    expect(childTools).toEqual([]);
    expect(defaultRun.work.research).toEqual([]);
    expect(defaultRun.work.mail).toEqual([]);
    const research = await run("chief-of-staff", "Check the public catalogue.", {
      task: "Check the public catalogue.", access: { researchAccess: "public" },
      calls: results => !results.length ? [tool("web_search", { query })]
        : results.length === 1 && !childTools.includes("web_search") ? []
        : results.length === 1 ? [tool("web_read", { sourceId: parsed(results[0]).discovered[0].sourceId })]
        : results.length === 2 ? [tool("cite_source", { sourceId: parsed(results[1]).sourceId, readId: parsed(results[1]).readId, reference: "Catalogue lists twelve boxes." })] : [],
    });
    expect(childTools).toEqual(researchTools);
    expect(research.child.selection).toMatchObject({ taskAccess: {
      requested: { fileAccess: "none", researchAccess: "public", mailAccess: "none" }, grantedTools: researchTools,
    } });
    expect(research.child.messages.filter(item => item.role === "tool").map(item => item.tool)).toEqual(["web_search", "web_read", "cite_source"]);
    expect(research.child.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ tool: "web_read", content: expect.stringContaining("Catalogue lists twelve boxes.") }),
      expect.objectContaining({ tool: "cite_source", content: expect.stringContaining("[[source:") }),
    ]));
    expect(research.work.research).toMatchObject([{ query, status: "succeeded", jobId: research.child.jobId, agentId: "chief-of-staff", subagentId: research.child.id }]);
    expect(research.work.sourceEvidence.sources).toMatchObject([{ url: sourceUrl, attempts: [{ status: "read", subagentId: research.child.id }, { status: "cited", subagentId: research.child.id }] }]);
    const researchResults = research.child.messages.filter(item => item.role === "tool").map(item => parsed(item.content));
    expect(researchResults[0].searchId).toBe(research.work.research[0]!.id);
    expect(researchResults[1].readId).toBe(research.work.sourceEvidence.sources[0]!.attempts[0]!.id);
    expect(researchResults[2].referenceId).toBe(research.work.sourceEvidence.sources[0]!.attempts[1]!.id);
    expect(researchAllowance()).toMatchObject({ reservedToday: 1, available: 0 });
    expect(outbound).toEqual([`search:${query}`, "page:/products"]);
    const exhausted = await run("alpha", "Check the public catalogue.", {
      task: "Check the public catalogue.", access: { researchAccess: "public" },
      calls: results => results.length ? [] : [tool("web_search", { query }),
        tool("web_read", { sourceId: research.work.sourceEvidence.sources[0]!.sourceId })],
    });
    expect(exhausted.work.research).toMatchObject([{ status: "blocked", detail: expect.stringContaining("allowance is exhausted") }]);
    expect(exhausted.work.sourceEvidence.unassociated).toMatchObject([{ status: "blocked" }]);
    expect(outbound).toHaveLength(2);
    saveResearchAllowance(true, 2);
    const batch = await run("alpha", "Research the public catalogue with two independent reviews.", {
      task: "Check the public catalogue.", access: { researchAccess: "public" }, parallel: true,
      calls: results => results.length ? [] : [tool("web_search", { query })],
    });
    expect(batch.message.subagents).toHaveLength(2);
    expect(batch.work.research.map(item => item.status).sort()).toEqual(["blocked", "succeeded"]);
    const searchIds = batch.message.subagents.map(child => {
      const result = parsed(child.messages.find(item => item.tool === "web_search")!.content);
      expect(batch.work.research.find(item => item.id === result.searchId)).toMatchObject({ status: result.status, subagentId: child.id });
      expect(child.activity.filter(event => event.label === "Searched public web")).toEqual([expect.objectContaining({
        status: result.status === "succeeded" ? "Completed" : "Blocked",
      })]);
      return result.searchId;
    });
    expect(new Set(searchIds).size).toBe(2);
    expect(researchAllowance()).toMatchObject({ reservedToday: 2, available: 0 });
    expect(outbound).toEqual([`search:${query}`, "page:/products", `search:${query}`]);
    saveResearchAllowance(true, 3);
    const revoked = await run("alpha", "Check the catalogue while access remains enabled.", {
      task: "Check the current catalogue.", access: { researchAccess: "public" },
      calls: results => {
        if (!results.length) return [tool("web_search", { query })];
        if (results.length !== 1) return [];
        saveResearchAllowance(false, 3);
        return [tool("web_read", { sourceId: parsed(results[0]).discovered[0].sourceId })];
      },
    });
    expect(revoked.work.sourceEvidence.sources[0]!.attempts).toEqual([]);
    expect(revoked.child.messages.at(-2)).toMatchObject({ tool: "web_read", content: expect.stringContaining("not authorized") });
    expect(outbound.filter(event => event.startsWith("page:"))).toHaveLength(1);

    const mailCalls = (results: string[]) => !results.length ? [
      tool("gmail_search", { query: "meeting" }), tool("gmail_read_thread", { threadId: "meeting-thread" }),
    ] : results.length === 2 ? [tool("gmail_prepare_draft", draft)]
      : results.length === 3 ? [tool("gmail_send", { draftId: parsed(results[2]).draftId })] : [];
    const draftOnly = await run("alpha", authorizedTask, {
      task: authorizedTask, access: { mailAccess: "draft" }, calls: mailCalls,
    });
    expect(childTools).toEqual(mailTools);
    expect(draftOnly.work.mail.map(event => event.operation).sort()).toEqual(mailTools);
    expect(draftOnly.child.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ tool: "gmail_read_thread", content: expect.stringContaining("Could we meet Tuesday?") }),
      expect.objectContaining({ tool: "Unavailable tool", content: expect.stringContaining("not authorized") }),
    ]));
    for (const item of draftOnly.child.messages.filter(item => item.role === "tool" && item.tool !== "Unavailable tool")) {
      expect(draftOnly.work.mail.find(event => event.id === parsed(item.content).operationId)).toMatchObject({
        operation: item.tool, subagentId: draftOnly.child.id,
      });
    }
    const originalDraftId = draftOnly.work.mail.find(event => event.operation === "gmail_prepare_draft")!.draft!.id;
    const unassignedDraft = await run("alpha", `Send the draft ${originalDraftId} to ${draft.to} confirming the meeting.`, {
      task: authorizedTask, access: { mailAccess: "send" },
      calls: results => results.length ? [] : [tool("gmail_send", { draftId: originalDraftId })],
    }, draftOnly.conversationId);
    expect(unassignedDraft.work.mail.find(event => event.operation === "gmail_send")).toMatchObject({
      status: "blocked", detail: expect.stringContaining("not prepared by this helper or explicitly assigned"),
    });
    const blockedOwner = await run("alpha", "Draft a meeting confirmation only.", {
      task: authorizedTask, access: { mailAccess: "send" }, calls: mailCalls,
    });
    expect(childTools).toEqual([...mailTools, "gmail_send"].sort());
    expect(blockedOwner.work.mail.find(event => event.operation === "gmail_send")).toMatchObject({ status: "blocked" });
    const blockedTask = await run("alpha", authorizedTask, {
      task: "Draft a meeting confirmation only.", access: { mailAccess: "send" }, calls: mailCalls,
    });
    expect(blockedTask.work.mail.find(event => event.operation === "gmail_send")).toMatchObject({ status: "blocked" });
    expect(outbound).not.toContain("mail-send");
    const sent = await run("alpha", authorizedTask, {
      task: authorizedTask, access: { mailAccess: "send" }, calls: mailCalls,
    });
    expect(sent.work.mail.find(event => event.operation === "gmail_send")).toMatchObject({
      status: "succeeded", agentId: "alpha", jobId: sent.child.jobId, subagentId: sent.child.id, references: expect.arrayContaining(["sent-message"]),
    });
    expect(sent.child.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ tool: "gmail_send", content: expect.stringContaining("sent-message") }),
    ]));
    expect(parsed(sent.child.messages.find(item => item.tool === "gmail_send")!.content).operationId)
      .toBe(sent.work.mail.find(event => event.operation === "gmail_send")!.id);
    expect(outbound.filter(event => event === "mail-send")).toHaveLength(1);
    expect(agentConversation("alpha", sent.conversationId).messages[0]!.subagents[0]).toEqual(sent.child);
    expect(workspaceAgentWork("alpha", { kind: "conversation", id: research.conversationId }).research).toEqual([]);
    expect(JSON.stringify({ research, sent, modelRequests })).not.toContain(secret);

    dashboard = createDashboardServer();
    await new Promise<void>(resolve => dashboard!.listen(0, "127.0.0.1", resolve));
    const dashboardAddress = dashboard.address();
    if (!dashboardAddress || typeof dashboardAddress === "string") throw new Error("Expected dashboard address.");
    const origin = `http://127.0.0.1:${dashboardAddress.port}`;
    browser = await (process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium).launch({ headless: true });
    const view = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 1268, height: 789 } });
    await view.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await view.goto(`${origin}/chief?chat=${research.conversationId}`);
    const card = view.locator(".ws-subagent-card");
    await card.locator("summary").click();
    await card.getByText("Tool · web_read", { exact: true }).waitFor();
    await card.getByText(/Catalogue lists twelve boxes\./).first().waitFor();
    await card.getByText("Tool · cite_source", { exact: true }).waitFor();
    await card.getByText(/Reference source · Catalogue · .*Explicit reference/).waitFor();
    await view.goto(`${origin}/agents?bot=alpha&chat=${sent.conversationId}`);
    await card.locator("summary").click();
    await card.getByText("Tool · gmail_send", { exact: true }).waitFor();
    await card.getByText(/"providerId":"sent-message"/).waitFor();
    await card.getByText(/Send ordinary email · .*Completed/).waitFor();
    await view.reload();
    await card.getByText("Tool · gmail_send", { exact: true }).waitFor();
  } finally {
    await browser?.close();
    if (dashboard) await new Promise<void>(resolve => { dashboard!.close(() => resolve()); dashboard!.closeAllConnections(); });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await new Promise<void>(resolve => { page.close(() => resolve()); page.closeAllConnections(); });
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);
