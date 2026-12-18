import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  addSalesLead, approvedSalesOrder, claimSalesMail, defaultSalesDraft, finishSalesMail,
  qualifySalesLead, recordDemandEvidence, recordSalesReply, restartSalesDemandTest,
  salesDemandHistory, salesOfferTerms, salesLead,
} from "../sales.js";
import { withSales } from "../sales-store.js";

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-demand-test-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

function buyer(index: number) {
  const email = `buyer@buyer${index}.example`;
  const { lead } = addSalesLead({ organization: `Buyer ${index}`, sourceUrl: `https://buyer${index}.example`, evidence: "Requested a review." });
  qualifySalesLead(lead.id, email, "Buyer requested this specific quote.", { requestedAt: Date.now() }, "fixture-mail@example.net");
  recordDemandEvidence({ action: "record-demand-evidence", kind: "conversation", leadId: lead.id,
    evidence: "An update is due this week and the buyer requested a priced review.", approved: true });
  return { id: lead.id, email };
}

function sendQuote(id: string, index: number) {
  const draft = defaultSalesDraft(id, "USD", "2027-01-15");
  claimSalesMail(draft.id, "fixture-mail@example.net", true, true);
  finishSalesMail(draft.id, { id: `sent-${index}`, threadId: `thread-${index}` });
  return draft.id;
}

function conversation(threadId: string) {
  return { account: "fixture-mail@example.net", threadId, mode: "all" } as const;
}

it("requires an explicitly accepted payment date for a new order", () => {
  restartSalesDemandTest({ hypothesis: "Test explicit payment terms", approved: true });
  const person = buyer(1);
  const draft = defaultSalesDraft(person.id);
  claimSalesMail(draft.id, "fixture-mail@example.net", true);
  finishSalesMail(draft.id, { id: "undated-quote", threadId: "undated-thread" });
  recordSalesReply(person.id, { id: "undated-reply", from: person.email, text: `I accept quote ${draft.id}`, receivedAt: Date.now() }, conversation("undated-thread"));
  expect(() => approvedSalesOrder({ id: person.id, replyId: "undated-reply", approved: true,
    terms: salesOfferTerms("audit", null), sourceDigest: "source", inputFingerprint: "fingerprint",
    priorFingerprints: new Map() })).toThrow(/explicit payment due date/);
  expect(salesLead(person.id).orderHistory).toEqual([]);
});

it("does not count a superseded experiment quote as acceptance of a different revision", () => {
  restartSalesDemandTest({ hypothesis: "Test an audit", approved: true });
  const { id, email } = buyer(1);
  sendQuote(id, 1);
  recordSalesReply(id, { id: "request-aud", from: email, text: "Please quote AUD files instead.", receivedAt: Date.now() }, conversation("thread-1"));
  qualifySalesLead(id, email, "Buyer requested a revised quote for AUD files.", { requestedAt: Date.now() }, "fixture-mail@example.net");
  const draft = defaultSalesDraft(id, "AUD", "2027-01-15");
  claimSalesMail(draft.id, "fixture-mail@example.net", true);
  finishSalesMail(draft.id, { id: "sent-revised", threadId: "thread-1" });
  recordSalesReply(id, { id: "accept-aud", from: email, text: `I accept quote ${draft.id}`, receivedAt: Date.now() }, conversation("thread-1"));
  const order = { id, approved: true, terms: salesOfferTerms("audit", null), sourceDigest: "source",
    inputFingerprint: "fingerprint", priorFingerprints: new Map<string, string>() };
  expect(() => approvedSalesOrder({ ...order, replyId: "request-aud" })).toThrow(/quote/);
  expect(approvedSalesOrder({ ...order, replyId: "accept-aud", currency: "AUD" }).acceptance.quoteId).toBe(draft.id);
  expect(salesDemandHistory()[0]).toMatchObject({ offers: 1, accepted: 0 });
});

