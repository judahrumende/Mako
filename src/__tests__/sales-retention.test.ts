import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { salesService } from "../dashboard/sales-service.js";
import { createConfiguredAgent } from "../local-config.js";
import { withWorkerLock } from "../dispatch-lock.js";
import {
  addSalesLead, canPreviewUnidentifiedMail, claimSalesMail, commercialThreads, defaultSalesDraft, finishSalesMail, qualifySalesLead, recordBusinessInbound,
  recordSalesReply, requiresCommercialMailReview, salesDemandHistory, salesLead, salesLeads,
} from "../sales.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "sales-retention-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

function prospect(name: string) {
  return addSalesLead({ organization: name, sourceUrl: `https://${name}.example.org`, evidence: `Private ${name}` }).lead;
}

const preview = (id: string) => salesService({ action: "preview-retention", id });
const remove = (id: string, revision: string) => salesService({ action: "remove-records", id, revision, approved: true });

async function review(id: string) {
  const result = await preview(id);
  if (!result || typeof result !== "object" || !("revision" in result) || typeof result.revision !== "string") {
    throw new Error("Expected a retention revision");
  }
  return result.revision;
}

it("previews closed records without changing them or disclosing the contact", async () => {
  const lead = prospect("alpha");
  await expect(preview(lead.id)).resolves.toMatchObject({ status: "blocked", reason: "active" });
  const closed = await salesService({ action: "decline", id: lead.id });
  const result = await preview(lead.id);
  expect(result).toMatchObject({ status: "eligible", revision: expect.any(String), counts: { messages: 0 } });
  expect(JSON.stringify(result)).not.toContain("alpha");
  expect(salesLead(lead.id)).toMatchObject(closed);
});

it("removes only the confirmed revision and its derived copies, then returns the same redacted audit receipt", async () => {
  await salesService({ action: "restart-demand-test", hypothesis: "Review requests", approved: true });
  const a = prospect("alpha"), b = prospect("beta");
  for (const { id, organization } of [a, b]) {
    const from = `${organization}@example.org`;
    qualifySalesLead(id, from, `Permission ${organization}`);
    recordSalesReply(id, { id: `reply-${organization}`, from, text: `Private reply ${organization}`, receivedAt: Date.now() });
    await salesService({ action: "draft", id });
    await salesService({ action: "decline", id });
  }
  const original = salesLead(b.id);
  const stale = await review(a.id);
  await salesService({ action: "record-demand-evidence", approved: true, kind: "loss", leadId: a.id, evidence: "Private alpha declined" });
  await expect(remove(a.id, stale)).rejects.toThrow(/preview/i);
  const revision = await review(a.id);
  await expect(salesService({ action: "remove-records", id: a.id, revision })).rejects.toThrow(/confirm/i);
  await expect(remove(b.id, revision)).rejects.toThrow(/preview/i);
  expect(salesLead(a.id).messages).toHaveLength(1);
  const receipt = await remove(a.id, revision);
  expect(receipt).toMatchObject({ status: "removed", removedAt: expect.any(Number), counts: { messages: 1, replies: 1, observations: 1 } });
  expect(JSON.stringify(receipt)).not.toContain("alpha");
  expect(() => salesLead(a.id)).toThrow("Lead not found");
  expect(salesDemandHistory()[0].observations).toEqual([]);
  expect(await preview(a.id)).toEqual(receipt);
  expect(await remove(a.id, revision)).toEqual(receipt);
  await expect(remove(b.id, revision)).rejects.toThrow(/preview/i);
  expect(salesLead(b.id)).toEqual(original);
  expect(() => prospect("alpha")).toThrow();
});

