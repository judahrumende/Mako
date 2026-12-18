import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { salesService } from "../dashboard/sales-service.js";
import { createConfiguredAgent, setUnattended } from "../local-config.js";
import { readFinanceRecords, withFinance } from "../manual-finance.js";
import { previewEnquiries } from "../public-enquiry.js";
import { withdrawPermission } from "../sales-permission.js";
import {
  approvedSalesOrder, claimSalesMail, defaultSalesDraft, draftSalesMail, finishSalesMail, qualifySalesLead, recordBusinessInbound,
  recordSalesReply, salesLeads, salesMailThread,
} from "../sales.js";
import { readAgentSnapshot } from "../state/agent-snapshot.js";
import { JobStore } from "../state/jobs.js";

let home: string;
let site: Awaited<ReturnType<typeof previewEnquiries>>;

beforeEach(async () => {
  home = mkdtempSync(path.join(tmpdir(), "public-enquiry-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const chief = await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Review.", openRouterKey: "fixture" });
  setUnattended(chief, { dailyLimitNanos: 1, lifetimeLimitNanos: 1, maxRequestNanos: 1 });
  withFinance(finance => finance.saveBusinessIdentity({
    name: "Private Fixture", abn: "51824753556", contact: "billing@example.net", gst: "not-registered", approved: true,
  }));
  site = await previewEnquiries();
});

