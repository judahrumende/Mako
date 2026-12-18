import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import { afterEach, assert, beforeEach, expect, it, vi } from "vitest";
import { acknowledgeBusinessCost, businessSalesStatus, matchBusinessCost, provisionBusinessInbox, readBusinessThread,
  reconcileInboxCost, recoverBusinessInbox, renewBusinessInbox, searchBusiness } from "../integrations/business-sales.js";
import { tools } from "./fixtures/business-tools.js";
import { withSalesLock } from "../dispatch-lock.js";
import { privateWrite } from "../inference/chatgpt-session.js";

let home: string;
const name = "archipelago-1234567890abcdef";
const email = `${name}@composio.agentmail.to`;
const mailbox = { id: `${email}.fixture`, email, expiresAt: Date.now() + 86400000 };

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-business-state-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

function save(fields: Record<string, unknown>) {
  privateWrite("business-sales.json", JSON.stringify({
    market: "Australia", enabled: true, allowanceMills: 5000, reservedMills: 2000,
    pending: null, mailbox, mailboxName: name, lastPoll: 0, cursor: null,
    receivedThrough: new Date().toISOString(), ...fields,
  }));
}

it.each([
  ["Search", 8],
  ["Send email fixture@archipelago.local", 2],
  ["Unexpected charge for inbox read", 5],
] as const)("retains legacy pending cost and owner acknowledgment for %s", async (operation, mills) => {
  save({ pending: { operation, mills } });
  expect(businessSalesStatus().pending).toEqual({ operation, mills });
  await withSalesLock(home, async lease => {
    expect(() => acknowledgeBusinessCost(lease, false)).toThrow("Confirm");
    acknowledgeBusinessCost(lease, true);
  });
  expect(businessSalesStatus()).toMatchObject({ pending: null, reservedMills: 2000 });
});

it("retains unresolved provisioning and renewal identity rather than acknowledging away the operation", async () => {
  save({ mailbox: null, pending: { operation: "Create inbox", mills: 2000 } });
  expect(businessSalesStatus()).toMatchObject({ mailboxPending: true, pending: { operation: "Create inbox" } });
  await withSalesLock(home, async lease => {
    expect(() => acknowledgeBusinessCost(lease, true)).toThrow("provisioning");
  });
  save({ pending: { operation: "Renew inbox", mills: 2000 } });
  expect(businessSalesStatus().pending).toMatchObject({ operation: "Renew inbox" });
  await withSalesLock(home, async lease => {
    expect(() => acknowledgeBusinessCost(lease, true)).toThrow("provisioning");
  });
  save({ mailbox: null, pending: null });
  await withSalesLock(home, recoverBusinessInbox);
  expect(businessSalesStatus()).toMatchObject({ mailboxPending: false, reservedMills: 2000 });
});

it("does not treat unreadable or mismatched pending identities as spending authority", () => {
  save({ pending: { operation: "Unrecognized action", mills: 2 } });
  expect(() => businessSalesStatus()).toThrow("saved business tool operation");
  save({ pending: { kind: "renew", inboxId: "another-inbox", mills: 2000 } });
  expect(() => businessSalesStatus()).toThrow("saved business tool operation");
  save({ pending: { kind: "create", name, mills: 2000 } });
  expect(() => businessSalesStatus()).toThrow("saved business tool operation");
  save({ pending: { operation: "Search", mills: 8 }, reservedMills: 0 });
  expect(() => businessSalesStatus()).toThrow("unresolved business tool reservation");
  save({ mailbox: { ...mailbox, email: "bad@example.org" } });
  expect(() => businessSalesStatus()).toThrow("saved business inbox identity");
});

const started = Date.parse("2026-01-31T23:59:00Z");
const february = Date.parse("2026-02-01T00:00:00Z");
const sessionId = "trs_fixture";
const purchase = { sessionId, logId: "log_create", started, finished: started, reserved: 2000, actual: null, recovered: false };
const renewal = { ...purchase, logId: "log_renew", started: february, finished: february };

