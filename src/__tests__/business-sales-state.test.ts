import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { acknowledgeBusinessCost, businessSalesStatus, provisionBusinessInbox, recoverBusinessInbox } from "../integrations/business-sales.js";
import { withSalesLock } from "../dispatch-lock.js";
import { privateWrite } from "../inference/chatgpt-session.js";

const { businessMcpCall } = vi.hoisted(() => ({ businessMcpCall: vi.fn() }));
vi.mock("../integrations/business-mcp.js", () => ({
  businessMcpCall: (...args: unknown[]) => businessMcpCall(...args),
  businessMcpConnected: () => true,
  connectBusinessMcp: vi.fn(),
}));

let home: string;
const name = "archipelago-1234567890abcdef";
const email = `${name}@composio.agentmail.to`;
const mailbox = { id: `${email}.fixture`, email, expiresAt: Date.now() + 86400000 };

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-business-state-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  businessMcpCall.mockReset();
});
afterEach(() => {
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

it("holds an accepted inbox create after restart when the matching provider list is ambiguous and incomplete", async () => {
  const fixtureEffects: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const acceptedProviderEffects: Array<{ tool: string; args: Record<string, unknown> }> = [];
  let requestedName = "";
  businessMcpCall.mockImplementation(async (tool: string, args: Record<string, unknown>) => {
    fixtureEffects.push({ tool, args });
    if (tool === "AGENT_MAIL_CREATE_INBOX") requestedName = String(args.username);
    if (tool === "AGENT_MAIL_CREATE_INBOX") {
      // The fixture provider accepts the request, then the process loses its response.
      acceptedProviderEffects.push({ tool, args });
      throw new Error("Business tool result could not be confirmed. Reconcile the previous action before trying again.");
    }
    if (tool === "AGENT_MAIL_LIST_POD_INBOXES") {
      const requestedEmail = `${requestedName}@composio.agentmail.to`;
      return { data: { inboxes: [
        { inbox_id: `${requestedEmail}.first`, email: requestedEmail, deactivate_at: new Date(Date.now() + 86400000).toISOString() },
        { inbox_id: `${requestedEmail}.second`, email: requestedEmail, deactivate_at: new Date(Date.now() + 86400000).toISOString() },
      ], next_page_token: "fixture-next-page" }, chargeMills: 0 };
    }
    throw new Error(`Unexpected fixture tool: ${tool}`);
  });

  save({ mailbox: null, mailboxName: null, pending: null, reservedMills: 0 });
  await withSalesLock(home, async lease => {
    await expect(provisionBusinessInbox(lease, true)).rejects.toThrow("could not be confirmed");
  });
  expect(requestedName).toMatch(/^archipelago-[a-f0-9]{16}$/);
  const pending = JSON.parse(fs.readFileSync(path.join(home, "business-sales.json"), "utf8"));
  expect(pending.mailboxName).toBe(requestedName);
  expect(businessSalesStatus()).toMatchObject({
    mailboxPending: true,
    pending: { operation: "Create inbox", mills: 2000 },
    reservedMills: 2000,
  });

  // Re-import the service and lock modules as a fresh process would, retaining only the durable file and provider fixture.
  vi.resetModules();
  const sales = await import("../integrations/business-sales.js");
  const locks = await import("../dispatch-lock.js");
  await locks.withSalesLock(home, async lease => {
    await expect(sales.recoverBusinessInbox(lease)).rejects.toThrow("multiple matching inboxes");
    await expect(sales.provisionBusinessInbox(lease, true)).rejects.toThrow("Check the previous business tool operation first");
    await expect(sales.sendBusinessMail(lease, {
      to: "buyer@example.test", subject: "Fixture", body: "Fixture body", messageId: "fixture-message",
    })).rejects.toThrow("Connect or renew the business inbox");
  });

  expect(sales.businessSalesStatus()).toMatchObject({
    mailboxPending: true,
    pending: { operation: "Create inbox", mills: 2000 },
    reservedMills: 2000,
    reportedMills: 0,
    email: null,
    mailboxActive: false,
  });
  expect(JSON.parse(fs.readFileSync(path.join(home, "business-sales.json"), "utf8"))).toMatchObject({
    mailbox: null,
    pending: { kind: "create", name: requestedName, mills: 2000 },
    mailboxName: requestedName,
    reservedMills: 2000,
  });
  expect(fixtureEffects).toEqual([
    { tool: "AGENT_MAIL_CREATE_INBOX", args: { username: requestedName, display_name: "Mako business", months: 1 } },
    { tool: "AGENT_MAIL_LIST_POD_INBOXES", args: { limit: 100 } },
  ]);
  expect(acceptedProviderEffects).toEqual([
    { tool: "AGENT_MAIL_CREATE_INBOX", args: { username: requestedName, display_name: "Mako business", months: 1 } },
  ]);
  expect(businessMcpCall).toHaveBeenCalledTimes(2);
});

it("adopts one exact inbox only after a complete list confirms it", async () => {
  const requestedEmail = `${name}@composio.agentmail.to`;
  const candidate = { inbox_id: `${requestedEmail}.fixture`, email: requestedEmail,
    deactivate_at: new Date(Date.now() + 86400000).toISOString() };
  businessMcpCall.mockResolvedValueOnce({ data: { inboxes: [candidate] }, chargeMills: 0 });
  save({ mailbox: null, mailboxName: name, pending: { kind: "create", name, mills: 2000 }, reservedMills: 2000 });

  await withSalesLock(home, recoverBusinessInbox);

  expect(businessSalesStatus()).toMatchObject({ mailboxPending: false, pending: null, email: requestedEmail, mailboxActive: true });
  expect(businessMcpCall).toHaveBeenCalledTimes(1);
  expect(businessMcpCall).toHaveBeenCalledWith("AGENT_MAIL_LIST_POD_INBOXES", { limit: 100 });
});
