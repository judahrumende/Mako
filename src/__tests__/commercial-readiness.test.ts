import fs from "node:fs";
import { generateKeyPairSync, sign } from "node:crypto";
import { verifyFixtureTradingIdentity } from "./fixtures/trading-evidence.js";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { manualPayments } from "../dashboard/manual-payments.js";
import { confirmOperatingMandate, operatingMandate } from "../operating-mandate.js";
import { createConfiguredAgent, stateFile } from "../local-config.js";
import { ProviderUsageLedger } from "../state/provider-usage.js";
import { observeDispatcher } from "../state/dispatcher-observations.js";
import { pauseFleet } from "../state/fleet-state.js";
import { JobStore } from "../state/jobs.js";
import { privateWrite } from "../private-storage.js";
import { saveOpenAiKey } from "../inference/openai-session.js";
import { withSalesLock } from "../dispatch-lock.js";
import { connectBraveSearch } from "../integrations/brave-search.js";
import {
  addSalesLead, claimSalesMail, closeSalesLead, defaultSalesDraft, finishSalesMail, qualifySalesLead,
  recordBusinessInbound, recordDemandEvidence, recordSalesReply, restartSalesDemandTest, salesLeads, saveSalesSearch,
} from "../sales.js";
import { businessEvidence } from "../integrations/business-mcp.js";
import { checkMailConnection } from "../sales-mail.js";
import { withFinance } from "../manual-finance.js";

let home: string;
let server: ReturnType<typeof createDashboardServer>;
let origin: string;
const localFetch = globalThis.fetch;
const provider = vi.fn();

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "commercial-readiness-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  vi.stubGlobal("fetch", provider.mockReset());
  server = createDashboardServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected local listener");
  origin = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

async function capabilities() {
  const response = await localFetch(`${origin}/api/workspace-readiness`);
  expect(response.status).toBe(200);
  const data = await response.json();
  expect(JSON.stringify(data)).not.toMatch(/123456789|fixture-secret/);
  return data.capabilities;
}

const day = 86_400_000;
const bank = { action: "bank", name: "Fixture", bsb: "123456", accountNumber: "123456789" };
const budget = { action: "budget", seedCents: 2000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 };

function mandate(research = true) {
  const { policyVersion, current } = operatingMandate();
  confirmOperatingMandate({ policyVersion, expectedRevision: current?.revision ?? 0, confirm: true, terms: {
    research, openAi: true, customerReplies: true, supplierAudits: true, manageTeams: false,
    agentMail: true, tavily: true, inboundOnly: false, monthlyAudCents: 2000, monthlyUsdCents: 500,
    reserveAudCents: 1000, growthPercent: 0,
  } });
}

it("leaves legacy banking undated and invalidates a prior confirmation on an outside change", async () => {
  const file = path.join(home, "manual-finance.db");
  const db = new Database(file);
  try {
    db.exec(`CREATE TABLE bank_details(id INTEGER PRIMARY KEY, name TEXT, bsb TEXT, accountNumber TEXT);
      INSERT INTO bank_details VALUES(1,'Fixture','123456','123456789')`);
    const before = fs.readFileSync(file);
    expect((await capabilities()).settlement.checks[0]).toMatchObject({ freshness: "missing", lastSuccessAt: null });
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    await manualPayments(null, bank);
    expect((await capabilities()).settlement.state).toBe("manual");
    db.exec("UPDATE bank_details SET accountNumber='000000000'");
    expect((await capabilities()).settlement.state).toBe("blocked");
  } finally {
    db.close();
  }
});

it("distinguishes supervised bank settlement from unattended operation without requiring a merchant", async () => {
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  expect(await capabilities()).toMatchObject({ settlement: { state: "blocked" } });
  await manualPayments(null, bank);
  clock.mockReturnValue(now + 90 * day - 1);
  expect(await capabilities()).toMatchObject({
    settlement: { state: "manual", checks: [expect.objectContaining({ lastSuccessAt: now, freshness: "current", verification: "manual" })] },
    unattended: { state: "blocked" },
  });
  clock.mockReturnValue(now + 90 * day);
  expect((await capabilities()).settlement).toMatchObject({
    state: "blocked", checks: [expect.objectContaining({ freshness: "stale", href: expect.stringContaining("invoices") })],
  });
  await manualPayments(null, { ...bank, name: "Updated" });
  expect((await capabilities()).settlement.state).toBe("manual");
  expect(provider).not.toHaveBeenCalled();
});