it.each([
  { interruption: "before reservation" },
  { interruption: "after reservation" },
  { interruption: "before report" },
  { interruption: "after report" },
  { interruption: "after report", logId: "log_read" },
  { interruption: "after settings" },
  { interruption: "after settings", logId: "log_read" },
])("preserves the inbox hold across a process exit $interruption with log $logId", async ({ interruption, logId }) => {
  const requests = inboxProvider([]);
  save({ reservedMills: 8, reportedMills: 8, research: { reservedMills: 8, reportedMills: 8 } });
  const fixture = fileURLToPath(new URL("./fixtures/interrupted-inbox-read.ts", import.meta.url));
  const child = spawnSync(process.execPath, ["--import", "tsx", fixture, interruption, ...(logId ? [logId] : [])],
    { encoding: "utf8", env: { ...process.env, ARCHIPELAGO_HOME: home } });
  expect(child.status, child.stderr).toBe(79);
  const beforeCall = interruption.endsWith("reservation");
  expect(child.stdout).toBe(beforeCall ? "" : "AGENT_MAIL_GET_THREAD");
  const status = businessSalesStatus(february);
  if (interruption === "before reservation") {
    expect(status).toMatchObject({ reservedMills: 8, unreportedReadCalls: 0, reportedCharges: [] });
    return;
  }
  await expect(withSalesLock(home, lease => readBusinessThread(lease, "thread", () => {}))).rejects.toThrow();
  await expect(withSalesLock(home, lease => searchBusiness(lease, "fixture"))).rejects.toThrow();
  expect(requests).toEqual([]);
  const unknown = beforeCall || interruption === "before report";
  const proof = unknown ? status.unmatchedReservations[0] : status.reportedCharges[0];
  const match = (actualMills: number) => withSalesLock(home, async lease => matchBusinessCost(lease, {
    reference: proof.reference, currency: "USD", approved: true, statementLine: "fixture-read", actualMills, creditMills: 3,
  }));
  if (unknown) {
    expect(status).toMatchObject({ unreportedReadCalls: 1, reportedCharges: [], creditMills: 0,
      unmatchedReservations: [{ category: "email", started, reservedMills: 0 }] });
    if (beforeCall) return;
  } else {
    expect(status).toMatchObject({ enabled: false, pending: { mills: 5 }, reservedMills: 13, monthlyMills: 13,
      reportedMills: 13, emailCosts: { reportedMills: 5 }, reportedCharges: [{ actualMills: 5, started }] });
    await expect(match(5)).rejects.toThrow();
    await withSalesLock(home, async lease => acknowledgeBusinessCost(lease, true));
    await expect(match(4)).rejects.toThrow();
  }
  await match(5);
  await expect(match(5)).rejects.toThrow();
  expect(businessSalesStatus(started)).toMatchObject({ monthlyMills: 13, reservedMills: 13, reportedMills: unknown ? 8 : 13,
    creditMills: 3, unreportedReadCalls: 0, emailCosts: { statementMills: unknown ? 5 : 0, creditMills: 3 },
    research: { reportedMills: 8, creditMills: 0 } });
  expect(businessSalesStatus(february)).toMatchObject({ monthlyMills: 8, undatedMills: 8 });
});

function inboxProvider(logs: typeof purchase[], charge: string | null = "0") {
  privateWrite("business-mcp.json", JSON.stringify({ key: "fixture-key", userId: "archipelago_fixture",
    sessionId, url: "https://backend.composio.dev/mcp/fixture" }));
  const requests: string[] = [];
  let inboxEmail = email;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const target = new URL(input instanceof Request ? input.url : String(input));
    const log = logs.find(entry => target.pathname === `/api/v3.1/logs/tool_execution/${entry.logId}`);
    if (log) {
      return Response.json({ id: log.logId, timestamp: new Date(log.started).toISOString(), type: "tool.execution", status: "success",
        metadata: { credential_source: "instant_account", session_id: log.sessionId, instant_charge: "2" } });
    }
    if (init?.method !== "POST") return new Response(null, { status: 405 });
    const request = JSON.parse(String(init.body));
    const respond = (result: unknown) => Response.json({ jsonrpc: "2.0", id: request.id, result });
    if (request.method === "initialize") return respond({
      protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" },
    });
    if (request.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (request.method === "tools/list") return respond({ tools });
    requests.push(request.params.name);
    if (request.params.name === "AGENT_MAIL_CREATE_INBOX") inboxEmail = `${request.params.arguments.username}@composio.agentmail.to`;
    if (request.params.name !== "AGENT_MAIL_LIST_POD_INBOXES") throw new Error("Connection lost after dispatch");
    const inbox = { inbox_id: `${inboxEmail}.fixture`, email: inboxEmail, deactivate_at: new Date(mailbox.expiresAt).toISOString() };
    return respond({ content: [{ type: "text", text: JSON.stringify({ successful: true, data: { inboxes: [inbox] },
      ...(charge === null ? {} : { instant_charge: { currency: "USD", amount: charge } }) }) }] });
  });
  return requests;
}

