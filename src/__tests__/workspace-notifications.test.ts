import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { notificationHistory, recordNotifications, type WorkspaceNotification } from "../dashboard/workspace-notifications.js";
import { createDashboardServer } from "../dashboard/server.js";
import { getRevenueGoals } from "../dashboard/revenue-goals.js";
import { createConfiguredAgent, stateFile } from "../local-config.js";
import { JobStore } from "../state/jobs.js";
import { withFinance } from "../manual-finance.js";
import { withSales } from "../sales-store.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "notification-history-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it("opens a charge review when a claim expires and resolves it after fresh evidence", async () => {
  const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Draft", openRouterKey: "fixture" });
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const db = new Database(stateFile(directory));
  const server = createDashboardServer();
  try {
    const jobs = new JobStore(db);
    const id = jobs.enqueue("Draft", now);
    const job = jobs.claim(now, now + 60_000)!;
    db.prepare(`INSERT INTO provider_usage(attempt_id,started_at,job_id,purpose,provider,model,status)
      VALUES('request',?,?,'reply','openai','fixture','pending')`).run(new Date(now).toISOString(), id);
    await new Promise<void>(ready => server.listen(0, "127.0.0.1", ready));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test listener");
    const notices = async () => {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/notifications`);
      expect(response.status).toBe(200);
      return (await response.json()).items;
    };
    expect(await notices()).toEqual([]);
    clock.mockReturnValue(now + 20_000);
    expect(await notices()).toMatchObject([{ message: "Alpha · Review model charge", resolved: false }]);
    jobs.observe(job, now + 20_000);
    expect(await notices()).toMatchObject([{ resolved: true }]);
  } finally {
    db.close();
    await new Promise<void>(done => server.close(() => done()));
  }
});

it.each(["tracked-funds", "notifications"])("keeps /api/%s consistent when a reversal commits after its ledger read", async view => {
  await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Coordinate.", openRouterKey: "fixture" });
  const now = Date.now() + 1000;
  vi.spyOn(Date, "now").mockReturnValue(now);
  withFinance(finance => finance.confirm({ reference: "AP01", agent: "chief-of-staff", statementId: "bank",
    amountCents: 100000, receivedAt: now }));
  const server = createDashboardServer();
  await new Promise<void>(ready => server.listen(0, "127.0.0.1", ready));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test listener");
    let reads = 0;
    const close = Database.prototype.close;
    vi.spyOn(Database.prototype, "close").mockImplementation(function (this: Database.Database) {
      const ledger = this.readonly && this.name === join(home, "manual-finance.db");
      const result = close.call(this);
      if (ledger && ++reads === 1) withFinance(finance => finance.reverse("AP01", "chief-of-staff", "Correction"));
      return result;
    });
    const refresh = async () => {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/${view}`);
      expect(response.status).toBe(200);
      return response.json();
    };
    const before = await refresh();
    expect(reads).toBe(1);
    const after = await refresh();
    expect(reads).toBe(2);
    if (view === "tracked-funds") {
      expect(before).toMatchObject({ revenueCents: 100000, milestones: [{ at: now }] });
      expect(after).toMatchObject({ revenueCents: 0, milestones: [] });
    } else {
      expect(before.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: "payment", payment: expect.objectContaining({ amountCents: 100000 }) }),
        expect.objectContaining({ kind: "milestone" }),
      ]));
      expect(after.items).not.toContainEqual(expect.objectContaining({ payment: expect.anything() }));
    }
  } finally {
    await new Promise<void>(done => server.close(() => done()));
  }
});

