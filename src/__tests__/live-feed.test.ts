import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createConfiguredAgent, stateFile } from "../local-config.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { saveResponseDraft } from "../state/chief-activity.js";
import { liveFeed } from "../dashboard/live-feed.js";
import { withSales } from "../sales-store.js";
import { withFinance } from "../manual-finance.js";

const now = Date.parse("2026-12-10T12:00Z");
beforeEach(() => {
  const home = mkdtempSync(path.join(tmpdir(), "live-feed-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.spyOn(Date, "now").mockReturnValue(now);
  return () => rmSync(home, { recursive: true, force: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function agent(id: string) {
  const dir = await createConfiguredAgent({ id, name: id, instructions: "Review catalogs.", openRouterKey: "fixture" });
  return createDatabase(stateFile(dir));
}

it("keeps a transfer and reversal distinct and attributes settled card sales once to their Worker", async () => {
  (await agent("alpha")).close();
  withFinance(finance => {
    const receipt = { reference: "AP01", agent: "alpha", amountCents: 5000, receivedAt: now - 1000, statementId: "private-bank" };
    finance.confirm(receipt);
    finance.confirm(receipt);
    finance.reverse("AP01", "alpha", "Correction");
    finance.bindCardRoute({ reference: "AP02", agent: "alpha", merchantReference: "checkout", amountCents: 1000 });
    expect(liveFeed().events).toHaveLength(2);
    finance.settleCardBatch({ batchId: "batch", statementId: "private-card", receivedAt: now, amountCents: 960,
      rows: [{ reference: "AP02", merchantReference: "checkout", transactionId: "txn", grossCents: 1000, feeCents: 40, verifiedAt: now }] });
  });
  const { events } = liveFeed("alpha");
  expect(events).toHaveLength(3);
  expect(events).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "payment", amountCents: 5000, at: now }),
    expect.objectContaining({ kind: "reversal", amountCents: -5000, at: now }),
    expect.objectContaining({ kind: "payment", amountCents: 1000, at: now }),
  ]));
  expect(liveFeed().events).toEqual(events);
  expect(JSON.stringify(events)).not.toContain("private-");
});

it("reports the first accepted order as a fleet customer, not a payment or a Worker sale", async () => {
  (await agent("alpha")).close();
  withSales(db => {
    db.prepare(`INSERT INTO sales_leads (id,organization,sourceUrl,evidence,discoveredAt,stage)
      VALUES ('buyer','Northwind','https://fixture.invalid','Agreed audit',?,'qualified')`).run(now);
    db.prepare(`INSERT INTO sales_replies VALUES ('reply','buyer','buyer@fixture.invalid','approved',?)`).run(now);
    db.prepare(`INSERT INTO sales_orders (orderId,leadId,replyId,offer,acceptedAt,amountCents,scope)
      VALUES ('audit','buyer','reply','audit',?,29900,'Supplier audit')`).run(now);
  });
  expect(liveFeed().events).toMatchObject([{ kind: "customer", category: "Customers", at: now,
    workerId: null, href: "/work?view=sales&lead=buyer", label: expect.stringContaining("Northwind") }]);
  expect(liveFeed("alpha").events).toEqual([]);
});

it("keeps simultaneous outcomes in stable order and shows only committed Chief commentary", async () => {
  const chief = await agent("chief-of-staff");
  const worker = await agent("alpha");
  try {
    const jobs = new JobStore(chief.raw);
    const id = jobs.enqueue("Review sales");
    const claim = jobs.claim(now, now + 60_000)!;
    saveResponseDraft(chief.raw, id, "provisional text");
    expect(liveFeed().events).toEqual([]);
    jobs.complete(claim, "Two catalogs reviewed.");
    const tasks = new JobStore(worker.raw);
    const failed = tasks.enqueue("Inspect catalog");
    tasks.interrupt(tasks.claim(now, now + 60_000)!, "private error", "fail");
    const feed = liveFeed();
    expect(feed.events).toHaveLength(2);
    expect(feed.events).toContainEqual(expect.objectContaining({ kind: "completed", at: now,
      label: expect.stringContaining("Two catalogs reviewed."), href: `/jobs/chief-of-staff/${id}` }));
    expect(liveFeed("alpha").events).toMatchObject([{ kind: "failed", at: now, workerId: "alpha", href: `/jobs/alpha/${failed}` }]);
    expect(new Set(feed.events.map(event => event.id)).size).toBe(2);
    expect(liveFeed().events).toEqual(feed.events);
    expect(JSON.stringify(feed)).not.toMatch(/provisional text|private error/);
    const interrupted = jobs.enqueue("Check invoice");
    const uncertain = jobs.claim(now, now + 60_000)!;
    jobs.markEffect(uncertain);
    jobs.interrupt(uncertain, "Unconfirmed", "retry");
    jobs.review(interrupted, "succeeded");
    expect(liveFeed().events).toContainEqual(expect.objectContaining({
      href: `/jobs/chief-of-staff/${interrupted}`, label: expect.stringContaining("Owner marked"),
    }));
  } finally {
    worker.close();
    chief.close();
  }
});
