import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { chromium } from "playwright";
import { expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { createConfiguredAgent, setUnattended } from "../local-config.js";
import { withFinance } from "../manual-finance.js";
import { work } from "../agent/worker.js";
import { salesTick } from "../dashboard/sales-service.js";
import { createOrderStore } from "../orders.js";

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
  let sendStatus = 200;
  let sentLookupStatus = 200;
  let modelTurns = 0;
  let uncertainMessage: { id: string; header: string; subject: string; to: string; body: string } | undefined;
  const sentBodies: string[] = [];
  const email = "sales@example.com";
  const customer = "buyer@example.net";
  const encode = (value: string) => Buffer.from(value).toString("base64url");
  const replyText = "We accept the AUD $299 supplier audit and the two approved USD price lists.";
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
      const response = modelTurns === 1 ? { tool_calls: [tool("sales_list", {})], content: "" } : modelTurns === 2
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
      expect(url.searchParams.get("q")).toContain("Worldwide wholesale distributors");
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
        expect(raw).toContain(`To: ${sends === 3 ? "other@example.org" : sends === 4 ? "third@example.com" : customer}\r\n`);
        expect(raw).not.toMatch(/\r\n(?:Cc|Bcc):/i);
        sentBodies.push(Buffer.from(raw.split("\r\n\r\n")[1], "base64").toString("utf8"));
        if (sendStatus !== 200) return new Response("fixture-mail", { status: sendStatus });
        if (sends === 3) {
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
    withFinance(finance => finance.saveBusinessIdentity({ name: "Fixture Business", abn: "51824753556", contact: "fixture@example.net", gst: "not-registered", approved: true }));
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected loopback listener.");
    const origin = `http://127.0.0.1:${address.port}`;
    const post = (route: string, body: unknown) => actualFetch(origin + route, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const sales = async () => (await actualFetch(`${origin}/api/sales`)).json();
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const pageErrors: string[] = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) return route.continue();
      if (url.origin === "https://accounts.google.com" && url.pathname === "/o/oauth2/v2/auth") {
        authorization = url;
        const callback = new URL(url.searchParams.get("redirect_uri")!);
        callback.search = new URLSearchParams({ code: "fixture-code", state: url.searchParams.get("state")! }).toString();
        return route.fulfill({ status: 302, headers: { Location: callback.href } });
      }
      return route.abort();
    });
    await page.goto(`${origin}/work?view=sales`);
    await page.getByText("Record permission before contacting anyone.", { exact: true }).waitFor();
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
    await salesTick();
    await page.getByRole("button", { name: "Refresh" }).click();
    const prospect = page.locator("#sales-leads").getByText("Example distributor", { exact: true });
    await prospect.waitFor();
    const lead = (await sales()).leads[0];
    expect(lead).toMatchObject({ stage: "found", email: null, sourceUrl: "https://example.net/distribution" });
    await post("/api/sales", { action: "discover" });
    expect(searches).toBe(1);
    expect((await post("/api/sales", { action: "qualify", id: lead.id, email: customer, consent: "Permission", approved: false })).status).toBe(400);
    await prospect.click();
    await page.getByLabel("Approved recipient email").fill(customer);
    await page.getByLabel("Evidence of recipient permission").fill("Buyer requested the offer through an introduction.");
    await page.getByLabel("The recipient agreed to receive this offer.").check();
    await page.getByRole("button", { name: "Record permission" }).click();
    await page.getByRole("button", { name: "Prepare standard offer" }).waitFor();
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", origin);
    expect(await work("chief-of-staff", true)).toMatchObject({ state: "succeeded" });
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
    expect(modelTurns).toBe(3);
    await page.getByRole("button", { name: "Refresh" }).click();
    await page.getByText("Supplier price-change audit", { exact: true }).last().waitFor();
    const draft = (await sales()).leads[0].messages[0];
    expect(draft.state).toBe("draft");
    expect((await post("/api/sales", { action: "send", id: draft.id, approved: false })).status).toBe(400);
    expect(sends).toBe(0);
    await page.getByLabel("Google OAuth client ID").fill("fixture-client");
    await page.getByLabel("Google OAuth client secret").fill("fixture-secret");
    await page.getByRole("button", { name: "Connect Gmail", exact: true }).click();
    await page.getByText("Gmail · Connected", { exact: true }).waitFor();
    await prospect.click();
    await page.getByLabel(`I approve this exact message to ${customer}.`).check();
    await page.getByRole("button", { name: "Approve and send email" }).click();
    await expect.poll(async () => (await sales()).leads[0].messages[0].state).toBe("sent");
    expect(sends).toBe(1);
    const gmailStatus = async () => (await (await actualFetch(`${origin}/api/connectors`)).json()).gmail;
    await page.locator("#sales-status").getByText("Saved.", { exact: true }).waitFor();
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
    repliesAvailable = true;
    await post("/api/sales", { action: "check-replies" });
    await post("/api/sales", { action: "check-replies" });
    expect((await sales()).leads[0].replies).toHaveLength(1);
    expect((await sales()).leads[0].replies[0].text).toBe(replyText);
    await page.getByRole("button", { name: "Refresh" }).click();
    await page.getByText(replyText, { exact: true }).waitFor();
    await page.getByText("Customer accepted the offer", { exact: true }).click();
    const before = { name: "old.csv", mimeType: "text/csv", buffer: Buffer.from("sku,unit_price\nABC,10.00") };
    const after = { name: "new.csv", mimeType: "text/csv", buffer: Buffer.from("sku,unit_price\nABC,12.50") };
    await page.getByLabel("Old price list").setInputFiles(before);
    await page.getByLabel("New price list").setInputFiles(after);
    await page.getByLabel("Supplier", { exact: true }).fill("Fixture supplier");
    await page.getByLabel("The customer accepted the scope and price.").check();
    await page.getByLabel("Both exports use identical supplier, selected currency, and unit sizes.").check();
    await page.getByRole("button", { name: "Create invoice and payment email draft" }).click();
    await page.getByRole("link", { name: "Open invoice and confirm payment" }).waitFor();
    const record = (await sales()).leads[0];
    expect(record.stage).toBe("invoiced");
    const invoice = (await (await actualFetch(`${origin}/api/payments/chief-of-staff`)).json()).orders[0];
    expect(invoice).toMatchObject({ amountCents: 29_900, state: "awaiting_payment" });
    expect(record.messages.at(-1).body).toContain(invoice.invoiceId);
    await page.getByLabel(`I approve this exact message to ${customer}.`).check();
    await page.getByRole("button", { name: "Approve and send email" }).click();
    await expect.poll(async () => (await sales()).leads[0].messages.at(-1).state).toBe("sent");
    expect(sends).toBe(2);
    expect(sentBodies[1]).toContain(invoice.invoiceId);
    expect((await post("/api/sales", { action: "draft-delivery", id: lead.id })).status).toBe(400);
    expect((await post("/api/payments/chief-of-staff", { action: "prepare-delivery", id: invoice.id })).status).toBe(400);
    expect((await post("/api/payments/chief-of-staff", {
      action: "confirm", id: invoice.id, statementId: "fixture-bank", amount: "298.00", date: "2026-12-06", confirmed: true,
    })).status).toBe(400);
    const settled = await post("/api/payments/chief-of-staff", {
      action: "confirm", id: invoice.id, statementId: "fixture-bank", amount: "299.00", date: "2026-12-06", confirmed: true,
    });
    expect(await settled.json()).toMatchObject({ state: "queued", jobId: invoice.invoiceId });
    const providerLedgerPath = path.join(home, "report-provider-fixture.json");
    type FixtureLedger = { invocations: Array<{ idempotencyKey: string; recipient: string; artifact: string }>;
      effects: Array<{ idempotencyKey: string; recipient: string; artifact: string; receipt: string }> };
    const readProviderLedger = (): FixtureLedger => fs.existsSync(providerLedgerPath)
      ? JSON.parse(fs.readFileSync(providerLedgerPath, "utf8")) as FixtureLedger
      : { invocations: [], effects: [] };
    let deliveryDb = new Database(path.join(home, "agents/chief-of-staff/bank-orders.db"));
    const pinnedArtifact = deliveryDb.prepare<[string], { catalogArtifact: string | null }>(
      "SELECT catalogArtifact FROM bank_report_orders WHERE id=?").get(invoice.id)?.catalogArtifact;
    expect(pinnedArtifact && JSON.parse(pinnedArtifact)).toEqual([{ sku: "ABC", beforeCents: 1000, afterCents: 1250 }]);
    const orderJobs = {
      enqueue: key => key,
      get: () => ({ state: "succeeded" as const, output: pinnedArtifact! }),
    };
    let fixtureOrders = createOrderStore(deliveryDb, "chief-of-staff", orderJobs);
    const fixtureConnector = {
      id: "fixture-report-mailbox",
      mode: "idempotent" as const,
      async deliver(input: { idempotencyKey: string; recipient: string; artifact: string }) {
        const ledger = readProviderLedger();
        ledger.invocations.push(input);
        const prior = ledger.effects.find(effect => effect.idempotencyKey === input.idempotencyKey);
        if (prior) {
          if (prior.recipient !== input.recipient || prior.artifact !== input.artifact) throw new Error("Fixture idempotency payload mismatch.");
          fs.writeFileSync(providerLedgerPath, JSON.stringify(ledger));
          return { receipt: prior.receipt };
        }
        ledger.effects.push({ ...input, receipt: "fixture-report-receipt-1" });
        fs.writeFileSync(providerLedgerPath, JSON.stringify(ledger));
        throw new Error("Fixture provider accepted the report and dropped the acknowledgement.");
      },
    };
    try {
      // Start from the queued paid order and let its delivery API pin the connector.
      await expect(fixtureOrders.deliver(invoice.id, fixtureConnector)).rejects.toThrow("dropped the acknowledgement");
      expect(fixtureOrders.get(invoice.id)).toMatchObject({ state: "delivering", connectorId: "fixture-report-mailbox" });
      const beforeOwnerRetry = await sales();
      expect(beforeOwnerRetry.orders[0].state).toBe("delivering");
      const projectedUncertainty = beforeOwnerRetry.orders[0].automaticDeliveryUncertain === true;
      expect(beforeOwnerRetry.leads[0].messages.some((message: { id: string }) => message.id.startsWith("delivery-"))).toBe(false);

      deliveryDb.close();
      await page.getByRole("button", { name: "Refresh" }).click();
      const leadSummary = page.locator(`#sales-${lead.id} > summary`);
      await expect.poll(async () => (await leadSummary.textContent() ?? "").includes("Delivery outcome unconfirmed"),
        { timeout: 5_000 }).toBe(true);
      const summaryText = await leadSummary.textContent() ?? "";
      const uiObservations = {
        projectedUncertainty,
        uncertainLabel: summaryText.includes("Delivery outcome unconfirmed"),
        prepareButton: await page.getByRole("button", { name: "Prepare verified report email" }).count(),
        sendButton: await page.getByRole("button", { name: "Approve and send email" }).count(),
      };
      const prepareAgain = await post("/api/sales", { action: "draft-delivery", id: lead.id, orderId: invoice.id });
      const prepareError = await prepareAgain.json() as { error?: string };
      // No Sales send exists here: the normal draft action is blocked before it can create one.
      expect({ uiObservations, prepareStatus: prepareAgain.status, prepareError: prepareError.error,
        providerEffects: readProviderLedger().effects.length }).toEqual({
        uiObservations: { projectedUncertainty: true, uncertainLabel: true, prepareButton: 0, sendButton: 0 },
        prepareStatus: 400,
        prepareError: "Could not complete the sales action. Check its saved state before retrying.",
        providerEffects: 1,
      });
      expect(sends).toBe(2);

      deliveryDb = new Database(path.join(home, "agents/chief-of-staff/bank-orders.db"));
      fixtureOrders = createOrderStore(deliveryDb, "chief-of-staff", orderJobs);
      await expect(fixtureOrders.deliver(invoice.id, fixtureConnector)).resolves.toMatchObject({ state: "delivered", deliveryReceipt: "fixture-report-receipt-1" });
      const recoveredLedger = readProviderLedger();
      expect(recoveredLedger.effects).toHaveLength(1);
      expect(recoveredLedger.invocations).toHaveLength(2);
      expect(new Set(recoveredLedger.invocations.map(input => input.idempotencyKey)).size).toBe(1);
    } finally {
      deliveryDb.close();
    }
    await expect.poll(async () => (await sales()).orders[0].state).toBe("delivered");
    const completedSales = await sales();
    const accepted = completedSales.leads[0].orderHistory[0];
    expect(accepted).toMatchObject({
      orderId: invoice.id,
      scope: expect.stringContaining("One supplier, two approved CSV exports"),
      acceptedInputHash: expect.any(String),
      inputFingerprint: expect.any(String),
      contractJson: JSON.stringify({ version: 2, supplier: "Fixture supplier", unit: "each", currency: "USD",
        before: { sku: "sku", price: "unit_price" }, after: { sku: "sku", price: "unit_price" }, rowLimit: 1000 }),
    });
    expect(completedSales.orders[0]).toMatchObject({
      id: invoice.id,
      jobId: invoice.invoiceId,
      catalogEvidence: {
        contractStatus: "available",
        objective: {
          id: "supplier-price-differences-v1",
          supplier: "Fixture supplier",
          unit: "each",
          currency: "USD",
          rowLimit: 1000,
          schema: ["sku", "beforeCents", "afterCents"],
        },
        inputFingerprint: expect.any(String),
        acceptedInputHash: expect.any(String),
        expectedArtifactSha256: expect.any(String),
        artifactSha256: expect.any(String),
        artifactStatus: "verified",
        expectedChangeCount: 1,
      },
    });
    expect(completedSales.orders[0].catalogEvidence.inputFingerprint).toBe(accepted.inputFingerprint);
    expect(completedSales.orders[0].catalogEvidence.acceptedInputHash).toBe(accepted.acceptedInputHash);
    await expect.poll(async () => page.getByRole("link", { name: `Open job ${invoice.invoiceId}` }).count()).toBe(1);
    expect(await page.getByText("Artifact check · Verified exact match", { exact: true }).count()).toBe(1);
    expect(await page.getByRole("link", { name: `Open job ${invoice.invoiceId}` }).getAttribute("href"))
      .toBe(`/jobs/chief-of-staff/${invoice.invoiceId}`);
    expect((await (await actualFetch(`${origin}/api/jobs/chief-of-staff/${invoice.invoiceId}`)).json()).state).toBe("succeeded");

    const orderDb = new Database(path.join(home, "agents/chief-of-staff/bank-orders.db"));
    try {
      orderDb.prepare("UPDATE bank_report_orders SET artifact=? WHERE id=?").run("[]", invoice.id);
    } finally { orderDb.close(); }
    expect((await sales()).orders[0].catalogEvidence).toMatchObject({ artifactStatus: "mismatch", expectedChangeCount: 1 });
    await page.getByRole("button", { name: "Refresh" }).click();
    await page.getByText("Artifact check · Mismatch (not verified)", { exact: true }).waitFor();
    await page.getByText("Expected comparison changes · 1", { exact: true }).waitFor();
    const changedContract = JSON.stringify({ ...JSON.parse(accepted.contractJson), unit: "case" });
    const contractDb = new Database(path.join(home, "agents/chief-of-staff/bank-orders.db"));
    try {
      contractDb.prepare("UPDATE bank_report_orders SET catalogContract=? WHERE id=?").run(changedContract, invoice.id);
    } finally { contractDb.close(); }
    expect((await sales()).orders[0].catalogEvidence).toMatchObject({ contractStatus: "mismatch", artifactStatus: "unavailable" });
    await page.getByRole("button", { name: "Refresh" }).click();
    await page.getByText("Objective · Accepted comparison contract mismatch (not verified)", { exact: true }).waitFor();
    await page.getByText("Artifact check · Accepted contract mismatch (not verified)", { exact: true }).waitFor();
    expect(sends).toBe(2);
    expect(withFinance(finance => finance.budget()).revenueCents).toBe(29_900);
    const secondLead = await (await post("/api/sales", { action: "add-lead", organization: "Second distributor",
      sourceUrl: "https://example.org/", evidence: "Fixture referral." })).json();
    const secondId = secondLead.lead.id;
    expect((await post("/api/sales", { action: "qualify", id: secondId, email: "other@example.org",
      consent: "Requested our offer.", approved: true })).status).toBe(200);
    const secondDraft = await (await post("/api/sales", { action: "draft", id: secondId })).json();
    expect((await post("/api/sales", { action: "send", id: secondDraft.id, approved: true })).status).toBe(400);
    expect((await sales()).leads.find((item: { id: string }) => item.id === secondId).messages[0].state).toBe("unconfirmed");
    expect((await post("/api/sales", { action: "send", id: secondDraft.id, approved: true })).status).toBe(400);
    expect(sends).toBe(3);
    sentLookupStatus = 403;
    expect((await post("/api/sales", { action: "check-sent", id: secondDraft.id })).status).toBe(400);
    expect(await gmailStatus()).toMatchObject({ state: "expired", email });
    expect(sends).toBe(3);
    sentLookupStatus = 200;
    expect((await post("/api/connectors", { action: "check-gmail" })).status).toBe(200);
    expect(await gmailStatus()).toMatchObject({ state: "connected", email });
    expect((await post("/api/sales", { action: "check-sent", id: secondDraft.id })).status).toBe(200);
    expect((await sales()).leads.find((item: { id: string }) => item.id === secondId).messages[0].state).toBe("sent");
    expect(sends).toBe(3);
    const thirdLead = await (await post("/api/sales", { action: "add-lead", organization: "Third distributor",
      sourceUrl: "https://example.com/", evidence: "Fixture referral." })).json();
    const thirdId = thirdLead.lead.id;
    expect((await post("/api/sales", { action: "qualify", id: thirdId, email: "third@example.com",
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
    expect(sends).toBe(4);
    expect((await post("/api/sales", { action: "send", id: thirdDraft.id, approved: true })).status).toBe(400);
    expect(sends).toBe(4);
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
}, 30_000);
