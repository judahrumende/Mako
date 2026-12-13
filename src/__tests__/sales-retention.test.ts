import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { salesService } from "../dashboard/sales-service.js";
import { customerRecords } from "../customer-records.js";
import { privateWrite } from "../private-storage.js";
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
    qualifySalesLead(id, from, `Permission ${organization}`, { requestedAt: Date.now() }, "sales@example.org");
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
  expect(requiresCommercialMailReview(mailbox, "alpha+alias@example.org", null)).toBe(false);
  expect(requiresCommercialMailReview(mailbox, "beta@example.org", null)).toBe(false);
});

it("routes exact removed addresses in literal and formatted mail to commercial review", async () => {
  const mailbox = "sales@example.org";
  const from = "alpha@example.org";
  recordBusinessInbound(mailbox, { id: "a", threadId: "a", from, subject: "Rates", text: "Private", receivedAt: Date.now() });
  const [{ id }] = salesLeads();
  await salesService({ action: "decline", id });
  await remove(id, await review(id));

  const examples: [string, boolean][] = [
    ["Copy alpha@example.org today", true],
    ["Copy **alpha@example.org**", true],
    ["**alpha@example.org**s", true],
    ["`alpha@example.org`and Bob", true],
    ["**alpha@example.org,**", true],
    ["**alpha@example.org and Bob**", true],
    ["(__alpha@example.org; please reply__)", true],
    ["|buyer|~~alpha@example.org!~~|", true],
    ["`alpha@example.org: buyer`", true],
    ["***alpha@example.org.***", true],
    ["|alpha@example.org|", true],
    ["|buyer|alpha@example.org|", true],
    ["|buyer|**alpha@example.org**s|", true],
    ["|buyer|other\\|alpha@example.org|", false],
    ["**alpha+alias@example.org,**", false],
    ["**otheralpha@example.org and Bob**", false],
    ["_alpha@example.org", false],
    ["_alpha@example.org and _Bob_", false],
    ["**alpha@example.org.au**s", false],
    ["alpha@example.org2", false],
    ["alpha@example.org-buyer", false],
  ];
  for (const newline of ["\n", "\r\n"]) {
    for (const marker of ["**", "_", "~~", "`"]) {
      for (const prefix of ["| ", "  |", "| home | ", "| home \\| ", ":", "— ", "+1 ", "#"]) {
        examples.push([`${marker}${from}${newline}${prefix}backup: Bob${marker}`, true]);
      }
      const start = `${marker}${from}${newline}`;
      for (const cell of ["---", ":---", "---:", ":---:"]) {
        examples.push([`${start}Reference${marker}${newline}| ${cell} |`, false]);
        for (const [left, right] of [["| ", " |"], ["| ", ""], ["", " |"], ["", ""]]) {
          examples.push(
            [`${start}| Reference${marker}${newline}${left}${cell}${right}${newline}| Bob |`, false],
            [`${start}Reference${marker} |${newline}${left}${cell}${right}`, false],
            [`${start}| buyer | Bob${marker}${newline}${left}${cell} | ---${right}`, false],
            [`${start}buyer | Bob${marker}${newline}${left}${cell} | ---:${right}`, false],
          );
        }
      }
      examples.push(
        [`${start}Reference${marker}${newline}---`, true],
        [`${start}buyer | Bob${marker}${newline}---`, true],
        [`${start}buyer \\| Bob${marker}${newline}---`, true],
        [`${start}buyer \\| Bob${marker}${newline}| --- |`, false],
        [`${start}buyer \\| Bob${marker}${newline}--- | ---`, true],
        [`${start}buyer \\\\| Bob${marker}${newline}--- | ---`, false],
        [`${start}| buyer | Bob${marker} |${newline}| --- |`, true],
        [`${start}buyer | Bob${marker}${newline}| --- | --- | --- |`, true],
        [`${start}buyer \\| seller | Bob${marker}${newline}| --- | --- |`, false],
        [`${marker}${from}${newline}| backup: Bob${marker} |  `, false],
        [`${marker}${from}${newline}| backup: Bob${marker}${newline}| --- | notes`, true],
        [`${marker}alpha@example.org and${newline}Bob${marker}`, true],
        [`Copy (${marker}alpha@example.org,${newline}please reply${marker}) today.`, true],
        [`${marker}alpha@example.org and${newline}Bob${marker}s`, marker !== "_"],
        [`${marker}alpha@example.org${newline}${marker}Bob${marker}`, false],
        [`${marker}other|alpha@example.org and${newline}Bob${marker}`, false],
        [`${marker}alpha@example.org.au and${newline}Bob${marker}`, false],
        [`${marker}alpha@example.org2 and${newline}Bob${marker}`, false],
      );
      for (const blank of ["", " \t "]) {
        const gap = newline + blank + newline;
        examples.push(
          [`${marker}${from}${gap}Reference: order${marker}id`, false],
          [`${marker}${from}${gap}|buyer|${marker}beta@example.org${marker}|`, false],
          [`${marker}${from}${gap}Bob${marker}`, false],
          [`Other contact${gap}${marker}${from} and${newline}Bob${marker}`, true],
        );
      }
    }
    examples.push(
      [`_${from}${newline}Reference: order_id`, false],
      [`_${from} and order_id`, false],
      [`_${from} and order_id${newline}confirmed_`, true],
      [`_${from}${newline}|buyer|_beta@example.org_|`, false],
      [`_${from}${newline}## Reference_`, false],
      [`_${from}${newline}- Reference_`, false],
      [`_${from}${newline}1. Reference_`, false],
      [`_${from}${newline}\`\`\`${newline}Reference_`, false],
      [`_${from}${newline}~~~${newline}Reference_`, false],
      [`Other contact${newline}alpha@example.org`, true],
      [`Other contact${newline}beta@example.org`, false],
      [`**alpha@example.org and${newline}Bob**${newline}|buyer|beta@example.org|`, true],
    );
  }
  for (const [copy, expected] of examples) {
    expect.soft(requiresCommercialMailReview(mailbox, "beta@example.org", null, copy), copy).toBe(expected);
  }
});

