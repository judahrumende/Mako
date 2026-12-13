import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chromium, webkit } from "playwright";
import { createDashboardServer } from "../dashboard/server.js";
import { salesDecisions, salesService } from "../dashboard/sales-service.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { claimSalesMail, finishSalesMail, recordSalesReply, salesLeads } from "../sales.js";
import { tools } from "./fixtures/business-tools.js";

const name = "archipelago-1234567890abcdef";
const email = `${name}@composio.agentmail.to`;
const buyer = "buyer@example.net";
const enquiry = {
  message_id: "question", thread_id: "original", labels: ["received"], from: buyer, to: [email],
  subject: "Supplier audit", extracted_text: "Please send a quote", timestamp: new Date().toISOString(),
};
let home: string;
const received: (typeof enquiry)[] = [];
let thread: (typeof enquiry)[];
const sent: Record<string, unknown>[] = [];
let receipt: Record<string, unknown> | undefined;
let receiptSummary: Record<string, unknown> | undefined;
let receiptReadCharge = "0";
let injectBuyerReplyBeforeDispatch: typeof enquiry | undefined;
let threadReadBeforeDispatch = false;
const check = () => salesService({ action: "check-replies" });

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "business-inbox-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  privateWrite("business-mcp.json", JSON.stringify({ key: "fixture-key", userId: "archipelago_fixture",
    sessionId: "trs_fixture", url: "https://backend.composio.dev/mcp/fixture" }));
  privateWrite("business-sales.json", JSON.stringify({
    market: "Australia", enabled: true, allowanceMills: 5000, reservedMills: 2000,
    pending: null, mailbox: { id: `${email}.fixture`, email, expiresAt: Date.now() + 86400000 },
    mailboxName: name, lastPoll: 0, cursor: null, receivedThrough: new Date(Date.now() - 60_000).toISOString(),
  }));
  enquiry.timestamp = new Date(Date.now() - 500).toISOString();
  received.push(enquiry);
  thread = received;
  vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
    if (init?.method !== "POST") return new Response(null, { status: 405 });
    const request = JSON.parse(String(init.body));
    const respond = (result: unknown) => Response.json({ jsonrpc: "2.0", id: request.id, result });
    if (request.method === "initialize") return respond({
      protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" },
    });
    if (request.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (request.method === "tools/list") {
      if (threadReadBeforeDispatch && injectBuyerReplyBeforeDispatch) {
        received.push(injectBuyerReplyBeforeDispatch);
        injectBuyerReplyBeforeDispatch = undefined;
        threadReadBeforeDispatch = false;
      }
      return respond({ tools });
    }
    const { name, arguments: args } = request.params;
    expect(args.inbox_id).toBe(`${email}.fixture`);
    const result = (data: unknown) => respond({ content: [{ type: "text", text: JSON.stringify({ successful: true,
      data, instant_charge: { currency: "USD", amount: name === "AGENT_MAIL_GET_MESSAGE" &&
        args.message_id === "receipt" ? receiptReadCharge : "0" } }) }] });
    if (name === "AGENT_MAIL_LIST_MESSAGES") {
      const matches = [...received, ...sent].filter(item =>
        (!args.after || String(item.timestamp) > args.after) && (!args.before || String(item.timestamp) <= args.before) &&
        args.labels.every((label: string) => Array.isArray(item.labels) && item.labels.includes(label)));
      const messages = matches.map(item => args.labels.includes("sent") ? { ...item, ...receiptSummary } : item);
      return result({ messages: messages.slice(0, args.limit) });
    }
    if (name === "AGENT_MAIL_GET_MESSAGE") return result([...received, ...sent].find(item => item.message_id === args.message_id));
    if (name === "AGENT_MAIL_GET_THREAD") {
      if (injectBuyerReplyBeforeDispatch) threadReadBeforeDispatch = true;
      return result({ messages: thread.filter(item => item.thread_id === args.thread_id) });
    }
    if (name === "AGENT_MAIL_REPLY_TO_MESSAGE" || name === "AGENT_MAIL_SEND_MESSAGE") {
      const threadId = thread.find(item => item.message_id === args.message_id)?.thread_id ?? "original";
      sent.push({ message_id: sent.length ? `receipt-${sent.length}` : "receipt", thread_id: threadId, labels: ["sent", ...args.labels], timestamp: new Date().toISOString(),
        from: email, to: [args.to], subject: "Re: Supplier audit", text: args.text, in_reply_to: args.message_id });
      if (receipt) return result({ ...sent.at(-1), ...receipt });
      throw new Error("Timeout after acceptance");
    }
    throw new Error("Unexpected fixture call");
  });
});