it("shows the mandate before funding without treating an unreadable ledger as empty", async () => {
  mandate();
  expect((await capabilities()).research.spending).toMatchObject({
    remainingAudCents: 2000, availableAudCents: 0, protectedAudCents: 1000, remainingUsdNanos: 5_000_000_000,
  });
  const file = path.join(home, "manual-finance.db");
  expect(fs.existsSync(file)).toBe(false);
  fs.writeFileSync(file, "unavailable");
  // This ledger now also holds USD operating commitments. Neither balance can be verified.
  expect((await capabilities()).research.spending).toMatchObject({
    remainingAudCents: null, availableAudCents: null, protectedAudCents: null, remainingUsdNanos: null,
  });
});

it("shows separate UTC allowances, the tighter reserve and the smallest affordable Chief request", async () => {
  const now = Date.now();
  privateWrite("chatgpt-session.json", JSON.stringify({
    clientId: "local", subject: "owner", email: "owner@example.org", accessToken: "fixture-secret",
    refreshToken: "token", idToken: "id", expiresAt: now + day, model: "gpt-6.2-sol",
    scopes: ["chatgpt.tokens.use.direct"], checkedAt: now, refreshedAt: now,
  }));
  await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Research", provider: "openai" });
  const worker = await createConfiguredAgent({ id: "analyst", name: "Analyst", instructions: "Review", openRouterKey: "fixture-secret" });
  await manualPayments(null, { ...budget, seedCents: 3000, reserveCents: 1500 });
  mandate();
  withFinance(finance => {
    finance.propose({ id: "data", agent: "analyst", merchant: "Data shop", checkout: "https://example.com/checkout",
      reason: "Data for an audit", amountCents: 800, expectedRevenueCents: 2000 });
    finance.decide("data", "approved");
  });
  expect((await capabilities()).research.spending).toMatchObject({
    remainingUsdNanos: 5_000_000_000, chiefRequestNanos: 20_000_000,
    remainingAudCents: 1200, availableAudCents: 700, protectedAudCents: 1500,
  });
  const db = new Database(stateFile(worker));
  try {
    new ProviderUsageLedger(db).reserve(() => ({ reservation: { id: "held", startedAt: new Date(now).toISOString(),
      purpose: "subagent:review", provider: "openrouter", model: "fixture", reservedCostNanos: 4_999_992_000,
      reservedTokens: null }, value: null }), true);
  } finally { db.close(); }
  const { research } = await capabilities();
  expect(research.spending).toMatchObject({ remainingUsdNanos: 8000, chiefRequestNanos: 8000, remainingAudCents: 1200 });
  expect(research.checks).toContainEqual(expect.objectContaining({
    source: "Fleet USD allowance", reason: expect.stringContaining("cannot cover"),
  }));
  expect(provider).not.toHaveBeenCalled();
});

