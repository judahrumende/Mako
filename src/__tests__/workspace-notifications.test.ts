import { mkdtempSync, rmSync } from "node:fs";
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

it.each(["//example.org", "/jobs/../api/payments", "javascript:void(0)"])(
  "rejects a non-workspace review destination %s", reviewUrl => {
    expect(() => recordNotifications([{ ...decision, reviewUrl }])).toThrow("Invalid notification destination");
    expect(notificationHistory().items).toEqual([]);
  },
);