it.each([
  { operation: "Create inbox", tool: "AGENT_MAIL_CREATE_INBOX", purchase: provisionBusinessInbox, existing: null },
  { operation: "Renew inbox", tool: "AGENT_MAIL_EXTEND_INBOX", purchase: renewBusinessInbox, existing: { ...mailbox, expiresAt: started } },
])("recovers $operation at capacity after repeated process exits without spending again", async ({ operation, tool, purchase, existing }) => {
  const requests = inboxProvider([]);
  save({ mailbox: existing, mailboxName: existing ? name : null, reservedMills: 248,
    unmatchedReservations: Array.from({ length: 31 }, () => ({
      reference: crypto.randomUUID(), category: "research", started, reservedMills: 8,
    })) });
  await expect(withSalesLock(home, lease => purchase(lease, true))).rejects.toThrow();
  const held = businessSalesStatus().unmatchedReservations;
  expect(held).toHaveLength(32);
  const fixture = fileURLToPath(new URL("./fixtures/interrupted-inbox-read.ts", import.meta.url));
  for (const statementLine of ["read-one", "read-two"]) {
    const child = spawnSync(process.execPath, ["--import", "tsx", fixture, "during recovery"],
      { encoding: "utf8", env: { ...process.env, ARCHIPELAGO_HOME: home } });
    expect(child.status, child.stderr).toBe(79);
    expect(child.stdout).toBe("AGENT_MAIL_LIST_POD_INBOXES");
    const status = businessSalesStatus();
    expect(status).toMatchObject({ pending: { operation }, undatedMills: 2248, unreportedReadCalls: 1 });
    expect(status.unmatchedReservations).toHaveLength(33);
    await expect(withSalesLock(home, recoverBusinessInbox)).rejects.toThrow();
    await expect(withSalesLock(home, lease => purchase(lease, true))).rejects.toThrow();
    const read = status.unmatchedReservations.find(entry => !entry.reservedMills);
    assert(read);
    await withSalesLock(home, async lease => matchBusinessCost(lease, {
      reference: read.reference, currency: "USD", approved: true, statementLine, actualMills: 0,
    }));
    expect(businessSalesStatus().unmatchedReservations).toEqual(held);
  }
  await withSalesLock(home, recoverBusinessInbox);
  expect(businessSalesStatus()).toMatchObject({ pending: null, mailboxActive: true, undatedMills: 2248, unmatchedReservations: held });
  await expect(withSalesLock(home, lease => searchBusiness(lease, "fixture"))).rejects.toThrow();
  await expect(withSalesLock(home, lease => readBusinessThread(lease, "thread", () => {}))).rejects.toThrow();
  expect(requests).toEqual([tool, "AGENT_MAIL_LIST_POD_INBOXES"]);
});

it.each([
  { operation: "Create inbox", undated: 0, existing: null },
  { operation: "Renew inbox", undated: 8, existing: { ...mailbox, expiresAt: Date.now() - 1000 } },
])("holds a legacy $operation charge until the inbox is recovered", async ({ operation, undated, existing }) => {
  const pending = { operation, mills: 2000 };
  const reservedMills = 2000 + undated;
  save({ mailbox: existing, pending, reservedMills, inboxBills: [purchase] });
  const requests = inboxProvider([purchase]);
  const totals = { reservedMills, reportedMills: 2000 };
  await withSalesLock(home, reconcileInboxCost);
  expect(businessSalesStatus(february)).toMatchObject({ ...totals, pending, monthlyMills: reservedMills, undatedMills: reservedMills });
  await expect(withSalesLock(home, reconcileInboxCost)).rejects.toThrow(/No identifiable/);
  await expect(withSalesLock(home, lease => provisionBusinessInbox(lease, true))).rejects.toThrow();
  await withSalesLock(home, recoverBusinessInbox);
  expect(businessSalesStatus(started)).toMatchObject({ ...totals, email, pending: null, monthlyMills: reservedMills, undatedMills: undated });
  expect(businessSalesStatus(february)).toMatchObject({ ...totals, monthlyMills: undated });
  expect(requests).toEqual(["AGENT_MAIL_LIST_POD_INBOXES"]);
});