it("stops a ten-quote experiment permanently and keeps a late acceptance in its original cohort", () => {
  restartSalesDemandTest({ hypothesis: "Test supplier review", approved: true });
  const buyers = Array.from({ length: 10 }, (_, index) => buyer(index));
  const quotes = buyers.map((person, index) => sendQuote(person.id, index));
  expect(salesDemandHistory()[0]).toMatchObject({
    conversations: 10, offers: 10, accepted: 0, pending: 10, expired: 0, minutes: 0,
    blocker: "Ten qualified offers received no acceptance.",
  });
  const first = buyers[0];
  recordSalesReply(first.id, { id: "late-acceptance", from: first.email, text: `I accept quote ${quotes[0]}`, receivedAt: Date.now() }, conversation("thread-0"));
  approvedSalesOrder({ id: first.id, replyId: "late-acceptance", approved: true, terms: salesOfferTerms("audit", null),
    sourceDigest: "fixture-source", inputFingerprint: "fixture-fingerprint", priorFingerprints: new Map() });
  expect(salesDemandHistory()[0]).toMatchObject({
    conversations: 10, offers: 10, accepted: 1, pending: 9, expired: 0,
    blocker: "Ten qualified offers received no acceptance.",
  });
  restartSalesDemandTest({ hypothesis: "Test partner introductions", channel: "partners", approved: true });
  expect(salesDemandHistory()).toMatchObject([{ offers: 0, accepted: 0 }, { offers: 10, accepted: 1 }]);
});

it("counts linked organizations once and retains suppression across their contacts", () => {
  restartSalesDemandTest({ hypothesis: "Test introductions", approved: true });
  const first = buyer(1), second = buyer(2);
  recordDemandEvidence({ action: "link-demand-organization", leadId: second.id, organizationId: first.id,
    evidence: "Owner verified the same buying organization.", approved: true });
  sendQuote(first.id, 1);
  sendQuote(second.id, 2);
  expect(salesDemandHistory()[0]).toMatchObject({ conversations: 1, offers: 1 });
  recordSalesReply(first.id, { id: "unsubscribe", from: first.email, text: "Unsubscribe", receivedAt: Date.now() });
  const third = buyer(3);
  recordDemandEvidence({ action: "link-demand-organization", leadId: third.id, organizationId: first.id,
    evidence: "Another contact at the same organization.", approved: true });
  const draft = defaultSalesDraft(third.id);
  expect(() => claimSalesMail(draft.id, "fixture-mail@example.net", true, true)).toThrow("opted out");
});

it("does not attribute a permission or reply from before the experiment window", () => {
  const { lead } = addSalesLead({ organization: "Earlier buyer", sourceUrl: "https://earlier.example",
    evidence: "Found in a prior review." });
  const email = "buyer@earlier.example";
  qualifySalesLead(lead.id, email, "Buyer confirmed contact.", { requestedAt: Date.now() - 86_400_000 }, "fixture-mail@example.net");
  const prior = Date.now() - 60_000;
  withSales(db => {
    db.prepare(`INSERT INTO sales_messages (id,leadId,subject,body,state,createdAt,sentAt,providerId,threadId,account)
      VALUES ('old-message',?,'Old offer','Old offer body','sent',?,?,?,'old-thread','fixture-mail@example.net')`)
      .run(lead.id, prior, prior, "old-provider");
    db.prepare(`INSERT INTO sales_response_permissions
      (messageId,recipient,sender,channel,purpose,basis,proof,requestedAt,expiresAt)
      VALUES ('old-message',?,'fixture-mail@example.net','email','quote','prior test','owner approval',?,?)`)
      .run(email, prior, prior + 86_400_000);
    db.prepare(`INSERT INTO sales_replies (id,leadId,"from",text,receivedAt)
      VALUES ('old-reply',?,?,'Old reply',?)`).run(lead.id, email, prior);
  });

  restartSalesDemandTest({ hypothesis: "Measure current buyer interest", approved: true });
  recordDemandEvidence({ action: "record-demand-evidence", kind: "research", leadId: lead.id,
    sourceUrl: "https://earlier.example", evidence: "Research observed for this experiment.", approved: true });

  expect(salesDemandHistory()[0].funnel).toMatchObject({
    discoveredOrganizations: 1, permissionedOrganizations: 0, respondedOrganizations: 0,
  });
});