it("dates a revenue milestone at the first qualifying receipt and removes it on reversal", async () => {
  const start = Date.parse("2026-12-10T12:00Z");
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Review catalogs.", openRouterKey: "fixture" });
  clock.mockReturnValue(start + 3000);
  withFinance(finance => {
    for (const i of [3, 1, 2]) {
      finance.confirm({ reference: `AP0${i}`, agent: "alpha", statementId: `bank-${i}`,
        amountCents: i === 3 ? 100 : 50000, receivedAt: start + i * 1000 });
    }
    expect(getRevenueGoals().milestones[0]).toMatchObject({ status: "met", achievedAt: start + 2000 });
    finance.reverse("AP02", "alpha", "Correction");
    expect(getRevenueGoals().milestones[0]).toMatchObject({ achievedAt: null });
  });
});

it("counts the attributed gross sale once and deducts a standalone refund before dating the qualifying receipt", async () => {
  const start = Date.parse("2026-12-10T12:00Z");
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Coordinate.", openRouterKey: "fixture" });
  await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Review catalogs.", openRouterKey: "fixture" });
  clock.mockReturnValue(start + 3000);
  withFinance(finance => {
    const sale = { reference: "AP01", merchantReference: "checkout", transactionId: "tx1",
      grossCents: 100000, feeCents: 100, verifiedAt: start };
    finance.bindCardRoute({ ...sale, agent: "alpha", amountCents: 100000 });
    const batch = { batchId: "batch", statementId: "deposit", amountCents: 99900, receivedAt: start + 1000, rows: [sale] };
    finance.settleCardBatch(batch);
    finance.settleCardBatch(batch);
    expect(getRevenueGoals().milestones[0]).toMatchObject({ collectedAud: 1000, achievedAt: start + 1000 });
    finance.recordCardAdjustment({ statementId: "adjustment", reference: "AP01", receivedAt: start + 2000,
      evidence: "Verified debit", refundCents: 1000, feeCents: 50 });
    expect(getRevenueGoals().milestones[0]).toMatchObject({ collectedAud: 990, achievedAt: null });
    finance.confirm({ reference: "AP02", agent: "alpha", statementId: "bank", amountCents: 1000, receivedAt: start + 3000 });
    expect(getRevenueGoals().milestones[0]).toMatchObject({ collectedAud: 1000, achievedAt: start + 3000 });
    const next = { ...sale, reference: "AP03", merchantReference: "second", transactionId: "tx2", grossCents: 2000 };
    finance.bindCardRoute({ ...next, agent: "alpha", amountCents: 2000 });
    finance.settleCardBatch({ batchId: "second", statementId: "netted", amountCents: 850, receivedAt: start + 3000, rows: [next],
      adjustments: [{ reference: "AP01", statementId: "refund", refundCents: 1000, feeCents: 50, evidence: "Verified debit" }] });
    expect(getRevenueGoals().milestones[0]).toMatchObject({ collectedAud: 1010, achievedAt: start + 3000 });
  });
});

const decision: WorkspaceNotification = {
  id: "proposal:one", kind: "decision", message: "Review Coral",
  occurredAt: 1750000000000, reviewUrl: "/inbox/worker-proposals/one",
};

it("allows only read and dismiss from the browser, never resolution", async () => {
  recordNotifications([decision]);
  const server = createDashboardServer();
  await new Promise<void>(ready => server.listen(0, "127.0.0.1", ready));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test listener");
    const origin = `http://127.0.0.1:${address.port}`;
    const update = (action: string, from = origin) => fetch(`${origin}/api/notifications`, {
      method: "POST", headers: { Origin: from, "Content-Type": "application/json" },
      body: JSON.stringify({ action, id: decision.id }),
    });
    expect((await update("dismiss")).status).toBe(200);
    expect((await update("resolve")).status).toBe(400);
    expect((await update("read", "https://example.org")).status).toBe(403);
    expect(notificationHistory()).toMatchObject({
      unread: 1, items: [{ read: false, dismissed: true, resolved: false }],
    });
    expect((await update("read")).status).toBe(200);
    expect(recordNotifications([decision])).toEqual([]);
    expect(notificationHistory()).toMatchObject({
      unread: 0, items: [{ read: true, dismissed: true, resolved: false }],
    });
  } finally {
    await new Promise<void>(done => server.close(() => done()));
  }
});