it("rechecks Chief research authority, allowance, runtime and access independently of banking", async () => {
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  privateWrite("chatgpt-session.json", JSON.stringify({
    clientId: "local", subject: "owner", email: "owner@example.org", accessToken: "fixture-secret",
    refreshToken: "token", idToken: "id", expiresAt: now + day, model: "gpt-6.2-sol",
    scopes: ["chatgpt.tokens.use.direct"], checkedAt: now, refreshedAt: now,
  }));
  const chief = await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Research", provider: "openai" });
  const worker = await createConfiguredAgent({ id: "analyst", name: "Analyst", instructions: "Review", openRouterKey: "fixture-secret" });
  provider.mockResolvedValueOnce(Response.json({ id: "gpt-6-luna" }));
  await saveOpenAiKey("fixture-secret");
  provider.mockResolvedValueOnce(Response.json({ type: "search" }));
  await withSalesLock(home, lease => connectBraveSearch(lease, "fixture-secret", true));
  saveSalesSearch({ key: "fixture-secret", market: "Australia", enabled: true });
  observeDispatcher("supervisor", true);
  await manualPayments(null, budget);
  mandate();
  expect((await capabilities()).research.state).toBe("blocked");
  restartSalesDemandTest({ hypothesis: "Fixture demand test", approved: true });
  expect(await capabilities()).toMatchObject({
    research: { state: "ready" }, contact: { state: "blocked" }, invoice: { state: "blocked" },
    settlement: { state: "blocked" }, delivery: { state: "blocked" }, unattended: { state: "blocked" },
  });
  await manualPayments(null, bank);
  const chiefAction = (action: string) => localFetch(`${origin}/api/agents/chief-of-staff/${action}`, {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: "{}",
  });
  const chiefDb = new Database(stateFile(chief));
  try {
    const jobs = new JobStore(chiefDb, false);
    expect((await chiefAction("pause")).status).toBe(200);
    expect(await capabilities()).toMatchObject({ research: { state: "blocked" }, settlement: { state: "manual" } });
    jobs.pause("Previous worker stopped.");
    expect((await chiefAction("resume")).status).toBe(200);
    expect((await capabilities()).research.state).toBe("blocked");
    jobs.resume();
    expect((await capabilities()).research.state).toBe("ready");
  } finally { chiefDb.close(); }
  pauseFleet(true);
  expect(await capabilities()).toMatchObject({ research: { state: "blocked" }, settlement: { state: "manual" } });
  pauseFleet(false);
  mandate(false);
  expect((await capabilities()).research.state).toBe("blocked");
  mandate();
  await manualPayments(null, { ...budget, seedCents: 1000 });
  expect((await capabilities()).research.state).toBe("blocked");
  await manualPayments(null, budget);
  expect((await capabilities()).research.state).toBe("ready");
  const db = new Database(stateFile(worker));
  try {
    const ledger = new ProviderUsageLedger(db);
    ledger.reserve(() => ({ reservation: { id: "held", startedAt: new Date(now - 32 * day).toISOString(), purpose: "review",
      provider: "openrouter", model: "fixture", reservedCostNanos: 5_000_000_000, reservedTokens: null }, value: null }), true);
    expect(await capabilities()).toMatchObject({ research: { state: "blocked", checks: expect.arrayContaining([
      expect.objectContaining({ source: "Fleet USD allowance", reason: expect.stringContaining("exhausted") }),
    ]) }, settlement: { state: "manual" } });
    expect(() => ledger.reserve(() => ({ reservation: { id: "extra", startedAt: new Date(now).toISOString(), purpose: "review",
      provider: "openrouter", model: "fixture", reservedCostNanos: 1_000_000, reservedTokens: null }, value: null }), false))
      .toThrow(/revision 3.*USD/);
    ledger.reject("held");
    expect((await capabilities()).research.state).toBe("ready");
    ledger.reserve(() => ({ reservation: { id: "spent", startedAt: new Date(now).toISOString(), purpose: "review",
      provider: "openrouter", model: "fixture", reservedCostNanos: 5_000_000_000, reservedTokens: null }, value: null }), false);
    ledger.record("spent", { kind: "accounted", requestId: "fixture", reportedModel: "fixture", inputTokens: 1,
      outputTokens: 1, totalTokens: 2, cachedTokens: null, reasoningTokens: null, costNanos: 5_000_000_000 });
    expect((await capabilities()).research.checks).toContainEqual(expect.objectContaining({
      source: "Fleet USD allowance", reason: expect.stringContaining("exhausted"),
    }));
  } finally { db.close(); }
  fs.renameSync(stateFile(worker), `${stateFile(worker)}.bak`);
  expect((await capabilities()).research.checks).toContainEqual(expect.objectContaining({ source: "Fleet USD allowance", freshness: "unavailable" }));
  clock.mockReturnValue(now + 900_000);
  expect((await capabilities()).research.checks).toEqual(expect.arrayContaining([
    expect.objectContaining({ source: "Brave Search", freshness: "stale", lastSuccessAt: now, verification: "automatic" }),
  ]));
  clock.mockReturnValue(now + 180 * day);
  expect((await capabilities()).research.checks).toEqual(expect.arrayContaining([
    expect.objectContaining({ source: "Operating mandate", freshness: "stale", lastSuccessAt: now }),
  ]));
  expect(provider).toHaveBeenCalledTimes(2);
});

async function verifiedGmail() {
  mandate();
  await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Review", openRouterKey: "fixture-secret" });
  const email = "owner@example.org";
  privateWrite("sales-mail-session.json", JSON.stringify({ clientId: "client", clientSecret: "fixture-secret",
    accessToken: "access", refreshToken: "refresh", email, expiresAt: Date.now() + day }));
  provider.mockResolvedValueOnce(Response.json({ emailAddress: email }));
  await checkMailConnection();
  return email;
}

