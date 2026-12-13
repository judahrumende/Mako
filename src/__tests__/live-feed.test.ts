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
    finance.recordCardAdjustment({ statementId: "private-refund", reference: "AP02", receivedAt: now - 1000,
      evidence: "Verified debit", refundCents: 500, feeCents: 0 });
  });
  const { events } = liveFeed("alpha");
  expect(events).toHaveLength(5);
  expect(events).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "payment", amountCents: 5000, at: now }),
    expect.objectContaining({ kind: "reversal", amountCents: -5000, at: now }),
    expect.objectContaining({ kind: "payment", amountCents: 1000, at: now }),
    expect.objectContaining({ kind: "expense", amountCents: -40, at: now, href: "/finance?tab=checkout" }),
    expect.objectContaining({ kind: "reversal", amountCents: -500, at: now, href: "/finance?tab=checkout" }),
  ]));
  expect(liveFeed().events).toEqual(events);
  expect(JSON.stringify(events)).not.toContain("private-");
});

it("separates fleet capital changes from a Worker’s paid expenses", async () => {
  (await agent("alpha")).close();
  withFinance(finance => {
    for (const seedCents of [10000, 60000, 58000]) {
      finance.saveBudget({ seedCents, reserveCents: 100, reinvestPercent: 50, minimumReturnPercent: 200 });
    }
    finance.propose({ id: "p1", merchant: "Coral", agent: "alpha", reason: "Catalog",
      checkout: "https://fixture.invalid", amountCents: 500, expectedRevenueCents: 1000 });
    finance.decide("p1", "approved");
    expect(liveFeed("alpha").events).toEqual([]);
    finance.decide("p1", "paid", 400);
  });
  expect(liveFeed().events).toMatchObject([
    { kind: "deposit", amountCents: 50000, at: now, workerId: null },
    { kind: "withdrawal", amountCents: -2000, at: now, workerId: null },
    { kind: "expense", amountCents: -400, at: now, href: "/finance?tab=purchases&agent=alpha&purchase=p1" },
  ]);
  expect(liveFeed("alpha").events).toMatchObject([{ kind: "expense" }]);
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

it("keeps delegations on a fresh Live read when Chief jobs are unavailable and recovers on refresh", async () => {
  const chief = await agent("chief-of-staff");
  try {
    const jobs = new JobStore(chief.raw);
    const id = jobs.enqueue("Review sales");
    jobs.complete(jobs.claim(now, now + 60_000)!, "Assigned review.");
    chief.raw.prepare("INSERT INTO chief_conversations(id,title,updatedAt) VALUES ('chat','Sales',?)").run(now);
    chief.raw.exec("INSERT INTO work_sessions(id,conversationId,grouping) VALUES ('session','chat','new-work')");
    chief.raw.prepare(`INSERT INTO chief_delegations
      (id,originConversationId,originJobId,originSessionId,workerId,workerName,task,workIdentity,
       workerMessageId,workerJobId,resultMessageId,state,createdAt,updatedAt)
      VALUES ('review','chat',?,'session','alpha','Alpha','Review sales','sales',
       'message','job','result','queued',?,?)`).run(id, now, now);
    chief.raw.exec("ALTER TABLE agent_jobs RENAME TO unavailable_jobs");
    const delegation = { kind: "delegation", workerId: "alpha", href: `/jobs/chief-of-staff/${id}` };
    const partial = liveFeed();
    expect(partial.unavailable).toContain("Agents");
    expect(partial.events).toMatchObject([delegation]);

    chief.raw.exec("ALTER TABLE unavailable_jobs RENAME TO agent_jobs");
    const recovered = liveFeed();
    expect(recovered.unavailable).not.toContain("Agents");
    expect(recovered.events).toMatchObject([delegation, { kind: "completed", href: delegation.href }]);
  } finally {
    chief.close();
  }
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