it("keeps a single unread decision after replay and restart", async () => {
  recordNotifications([decision, decision]);
  vi.resetModules();
  const restarted = await import("../dashboard/workspace-notifications.js");
  restarted.recordNotifications([decision]);
  expect(restarted.notificationHistory()).toEqual({
    unread: 1, items: [{ ...decision, read: false, dismissed: false, resolved: false }],
  });
});

it("retains workflow-confirmed resolution through stale replay without inferring a read", () => {
  recordNotifications([decision]);
  recordNotifications([{ ...decision, resolved: true }]);
  recordNotifications([decision]);
  expect(notificationHistory()).toMatchObject({
    unread: 1, items: [{ read: false, dismissed: false, resolved: true }],
  });
});

it("summarises the selected UTC day without exposing buyer message details", async () => {
  const now = Date.parse("2026-12-13T12:00:00.000Z");
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-13T00:00:00.000Z"));
  await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Coordinate.", openRouterKey: "fixture" });
  withFinance(finance => finance.confirm({
    reference: "AP138", agent: "chief-of-staff", statementId: "bank-138", amountCents: 29900,
    receivedAt: Date.parse("2026-12-13T00:00:00.000Z"),
  }));
  clock.mockReturnValue(Date.parse("2026-12-14T00:00:00.000Z"));
  withFinance(finance => finance.confirm({
    reference: "AP138-next-day", agent: "chief-of-staff", statementId: "bank-138-next-day", amountCents: 19900,
    receivedAt: Date.parse("2026-12-14T00:00:00.000Z"),
  }));
  clock.mockReturnValue(now);
  withSales(db => {
    db.prepare(`INSERT INTO sales_leads
      (id,organization,sourceUrl,evidence,discoveredAt,stage,email,consent,consentAt,orderId,acceptedReplyId)
      VALUES ('lead-138','Private buyer','https://example.test','synthetic',?, 'qualified',
        'buyer@example.test','permission',?,NULL,NULL)`).run(now - 60_000, now - 60_000);
    db.prepare(`INSERT INTO sales_replies (id,leadId,"from",text,receivedAt)
      VALUES ('reply-138','lead-138','buyer@example.test','private message body',?)`).run(now - 30_000);
  });

  const server = createDashboardServer();
  await new Promise<void>(ready => server.listen(0, "127.0.0.1", ready));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test listener");
    const response = await fetch(`http://127.0.0.1:${address.port}/api/notifications/brief?period=day`);
    expect(response.status).toBe(200);
    const brief = await response.json();
    expect(brief).toMatchObject({
      period: { start: Date.parse("2026-12-13T00:00:00.000Z"), end: Date.parse("2026-12-14T00:00:00.000Z") },
      receipts: { count: 1, amountCents: 29900 },
      replies: { count: 1 },
      costs: { count: 0, amountCents: 0 },
      unavailable: [],
    });
    expect(JSON.stringify(brief)).not.toContain("Private buyer");
    expect(JSON.stringify(brief)).not.toContain("private message body");
  } finally {
    await new Promise<void>(done => server.close(() => done()));
  }
});