it("offers a qualified quote only when a buyer thread permits another draft", async () => {
  const mailbox = await verifiedGmail();
  restartSalesDemandTest({ hypothesis: "Fixture demand test", approved: true });
  function buyer(name: string) {
    const { lead } = addSalesLead({ organization: name, sourceUrl: `https://${name}.example.org/`, evidence: "Enquiry" });
    qualifySalesLead(lead.id, `${name}@example.org`, "Requested the quote", { requestedAt: Date.now() }, "owner@example.org");
    recordDemandEvidence({ approved: true, kind: "conversation", leadId: lead.id, evidence: "Buyer described purchasing delays." });
    return lead.id;
  }
  const first = buyer("first");
  const draft = defaultSalesDraft(first);
  claimSalesMail(draft.id, mailbox, true, true);
  finishSalesMail(draft.id, { id: "receipt", threadId: "thread" });
  expect(() => defaultSalesDraft(first)).toThrow(/new reply/);
  const waiting = (await capabilities()).contact;
  expect(waiting.state).toBe("blocked");
  expect(waiting.checks).toContainEqual(expect.objectContaining({ reason: expect.stringContaining("reply") }));

  const other = buyer("other");
  const ready = { state: "manual", scope: expect.stringContaining("qualified quote") };
  expect((await capabilities()).contact).toMatchObject(ready);
  defaultSalesDraft(other);
  expect(() => defaultSalesDraft(other)).toThrow(/existing draft/);
  expect((await capabilities()).contact).toMatchObject({ state: "manual", scope: expect.stringContaining("existing draft") });

  recordSalesReply(first, { id: "reply", from: "first@example.org", text: "Please update the quote.", receivedAt: Date.now() },
    { account: mailbox, threadId: "thread", mode: "all" });
  expect((await capabilities()).contact).toMatchObject(ready);
  defaultSalesDraft(first);
  expect(provider).toHaveBeenCalledTimes(1);
});

it("withdraws contact readiness immediately on loss of permission without disclosing the recipient", async () => {
  await verifiedGmail();
  const { lead } = addSalesLead({ organization: "Fixture", sourceUrl: "https://example.org/", evidence: "Enquiry" });
  expect((await capabilities()).contact.state).toBe("blocked");
  qualifySalesLead(lead.id, "customer@example.org", "Requested the quote", { requestedAt: Date.now() }, "owner@example.org");
  const ready = await capabilities();
  expect(ready.contact.state).toBe("manual");
  expect(ready.contact.scope).toContain("correspondence");
  restartSalesDemandTest({ hypothesis: "Fixture demand test", approved: true });
  expect((await capabilities()).contact.scope).toContain("correspondence");
  recordDemandEvidence({ approved: true, kind: "conversation", leadId: lead.id, evidence: "Buyer described purchasing delays." });
  expect((await capabilities()).contact.scope).toContain("qualified quote");
  expect(JSON.stringify(ready)).not.toContain("example.org");
  closeSalesLead(lead.id);
  expect((await capabilities()).contact.state).toBe("blocked");
  expect(provider).toHaveBeenCalledTimes(1);
});

