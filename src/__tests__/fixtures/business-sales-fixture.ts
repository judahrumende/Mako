import {privateWrite} from "../../inference/chatgpt-session.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { expect,vi } from "vitest";
import { createDashboardServer } from "../../dashboard/server.js";
import { createConfiguredAgent } from "../../local-config.js";
import { withFinance } from "../../manual-finance.js";

const schemas = {
  TAVILY_SEARCH: { query: "string", max_results: "integer", search_depth: "string", include_answer: "boolean", include_raw_content: "boolean", include_images: "boolean" },
  AGENT_MAIL_CREATE_INBOX: { months: "integer", client_id: "string", display_name: "string", username: "string" },
  AGENT_MAIL_EXTEND_INBOX: { inbox_id: "string", months: "integer" },
  AGENT_MAIL_LIST_POD_INBOXES: { limit: "integer", page_token: "string" },
  AGENT_MAIL_LIST_MESSAGES: { inbox_id: "string", limit: "integer", page_token: "string", labels: "array", ascending: "boolean", after: "string", before: "string" },
  AGENT_MAIL_GET_THREAD: { inbox_id: "string", thread_id: "string", limit: "integer" },
  AGENT_MAIL_GET_MESSAGE: { inbox_id: "string", message_id: "string" },
  AGENT_MAIL_SEND_MESSAGE: { inbox_id: "string", to: "array", subject: "string", text: "string", attachments: "array", headers: "object", labels: "array" },
  AGENT_MAIL_REPLY_TO_MESSAGE: { inbox_id: "string", message_id: "string", to: "string", text: "string", attachments: "array", headers: "object", labels: "array", reply_all: "boolean" },
};
const required: Record<string, string[]> = {
  TAVILY_SEARCH: ["query"], AGENT_MAIL_EXTEND_INBOX: ["inbox_id", "months"],
  AGENT_MAIL_LIST_MESSAGES: ["inbox_id"], AGENT_MAIL_GET_THREAD: ["inbox_id", "thread_id"],
  AGENT_MAIL_GET_MESSAGE: ["inbox_id", "message_id"], AGENT_MAIL_SEND_MESSAGE: ["inbox_id"],
  AGENT_MAIL_REPLY_TO_MESSAGE: ["inbox_id", "message_id"],
};

