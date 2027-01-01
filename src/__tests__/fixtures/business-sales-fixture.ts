import {privateWrite} from "../../inference/chatgpt-session.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {createServer} from "node:http";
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
  // The commercial journey advances the real scheduler explicitly. Hold its
  // interval clock so background ticks cannot race owner reconciliation.
  if(options.commercial)vi.useFakeTimers({toFake:["setInterval","clearInterval"]});
  function dashboard(){
    let complete!:(errors:unknown[])=>void;
    const startup=new Promise<void>((resolve,reject)=>complete=errors=>
      errors.length?reject(Error("Dashboard startup review failed: "+errors.map(String).join(", "))):resolve());
    const server=createDashboardServer(options.commercial?{onStartupReviewComplete:complete}:undefined);
    return {server,startup};
  }
  const instance=dashboard(),server=instance.server;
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
  const checkoutStates=new Map<string,{settled:boolean;expired:boolean;refundCents:number;paidAt:number}>();
  const checkoutSessions=new Map<string,Record<string,unknown>>();
  const providerInputs:string[]=[];
  const externalInbound:Record<string,unknown>[]=[];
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
    if(options.commercial && url.origin==="https://api.stripe.com"){
      const reply=(value:unknown)=>Response.json(value);
      if(url.pathname==="/v1/account")return reply({object:"account",id:"acct_fixture",charges_enabled:true});
      if(url.pathname==="/v1/checkout/sessions" && init?.method==="POST"){
        const data=new URLSearchParams(String(init.body)),n=checkoutSessions.size+1;
        const session={object:"checkout.session",id:"cs_live_fixture"+n,livemode:true,mode:"payment",
          client_reference_id:data.get("client_reference_id"),customer_email:data.get("customer_email"),
          amount_total:Number(data.get("line_items[0][price_data][unit_amount]")),currency:data.get("line_items[0][price_data][currency]"),
          metadata:{reference:data.get("metadata[reference]"),binding:data.get("metadata[binding]")},
          url:"https://checkout.stripe.com/c/pay/fixture",cancel_url:data.get("cancel_url"),status:"open",payment_status:"unpaid",payment_intent:null};
        checkoutSessions.set(String(n),session);return reply(session);
      }
      const n=/([0-9]+)$/.exec(url.pathname)?.[1],session=n?checkoutSessions.get(n):undefined;
      if(!n || !session)throw Error("Unknown isolated checkout");
      const reference=(session.metadata as {reference:string}).reference;
      const {settled,expired,refundCents,paidAt}=checkoutStates.get(reference)??{settled:false,expired:false,refundCents:0,paidAt:0};
      if(url.pathname.endsWith("/expire")&&init.method==="POST"){
        checkoutStates.set(reference,{settled:false,expired:true,refundCents:0,paidAt:0});
        return reply({...session,status:"expired",payment_status:"unpaid",payment_intent:null});
      }
      if(url.pathname.startsWith("/v1/checkout/sessions/"))return reply({...session,status:settled?"complete":expired?"expired":"open",
        payment_status:settled?"paid":"unpaid",payment_intent:settled?"pi_fixture"+n:null});
      if(url.pathname.startsWith("/v1/payment_intents/"))return reply({object:"payment_intent",id:"pi_fixture"+n,livemode:true,
        amount:session.amount_total,amount_received:session.amount_total,currency:"usd",metadata:session.metadata,
        status:"succeeded",latest_charge:"ch_fixture"+n});
      if(url.pathname.startsWith("/v1/charges/"))return reply({object:"charge",id:"ch_fixture"+n,payment_intent:"pi_fixture"+n,
        livemode:true,amount:session.amount_total,amount_captured:session.amount_total,currency:"usd",created:Math.floor(paidAt/1000),
        disputed:false,refunded:refundCents===session.amount_total,amount_refunded:refundCents,captured:true,paid:true,status:"succeeded",balance_transaction:"txn_fixture"+n});
      if(url.pathname.startsWith("/v1/balance_transactions/"))return reply({object:"balance_transaction",id:"txn_fixture"+n,
        source:"ch_fixture"+n,amount:session.amount_total,currency:"usd",status:"available",fee:100});
      throw Error("Unexpected isolated checkout request");
    }
    if(options.commercial && url.origin==="https://api.openai.com" && url.pathname==="/v1/models/gpt-6-luna")
      return Response.json({id:"gpt-6-luna"});
    if(options.commercial && url.href==="https://api.openai.com/v1/responses/input_tokens")
      return Response.json({input_tokens:40});
    if(options.commercial && url.href==="https://api.openai.com/v1/responses") {
      providerInputs.push(String(init?.body));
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
      return result({ messages: [...receivedMessages(),...externalInbound].slice(-args.limit) });
    }
    if (name === "AGENT_MAIL_GET_THREAD") return result({ messages: [...receivedMessages(),...externalInbound,...messages]
      .filter(m=>!options.commercial || m.thread_id===args.thread_id).slice(-args.limit) });
    if (name === "AGENT_MAIL_GET_MESSAGE") return result(args.message_id === inbound().message_id
      ? inbound() : args.message_id === acceptance().message_id ? acceptance() : [...repeatReplies, ...messages,...externalInbound].find(item => item.message_id === args.message_id));
    if (name === "AGENT_MAIL_REPLY_TO_MESSAGE" || name === "AGENT_MAIL_SEND_MESSAGE") {
      sends++;
      if(!options.commercial)expect(args.to).toEqual(name === "AGENT_MAIL_REPLY_TO_MESSAGE" ? customer : [customer]);
      expect(args.cc).toBeUndefined();
      expect(args.bcc).toBeUndefined();
      const message = {
        message_id: `<sent-${sends}@example.net>`, thread_id: options.commercial
          ? args.message_id ? ([...messages,...externalInbound].find(m=>m.message_id===args.message_id)?.thread_id ??
            (String(args.message_id).startsWith("scoped-")?"thread-scoped"+String(args.message_id).split("-").at(-1)+"@example.invalid":"first-thread"))
            : String(args.subject).startsWith("[") ? "thread-"+(Array.isArray(args.to)?args.to[0]:args.to) : "first-thread"
          : "first-thread", labels: ["sent", ...args.labels],
        from: email, to: options.commercial ? (Array.isArray(args.to)?args.to:[args.to]) : [customer], subject: args.subject ?? "Re: Request a supplier audit", text: args.text,
      };
      messages.push(message);
      if (uncertain) throw new Error("Fixture connection interrupted after send");
      return result(message, "0.002");
    }
    throw new Error(`Unexpected fixture tool ${name}`);
  });
  // A restarted application uses this loopback bridge to reach the same
  // isolated provider state and effect counters as the original process.
  const bridge=options.commercial?createServer(async(req,res)=>{
    try{
      if(req.method!=="POST" || req.url!=="/provider")throw Error("Invalid bridge request");
      let body="";
      for await(const chunk of req){body+=String(chunk);if(body.length>1000000)throw Error("Request too large");}
      const input=JSON.parse(body) as {url:string;method?:string;headers?:Record<string,string>;body?:string};
      if(!["https://api.stripe.com","https://api.openai.com","https://backend.composio.dev"].includes(new URL(input.url).origin))
        throw Error("Provider not allowed");
      const response=await globalThis.fetch(input.url,{method:input.method,headers:input.headers,body:input.body});
      res.writeHead(200,{"content-type":"application/json"});
      res.end(JSON.stringify({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()}));
    }catch(error){res.writeHead(500);res.end(String(error));}
  }):undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    if(bridge)await new Promise<void>(r=>bridge.listen(0,"127.0.0.1",r));
    const bridgeAddress=bridge?.address();
    const bridgeOrigin=bridgeAddress && typeof bridgeAddress!=="string"?"http://127.0.0.1:"+bridgeAddress.port:undefined;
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
    if(options.commercial)await instance.startup;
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
      home, origin, page, browser, actualFetch, key, replacementKey, customer,bridgeOrigin,providerInputs,
      post, payment, growth, state, inbound, acceptance, repeatReplies,
      get connections() { return connections; },
      get searches() { return searches; },
      get inboxes() { return inboxes; },
      get sends() { return sends; },
      get providerCalls() { return providerCalls; },
      get checkouts() { return checkoutSessions.size; },
      setCheckoutState(reference:string,settled:boolean,refundCents=0){
        if(![...checkoutSessions.values()].some(s=>(s.metadata as {reference:string}).reference===reference))
          throw Error("Unknown checkout reference");
        checkoutStates.set(reference,{settled,expired:false,refundCents,paidAt:checkoutStates.get(reference)?.paidAt||(settled?Date.now():0)});
      },
      expireCheckout(reference:string){
        if(![...checkoutSessions.values()].some(s=>(s.metadata as {reference:string}).reference===reference))
          throw Error("Unknown checkout reference");
        checkoutStates.set(reference,{settled:false,expired:true,refundCents:0,paidAt:0});
      },
      receive(message:import("../../integrations/business-sales.js").BusinessInbound){
        externalInbound.push({message_id:message.id,thread_id:message.threadId,labels:["received"],from:message.from,
          to:[email],subject:message.subject,extracted_text:message.text,timestamp:new Date(message.receivedAt).toISOString()});
      },
      set proposalOutput(value: string) { proposalOutput = value; },
      get email() { return email; },
      get signedId() { return signedId; },
      get inboxExpiry() { return inboxExpiry; },
      get sentMessages() { return messages.filter(message => (message.labels as string[]).includes("sent")); },
      set replacementCharge(value: string | null) { replacementCharge = value; },
      set received(value: boolean) { received = value; },
      set uncertain(value: boolean) { uncertain = value; },
      set accepted(value: boolean) { accepted = value; },
      set firstAt(value: string) { firstAt = value; },
      set acceptanceAt(value: string) { acceptanceAt = value; },
      async close() {
        await browser?.close();
        await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
        if(bridge)await new Promise<void>(resolve=>{bridge.close(()=>resolve());bridge.closeAllConnections();});
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        if(options.commercial)vi.useRealTimers();
        fs.rmSync(home, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await browser?.close();
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    if(bridge)await new Promise<void>(resolve=>{bridge.close(()=>resolve());bridge.closeAllConnections();});
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    if(options.commercial)vi.useRealTimers();
    fs.rmSync(home, { recursive: true, force: true });
    throw error;
  }
}
export type BusinessSalesFixture = Awaited<ReturnType<typeof createBusinessSalesFixture>>;