afterEach(() => {
  vi.useRealTimers();
  sent.length = received.length = 0;
  receipt = undefined;
  receiptSummary = undefined;
  receiptReadCharge = "0";
  injectBuyerReplyBeforeDispatch = undefined;
  threadReadBeforeDispatch = false;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

it("keeps a dedicated enquiry on its first thread and excludes other participants", async () => {
  await check();
  received.push({ ...enquiry, message_id: "other", thread_id: "another", timestamp: new Date().toISOString() },
    { ...enquiry, message_id: "third", from: "stranger@example.net", timestamp: new Date().toISOString() });
  await check();
  await check();
  expect(salesLeads()).toMatchObject([{ stage: "found", enquiry: { id: "question", threadId: "original" }, replies: [] }]);
  expect(sent).toEqual([]);
});

async function draft() {
  await check();
  const [{ id }] = salesLeads();
  await salesService({ action: "qualify", id, email: buyer, sender: email, approved: true,
    requestedAt: Date.parse(enquiry.timestamp), consent: "Buyer requested this quote." });
  await salesService({ action: "draft", id });
  return salesLeads()[0].messages[0];
}

it("accepts quoted commas in a single mailbox but not a second sender", async () => {
  received[0] = { ...enquiry, from: `"Buyer, Alex" <${buyer}>`, to: [`"Office, Sales" <${email}>`] };
  const { id } = await draft();
  const send = () => salesService({ action: "send", id, approved: true });
  thread = [{ ...enquiry, from: `stranger@example.org, "Buyer, Alex" <${buyer}>` }];
  await expect(send()).rejects.toThrow();
  expect(sent).toHaveLength(0);
  thread = received;
  receipt = { from: `"Office, Sales" <${email}>`, to: [`"Buyer, Alex" <${buyer}>`] };
  await expect(send()).resolves.toMatchObject({ id: "receipt" });
  expect(sent).toHaveLength(1);
});

it("does not attribute a stranger's complaint, bounce or forged failure subject to the thread owner", async () => {
  const { id } = await draft();
  const stranger = { ...enquiry, from: "another@example.net", timestamp: new Date().toISOString() };
  received.push({ ...stranger, message_id: "complaint", labels: ["received", "complained"] },
    { ...stranger, message_id: "bounce", labels: ["received", "bounced"] },
    { ...stranger, message_id: "spoof", subject: "Undeliverable: Supplier audit" });
  await check();
  await check();
  expect(salesLeads()).toMatchObject([{ stage: "qualified", notices: [], replies: [] }]);
  receipt = {};
  await expect(salesService({ action: "send", id, approved: true })).resolves.toMatchObject({ id: "receipt" });
  received.splice(1, 3, { ...enquiry, message_id: "daemon", from: "mailer-daemon@composio.agentmail.to",
    subject: "Undeliverable: Another message", timestamp: new Date().toISOString() });
  await check();
  expect(salesLeads()[0].notices).toEqual([]);
  received[1] = { ...enquiry, message_id: "real", labels: ["received", "complained"], timestamp: new Date().toISOString() };
  await check();
  await check();
  expect(salesLeads()).toMatchObject([{ stage: "declined", notices: [{ id: "real", kind: "complaint" }] }]);
});

it("records service mail and bounces once without turning either into a buyer reply", async () => {
  const { id } = await draft();
  const message = { ...enquiry, timestamp: new Date().toISOString() };
  received.push({ ...message, message_id: "vacation", subject: "Automatic reply: Supplier audit", extracted_text: "Out of office" },
    { ...message, message_id: "failure", labels: ["received", "bounced"] },
    { ...message, message_id: "unknown", thread_id: "unknown", from: "no-reply@example.org" });
  await check();
  await check();
  expect(await salesService()).toMatchObject({ leads: [{
    replies: [], notices: [
      { id: "vacation", account: email, threadId: "original", kind: "service" },
      { id: "failure", account: email, threadId: "original", kind: "bounce" },
    ],
  }] });
  await expect(salesService({ action: "send", id, approved: true })).rejects.toThrow(/bounce/);
  expect(sent).toEqual([]);
  expect(salesDecisions().pending).toContainEqual(expect.objectContaining({
    id: salesLeads()[0].id, reason: "Review bounced email",
  }));
});

it("shows the original mailbox instead of offering approval for a blocked draft", async () => {
  await draft();
  received.push({ ...enquiry, message_id: "failure", labels: ["received", "bounced"], timestamp: new Date().toISOString() });
  await check();
  const server = createDashboardServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected local listener.");
    const browser = await (process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium).launch();
    try {
      for (const [width, theme] of [[390, "light"], [1440, "dark"]] as const) {
        const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: "reduce" });
        await page.addInitScript(theme => localStorage.setItem("archipelago.theme", theme), theme);
        await page.goto(`http://127.0.0.1:${address.port}/work?view=sales`);
        const next = page.locator(".sales-next h3");
        await next.waitFor();
        expect(await next.innerText()).toBe("Review bounced email");
        await page.getByRole("button", { name: "Open prospect" }).press("Enter");
        const panel = page.locator(".sales-lead[open]");
        expect(await panel.innerText()).toContain(`Check the original mailbox at ${email}`);
        expect(await panel.getByText(/I approve this exact message/).count()).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        await page.context().setOffline(true);
        await page.locator("#sales-reload").press("Enter");
        await page.waitForFunction(() => {
          const status = document.querySelector("#sales-status")?.textContent;
          return status && status !== "Working…" && status !== "Saved.";
        });
        expect(await panel.innerText()).toContain("Sending blocked");
        await page.close();
      }
    } finally { await browser.close(); }
  } finally { server.close(); }
  expect(sent).toHaveLength(0);
}, 60_000);