afterEach(async () => {
  await site?.close();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

async function form() {
  const html = await (await fetch(site.origin)).text();
  const revision = html.match(/name="revision" value="([^"]+)"/)?.[1];
  if (!revision) throw new Error("Missing terms");
  return { revision, email: "buyer@example.org", organization: "Fixture Parts", contact: "email" };
}

function submit(fields: Record<string, string>, origin = site.origin) {
  return fetch(`${site.origin}/enquiries`, { method: "POST", headers: { origin }, body: new URLSearchParams(fields) });
}

it("records a quote request once across concurrent submissions and restart without qualifying or billing it", async () => {
  const fields = await form();
  const responses = await Promise.all([submit(fields), submit(fields)]);
  expect(responses.map(response => response.status)).toEqual([202, 202]);
  await site.close();
  site = await previewEnquiries();
  await submit({ ...fields, email: fields.email.toUpperCase(), organization: "Changed" });
  await expect(salesService()).resolves.toMatchObject({
    leads: [{ stage: "found", organization: fields.organization, email: fields.email,
      evidence: expect.stringContaining("Public site · one quote by email"), consent: null, consentAt: null,
      orderId: null, messages: [], replies: [] }],
    orders: [], customers: 0, experiments: [], summary: { webRequests: 1, qualified: 0, drafts: 0 },
  });
  expect(readFinanceRecords(records => records.receipts("chief-of-staff"))).toEqual([]);
  expect(() => draftSalesMail(salesLeads()[0].id, "Supplier audit", "Quote")).toThrow(/permission/);
  expect(readAgentSnapshot("chief-of-staff", db => new JobStore(db, false).recent())).toEqual([]);
  expect(await (await fetch(site.origin)).text()).not.toContain(fields.email);
});

const mailbox = "sales@example.org";
function enquiry(from: string) {
  return { id: "inbound", threadId: "quote-thread", from, receivedAt: Date.now(),
    subject: "Supplier audit", text: "Can you compare our lists?" };
}

it.each(["person@gmail.com", "per.son+tag@googlemail.com"])("keeps the inbox enquiry from %s after an unverified web request", async from => {
  const fields = { ...await form(), email: "person@gmail.com", organization: "Unverified Name" };
  expect((await submit(fields)).status).toBe(202);
  const [lead] = salesLeads();
  const message = { ...enquiry(from), text: "Private enquiry fixture text" };
  recordBusinessInbound(mailbox, message);
  await site.close();
  site = await previewEnquiries();
  recordBusinessInbound(mailbox, message);
  await submit(fields);
  await expect(salesService()).resolves.toMatchObject({
    leads: [{ id: lead.id, stage: "found", organization: from, email: from, consent: null, consentAt: null,
      enquiry: { ...message, account: mailbox }, messages: [], replies: [] }],
    orders: [], customers: 0, summary: { qualified: 0, drafts: 0 },
  });
  const [queuedReview] = readAgentSnapshot("chief-of-staff", db => new JobStore(db, false).recent());
  expect(queuedReview.prompt).toBe(`Review incoming sales mail for ${lead.id}`);
  expect(queuedReview.prompt).not.toContain(message.text);
  expect(() => draftSalesMail(lead.id, "Supplier audit", "Quote")).toThrow(/permission/);
});

it.each([
  ["per.son+tag@googlemail.com", "person@gmail.com"],
  ["person@gmail.com", "per.son+tag@googlemail.com"],
])("reviews each genuine enquiry from %s then %s once without granting permission", async (from, next) => {
  await submit({ ...await form(), email: "person@gmail.com" });
  const [lead] = salesLeads();
  const first = enquiry(from);
  recordBusinessInbound(mailbox, first);
  const followup = { ...first, from: next, id: "followup", text: "What files?" };
  recordBusinessInbound(mailbox, followup);
  await site.close();
  site = await previewEnquiries();
  recordBusinessInbound(mailbox, first);
  recordBusinessInbound(mailbox, followup);
  expect(salesLeads()).toMatchObject([{ id: lead.id, stage: "found", email: next, enquiry: followup,
    consent: null, messages: [], replies: [] }]);
  expect(readAgentSnapshot("chief-of-staff", db => new JobStore(db, false).recent())).toHaveLength(2);
  expect(() => draftSalesMail(lead.id, "Supplier audit", "Quote")).toThrow(/permission/);
  qualifySalesLead(lead.id, next, "Separate fixture confirmation", { requestedAt: Date.now() }, mailbox);
  const approved = salesLeads();
  recordBusinessInbound(mailbox, { ...first, id: "not-authorized" });
  expect(salesLeads()).toEqual(approved);
});

it("shows the latest inbox sender in customer history when enquiry timestamps tie", async () => {
  const first = enquiry("person@gmail.com");
  const latest = { ...first, id: "followup", from: "per.son+tag@googlemail.com" };
  recordBusinessInbound(mailbox, first);
  recordBusinessInbound(mailbox, latest);
  await site.close();
  site = await previewEnquiries();
  recordBusinessInbound(mailbox, first);

  const [lead] = salesLeads();
  const query = new URLSearchParams({ history: lead.id });
  await expect(salesService(undefined, undefined, query)).resolves.toMatchObject({
    contacts: [{ id: lead.id, email: latest.from, stage: "found" }],
  });
  expect(() => qualifySalesLead(lead.id, first.from, "Stale sender", { requestedAt: Date.now() }, mailbox))
    .toThrow(/sender of the recorded enquiry/);
  expect(salesLeads()).toMatchObject([{ enquiry: latest, consent: null, messages: [] }]);
});

it.each(["private", "web"])("limits a saved two-thread %s lead to the quoted conversation after restart", async source => {
  const from = "person@gmail.com";
  if (source === "web") await submit({ ...await form(), email: from });
  const first = enquiry(from);
  recordBusinessInbound(mailbox, first);
  const [lead] = salesLeads();
  const second = { ...first, id: "second", threadId: "second-thread" };
  recordBusinessInbound(mailbox, second);
  expect(salesLeads()[0].enquiry).toMatchObject(first);

  // Older fleets could save both enquiries on the same lead.
  const db = new Database(path.join(home, "sales.db"));
  try {
    db.prepare("INSERT INTO sales_inbound VALUES (?,?,?,?,?,?,?,?)")
      .run(second.id, lead.id, mailbox, second.threadId, from, second.subject, second.text, second.receivedAt);
  } finally { db.close(); }
  qualifySalesLead(lead.id, from, "Requested audit", { requestedAt: Date.now() }, mailbox);
  const draft = defaultSalesDraft(lead.id, "USD", "2027-01-15");
  expect(salesMailThread(draft.id)).toBe(second.threadId);
  claimSalesMail(draft.id, mailbox, true).beforeSend();
  finishSalesMail(draft.id, { id: "sent", threadId: second.threadId });
  const reply = { ...first, id: "wrong", text: `I accept quote ${draft.id}`, receivedAt: Date.now() };
  recordBusinessInbound(mailbox, reply);
  await site.close();
  site = await previewEnquiries();
  recordBusinessInbound(mailbox, { ...reply, threadId: second.threadId });
  const accept = (replyId: string) => approvedSalesOrder({ id: lead.id, replyId, approved: true,
    terms: { offer: "audit", period: null }, inputFingerprint: "files", sourceDigest: "source", priorFingerprints: new Map() });
  expect(() => accept(reply.id)).toThrow();
  expect(() => defaultSalesDraft(lead.id)).toThrow(/new reply/);
  const right = { ...reply, id: "right", threadId: second.threadId };
  recordBusinessInbound(mailbox, { ...right, id: "alias", from: "per.son+tag@googlemail.com" });
  expect(() => accept("alias")).toThrow();
  expect(salesLeads()[0].orderHistory).toEqual([]);
  recordBusinessInbound(mailbox, right);
  recordBusinessInbound(mailbox, right);
  expect(accept(right.id).acceptance.quoteId).toBe(draft.id);
  expect(accept(right.id).acceptance.orderId).toBe(salesLeads()[0].orderHistory[0].orderId);
  expect(salesLeads()[0].orderHistory).toHaveLength(1);
  recordBusinessInbound(mailbox, { ...reply, id: "withdraw", text: "STOP" });
  expect(salesLeads()[0].stage).toBe("declined");
});

it("keeps a complaint on the verified mailbox when a web buyer uses two aliases on one thread", async () => {
  const first = enquiry("person@gmail.com");
  const latest = { ...first, id: "followup", from: "per.son+tag@googlemail.com" };
  const fields = { ...await form(), email: first.from };
  await submit(fields);
  recordBusinessInbound(mailbox, first);
  recordBusinessInbound(mailbox, latest);
  const [lead] = salesLeads();
  qualifySalesLead(lead.id, latest.from, "Separate fixture permission", { requestedAt: Date.now() }, mailbox);
  const draft = defaultSalesDraft(lead.id, "USD", "2027-01-15");
  const claimed = claimSalesMail(draft.id, mailbox, true);
  expect(claimed.to).toBe(latest.from);
  claimed.beforeSend();
  finishSalesMail(draft.id, { id: "sent", threadId: first.threadId });
  const complaint = { ...latest, id: "sent", from: mailbox, failedRecipient: latest.from, notice: "complaint" } as const;
  recordBusinessInbound("other@example.net", { ...complaint, from: "other@example.net" });
  expect(salesLeads()[0]).toMatchObject({ stage: "qualified", notices: [] });
  recordBusinessInbound(mailbox, complaint);
  await submit(fields);
  expect(salesLeads()).toMatchObject([{ stage: "declined", notices: [{ id: "sent", kind: "complaint" }] }]);
});

it("does not let a web alias append to or duplicate private mail history", async () => {
  const message = enquiry("person@gmail.com");
  recordBusinessInbound(mailbox, message);
  const [original] = salesLeads();
  const fields = { ...await form(), email: "per.son+tag@googlemail.com", organization: "Spoofed Parts" };
  expect((await submit(fields)).status).toBe(202);
  await site.close();
  site = await previewEnquiries();
  await submit(fields);
  recordBusinessInbound(mailbox, message);
  expect(salesLeads()).toEqual([original]);
  await expect(salesService()).resolves.toMatchObject({ summary: { webRequests: 0 } });
  expect(readAgentSnapshot("chief-of-staff", db => new JobStore(db, false).recent())).toHaveLength(1);
  await salesService({ action: "decline", id: original.id });
  const preview = await salesService({ action: "preview-retention", id: original.id });
  if (!preview || typeof preview !== "object" || !("revision" in preview)) throw new Error("Missing removal preview");
  await expect(salesService({ action: "remove-records", id: original.id, revision: preview.revision, approved: true }))
    .resolves.toMatchObject({ status: "removed", counts: { enquiries: 1 } });
  await submit(fields);
  recordBusinessInbound(mailbox, message);
  expect(salesLeads()).toEqual([]);
});

it("does not assign another recipient's private thread to a web request", async () => {
  const fields = await form();
  recordBusinessInbound(mailbox, enquiry("another@example.org"));
  await submit(fields);
  const original = salesLeads();
  recordBusinessInbound(mailbox, { ...enquiry(fields.email), id: "unrelated" });
  expect(salesLeads()).toEqual(original);
});

it("reserves the web buyer's thread only in its own mailbox", async () => {
  const fields = await form();
  await submit(fields);
  const first = enquiry(fields.email);
  recordBusinessInbound(mailbox, first);
  const [lead] = salesLeads();
  qualifySalesLead(lead.id, fields.email, "Fixture confirmation", { requestedAt: Date.now() }, mailbox);
  const draft = defaultSalesDraft(lead.id, "USD", "2027-01-15");
  expect(salesMailThread(draft.id)).toBe(first.threadId);
  const other = { ...enquiry("other@example.org"), id: "other" };
  recordBusinessInbound(mailbox, other);
  expect(salesLeads()).toHaveLength(1);
  recordBusinessInbound("another@example.org", other);
  expect(salesLeads().map(row => row.enquiry?.from).sort()).toEqual([first.from, other.from]);
  recordBusinessInbound(mailbox, { ...other, id: "withdraw", text: "STOP" });
  expect(salesLeads().find(row => row.enquiry?.from === other.from)?.stage).toBe("declined");
  expect(salesMailThread(draft.id)).toBe(first.threadId);
});

it("blocks both routes on conflicting sent and inbound evidence but still honors withdrawals", async () => {
  const fields = await form();
  await submit(fields);
  const incoming = enquiry(fields.email);
  recordBusinessInbound(mailbox, incoming);
  const [lead] = salesLeads();
  qualifySalesLead(lead.id, fields.email, "Fixture permission", { requestedAt: Date.now() }, mailbox);
  const draft = defaultSalesDraft(lead.id, "USD", "2027-01-15");
  const pending = claimSalesMail(draft.id, mailbox, true);
  const other = "other@example.org";
  await submit({ ...fields, email: other });
  const second = salesLeads().find(row => row.email === other);
  if (!second) throw new Error("Missing second lead");
  qualifySalesLead(second.id, other, "Fixture permission", { requestedAt: Date.now() }, mailbox);
  const sent = defaultSalesDraft(second.id);
  claimSalesMail(sent.id, mailbox, true);
  finishSalesMail(sent.id, { id: "receipt", threadId: incoming.threadId });
  const before = salesLeads();
  recordBusinessInbound(mailbox, { ...incoming, id: "first-reply" });
  const reply = { ...enquiry(other), id: "second-reply" };
  recordBusinessInbound(mailbox, reply);
  expect(salesLeads()).toEqual(before);
  expect(recordSalesReply(second.id, reply, { account: mailbox, threadId: reply.threadId, mode: "all" })).toBe(false);
  for (const message of [draft, sent]) expect(() => salesMailThread(message.id)).toThrow(/thread/);
  expect(() => pending.beforeSend()).toThrow(/thread/);
  recordBusinessInbound(mailbox, { ...reply, id: "withdraw", text: "STOP" });
  expect(salesLeads().find(row => row.id === second.id)?.stage).toBe("declined");
  expect(salesLeads().find(row => row.id === lead.id)?.stage).toBe("qualified");
});

it("does not transfer an approved recipient's permission to a different inbox address", async () => {
  const fields = { ...await form(), email: "person@gmail.com" };
  await submit(fields);
  const [lead] = salesLeads();
  qualifySalesLead(lead.id, fields.email, "Separate fixture confirmation", { requestedAt: Date.now() }, mailbox);
  const original = salesLeads();
  recordBusinessInbound("other@example.org", enquiry("per.son+tag@googlemail.com"));
  expect(salesLeads()).toEqual(original);
});

it("keeps distinct addresses outside Gmail separate", async () => {
  const message = enquiry("person@example.org");
  recordBusinessInbound(mailbox, message);
  await submit({ ...await form(), email: "per.son+tag@example.org" });
  expect(salesLeads().map(lead => lead.enquiry?.from ?? lead.email).sort())
    .toEqual(["per.son+tag@example.org", message.from]);
});

it("cannot redirect an open form to a different fleet with the same identity revision", async () => {
  const fields = await form();
  vi.stubEnv("ARCHIPELAGO_HOME", path.join(home, "other"));
  await createConfiguredAgent({ id: "chief-of-staff", name: "Other Chief", instructions: "Review.", openRouterKey: "fixture" });
  withFinance(finance => finance.saveBusinessIdentity({
    name: "Second Fixture", abn: "51824753556", contact: "other@example.net", gst: "not-registered", approved: true,
  }));
  expect((await submit(fields)).status).toBe(409);
  expect(salesLeads()).toEqual([]);
});

it("serves the fleet offer, not the fleet", async () => {
  const response = await fetch(site.origin);
  expect(response.status).toBe(200);
  const page = await response.text();
  for (const text of ["Synthetic example", "AUD $299.00", "two business days", "Privacy:", "Refunds:", "Request a quote"]) {
    expect(page).toContain(text);
  }
  expect(page).not.toMatch(/Private Fixture|billing@example|51824753556|chief-of-staff/);
  for (const route of ["/api/sales", "/api/payments", "/agents", "/work", "/sales.db", "/workspace", "/agent.json"]) {
    expect((await fetch(site.origin + route)).status).toBe(404);
  }
  await expect(salesService()).resolves.toMatchObject({ leads: [], customers: 0, orders: [] });
});

it("rejects stale, cross-origin, oversized, malformed and ambiguous requests before recording contact", async () => {
  const fields = await form();
  expect((await submit(fields, "https://example.org")).status).toBe(403);
  expect((await submit({ ...fields, organization: "x".repeat(5000) })).status).toBe(413);
  expect((await submit({ ...fields, revision: "old" })).status).toBe(409);
  for (const invalid of [{ contact: "" }, { contact: "marketing" }, { email: "missing" },
    { organization: "<script>" }, { organization: " \n" }, { approved: "true" }]) {
    expect((await submit({ ...fields, ...invalid })).status).toBe(400);
  }
  expect(salesLeads()).toEqual([]);
});

it("does not expose or revive withdrawn recipients, even via aliases", async () => {
  const fields = await form();
  recordBusinessInbound("inbox@example.org", {
    id: "stop", threadId: "thread", from: "person@gmail.com", receivedAt: Date.now(), subject: "Stop", text: "unsubscribe",
  });
  const blocked = await submit({ ...fields, email: "per.son+test@googlemail.com" });
  expect(salesLeads()).toEqual([]);
  const allowed = await submit(fields);
  expect(blocked.status).toBe(allowed.status);
  expect(await blocked.text()).toBe(await allowed.text());
  const [lead] = salesLeads();
  withdrawPermission({ leadId: lead.id, email: fields.email });
  await site.close();
  site = await previewEnquiries();
  await submit(fields);
  expect(salesLeads()).toMatchObject([{ stage: "declined", messages: [] }]);
});

it("limits rapid submissions even when addresses vary", async () => {
  const fields = await form();
  for (let i = 0; i < 10; i++) await submit({ ...fields, email: `fixture${i}@example.org` });
  expect((await submit(fields)).status).toBe(429);
  expect(salesLeads()).toHaveLength(10);
});
