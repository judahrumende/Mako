import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { acknowledgeBusinessCost, businessSalesStatus, recoverBusinessInbox } from "../integrations/business-sales.js";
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

it("does not let dated costs consume a pending hold", () => {
  save({ pending: { operation: "Search", mills: 8 }, confirmedByMonth: { "2020-01": 2000 } });
  expect(() => businessSalesStatus()).toThrow("monthly business tool costs");
});