it("keeps commercial mail isolated and prevents a mailbox replay from restoring removed content", async () => {
  const mailbox = "sales@example.org";
  const message = { id: "mail-a", threadId: "thread-a", from: "alpha@example.org", subject: "Rates", text: "Private alpha", receivedAt: Date.now() };
  recordBusinessInbound(mailbox, message);
  const [{ id }] = salesLeads();
  await salesService({ action: "decline", id });
  const revision = await review(id);
  await expect(remove(id, revision)).resolves.toMatchObject({ counts: { enquiries: 1 } });
  recordBusinessInbound(mailbox, message);
  expect(salesLeads()).toEqual([]);
  expect(canPreviewUnidentifiedMail()).toBe(false);
  expect(commercialThreads(mailbox, ["thread-a", "thread-b"])).toEqual(new Set(["thread-a"]));
  expect(requiresCommercialMailReview(mailbox, "alpha+alias@example.org", null)).toBe(true);
  expect(requiresCommercialMailReview(mailbox, "beta@example.org", null, "Copy alpha@example.org today")).toBe(true);
  expect(requiresCommercialMailReview(mailbox, "beta@example.org", null)).toBe(false);
});

it("keeps an uncertain send and its evidence available for reconciliation", async () => {
  await salesService({ action: "restart-demand-test", hypothesis: "Review requests", approved: true });
  const { id } = prospect("alpha");
  qualifySalesLead(id, "alpha@example.org", "Requested quote");
  await salesService({ action: "record-demand-evidence", approved: true, kind: "conversation", leadId: id, evidence: "Requested pricing" });
  const draft = defaultSalesDraft(id);
  claimSalesMail(draft.id, "sales@example.org", true, true);
  finishSalesMail(draft.id);
  await salesService({ action: "decline", id });
  await expect(preview(id)).resolves.toEqual({ status: "blocked", reason: "mail" });
  await expect(remove(id, "invalid")).rejects.toThrow(/preview/);
  expect(salesLead(id).messages[0]).toMatchObject({ id: draft.id, state: "unconfirmed", body: draft.body });
});

it("prevents replay of a public source without disabling unrelated mail previews", async () => {
  await salesService({ action: "restart-demand-test", hypothesis: "Review requests", approved: true });
  const { id, sourceUrl } = prospect("alpha");
  const research = { action: "record-demand-evidence", approved: true, kind: "research", sourceUrl, evidence: "Private research" };
  await salesService(research);
  await salesService({ action: "decline", id });
  await remove(id, await review(id));
  await expect(salesService(research)).rejects.toThrow(/removed/);
  expect(salesDemandHistory()[0].observations).toEqual([]);
  expect(canPreviewUnidentifiedMail()).toBe(true);
});

it("does not race a Chief that can still save copies of sales records", async () => {
  await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Review sales.", openRouterKey: "fixture" });
  const { id } = prospect("alpha");
  await salesService({ action: "decline", id });
  const revision = await review(id);
  const held = await withWorkerLock(path.join(home, "agents/chief-of-staff"), async () => {
    await expect(remove(id, revision)).rejects.toThrow(/Chief/);
    return salesLead(id);
  });
  expect(held?.organization).toBe("alpha");
  await expect(remove(id, revision)).resolves.toMatchObject({ status: "removed" });
});

it("keeps credentials and removed content out of the backup and replays the receipt after restore", async () => {
  const secret = "fixture-private-search-key";
  const output = await salesService({ action: "save-search", key: secret, enabled: false, market: "Australia" });
  const { id } = prospect("private-canary");
  await salesService({ action: "decline", id });
  const revision = await review(id);
  const receipt = await remove(id, revision);
  const files = mkdtempSync(path.join(tmpdir(), "retention-backup-"));
  try {
    const backup = path.join(files, "backup"), restored = path.join(files, "restore");
    const run = (...args: string[]) => execFileSync(process.execPath, ["scripts/backup-restore.mjs", ...args], { encoding: "utf8" });
    const log = run("backup-fleet", home, backup) + run("restore-fleet", backup, restored);
    expect(log + JSON.stringify([output, receipt])).not.toMatch(/fixture-private-search-key|private-canary/);
    for (const file of readdirSync(backup)) {
      expect(readFileSync(path.join(backup, file), "latin1")).not.toMatch(/fixture-private-search-key|private-canary/);
    }
    vi.stubEnv("ARCHIPELAGO_HOME", restored);
    expect(await remove(id, revision)).toEqual(receipt);
    expect(salesLeads()).toEqual([]);
  } finally {
    rmSync(files, { recursive: true, force: true });
  }
});