it("uses durable confirmed card history for briefing receipts and reports unreadable Money history", async () => {
  const now = Date.parse("2026-12-13T12:00:00.000Z");
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Coordinate.", openRouterKey: "fixture" });
  withFinance(finance => {
    const sale = {
      reference: "CARD-BRIEF-138", merchantReference: "brief-138", transactionId: "brief-transaction",
      grossCents: 29900, feeCents: 419, verifiedAt: now,
    };
    finance.bindCardRoute({ ...sale, agent: "chief-of-staff", amountCents: sale.grossCents });
    finance.settleCardBatch({
      batchId: "brief-batch", statementId: "brief-bank-statement", amountCents: sale.grossCents - sale.feeCents,
      receivedAt: now, rows: [sale],
    });
    finance.bindCardRoute({ reference: "CARD-CAPTURE-ONLY", agent: "chief-of-staff",
      merchantReference: "capture-only", amountCents: 19900 });
  });
  clock.mockReturnValue(now + 10 * 60_000);

  const server = createDashboardServer();
  await new Promise<void>(ready => server.listen(0, "127.0.0.1", ready));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test listener");
    const briefing = async () => {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/notifications/brief?period=day`);
      expect(response.status).toBe(200);
      return response.json();
    };

    const confirmed = await briefing();
    expect(confirmed).toMatchObject({ receipts: { count: 1, amountCents: 29481 } });
    expect(confirmed.unavailable).not.toContain("Money");

    withFinance(finance => finance.recordCardAdjustment({
      statementId: "brief-refund", reference: "CARD-BRIEF-138", receivedAt: now,
      refundCents: 25900, feeCents: 0, evidence: "Verified partial refund",
    }));
    const partiallyRefunded = await briefing();
    expect(partiallyRefunded).toMatchObject({ receipts: { count: 1, amountCents: 29481 } });
    expect(partiallyRefunded.unavailable).not.toContain("Money");

    withFinance(finance => finance.recordCardAdjustment({
      statementId: "brief-refund-remainder", reference: "CARD-BRIEF-138", receivedAt: now,
      refundCents: 4000, feeCents: 0, evidence: "Verified final refund",
    }));
    const fullyRefunded = await briefing();
    expect(fullyRefunded).toMatchObject({ receipts: { count: 1, amountCents: 29481 } });
    expect(fullyRefunded.unavailable).not.toContain("Money");

    writeFileSync(join(home, "manual-finance.db"), "unreadable finance history");
    expect(await briefing()).toMatchObject({
      receipts: { count: 0, amountCents: 0 },
      unavailable: expect.arrayContaining(["Money"]),
    });
  } finally {
    await new Promise<void>(done => server.close(() => done()));
  }
});

it("dates confirmed receipts by Finance receipt date and keeps linked refunds out of receipt flows", async () => {
  const now = Date.parse("2026-12-13T12:00:00.000Z");
  vi.spyOn(Date, "now").mockReturnValue(now);
  await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Coordinate.", openRouterKey: "fixture" });
  withFinance(finance => {
    finance.confirm({
      reference: "AP-BRIEF-DELAYED", agent: "chief-of-staff", statementId: "bank-brief-delayed",
      amountCents: 12000, receivedAt: Date.parse("2026-12-12T23:59:00.000Z"),
    });
    const sale = {
      reference: "CARD-BRIEF-REFUND", merchantReference: "brief-refund", transactionId: "brief-refund-transaction",
      grossCents: 29900, feeCents: 419, verifiedAt: now,
    };
    finance.bindCardRoute({ ...sale, agent: "chief-of-staff", amountCents: sale.grossCents });
    finance.settleCardBatch({
      batchId: "brief-refund-batch", statementId: "brief-refund-bank", amountCents: sale.grossCents - sale.feeCents,
      receivedAt: Date.parse("2026-12-12T23:58:00.000Z"), rows: [sale],
    });
  });
  const server = createDashboardServer();
  await new Promise<void>(ready => server.listen(0, "127.0.0.1", ready));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test listener");
    const briefing = async (period: string) => {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/notifications/brief?period=${period}`);
      expect(response.status).toBe(200);
      return response.json();
    };
    expect(await briefing("day")).toMatchObject({ receipts: { count: 0, amountCents: 0 } });
    expect(await briefing("week")).toMatchObject({ receipts: { count: 2, amountCents: 41481 } });

    withFinance(finance => finance.reverse("AP-BRIEF-DELAYED", "chief-of-staff", "Verified full reversal."));
    withFinance(finance => finance.recordCardAdjustment({
      statementId: "brief-refund-later", reference: "CARD-BRIEF-REFUND", receivedAt: now,
      refundCents: 10000, feeCents: 0, evidence: "Verified later partial refund",
    }));
    expect(await briefing("day")).toMatchObject({ receipts: { count: 0, amountCents: 0 } });
    expect(await briefing("week")).toMatchObject({ receipts: { count: 1, amountCents: 29481 } });
  } finally {
    await new Promise<void>(done => server.close(() => done()));
  }
});

