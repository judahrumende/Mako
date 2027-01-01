import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { withSalesLock } from "../dispatch-lock.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { businessSalesStatus, confirmBusinessMail, sendBusinessMail } from "../integrations/business-sales.js";
import { confirmSentMail } from "../sales-mail.js";

const call = vi.hoisted(() => vi.fn());
vi.mock("../integrations/business-mcp.js", () => ({
  businessMcpCall: call, businessMcpConnected: () => true, connectBusinessMcp: vi.fn(),
}));

let home: string;
const message = { to: "buyer@example.net", subject: "Report", body: "Report attached", messageId: "report-1@archipelago.local" };
const receipt = { id: "sent-1", threadId: "thread-1" };
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "sales-sent-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  call.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

it("holds a lost AgentMail send until the complete search confirms one exact match", async () => {
  const name = "archipelago-1234567890abcdef";
  const email = name + "@composio.agentmail.to";
  privateWrite("business-sales.json", JSON.stringify({
    market: "Australia", enabled: true, allowanceMills: 5000, reservedMills: 2000,
    pending: null, mailbox: { id: email + ".fixture", email, expiresAt: Date.now() + 86400000 },
    mailboxName: name, lastPoll: 0, cursor: null, receivedThrough: new Date().toISOString(),
  }));
  let more = true;
  call.mockImplementation(async (tool: string) => {
    if (tool === "AGENT_MAIL_SEND_MESSAGE") throw Error("Lost response");
    if (tool === "AGENT_MAIL_LIST_MESSAGES") return { chargeMills: 0, data: {
      messages: [{ message_id: receipt.id }], next_page_token: more ? "another-page" : null,
    } };
    if (tool === "AGENT_MAIL_GET_MESSAGE") return { chargeMills: 0, data: {
      message_id: receipt.id, thread_id: receipt.threadId, from: email, to: [message.to],
      labels: ["sent", message.messageId], subject: message.subject, text: message.body,
    } };
    throw Error(tool);
  });
  await withSalesLock(home, async lease => {
    await expect(sendBusinessMail(lease, message)).rejects.toThrow("Lost response");
  });
  await withSalesLock(home, async lease => {
    expect(await confirmBusinessMail(lease, message)).toBeNull();
    expect(businessSalesStatus()).toMatchObject({ pending: { mills: 2 }, reservedMills: 2002 });
    await expect(sendBusinessMail(lease, message)).rejects.toThrow("unresolved business tool operation");
    more = false;
    expect(await confirmBusinessMail(lease, message)).toEqual(receipt);
    expect(businessSalesStatus()).toMatchObject({ pending: null, reservedMills: 2002 });
  });
  expect(call.mock.calls.map(([tool]) => tool)).toEqual([
    "AGENT_MAIL_SEND_MESSAGE", "AGENT_MAIL_LIST_MESSAGES", "AGENT_MAIL_LIST_MESSAGES", "AGENT_MAIL_GET_MESSAGE",
  ]);
});

it("requires a complete Gmail sales search before accepting the first matching receipt", async () => {
  const email = "seller@example.net";
  privateWrite("sales-mail-session.json", JSON.stringify({ clientId: "fixture", clientSecret: "fixture",
    accessToken: "fixture", refreshToken: "fixture", expiresAt: Date.now() + 86400000, email }));
  let more = true;
  const fetch = vi.fn(async (url: string) => {
    if (String(url).includes("/messages?")) return Response.json({
      messages: [{ id: receipt.id }], nextPageToken: more ? "another-page" : undefined,
    });
    expect(String(url)).toContain("/messages/sent-1?format=full");
    return Response.json({ ...receipt, labelIds: ["SENT"], payload: {
      mimeType: "text/plain", headers: [
        { name: "From", value: email }, { name: "To", value: message.to },
        { name: "Subject", value: message.subject }, { name: "Message-ID", value: "<" + message.messageId + ">" },
      ], body: { data: Buffer.from(message.body).toString("base64url") },
    } });
  });
  vi.stubGlobal("fetch", fetch);
  expect(await confirmSentMail(message)).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);
  more = false;
  expect(await confirmSentMail(message)).toEqual(receipt);
});
