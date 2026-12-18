import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { privateWrite } from "../inference/chatgpt-session.js";
import { salesService } from "../dashboard/sales-service.js";
import { customerRecords } from "../customer-records.js";
import { addSalesLead, qualifySalesLead } from "../sales.js";

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-sales-history-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  privateWrite("sales-mail-session.json", JSON.stringify({ clientId: "client", clientSecret: "fixture",
    accessToken: "token", refreshToken: "refresh", check: { state: "connected", at: Date.now() }, email: "sales@example.org", expiresAt: Date.now() + 120_000 }));
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

function contact(name: string) {
  const { lead } = addSalesLead({ organization: "Supply Co", sourceUrl: `https://requests.example/${name}`,
    evidence: "Requested an audit", buyerRequest: true });
  return qualifySalesLead(lead.id, `${name}@example.com`, "Requested this quote", { requestedAt: Date.now() }, "sales@example.org").id;
}

const history = (id: string) => salesService(undefined, undefined, new URLSearchParams({ history: id }));

it("keeps the original recipient and permission on a recorded loss", async () => {
  const id = contact("one");
  await salesService({ action: "restart-demand-test", hypothesis: "Check pricing", approved: true });
  await salesService({ action: "record-demand-evidence", leadId: id, kind: "loss", evidence: "A declined", approved: true });
  await expect(salesService({ action: "qualify", requestedAt: Date.now(), id, email: "b@example.com", consent: "B requested a quote",
    approved: true })).rejects.toThrow(/original recipient/);
  await expect(history(id)).resolves.toMatchObject({ contacts: [{ email: "one@example.com", observations: [{ evidence: "A declined" }] }] });
  await expect(salesService()).resolves.toMatchObject({ leads: [{ email: "one@example.com", consent: "Requested this quote" }] });
});

it("keeps earlier buyer requirements and loss evidence after the demand test closes", async () => {
  const id = contact("one");
  await salesService({ action: "restart-demand-test", hypothesis: "Check pricing", approved: true });
  const observation = { action: "record-demand-evidence", leadId: id, approved: true };
  await salesService({ ...observation, kind: "buyer-request", sourceUrl: "https://requests.example/one",
    evidence: "Two CSV files", deadline: "2027-01-20", responseRoute: "Portal", fit: "supported" });
  await salesService({ ...observation, kind: "loss", evidence: "Deadline moved" });
  await salesService({ action: "close-demand-test", evidence: "Done", approved: true });
  await expect(history(id)).resolves.toMatchObject({ contacts: [{ observations: [
    { kind: "loss", evidence: "Deadline moved" },
    { kind: "buyer-request", evidence: "Two CSV files", deadline: "2027-01-20" },
  ] }] });
});

it("groups only verified contacts across imports without turning prospects into paying customers", async () => {
  const first = contact("one");
  const second = contact("two");
  const other = contact("three");
  await expect(salesService({ action: "add-lead", organization: "Supply Co", sourceUrl: "https://requests.example/two",
    evidence: "Requested an audit", buyerRequest: true })).resolves.toMatchObject({ inserted: false, lead: { id: second } });
  const link = { action: "link-demand-organization", leadId: second, organizationId: first, evidence: "Verified company number" };
  await expect(salesService(link)).rejects.toThrow(/Confirm/);
  await salesService({ ...link, approved: true });
  await expect(history(second)).resolves.toMatchObject({
    organizationId: first, organization: "Supply Co", contacts: [
      { id: first, email: "one@example.com" }, { id: second, email: "two@example.com" },
    ],
  });
  await expect(history(other)).resolves.toMatchObject({ contacts: [{ id: other }] });
  await expect(salesService()).resolves.toMatchObject({ customers: 0, summary: { total: 3 } });
});

it("keeps same-name opportunities separate across renames and replay", async () => {
  const id = contact("one");
  const create = { action: "record-opportunity", id, requestId: "first", opportunity: "Audit",
    requirement: "Check exports", nextAction: "Review scope", dueOn: "2028-02-29", approved: true };
  await salesService(create);
  const records = customerRecords({ kind: "agent", agentId: "chief-of-staff" });
  const updates = () => records.history(id).contacts[0].opportunities;
  const { opportunityId } = updates()[0];
  await salesService({ ...create, requestId: "second" });
  expect(updates()).toHaveLength(2);
  expect(updates()[0].opportunityId).not.toEqual(opportunityId);
  const rename = { ...create, requestId: "rename", opportunityId, opportunity: "April audit" };
  await salesService(rename);
  await salesService(create);
  await salesService(rename);
  expect(updates()).toMatchObject([{ opportunityId, opportunity: "April audit" }, { opportunity: "Audit" },
    { opportunityId, opportunity: "Audit" }]);
  await expect(salesService({ ...rename, opportunity: "Different" })).rejects.toThrow(/different/);
  await expect(salesService({ ...rename, id: contact("two") })).rejects.toThrow(/unavailable/);
});

it("retains dated opportunities and losses once without granting access or authority to contact", async () => {
  const id = contact("one");
  const update = { action: "record-opportunity", id, requestId: "may", opportunity: "May review", requirement: "USD price changes",
    objection: "Budget not approved", nextAction: "Review scope", dueOn: "2027-04-01", approved: true };
  await expect(salesService({ ...update, dueOn: "2027-02-29" })).rejects.toThrow(/date/);
  await expect(salesService({ ...update, approved: false })).rejects.toThrow(/Confirm/);
  await salesService(update);
  await expect(salesService({ action: "qualify", requestedAt: Date.now(), id, email: "different@example.com", consent: "Other buyer",
    approved: true })).rejects.toThrow(/original recipient/);
  const [may] = customerRecords({ kind: "agent", agentId: "chief-of-staff" }).history(id).contacts[0].opportunities;
  await salesService({ ...update, opportunityId: may.opportunityId, requestId: "loss", nextAction: "", dueOn: "", lossReason: "Buyer declined on price" });
  await salesService(update);
  await salesService({ action: "decline", id });
  await expect(salesService({ ...update, opportunity: "June review" })).rejects.toThrow(/closed/);
  for (const records of [
    customerRecords({ kind: "agent", agentId: "worker" }),
    customerRecords({ kind: "customer", leadId: id, email: "one@example.com" }),
  ]) expect(() => records.history(id)).toThrow("Record unavailable");
  await expect(history(id)).resolves.toMatchObject({ contacts: [{ stage: "declined", opportunities: [
    { opportunity: "May review", lossReason: "Buyer declined on price", dueOn: null, nextAction: null },
    { requirement: "USD price changes", objection: "Budget not approved", nextAction: "Review scope", dueOn: "2027-04-01" },
  ] }] });
  await expect(salesService()).resolves.toMatchObject({ customers: 0, orders: [], leads: [{ messages: [] }] });
});