it("rejects an unsupported briefing period without refreshing notification state", async () => {
  const server = createDashboardServer();
  await new Promise<void>(ready => server.listen(0, "127.0.0.1", ready));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test listener");
    const response = await fetch(`http://127.0.0.1:${address.port}/api/notifications/brief?period=forever`);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Choose day, week or month." });
    expect(notificationHistory().items).toEqual([]);
  } finally {
    await new Promise<void>(done => server.close(() => done()));
  }
});

it("groups repeated failures by responsible agent and links the newest Job", async () => {
  const now = Date.parse("2026-12-13T12:00:00.000Z");
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Review.", openRouterKey: "fixture" });
  const db = new Database(stateFile(directory));
  const jobs = new JobStore(db);
  const failed: string[] = [];
  try {
    for (const prompt of ["First", "Second"]) {
      const id = jobs.enqueue(prompt, now);
      const claimed = jobs.claim(now, now + 60_000, false, id);
      if (!claimed) throw new Error("Expected the disposable Job to start.");
      clock.mockReturnValue(now + failed.length + 1);
      jobs.interrupt(claimed, "private failure detail", "fail");
      failed.push(id);
    }
  } finally {
    db.close();
  }

  const server = createDashboardServer();
  await new Promise<void>(ready => server.listen(0, "127.0.0.1", ready));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test listener");
    const response = await fetch(`http://127.0.0.1:${address.port}/api/notifications/brief?period=day`);
    expect(response.status).toBe(200);
    const brief = await response.json();
    expect(brief.problems).toMatchObject([
      { label: expect.stringContaining("Failed Jobs"), count: 2, href: `/jobs/alpha/${encodeURIComponent(failed[1])}` },
    ]);
    expect(JSON.stringify(brief)).not.toContain("private failure detail");
  } finally {
    await new Promise<void>(done => server.close(() => done()));
  }
});

it("stores one actionable notification for repeated interrupted Jobs", async () => {
  const now = Date.parse("2026-12-13T12:00:00.000Z");
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Review.", openRouterKey: "fixture" });
  const interrupted: string[] = [];
  function interrupt(prompt: string) {
    const db = new Database(stateFile(directory));
    try {
      const jobs = new JobStore(db);
      const id = jobs.enqueue(prompt, now);
      const claimed = jobs.claim(now, now + 60_000, false, id);
      if (!claimed) throw new Error("Expected the disposable Job to start.");
      jobs.markEffect(claimed);
      clock.mockReturnValue(now + interrupted.length + 1);
      jobs.interrupt(claimed, "private failure detail", "fail");
      interrupted.push(id);
    } finally { db.close(); }
  }
  interrupt("First");

  const server = createDashboardServer();
  await new Promise<void>(ready => server.listen(0, "127.0.0.1", ready));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test listener");
    const endpoint = `http://127.0.0.1:${address.port}/api/notifications`;
    const first = await fetch(endpoint);
    expect(first.status).toBe(200);
    const initial = await first.json();
    const firstAlert = initial.items.find((item: WorkspaceNotification) => item.kind === "critical");
    expect(firstAlert).toMatchObject({ message: "Alpha · 1 interrupted Job needs review" });

    interrupt("Second");
    interrupt("Third");
    const response = await fetch(endpoint);
    expect(response.status).toBe(200);
    const history = await response.json();
    const alerts = history.items.filter((item: WorkspaceNotification) => item.kind === "critical");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      id: firstAlert.id,
      message: "Alpha · 3 interrupted Jobs need review",
      reviewUrl: `/jobs/alpha/${encodeURIComponent(interrupted[2])}`,
      read: false,
      resolved: false,
    });
    expect(JSON.stringify(history)).not.toContain("private failure detail");
  } finally {
    await new Promise<void>(done => server.close(() => done()));
  }
});