it("keeps the send uncertain across restart until one exact receipt from the original thread", async () => {
  const { id } = await draft();
  const send = () => salesService({ action: "send", id, approved: true });
  const reconcile = () => salesService({ action: "check-sent", id });
  await expect(send()).rejects.toThrow(/unconfirmed/);
  expect(sent).toHaveLength(1);
  const reopened = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { salesLeads } from "./src/sales.ts";
    process.stdout.write(JSON.stringify(salesLeads()[0].messages));
  `], { encoding: "utf8" });
  expect(JSON.parse(reopened)).toMatchObject([{ id, state: "unconfirmed", threadId: "original", account: email }]);
  await expect(send()).rejects.toThrow();
  const original = sent[0];
  receiptSummary = { labels: ["sent", `${id}@archipelago.local`, "bounced"] };
  await expect(reconcile()).rejects.toThrow();
  receiptSummary = undefined;
  for (const changed of [{ thread_id: "other" }, { from: "elsewhere@example.org" }, { cc: ["other@example.net"] },
    { inbox_id: "other" }, { text: "different" }]) {
    sent[0] = { ...original, ...changed };
    await expect(reconcile()).rejects.toThrow();
    expect(salesLeads()[0].messages[0].state).toBe("unconfirmed");
  }
  sent[0] = original;
  await expect(reconcile()).resolves.toMatchObject({ id: "receipt", threadId: "original" });
  await expect(send()).rejects.toThrow();
  expect(sent).toHaveLength(1);
  received.push({ ...enquiry, message_id: "answer", timestamp: new Date().toISOString(), extracted_text: "Thanks" });
  await check();
  await check();
  expect(salesLeads()[0].replies).toMatchObject([{ id: "answer", from: buyer }]);
});

it("rejects a mismatched inbox and a misaddressed enquiry", async () => {
  const other = { ...enquiry, inbox_id: "other" };
  received[0] = other;
  await expect(check()).rejects.toThrow();
  expect(salesLeads()).toEqual([]);
  received[0] = { ...enquiry, to: ["other@example.org"] };
  await expect(check()).rejects.toThrow();
  expect(salesLeads()).toEqual([]);
});

it("blocks an approved reply when the provider no longer verifies the original buyer in that thread", async () => {
  const { id } = await draft();
  for (const messages of [[], [{ ...enquiry, from: "stranger@example.net" }], [{ ...enquiry, labels: ["received", "blocked"] }]]) {
    thread = messages;
    await expect(salesService({ action: "send", id, approved: true })).rejects.toThrow();
    expect(sent).toEqual([]);
  }
});

it("refreshes and re-approves a draft when a newer buyer reply arrives before sending", async () => {
  await draft();
  const original = salesLeads()[0].messages[0];
  const leadId = original.leadId;
  const newer = { ...enquiry, message_id: "newer-buyer-reply", timestamp: new Date(Date.now() + 1000).toISOString(),
    extracted_text: "Please update the quote with the new supplier list." };
  received.push(newer);
  thread = [...received];

  await expect(salesService({ action: "send", id: original.id, approved: true }))
    .rejects.toThrow(/newer buyer reply/);
  expect(sent).toEqual([]);
  expect(await salesService()).toMatchObject({
    leads: [{ messages: [{ id: original.id, staleReplyAnchor: true }] }],
  });

  const refreshed = await salesService({ action: "replace-draft", id: leadId, draftId: original.id });
  expect(refreshed.id).not.toBe(original.id);
  expect(refreshed.body).toContain(`I accept quote ${refreshed.id}`);
  expect(salesLeads()[0].messages.at(-1)).toMatchObject({
    id: refreshed.id, state: "draft", replyId: "newer-buyer-reply", quoteExpiresAt: original.quoteExpiresAt,
  });
  const reopened = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { salesLeads } from "./src/sales.ts";
    process.stdout.write(JSON.stringify(salesLeads()[0].messages.at(-1)));
  `], { encoding: "utf8" });
  expect(JSON.parse(reopened)).toMatchObject({ id: refreshed.id, state: "draft", replyId: "newer-buyer-reply" });

  await expect(salesService({ action: "send", id: original.id, approved: true })).rejects.toThrow();
  await expect(salesService({ action: "send", id: refreshed.id }))
    .rejects.toThrow(/Approve/);
  expect(sent).toEqual([]);
  receipt = {};
  await expect(salesService({ action: "send", id: refreshed.id, approved: true }))
    .resolves.toMatchObject({ threadId: "original" });
  expect(sent).toMatchObject([{ thread_id: "original", to: [buyer], in_reply_to: "newer-buyer-reply" }]);
});