it("uses only the original verified mailbox and charges the fleet ceiling only for paid mail", async () => {
  mandate();
  await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Review", openRouterKey: "fixture-secret" });
  const gmail = "fixture@example.org";
  const expiresAt = Date.now() + day;
  privateWrite("sales-mail-session.json", JSON.stringify({ clientId: "client", clientSecret: "fixture-secret",
    accessToken: "access", refreshToken: "refresh", email: gmail, expiresAt }));
  provider.mockResolvedValueOnce(Response.json({ emailAddress: gmail }));
  await checkMailConnection();
  const email = "fixture@composio.agentmail.to";
  const mailbox = { id: `${email}.fixture`, email, expiresAt };
  privateWrite("business-mcp.json", JSON.stringify({ userId: "fixture", key: "fixture-secret", url: "https://backend.composio.dev/fixture" }));
  const save = (reservedMills: number) => privateWrite("business-sales.json", JSON.stringify({
    market: "Australia", enabled: true, allowanceMills: 6000, reservedMills, reportedMills: reservedMills,
    pending: null, mailbox, mailboxName: null, lastPoll: 0, cursor: null, receivedThrough: new Date().toISOString(),
  }));
  save(5000);
  expect((await capabilities()).research.spending.remainingUsdNanos).toBeNull();
  function enquiry(account: string, from: string) {
    recordBusinessInbound(account, { id: from, threadId: from, from, subject: "Request", text: "Please reply.", receivedAt: Date.now() });
    const lead = salesLeads().find(item => item.organization === from);
    if (!lead) throw new Error("Missing buyer enquiry");
    qualifySalesLead(lead.id, from, "Requested a response", { requestedAt: Date.now() }, account);
    return lead.id;
  }
  const first = enquiry(gmail, "first@example.org");
  businessEvidence(mailbox.id)?.record("unavailable");
  expect((await capabilities()).contact).toMatchObject({ state: "manual", scope: expect.stringContaining("Gmail") });
  closeSalesLead(first);
  enquiry(email, "second@example.org");
  expect((await capabilities()).contact.state).toBe("blocked");
  businessEvidence(mailbox.id)?.record("verified");
  expect((await capabilities()).contact.state).toBe("blocked");
  save(2000);
  provider.mockResolvedValueOnce(new Response(null, { status: 403 }));
  expect(await checkMailConnection()).toMatchObject({ state: "expired" });
  expect((await capabilities()).contact).toMatchObject({ state: "manual", scope: expect.stringContaining("AgentMail") });
  expect(provider).toHaveBeenCalledTimes(2);
});

it("reports unreadable ledgers without overwriting them or hiding unaffected evidence", async () => {
  await manualPayments(null, bank);
  fs.writeFileSync(path.join(home, "operating-mandate.db"), "invalid");
  const result = await capabilities();
  expect(result.invoice.checks).toContainEqual(expect.objectContaining({ source: "Operating mandate", freshness: "unavailable" }));
  expect(result.settlement.state).toBe("manual");
  fs.writeFileSync(path.join(home, "manual-finance.db"), "invalid");
  expect((await capabilities()).settlement.checks[0].freshness).toBe("unavailable");
  expect(fs.readFileSync(path.join(home, "manual-finance.db"), "utf8")).toBe("invalid");
  expect(provider).not.toHaveBeenCalled();
});

it("allows supervised bank invoices but invalidates disputed and expired trading evidence", async () => {
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Review", openRouterKey: "fixture-secret" });
  mandate();
  await manualPayments(null, bank);
  const identity = { name: "Fixture", tradingName: "Wholesale", abn: "51824753556", contact: "fixture@example.org",
    gst: "not-registered", approved: true };
  withFinance(finance => finance.saveBusinessIdentity(identity));
  expect((await capabilities()).invoice.state).toBe("blocked");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  vi.stubEnv("ARCHIPELAGO_REGISTER_PUBLIC_KEY", publicKey.export({ type: "spki", format: "pem" }).toString());
  function register(reference: string, gstRegistered: boolean) {
    const payload = JSON.stringify({ ...identity, kind: "register", reference, active: true, gstRegistered, checkedAt: now });
    const signature = sign(null, Buffer.from(payload), privateKey).toString("base64");
    withFinance(finance => finance.importTradingEvidence({ approved: true, expectedRevision: 1, evidence: { payload, signature } }));
  }
  register("fixture-secret", true);
  expect(await capabilities()).toMatchObject({ invoice: { state: "blocked" }, settlement: { state: "manual" } });
  register("correct", false);
  expect((await capabilities()).invoice.state).toBe("blocked");
  verifyFixtureTradingIdentity(identity);
  expect((await capabilities()).invoice.state).toBe("manual");
  clock.mockReturnValue(now + 180 * day);
  mandate();
  await manualPayments(null, bank);
  expect((await capabilities()).invoice).toMatchObject({ state: "blocked", checks: expect.arrayContaining([
    expect.objectContaining({ source: "Trading identity", freshness: "stale", lastSuccessAt: now }),
  ]) });
  withFinance(finance => finance.saveBusinessIdentity({ ...identity, contact: "updated@example.org" }));
  expect((await capabilities()).invoice.state).toBe("blocked");
  expect(provider).not.toHaveBeenCalled();
});
