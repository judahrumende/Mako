import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { chromium, webkit } from "playwright";
import { expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { createConfiguredAgent, setUnattended } from "../local-config.js";
import { withFinance } from "../manual-finance.js";
import { work } from "../agent/worker.js";
import { salesTick } from "../dashboard/sales-service.js";
import { privateWrite } from "../private-storage.js";
import { confirmOperatingMandate, operatingMandate } from "../operating-mandate.js";
import { addSalesLead, closeSalesLead, draftSalesMail, qualifySalesLead, salesLead } from "../sales.js";
import { verifyFixtureTradingIdentity } from "./fixtures/trading-evidence.js";

it("discovers a company, sends only an approved message, tracks a reply, and gates a verified AUD audit on payment", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-sales-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const server = createDashboardServer();
  const actualFetch = globalThis.fetch;
  let authorization: URL;
  let searches = 0;
  let sends = 0;
  let repliesAvailable = false;
  let threadStatus = 200;
  let expireDuringRead = false;
  let duringRead: (() => void) | undefined;
  let sendStatus = 200;
  let sentLookupStatus = 200;
  let modelTurns = 0;
  let uncertainMessage: { id: string; header: string; subject: string; to: string; body: string } | undefined;
  const sentBodies: string[] = [];
  const email = "sales@example.com";
  const customer = "buyer@example.net";
  const encode = (value: string) => Buffer.from(value).toString("base64url");
  let replyText = "";
  const sentMessage = {
    id: "sent-1", internalDate: String(Date.now()), payload: { mimeType: "text/plain",
      headers: [{ name: "From", value: email }, { name: "Message-ID", value: "<previous@archipelago.local>" }],
      body: { data: encode("Approved offer") } },
  };
  const replyMessage = () => ({
    id: "reply-1", internalDate: String(Date.now() + 1000), payload: { mimeType: "text/plain",
      headers: [{ name: "From", value: `Buyer <${customer}>` }, { name: "Message-ID", value: "<reply@example.net>" }],
      body: { data: encode(replyText) } },
  });
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1" && url.pathname === "/api/v1/chat/completions") {
      modelTurns++;
      const request = JSON.parse(String(init?.body));
      expect(request.tools.some((tool: { function: { name: string } }) => tool.function.name === "sales_list")).toBe(true);
      expect(request.tools.some((tool: { function: { name: string } }) => tool.function.name === "draft_sales_message")).toBe(true);
      const tool = (name: string, args: object) => ({ id: `call-${modelTurns}`, type: "function", function: { name, arguments: JSON.stringify(args) } });
      if (modelTurns === 2) expect(JSON.parse(request.messages.at(-1).content)).toMatchObject({
        status: "local-preview", amountCents: 29900, sample: { label: "Synthetic example" },
      });
      const response = modelTurns === 1 ? { tool_calls: [tool("preview_supplier_audit", {})], content: "" }
        : modelTurns === 2 ? { tool_calls: [tool("sales_list", {})], content: "" } : modelTurns === 3
        ? { tool_calls: [tool("draft_sales_message", {
          lead_id: JSON.parse(request.messages.at(-1).content)[0].id, subject: "Supplier price-change audit",
          body: "Hello, thank you for requesting the offer. We can compare two approved USD price lists for AUD $299, one supplier and matching units. Please reply if you would like to proceed, or tell us to stop contacting you.",
        })], content: "" } : { content: "The offer is ready for owner review." };
      return Response.json({ id: `sales-fixture-${modelTurns}`, model: "z-ai/glm-5.3-flash",
        usage: { prompt_tokens: 40, completion_tokens: 10, cost: 0.000001 }, choices: [{ finish_reason: "stop", message: response }] });
    }
    if (url.hostname === "127.0.0.1") return actualFetch(input, init);
    const headers = new Headers(init?.headers);
    if (url.hostname === "api.search.brave.com") {
      expect(headers.get("X-Subscription-Token")).toBe("fixture-search-key");
      if (url.searchParams.get("q") === "Public search connection check") {
        expect(url.searchParams.get("count")).toBe("1");
        return Response.json({ type: "search", web: { results: [] } });
      }
      searches++;
      expect(url.searchParams.get("q")).toContain("Australia wholesale distributors");
      return Response.json({ web: { results: [{ title: "Example distributor", url: "https://example.net/distribution",
        description: "Wholesale distribution and procurement services." }] } });
    }
    if (url.href === "https://oauth2.googleapis.com/token") {
      const params = new URLSearchParams(String(init?.body));
      expect(params.get("client_id")).toBe("fixture-client");
      expect(createHash("sha256").update(params.get("code_verifier")!).digest("base64url")).toBe(authorization.searchParams.get("code_challenge"));
      return Response.json({ access_token: "fixture-mail", refresh_token: "fixture-refresh", expires_in: 3600,
        token_type: "Bearer", scope: "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly" });
    }
    if (url.hostname === "gmail.googleapis.com") {
      expect(headers.get("Authorization")).toBe("Bearer fixture-mail");
      if (url.pathname.endsWith("/profile")) return Response.json({ emailAddress: email });
      if (url.pathname.endsWith("/messages/send")) {
        sends++;
        const payload = JSON.parse(String(init?.body));
        const raw = Buffer.from(payload.raw, "base64url").toString("utf8");
        expect(raw).toContain(`To: ${sends === 4 ? "other@example.org" : sends === 5 ? "third@example.com" : customer}\r\n`);
        expect(raw).not.toMatch(/\r\n(?:Cc|Bcc):/i);
        sentBodies.push(Buffer.from(raw.split("\r\n\r\n")[1], "base64").toString("utf8"));
        if (sendStatus !== 200) return new Response("fixture-mail", { status: sendStatus });
        if (sends === 4) {
          uncertainMessage = { id: "sent-uncertain", header: /^Message-ID: (.+)\r$/m.exec(raw)![1],
            subject: /^Subject: (.+)\r$/m.exec(raw)![1], to: "other@example.org", body: sentBodies.at(-1)! };
          throw new Error("Connection interrupted after Gmail sent the message");
        }
        return Response.json({ id: `sent-${sends}`, threadId: "sales-thread" });
      }
      if (url.pathname.endsWith("/messages") && uncertainMessage) {
        if (sentLookupStatus !== 200) return new Response("fixture-mail", { status: sentLookupStatus });
        expect(url.searchParams.get("q")).toContain(uncertainMessage.header.slice(1, -1));
        return Response.json({ messages: [{ id: uncertainMessage.id }] });
      }
      if (url.pathname.endsWith("/messages/sent-uncertain") && uncertainMessage) {
        return Response.json({ id: uncertainMessage.id, threadId: "uncertain-thread", labelIds: ["SENT"], payload: {
          mimeType: "text/plain", headers: [{ name: "From", value: email }, { name: "To", value: uncertainMessage.to },
            { name: "Subject", value: uncertainMessage.subject }, { name: "Message-ID", value: uncertainMessage.header }],
          body: { data: encode(uncertainMessage.body) },
        } });
      }
      if (url.pathname.endsWith("/threads/sales-thread")) {
        duringRead?.();
        if (expireDuringRead) vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 86_400_000);
        if (threadStatus !== 200) return new Response("fixture-mail", { status: threadStatus });
        return Response.json({ id: "sales-thread", messages: [sentMessage, ...(repliesAvailable ? [replyMessage()] : [])] });
      }
    }
    throw new Error(`Unexpected outbound request to ${url.hostname}`);
  });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    await createConfiguredAgent({ id: "chief-of-staff", name: "Chief of Staff", instructions: "Review qualified leads.", openRouterKey: "fixture-key" });
    setUnattended(path.join(home, "agents/chief-of-staff"), {
      dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 20_000_000,
    });
    withFinance(finance => finance.saveBank({ name: "Fixture Business", bsb: "123456", accountNumber: "123456789" }));
    const identity = { name: "Fixture Business", abn: "51824753556", contact: "fixture@example.net", gst: "registered-taxable", approved: true };
    withFinance(finance => finance.saveBusinessIdentity(identity));
    verifyFixtureTradingIdentity(identity);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected loopback listener.");
    const origin = `http://127.0.0.1:${address.port}`;
    const post = (route: string, body: unknown) => actualFetch(origin + route, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const sales = async () => (await actualFetch(`${origin}/api/sales`)).json();
    const offer = await (await actualFetch(`${origin}/api/sales?offer=audit`)).json();
    expect(offer.text).toContain("sku,unit_price");
    expect(offer.text).toContain("Turnaround:");
    expect(offer.text).toContain("Exclusions:");
    const initialSales = await (await actualFetch(`${origin}/api/sales`)).json();
    expect(initialSales.experimentComparison).toMatchObject([
      { id: "supplier-audit", decision: "selected",
        buyer: expect.stringContaining("target segment only, no buyer contacted"),
        evidence: expect.arrayContaining([
        expect.objectContaining({ url: "https://github.com/judahrumende/Mako/issues/60" }),
        expect.objectContaining({ url: "https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/section_N2368077.html" }),
      ]), rationale: expect.stringContaining("reachable demand and time to settled profit are unknown") },
      { id: "procurement-automation", decision: "not-selected", buyer: "No specific reachable buyer evidenced.",
        evidence: expect.any(Array), rationale: expect.any(String) },
      { id: "repeatable-data-processing", decision: "not-selected", buyer: "No specific buyer or task evidenced.",
        evidence: expect.any(Array), rationale: expect.any(String) },
    ]);
    browser = await (process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium).launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    const pageErrors: string[] = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) return route.continue();
      if (url.origin === "https://accounts.google.com" && url.pathname === "/o/oauth2/v2/auth") {
        authorization = url;
        const callback = new URL(url.searchParams.get("redirect_uri")!);
        callback.search = new URLSearchParams({ code: "fixture-code", state: url.searchParams.get("state")! }).toString();
        return route.fulfill({ contentType: "text/html", body: `<script>location.replace(${JSON.stringify(callback.href)})</script>` });
      }
      return route.abort();
    });
    await page.goto(`${origin}/work?view=sales`);
    await page.getByText("No prospects yet.", { exact: false }).waitFor();
    await page.getByText("Compare the three candidate offers", { exact: true }).waitFor();
    await page.getByText(/Narrowest currently supported deliverable/).waitFor();
    await page.getByText(/Broader integration and delivery are not supported/).waitFor();
    await page.getByText(/No broader supported scope, reachable buyer, budget, deadline/).waitFor();
    await page.getByText(/Buyer: Distributors receiving frequent supplier price changes; target segment only, no buyer contacted\./).waitFor();
    await page.getByText("Buyer: No specific reachable buyer evidenced.", { exact: true }).waitFor();
    await page.getByText(/Reachable buyer denominator: unknown\./).waitFor();
    await page.getByText("Existing Brave and Gmail connections", { exact: true }).click();
    await page.getByLabel("Brave Search API key").fill("fixture-search-key");
    await page.getByLabel("I approve one connection-check request, which may be billed by Brave.").check();
    await page.getByRole("button", { name: "Check and save Brave Search" }).click();
    await page.getByRole("button", { name: "Reconnect Brave Search" }).waitFor();
    await page.getByLabel("Enable automatic daily discovery").check();
    await page.getByRole("button", { name: "Save discovery settings" }).click();
    await page.getByText("Business discovery · Enabled", { exact: true }).waitFor();
    expect((await post("/api/sales", { action: "restart-demand-test", hypothesis: "Australia: supplier price audit",
      channel: "introductions", approved: true })).status).toBe(200);
    const { policyVersion } = await (await actualFetch(`${origin}/api/operating-mandate`)).json();
    const revise = async (expectedRevision: number, research: boolean, inboundOnly: boolean) => {
      const result = await post("/api/operating-mandate", { confirm: true, expectedRevision, policyVersion,
        terms: { research, inboundOnly, supplierAudits: true, manageTeams: false, customerReplies: true,
          openAi: false, tavily: false, agentMail: false, monthlyAudCents: 1000, monthlyUsdCents: 500,
          reserveAudCents: 1000, growthPercent: 0 } });
      expect(result.status).toBe(200);
    };
    await revise(0, false, true);
    await salesTick();
    expect(searches).toBe(0);
    expect(await (await post("/api/sales", { action: "discover" })).text()).toMatch(/mandate revision 1.*Research/);
    await revise(1, true, true);
    expect((await post("/api/agents/chief-of-staff/pause", {})).status).toBe(200);
    await salesTick();
    expect(searches).toBe(0);
    expect(await (await post("/api/sales", { action: "discover" })).text()).toMatch(/agent paused/i);
    expect((await post("/api/agents/chief-of-staff/resume", {})).status).toBe(200);
    await salesTick();
    await page.getByRole("button", { name: "Refresh" }).click();
    const prospect = page.locator("#sales-leads").getByText("Example distributor", { exact: true });
    await prospect.waitFor();
    const lead = (await sales()).leads[0];
    expect(lead).toMatchObject({ stage: "found", email: null, sourceUrl: "https://example.net/distribution" });
    const experiment = (await sales()).experiments[0];
    expect(experiment).toMatchObject({
      hypothesis: "Australia: supplier price audit",
      market: "Australia",
      channel: "introductions",
      timeLimitMinutes: 360,
      businessCeilingMills: 0,
      lossLimitCents: 1000,
      deadlineAt: expect.any(Number),
      conversations: 0,
      offers: 0,
      pending: 0,
      expired: 0,
      accepted: 0,
      paidCustomers: 0,
      minutes: 0,
    });
    expect(experiment.startedAt).toBeGreaterThan(0);
    expect(experiment.deadlineAt).toBe(experiment.startedAt + 14 * 86_400_000);
    const atDeadline = vi.spyOn(Date, "now").mockReturnValue(experiment.deadlineAt);
    try {
      expect((await sales()).experiments[0].blocker).toBe("The 14-day discovery test ended.");
    } finally {
      atDeadline.mockRestore();
    }
    await page.getByRole("button", { name: "Refresh" }).click();
    await page.getByText("Business-tool ceiling: US$0.00 · loss cap: AUD $10.00 · owner time: 0 / 360 minutes", { exact: true }).waitFor();
    await page.getByText("0 pending quotes · 0 expired", { exact: true }).waitFor();
    await page.getByText(/Deadline: .* · no automatic renewal/).waitFor();
    expect(experiment.observations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: "research",
        sourceUrl: "https://example.net/distribution",
        recordedAt: expect.any(Number),
        details: expect.stringContaining('"verified":false'),
      }),
    ]));
    expect(lead.email).toBeNull();
    await post("/api/sales", { action: "discover" });
    expect(searches).toBe(1);
    expect((await post("/api/sales", { action: "qualify", requestedAt: Date.now(), id: lead.id, email: customer, consent: "Permission", approved: false })).status).toBe(400);
    await page.getByLabel("Google OAuth client ID").fill("fixture-client");
    await page.getByLabel("Google OAuth client secret").fill("fixture-secret");
    await page.getByRole("button", { name: "Connect Gmail", exact: true }).click();
    await page.getByText("Gmail · Connected", { exact: true }).waitFor();
    const requestTime = () => page.evaluate(() => {
      const input = document.createElement("input");
      input.type = "datetime-local";
      const now = new Date();
      input.valueAsNumber = now.getTime() - now.getTimezoneOffset() * 60_000;
      return input.value;
    });
    // The incoming Gmail fragment opens its connection before the owner moves
    // to a prospect. Native disclosure controls also support keyboard and touch.
    await expect.poll(() => page.locator("#gmail-connection").getAttribute("open")).not.toBeNull();
    await prospect.click();
    const summary = page.locator(".sales-lead > summary").first();
    await expect.poll(() => page.locator(".sales-lead").first().getAttribute("open")).not.toBeNull();
    await summary.press("Space");
    await expect.poll(() => page.locator(".sales-lead").first().getAttribute("open")).toBeNull();
    await summary.press("Enter");
    await expect.poll(() => page.locator(".sales-lead").first().getAttribute("open")).not.toBeNull();
    const touchPage = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    try {
      await touchPage.goto(`${origin}/work?view=sales`);
      await touchPage.locator(".sales-lead > summary").first().tap();
      await expect.poll(() => touchPage.locator(".sales-lead").first().getAttribute("open")).not.toBeNull();
    } finally {
      await touchPage.close();
    }
    const requested = page.getByLabel("Buyer request time (local)");
    expect(await requested.count()).toBe(1);
    expect(await requested.inputValue()).toBe("");
    await requested.fill(await requestTime());
    await page.getByLabel("Approved recipient email").fill(customer);
    await page.getByLabel("Evidence of recipient permission").fill("Buyer requested the offer through an introduction.");
    await page.getByLabel("The recipient agreed to receive this offer.").check();
    await page.getByRole("button", { name: "Record permission" }).click();
    await page.getByRole("button", { name: "Prepare standard offer" }).waitFor();
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", origin);
    const review = await work("chief-of-staff", true);
    expect(review.state).toBe("succeeded");
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
    expect(modelTurns).toBe(4);
    const job = await (await actualFetch(`${origin}/api/jobs/chief-of-staff/${review.jobId}`)).json();
    expect(job.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "Previewing the supplier audit" }),
      expect.objectContaining({ label: "Reviewing sales records" }),
    ]));
    await page.getByRole("button", { name: "Refresh" }).click();
    await page.getByText("Supplier price-change audit", { exact: true }).last().waitFor();
    const draft = (await sales()).leads[0].messages[0];
    expect(draft.state).toBe("draft");
    expect(draft.body).toContain(offer.text);
    await page.getByLabel("Proposed payment due date (UTC)").fill("2027-01-15");
    await page.getByRole("button", { name: "Save quote payment due date" }).click();
    await expect.poll(async () => (await sales()).leads[0].messages[0].quoteDueDate).toBe("2027-01-15");
    expect((await post("/api/sales", { action: "send", id: draft.id, approved: false })).status).toBe(400);
    expect(sends).toBe(0);
    expect(await (await post("/api/sales", { action: "send", id: draft.id, approved: true })).text()).toMatch(/mandate revision 2.*inbound/);
    expect(sends).toBe(0);
    await revise(2, true, false);
    await page.getByLabel(`I approve this exact message to ${customer}.`).check();
    const { lead: outsideLead } = addSalesLead({
      organization: "Out-of-limit fixture", sourceUrl: "https://outside.example.net", evidence: "Disposable test fixture",
    });
    qualifySalesLead(outsideLead.id, "outside@example.net", "Buyer requested a priced offer.",
      { requestedAt: Date.now() }, email);
    const outsideQuote = draftSalesMail(outsideLead.id, "Supplier audit offer", "I can do this for AUD $99.00.");
    const rejectedQuote = await post("/api/sales", {
      action: "send", id: outsideQuote.id, approved: true, qualifiedQuote: true, currency: "USD",
    });
    expect(rejectedQuote.status).toBe(403);
    expect(await rejectedQuote.text()).toMatch(/mandate revision \d+.*Quote and deliver supplier audits at AUD 299/);
    expect(sends).toBe(0);
    expect(salesLead(outsideLead.id).messages[0].state).toBe("draft");
    closeSalesLead(outsideLead.id);
    await page.getByRole("button", { name: "Approve and send email" }).click();
    await expect.poll(async () => (await sales()).leads[0].messages[0].state).toBe("sent");
    expect(sends).toBe(1);
    const gmailStatus = async () => (await (await actualFetch(`${origin}/api/connectors`)).json()).gmail;
    await page.locator("#sales-status").getByText("Saved.", { exact: true }).waitFor();
    await requested.fill(await requestTime());
    await page.getByLabel("Evidence of recipient permission").fill("Buyer requested a revised quote.");
    await page.getByLabel("The recipient agreed to receive this offer.").press("Space");
    await page.getByRole("button", { name: "Record revised quote request" }).click();
    await expect.poll(async () => (await sales()).leads[0].consentAfter).toBe(draft.id);
    threadStatus = 401;
    await page.getByRole("button", { name: "Check replies now" }).click();
    await page.locator("#sales-status").getByText("Saved.", { exact: true }).waitFor();
    expect(await gmailStatus()).toMatchObject({ state: "expired", email, configured: true });
    await page.getByText("Gmail · Expired", { exact: true }).waitFor();
    expect((await sales()).gmail).toEqual({ connected: true, email });
    expect(sends).toBe(1);
    threadStatus = 200;
    await page.getByRole("button", { name: "Check Gmail access" }).click();
    await page.getByText("Gmail · Connected", { exact: true }).waitFor();
    expect(sentBodies[0]).toContain("AUD $299");
    expect((await post("/api/sales", { action: "send", id: draft.id, approved: true })).status).toBe(400);
    expect(sends).toBe(1);
    replyText = `I accept quote ${draft.id}`;
    repliesAvailable = true;
    await post("/api/sales", { action: "check-replies" });
    await post("/api/sales", { action: "check-replies" });
    expect((await sales()).leads[0].replies).toHaveLength(1);
    expect((await sales()).leads[0].replies[0].text).toBe(replyText);
    await page.getByRole("button", { name: "Refresh" }).click();
    await page.getByText(replyText, { exact: true }).waitFor();
    await page.getByText("Customer accepted the offer", { exact: true }).click();
    const before = { name: "old.csv", mimeType: "text/csv", buffer: Buffer.from("sku,unit_price\nABC,10.00\nXYZ,5") };
    const after = { name: "new.csv", mimeType: "text/csv", buffer: Buffer.from("sku,unit_price\nABC,12.50\nXYZ,5") };
    const outsideMandate = await post("/api/sales", {
      action: "invoice", id: lead.id, replyId: (await sales()).leads[0].replies[0].id,
      offer: "audit", period: null, offerVersion: "small", currency: "USD",
      approved: true, approvedFiles: true,
      contract: { version: 2, supplier: "Fixture supplier", unit: "USD each", currency: "USD",
        before: { sku: "sku", price: "unit_price" }, after: { sku: "sku", price: "unit_price" }, rowLimit: 100 },
      beforeName: before.name, before: before.buffer.toString(),
      afterName: after.name, after: after.buffer.toString(),
    });
    expect(outsideMandate.status).toBe(403);
    expect(await outsideMandate.text()).toMatch(/mandate revision 3.*AUD/);
    expect((await sales()).leads[0].orderHistory).toHaveLength(0);
    await page.getByLabel("Old price list").setInputFiles({ ...before, name: "old.xlsx" });
    await page.getByLabel("New price list").setInputFiles(after);
    await page.getByLabel("Supplier", { exact: true }).fill("Fixture supplier");
    const confirmed = page.getByLabel("The buyer explicitly accepted the quoted scope, price and terms.");
    expect(await confirmed.count()).toBe(1);
    await confirmed.press("Space");
    expect(await confirmed.isChecked()).toBe(true);
    await page.getByLabel("Both exports use identical supplier, selected currency, and unit sizes.").check();
    const rejected = page.waitForResponse(response => response.url().endsWith("/api/sales") && response.request().method() === "POST");
    await page.getByRole("button", { name: "Create invoice and payment email draft" }).click();
    expect((await rejected).status()).toBe(400);
    await page.locator("#sales-status").getByText(/Old file.*name.*csv/).waitFor();
    await page.getByLabel("Old price list").setInputFiles(before);
    withFinance(finance => finance.saveBusinessIdentity({ name: "Fixture Business", abnUnresolved: true,
      contact: "fixture@example.net", gst: "not-registered", approved: true }));
    const invoiceRequest = {
      action: "invoice", id: lead.id, replyId: (await sales()).leads[0].replies[0].id,
      offer: "audit", period: null, offerVersion: "standard", currency: "AUD",
      approved: true, approvedFiles: true,
      contract: { version: 2, supplier: "Fixture supplier", unit: "AUD each", currency: "AUD",
        before: { sku: "sku", price: "unit_price" }, after: { sku: "sku", price: "unit_price" }, rowLimit: 1000 },
      beforeName: before.name, before: before.buffer.toString(),
      afterName: after.name, after: after.buffer.toString(),
    };
    const incompleteIdentity = await post("/api/sales", invoiceRequest);
    expect(incompleteIdentity.status).toBe(400);
    expect(await incompleteIdentity.text()).toMatch(/business identity and GST treatment/i);
    expect((await sales()).leads[0].orderHistory).toHaveLength(0);
    expect((await sales()).leads[0].messages.filter((message: { kind: string }) => message.kind === "invoice")).toHaveLength(0);
    withFinance(finance => finance.saveBusinessIdentity(identity));
    const unverifiedTax = await post("/api/sales", invoiceRequest);
    expect(unverifiedTax.status).toBe(400);
    expect(await unverifiedTax.text()).toMatch(/register.*adviser/i);
    expect((await sales()).leads[0].orderHistory).toHaveLength(0);
    verifyFixtureTradingIdentity(identity, 3);
    const invoiceResponse = page.waitForResponse(response =>
      response.url().endsWith("/api/sales") && response.request().method() === "POST");
    await page.getByRole("button", { name: "Create invoice and payment email draft" }).click();
    expect(await (await invoiceResponse).json()).toMatchObject({
      amountCents: 29_900, currency: "AUD", gstCents: 2718, dueDate: "2027-01-15", paymentRoute: "bank",
    });
    await page.getByRole("link", { name: "Open invoice and confirm payment" }).waitFor();
    await page.getByRole("heading", { name: "Repeat business" }).waitFor();
    await page.getByText("Record cancellation", { exact: true }).click();
    expect(await page.getByLabel("Buyer cancellation evidence").isVisible()).toBe(true);
    await page.getByText("Record cancellation", { exact: true }).click();
    const record = (await sales()).leads[0];
    expect(record.stage).toBe("invoiced");
    await page.getByText("Accepted terms", { exact: true }).click();
    const terms = page.locator("details").filter({ has: page.getByText("Accepted terms", { exact: true }) }).last();
    expect(await terms.innerText()).toContain(record.orderHistory[0].agreementText);
    for (const theme of ["light", "dark"]) {
      await page.evaluate(value => Reflect.get(window, "archipelagoTheme").setPreference(value), theme);
      await page.setViewportSize({ width: 320, height: 600 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    const invoice = (await (await actualFetch(`${origin}/api/payments/chief-of-staff`)).json()).orders[0];
    expect(invoice).toMatchObject({ amountCents: 29_900, state: "awaiting_payment" });
    expect(record.messages.at(-1).body).toContain(invoice.invoiceId);
    expireDuringRead = true;
    try {
      const denied = await post("/api/sales", { action: "send", id: record.messages.at(-1).id, approved: true });
      expect(await denied.text()).toMatch(/permission/i);
      expect(sends).toBe(1);
    } finally {
      vi.restoreAllMocks();
      expireDuringRead = false;
    }
    expect((await sales()).leads[0].messages.at(-1).state).toBe("draft");
    const mandate = operatingMandate();
    confirmOperatingMandate({ policyVersion: mandate.policyVersion, expectedRevision: mandate.current?.revision ?? 0, confirm: true, terms: {
      research: false, openAi: false, customerReplies: true, supplierAudits: true, manageTeams: false,
      agentMail: false, tavily: false, inboundOnly: false, monthlyAudCents: 0, monthlyUsdCents: 0,
      reserveAudCents: 1000, growthPercent: 0,
    } });
    const capabilities = async () => (await (await actualFetch(`${origin}/api/workspace-readiness`)).json()).capabilities;
    expect((await capabilities()).invoice.state).toBe("manual");
    withFinance(finance => finance.saveBusinessIdentity({ ...identity, contact: "changed@example.net" }));
    expect(await capabilities()).toMatchObject({ invoice: { state: "blocked" }, settlement: { state: "manual" } });
    expect((await post("/api/sales", { action: "send", id: record.messages.at(-1).id, approved: true })).status).toBe(400);
    expect(sends).toBe(1);
    expect((await sales()).leads[0].messages.at(-1).state).toBe("draft");
    withFinance(finance => finance.saveBusinessIdentity(identity));
    verifyFixtureTradingIdentity(identity, 5);
    expect((await capabilities()).invoice.state).toBe("manual");
    const expired = new Database(path.join(home, "sales.db"));
    try { expired.prepare("UPDATE sales_leads SET consentExpiresAt=1 WHERE id=?").run(lead.id); }
    finally { expired.close(); }
    await page.getByRole("button", { name: "Refresh" }).click();
    await page.getByLabel("Invoice request time (local)").fill(await requestTime());
    await page.getByLabel("Evidence for this invoice email").fill("Please resend my invoice.");
    await page.getByLabel(`I approve this exact message to ${customer}.`).check();
    await page.getByRole("button", { name: "Approve and send email" }).click();
    await expect.poll(async () => (await sales()).leads[0].messages.at(-1).state).toBe("sent");
    expect(sends).toBe(2);
    expect(sentBodies[1]).toContain(invoice.invoiceId);
    expect((await sales()).leads[0].messages.at(-1).permission).toMatchObject({ purpose: "invoice", proof: "Please resend my invoice." });
    expect((await post("/api/sales", { action: "draft-delivery", id: lead.id })).status).toBe(400);
    expect((await post("/api/payments/chief-of-staff", { action: "prepare-delivery", id: invoice.id })).status).toBe(400);
    expect((await post("/api/payments/chief-of-staff", {
      action: "confirm", id: invoice.id, statementId: "fixture-bank", amount: "298.00", date: "2026-12-06", confirmed: true,
    })).status).toBe(400);
    const settled = await post("/api/payments/chief-of-staff", {
      action: "confirm", id: invoice.id, statementId: "fixture-bank", amount: "299.00", date: "2026-12-06", confirmed: true,
    });
    expect(await settled.json()).toMatchObject({ state: "queued", jobId: invoice.invoiceId });
    const delivered = await post("/api/payments/chief-of-staff", { action: "prepare-delivery", id: invoice.id });
    const { artifact, audit } = await delivered.json();
    expect(JSON.parse(artifact)).toEqual([{ sku: "ABC", beforeCents: 1000, afterCents: 1250 }]);
    const finance = await browser.newPage({ viewport: { width: 390, height: 800 }, reducedMotion: "reduce" });
    await finance.goto(`${origin}/finance?tab=invoices&agent=chief-of-staff&invoice=${invoice.invoiceId}`);
    await finance.getByRole("button", { name: "Prepare report for delivery" }).click();
    await finance.getByText(/XYZ \| Unchanged \| 5.00 \| 5.00/).waitFor({ timeout: 3000 });
    async function checkDownloads(view: typeof page) {
      for (const [label, content] of [["Printable report", audit.printable], ["Changes CSV", audit.csv], ["Report JSON", artifact]]) {
        const download = view.waitForEvent("download", { timeout: 5000 });
        await view.getByRole("button", { name: label }).press("Enter");
        expect(fs.readFileSync(await (await download).path(), "utf8")).toBe(content);
      }
      expect(await view.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    }
    await checkDownloads(finance);
    await finance.close();
    await page.getByRole("button", { name: "Refresh" }).click();
    await page.getByRole("button", { name: "Prepare verified report email" }).click();
    await page.getByText(/ABC,10.00,12.50/).waitFor();
    const legacy = new Database(path.join(home, "sales.db"));
    const oldOrders = new Database(path.join(home, "agents", "chief-of-staff", "bank-orders.db"));
    try {
      legacy.prepare("UPDATE sales_messages SET reportDigest=NULL,body='Legacy report' WHERE kind='delivery'").run();
      oldOrders.prepare("UPDATE bank_report_orders SET catalogBefore=NULL,catalogAfter=NULL,deliveryDigest=NULL WHERE id=?").run(invoice.id);
    } finally { legacy.close(); oldOrders.close(); }
    await page.getByRole("button", { name: "Refresh" }).click();
    await page.getByText("Restore original files", { exact: true }).click({ timeout: 3000 });
    await page.getByLabel("Original old price list").setInputFiles(before);
    await page.getByLabel("Original new price list").setInputFiles(after);
    await page.getByLabel("These are the original buyer-approved files.").check();
    await page.getByRole("button", { name: "Restore and regenerate" }).press("Enter");
    await page.getByText(/ABC,10.00,12.50/).waitFor();
    privateWrite("business-mcp.json", JSON.stringify({ userId: "fixture", key: "fixture", url: "https://backend.composio.dev/fixture" }));
    expect((await capabilities()).delivery).toMatchObject({ state: "manual", scope: expect.stringContaining("Gmail") });
    expect(sends).toBe(2);
    fs.unlinkSync(path.join(home, "business-mcp.json"));
    const salesDb = new Database(path.join(home, "sales.db"));
    try {
      duringRead = () => salesDb.prepare("UPDATE sales_orders SET agreementText=NULL WHERE orderId=?").run(invoice.id);
      const delivery = (await sales()).leads[0].messages.at(-1);
      const blocked = await post("/api/sales", { action: "send", id: delivery.id, approved: true,
        request: { purpose: "delivery", channel: "email", recipient: customer, sender: email, requestedAt: Date.now(), proof: "Send the report" } });
      expect(await blocked.text()).toMatch(/renewed agreement/);
      expect(sends).toBe(2);
      expect((await sales()).leads[0].messages.at(-1).state).toBe("draft");
      salesDb.prepare("UPDATE sales_orders SET agreementText=? WHERE orderId=?").run(record.orderHistory[0].agreementText, invoice.id);
    } finally {
      duringRead = undefined;
      salesDb.close();
    }
    await page.getByLabel("Delivery request time (local)").fill(await requestTime());
    await page.getByLabel("Evidence for this delivery email").fill("Please email my report.");
    await page.getByLabel(`I approve this exact message to ${customer}.`).check();
    await page.getByRole("button", { name: "Approve and send email" }).click();
    await expect.poll(async () => (await sales()).orders[0].state).toBe("delivered");
    expect(sends).toBe(3);
    expect(sentBodies[2]).toContain("ABC,10.00,12.50");
    expect(sentBodies[2]).toContain("XYZ | Unchanged | 5.00 | 5.00");
    expect(sentBodies[2]).toContain(artifact);
    await page.setViewportSize({ width: 390, height: 800 });
    await checkDownloads(page);
    expect((await post("/api/sales", { action: "record-outcome", id: lead.id, orderId: invoice.id,
      kind: "correction", requestId: "fixture-correction", minutes: 5, approved: true, evidence: "Replacement files approved.",
      correctionDeadline: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
      agreementEvidence: "Buyer agreed to the original report scope and correction deadline." })).status).toBe(200);
    await page.getByRole("button", { name: "Refresh" }).click();
    await page.getByText("Prepare verified correction", { exact: true }).click();
    const correctionPreparation = page.locator(".sales-lead details")
      .filter({ hasText: "Prepare verified correction" }).last();
    for (const theme of ["light", "dark"]) {
      await page.evaluate(value => Reflect.get(window, "archipelagoTheme").setPreference(value), theme);
      expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
      expect(await page.getByText(/Agreed correction deadline \d{4}-\d{2}-\d{2}/).isVisible()).toBe(true);
      expect(await page.getByText("Agreement evidence · Buyer agreed to the original report scope and correction deadline.",
        { exact: true }).isVisible()).toBe(true);
      expect(await correctionPreparation.getByText(/^Recorded correction deadline: \d{4}-\d{2}-\d{2}$/).isVisible()).toBe(true);
      expect(await correctionPreparation.getByText(
        "Recorded buyer agreement evidence: Buyer agreed to the original report scope and correction deadline.",
        { exact: true }).isVisible()).toBe(true);
      expect(await correctionPreparation.getByLabel("Agreed correction deadline", { exact: true }).count()).toBe(0);
      expect(await correctionPreparation.getByLabel("Buyer evidence agreeing to this deadline and original scope",
        { exact: true }).count()).toBe(0);
      expect(await page.getByLabel("Agreed correction deadline", { exact: true }).count()).toBe(1);
      expect(await page.getByLabel("Buyer evidence agreeing to deadline and original scope", { exact: true }).count()).toBe(1);
    }
    const prices = (price: number) => Buffer.from("sku,unit_price\n" + Array.from({ length: 950 }, (_, index) => `SKU${index},${price}`).join("\n"));
    await page.getByLabel("Corrected old price list").setInputFiles({ ...before, buffer: prices(10) });
    await page.getByLabel("Corrected new price list").setInputFiles({ ...after, buffer: prices(11) });
    await page.getByLabel("The buyer approved these corrected files for the original scope.").check();
    await page.getByLabel("I approve the requested correction.").check();
    await page.getByRole("button", { name: "Prepare correction draft" }).press("Enter");
    await page.getByText(/too large for email/i).waitFor({ timeout: 5000 });
    for (const [label, lastRow] of [["Printable report", "SKU949 | Changed | 10.00 | 11.00"],
      ["Changes CSV", "SKU949,10.00,11.00,Changed"], ["Report JSON", '"sku":"SKU949","beforeCents":1000,"afterCents":1100']]) {
      const pending = page.waitForEvent("download", { timeout: 5000 });
      await page.getByRole("button", { name: `Correction 1: ${label}` }).press("Enter");
      const download = await pending;
      expect(download.suggestedFilename()).toContain(`${invoice.id}-correction-`);
      const content = fs.readFileSync(await download.path(), "utf8");
      expect(content).toContain(lastRow);
      expect(content.match(/SKU\d+/g)).toHaveLength(950);
    }
    expect(sends).toBe(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.setViewportSize({ width: 1440, height: 900 });
    expect(withFinance(finance => finance.budget()).revenueCents).toBe(29_900);
    const secondLead = await (await post("/api/sales", { action: "add-lead", organization: "Second distributor",
      sourceUrl: "https://example.org/", evidence: "Fixture referral." })).json();
    const secondId = secondLead.lead.id;
    expect((await post("/api/sales", { action: "qualify", requestedAt: Date.now(), id: secondId, email: "other@example.org",
      consent: "Requested our offer.", approved: true })).status).toBe(200);
    const secondDraft = await (await post("/api/sales", { action: "draft", id: secondId })).json();
    expect((await post("/api/sales", { action: "send", id: secondDraft.id, approved: true })).status).toBe(400);
    expect((await sales()).leads.find((item: { id: string }) => item.id === secondId).messages[0].state).toBe("unconfirmed");
    expect((await post("/api/sales", { action: "send", id: secondDraft.id, approved: true })).status).toBe(400);
    expect(sends).toBe(4);
    sentLookupStatus = 403;
    expect((await post("/api/sales", { action: "check-sent", id: secondDraft.id })).status).toBe(400);
    expect(await gmailStatus()).toMatchObject({ state: "expired", email });
    expect(sends).toBe(4);
    sentLookupStatus = 200;
    expect((await post("/api/connectors", { action: "check-gmail" })).status).toBe(200);
    expect(await gmailStatus()).toMatchObject({ state: "connected", email });
    expect((await post("/api/sales", { action: "check-sent", id: secondDraft.id })).status).toBe(200);
    expect((await sales()).leads.find((item: { id: string }) => item.id === secondId).messages[0].state).toBe("sent");
    expect(sends).toBe(4);
    const thirdLead = await (await post("/api/sales", { action: "add-lead", organization: "Third distributor",
      sourceUrl: "https://example.com/", evidence: "Fixture referral." })).json();
    const thirdId = thirdLead.lead.id;
    expect((await post("/api/sales", { action: "qualify", requestedAt: Date.now(), id: thirdId, email: "third@example.com",
      consent: "Requested our offer.", approved: true })).status).toBe(200);
    const thirdDraft = await (await post("/api/sales", { action: "draft", id: thirdId })).json();
    sendStatus = 403;
    await page.getByRole("button", { name: "Refresh" }).click();
    const thirdProspect = page.locator(`#sales-${thirdId}`);
    await thirdProspect.getByText("Third distributor", { exact: true }).click();
    await thirdProspect.getByLabel("I approve this exact message to third@example.com.").check();
    await thirdProspect.getByRole("button", { name: "Approve and send email" }).click();
    await page.locator("#sales-status").getByText(/Message delivery is unconfirmed/).waitFor();
    await page.getByText("Gmail · Expired", { exact: true }).waitFor();
    expect(await gmailStatus()).toMatchObject({ state: "expired", email });
    expect((await sales()).leads.find((item: { id: string }) => item.id === thirdId).messages[0].state).toBe("unconfirmed");
    expect(sends).toBe(5);
    expect((await post("/api/sales", { action: "send", id: thirdDraft.id, approved: true })).status).toBe(400);
    expect(sends).toBe(5);
    expect((await sales()).search).not.toHaveProperty("key");
    expect((await sales()).mailbox).not.toHaveProperty("accessToken");
    expect(pageErrors).toEqual([]);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  } finally {
    await browser?.close();
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
}, 60_000);
