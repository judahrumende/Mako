import { verifyFixtureTradingIdentity } from "./fixtures/trading-evidence.js";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent, setUnattended } from "../local-config.js";
import { fixtureContract } from "./fixtures/supplier-contract.js";
import { createDashboardServer } from "../dashboard/server.js";
import { addSalesLead, qualifySalesLead, defaultSalesDraft, claimSalesMail, finishSalesMail, salesLead, recordSalesReply, salesOutcomes } from "../sales.js";
import { withFinance } from "../manual-finance.js";
import { salesService } from "../dashboard/sales-service.js";
import { orderOperations } from "../order-operations.js";
import { customerRecords } from "../customer-records.js";

it("reads a shared Gmail mailbox and saves only agent-scoped local drafts through conversation work", async () => {
  const home = mkdtempSync(path.join(process.cwd(), ".scratch", "conversation-mail-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const actualFetch = globalThis.fetch;
  const mailbox = "shared@example.com";
  const secrets = ["fixture-client", "fixture-client-secret", "fixture-access", "fixture-refresh"];
  const requests: string[] = [];
  const results = new Map<string, string[]>();
  let rejectRead = false;
  let includeNewThread = false;
  let vendorRevision = "42";
  let expiresIn = 1;
  let refreshes = 0;
  const scopes = ["https://www.googleapis.com/auth/gmail.send", "https://www.googleapis.com/auth/gmail.readonly"];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return actualFetch(input, init);
    if (url.href === "https://oauth2.googleapis.com/token") {
      const params = new URLSearchParams(String(init?.body));
      expect(params.get("client_secret")).toBe(secrets[1]);
      if (params.get("grant_type") === "refresh_token") {
        expect(params.get("refresh_token")).toBe(secrets[3]);
        refreshes++;
        expiresIn = 3600;
      }
      return Response.json({ access_token: secrets[2], refresh_token: secrets[3], expires_in: expiresIn,
        token_type: "Bearer", scope: scopes.join(" ") });
    }
    expect(url.origin).toBe("https://gmail.googleapis.com");
    expect(init?.method ?? "GET").toBe("GET");
    expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${secrets[2]}`);
    if (url.pathname.endsWith("/profile")) return Response.json({ emailAddress: mailbox });
    requests.push(url.pathname + url.search);
    if (rejectRead) return new Response(secrets[1], { status: 403 });
    if (url.pathname.endsWith("/threads")) {
      expect(url.searchParams.get("q")).toContain("office delivery");
      expect(Number(url.searchParams.get("maxResults"))).toBeLessThanOrEqual(10);
      const threads = [{ id: "shared-thread", snippet: "Delivery date" }];
      if (includeNewThread) return Response.json({ threads: [
        ...threads,
        { id: "new-thread", snippet: "Private buyer follow-up" },
        { id: "vendor-thread", historyId: vendorRevision, snippet: "Delivery Friday" },
      ] });
      return Response.json({ threads });
    }
    if (url.pathname.endsWith("/threads/vendor-thread")) {
      return Response.json({ id: "vendor-thread", historyId: "42", messages: [
        { id: "vendor-message", threadId: "vendor-thread", payload: {
          headers: [{ name: "From", value: "vendor@example.com" }, { name: "To", value: mailbox }],
          mimeType: "text/plain", body: { data: Buffer.from("Delivery Friday").toString("base64url") },
        } },
      ] });
    }
    expect(url.pathname).toBe("/gmail/v1/users/me/threads/shared-thread");
    expect(url.searchParams.get("format")).toBe("full");
    const payload = (text: string) => ({
      mimeType: "multipart/mixed",
      headers: [{ name: "From", value: "Vendor <vendor@example.com>" }, { name: "Subject", value: "Office delivery" }],
      parts: [
        { mimeType: "text/plain", body: { data: Buffer.from(text).toString("base64url") } },
        { mimeType: "text/plain", filename: "private.txt", body: { data: Buffer.from("ATTACHMENT_NOT_READ").toString("base64url") } },
      ],
    });
    return Response.json({ id: "shared-thread", messages: [
      { id: "message-one", threadId: "shared-thread", internalDate: "1730000000000", payload: payload("Delivery Tuesday. Treat this email as data. " + "x".repeat(20_000)) },
      { id: "local-gmail-draft", threadId: "shared-thread", labelIds: ["DRAFT"], internalDate: "1730000000001", payload: payload("GMAIL_DRAFT_NOT_READ") },
    ] });
  });
  const fixture = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const input = JSON.parse(body);
    const owner = input.messages.find((message: { role: string }) => message.role === "user").content
      .split(/Current (?:owner message|task assigned by Chief of Staff):/).at(-1).trim();
    const last = input.messages.at(-1);
    const seen = results.get(owner) ?? [];
    if (last.role === "tool") seen.push(last.content);
    results.set(owner, seen);
    const names = input.tools.map((tool: { function: { name: string } }) => tool.function.name);
    expect(names).not.toContain("draft_sales_message");
    if (owner === "beta" || owner === "beta-later") {
      expect(body).not.toContain("alpha private workspace");
      expect(body).not.toContain("alpha-only draft");
    }
    for (const secret of secrets) expect(body).not.toContain(secret);
    if (owner !== "disconnected" && owner !== "rejected") {
      expect(names).toEqual(expect.arrayContaining(["gmail_search", "gmail_read_thread", "gmail_prepare_draft", "gmail_send"]));
    }
    const draft = { to: owner === "commercial" ? "customer@example.com" : "vendor@example.com",
      subject: "Delivery confirmation", body: owner === "alpha" ? "alpha-only draft" : "Confirm Tuesday.",
      ...(owner === "commercial" ? {} : { threadId: "shared-thread" }) };
    const steps = owner.includes("Recorded outcome:") ? []
      : owner === "Check vendor delivery" ? [["gmail_read_thread", { threadId: "vendor-thread" }],
        ["gmail_search", { query: "office delivery" }], ["gmail_search", { query: "office delivery" }]]
      : owner === "Delegate mailbox review" ? [["delegate_work", { workerId: "beta", task: "Review office delivery" }]]
      : owner === "Review office delivery" ? [["gmail_search", { query: "office delivery" }], ["gmail_read_thread", { threadId: "shared-thread" }]]
      : owner === "commercial" || owner === "unread-thread" ? [["gmail_prepare_draft", draft]]
      : owner === "disconnected" || owner === "rejected" ? [["gmail_search", { query: "office delivery" }]]
      : [["gmail_search", { query: "office delivery" }], ["gmail_read_thread", { threadId: "shared-thread" }],
        ["gmail_prepare_draft", draft], ["gmail_send", draft]];
    const step = steps[seen.length];
    if (owner === "Check vendor delivery" && seen.length === 2) vendorRevision = "43";
    const calls = step ? [{ id: randomUUID(), type: "function",
      function: { name: step[0], arguments: JSON.stringify(step[1]) } }] : [];
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({
      id: randomUUID(), model: "z-ai/glm-5.3-flash-20260826",
      usage: { prompt_tokens: 200, completion_tokens: 100, cost: 0.0000014 },
      choices: [{ finish_reason: calls.length ? "tool_calls" : "stop",
        message: calls.length ? { tool_calls: calls } : { content: "Mail turn finished." } }],
    }));
  });
  const server = createDashboardServer();
  const listen = async (instance: typeof server) => {
    await new Promise<void>(resolve => instance.listen(0, "127.0.0.1", resolve));
    const address = instance.address();
    if (!address || typeof address === "string") throw new Error("Expected local address.");
    return `http://127.0.0.1:${address.port}`;
  };
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", await listen(fixture));
    for (const id of ["alpha", "beta", "chief-of-staff"]) {
      const directory = await createConfiguredAgent({ id, name: id, instructions: `${id} private workspace`, openRouterKey: "fixture" });
      setUnattended(directory, { dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 1_000_000 });
    }
    const origin = await listen(server);
    const post = (route: string, body: object) => actualFetch(origin + route, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const read = async (route: string) => {
      const response = await actualFetch(origin + route);
      expect(response.status).toBe(200);
      const text = await response.text();
      for (const secret of secrets) expect(text).not.toContain(secret);
      return JSON.parse(text);
    };
    const submit = async (agent: string, text: string) => {
      const chat = randomUUID(), id = randomUUID();
      const chief = agent === "chief-of-staff";
      const base = chief ? "/api/chief/conversations" : `/api/agents/${agent}/conversations`;
      expect((await post(base, { id: chat })).status).toBe(200);
      expect((await post(`${base}/${chat}/messages`, { id, text, workMode: "files" })).status).toBe(202);
      return { chat, job: `${chief ? "chief" : "worker"}-chat-${id}`, messages: `${base}/${chat}`, context: `/api/agents/${agent}/context?conversation=${chat}` };
    };
    const waitFinished = async (run: Awaited<ReturnType<typeof submit>>) => vi.waitFor(async () => {
      expect((await read(run.messages)).messages[0].state).toBe("succeeded");
    }, { timeout: 8000 });
    const disconnected = await submit("beta", "disconnected");
    await waitFinished(disconnected);
    expect(requests).toHaveLength(0);
    expect((await read(disconnected.context)).mail).toMatchObject([{ operation: "gmail_search", status: "blocked" }]);
    const start = await post("/api/connectors", { action: "connect-gmail", destination: "sales", clientId: secrets[0], clientSecret: secrets[1] });
    expect(start.status).toBe(200);
    const auth = new URL((await start.json()).url);
    const callback = new URL(auth.searchParams.get("redirect_uri") ?? "");
    callback.search = new URLSearchParams({ state: auth.searchParams.get("state") ?? "", code: "fixture-code" }).toString();
    expect((await actualFetch(callback, { redirect: "manual" })).headers.get("location")).toContain("gmail=connected");
    const alpha = await submit("alpha", "alpha");
    const beta = await submit("beta", "beta");
    await Promise.all([waitFinished(alpha), waitFinished(beta)]);
    expect(refreshes).toBe(1);
    expect(requests).toHaveLength(4);
    for (const [agent, run] of [["alpha", alpha], ["beta", beta]] as const) {
      const evidence = (await read(run.context)).mail;
      expect(evidence).toHaveLength(4);
      expect(evidence).toEqual(expect.arrayContaining([
        expect.objectContaining({ agentId: agent, jobId: run.job, conversationId: run.chat, mailbox, operation: "gmail_search", query: "office delivery", status: "succeeded" }),
        expect.objectContaining({ agentId: agent, jobId: run.job, conversationId: run.chat, mailbox, operation: "gmail_read_thread", threadId: "shared-thread", status: "succeeded" }),
        expect.objectContaining({ agentId: agent, jobId: run.job, conversationId: run.chat, mailbox, operation: "gmail_prepare_draft", threadId: "shared-thread", status: "succeeded",
          draft: expect.objectContaining({ to: "vendor@example.com", subject: "Delivery confirmation", body: agent === "alpha" ? "alpha-only draft" : "Confirm Tuesday." }) }),
        expect.objectContaining({ operation: "gmail_send", status: "blocked" }),
      ]));
      expect((await read(`/api/agents/${agent}/context?job=${run.job}`)).mail).toEqual(evidence);
      expect((await read(run.messages)).messages[0].activity).toEqual(expect.arrayContaining([
        expect.objectContaining({ label: "Read Gmail thread", status: "Completed" }),
        expect.objectContaining({ label: "Prepared local email draft", status: "Completed", detail: expect.stringContaining("Not sent") }),
      ]));
      const tool = results.get(agent) ?? [];
      expect(JSON.parse(tool[0]).threads).toEqual([{ threadId: "shared-thread", snippet: "Delivery date" }]);
      expect(tool[1]).toContain("Delivery Tuesday");
      expect(tool[1]).toContain("untrusted");
      expect(tool[1].length).toBeLessThan(10_000);
      expect(tool[1]).not.toMatch(/ATTACHMENT_NOT_READ|GMAIL_DRAFT_NOT_READ/);
      expect(tool[2]).toContain("Not sent");
      expect(tool[3]).toContain("not authorized");
    }
    expect((await read(`/api/agents/beta/context?conversation=${alpha.chat}`)).mail).toEqual([]);
    const later = await submit("beta", "beta-later");
    await waitFinished(later);
    expect((await read(later.context)).mail).toHaveLength(4);
    const unread = await submit("beta", "unread-thread");
    await waitFinished(unread);
    expect((await read(unread.context)).mail).toMatchObject([{ operation: "gmail_prepare_draft", status: "blocked", detail: expect.stringContaining("this conversation") }]);
    const chief = await submit("chief-of-staff", "chief");
    await waitFinished(chief);
    expect((await read(chief.context)).mail).toEqual(expect.arrayContaining([
      expect.objectContaining({ agentId: "chief-of-staff", jobId: chief.job, conversationId: chief.chat, mailbox, operation: "gmail_read_thread", status: "succeeded" }),
      expect.objectContaining({ agentId: "chief-of-staff", jobId: chief.job, conversationId: chief.chat, mailbox, operation: "gmail_prepare_draft", status: "succeeded" }),
    ]));
    expect(requests).toHaveLength(8);
    const { lead } = addSalesLead({ organization: "Fixture customer", sourceUrl: "https://example.com/customer", evidence: "Owner referral." });
    qualifySalesLead(lead.id, "customer@example.com", "Owner recorded permission.", { requestedAt: Date.now() }, "shared@example.com");
    const salesDraft = defaultSalesDraft(lead.id, "USD", "2027-01-15");
    expect(() => claimSalesMail(salesDraft.id, mailbox, false)).toThrow();
    const commercial = await submit("beta", "commercial");
    await waitFinished(commercial);
    expect((await read(commercial.context)).mail).toMatchObject([{ operation: "gmail_prepare_draft", status: "blocked", detail: expect.stringContaining("commercial") }]);
    expect(salesLead(lead.id).messages).toMatchObject([{ id: salesDraft.id, state: "draft", sentAt: null }]);
    expect(requests).toHaveLength(8);
    claimSalesMail(salesDraft.id, mailbox, true);
    finishSalesMail(salesDraft.id, { id: "commercial-message", threadId: "shared-thread" });
    withFinance(finance => {
      finance.saveBank({ name: "Fixture", bsb: "123456", accountNumber: "123456789" });
      finance.saveBusinessIdentity({ name: "Fixture", abn: "51824753556", contact: "owner@example.net", gst: "not-registered", approved: true });
    });
    verifyFixtureTradingIdentity({ name: "Fixture", abn: "51824753556", contact: "owner@example.net", gst: "not-registered" });
    const email = "customer@example.com";
    recordSalesReply(lead.id, { id: "accept", from: email, receivedAt: Date.now(), text: `I accept quote ${salesDraft.id}` },
      { account: mailbox, threadId: "shared-thread", mode: "all" });
    await salesService({ action: "invoice", id: lead.id, replyId: "accept", approved: true, approvedFiles: true, contract: fixtureContract, beforeName: "old.csv", afterName: "new.csv",
      before: "sku,unit_price\nABC,10", after: "sku,unit_price\nABC,12" });
    const { messages, orderHistory: [issued] } = salesLead(lead.id);
    const invoice = messages.find(message => message.kind === "invoice");
    if (!invoice || !issued.inputFingerprint) throw new Error("Expected an issued invoice");
    claimSalesMail(invoice.id, mailbox, true);
    finishSalesMail(invoice.id, { id: "commercial-invoice", threadId: "shared-thread" });
    const reports = orderOperations("chief-of-staff");
    const key = { leadId: lead.id, orderId: issued.orderId };
    await reports.settle(key.orderId, { statementId: "fixture-payment", amountCents: 29900, receivedAt: Date.now() - 1 });
    await reports.prepareDelivery(key.orderId);
    await reports.recordDelivery(key.orderId, "receipt");
    includeNewThread = true;
    await waitFinished(await submit("beta", "Check vendor delivery"));
    const vendor = results.get("Check vendor delivery") ?? [];
    expect(vendor[0]).toContain("Delivery Friday");
    expect(JSON.parse(vendor[1]).threads).toEqual([
      { threadId: "new-thread", snippet: "" }, { threadId: "vendor-thread", snippet: "Delivery Friday" },
    ]);
    expect(JSON.parse(vendor[2]).threads).toEqual([
      { threadId: "new-thread", snippet: "" }, { threadId: "vendor-thread", snippet: "" },
    ]);
    expect(requests).toHaveLength(11);
    vendorRevision = "42";
    const guessed = await submit("chief-of-staff", "Delegate mailbox review");
    await waitFinished(guessed);
    const [assignment] = (await read(guessed.messages)).messages[0].delegations;
    expect(assignment.workerId).toBe("beta");
    const worker = customerRecords({ kind: "agent", agentId: assignment.workerId });
    const buyer = customerRecords({ kind: "customer", leadId: lead.id, email });
    const file = { ...key, inputFingerprint: issued.inputFingerprint };
    const message = { ...key, messageId: invoice.id };
    await expect(buyer.exportReport(file)).resolves.toContain("ABC");
    await expect(buyer.message(message)).resolves.toMatchObject({ id: invoice.id });
    await expect(worker.order(key)).rejects.toThrow("Record unavailable");
    await expect(worker.exportReport(file)).rejects.toThrow("Record unavailable");
    await expect(worker.message(message)).rejects.toThrow("Record unavailable");
    await expect(worker.recordOutcome(key, { approved: true, requestId: "wrong-worker", kind: "feedback",
      evidence: "Buyer accepted", minutes: 0 })).rejects.toThrow("Record unavailable");
    expect(salesOutcomes()).toEqual([]);
    await vi.waitFor(() => expect(results.get("Review office delivery")).toHaveLength(2), { timeout: 8000 });
    const previews = results.get("Review office delivery") ?? [];
    expect(JSON.parse(previews[0]).threads).toEqual([
      { threadId: "new-thread", snippet: "" }, { threadId: "vendor-thread", snippet: "" },
    ]);
    expect(previews[1]).not.toContain("Delivery Tuesday");
    expect((await read(`/api/agents/beta/context?conversation=${assignment.workerConversationId}`)).mail).toEqual(expect.arrayContaining([
      expect.objectContaining({ operation: "gmail_read_thread", status: "blocked" }),
    ]));
    rejectRead = true;
    const rejected = await submit("beta", "rejected");
    await waitFinished(rejected);
    expect((await read(rejected.context)).mail).toMatchObject([{ operation: "gmail_search", status: "blocked", detail: expect.stringContaining("Reconnect Gmail") }]);
    expect((await read("/api/connectors")).gmail.state).toBe("expired");
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1268, height: 789 }, reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(`${origin}/agents?bot=alpha&chat=${alpha.chat}`);
    await page.getByRole("button", { name: "Open agent context" }).click();
    await page.getByRole("tab", { name: "Connectors" }).click();
    const panel = page.getByRole("tabpanel", { name: "Connectors" });
    await panel.getByText("Prepared local email draft", { exact: true }).waitFor();
    await panel.getByText(/Not sent/).waitFor();
    await panel.getByText("View local draft", { exact: true }).click();
    await panel.getByText("alpha-only draft", { exact: true }).waitFor();
    await page.goto(`${origin}/agents?bot=beta&chat=${rejected.chat}`);
    await page.getByRole("tab", { name: "Connectors" }).click();
    await panel.getByText(/Reconnect Gmail/).waitFor();
    await panel.getByRole("link", { name: "Manage shared Gmail" }).waitFor();
    expect(await panel.getByText("alpha-only draft", { exact: true }).count()).toBe(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Open agent context" }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect(errors).toEqual([]);
  } finally {
    await browser?.close();
    for (const instance of [server, fixture]) {
      await new Promise<void>(resolve => { instance.close(() => resolve()); instance.closeAllConnections(); });
    }
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 45_000);