it("blocks a buyer reply that arrives after preflight but before the provider send", async () => {
  const original = await draft();
  const newer = { ...enquiry, message_id: "last-boundary-reply", timestamp: new Date(Date.now() + 1000).toISOString(),
    extracted_text: "Please update the quote." };
  receipt = {};
  injectBuyerReplyBeforeDispatch = newer;

  await expect(salesService({ action: "send", id: original.id, approved: true }))
    .rejects.toThrow(/newer buyer reply/);
  expect(sent).toEqual([]);
  expect(salesLeads()[0].messages[0]).toMatchObject({ id: original.id, state: "draft", quoteExpiresAt: original.quoteExpiresAt });
  expect(salesLeads()[0].replies).toMatchObject([{ id: newer.message_id, from: buyer }]);

  const replacement = await salesService({ action: "replace-draft", id: original.leadId, draftId: original.id });
  expect(replacement.id).not.toBe(original.id);
  expect(salesLeads()[0].messages.at(-1)).toMatchObject({
    id: replacement.id, state: "draft", replyId: newer.message_id, quoteExpiresAt: original.quoteExpiresAt,
  });
  await expect(salesService({ action: "send", id: replacement.id })).rejects.toThrow(/Approve/);
  expect(sent).toEqual([]);

  await expect(salesService({ action: "send", id: replacement.id, approved: true }))
    .resolves.toMatchObject({ threadId: "original" });
  expect(sent).toMatchObject([{ thread_id: "original", to: [buyer], text: replacement.body, in_reply_to: newer.message_id }]);
});

