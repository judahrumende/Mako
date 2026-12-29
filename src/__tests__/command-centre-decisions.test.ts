import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { withFinance } from "../manual-finance.js";
import { createDashboardServer } from "../dashboard/server.js";
import { JobStore } from "../state/jobs.js";
import { withConversationAgent } from "../conversations/conversation-records.js";
import { fundingHold, resolveFunding, recordFundingObservation } from "../conversations/command-decisions.js";

const ownerRef = "owner-1";
const obligation = { ownerRef, businessId: "studio", beneficiaryId: "printer", commitmentId: "order-1" };
let home: string, origin: string, now: number;
let server: ReturnType<typeof createDashboardServer>;
async function start() {
  server = createDashboardServer({ allocationAuthority: {
    read: request => request.headers.cookie === "fixture=owner" ? {
      localOwner: true, sessionValid: true, ownerRef, sessionRef: "local", authorityRevision: "policy-1",
      scope: { kind: "portfolio" }, limitCents: 0, enabled: false, activeExecutor: false, lockdownClear: true,
      validUntil: now + 60_000,
    } : undefined,
  } });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing listener");
  origin = "http://127.0.0.1:" + address.port;
}
async function stop() {
  await new Promise<void>(done => server.close(() => done()));
}
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "chief-decisions-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", undefined);
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_LOCAL", "1");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_DECISIONS", "1");
  now = Date.parse("2026-12-07T08:00:00+08:00");
  vi.spyOn(Date, "now").mockImplementation(() => now);
  await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Fixture", openRouterKey: "fixture" });
  withFinance(store => store.saveBudget({ seedCents: 20000, reserveCents: 5000, reinvestPercent: 25, minimumReturnPercent: 200 }));
  await start();
});
afterEach(async () => {
  await stop();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

async function api(path: string, body?: unknown, expected = 200, cookie = "fixture=owner") {
  const response = await fetch(origin + "/api/" + path, {
    headers: { origin, cookie, "content-type": "application/json" }, redirect: "error",
    ...body !== undefined && { method: "POST", body: JSON.stringify(body) },
  });
  const data = await response.json();
  expect(response.status, JSON.stringify(data)).toBe(expected);
  return data;
}
async function review(chat?: string) {
  const conversationId = chat ?? (await api("chief/conversations", { id: randomUUID() })).id;
  const command = await api("chief/commands", { requestId: randomUUID(), conversationId, text: "What are my operating funds?",
    scope: { kind: "portfolio" }, modelSelection: null });
  return { ...obligation, operationId: command.operationId, sourceEventId: randomUUID(), observedAt: ++now,
    termsRevision: "price-1", shortfallCents: 30000 };
}

it("refuses forwarded decision reads and actions before using a local Owner session", async () => {
  const id = recordFundingObservation(await review());
  const path = "inbox/funding/" + id;
  const decision = await api(path);
  for (const [route, body] of [
    ["inbox/funding"], [path], ["notifications"], ["chief/overview"],
    [path + "/decline", { expectedRevision: decision.revision, cancellationId: randomUUID() }],
    ["notifications", { id: "decision-" + id, action: "dismiss" }],
  ] as const) {
    const response = await fetch(origin + "/api/" + route, {
      headers: { origin, cookie: "fixture=owner", "content-type": "application/json", "x-forwarded-host": "localhost" },
      ...body && { method: "POST", body: JSON.stringify(body) },
    });
    expect(response.status, route).toBe(403);
    expect(await response.text()).not.toContain(id);
  }
  expect(await api(path)).toEqual(decision);
});

it("shows five verified observations in three chats as one review after a restart, without work on view", async () => {
  const chats = [randomUUID(), randomUUID(), randomUUID()];
  for (const id of chats) await api("chief/conversations", { id });
  const wallet = await api("pay-wallet");
  for (let n = 0; n < 5; n++) recordFundingObservation(await review(chats[n % 3]));
  await stop();
  await start();
  const inbox = await api("inbox/funding");
  expect(inbox.items).toMatchObject([{ state: "open", shortfallCents: 30000 }]);
  const [{ id, reviewPath }] = inbox.items;
  expect(reviewPath).toBe("/inbox?group=funding&review=" + id);
  const detail = await api("inbox/funding/" + id);
  expect(detail.evidence).toHaveLength(5);
  expect(new Set(detail.evidence.map((item: { conversationId: string }) => item.conversationId))).toEqual(new Set(chats));
  for (const chat of chats) {
    const { messages } = await api("chief/conversations/" + chat);
    expect(messages.flatMap((item: { funding: unknown[] }) => item.funding ?? [])).toMatchObject([{ id, reviewPath }]);
  }
  for (let n = 0; n < 2; n++) {
    expect((await api("chief/overview")).attention).toMatchObject([{ href: reviewPath }]);
    expect((await api("notifications")).items.filter((item: { kind: string }) => item.kind === "decision"))
      .toMatchObject([{ reviewUrl: reviewPath, resolved: false }]);
    expect(await api("inbox/funding/" + id)).toEqual(detail);
  }
  expect(await api("pay-wallet")).toEqual(wallet);
  expect((await api("jobs")).jobs).toEqual([]);
});

it("preserves corrected read-only evidence through withdrawal, restart and revoked access without a second allocation", async () => {
  const conversationId = randomUUID();
  await api("chief/conversations", { id: conversationId });
  const requestId = randomUUID();
  const command = await api("chief/commands", { requestId, conversationId, text: "What are my operating funds?",
    scope: { kind: "portfolio" }, modelSelection: null });
  const original = { ...obligation, operationId: command.operationId, sourceEventId: randomUUID(), observedAt: ++now,
    termsRevision: "price-1", shortfallCents: 30000 };
  const id = recordFundingObservation(original);
  const path = "inbox/funding/" + id;
  const first = await api(path);
  expect(first).toMatchObject({ id, state: "open", revision: 1, evidence: [{ operationId: command.operationId,
    conversationId, turnId: requestId, shortfallCents: 30000, termsRevision: "price-1" }] });

  const correction = { ...original, sourceEventId: randomUUID(), observedAt: ++now,
    termsRevision: "price-2", shortfallCents: 15000 };
  expect(recordFundingObservation(correction)).toBe(id);
  const corrected = await api(path);
  expect(corrected).toMatchObject({ id, state: "open", revision: 2, shortfallCents: 15000, evidence: [
    { operationId: command.operationId, conversationId, turnId: requestId, shortfallCents: 15000, termsRevision: "price-2" },
    { operationId: command.operationId, conversationId, turnId: requestId, shortfallCents: 30000, termsRevision: "price-1" },
  ] });
  const walletBefore = await api("pay-wallet");

  await stop();
  await start();
  expect(await api(path)).toEqual(corrected);
  expect(await api("chief/commands/" + requestId)).toMatchObject({ requestId, operationId: command.operationId });
  const decline = { expectedRevision: corrected.revision, cancellationId: randomUUID() };
  await api(path + "/decline", decline);
  const withdrawn = await api(path);
  expect(withdrawn).toMatchObject({ id, state: "declined", revision: 3, held: true,
    evidence: corrected.evidence });

  await stop();
  await start();
  await api(path, undefined, 404, "fixture=revoked");
  expect(await api(path)).toEqual(withdrawn);
  expect(await api("chief/commands/" + requestId)).toMatchObject({ requestId, operationId: command.operationId });
  expect(await api("pay-wallet")).toEqual(walletBefore);
  expect((await api("pay-wallet")).entries.filter((entry: { kind: string }) => entry.kind === "allocate")).toEqual([]);
  expect((await api("jobs")).jobs).toEqual([]);
});

it("separates beneficiaries, scopes and commitments, rejects stale decline and keeps declined work held", async () => {
  const first = await review();
  const id = recordFundingObservation(first);
  const path = "inbox/funding/" + id;
  const original = await api(path);
  const updated = { ...await review(), termsRevision: "price-2", shortfallCents: 15000 };
  recordFundingObservation(updated);
  recordFundingObservation(updated);
  recordFundingObservation({ ...await review(), beneficiaryId: "other" });
  recordFundingObservation({ ...await review(), businessId: "other" });
  recordFundingObservation({ ...await review(), commitmentId: "other" });
  expect((await api("inbox/funding")).items).toHaveLength(4);
  const latest = await api(path);
  expect(latest).toMatchObject({ id, shortfallCents: 15000, evidence: [{ shortfallCents: 15000 }, { shortfallCents: 30000 }] });
  const decline = (revision: number) => ({ expectedRevision: revision, cancellationId: randomUUID() });
  await api(path + "/decline", decline(original.revision), 409);
  await api(path + "/decline", decline(latest.revision), 404, "other");
  const intent = decline(latest.revision);
  await api(path + "/decline", intent);
  await api(path + "/decline", intent);
  recordFundingObservation({ ...await review(), termsRevision: "price-2", shortfallCents: 15000 });
  expect(await api(path)).toMatchObject({ id, state: "declined", held: true });
  expect((await api("inbox/funding")).items).toHaveLength(3);
  expect((await api("chief/overview")).attention).toHaveLength(3);
  expect((await api("notifications")).items.find((item: { reviewUrl: string }) => item.reviewUrl === original.reviewPath))
    .toMatchObject({ resolved: true, decisionState: "declined" });
  expect((await api("notifications", undefined, 200, "other")).items).toEqual([]);
  expect((await api("pay-wallet")).entries).toEqual([]);
});

it("holds only the affected commitment through seven Perth days and distinguishes verified recovery from recurrence", async () => {
  const wallet = await api("pay-wallet");
  const first = await review();
  const id = recordFundingObservation(first);
  const path = "inbox/funding/" + id;
  const initial = await api(path);
  const independent = { ...obligation, commitmentId: "existing-delivery" };
  // The isolated executor supplies completed, already-authorised work. The
  // Owner sees its actual Job outcomes, never a synthetic progress counter.
  for (let day = 1; day <= 7; day++) {
    now += 86_400_000;
    recordFundingObservation({ ...first, sourceEventId: randomUUID(), observedAt: now });
    withConversationAgent("chief-of-staff", db => {
      const jobs = new JobStore(db);
      for (const work of [obligation, independent]) {
        if (fundingHold(db, work)) continue;
        const jobId = jobs.enqueue("Fulfil " + work.commitmentId);
        jobs.complete(jobs.claim(now, now + 60000, false, jobId)!, "Delivery checked");
      }
    });
  }
  const jobs = (await api("jobs")).jobs;
  expect(jobs).toHaveLength(7);
  expect(jobs.every((job: { state: string; title: string }) => job.state === "succeeded" && job.title.includes("existing-delivery"))).toBe(true);
  expect(await api("pay-wallet")).toEqual(wallet);
  const current = await api(path);
  expect(current).toMatchObject({ id, state: "open", held: true, unresolvedAt: initial.unresolvedAt });
  expect((await api("notifications")).items.filter((item: { kind: string }) => item.kind === "decision")).toHaveLength(1);
  const recovery = { ...obligation, decisionId: id, expectedRevision: current.revision, observedAt: ++now,
    sourceEventId: randomUUID(), outcome: "permitted_alternative" as const };
  withConversationAgent("chief-of-staff", db => db.transaction(() => resolveFunding(db, recovery)).immediate());
  expect(await api(path)).toMatchObject({ state: "resolved", held: false, reason: expect.stringMatching(/alternative/i) });
  expect((await api("inbox/funding")).items).toEqual([]);
  recordFundingObservation(first);
  recordFundingObservation({ ...first, sourceEventId: randomUUID(), observedAt: now - 10 });
  expect((await api("inbox/funding")).items).toEqual([]);
  const recurrence = recordFundingObservation(await review());
  expect(recurrence).not.toBe(id);
  expect((await api("inbox/funding")).items).toMatchObject([{ id: recurrence, state: "open" }]);
  expect((await api(path)).evidence).toHaveLength(8);
  expect((await api("notifications")).items.filter((item: { kind: string }) => item.kind === "decision"))
    .toMatchObject([{ resolved: false }, { resolved: true }]);
  expect(await api("pay-wallet")).toEqual(wallet);
});

it("keeps a single read notice current without approving, dismissing the decision or leaking it to another session", async () => {
  const first = await review();
  const id = recordFundingObservation(first);
  const path = "inbox/funding/" + id;
  const [notice] = (await api("notifications")).items;
  await api("notifications", { id: notice.id, action: "read" });
  await api("notifications", { id: notice.id, action: "dismiss" });
  recordFundingObservation({ ...first, observedAt: ++now, sourceEventId: randomUUID(), shortfallCents: 5000, termsRevision: "new" });
  expect(await api("notifications")).toMatchObject({ unread: 0, items: [{ id: notice.id, read: true, dismissed: true,
    resolved: false, message: expect.stringContaining("A$50") }] });
  expect(await api(path)).toMatchObject({ state: "open", held: true, shortfallCents: 5000 });
  expect((await api("notifications", undefined, 200, "other")).items).toEqual([]);
  expect((await api("inbox/funding", undefined, 200, "other")).items).toEqual([]);
  await api(path, undefined, 404, "other");
  await api("notifications", { id: notice.id, action: "read" }, 404, "other");
  await api("inbox/funding", first, 405);
  expect((await api("pay-wallet")).entries).toEqual([]);
});
