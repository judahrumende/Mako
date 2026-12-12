import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { notificationHistory, recordNotifications, type WorkspaceNotification } from "../dashboard/workspace-notifications.js";
import { createDashboardServer } from "../dashboard/server.js";
import { getRevenueGoals } from "../dashboard/revenue-goals.js";
import { createConfiguredAgent } from "../local-config.js";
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