it("sends the first quote in reply to the latest verified buyer email when the enquiry is no longer returned", async () => {
  await check();
  const [{ id }] = salesLeads();
  await salesService({ action: "qualify", id, email: buyer, sender: email, approved: true,
    requestedAt: Date.parse(enquiry.timestamp), consent: "Buyer requested this quote." });
  vi.setSystemTime(Date.now() + 60_000);
  const latest = { ...enquiry, message_id: "latest", timestamp: new Date(Date.now() - 1000).toISOString() };
  const earlier = { ...latest, message_id: "earlier", timestamp: new Date(Date.now() - 2000).toISOString() };
  received.push(earlier, latest, { ...latest, message_id: "elsewhere", thread_id: "another", timestamp: new Date().toISOString() },
    { ...latest, message_id: "stranger", from: "stranger@example.net", timestamp: new Date().toISOString() });
  await check();
  await check();
  expect(salesLeads()[0].replies.map(reply => reply.id)).toEqual(["earlier", "latest"]);
  await salesService({ action: "draft", id });
  const [quote] = salesLeads()[0].messages;
  const send = () => salesService({ action: "send", id: quote.id, approved: true });
  await expect(salesService({ action: "send", id: quote.id })).rejects.toThrow(/Approve/);
  thread = [earlier, { ...latest, from: "stranger@example.net" }];
  await expect(send()).rejects.toThrow(/verified/);
  expect(sent).toEqual([]);
  thread = [earlier, latest];
  receipt = {};
  await expect(send()).resolves.toMatchObject({ id: "receipt", threadId: "original" });
  await expect(send()).rejects.toThrow();
  expect(sent).toMatchObject([{ thread_id: "original", to: [buyer], text: quote.body, in_reply_to: "latest" }]);
  const reopened = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { salesLeads } from "./src/sales.ts";
    process.stdout.write(JSON.stringify(salesLeads()[0]));
  `], { encoding: "utf8" });
  expect(JSON.parse(reopened)).toMatchObject({
    enquiry: { id: "question", threadId: "original" },
    messages: [{ id: quote.id, state: "sent", account: email, threadId: "original", replyId: "latest" }],
  });
});

it("honours a buyer withdrawal beyond the stored preview even on another thread", async () => {
  const { id } = await draft();
  received.push({ ...enquiry, message_id: "withdrawal", thread_id: "other", timestamp: new Date().toISOString(),
    extracted_text: `${"a".repeat(8100)}\nSTOP` });
  await expect(salesService({ action: "send", id, approved: true })).rejects.toThrow();
  expect(sent).toEqual([]);
  expect(salesLeads()[0].stage).toBe("declined");
});

async function twoSentThreads() {
  const first = await draft();
  receipt = {};
  await salesService({ action: "send", id: first.id, approved: true });
  vi.setSystemTime(Date.now() + 60_000);
  await check();
  const followUp = async (id: string, threadId: string) => {
    recordSalesReply(first.leadId, { id, from: buyer, text: "Please quote again", receivedAt: Date.now() },
      { account: email, threadId, mode: "all" });
    await salesService({ action: "qualify", id: first.leadId, email: buyer, sender: email, approved: true,
      requestedAt: Date.now(), consent: `Buyer requested quote ${id}.` });
    await salesService({ action: "draft", id: first.leadId });
    return salesLeads()[0].messages.at(-1)!;
  };
  const second = await followUp("second", "original");
  claimSalesMail(second.id, email, true).beforeSend();
  finishSalesMail(second.id, { id: "newer", threadId: "current" });
  sent.push({ ...sent[0], message_id: "newer", thread_id: "current", text: second.body,
    labels: ["sent", `${second.id}@archipelago.local`] });
  return { first, followUp };
}

it("keeps the latest request on the current thread after a newer unrelated reply and restart", async () => {
  const { first } = await twoSentThreads();
  const id = first.leadId;
  const requestedAt = Date.now() + 1000;
  vi.setSystemTime(requestedAt + 1000);
  const request = { ...enquiry, thread_id: "current", message_id: "request", timestamp: new Date(requestedAt).toISOString() };
  received.push({ ...request, message_id: "earlier" }, request,
    { ...enquiry, message_id: "other", extracted_text: "Thanks", timestamp: new Date().toISOString() });
  await check();
  await check();
  expect(salesLeads()[0].replies.map(reply => reply.id)).toEqual(["second", "earlier", "request", "other"]);
  await salesService({ action: "draft", id });
  const next = salesLeads()[0].messages.at(-1)!;
  const reopened = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { salesLeads } from "./src/sales.ts";
    process.stdout.write(JSON.stringify(salesLeads()[0].messages.at(-1)));
  `], { encoding: "utf8" });
  expect(JSON.parse(reopened)).toMatchObject({ id: next.id, state: "draft", replyId: "request" });
  const send = () => salesService({ action: "send", id: next.id, approved: true });
  await expect(salesService({ action: "send", id: next.id })).rejects.toThrow(/Approve/);
  await expect(send()).rejects.toThrow(/permission/);
  await salesService({ action: "qualify", id, email: buyer, sender: email, approved: true,
    requestedAt, consent: "Buyer requested a new quote." });
  thread = received.filter(item => item !== request);
  await expect(send()).rejects.toThrow(/verified/);
  expect(sent).toHaveLength(2);
  thread = received;
  await expect(send()).resolves.toMatchObject({ threadId: "current" });
  await expect(send()).rejects.toThrow();
  expect(sent).toHaveLength(3);
  expect(sent[2]).toMatchObject({ thread_id: "current", to: [buyer], text: next.body });
  expect(salesLeads()[0].messages.at(-1)).toMatchObject({
    id: next.id, quoteExpiresAt: next.quoteExpiresAt, permission: { requestedAt, proof: "Buyer requested a new quote." },
  });
});