it.each(["//example.org", "/jobs/../api/payments", "javascript:void(0)"])(
  "rejects a non-workspace review destination %s", reviewUrl => {
    expect(() => recordNotifications([{ ...decision, reviewUrl }])).toThrow("Invalid notification destination");
    expect(notificationHistory().items).toEqual([]);
  },
);

it("shows a legacy bank receipt and pending purchase without migrating the store", async () => {
  const file = join(home, "manual-finance.db");
  const db = new Database(file);
  db.exec(`
    CREATE TABLE bank_receipts (reference TEXT PRIMARY KEY, agent TEXT NOT NULL, statementId TEXT UNIQUE NOT NULL,
      amountCents INTEGER NOT NULL, receivedAt INTEGER NOT NULL, confirmedAt INTEGER NOT NULL);
    CREATE TABLE bank_reversals (reference TEXT PRIMARY KEY, reason TEXT NOT NULL, reversedAt INTEGER NOT NULL);
    CREATE TABLE purchase_requests (id TEXT PRIMARY KEY, agent TEXT NOT NULL, merchant TEXT NOT NULL,
      checkout TEXT NOT NULL, reason TEXT NOT NULL, amountCents INTEGER NOT NULL, expectedRevenueCents INTEGER NOT NULL,
      status TEXT NOT NULL, createdAt INTEGER NOT NULL, actualCents INTEGER);
  `);
  const at = Date.now() - 1000;
  db.prepare("INSERT INTO bank_receipts VALUES (?,?,?,?,?,?)").run("AP01", "alpha", "statement", 29900, at, at);
  db.prepare("INSERT INTO purchase_requests VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run("purchase1", "alpha", "Supplier", "https://example.com", "Catalog", 100, 500, "pending", at, null);
  db.close();
  const server = createDashboardServer();
  await new Promise<void>(ready => server.listen(0, "127.0.0.1", ready));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test listener");
    const refresh = async () => {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/notifications`);
      expect(response.status).toBe(200);
      return response.json() as Promise<{ items: { id: string; payment?: unknown; resolved: boolean }[] }>;
    };
    const before = await refresh();
    expect(before.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "payment:AP01", payment: expect.objectContaining({ amountCents: 29900 }) }),
      expect.objectContaining({ kind: "decision", message: "Review purchase · Supplier", resolved: false }),
    ]));
    const writer = new Database(file);
    try {
      expect(writer.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").pluck().all())
        .toEqual(["bank_receipts", "bank_reversals", "purchase_requests"]);
      writer.prepare("INSERT INTO bank_reversals VALUES (?,?,?)").run("AP01", "Correction", Date.now());
    } finally { writer.close(); }
    const after = await refresh();
    expect(after.items).not.toContainEqual(expect.objectContaining({ payment: expect.anything() }));
    expect(after.items).toContainEqual(expect.objectContaining({ kind: "decision", message: "Review purchase · Supplier", resolved: false }));
    const incomplete = new Database(file);
    try { incomplete.exec("DROP TABLE bank_reversals"); } finally { incomplete.close(); }
    const missingEvidence = await refresh();
    expect(missingEvidence.items).not.toContainEqual(expect.objectContaining({ payment: expect.anything() }));
    expect(missingEvidence.items).toContainEqual(expect.objectContaining({ kind: "decision", message: "Review purchase · Supplier", resolved: false }));
  } finally {
    await new Promise<void>(done => server.close(() => done()));
  }
});