it("recognizes removed addresses with local punctuation inside Markdown and compact tables", async () => {
  const inbox = "sales@example.org";
  const reviewCopy = (content: string) => requiresCommercialMailReview(inbox, "other@example.org", null, content);
  for (const from of ["a|b@example.org", "_tag+buyer@example.org"]) {
    recordBusinessInbound(inbox, { id: from, threadId: from, from, subject: "Rates", text: "Private", receivedAt: Date.now() });
    const [{ id }] = salesLeads();
    await salesService({ action: "decline", id });
    await remove(id, await review(id));
    for (const copy of [from, `${from}\n\nReference: order_id`, `**${from}**`, `|buyer|${from}|`, `|buyer|__${from}__|`, `\`${from}\``]) {
      expect(reviewCopy(copy), copy).toBe(true);
    }
    for (const copy of [`**other${from}**`, `other|${from}`, `|buyer|${from}.au|`]) {
      expect(reviewCopy(copy), copy).toBe(false);
    }
  }
  expect(reviewCopy("|buyer|**a\\|b@example.org**|")).toBe(true);
  expect(reviewCopy("|buyer|a\\|b@example.org|")).toBe(true);
  expect(reviewCopy("|buyer|**a\\|b@example.org and Bob**|")).toBe(true);
  expect(reviewCopy("|buyer|other\\|a\\|b@example.org|")).toBe(false);
  expect(reviewCopy("|buyer|other\\|**a\\|b@example.org**|")).toBe(false);
});

