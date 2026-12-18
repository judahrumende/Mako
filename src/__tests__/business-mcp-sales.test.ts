import fs from "node:fs";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { closeSalesLead, recordBusinessInbound, salesOrderHistory } from "../sales.js";
import { fixtureContract } from "./fixtures/supplier-contract.js";
import { verifyFixtureTradingIdentity } from "./fixtures/trading-evidence.js";
import { confirmOperatingMandate, operatingMandate, type MandateTerms } from "../operating-mandate.js";
import { customerRecords } from "../customer-records.js";
import { growthWorkerActive, reserveGrowthWorker, reserveGrowthWorkerInTransaction } from "../commerce/growth-service.js";
import os from "node:os";
import path from "node:path";
import { chromium, type Locator } from "playwright";
import { expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { salesTick } from "../dashboard/sales-service.js";
import { withSalesLock } from "../dispatch-lock.js";
import { readBusinessThread, searchBusiness } from "../integrations/business-sales.js";
import { createConfiguredAgent, stateFile, loadAgent } from "../local-config.js";
import { agentDirectory } from "../fleet-paths.js";
import { JobStore } from "../state/jobs.js";
import { pauseFleet } from "../state/fleet-state.js";
import { createOpenRouter, OPENROUTER_MODEL } from "../inference/openrouter.js";
import { reviewWorkerProposal } from "../commerce/business-review.js";
import { prepareWorkerCreation, publishWorkerCreation, workerCreation } from "../worker-approval.js";
import { withFinance, withFinanceDatabase } from "../manual-finance.js";
import { growthAccounting } from "../growth-accounting.js";
import { recordFixtureOwnerPayout as recordOwnerPayout } from "./fixtures/owner-payout.js";
import { tools } from "./fixtures/business-tools.js";

// Notifications can cover controls while the page updates. Exercise the
// keyboard controls, which remain available when a toast overlaps the page.
async function activate(control: Locator) {
  await control.waitFor({ state: "visible" });
  await control.press("Enter");
}

async function check(control: Locator) {
  await control.waitFor({ state: "visible" });
  if (!await control.isChecked()) await control.press("Space");
  await expect.poll(() => control.isChecked()).toBe(true);
}

it.each(["legacy", "mandate", "withdrawal", "opt-out", "recovery", "unverified"])("gates discovery, inbox provisioning and approved mail on the shared allowance with %s authority", async mode => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-business-mcp-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const server = createDashboardServer();
  const actualFetch = globalThis.fetch;
  const key = "fixture-project-secret";
  const replacementKey = "fixture-replacement-secret";
  let replacementCharge: string | null = mode === "unverified" ? null : "0";
  let connections = 0;
  let rejectProject = false;
  let searches = 0;
  let searchResponse: unknown = { results: [
    { title: "Example distributor", url: "https://example.org/business", content: "Public business evidence." },
    { title: "Another source", url: "https://example.net/source" },
    { title: "Duplicate result", url: "https://example.net/source" },
  ] };
  let threadOffline = false;
  let backlog = false;
  const backlogPages: string[] = [];
  let incomplete = false;
  let inboxes = 0;
  let inboxLists = 0;
  let sends = 0;
  let threadRead = false;
  let revokeOnSend: (() => void) | undefined;
  let email = "";
  let signedId = "";
  let inboxExpiry = 0;
  let received = false;
  let uncertain = false;
  let accepted = false;
  let firstAt = "";
  let acceptanceAt = "";
  const messages: Record<string, unknown>[] = [];
  const customer = "buyer@example.net";
  const inbound = () => ({
    message_id: "<inquiry@example.net>", thread_id: "first-thread", labels: ["received"],
    from: customer, to: [email], subject: "Request a supplier audit",
    extracted_text: "Please send us information about the AUD $299 audit.", timestamp: firstAt,
  });
  let acceptedQuote = "";
  const acceptance = () => ({ ...inbound(), message_id: "<acceptance@example.net>",
    extracted_text: `I accept quote ${acceptedQuote}`, timestamp: acceptanceAt });
  const repeatReplies: ReturnType<typeof acceptance>[] = [];
  const receivedMessages = () => received ? [inbound(), ...(accepted ? [acceptance()] : []), ...repeatReplies] : [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return actualFetch(input, init);
    expect(url.origin).toBe("https://backend.composio.dev");
    expect([key, replacementKey]).toContain(new Headers(init?.headers).get("x-api-key"));
    if (url.pathname === "/api/v3.1/tool_router/session") {
      connections++;
      if (rejectProject) return new Response(null, { status: 401 });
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
    if (request.method === "tools/list") {
      if (threadRead || !received) revokeOnSend?.();
      threadRead = false;
      return response({ tools });
    }
    expect(request.method).toBe("tools/call");
    const { name, arguments: args } = request.params;
    const result = (data: unknown, charge: string | null = "0") => response({ content: [{ type: "text", text: JSON.stringify({
      successful: true, data: JSON.stringify(data), ...(charge === null ? {} : { instant_charge: { amount: charge, currency: "USD" } }),
    }) }] });
    if (name === "TAVILY_SEARCH") {
      searches++;
      expect(args.max_results).toBe(8);
      return result(searchResponse, "0.008");
    }
    if (name === "AGENT_MAIL_CREATE_INBOX") {
      inboxes++;
      expect(args.months).toBe(1);
      email = `${args.username}@composio.agentmail.to`;
      signedId = `${email}.fixture-signature`;
      inboxExpiry = Date.now() + 30 * 86400000;
      return result({ inbox_id: signedId, email }, "2");
    }
    if (name === "AGENT_MAIL_LIST_POD_INBOXES") {
      inboxLists++;
      expect(args.limit).toBe(100);
      return result({ inboxes: [{ inbox_id: signedId, email, deactivate_at: new Date(inboxExpiry).toISOString() }] }, replacementCharge);
    }
    expect(args.inbox_id).toBe(signedId);
    if (name === "AGENT_MAIL_EXTEND_INBOX") {
      expect(args.months).toBe(1);
      inboxExpiry += 30 * 86400000;
      return result({ inbox_id: signedId, email }, "2");
    }
    if (name === "AGENT_MAIL_LIST_MESSAGES") {
      if (args.labels.includes("sent")) return result({ messages: messages.filter(message => (message.labels as string[]).includes(args.labels[1])) });
      if (backlog) {
        backlogPages.push(args.page_token ?? "first");
        if (threadOffline) throw new Error("Inbox offline");
        if (args.page_token !== "older") return result({ messages: [inbound()], next_page_token: "older" });
        return result({ messages: repeatReplies });
      }
      return result({ messages: receivedMessages().slice(-args.limit) });
    }
    if (name === "AGENT_MAIL_GET_THREAD") {
      if (threadOffline) throw new Error("Fixture outage");
      threadRead = Boolean(revokeOnSend);
      return result({ messages: receivedMessages().filter(item => item.thread_id === args.thread_id).slice(-args.limit) });
    }
    if (name === "AGENT_MAIL_GET_MESSAGE" && incomplete) return result({ message_id: args.message_id });
    if (name === "AGENT_MAIL_GET_MESSAGE") return result(args.message_id === inbound().message_id
      ? inbound() : args.message_id === acceptance().message_id ? acceptance() : [...repeatReplies, ...messages].find(item => item.message_id === args.message_id));
    if (name === "AGENT_MAIL_REPLY_TO_MESSAGE" || name === "AGENT_MAIL_SEND_MESSAGE") {
      sends++;
      expect(args.to).toEqual(name === "AGENT_MAIL_REPLY_TO_MESSAGE" ? customer : [customer]);
      expect(args.cc).toBeUndefined();
      expect(args.bcc).toBeUndefined();
      const message = {
        message_id: `<sent-${sends}@example.net>`, thread_id: "first-thread", labels: ["sent", ...args.labels],
        from: email, to: [customer], subject: args.subject ?? "Re: Request a supplier audit", text: args.text,
      };
      messages.push(message);
      if (uncertain) throw new Error("Fixture connection interrupted after send");
      return result(message, "0.002");
    }
    throw new Error(`Unexpected fixture tool ${name}`);
  });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    await createConfiguredAgent({ id: "chief-of-staff", name: "Chief of Staff", instructions: "Review incoming enquiries.", openRouterKey: "fixture-model" });
    withFinance(finance => finance.saveBank({ name: "Fixture Business", bsb: "123456", accountNumber: "123456789" }));
    const identity = { name: "Fixture Business", abn: "51824753556", contact: "fixture@example.net", gst: "not-registered", approved: true };
    withFinance(finance => finance.saveBusinessIdentity(identity));
    verifyFixtureTradingIdentity(identity);
    withFinance(finance => finance.saveBudget({ seedCents: 2000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 }));
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected local listener.");
    const origin = `http://127.0.0.1:${address.port}`;
    const chiefAction = (action: "pause" | "resume") => actualFetch(`${origin}/api/agents/chief-of-staff/${action}`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: "{}",
    });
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
    const revise = (changes: Partial<MandateTerms>) => {
      const { current, policyVersion } = operatingMandate();
      confirmOperatingMandate({ policyVersion, expectedRevision: current?.revision ?? 0, confirm: true,
        terms: { research: true, supplierAudits: true, manageTeams: true, customerReplies: true,
          openAi: true, tavily: true, agentMail: true, inboundOnly: true,
          monthlyAudCents: 5000, monthlyUsdCents: 1000, reserveAudCents: 0, growthPercent: 30, ...changes } });
    };
    const readiness = async () => (await actualFetch(`${origin}/api/workspace-readiness`)).json();
    const health = async () => (await readiness()).connections;
    const deliveryReady = async () => (await readiness()).capabilities.delivery.checks
      .some((item: { source: string; reason: string | null }) => item.source === "Settled delivery draft" && !item.reason);
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(15000);
    const refreshSales = async () => {
      await activate(page.getByRole("button", { name: "Refresh", exact: true }));
      await expect.poll(() => page.locator("#sales-status").textContent(), { timeout: 15000 }).toBe("Saved.");
    };
    await page.route("**/*", route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
    await page.goto(`${origin}/work?view=sales`);
    await page.getByLabel("Composio project API key").fill(key);
    await activate(page.getByRole("button", { name: "Connect business tools" }));
    // Connecting reloads the sales panel. Wait for that render and open the
    // allowance disclosure if it is collapsed before interacting with it.
    await page.locator("#sales-status").getByText("Saved.", { exact: true }).waitFor({ timeout: 15000 });
    const allowancePanel = page.locator("details").filter({ has: page.getByText("Market and spending allowance", { exact: true }) }).last();
    await allowancePanel.waitFor({ timeout: 15000 });
    if (!await allowancePanel.evaluate(element => (element as HTMLDetailsElement).open)) {
      await activate(allowancePanel.locator("summary").first());
    }
    await page.getByLabel("Total approved business tool allowance (USD)").waitFor({ timeout: 15000 });
    expect(connections).toBe(1);
    expect(await health()).toMatchObject({
      search: { provider: "Tavily", state: "unverified" },
      mailbox: { provider: "AgentMail", state: "unconfigured" },
    });
    expect((await post({ action: "provision-business-inbox", approved: true })).status).toBe(400);
    expect(inboxes).toBe(0);
    await page.getByLabel("Total approved business tool allowance (USD)").fill("2.50");
    await check(page.getByLabel("Enable one public search per UTC day"));
    await check(page.getByLabel("I approve the allowance and published tool rates."));
    await activate(page.getByRole("button", { name: "Save business tool allowance" }));
    await expect.poll(async () => (await state()).business.allowanceMills).toBe(2500);
    await expect.poll(async () => page.locator("#sales-status").textContent()).toBe("Saved.");
    await page.getByLabel("Hypothesis", { exact: true }).fill("Australia: supplier price audit");
    await page.getByLabel("Conservative AUD cents per USD 1").fill("160");
    await page.getByLabel("Dated exchange-rate evidence").fill("Fixture verified conversion");
    await check(page.getByLabel("I approve this 14-day test and the existing spending allowance."));
    await activate(page.getByRole("button", { name: "Start demand test" }));
    await expect.poll(async () => (await state()).search.demandTest?.hypothesis).toBe("Australia: supplier price audit");
    await salesTick();
    await post({ action: "discover" });
    expect(searches).toBe(1);
    expect((await health()).search).toMatchObject({ state: "verified", lastSuccessAt: expect.any(Number) });
    expect((await state()).leads[0]).toMatchObject({ stage: "found", email: null });
    expect(await (await actualFetch(`${origin}/api/chief/overview`)).json()).toMatchObject({
      searchStatus: { state: "complete" },
      sources: expect.arrayContaining([
        { title: "Example distributor", url: "https://example.org/business", snippet: "Public business evidence." },
        { title: "Another source", url: "https://example.net/source", snippet: "" },
      ]),
    });
    const chiefPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await chiefPage.route("**/*", route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
    await chiefPage.goto(`${origin}/chief?new=1`);
    await activate(chiefPage.locator("#chief-card-open"));
    await activate(chiefPage.locator("#chief-sources summary").filter({ hasText: "2 results" }));
    await chiefPage.locator("#chief-sources").getByText("Public business evidence.", { exact: true }).waitFor();
    expect(await chiefPage.locator("#chief-sources").getByRole("link", { name: /^Open source:/ }).count()).toBe(2);
    expect(await chiefPage.locator("#chief-sources").locator('a[href="https://example.org/business"]').count()).toBe(1);
    await chiefPage.locator("#chief-sources").getByText("No excerpt provided.", { exact: true }).waitFor();
    const recordedOverview = await (await actualFetch(`${origin}/api/chief/overview`)).json();
    let disconnected = false;
    await chiefPage.route(`${origin}/api/chief/overview`, route => disconnected ? route.abort() : route.fulfill({
      json: { ...recordedOverview, searchStatus: { ...recordedOverview.searchStatus, state: "running" } },
    }));
    await chiefPage.reload();
    await activate(chiefPage.locator("#chief-card-open"));
    await activate(chiefPage.locator("#chief-sources details[data-active=true] > summary"));
    disconnected = true;
    await chiefPage.locator("#chief-sources details[data-active=false]").waitFor();
    expect(await chiefPage.locator("#chief-status").textContent()).toBe("Status unavailable");
    expect(await chiefPage.locator("#chief-sources details").evaluate(details => details.open)).toBe(true);
    expect(await chiefPage.locator("#chief-sources").getByRole("link", { name: /^Open source:/ }).count()).toBe(2);
    await chiefPage.close();
    expect(searches).toBe(1);
    await refreshSales();
    await check(page.getByLabel("I approve the one-month inbox charge."));
    await activate(page.getByRole("button", { name: "Create inbox for US$2" }));
    await expect.poll(async () => (await state()).business.mailboxPending).toBe(true);
    const beforeRecovery = (await state()).business;
    pauseFleet(true);
    expect((await post({ action: "recover-business-inbox" })).status).toBe(200);
    pauseFleet(false);
    expect((await state()).business).toMatchObject({ email, expiresAt: inboxExpiry, mailboxActive: true, pending: null,
      unreportedReadCalls: beforeRecovery.unreportedReadCalls + Number(replacementCharge === null), reservedMills: beforeRecovery.reservedMills });
    expect(inboxes).toBe(1);
    const previousLists = inboxLists;
    revokeOnSend = () => pauseFleet(true);
    expect((await post({ action: "connect-business", key: replacementKey })).status).toBe(403);
    expect(inboxLists).toBe(previousLists);
    revokeOnSend = undefined;
    pauseFleet(false);
    expect((await post({ action: "provision-business-inbox", approved: true })).status).toBe(400);
    received = true;
    firstAt = new Date().toISOString();
    expect((await post({ action: "check-replies" })).status).toBe(200);
    expect((await post({ action: "check-replies" })).status).toBe(200);
    const mailbox = (await health()).mailbox;
    expect(mailbox).toMatchObject({ state: "verified", lastSuccessAt: expect.any(Number) });
    expect(JSON.stringify(await health())).not.toContain(signedId);
    const current = await state();
    const lead = current.leads.find((item: { enquiry: unknown }) => item.enquiry);
    expect(lead.stage).toBe("found");
    expect(lead.enquiry.from).toBe(customer);
    expect(current.leads.filter((item: { enquiry: unknown }) => item.enquiry)).toHaveLength(1);
    expect((await post({ action: "qualify", requestedAt: Date.parse(firstAt), id: lead.id, email: customer, consent: "Customer requested information", approved: false })).status).toBe(400);
    expect((await post({ action: "qualify", requestedAt: Date.parse(firstAt), id: lead.id, email: customer, consent: "Customer requested information", approved: true })).status).toBe(200);
    const draft = await (await post({ action: "draft", id: lead.id, dueDate: "2027-01-15" })).json();
    if (mode !== "legacy") revise({});
    if (mode === "unverified") {
      await expect(withSalesLock(home, lease => searchBusiness(lease, "Australia"))).rejects.toThrow(/revision 1.*USD headroom/);
      expect(searches).toBe(1);
      expect((await state()).business.reservedMills).toBe(2008);
      return;
    }
    expect((await post({ action: "send", id: draft.id, approved: false })).status).toBe(400);
    expect(sends).toBe(0);
    expect((await post({ action: "record-demand-evidence", kind: "conversation", leadId: lead.id,
      evidence: "Buyer requested the fixed scope and has a pending supplier update.", approved: true })).status).toBe(200);
    expect((await state()).experiments[0].conversations).toBe(1);
    if (mode === "recovery") {
      threadOffline = backlog = true;
      expect((await post({ action: "check-replies" })).status).toBe(400);
      threadOffline = false;
      repeatReplies.push({ ...inbound(), message_id: "<withdraw@example.net>", thread_id: "another-thread", extracted_text: "STOP" });
      const send = () => post({ action: "send", id: draft.id, approved: true, qualifiedQuote: true });
      const interrupted = (await state()).business.unmatchedReservations;
      expect(interrupted).toMatchObject([{ category: "email", reservedMills: 0 }]);
      expect((await send()).status).toBe(400);
      expect(backlogPages).toEqual(["first"]);
      expect(sends).toBe(0);
      expect((await post({ action: "match-business-cost", approved: true, currency: "USD",
        reference: interrupted[0].reference, actualMills: 0, statementLine: "fixture-backlog-outage" })).status).toBe(200);
      expect((await send()).status).toBe(400);
      expect(backlogPages).toEqual(["first", "first"]);
      expect(sends).toBe(0);
      incomplete = true;
      expect((await send()).status).toBe(400);
      expect(backlogPages.at(-1)).toBe("older");
      expect((await state()).leads.find((item: { id: string }) => item.id === lead.id)).toMatchObject({ stage: "qualified" });
      expect(sends).toBe(0);
      incomplete = false;
      expect((await send()).status).toBe(400);
      expect(sends).toBe(0);
      expect(backlogPages).toEqual(["first", "first", "older", "older"]);
      expect((await state()).leads.find((item: { id: string }) => item.id === lead.id)).toMatchObject({ stage: "declined" });
      expect((await state()).business).toMatchObject({ reservedMills: 2008, pending: null, unmatchedReservations: [] });
      return;
    }
    if (mode === "withdrawal" || mode === "opt-out") {
      revokeOnSend = () => {
        if (mode === "withdrawal") closeSalesLead(lead.id);
        else recordBusinessInbound("second-team@example.org", {
          id: "withdrawn", threadId: "another-thread", from: customer,
          subject: "Permission", text: "STOP", receivedAt: Date.now(),
        });
      };
      const denied = await post({ action: "send", id: draft.id, approved: true, qualifiedQuote: true });
      expect(await denied.text()).toMatch(/permission/i);
      expect(sends).toBe(0);
      const after = await state();
      expect(after.business.pending).toBeNull();
      const contact = after.leads.find((item: { id: string }) => item.id === lead.id);
      expect(contact).toMatchObject({ stage: "declined", messages: [{ state: "draft", permission: null }] });
      expect((await post({ action: "send", id: draft.id, approved: true })).status).toBe(400);
      expect(sends).toBe(0);
      return;
    }
    if (mode === "mandate") {
      revise({ customerReplies: false });
      const denied = await post({ action: "send", id: draft.id, approved: true, qualifiedQuote: true });
      expect(await denied.text()).toMatch(/mandate revision 2.*reply to buyers/i);
      expect(sends).toBe(0);
      expect((await state()).experiments[0].offers).toBe(0);
      revise({});
      const beforeSend = (await state()).business.reservedMills;
      revokeOnSend = () => {
        revokeOnSend = undefined;
        revise({ agentMail: false });
      };
      const stopped = await post({ action: "send", id: draft.id, approved: true, qualifiedQuote: true });
      expect(await stopped.text()).toMatch(/mandate revision 4.*AgentMail/);
      expect(sends).toBe(0);
      expect((await state()).business).toMatchObject({ reservedMills: beforeSend, pending: null });
      revise({});
    }
    uncertain = true;
    expect((await post({ action: "send", id: draft.id, approved: true, qualifiedQuote: true })).status).toBe(400);
    expect((await post({ action: "send", id: draft.id, approved: true })).status).toBe(400);
    expect(sends).toBe(1);
    const interrupted = (await health()).mailbox;
    expect(interrupted.state).toBe("unavailable");
    expect(interrupted.lastSuccessAt).toBeGreaterThanOrEqual(mailbox.lastSuccessAt);
    expect((await chiefAction("pause")).status).toBe(200);
    expect((await post({ action: "check-sent", id: draft.id })).status).toBe(200);
    expect((await post({ action: "check-sent", id: draft.id })).status).toBe(400);
    expect(sends).toBe(1);
    expect((await post({ action: "check-replies" })).status).toBe(403);
    expect((await post({ action: "connect-business", key: replacementKey })).status).toBe(403);
    expect(inboxLists).toBe(previousLists);
    expect((await chiefAction("resume")).status).toBe(200);
    expect.soft((await health()).mailbox).toMatchObject({ state: "verified", source: "Mail request" });
    const final = await state();
    expect(final.leads.find((item: { id: string }) => item.id === lead.id).messages[0].state).toBe("sent");
    expect(final.business.pending).toBeNull();
    expect(final.business.reservedMills).toBe(2010);
    expect(final.business.reportedMills).toBe(2008);
    expect(final.experiments[0]).toMatchObject({ offers: 1, accepted: 0, paidCustomers: 0 });
    expect(JSON.stringify(final)).not.toContain(key);
    expect(JSON.stringify(final)).not.toContain(signedId);
    expect(fs.statSync(path.join(home, "business-mcp.json")).mode & 0o077).toBe(0);
    uncertain = false;
    acceptedQuote = draft.id;
    accepted = true;
    acceptanceAt = new Date().toISOString();
    await post({ action: "check-replies" });
    expect((await state()).leads.find((item: { id: string }) => item.id === lead.id).replies).toHaveLength(1);
    const initialTerms = { action: "invoice", id: lead.id, replyId: acceptance().message_id, contract: fixtureContract,
      approved: true, approvedFiles: true, beforeName: "old.csv", afterName: "new.csv",
      before: "sku,unit_price\nABC,10.00", after: "sku,unit_price\nABC,12.50" };
    const invoice = await (await post(initialTerms)).json();
    expect(invoice).toMatchObject({
      state: "awaiting_payment",
      amountCents: 29900,
      currency: "AUD",
      gstCents: 0,
      dueDate: "2027-01-15",
      paymentRoute: "bank",
    });
    const retry = await (await post(initialTerms)).json();
    expect(retry).toMatchObject({
      id: invoice.id,
      invoiceId: invoice.invoiceId,
      amountCents: invoice.amountCents,
      currency: "AUD",
      gstCents: 0,
      dueDate: "2027-01-15",
      paymentRoute: "bank",
    });
    const changedDate = await post({ ...initialTerms, dueDate: "2027-01-16" });
    expect(changedDate.status).toBe(400);
    expect(await changedDate.text()).toMatch(/due date differs/i);
    expect((await state()).leads.find((item: { id: string }) => item.id === lead.id)
      .messages.filter((message: { kind: string }) => message.kind === "invoice")).toHaveLength(1);
    const legacyInvoice = new Database(path.join(home, "sales.db"));
    const savedTax = legacyInvoice.prepare("SELECT gstCents FROM sales_orders WHERE orderId=?").get(invoice.id) as { gstCents: number | null };
    const savedDraft = legacyInvoice.prepare("SELECT body,paymentRoute FROM sales_messages WHERE orderId=? AND kind='invoice'").get(invoice.id) as {
      body: string; paymentRoute: "bank" | "card" | null;
    };
    try {
      legacyInvoice.prepare("UPDATE sales_orders SET gstCents=NULL WHERE orderId=?").run(invoice.id);
      legacyInvoice.prepare("UPDATE sales_messages SET body=replace(body,'Bank: Westpac\n',''),paymentRoute=NULL WHERE orderId=? AND kind='invoice'").run(invoice.id);
      const legacyRetry = await (await post(initialTerms)).json();
      expect(legacyRetry).toMatchObject({
        id: invoice.id, invoiceId: invoice.invoiceId, gstCents: null, dueDate: "2027-01-15", paymentRoute: null,
      });
      expect((await state()).leads.find((item: { id: string }) => item.id === lead.id)
        .messages.filter((message: { kind: string }) => message.kind === "invoice")).toHaveLength(1);
    } finally {
      legacyInvoice.prepare("UPDATE sales_orders SET gstCents=? WHERE orderId=?").run(savedTax.gstCents, invoice.id);
      legacyInvoice.prepare("UPDATE sales_messages SET body=?,paymentRoute=? WHERE orderId=? AND kind='invoice'")
        .run(savedDraft.body, savedDraft.paymentRoute, invoice.id);
      legacyInvoice.close();
    }
    expect((await state()).experiments[0]).toMatchObject({ offers: 1, accepted: 1, paidCustomers: 0 });
    const invoiceDraft = (await state()).leads.find((item: { id: string }) => item.id === lead.id).messages.at(-1);
    const thread = () => withSalesLock(home, lease => readBusinessThread(lease, "first-thread", () => {}));
    const outage = async (statementLine: string) => {
      threadOffline = true;
      await expect(thread()).rejects.toThrow();
      threadOffline = false;
      expect((await health()).mailbox.state).toBe("unavailable");
      const interrupted = (await state()).business.unmatchedReservations.at(-1);
      expect(interrupted).toMatchObject({ category: "email", reservedMills: 0 });
      await expect(thread()).rejects.toThrow();
      expect((await post({ action: "match-business-cost", approved: true, currency: "USD",
        reference: interrupted.reference, actualMills: 0, statementLine })).status).toBe(200);
    };
    await outage("fixture-outage-1");
    await thread();
    expect.soft((await health()).mailbox.state).toBe("verified");
    await outage("fixture-outage-2");
    expect((await post({ action: "send", id: invoiceDraft.id, approved: true })).status).toBe(200);
    expect.soft((await health()).mailbox).toMatchObject({ state: "verified", source: "Mail send" });
    expect((await post({ action: "draft-delivery", id: lead.id })).status).toBe(400);
    expect(await deliveryReady()).toBe(false);
    expect((await payment({ action: "confirm", id: invoice.id, statementId: "fixture-bank", amount: "298.00", date: "2026-12-06", confirmed: true })).status).toBe(400);
    expect((await payment({ action: "confirm", id: invoice.id, statementId: "fixture-bank", amount: "299.00", date: "2026-12-06", confirmed: true })).status).toBe(200);
    const delivery = await (await post({ action: "draft-delivery", id: lead.id })).json();
    expect(delivery.body).toContain("ABC,10.00,12.50");
    expect(await deliveryReady()).toBe(true);
    uncertain = true;
    expect((await post({ action: "send", id: delivery.id, approved: true })).status).toBe(400);
    uncertain = false;
    expect(sends).toBe(3);
    expect(await deliveryReady()).toBe(false);
    const [approved] = (await state()).leads.find((item: { id: string }) => item.id === lead.id).orderHistory;
    const mismatched = new Database(path.join(home, "sales.db"));
    try {
      mismatched.prepare("UPDATE sales_orders SET inputFingerprint=? WHERE orderId=?").run("other-approved-inputs", invoice.id);
    } finally { mismatched.close(); }
    expect((await post({ action: "check-sent", id: delivery.id })).status).toBe(400);
    expect((await state()).orders[0].state).not.toBe("delivered");
    const legacy = new Database(path.join(home, "sales.db"));
    legacy.pragma("foreign_keys = OFF");
    legacy.exec("ALTER TABLE sales_messages DROP COLUMN orderId; ALTER TABLE sales_messages DROP COLUMN repeatOffer; DROP TABLE sales_orders");
    legacy.close();
    expect(salesOrderHistory()).toEqual([{ leadId: lead.id, orderId: invoice.id, replyId: acceptance().message_id, kind: "audit", period: null }]);
    const buyer = customerRecords({ kind: "customer", leadId: lead.id, email: customer });
    const keyForBuyer = { leadId: lead.id, orderId: invoice.id };
    await expect(buyer.order(keyForBuyer)).rejects.toThrow("Record unavailable");
    expect((await post({ ...initialTerms, after: "sku,unit_price\nABC,13.00" })).status).toBe(400);
    const unverified = await post({ ...initialTerms, before: "sku,unit_price\nABC,10" });
    expect(unverified.status).toBe(400);
    expect(await unverified.json()).toMatchObject({ error: expect.stringMatching(/review/i) });
    expect((await post(initialTerms)).status).toBe(400);
    const restored = new Database(path.join(home, "sales.db"));
    try {
      restored.prepare("UPDATE sales_orders SET inputFingerprint=?,contractJson=?,sourceDigest=? WHERE orderId=?")
        .run(approved.inputFingerprint, approved.contractJson, approved.sourceDigest, invoice.id);
    } finally { restored.close(); }
    const reconcile = await post({ action: "check-sent", id: delivery.id });
    expect(reconcile.status, await reconcile.text()).toBe(200);
    await expect(buyer.order(keyForBuyer)).resolves.toMatchObject({ state: "delivered", inputFingerprint: invoice.catalog.inputFingerprint });
    expect((await state()).orders[0].state).toBe("delivered");
    expect((await post({ action: "send", id: delivery.id, approved: true })).status).toBe(400);
    expect(sends).toBe(3);
    expect(withFinance(finance => finance.budget()).revenueCents).toBe(29900);
    expect((await state()).orders).toMatchObject([{ id: invoice.id, state: "delivered" }]);
    const appendReply = async (id: string, text: string) => {
      await new Promise(resolve => setTimeout(resolve, 10));
      repeatReplies.push({ ...acceptance(), message_id: id, extracted_text: text, timestamp: new Date().toISOString() });
      const r = await post({ action: "check-replies" });
      expect(r.status, await r.text()).toBe(200);
    };
    await appendReply("<repeat-request@example.net>", "Please quote one prepaid monitoring month.");
    await refreshSales();
    const card = page.locator(`[data-lead-id="${lead.id}"]`);
    await expect.poll(async () => await card.getByText("Prepare a repeat offer", { exact: true }).count()).toBe(1);
    if (!await card.evaluate(node => (node as HTMLDetailsElement).open)) await activate(card.locator(":scope > summary"));
    const repeatPanel = card.locator("summary").filter({ hasText: "Prepare a repeat offer" });
    await activate(repeatPanel);
    const offerForm = card.locator("form").filter({ has: page.getByRole("button", { name: "Prepare repeat offer draft" }) });
    await offerForm.locator("select[name=offer]").selectOption("monitoring");
    await offerForm.getByLabel("Monitoring month (UTC)").fill("2026-12");
    await check(offerForm.getByLabel("The buyer requested another offer."));
    await activate(offerForm.getByRole("button", { name: "Prepare repeat offer draft" }));
    await expect.poll(async () => (await state()).leads.find((item: { id: string }) => item.id === lead.id).messages.at(-1).repeatOffer).toBeTruthy();
    const offerDraft = await (await post({ action: "draft-repeat", id: lead.id, offer: "monitoring", period: "2026-12", approved: true, dueDate: "2027-01-15" })).json();
    expect((await post({ action: "set-quote-due-date", id: lead.id, draftId: offerDraft.id, dueDate: "2027-01-15" })).status).toBe(200);
    expect(offerDraft.body).toContain("249.00");
    if (mode === "mandate") {
      const denied = await post({ action: "send", id: offerDraft.id, approved: true });
      expect(await denied.text()).toMatch(/mandate revision 5.*AUD 299/);
      expect(sends).toBe(3);
      const db = new Database(stateFile(agentDirectory("chief-of-staff")));
      try {
        const model = createOpenRouter({ db, apiKey: "fixture", dailyLimitNanos: 10_000_000_000,
          lifetimeLimitNanos: 10_000_000_000, requestCeilingNanos: 7_980_000_000,
          transport: async () => Response.json({ id: "fixture", model: OPENROUTER_MODEL,
            usage: { prompt_tokens: 100, completion_tokens: 20, cost: 7.98 },
            choices: [{ message: { content: "Done" }, finish_reason: "stop" }] }) });
        await model.chat([{ role: "user", content: "Prepare local notes" }]);
      } finally { db.close(); }
      await expect(withSalesLock(home, lease => searchBusiness(lease, "Australia"))).rejects.toThrow(/revision 5.*USD/);
      expect(searches).toBe(1);
      return;
    }
    expect((await post({ action: "send", id: offerDraft.id, approved: true })).status).toBe(200);
    await appendReply("<repeat-accept@example.net>", `I accept quote ${offerDraft.id}`);
    const monitoring = { ...initialTerms, offer: "monitoring", period: "2026-12", replyId: "<repeat-accept@example.net>" };
    expect((await post(monitoring)).status).toBe(400);
    const freshMonitoring = { ...monitoring, before: "sku,unit_price\nABC,12.50", after: "sku,unit_price\nABC,13.50" };
    const second = await (await post(freshMonitoring)).json();
    expect(second).toMatchObject({ amountCents: 24900, state: "awaiting_payment" });
    expect(second.id).not.toBe(invoice.id);
    expect((await (await post(freshMonitoring)).json()).id).toBe(second.id);
    expect((await post({ ...freshMonitoring, period: "2027-01" })).status).toBe(400);
    expect((await post({ action: "draft-delivery", id: lead.id })).status).toBe(400);
    expect((await post({ action: "draft-delivery", id: lead.id, orderId: second.id })).status).toBe(400);
    const secondInvoiceDraft = (await state()).leads.find((item: { id: string }) => item.id === lead.id).messages.at(-1);
    expect(secondInvoiceDraft.orderId).toBe(second.id);
    expect((await post({ action: "send", id: secondInvoiceDraft.id, approved: true })).status).toBe(200);
    expect((await payment({ action: "confirm", id: second.id, statementId: "second-bank", amount: "249.00", date: "2026-12-01", confirmed: true })).status).toBe(200);
    const secondDelivery = await (await post({ action: "draft-delivery", id: lead.id, orderId: second.id })).json();
    expect(secondDelivery).toMatchObject({ orderId: second.id });
    expect(secondDelivery.body).toContain("ABC,12.50,13.50");
    expect((await post({ action: "send", id: secondDelivery.id, approved: true })).status).toBe(200);
    expect((await state()).orders.filter((order: { state: string }) => order.state === "delivered")).toHaveLength(2);
    expect((await state()).leads.filter((item: { email: string }) => item.email === customer)).toHaveLength(1);
    expect(salesOrderHistory()).toHaveLength(2);
    const history = await (await actualFetch(`${origin}/api/sales?history=${lead.id}`)).json();
    expect(history.contacts).toMatchObject([{ email: customer, orders: [
      { orderId: invoice.id, offer: "audit", amountCents: 29900 },
      { orderId: second.id, offer: "monitoring", period: "2026-12", amountCents: 24900 },
    ] }]);
    expect(history.contacts[0].quotes).toContainEqual(expect.objectContaining({ kind: "repeat", state: "sent" }));
    expect(await state()).toMatchObject({ customers: 0 });
    expect(withFinance(finance => finance.budget()).revenueCents).toBe(54800);
    withFinance(finance => finance.saveBudget({ seedCents: 2000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 }));
    expect(await (await growth()).json()).toMatchObject({ stage: 1, acceptedCents: 0, growthAvailableCents: 0 });
    await page.goto(`${origin}/finance?tab=growth`);
    const firstAcceptance = page.locator("summary").filter({ hasText: `Record acceptance · ${invoice.invoiceId} ·` });
    await activate(firstAcceptance);
    const acceptForm = page.locator("form").filter({ has: page.getByRole("button", { name: "Record accepted delivery" }) }).filter({ visible: true });
    await acceptForm.getByLabel("Stable organization identifier").fill("fixture-distributor");
    await acceptForm.getByLabel("Customer acceptance evidence").fill("Fixture buyer confirmed report was correct.");
    await acceptForm.getByLabel("Actual direct cash cost (AUD cents)").fill("1000");
    await acceptForm.getByLabel("Actual GST included in original invoice (AUD cents, 0 if none)").fill("0");
    await acceptForm.getByLabel("Original invoice GST evidence").fill("Fixture original invoice not GST registered.");
    await check(acceptForm.getByLabel("I confirm these records and this exact action."));
    await activate(acceptForm.getByRole("button", { name: "Record accepted delivery" }));
    await expect.poll(async () => (await (await growth()).json()).acceptedCents).toBe(29900);
    expect((await growth({ action: "accept", id: second.id, customerId: "different-organization",
      evidence: "Fixture proof", deliveryCostCents: 1000, approved: true })).status).toBe(400);
    expect((await growth({ action: "accept", id: second.id, customerId: "fixture-distributor",
      evidence: "Fixture proof", deliveryCostCents: 1000, approved: true })).status).toBe(200);
    const reviewCharges = () => growth({ action: "reconcile", evidence: "Fixture charges and bank statement", cashExpensesCents: 2000,
      laborCents: 3000, holdsCents: 5000, otherCommitmentsCents: 0, usdRateCents: 160, approved: true });
    expect((await reviewCharges()).status).toBe(400);
    const unmatched = (await state()).business.unmatchedReservations;
    expect(unmatched).toMatchObject([{ category: "email", reservedMills: 2 }, { category: "email", reservedMills: 2 }]);
    const charge = { action: "match-business-cost", approved: true, reference: unmatched[0].reference,
      statementLine: "fixture-1", currency: "USD", actualMills: 2, creditMills: 1 };
    expect((await post({ ...charge, approved: false })).status).toBe(400);
    expect((await post({ ...charge, currency: "AUD" })).status).toBe(400);
    expect((await post(charge)).status).toBe(200);
    expect((await post(charge)).status).toBe(400);
    expect((await post({ ...charge, reference: unmatched[1].reference })).status).toBe(400);
    expect((await reviewCharges()).status).toBe(400);
    expect((await post({ ...charge, reference: unmatched[1].reference, statementLine: "fixture-2" })).status).toBe(200);
    expect((await state()).business).toMatchObject({ unreportedCalls: 0, statementMills: 4, creditMills: 2,
      emailCosts: { statementMills: 4, creditMills: 2 }, research: { statementMills: 0, creditMills: 0 } });
    expect((await reviewCharges()).status).toBe(200);
    expect(await (await growth()).json()).toMatchObject({ stage: 2, customers: 1, acceptedCents: 54800,
      contributionCents: 49800, productPreorderReady: false, softwareReady: false, reconciled: true });
    expect((await state()).experiments[0].paidCustomers).toBe(1);
    const correctionDeadline = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
    const agreementEvidence = `Buyer agreed to the corrected comparison by ${correctionDeadline}.`;
    const outcome = { action: "record-outcome", id: lead.id, orderId: second.id, requestId: "fixture-correction",
      kind: "correction", evidence: "Buyer requested a correction.", minutes: 10, approved: true,
      correctionDeadline, agreementEvidence };
    expect((await post({ ...outcome, requestId: "missing-correction-agreement",
      correctionDeadline: undefined, agreementEvidence: undefined })).status).toBe(400);
    expect((await post(outcome)).status).toBe(200);
    expect((await post(outcome)).status).toBe(200);
    expect((await state()).outcomes).toHaveLength(1);
    expect((await (await growth()).json()).customerCorrections).toBe(1);
    const correctionRequest = { action: "draft-correction", id: lead.id, orderId: second.id,
      evidence: "Buyer approved the corrected price list.", approved: true, approvedFiles: true, beforeName: "old.csv", afterName: "new.csv",
      before: "sku,unit_price\nABC,12.50", after: "sku,unit_price\nABC,13.25" };
    const originalCorrection = await (await post(correctionRequest)).json();
    expect(originalCorrection.body).toContain("ABC,12.50,13.25");
    expect(originalCorrection).toMatchObject({
      kind: "correction",
      correctionVersion: expect.stringMatching(/^[a-f0-9]{32}$/),
      correctionDeadline,
      agreementEvidence,
    });
    expect(originalCorrection.body).toContain(`Corrected comparison version ${originalCorrection.correctionVersion}`);
    expect(originalCorrection.body).toContain(`Correction deadline: ${correctionDeadline}`);
    expect((await post({ ...outcome, requestId: "fixture-correction-revision-2",
      evidence: "Buyer clarified the same correction request." })).status).toBe(200);
    let corrected = await (await post(correctionRequest)).json();
    expect(corrected.correctionVersion).not.toBe(originalCorrection.correctionVersion);
    const correctionHistory = new Database(path.join(home, "sales.db"));
    try {
      expect(correctionHistory.prepare("SELECT revision,predecessorRevision,agreementText,deadline,agreementEvidence FROM sales_correction_history WHERE orderId=? ORDER BY createdAt,rowid")
        .all(second.id)).toMatchObject([
        {
          revision: originalCorrection.correctionVersion, predecessorRevision: null,
          agreementText: expect.stringContaining("Monitoring (2026-12, UTC)"),
          deadline: correctionDeadline, agreementEvidence,
        },
        {
          revision: corrected.correctionVersion, predecessorRevision: originalCorrection.correctionVersion,
          deadline: correctionDeadline,
        },
      ]);
    } finally { correctionHistory.close(); }
    expect((await state()).leads.find((item: { id: string }) => item.id === lead.id).orderHistory
      .find((item: { orderId: string }) => item.orderId === second.id).correctionHistory).toMatchObject([
      { revision: originalCorrection.correctionVersion, predecessorRevision: null },
      { revision: corrected.correctionVersion, predecessorRevision: originalCorrection.correctionVersion },
    ]);
    expect((await (await post(correctionRequest)).json()).id).toBe(corrected.id);
    expect((await post({ ...correctionRequest, before: "sku,unit_price\nABC,12.5" })).status).toBe(400);
    const oldCorrections = new Database(path.join(home, "sales.db"));
    try {
      oldCorrections.exec(`CREATE TEMP TABLE original AS SELECT messageId,sourceDigest FROM sales_corrections;
        ALTER TABLE sales_corrections DROP COLUMN sourceDigest`);
      const unverifiedCorrection = await post({ ...correctionRequest, before: "sku,unit_price\nABC,12.5" });
      expect(unverifiedCorrection.status).toBe(400);
      expect(await unverifiedCorrection.json()).toMatchObject({ error: expect.stringMatching(/review/i) });
      expect((await post(correctionRequest)).status).toBe(400);
      oldCorrections.exec(`UPDATE sales_corrections SET sourceDigest=original.sourceDigest FROM original
        WHERE sales_corrections.messageId=original.messageId`);
      oldCorrections.prepare("DELETE FROM sales_correction_sources WHERE messageId=?").run(corrected.id);
    } finally { oldCorrections.close(); }
    await page.goto(`${origin}/work?view=sales`);
    await card.locator(":scope > summary").press("Enter");
    const damaged = card.locator(".sales-message").filter({ hasText: "ABC,12.50,13.25" });
    expect(await damaged.innerText()).toContain("Prepare verified correction");
    expect(await damaged.getByRole("button", { name: "Approve and send email" }).count()).toBe(0);
    corrected = await (await post(correctionRequest)).json();
    expect(corrected.id).not.toBe(originalCorrection.id);
    expect(corrected.body).toContain("ABC,12.50,13.25");
    const priorOrder = await buyer.order({ leadId: lead.id, orderId: second.id });
    const oldPolicy = priorOrder.agreement.text!.split("\n").slice(1).join("\n").replace(/^Privacy:.*$/m, "Privacy: We retain files for 30 days.");
    const oldRevision = createHash("sha256").update(oldPolicy).digest("hex").slice(0, 32);
    const oldTerms = `Terms revision ${oldRevision}\n${oldPolicy}`;
    revokeOnSend = () => {
      revokeOnSend = undefined;
      const archived = new Database(path.join(home, "sales.db"));
      try {
        archived.prepare("UPDATE sales_orders SET agreementText=? WHERE orderId=?").run(oldTerms, second.id);
        archived.prepare("UPDATE sales_messages SET body=replace(body,?,?) WHERE id=? OR id=?")
          .run(priorOrder.agreement.text, oldTerms, offerDraft.id, secondInvoiceDraft.id);
      } finally { archived.close(); }
    };
    const sendsBeforeRenewal = sends;
    const held = await post({ action: "send", id: corrected.id, approved: true });
    expect(await held.text()).toMatch(/renewed agreement/);
    expect(sends).toBe(sendsBeforeRenewal);
    const anotherCorrection = { ...correctionRequest, after: "sku,unit_price\nABC,13.30" };
    expect((await post(anotherCorrection)).status).toBe(400);
    await page.goto(`${origin}/work?view=sales`);
    await activate(card.locator(":scope > summary"));
    const renewal = card.locator(".sales-message").filter({ hasText: second.id }).filter({ hasText: "Terms changed." });
    await renewal.getByRole("button", { name: "Prepare updated terms" }).press("Enter");
    await expect.poll(async () => (await state()).leads.find((item: { id: string }) => item.id === lead.id).messages.at(-1).id).toMatch(/^renew-/);
    const renewalQuote = (await state()).leads.find((item: { id: string }) => item.id === lead.id).messages.at(-1);
    expect(renewalQuote.body).toContain("Monitoring (2026-12, UTC)");
    expect(renewalQuote.subject).toBe("Re: Request a supplier audit");
    expect((await post({ action: "send", id: renewalQuote.id, approved: true })).status).toBe(200);
    await appendReply("<renewal@example.net>", `I accept quote ${renewalQuote.id}`);
    await refreshSales();
    await check(renewal.getByLabel("The buyer accepted these updated terms for this order."));
    await activate(renewal.getByRole("button", { name: "Record renewed agreement" }));
    await expect.poll(async () => (await buyer.order({ leadId: lead.id, orderId: second.id })).renewals).toMatchObject([
      { agreementText: priorOrder.agreement.text, replyId: "<renewal@example.net>" },
    ]);
    await expect(buyer.order({ leadId: lead.id, orderId: second.id })).resolves.toMatchObject({
      agreement: { status: "revised", text: oldTerms }, acceptance: priorOrder.acceptance, state: "delivered",
    });
    expect(salesOrderHistory()).toHaveLength(2);
    expect((await post({ action: "send", id: corrected.id, approved: true })).status).toBe(200);
    await expect(buyer.exportReport({ leadId: lead.id, orderId: second.id, inputFingerprint: priorOrder.inputFingerprint }, "csv"))
      .resolves.toContain("ABC,12.50,13.50");
    const resolution = { ...outcome, requestId: "fixture-resolved", kind: "resolved",
      correctionRevision: corrected.correctionVersion, agreementEvidence: "Buyer accepted this exact corrected version.",
      evidence: "Buyer confirmed correction.", nextUpdateOn: new Date().toISOString().slice(0, 10),
      followUpRequestedAt: Date.now(), followUpPermission: "Buyer requested a follow-up." };
    expect((await post({ ...resolution, correctionRevision: originalCorrection.correctionVersion })).status).toBe(400);
    expect((await post({ ...outcome, requestId: "fixture-resolved", kind: "resolved",
      correctionRevision: corrected.correctionVersion, agreementEvidence: "Buyer accepted this exact corrected version.",
      evidence: "Buyer confirmed correction.", nextUpdateOn: new Date().toISOString().slice(0, 10), followUpRequestedAt: Date.now(), followUpPermission: "Buyer requested a follow-up." })).status).toBe(200);
    expect((await state()).outcomes.at(-1)).toMatchObject({
      kind: "resolved", correctionRevision: corrected.correctionVersion,
      agreementEvidence: "Buyer accepted this exact corrected version.",
    });
    expect(await (await growth()).json()).toMatchObject({ customerCorrections: 0, dueFollowUps: 1 });
    expect((await (await growth()).json()).reconciled).toBe(false);
    expect((await growth({ action: "reconcile", evidence: "Fixture charges including corrected delivery", cashExpensesCents: 2000,
      laborCents: 3000, holdsCents: 5000, otherCommitmentsCents: 0, usdRateCents: 160, approved: true })).status).toBe(200);
    const expense = { action: "allocate-cost", sourceId: "fixture-bank-charge", target: invoice.invoiceId,
      category: "cash", amountCents: 1000, evidence: "Verified direct cost", approved: true };
    const allocated = await growth(expense);
    expect(allocated.status, await allocated.text()).toBe(200);
    expect((await growth(expense)).status).toBe(200);
    expect((await growth({ ...expense, amountCents: 1001 })).status).toBe(400);
    expect((await growth({ ...expense, sourceId: "fixture-overallocated", amountCents: 1001 })).status).toBe(400);
    expect((await (await growth()).json()).economics.find((row: { reference: string }) => row.reference === invoice.invoiceId))
      .toMatchObject({ acceptedCents: 29900, directCostCents: 1000, contributionBeforeSharedCostsCents: 28900 });
    await page.goto(`${origin}/finance?tab=growth`);
    await page.getByRole("heading", { name: "Repeat paid work", exact: true }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${origin}/work?view=sales`);
    const quoteAudit = async (name: string) => {
      await appendReply(`<${name}-request@example.net>`, "Please quote another comparison of AUD price lists.");
      const quote = await (await post({ action: "draft-repeat", id: lead.id, offer: "audit", currency: "AUD", approved: true, dueDate: "2027-01-15" })).json();
      expect(quote.body).toContain("Terms revision");
      expect((await post({ action: "send", id: quote.id, approved: true })).status).toBe(200);
      return quote.id;
    };
    const thirdQuote = await quoteAudit("third");
    await appendReply("<third-accept@example.net>", `I accept quote ${thirdQuote}`);
    expect((await post({ ...freshMonitoring, replyId: "<third-accept@example.net>", after: "sku,unit_price\nABC,15.00" })).status).toBe(400);
    const contract = { version: 2, supplier: "Fixture supplier", unit: "each", currency: "AUD", rowLimit: 1000,
      before: { sku: "code", price: "price" }, after: { sku: "item", price: "each" } };
    const third = await (await post({ ...initialTerms, currency: "AUD", contract, replyId: "<third-accept@example.net>", before: "price,code\n13.50,ABC", after: "item,each\nABC,15.00" })).json();
    expect(third).toMatchObject({ amountCents: 29900, catalog: { currency: "AUD", contract } });
    const thirdInvoice = (await state()).leads.find((item: { id: string }) => item.id === lead.id).messages.at(-1);
    expect((await post({ action: "send", id: thirdInvoice.id, approved: true })).status).toBe(200);
    expect((await payment({ action: "confirm", id: third.id, statementId: "third-bank", amount: "299.00", date: "2026-12-06", confirmed: true })).status).toBe(200);
    const fourthQuote = await quoteAudit("fourth");
    const thirdDelivery = await (await post({ action: "draft-delivery", id: lead.id, orderId: third.id })).json();
    expect(thirdDelivery.body).toContain("sku,old_aud_unit_price,new_aud_unit_price");
    expect(thirdDelivery.body).toContain("ABC,13.50,15.00");
    const proposalJob = "fixture-worker-proposal";
    const proposal = { name: "Funded Worker", instructions: "Prepare the approved report.", business: {
      availableBudget: 100, maxLoss: 200, candidates: [{ method: 9, plan: 1, evidence: "funded",
        evidenceRef: third.invoiceId, assessedOn: new Date().toISOString().slice(0, 10),
        expectedReceipts: 1000, downsideReceipts: 0, maxSpend: 100, workerCap: 100, daysToCash: 14,
        costs: { workerOpenRouter: 100, managementOpenRouter: 0, acquisition: 0, tools: 0, fees: 0,
          refunds: 0, laborAndSupport: 0, other: 0 } }],
    } };
    const chiefDb = new Database(stateFile(agentDirectory("chief-of-staff")));
    try {
      new JobStore(chiefDb, false).enqueueOnce(proposalJob, "Review funded work.",
        `\`\`\`worker-proposal\n${JSON.stringify(proposal)}\n\`\`\``);
      chiefDb.prepare(`INSERT INTO provider_usage(attempt_id,started_at,job_id,purpose,model,status,answered,cost_nanos)
        VALUES ('fixture-approval-cost',?,?, 'agent_turn','fixture','actual',1,0)`).run(new Date().toISOString(), proposalJob);
    } finally { chiefDb.close(); }
    expect((await growth({ action: "reconcile", evidence: "Fixture charges and dated AUD conversion", cashExpensesCents: 2200,
      laborCents: 3000, holdsCents: 5000, otherCommitmentsCents: 0, usdRateCents: 160, approved: true })).status).toBe(200);
    const reservation = { jobId: "fixture-worker-proposal", agentId: "fixture-worker", method: 9,
      reference: third.invoiceId, maxSpend: 100 };
    expect(() => withFinanceDatabase((db, finance) => db.transaction(() => {
      expect(reserveGrowthWorkerInTransaction(db, finance, reservation)).toBe(true);
      throw new Error("Fixture creation intent rolled back");
    }).immediate())).toThrow("Fixture creation intent rolled back");
    expect((await (await growth()).json()).workers).toEqual([]);
    const review = reviewWorkerProposal(proposalJob);
    if (review?.kind !== "business") throw new Error("Expected funded business proposal.");
    const approval = { jobId: proposalJob, fingerprint: review.fingerprint, method: 9, plan: 1, lessonIds: [] };
    const input = { id: "fixture-worker", name: proposal.name, instructions: proposal.instructions, openRouterKey: "fixture-model" };
    const prepared = prepareWorkerCreation(input, approval);
    expect(prepared.reserved).toBe(true);
    expect(workerCreation(proposalJob)).toMatchObject({ confirmedAt: null, reserved: true });
    expect(fs.existsSync(agentDirectory("fixture-worker"))).toBe(false);
    expect(prepareWorkerCreation(input, approval)).toMatchObject({ reserved: true });
    revise({ manageTeams: false });
    await expect(publishWorkerCreation(prepared, input.openRouterKey)).rejects.toThrow(/mandate revision 1.*Manage exclusive Teams/);
    expect(fs.existsSync(agentDirectory("fixture-worker"))).toBe(false);
    revise({ monthlyAudCents: 0 });
    await expect(publishWorkerCreation(prepared, input.openRouterKey)).rejects.toThrow(/mandate revision 2.*AUD/);
    expect(fs.existsSync(agentDirectory("fixture-worker"))).toBe(false);
    revise({ growthPercent: 0 });
    await expect(publishWorkerCreation(prepared, input.openRouterKey)).rejects.toThrow(/mandate revision 3.*growth share/i);
    expect(fs.existsSync(agentDirectory("fixture-worker"))).toBe(false);
    revise({});
    // A legacy approval cannot bypass the current minimum payout gate.
    await expect(publishWorkerCreation(prepared, input.openRouterKey)).rejects.toThrow(/growth share/i);
    expect(fs.existsSync(agentDirectory("fixture-worker"))).toBe(false);
    withFinanceDatabase((db, finance) => {
      finance.confirm({ reference: "fixture-verified-sale", agent: "chief-of-staff", statementId: "fixture-verified-sale",
        amountCents: 200000, receivedAt: Date.now() });
      growthAccounting(db).accept({ reference: "fixture-verified-sale", customerId: "fixture-verified-buyer",
        kind: "audit", period: null, evidence: "Fixture accepted delivery", acceptedAt: Date.now(),
        deliveryCostCents: 0, gstCents: 0 });
    });
    expect((await growth({ action: "reconcile", evidence: "Fixture charges and verified sale", cashExpensesCents: 2200,
      laborCents: 3000, holdsCents: 5000, otherCommitmentsCents: 0, usdRateCents: 160, approved: true })).status).toBe(200);
    await expect(publishWorkerCreation(prepared, input.openRouterKey)).rejects.toThrow(/growth share/i);
    expect(fs.existsSync(agentDirectory("fixture-worker"))).toBe(false);
    recordOwnerPayout({ id: "fixture-owner-receipt", amountCents: 100000, at: Date.now(),
      evidence: "Fixture receiving statement", verified: true });
    await expect(publishWorkerCreation(prepared, input.openRouterKey)).resolves.toBe("created");
    expect(loadAgent(agentDirectory("fixture-worker")).proposalJobId).toBe(proposalJob);
    expect(growthWorkerActive("fixture-worker")).toBe(true);
    expect((await (await growth()).json()).workers).toMatchObject([{ agentId: "fixture-worker", amountCents: 160 }]);
    expect(() => reserveGrowthWorker({ jobId: "another-proposal", agentId: "other-worker", method: 9,
      reference: third.invoiceId, maxSpend: 100 })).toThrow();
    const beforeReversalSends = sends;
    expect(await deliveryReady()).toBe(true);
    revokeOnSend = () => {
      revokeOnSend = undefined;
      withFinance(finance => finance.reverse(third.invoiceId, "chief-of-staff", "Fixture reversal"));
    };
    const blocked = await post({ action: "send", id: thirdDelivery.id, approved: true });
    expect(sends).toBe(beforeReversalSends);
    expect(await blocked.text()).toMatch(/payment/i);
    const afterReversal = await state();
    expect(afterReversal.business.pending).toBeNull();
    expect(afterReversal.leads.find((item: { id: string }) => item.id === lead.id).messages)
      .toContainEqual(expect.objectContaining({ id: thirdDelivery.id, state: "draft" }));
    expect(await deliveryReady()).toBe(false);
    expect(growthWorkerActive("fixture-worker")).toBe(false);
    expect((await post({ action: "send", id: thirdDelivery.id, approved: true })).status).toBe(400);
    expect(sends).toBe(beforeReversalSends);
    await appendReply("<fourth-accept@example.net>", `I accept quote ${fourthQuote}`);
    const fourth = await (await post({ ...initialTerms, currency: "AUD", contract, replyId: "<fourth-accept@example.net>",
      before: "price,code\n15.00,ABC", after: "item,each\nABC,16.00" })).json();
    expect(fourth).toMatchObject({ amountCents: 29900 });
    expect((await payment({ action: "confirm", id: fourth.id, statementId: "fourth-bank", amount: "299.00", date: "2026-12-06", confirmed: true })).status).toBe(200);
    const retireJob = "fixture-retired-proposal";
    const retiredProposal = { ...proposal, name: "Unpublished Worker", business: { ...proposal.business,
      candidates: proposal.business.candidates.map(candidate => ({ ...candidate, evidenceRef: fourth.invoiceId })) } };
    const retireDb = new Database(stateFile(agentDirectory("chief-of-staff")));
    try {
      new JobStore(retireDb, false).enqueueOnce(retireJob, "Review funded work.", `\`\`\`worker-proposal\n${JSON.stringify(retiredProposal)}\n\`\`\``);
      retireDb.prepare(`INSERT INTO provider_usage(attempt_id,started_at,job_id,purpose,model,status,answered,cost_nanos)
        VALUES ('fixture-retirement-cost',?,?, 'agent_turn','fixture','actual',1,0)`).run(new Date().toISOString(), retireJob);
    } finally { retireDb.close(); }
    expect((await growth({ action: "reconcile", evidence: "Fixture charges including the new work", cashExpensesCents: 2200,
      laborCents: 3000, holdsCents: 5000, otherCommitmentsCents: 0, usdRateCents: 160, approved: true })).status).toBe(200);
    const retireReview = reviewWorkerProposal(retireJob);
    if (retireReview?.kind !== "business") throw new Error("Expected funded proposal for retirement.");
    const retireApproval = { ...approval, jobId: retireJob, fingerprint: retireReview.fingerprint };
    const retiring = prepareWorkerCreation({ ...input, id: "unpublished-worker", name: retiredProposal.name }, retireApproval);
    expect(retiring.reserved).toBe(true);
    expect((await payment({ action: "reverse", id: fourth.id, reason: "Fixture withdrawal", confirmed: true })).status).toBe(200);
    await expect(publishWorkerCreation(retiring, input.openRouterKey)).rejects.toThrow("owner resolution");
    await page.goto(`${origin}/inbox/worker-proposals/${retireJob}`);
    await page.getByRole("button", { name: "Retire unpublished approval" }).waitFor();
    page.once("dialog", dialog => dialog.accept());
    await activate(page.getByRole("button", { name: "Retire unpublished approval" }));
    await page.getByText("This Worker approval was retired.").waitFor();
    expect(workerCreation(retireJob)?.retiredAt).toEqual(expect.any(Number));
    expect(fs.existsSync(agentDirectory("unpublished-worker"))).toBe(false);
    expect((await (await growth()).json()).workers).toEqual(expect.arrayContaining([
      expect.objectContaining({ jobId: retireJob, amountCents: 160, actualCents: 0, closedAt: expect.any(Number) }),
    ]));
    const proposalDb = new Database(stateFile(agentDirectory("chief-of-staff")));
    const pendingIds = Array.from({ length: 30 }, (_, index) => `fixture-inbox-proposal-${String(index).padStart(2, "0")}`);
    try {
      const jobs = new JobStore(proposalDb, false);
      const dueAt = jobs.get(retireJob)?.dueAt ?? 0;
      jobs.enqueueOnce("fixture-malformed-proposal", "Review another Worker.", "```worker-proposal\n{bad json}\n```");
      for (const id of pendingIds) {
        jobs.enqueueOnce(id, "Review another Worker.", `\`\`\`worker-proposal\n${JSON.stringify(proposal)}\n\`\`\``);
        proposalDb.prepare("UPDATE agent_jobs SET due_at=? WHERE id=?").run(dueAt - 1, id);
      }
    } finally { proposalDb.close(); }
    const inbox = await (await fetch(`${origin}/api/inbox/proposals`)).json();
    expect(inbox.proposals.map((item: { id: string }) => item.id)).toEqual(pendingIds.toReversed());
    const overview = await (await fetch(`${origin}/api/chief/overview`)).json();
    expect(overview.attention.filter((item: { href: string }) => item.href.startsWith("/inbox/worker-proposals/"))
      .map((item: { href: string }) => item.href)).toEqual(pendingIds.toReversed().map(id => `/inbox/worker-proposals/${id}`));
    await page.goto(`${origin}/work?view=sales`);
    await appendReply("<unsubscribe@example.net>", "Unsubscribe");
    expect((await post({ action: "send", id: thirdDelivery.id, approved: true })).status).toBe(400);
    expect((await state()).leads.find((item: { id: string }) => item.id === lead.id).stage).toBe("declined");
    const demandDb = new Database(path.join(home, "sales.db"));
    demandDb.prepare("UPDATE demand_experiments SET startedAt=?").run(Date.now() - 15 * 86_400_000);
    demandDb.close();
    expect((await state()).search.demandTest.blocker).toContain("14-day");
    expect(await (await post({ action: "discover" })).json()).toMatchObject({ skipped: true });
    expect((await post({ action: "restart-demand-test", hypothesis: "Australia: supplier price audit", approved: true, freeOnly: true })).status).toBe(400);
    expect((await post({ action: "restart-demand-test", hypothesis: "Validate requested introductions from industrial suppliers", approved: true, freeOnly: true })).status).toBe(200);
    expect((await state()).experiments).toHaveLength(2);
    await refreshSales();
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    const search = () => withSalesLock(home, lease => searchBusiness(lease, "Australia"));
    searchResponse = { results: [] };
    await expect(search()).resolves.toEqual([]);
    const priorSearch = (await health()).search;
    expect(priorSearch.state).toBe("verified");
    const source = { title: "Distributor", url: "https://example.org/business" };
    for (searchResponse of [
      {},
      { results: [{}] },
      { results: [source, { ...source, url: "not a URL" }] },
      { results: [{ ...source, title: " " }] },
      { results: [{ ...source, content: 42 }] },
    ]) {
      const beforeMalformed = (await state()).business;
      const priorCalls = searches;
      await expect(search()).rejects.toThrow();
      expect((await health()).search).toMatchObject({ state: "unavailable", lastSuccessAt: priorSearch.lastSuccessAt });
      await expect(search()).rejects.toThrow("unresolved");
      expect(searches).toBe(priorCalls + 1);
      expect((await state()).business).toMatchObject({ pending: { operation: "Search", mills: 8 },
        reservedMills: beforeMalformed.reservedMills + 8, reportedMills: beforeMalformed.reportedMills + 8 });
      expect((await post({ action: "acknowledge-business-cost", approved: true })).status).toBe(200);
    }
    const beforeReconnect = (await state()).business;
    rejectProject = true;
    expect((await post({ action: "connect-business", key })).status).toBe(400);
    expect(await health()).toMatchObject({
      search: { state: "rejected", lastSuccessAt: expect.any(Number) },
      mailbox: { state: "rejected", lastSuccessAt: expect.any(Number) },
    });
    rejectProject = false;
    replacementCharge = "0.005";
    expect((await post({ action: "connect-business", key: replacementKey })).status).toBe(400);
    expect((await state()).business).toMatchObject({
      email, enabled: false, pending: { operation: "Unexpected charge for inbox read", mills: 5 },
      reservedMills: beforeReconnect.reservedMills + 5, reportedMills: beforeReconnect.reportedMills + 5,
    });
    expect(JSON.parse(fs.readFileSync(path.join(home, "business-mcp.json"), "utf8")).key).toBe(key);
    const beforeBlockedReconnect = connections;
    expect((await post({ action: "connect-business", key: replacementKey })).status).toBe(400);
    expect(connections).toBe(beforeBlockedReconnect);
    expect((await post({ action: "acknowledge-business-cost", approved: true })).status).toBe(200);
    const read = (await state()).business.reportedCharges.at(-1);
    expect(read).toMatchObject({ category: "email", actualMills: 5 });
    const refund = { ...charge, reference: read.reference, actualMills: 5, statementLine: "read-refund" };
    expect((await post({ ...refund, actualMills: 4 })).status).toBe(400);
    expect((await post({ ...refund, statementLine: "fixture-1" })).status).toBe(400);
    await page.goto(`${origin}/finance#provider-expenses`);
    await page.getByText("Credits on reported charges").press("Enter");
    await page.getByText(`Credit email · ${read.reference.slice(0, 8)}`).press("Enter");
    const creditForm = page.locator("form:visible").filter({ hasText: "Statement line ID" });
    expect(await creditForm.getByLabel("Gross charge (USD)").inputValue()).toBe("0.005");
    await creditForm.getByLabel("Statement line ID").fill(refund.statementLine);
    await creditForm.getByLabel("Credit (USD)").fill("0.001");
    await check(creditForm.getByRole("checkbox"));
    await creditForm.getByRole("button", { name: "Confirm charge" }).press("Enter");
    await page.getByText("Charge saved.", { exact: true }).waitFor();
    expect((await post(refund)).status).toBe(400);
    expect((await state()).business).toMatchObject({ creditMills: 3, emailCosts: { creditMills: 3 },
      reportedMills: beforeReconnect.reportedMills + 5 });
    replacementCharge = "0";
    expect((await post({ action: "configure-business", market: "Australia", allowance: "5", enabled: false, approved: true })).status).toBe(200);
    expect((await post({ action: "renew-business-inbox", approved: true })).status).toBe(400);
    const beforeRenewalRecovery = (await state()).business;
    expect(beforeRenewalRecovery.pending).toEqual({ operation: "Renew inbox", mills: 2000 });
    expect((await post({ action: "recover-business-inbox" })).status).toBe(200);
    expect((await state()).business).toMatchObject({ email, expiresAt: inboxExpiry, pending: null,
      unreportedReadCalls: beforeRenewalRecovery.unreportedReadCalls, reservedMills: beforeRenewalRecovery.reservedMills });
    replacementCharge = null;
    expect((await post({ action: "connect-business", key: replacementKey })).status).toBe(200);
    expect(await health()).toMatchObject({
      search: { state: "unverified", lastSuccessAt: null },
      mailbox: { state: "unverified", lastSuccessAt: null },
    });
    expect((await state()).business).toMatchObject({ email, pending: null, unreportedReadCalls: beforeReconnect.unreportedReadCalls + 1 });
    expect((await growth({ action: "reconcile", evidence: "Fixture statement without read charges", cashExpensesCents: 2200,
      laborCents: 3000, holdsCents: 5000, otherCommitmentsCents: 0, usdRateCents: 160, approved: true })).status).toBe(400);
    expect(await (await growth()).json()).toMatchObject({ reconciled: false, availableCents: 0 });
    expect(inboxes).toBe(1);
    expect((await post({ action: "configure-business", market: "Australia", allowance: "7", enabled: false, approved: true })).status).toBe(200);
    expect(await (await post({ action: "renew-business-inbox", approved: true })).text()).toMatch(/verified USD headroom/);
    expect((await state()).business).toMatchObject({ pending: null, reservedMills: beforeRenewalRecovery.reservedMills });
  } finally {
    await browser?.close();
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
}, 120000);