it("pins a reduced paid scope only after a changed, approved experiment", () => {
  restartSalesDemandTest({ hypothesis: "Smaller scope for a price objection", offerVersion: "small", approved: true });
  const person = buyer(1);
  const draft = defaultSalesDraft(person.id, "AUD", "2027-01-15");
  expect(draft.body).toContain("AUD $99.00");
  expect(draft.body).toContain("up to 100 rows");
  claimSalesMail(draft.id, "fixture-mail@example.net", true, true, "AUD");
  finishSalesMail(draft.id, { id: "small-quote", threadId: "small-thread" });
  recordSalesReply(person.id, { id: "small-acceptance", from: person.email, text: `I accept quote ${draft.id}`, receivedAt: Date.now() }, conversation("small-thread"));
  const terms = { id: person.id, replyId: "small-acceptance", approved: true, terms: salesOfferTerms("audit", null),
    sourceDigest: "small-source", inputFingerprint: "small-fingerprint", priorFingerprints: new Map<string, string>(), currency: "AUD" as const };
  expect(() => approvedSalesOrder(terms)).toThrow("match the attributed quote");
  expect(approvedSalesOrder({ ...terms, version: "small" }).acceptance).toMatchObject({ amountCents: 9900 });
});

it("recovers recognizable legacy terms without rewriting the sent quote or admitting an unknown scope", () => {
  restartSalesDemandTest({ hypothesis: "Small AUD scope", offerVersion: "small", approved: true });
  const person = buyer(1);
  const draft = defaultSalesDraft(person.id, "AUD", "2027-01-15");
  claimSalesMail(draft.id, "fixture-mail@example.net", true, true, "AUD");
  finishSalesMail(draft.id, { id: "legacy-receipt", threadId: "legacy-thread" });
  recordSalesReply(person.id, { id: "legacy-acceptance", from: person.email, text: `I accept quote ${draft.id}`, receivedAt: Date.now() }, conversation("legacy-thread"));
  const terms = { id: person.id, replyId: "legacy-acceptance", approved: true, terms: salesOfferTerms("audit", null),
    sourceDigest: "legacy-source", inputFingerprint: "legacy-fingerprint", priorFingerprints: new Map<string, string>(), currency: "AUD" as const, version: "small" as const };
  const original = approvedSalesOrder(terms).acceptance;
  const db = new Database(path.join(home, "sales.db"));
  try {
    db.exec("ALTER TABLE sales_orders DROP COLUMN currency; ALTER TABLE sales_orders DROP COLUMN version;" +
      "ALTER TABLE sales_messages DROP COLUMN kind; ALTER TABLE sales_messages DROP COLUMN quoteCurrency;" +
      "ALTER TABLE sales_messages DROP COLUMN quoteVersion; ALTER TABLE sales_messages DROP COLUMN quoteExpiresAt;");
  } finally { db.close(); }
  const migrated = salesLead(person.id);
  expect(migrated.messages[0]).toMatchObject({ kind: "quote", state: "sent", body: draft.body, subject: draft.subject,
    providerId: "legacy-receipt", threadId: "legacy-thread" });
  expect(migrated.orderHistory[0]).toMatchObject({ orderId: original.orderId, currency: "AUD", version: "small", scope: original.scope });
  expect(approvedSalesOrder(terms).acceptance.orderId).toBe(original.orderId);
  const malformed = new Database(path.join(home, "sales.db"));
  try { malformed.prepare("UPDATE sales_orders SET scope='Unknown historical scope',currency=NULL,version=NULL WHERE orderId=?").run(original.orderId); }
  finally { malformed.close(); }
  expect(salesLead(person.id).orderHistory[0]).toMatchObject({ currency: null, version: null, scope: "Unknown historical scope" });
  expect(() => approvedSalesOrder(terms)).toThrow("different terms");
});