it.each([started, february])("keeps the legacy renewal pending when reconciling %i first", async first => {
  const pending = { operation: "Renew inbox", mills: 2000 };
  const inboxBills = [renewal, purchase];
  save({ pending, mailbox: { ...mailbox, expiresAt: february }, reservedMills: 4000, inboxBills });
  const requests = inboxProvider(inboxBills);
  const bills = businessSalesStatus().outstandingInboxCharges;
  for (const time of [first, first === started ? february : started]) {
    const bill = bills.find(entry => entry.started === time);
    assert(bill);
    const reconcile = () => withSalesLock(home, lease => reconcileInboxCost(lease, bill.reference));
    await reconcile();
    await expect(reconcile()).rejects.toThrow(/No identifiable/);
  }
  const totals = { reservedMills: 4000, reportedMills: 4000, outstandingInboxCharges: [] };
  vi.resetModules();
  const reopened = await import("../integrations/business-sales.js");
  const lock = await import("../dispatch-lock.js");
  const held = reopened.businessSalesStatus(february);
  expect(held.monthlyMills - held.undatedMills).toBe(0);
  expect(held).toMatchObject({ ...totals, pending, monthlyMills: 2000, undatedMills: 2000 });
  await lock.withSalesLock(home, reopened.recoverBusinessInbox);
  await expect(withSalesLock(home, recoverBusinessInbox)).rejects.toThrow(/No unresolved/);
  expect(businessSalesStatus(february)).toMatchObject({ ...totals, pending: null, monthlyMills: 2000, undatedMills: 0 });
  expect(businessSalesStatus(Date.parse("2026-03-01"))).toMatchObject({ ...totals, monthlyMills: 0 });
  expect(requests).toEqual(["AGENT_MAIL_LIST_POD_INBOXES"]);
});

it("keeps overlapping purchases undated until recovery and rejects a conflicting session", async () => {
  const pending = { operation: "Renew inbox", mills: 2000 };
  const inboxBills = [{ ...purchase, finished: february }, renewal];
  save({ pending, mailbox: { ...mailbox, expiresAt: february }, reservedMills: 4000, inboxBills });
  const logs = [purchase, { ...renewal, sessionId: "trs_other" }];
  const requests = inboxProvider(logs);
  await withSalesLock(home, reconcileInboxCost);
  await expect(withSalesLock(home, reconcileInboxCost)).rejects.toThrow(/does not match/);
  expect(businessSalesStatus(february)).toMatchObject({ pending, reportedMills: 2000, reservedMills: 4000, undatedMills: 4000 });
  logs[1] = renewal;
  await withSalesLock(home, reconcileInboxCost);
  expect(businessSalesStatus(february)).toMatchObject({ pending, reportedMills: 4000, reservedMills: 4000, undatedMills: 4000 });
  await withSalesLock(home, recoverBusinessInbox);
  expect(businessSalesStatus(february)).toMatchObject({
    pending: null, reportedMills: 4000, reservedMills: 4000, monthlyMills: 2000, undatedMills: 0,
  });
  expect(requests).toEqual(["AGENT_MAIL_LIST_POD_INBOXES"]);
});

it("does not let dated costs consume a pending hold", () => {
  save({ pending: { operation: "Search", mills: 8 }, confirmedByMonth: { "2020-01": 2000 } });
  expect(() => businessSalesStatus()).toThrow("monthly business tool costs");
});

it("retains a matchable reservation when an inbox verification has no charge or log", async () => {
  save({ pending: { operation: "Renew inbox", mills: 2000 }, reservedMills: 2000,
    mailbox: { ...mailbox, expiresAt: started } });
  const requests = inboxProvider([], null);
  await withSalesLock(home, recoverBusinessInbox);
  const status = businessSalesStatus();
  expect(status).toMatchObject({ pending: null, unreportedReadCalls: 1 });
  const hold = status.unmatchedReservations.find(entry => entry.reservedMills === 0);
  expect(hold).toBeDefined();
  if (!hold) throw new Error("Missing verification reservation");
  const match = () => withSalesLock(home, async lease => matchBusinessCost(lease, {
    reference: hold.reference, approved: true, currency: "USD", statementLine: "verification-charge",
    actualMills: 3, creditMills: 1,
  }));
  await match();
  await expect(match()).rejects.toThrow();
  expect(businessSalesStatus()).toMatchObject({ reservedMills: 2003, statementMills: 3,
    creditMills: 1, unreportedReadCalls: 0, unmatchedReservations: [] });
  expect(requests).toEqual(["AGENT_MAIL_LIST_POD_INBOXES"]);
});
