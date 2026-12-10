import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  addSalesLead, approvedSalesOrder, claimSalesMail, defaultSalesDraft, finishSalesMail,
  qualifySalesLead, recordDemandEvidence, recordSalesReply, restartSalesDemandTest,
  salesDemandHistory, salesOfferTerms,
} from "../sales.js";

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
  qualifySalesLead(lead.id, email, "Buyer requested this specific quote.");
  recordDemandEvidence({ action: "record-demand-evidence", kind: "conversation", leadId: lead.id,
    evidence: "An update is due this week and the buyer requested a priced review.", approved: true });
  return { id: lead.id, email };
}

function sendQuote(id: string, index: number) {
  const draft = defaultSalesDraft(id);
  claimSalesMail(draft.id, "fixture-mail@example.net", true, true);
  finishSalesMail(draft.id, { id: `sent-${index}`, threadId: `thread-${index}` });
}

it("stops a ten-quote experiment permanently and keeps a late acceptance in its original cohort", () => {
  restartSalesDemandTest({ hypothesis: "Test supplier review", approved: true });
  const buyers = Array.from({ length: 10 }, (_, index) => buyer(index));
  buyers.forEach((person, index) => sendQuote(person.id, index));
  expect(salesDemandHistory()[0]).toMatchObject({ offers: 10, accepted: 0, blocker: "Ten qualified offers received no acceptance." });
  const first = buyers[0];
  recordSalesReply(first.id, { id: "late-acceptance", from: first.email, text: "We accept AUD 299 and the scope.", receivedAt: Date.now() });
  approvedSalesOrder({ id: first.id, replyId: "late-acceptance", approved: true, terms: salesOfferTerms("audit", null),
    inputFingerprint: "fixture-fingerprint", priorFingerprints: new Map() });
  expect(salesDemandHistory()[0]).toMatchObject({ offers: 10, accepted: 1, blocker: "Ten qualified offers received no acceptance." });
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

it("pins a reduced paid scope only after a changed, approved experiment", () => {
  restartSalesDemandTest({ hypothesis: "Smaller scope for a price objection", offerVersion: "small", approved: true });
  const person = buyer(1);
  const draft = defaultSalesDraft(person.id, "AUD");
  expect(draft.body).toContain("AUD $99.00");
  expect(draft.body).toContain("up to 100 rows");
  claimSalesMail(draft.id, "fixture-mail@example.net", true, true, "AUD");
  finishSalesMail(draft.id, { id: "small-quote", threadId: "small-thread" });
  recordSalesReply(person.id, { id: "small-acceptance", from: person.email, text: "Accept AUD 99 for matching AUD files.", receivedAt: Date.now() });
  const terms = { id: person.id, replyId: "small-acceptance", approved: true, terms: salesOfferTerms("audit", null),
    inputFingerprint: "small-fingerprint", priorFingerprints: new Map<string, string>(), currency: "AUD" as const };
  expect(() => approvedSalesOrder(terms)).toThrow("match the attributed quote");
  expect(approvedSalesOrder({ ...terms, version: "small" }).acceptance).toMatchObject({ amountCents: 9900 });
});