it("honors pre-fingerprint receipts after upgrade without blocking other contacts", async () => {
  const inbox = "sales@example.org";
  const from = "alpha+buyer@example.org";
  const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32);
  const id = `enquiry-${hash(from)}`;
  privateWrite("sales.db", "");
  const db = new Database(path.join(home, "sales.db"));
  try {
    db.exec(`CREATE TABLE sales_removals (
      leadId TEXT PRIMARY KEY, revision TEXT NOT NULL UNIQUE, removedAt INTEGER NOT NULL,
      counts TEXT NOT NULL, sourceHash TEXT NOT NULL, addressHash TEXT);
      CREATE TABLE sales_removed_threads (threadHash TEXT PRIMARY KEY)`);
    const receipt = db.prepare("INSERT INTO sales_removals VALUES (?, ?, 100, ?, ?, ?)");
    receipt.run(id, "one", '{"sources":0,"enquiries":1}', hash(`mailto:${from}`), hash("alpha@example.org"));
    receipt.run("lead-old", "two", '{"sources":0}', hash("https://alpha.example.org/"), null);
    db.prepare("INSERT INTO sales_removed_threads VALUES (?)").run(hash(JSON.stringify([inbox, "old"])));
  } finally {
    db.close();
  }
  const message = { id: "old", threadId: "old", from, subject: "Rates", text: "Private", receivedAt: 99 };
  recordBusinessInbound(inbox, message);
  recordBusinessInbound(inbox, { ...message, id: "old-stop", text: "Unsubscribe" });
  recordBusinessInbound(inbox, { ...message, receivedAt: 101 });
  expect(salesLeads()).toEqual([]);
  expect(() => prospect("alpha")).toThrow(/removed/);
  expect(requiresCommercialMailReview(inbox, from, null)).toBe(true);
  recordBusinessInbound(inbox, { ...message, threadId: "other", id: "other", from: "beta@example.org" });
  expect(salesLeads()).toMatchObject([{ organization: "beta@example.org" }]);
  recordBusinessInbound(inbox, { ...message, threadId: "fresh", id: "fresh", receivedAt: 101 });
  expect(salesLeads()).toHaveLength(2);
  recordBusinessInbound(inbox, { ...message, threadId: "distinct", id: "distinct", from: "alpha+other@example.org" });
  expect(salesLeads()).toHaveLength(3);
  expect(prospect("gamma").organization).toBe("gamma");
  const stop = { ...message, id: "stop", text: "Unsubscribe", receivedAt: 102 };
  recordBusinessInbound(inbox, stop);
  recordBusinessInbound(inbox, stop);
  expect(salesLeads().find(lead => lead.organization === from)).toMatchObject({ stage: "declined", enquiry: { id: "fresh" } });
  expect(() => qualifySalesLead(prospect("delta").id, from, "Permission", { requestedAt: Date.now() }, "sales@example.org")).toThrow(/opted out/);
  expect(await preview(id)).toMatchObject({ status: "removed", revision: "one" });
});

it("accepts a new enquiry but never a removed message or an opted-out address", async () => {
  const inbox = "sales@example.org";
  const original = { id: "a", threadId: "old", from: "buyer+one@example.org", subject: "Rates", text: "Private", receivedAt: Date.now() };
  recordBusinessInbound(inbox, original);
  const [{ id }] = salesLeads();
  await salesService({ action: "decline", id });
  const revision = await review(id);
  await remove(id, revision);
  recordBusinessInbound(inbox, { ...original, id: "b", text: "New enquiry" });
  recordBusinessInbound(inbox, original);
  await remove(id, revision);
  const [next] = salesLeads();
  expect(next?.enquiry?.text).toBe("New enquiry");
  expect(next.id).not.toEqual(id);
  recordBusinessInbound(inbox, { ...original, id: "stop", text: "Unsubscribe" });
  await remove(next.id, await review(next.id));
  recordBusinessInbound(inbox, { ...original, id: "c" });
  expect(salesLeads()).toEqual([]);
  recordBusinessInbound(inbox, { ...original, id: "d", from: "buyer+two@example.org" });
  expect(salesLeads()).toMatchObject([{ organization: "buyer+two@example.org" }]);
  expect(() => qualifySalesLead(prospect("beta").id, original.from, "Permission", { requestedAt: Date.now() }, "sales@example.org")).toThrow(/opted out/);
});

it("keeps an uncertain send and its evidence available for reconciliation", async () => {
  await salesService({ action: "restart-demand-test", hypothesis: "Review requests", approved: true });
  const { id } = prospect("alpha");
  qualifySalesLead(id, "alpha@example.org", "Requested quote", { requestedAt: Date.now() }, "sales@example.org");
  await salesService({ action: "record-demand-evidence", approved: true, kind: "conversation", leadId: id, evidence: "Requested pricing" });
  const draft = defaultSalesDraft(id);
  claimSalesMail(draft.id, "sales@example.org", true, true);
  finishSalesMail(draft.id);
  await salesService({ action: "decline", id });
  await expect(preview(id)).resolves.toEqual({ status: "blocked", reason: "mail" });
  await expect(remove(id, "invalid")).rejects.toThrow(/preview/);
  expect(salesLead(id).messages[0]).toMatchObject({ id: draft.id, state: "unconfirmed", body: draft.body });
});

it("accepts independent later evidence at a reused URL without letting old approvals remove it", async () => {
  await salesService({ action: "restart-demand-test", hypothesis: "Review requests", approved: true });
  const { id, sourceUrl } = prospect("alpha");
  await salesService({ action: "decline", id });
  const revision = await review(id);
  const receipt = await remove(id, revision);
  expect(() => prospect("alpha")).toThrow(/removed/);
  const next = addSalesLead({ organization: "beta", evidence: "New request", sourceUrl }).lead;
  expect(next.id).not.toEqual(id);
  await salesService({ action: "record-demand-evidence", approved: true, kind: "research", sourceUrl, evidence: "New research" });
  expect(await remove(id, revision)).toEqual(receipt);
  expect(salesLead(next.id).organization).toBe("beta");
  expect(salesDemandHistory()[0].observations).toMatchObject([{ evidence: "New research" }]);
});