export async function createBusinessSalesFixture(options:{commercial?:boolean}={}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-business-mcp-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const server = createDashboardServer();
  const actualFetch = globalThis.fetch;
  const key = "fixture-project-secret";
  const replacementKey = "fixture-replacement-secret";
  let replacementCharge: string | null = null;
  let connections = 0;
  let searches = 0;
  let inboxes = 0;
  let sends = 0;
  let email = "";
  let signedId = "";
  let inboxExpiry = 0;
  let received = false;
  let uncertain = false;
  let accepted = false;
  let firstAt = "";
  let acceptanceAt = "";
  let proposalOutput = "Review complete.";
  let providerCalls = 0;
  const messages: Record<string, unknown>[] = [];
  const customer = "buyer@example.net";
  const inbound = () => ({
    message_id: "<inquiry@example.net>", thread_id: "first-thread", labels: ["received"],
    from: customer, to: [email], subject: "Request a supplier audit",
    extracted_text: "Please send us information about the AUD $299 audit.", timestamp: firstAt,
  });
  const acceptance = () => ({ ...inbound(), message_id: "<acceptance@example.net>",
    extracted_text: "We accept the AUD $299 audit and the scope.", timestamp: acceptanceAt });
  const repeatReplies: ReturnType<typeof acceptance>[] = [];
  const receivedMessages = () => received ? [inbound(), ...(accepted ? [acceptance()] : []), ...repeatReplies] : [];
  const tools = Object.entries(schemas).map(([name, fields]) => ({
    name, inputSchema: { type: "object", properties: Object.fromEntries(Object.entries(fields).map(([field, type]) =>
      [field, type === "array" ? { type, items: { type: "string" } } : { type }])), required: required[name] ?? [] },
  }));
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return actualFetch(input, init);
    if(options.commercial && url.origin==="https://api.openai.com" && url.pathname==="/v1/models/gpt-6-luna")
      return Response.json({id:"gpt-6-luna"});
    if(options.commercial && url.href==="https://api.openai.com/v1/responses/input_tokens")
      return Response.json({input_tokens:40});
    if(options.commercial && url.href==="https://api.openai.com/v1/responses") {
      const response={id:`fixture-response-${++providerCalls}`,model:"gpt-6-luna",
        usage:{input_tokens:40,output_tokens:5},
        output:[{type:"message",content:[{type:"output_text",text:proposalOutput}]}]};
      return new Response(`data: ${JSON.stringify({type:"response.completed",response})}\n\n`,
        {headers:{"content-type":"text/event-stream"}});
    }
    expect(url.origin).toBe("https://backend.composio.dev");
    expect([key, replacementKey]).toContain(new Headers(init?.headers).get("x-api-key"));
    if (url.pathname === "/api/v3.1/tool_router/session") {
      connections++;
      const request = JSON.parse(String(init?.body));
      expect(request.toolkits.enable).toEqual(["tavily", "agent_mail"]);
      expect(request.workbench.enable).toBe(false);
      return Response.json({ mcp: { url: "https://backend.composio.dev/mcp/fixture" } });
    }
    expect(url.pathname).toBe("/mcp/fixture");
    if (init?.method === "GET" || init?.method === "DELETE") return new Response(null, { status: 405 });
    const request = JSON.parse(String(init?.body));
    const response = (result: unknown) => Response.json({ jsonrpc: "2.0", id: request.id, result });
    if (request.method === "initialize") return response({
      protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" },
    });
    if (request.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (request.method === "tools/list") return response({ tools });
    expect(request.method).toBe("tools/call");
    const { name, arguments: args } = request.params;
    const result = (data: unknown, charge: string | null = "0") => response({ content: [{ type: "text", text: JSON.stringify({
      successful: true, data: JSON.stringify(data), ...(charge === null ? {} : { instant_charge: { amount: charge, currency: "USD" } }),
    }) }] });
    if (name === "TAVILY_SEARCH") {
      searches++;
      expect(args.max_results).toBe(8);
      return result({ results: [
        { title: "Example distributor", url: "https://example.org/business", content: "Public business evidence." },
        { title: "Another source", url: "https://example.net/source" },
        { title: "Duplicate result", url: "https://example.net/source" },
      ] }, "0.008");
    }
    if (name === "AGENT_MAIL_CREATE_INBOX") {
      inboxes++;
      expect(args.months).toBe(1);
      email = `${args.username}@composio.agentmail.to`;
      signedId = `${email}.fixture-signature`;
      inboxExpiry = Date.now() + 30 * 86400000;
      return result({ inbox_id: signedId, email, ...(options.commercial?{deactivate_at:new Date(inboxExpiry).toISOString()}: {}) }, "2");
    }
    if (name === "AGENT_MAIL_LIST_POD_INBOXES") {
      expect(args.limit).toBe(100);
      return result({ inboxes: [{ inbox_id: signedId, email, deactivate_at: new Date(inboxExpiry).toISOString() }] }, replacementCharge);
    }
    expect(args.inbox_id).toBe(signedId);
    if (name === "AGENT_MAIL_EXTEND_INBOX") {
      expect(args.months).toBe(1);
      inboxExpiry += 30 * 86400000;
      return result({ inbox_id: signedId, email, ...(options.commercial?{deactivate_at:new Date(inboxExpiry).toISOString()}: {}) }, "2");
    }
    if (name === "AGENT_MAIL_LIST_MESSAGES") {
      if (args.labels.includes("sent")) return result({ messages: messages.filter(message => (message.labels as string[]).includes(args.labels[1])) });
      return result({ messages: receivedMessages().slice(-args.limit) });
    }
    if (name === "AGENT_MAIL_GET_THREAD") return result({ messages: receivedMessages().slice(-args.limit) });
    if (name === "AGENT_MAIL_GET_MESSAGE") return result(args.message_id === inbound().message_id
      ? inbound() : args.message_id === acceptance().message_id ? acceptance() : [...repeatReplies, ...messages].find(item => item.message_id === args.message_id));
    if (name === "AGENT_MAIL_REPLY_TO_MESSAGE" || name === "AGENT_MAIL_SEND_MESSAGE") {
      sends++;
      if(!options.commercial)expect(args.to).toEqual(name === "AGENT_MAIL_REPLY_TO_MESSAGE" ? customer : [customer]);
      expect(args.cc).toBeUndefined();
      expect(args.bcc).toBeUndefined();
      const message = {
        message_id: `<sent-${sends}@example.net>`, thread_id: "first-thread", labels: ["sent", ...args.labels],
        from: email, to: options.commercial ? (Array.isArray(args.to)?args.to:[args.to]) : [customer], subject: args.subject ?? "Re: Request a supplier audit", text: args.text,
      };
      messages.push(message);
      if (uncertain) throw new Error("Fixture connection interrupted after send");
      return result(message, "0.002");
    }
    throw new Error(`Unexpected fixture tool ${name}`);
  });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    if(!options.commercial)await createConfiguredAgent({ id: "chief-of-staff", name: "Chief of Staff", instructions: "Review incoming enquiries.", openRouterKey: "fixture-model" });
    else {
      const now=Date.now();
      privateWrite("chatgpt-session.json",JSON.stringify({clientId:"fixture",subject:"fixture",email:"owner@example.invalid",
        accessToken:"fixture",refreshToken:"fixture",idToken:"fixture",model:"gpt-6-luna",scopes:["chatgpt.tokens.use.direct"],
        expiresAt:now+86400000,checkedAt:now,refreshedAt:now}));
    }
    withFinance(finance => finance.saveBank({ name: "Fixture Business", bsb: "123456", accountNumber: "123456789" }));
    withFinance(finance => finance.saveBusinessIdentity({ name: "Fixture Business", abn: "51824753556", contact: "fixture@example.net", gst: "not-registered", approved: true }));
    withFinance(finance => finance.saveBudget({ seedCents: 2000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 }));
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected local listener.");
    const origin = `http://127.0.0.1:${address.port}`;
    const post = (body: unknown) => actualFetch(`${origin}/api/sales`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const payment = (body: unknown) => actualFetch(`${origin}/api/payments/chief-of-staff`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const growth = (body?: unknown) => actualFetch(`${origin}/api/growth`, body === undefined ? undefined : {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const state = async () => (await actualFetch(`${origin}/api/sales`)).json();
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(5000);
    await page.route("**/*", route => route.request().url().startsWith(origin) ? route.continue() : route.abort());

    return {
      home, origin, page, browser, actualFetch, key, replacementKey, customer,
      post, payment, growth, state, inbound, acceptance, repeatReplies,
      get connections() { return connections; },
      get searches() { return searches; },
      get inboxes() { return inboxes; },
      get sends() { return sends; },
      get providerCalls() { return providerCalls; },
      set proposalOutput(value: string) { proposalOutput = value; },
      get email() { return email; },
      get signedId() { return signedId; },
      get inboxExpiry() { return inboxExpiry; },
      set replacementCharge(value: string | null) { replacementCharge = value; },
      set received(value: boolean) { received = value; },
      set uncertain(value: boolean) { uncertain = value; },
      set accepted(value: boolean) { accepted = value; },
      set firstAt(value: string) { firstAt = value; },
      set acceptanceAt(value: string) { acceptanceAt = value; },
      async close() {
        await browser?.close();
        await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        fs.rmSync(home, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await browser?.close();
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
    throw error;
  }
}
export type BusinessSalesFixture = Awaited<ReturnType<typeof createBusinessSalesFixture>>;