it("checks older threads for the buyer before dispatch, even outside the poll window and rotation", async () => {
  const { first, followUp } = await twoSentThreads();
  const next = await followUp("third", "current");
  thread = [{ ...enquiry, thread_id: "current", message_id: "third", timestamp: new Date().toISOString() }];
  sent[0].labels = ["sent", `${first.id}@archipelago.local`, "complained"];
  await expect(salesService({ action: "send", id: next.id, approved: true })).rejects.toThrow();
  expect(sent).toHaveLength(2);
  expect(salesLeads()[0]).toMatchObject({ stage: "declined", notices: [{ id: "receipt", threadId: "original" }] });
});

it("keeps an unreadable page pending but checks older receipts and later withdrawals", async () => {
  const first = await draft();
  receipt = {};
  await salesService({ action: "send", id: first.id, approved: true });
  vi.setSystemTime(Date.now() + 60_000);
  await check();
  sent[0].labels = ["sent", `${first.id}@archipelago.local`, "bounced"];
  const broken = { ...enquiry, message_id: "broken", extracted_text: "", timestamp: new Date().toISOString() };
  received.push(broken, { ...broken, message_id: "stop", extracted_text: "STOP" });
  await expect(check()).rejects.toThrow();
  await expect(check()).rejects.toThrow();
  expect(salesLeads()[0]).toMatchObject({ stage: "declined", notices: [{ id: "receipt", kind: "bounce" }] });
  broken.extracted_text = "Now readable";
  await check();
  expect(sent).toHaveLength(1);
});

it("retains an unexpected lifecycle read charge without dispatching another send", async () => {
  const { id } = await draft();
  receipt = {};
  await salesService({ action: "send", id, approved: true });
  vi.setSystemTime(Date.now() + 60_000);
  await check();
  receiptReadCharge = "0.005";
  await expect(check()).rejects.toThrow();
  await expect(check()).rejects.toThrow();
  expect(await salesService()).toMatchObject({ business: { reservedMills: 2007,
    pending: { operation: "Unexpected charge for inbox read", mills: 5 } } });
  expect(sent).toHaveLength(1);
});