it("blocks removal if unlinked evidence shares the public URL", async () => {
  await salesService({ action: "restart-demand-test", hypothesis: "Review requests", approved: true });
  const { id, sourceUrl } = prospect("alpha");
  const research = { action: "record-demand-evidence", approved: true, kind: "research", sourceUrl, evidence: "Private research" };
  await salesService({ action: "decline", id });
  const revision = await review(id);
  await salesService(research);
  expect(await preview(id)).toEqual({ status: "blocked", reason: "ambiguous-source" });
  await expect(remove(id, revision)).rejects.toThrow(/preview/);
  expect(salesDemandHistory()[0].observations).toMatchObject([{ evidence: research.evidence }]);
  expect(canPreviewUnidentifiedMail()).toBe(true);
});

it("counts and removes opportunity history without changing another contact's opportunity", async () => {
  const { id } = prospect("alpha");
  const other = prospect("beta");
  const records = customerRecords({ kind: "agent", agentId: "chief-of-staff" });
  const offer = { action: "record-opportunity", id, requestId: "offer", opportunity: "Private opportunity",
    requirement: "Check exports", nextAction: "Review scope", dueOn: "2028-02-29", approved: true };
  await salesService(offer);
  const [{ opportunityId }] = records.history(id).contacts[0].opportunities;
  const loss = { ...offer, opportunityId, requestId: "loss", nextAction: "", dueOn: "", lossReason: "Price" };
  await salesService(loss);
  await salesService(loss);
  await salesService({ ...offer, id: other.id, opportunity: "Other opportunity" });
  const original = records.history(other.id);
  await salesService({ action: "decline", id });
  expect(await preview(id)).toMatchObject({ status: "eligible", counts: { opportunities: 2 } });
  const revision = await review(id);
  const receipt = await remove(id, revision);
  expect(receipt).toMatchObject({ status: "removed", counts: { opportunities: 2 } });
  expect(await remove(id, revision)).toEqual(receipt);
  expect(records.history(other.id)).toEqual(original);
  expect(readFileSync(path.join(home, "sales.db"), "latin1")).not.toContain("Private opportunity");
});

