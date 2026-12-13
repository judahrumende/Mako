import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { salesService } from "../dashboard/sales-service.js";
import { customerRecords } from "../customer-records.js";
import { addSalesLead, qualifySalesLead } from "../sales.js";

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-sales-history-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

function contact(name: string) {
  const { lead } = addSalesLead({ organization: "Supply Co", sourceUrl: `https://requests.example/${name}`,
    evidence: "Requested an audit", buyerRequest: true });
  return qualifySalesLead(lead.id, `${name}@example.com`, "Requested this quote").id;
}

const history = (id: string) => salesService(undefined, undefined, new URLSearchParams({ history: id }));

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

it("retains dated opportunities and losses once without granting access or authority to contact", async () => {
  const id = contact("one");
  const update = { action: "record-opportunity", id, opportunity: "May review", requirement: "USD price changes",
    objection: "Budget not approved", nextAction: "Review scope", dueOn: "2027-04-01", approved: true };
  await expect(salesService({ ...update, dueOn: "2027-02-29" })).rejects.toThrow(/date/);
  await expect(salesService({ ...update, approved: false })).rejects.toThrow(/Confirm/);
  await salesService(update);
  await expect(salesService({ action: "qualify", id, email: "different@example.com", consent: "Other buyer",
    approved: true })).rejects.toThrow(/original recipient/);
  await salesService({ ...update, nextAction: "", dueOn: "", lossReason: "Buyer declined on price" });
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