it.each(["bounced", "complained"])("rechecks a %s label added after the mailbox cursor passed the send", async label => {
  const { id } = await draft();
  receipt = {};
  await salesService({ action: "send", id, approved: true });
  vi.setSystemTime(Date.now() + 60_000);
  await check();
  expect(salesLeads()[0].notices).toEqual([]);
  sent[0].labels = ["sent", `${id}@archipelago.local`, label];
  await check();
  await check();
  expect(salesLeads()[0]).toMatchObject({ stage: label === "complained" ? "declined" : "qualified",
    notices: [{ id: "receipt", kind: label === "complained" ? "complaint" : "bounce" }] });
  if (label === "bounced") expect(salesDecisions().pending).toContainEqual(expect.objectContaining({
    id: salesLeads()[0].id, reason: "Review bounced email",
  }));
  expect(sent).toHaveLength(1);
});

it("matches a provider complaint to the actual sent receipt, not another thread participant", async () => {
  const { id } = await draft();
  await expect(salesService({ action: "send", id, approved: true })).rejects.toThrow(/unconfirmed/);
  await salesService({ action: "check-sent", id });
  const complaint = { ...enquiry, from: email, to: [buyer], labels: ["sent", "complained"], message_id: "wrong", timestamp: new Date().toISOString() };
  received.push(complaint);
  await check();
  expect(salesLeads()[0].stage).toBe("qualified");
  sent[0].labels = ["sent", `${id}@archipelago.local`, "complained"];
  await check();
  await check();
  expect(salesLeads()[0]).toMatchObject({ stage: "declined", notices: [{ id: "receipt", kind: "complaint" }] });
  expect(sent).toHaveLength(1);
});

it.each([{ from: undefined }, { to: undefined }, { text: undefined }, { subject: undefined },
  { labels: ["received"] }, { labels: ["sent", "another@archipelago.local"] }])(
  "holds an incomplete or conflicting send receipt until exact recovery: %#", async change => {
    const { id } = await draft();
    receipt = change;
    const send = () => salesService({ action: "send", id, approved: true });
    await expect(send()).rejects.toThrow(/unconfirmed/);
    await expect(send()).rejects.toThrow();
    expect(await salesService()).toMatchObject({ business: { reservedMills: 2002, pending: { mills: 2 } } });
    expect(salesLeads()[0].messages).toMatchObject([{ state: "unconfirmed" }]);
    await expect(salesService({ action: "check-sent", id })).resolves.toMatchObject({ id: "receipt" });
    expect(sent).toHaveLength(1);
  });

it.each(["bounced", "complained"])("records a %s label after an incomplete receipt without confirming delivery", async label => {
  const { id } = await draft();
  receipt = { to: ["stranger@example.org"] };
  await expect(salesService({ action: "send", id, approved: true })).rejects.toThrow(/unconfirmed/);
  const reconcile = () => salesService({ action: "check-sent", id });
  sent[0].labels = ["sent", `${id}@archipelago.local`, label];
  sent[0].to = ["stranger@example.org"];
  await expect(reconcile()).rejects.toThrow();
  expect(salesLeads()[0].notices).toEqual([]);
  sent[0].to = [buyer];
  if (label === "complained") {
    vi.setSystemTime(Date.now() + 60_000);
    await check();
    await check();
  } else {
    await expect(reconcile()).rejects.toThrow();
    await expect(reconcile()).rejects.toThrow();
  }
  expect(salesLeads()[0]).toMatchObject({
    stage: label === "complained" ? "declined" : "qualified",
    notices: [{ id: "receipt", kind: label === "complained" ? "complaint" : "bounce" }],
  });
  sent[0].labels = ["sent", `${id}@archipelago.local`];
  await expect(reconcile()).rejects.toThrow();
  await expect(salesService({ action: "send", id, approved: true })).rejects.toThrow();
  expect(salesLeads()[0].messages).toMatchObject([{ state: "unconfirmed" }]);
  expect(await salesService()).toMatchObject({ business: { reservedMills: 2002, pending: { mills: 2 } } });
  expect(sent).toHaveLength(1);
});