it("protects both contacts when an organization link changes after preview", async () => {
  const a = prospect("alpha");
  const b = prospect("beta");
  await salesService({ action: "record-opportunity", id: a.id, requestId: "offer", opportunity: "Audit",
    requirement: "Check exports", lossReason: "Price", approved: true });
  for (const { id } of [a, b]) await salesService({ action: "decline", id });
  const revisions = [await review(a.id), await review(b.id)];
  await salesService({ action: "link-demand-organization", leadId: a.id, organizationId: b.id,
    evidence: "Confirmed same buyer", approved: true });
  const records = customerRecords({ kind: "agent", agentId: "chief-of-staff" });
  const shared = records.history(b.id);
  expect(shared.contacts).toHaveLength(2);
  for (const [index, { id }] of [a, b].entries()) {
    expect(await preview(id)).toMatchObject({ status: "blocked", reason: "linked-records" });
    await expect(remove(id, revisions[index])).rejects.toThrow(/preview/);
    expect(records.history(id)).toEqual(shared);
  }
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

function run(...args: string[]) {
  const result = spawnSync(process.execPath, ["scripts/backup-restore.mjs", ...args], { encoding: "utf8" });
  if (result.error) throw result.error;
  const log = result.stdout + result.stderr;
  expect(log).not.toMatch(/fixture-private-|private-canary|alpha@example\.org/);
  if (result.status !== 0) throw new Error(log);
  return result.stdout.trim();
}

it("checks single Sales restores by schema even after renaming the backup", async () => {
  const { id } = prospect("alpha");
  qualifySalesLead(id, "alpha@example.org", "Requested quote", { requestedAt: Date.now() }, "sales@example.org");
  const source = path.join(home, "sales.db"), target = path.join(home, "restored.db");
  const first = path.join(home, "first"), second = path.join(home, "second");
  run("backup", source, first);
  recordSalesReply(id, { id: "reply", from: "alpha@example.org", text: "Unsubscribe", receivedAt: Date.now() });
  expect(() => run("restore", first, target)).toThrow(/opt-out/i);
  expect(existsSync(target)).toBe(false);
  run("backup", source, second);
  await remove(id, await review(id));
  expect(() => run("restore", second, target)).toThrow(/removal/i);
  expect(existsSync(target)).toBe(false);
  const latest = path.join(home, "latest");
  run("backup", source, latest);
  run("restore", latest, target);
  run("verify", target);
});

it("rejects a snapshot missing a later opt-out or removal before publishing a restore", async () => {
  const files = mkdtempSync(path.join(tmpdir(), "retention-stale-"));
  try {
    const first = path.join(files, "first"), second = path.join(files, "second"), target = path.join(files, "restore");
    const { id } = prospect("alpha");
    qualifySalesLead(id, "alpha@example.org", "Requested quote", { requestedAt: Date.now() }, "sales@example.org");
    run("backup-fleet", home, first);
    recordSalesReply(id, { id: "reply", from: "alpha@example.org", text: "Unsubscribe", receivedAt: Date.now() });
    expect(() => run("restore-fleet", first, target)).toThrow(/suppression|opt-out/i);
    expect(existsSync(target)).toBe(false);
    run("backup-fleet", home, second);
    await remove(id, await review(id));
    expect(() => run("restore-fleet", second, target)).toThrow(/removal/i);
    expect(existsSync(target)).toBe(false);
    vi.stubEnv("ARCHIPELAGO_HOME", path.join(files, "unknown"));
    expect(() => run("restore-fleet", first, target)).toThrow(/current/i);
    expect(existsSync(target)).toBe(false);
  } finally {
    rmSync(files, { recursive: true, force: true });
  }
});

it("recovers after disk loss only with an independently pinned current Sales snapshot", async () => {
  const files = mkdtempSync(path.join(tmpdir(), "retention-recovery-"));
  try {
    const stale = path.join(files, "stale"), latest = path.join(files, "latest");
    const target = path.join(files, "restore"), evidence = path.join(files, "evidence");
    const { id } = prospect("alpha");
    await salesService({ action: "decline", id });
    run("backup-fleet", home, stale);
    const receipt = await remove(id, await review(id));
    run("backup", path.join(home, "sales.db"), evidence);
    const pin = createHash("sha256").update(readFileSync(evidence)).digest("hex");
    run("backup-fleet", home, latest);
    vi.stubEnv("ARCHIPELAGO_HOME", path.join(files, "missing"));
    const proof = ["--sales-evidence", evidence, pin];
    expect(() => run("restore-fleet", latest, target, "--sales-evidence", evidence, "0".repeat(64))).toThrow(/digest/i);
    expect(() => run("restore-fleet", stale, target, ...proof)).toThrow(/removal/i);
    expect(() => run("restore", path.join(stale, "sales.db"), target, ...proof)).toThrow(/removal/i);
    expect(existsSync(target)).toBe(false);
    run("restore", path.join(latest, "sales.db"), path.join(files, "single"), ...proof);
    run("restore-fleet", latest, target, ...proof);
    vi.stubEnv("ARCHIPELAGO_HOME", target);
    expect(await preview(id)).toEqual(receipt);
    expect(salesLeads()).toEqual([]);
  } finally {
    rmSync(files, { recursive: true, force: true });
  }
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
    privateWrite("business-sales.json", JSON.stringify({
      market: "fixture-private-market", enabled: false, allowanceMills: 0, reservedMills: 0,
      pending: null, mailbox: null, mailboxName: null, cursor: null, lastPoll: 0, receivedThrough: new Date().toISOString(),
    }));
    for (const file of ["sales-mail-session.json", "business-mcp.json",
      "openai-connection.json", "chatgpt-session.json", "chatgpt-host-id", "onlinepay-credentials.db"]) {
      privateWrite(file, `fixture-private-${file}`);
    }
    run("backup-fleet", home, backup);
    run("restore-fleet", backup, restored);
    expect(JSON.stringify([output, receipt])).not.toMatch(/fixture-private-|private-canary/);
    for (const file of readdirSync(backup)) {
      expect(readFileSync(path.join(backup, file), "latin1")).not.toMatch(/fixture-private-|private-canary/);
    }
    vi.stubEnv("ARCHIPELAGO_HOME", restored);
    expect(await remove(id, revision)).toEqual(receipt);
    expect(salesLeads()).toEqual([]);
  } finally {
    rmSync(files, { recursive: true, force: true });
  }
});
