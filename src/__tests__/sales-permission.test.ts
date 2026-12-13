import Database from "better-sqlite3";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { salesService } from "../dashboard/sales-service.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { customerRecords } from "../customer-records.js";
import { addSalesLead, claimSalesMail, defaultSalesDraft, finishSalesMail, recordBusinessInbound, recordSalesReply, salesLeads, salesLead } from "../sales.js";

let home: string;
let id: string;
const email = "buyer@example.net";
const sender = "sales@example.org";
const grant = () => ({ requestedAt: Date.now(), action: "qualify", email, sender, purpose: "quote", channel: "email", basis: "request",
  consent: "Buyer asked us to email a supplier audit quote.", approved: true });

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-permission-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  privateWrite("sales-mail-session.json", JSON.stringify({ clientId: "client", clientSecret: "fixture",
    accessToken: "token", refreshToken: "refresh", check: { state: "connected", at: Date.now() }, email: sender, expiresAt: Date.now() + 120_000 }));
  id = addSalesLead({ organization: "Buyer", sourceUrl: "https://example.net", evidence: "Public directory" }).lead.id;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

function reopenedLead() {
  const saved = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { salesLead } from "./src/sales.ts";
    process.stdout.write(JSON.stringify(salesLead(process.argv[1])));
  `, id], { encoding: "utf8" });
  return JSON.parse(saved);
}

it("keeps Gmail service notices out of buyer replies and rechecks delivery failure before sending", async () => {
  await salesService({ ...grant(), id });
  const first = defaultSalesDraft(id);
  claimSalesMail(first.id, sender, true).beforeSend();
  finishSalesMail(first.id, { id: "receipt", threadId: "thread" });
  const mail = (id: string, from: string, subject: string, body: string) => ({
    id, threadId: "thread", internalDate: String(Date.now()), payload: {
      mimeType: "text/plain", headers: [{ name: "From", value: from }, { name: "Subject", value: subject },
        { name: "Message-ID", value: `<${id}@example.net>` }],
      body: { data: Buffer.from(body).toString("base64url") },
    },
  });
  const messages = [mail("buyer", email, "Re: audit", "Please quote in AUD"),
    mail("vacation", email, "Automatic reply: audit", `I accept quote ${first.id}`)];
  let sends = 0;
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.includes("/messages/send")) sends++;
    return Response.json({ id: "thread", messages });
  });
  await salesService({ action: "check-replies" });
  await salesService({ action: "check-replies" });
  expect(salesLead(id).replies).toMatchObject([{ id: "buyer" }]);
  await salesService({ ...grant(), id, consent: "Buyer asked for AUD." });
  const next = defaultSalesDraft(id, "AUD");
  messages.push(mail("unrelated", "unknown@example.net", "Automatic reply", "Away"));
  await expect(salesService({ action: "send", id: next.id, approved: true })).rejects.toThrow();
  expect(sends).toBe(0);
  messages.pop();
  messages.push(mail("failure", "mailer-daemon@example.org", "Delivery failed", "Mailbox unavailable"));
  await expect(salesService({ action: "send", id: next.id, approved: true })).rejects.toThrow();
  expect(sends).toBe(0);
  expect(reopenedLead()).toMatchObject({ notices: [{ kind: "service" }] });
});

it("only attributes authenticated Gmail failures for the original buyer and message", async () => {
  const account = "sales@gmail.com";
  privateWrite("sales-mail-session.json", JSON.stringify({ clientId: "client", clientSecret: "fixture",
    accessToken: "token", refreshToken: "refresh", check: { state: "connected", at: Date.now() }, email: account, expiresAt: Date.now() + 120_000 }));
  await salesService({ ...grant(), sender: account, id });
  const first = defaultSalesDraft(id);
  claimSalesMail(first.id, account, true).beforeSend();
  finishSalesMail(first.id, { id: "receipt", threadId: "thread" });
  const failure = (message: string, recipient: string, original: string, auth = "pass") => ({
    id: message, threadId: "thread", internalDate: String(Date.now()), payload: {
      mimeType: "multipart/report", headers: [
        { name: "From", value: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>" },
        { name: "To", value: account },
        { name: "Authentication-Results", value: `mx.google.com; dkim=${auth} header.i=@googlemail.com` },
        { name: "In-Reply-To", value: `<${original}@archipelago.local>` },
      ], parts: [{ mimeType: "message/delivery-status", body: {
        data: Buffer.from(`Reporting-MTA: dns; googlemail.com\r\n\r\nFinal-Recipient: rfc822; ${recipient}\r\nAction: failed\r\nStatus: 5.1.1\r\n`).toString("base64url"),
      } }],
    },
  });
  const messages = [failure("wrongbuyer", "another@example.org", first.id), failure("wrongmail", email, "other"),
    failure("spoof", email, first.id, "fail")];
  vi.stubGlobal("fetch", async () => Response.json({ id: "thread", messages }));
  await salesService({ action: "check-replies" });
  expect(salesLead(id)).toMatchObject({ notices: [], replies: [] });
  messages.push(failure("real", email, first.id));
  await salesService({ action: "check-replies" });
  await salesService({ action: "check-replies" });
  expect(reopenedLead()).toMatchObject({ notices: [{ id: "real", kind: "bounce" }], replies: [] });
});

it("does not reconcile a Gmail timeout against another thread", async () => {
  await salesService({ ...grant(), id });
  const first = defaultSalesDraft(id);
  claimSalesMail(first.id, sender, true).beforeSend();
  finishSalesMail(first.id, { id: "receipt", threadId: "thread" });
  recordSalesReply(id, { id: "new", from: email, text: "Please quote in AUD", receivedAt: Date.now() },
    { account: sender, threadId: "thread", mode: "all" });
  await salesService({ ...grant(), id, consent: "Buyer asked for AUD." });
  const next = defaultSalesDraft(id, "AUD");
  claimSalesMail(next.id, sender, true).beforeSend();
  finishSalesMail(next.id);
  let threadId = "wrong";
  vi.stubGlobal("fetch", async (url: string) => url.includes("/messages?") ? Response.json({ messages: [{ id: "match" }] }) :
    Response.json({ id: "match", threadId, labelIds: ["SENT"], payload: {
      mimeType: "text/plain", headers: [{ name: "From", value: sender }, { name: "Subject", value: next.subject },
        { name: "To", value: email }, { name: "Message-ID", value: `<${next.id}@archipelago.local>` }],
      body: { data: Buffer.from(next.body).toString("base64url") },
    } }));
  const reconcile = () => salesService({ action: "check-sent", id: next.id });
  await expect(reconcile()).rejects.toThrow();
  expect(salesLead(id).messages.at(-1)?.state).toBe("unconfirmed");
  threadId = "thread";
  await expect(reconcile()).resolves.toMatchObject({ id: "match", threadId });
});

it.each([
  { recipient: email, from: email, legacy: false },
  { recipient: "a.b+intro@googlemail.com", from: "ab@gmail.com", legacy: false },
  { recipient: email, from: email, legacy: "body" },
  { recipient: email, from: email, legacy: "subject" },
])("checks Gmail withdrawals for $recipient before dispatch, legacy=$legacy", async ({ recipient, from, legacy }) => {
  await salesService({ ...grant(), id, email: recipient });
  const first = defaultSalesDraft(id);
  claimSalesMail(first.id, sender, true).beforeSend();
  finishSalesMail(first.id, { id: "receipt", threadId: "thread" });
  recordSalesReply(id, { id: "new", from: recipient, text: "Please quote in AUD", receivedAt: Date.now() },
    { account: sender, threadId: "thread", mode: "all" });
  await salesService({ ...grant(), id, email: recipient, consent: "Buyer asked for AUD." });
  const next = defaultSalesDraft(id, "AUD");
  const receivedAt = Date.now();
  if (legacy) {
    const db = new Database(path.join(home, "sales.db"));
    try {
      db.prepare(`INSERT INTO sales_replies (id,leadId,"from",text,receivedAt) VALUES (?,?,?,?,?)`)
        .run("withdraw", id, recipient, legacy === "body" ? "STOP" : "Thanks", receivedAt);
    } finally { db.close(); }
  }
  let sent = false;
  let author = from;
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.includes("/messages/send")) {
      sent = true;
      return Response.json({ id: "second", threadId: "thread" });
    }
    return Response.json({ id: "thread", messages: [{ id: "withdraw", internalDate: String(receivedAt), payload: {
      mimeType: "text/plain", headers: [{ name: "From", value: author }, { name: "Message-ID", value: "<stop@example.net>" },
        { name: "Subject", value: legacy === "subject" ? "STOP" : "Re: quote" }],
      body: { data: Buffer.from(legacy ? "Thanks" : "Please remove me.").toString("base64url") },
    } }] });
  });
  if (legacy === "subject") {
    recordBusinessInbound(sender, { id: "withdraw", threadId: "thread", from, subject: "STOP", text: "Thanks", receivedAt });
    author = "other@example.org";
    await salesService({ action: "check-replies" });
    expect(salesLead(id).stage).toBe("qualified");
    author = from;
  }
  await expect(salesService({ action: "send", id: next.id, approved: true })).rejects.toThrow(/permission/);
  expect(sent).toBe(false);
  expect(salesLead(id).stage).toBe("declined");
  expect(salesLead(id).messages.at(-1)?.state).toBe("draft");
  if (legacy === "subject") {
    await salesService({ action: "check-replies" });
    expect(reopenedLead()).toMatchObject({ stage: "declined", replies: [{ id: "new" }, { id: "withdraw", text: "Thanks" }] });
  }
});

it("does not qualify a listing, an introduction, an expired referral or an unrelated request", async () => {
  const requestedAt = Date.now() - 31 * 86_400_000;
  for (const other of [{ basis: "public" }, { basis: "referral" }, { basis: "referral", directOptIn: true, requestedAt },
    { purpose: "support" }, { channel: "phone" }]) {
    await expect(salesService({ ...grant(), id, ...other })).rejects.toThrow();
    expect(salesLead(id).stage).toBe("found");
  }
});

it("keeps the direct opt-in and sender with an uncertain response across reopen and reconciliation", async () => {
  const requestedAt = Date.now() - 1000;
  await salesService({ ...grant(), id, basis: "referral", directOptIn: true, requestedAt });
  const draft = defaultSalesDraft(id);
  expect(() => claimSalesMail(draft.id, "another@example.org", true)).toThrow(/mailbox/);
  claimSalesMail(draft.id, sender, true).beforeSend();
  finishSalesMail(draft.id);
  const permission = { recipient: email, sender, purpose: "quote", channel: "email", basis: "referral",
    requestedAt, expiresAt: requestedAt + 30 * 86_400_000, proof: grant().consent };
  await salesService({ ...grant(), id, consent: "A different request" });
  await expect(salesService()).resolves.toMatchObject({ leads: [{ messages: [{ state: "unconfirmed", permission }] }] });
  expect(reopenedLead()).toMatchObject({ messages: [{ state: "unconfirmed", permission }] });
  expect(() => claimSalesMail(draft.id, sender, true)).toThrow();
  finishSalesMail(draft.id, { id: "receipt", threadId: "thread" });
  expect(salesLead(id).messages).toMatchObject([{ state: "sent", permission }]);
});

it("keeps a withdrawal effective for Gmail aliases without granting authority across addresses", async () => {
  const alias = "a.b+referral@googlemail.com";
  await salesService({ ...grant(), id, email: alias });
  customerRecords({ kind: "customer", leadId: id, email: alias }).withdrawPermission();
  const other = addSalesLead({ organization: "Another team", sourceUrl: "https://second.example", evidence: "Referral" });
  await expect(salesService({ ...grant(), id: other.lead.id, email: "ab@gmail.com" })).rejects.toThrow(/opted out/);
});

it("binds an Owner-confirmed request to the connected mailbox even before the first send", async () => {
  await salesService({ ...grant(), id, sender: undefined });
  const draft = defaultSalesDraft(id);
  expect(() => claimSalesMail(draft.id, "another@example.org", true)).toThrow(/mailbox/);
});

it("requires a fresh quote permission after an unrelated reply and rechecks it during preparation", async () => {
  await salesService({ ...grant(), id });
  const draft = defaultSalesDraft(id);
  claimSalesMail(draft.id, sender, true).beforeSend();
  finishSalesMail(draft.id, { id: "receipt", threadId: "thread" });
  recordSalesReply(id, { id: "support", from: email, text: "Where is your privacy policy?", receivedAt: Date.now() },
    { account: sender, threadId: "thread", mode: "all" });
  const next = defaultSalesDraft(id);
  expect(() => claimSalesMail(next.id, sender, true)).toThrow(/permission/);
  await salesService({ ...grant(), id, consent: "Buyer requested a new quote by phone." });
  const preparing = claimSalesMail(next.id, sender, true);
  await salesService({ ...grant(), id, consent: "Buyer changed the request during preparation." });
  expect(() => preparing.beforeSend()).toThrow(/permission/);
});

it("rejects undated requests and disconnected or mismatched sender mailboxes", async () => {
  fs.unlinkSync(path.join(home, "sales-mail-session.json"));
  await expect(salesService({ ...grant(), id, requestedAt: Date.now() })).rejects.toThrow(/mailbox/);
  privateWrite("sales-mail-session.json", JSON.stringify({ clientId: "client", clientSecret: "fixture",
    accessToken: "token", refreshToken: "refresh", check: { state: "connected", at: Date.now() }, email: sender, expiresAt: Date.now() + 120_000 }));
  await expect(salesService({ ...grant(), id, requestedAt: undefined })).rejects.toThrow(/when/);
  await expect(salesService({ ...grant(), id, sender: "other@example.org", requestedAt: Date.now() })).rejects.toThrow(/mailbox/);
  expect(salesLead(id).stage).toBe("found");
});

it("applies an unqualified enquiry's opt-out to linked recipients", async () => {
  await salesService({ action: "restart-demand-test", hypothesis: "Review requests", approved: true });
  await salesService({ ...grant(), id });
  const draft = defaultSalesDraft(id);
  const enquiry = { id: "question", threadId: "separate", from: "other@example.net", subject: "Audit", text: "What does it cost?", receivedAt: Date.now() };
  recordBusinessInbound(sender, enquiry);
  const found = salesLeads().find(lead => lead.enquiry?.id === enquiry.id);
  await salesService({ action: "link-demand-organization", leadId: found?.id, organizationId: id, evidence: "Verified shared buyer", approved: true });
  recordBusinessInbound(sender, { ...enquiry, text: "STOP" });
  expect(salesLeads().find(lead => lead.id === found?.id)?.stage).toBe("found");
  recordBusinessInbound(sender, { ...enquiry, id: "withdraw", text: "STOP" });
  expect(() => claimSalesMail(draft.id, sender, true)).toThrow(/opted out/);
});

it("polls Gmail aliases for withdrawals but not positive replies", async () => {
  await salesService({ ...grant(), id, email: "a.b+offer@googlemail.com" });
  const draft = defaultSalesDraft(id);
  claimSalesMail(draft.id, sender, true).beforeSend();
  finishSalesMail(draft.id, { id: "receipt", threadId: "thread" });
  const message = (id: string, text: string) => ({ id, internalDate: String(Date.now()), payload: {
    mimeType: "text/plain", headers: [{ name: "From", value: "Buyer <ab@gmail.com>" }],
    body: { data: Buffer.from(text).toString("base64url") },
  } });
  vi.stubGlobal("fetch", async () => Response.json({ id: "thread", messages: [
    message("alias", `I accept quote ${draft.id}`), message("stop", "STOP"),
  ] }));
  await salesService({ action: "check-replies" });
  expect(salesLead(id)).toMatchObject({ stage: "declined", replies: [{ id: "stop" }] });
});
