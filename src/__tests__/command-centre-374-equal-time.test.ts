import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import { createConfiguredAgent } from "../local-config.js";
import { updateWallet, walletAllocationFingerprint, walletOverview } from "../dashboard/pay-wallet.js";
import { createDashboardServer } from "../dashboard/server.js";
import { recordFundingObservation, resolveFunding, syncAllocationDecision } from "../conversations/command-decisions.js";
import { withConversationAgent } from "../conversations/conversation-records.js";
import { withFinance } from "../manual-finance.js";

const ownerRef = "owner-374";
let home: string, origin: string, now: number, cookie: string;
let server: ReturnType<typeof createDashboardServer>;
async function start() {
  server = createDashboardServer({ allocationAuthority: {
    read: request => request.headers.cookie === cookie ? { localOwner: true, sessionValid: true, ownerRef,
      sessionRef: "local", authorityRevision: "policy-1", scope: { kind: "portfolio" }, limitCents: 100_000,
      enabled: true, activeExecutor: true, lockdownClear: true, validUntil: now + 60_000 } : undefined,
    withExecutor: run => run(),
  } });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing listener");
  origin = "http://127.0.0.1:" + address.port;
}
async function stop() { await new Promise<void>(done => server.close(() => done())); }
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "chief-374-equal-time-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", undefined);
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_LOCAL", "1");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_DECISIONS", "1");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_ALLOCATIONS", "1");
  now = Date.parse("2026-12-07T08:00:00+08:00");
  vi.spyOn(Date, "now").mockImplementation(() => now);
  cookie = "fixture=" + randomUUID();
  await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Fixture", openRouterKey: "fixture" });
  withFinance(store => store.saveBudget({ seedCents: 20000, reserveCents: 5000, reinvestPercent: 25, minimumReturnPercent: 200 }));
  updateWallet({ kind: "issue", holder: "Alex Chen" });
  await start();
});
afterEach(async () => { await stop(); vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });
async function api(path: string, body?: unknown) {
  const response = await fetch(origin + "/api/" + path, { method: body === undefined ? "GET" : "POST",
    headers: { origin, cookie, "content-type": "application/json" }, ...(body !== undefined && { body: JSON.stringify(body) }), redirect: "error" });
  return { status: response.status, body: await response.json() };
}
function deposit(amount: string) {
  const { version, seedCents } = walletOverview();
  const at = now;
  now += 1_000;
  try {
    const detail = "Disposable " + randomUUID().replace(/[0-9]/g, "x");
    updateWallet({ kind: "deposit", amount, version, seed: seedCents, confirmed: true, settled: true,
      id: randomUUID(), detail });
  } finally { now = at; }
}
async function makeShortfall() {
  deposit("100");
  const proposal = await api("chief/commands", { requestId: randomUUID(), conversationId: null,
    text: "Allocate A$500 from my Owner wallet", scope: { kind: "portfolio" }, modelSelection: null });
  expect(proposal.status).toBe(200);
  const path = "chief/operations/" + proposal.body.operationId;
  const preview = await api(path + "/preview", { expectedRevision: 1 });
  expect(preview.status).toBe(200);
  expect(preview.body).toMatchObject({ state: "shortfall", walletCents: 10_000, shortfallCents: 40_000 });
  const items = (await api("inbox/funding")).body.items as Array<{ id: string }>;
  return { operationId: proposal.body.operationId as string, proposalId: proposal.body.proposalId as string, path,
    decisionId: items[0]?.id };
}
function source(operationId: string, sequence: number) {
  return withConversationAgent("chief-of-staff", db => db.prepare<[string, number], { eventId: string; at: number; payload: string }>(
    "SELECT eventId,at,payload FROM cc_events WHERE operationId=? AND sequence=? AND type='shortfall'").get(operationId, sequence));
}
function reopenDecision(db: Database.Database, decisionId: string, sourceSequence: number | null = 2) {
  db.prepare("UPDATE cc_operations SET state='open' WHERE id=?").run(decisionId);
  db.prepare("DELETE FROM cc_events WHERE operationId=? AND type='resolved'").run(decisionId);
  const row = db.prepare<[string], { canonicalArgs: string }>("SELECT canonicalArgs FROM cc_operations WHERE id=?").get(decisionId)!;
  const args = JSON.parse(row.canonicalArgs);
  if (sourceSequence === null) delete args.sourceSequence;
  else args.sourceSequence = sourceSequence;
  db.prepare("UPDATE cc_operations SET canonicalArgs=? WHERE id=?").run(JSON.stringify(args), decisionId);
}

it("accepts same-operation equal-time corrections from the real preview sequence and replays them after restart", async () => {
  const { operationId, path, decisionId } = await makeShortfall();
  const first = source(operationId, 2);
  expect(first).toBeTruthy();
  expect((await api("inbox/funding/" + decisionId)).body).toMatchObject({ shortfallCents: 40_000, evidenceStatus: "verified", held: true });

  deposit("250");
  const correction = await api(path + "/preview", { expectedRevision: 2 });
  expect(correction.status).toBe(200);
  expect(correction.body).toMatchObject({ state: "shortfall", walletCents: 35_000, shortfallCents: 15_000 });
  const latest = source(operationId, 3);
  expect(latest).toBeTruthy();
  const corrected = await api("inbox/funding/" + decisionId);
  expect(corrected.body).toMatchObject({ id: decisionId, shortfallCents: 15_000, evidenceStatus: "verified", held: true });

  const replay = recordFundingObservation({ ownerRef, businessId: null, beneficiaryId: "chief-of-staff", commitmentId: correction.body.proposalId,
    operationId, sourceEventId: latest!.eventId, sourceSequence: 3, observedAt: latest!.at,
    shortfallCents: 15_000, termsRevision: createHash("sha256").update(JSON.stringify([operationId, 50_000, 35_000])).digest("hex") });
  expect(replay).toBe(decisionId);

  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_DECISIONS", "0");
  deposit("50");
  const unseen = await api(path + "/preview", { expectedRevision: 3 });
  expect(unseen.body.state).toBe("shortfall");
  const unseenSource = source(operationId, 4)!;
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_DECISIONS", "1");
  deposit("500");
  expect((await api(path + "/preview", { expectedRevision: 4 })).body.state).toBe("review");
  expect((await api("inbox/funding/" + decisionId)).body).toMatchObject({ id: decisionId, state: "resolved", held: false });
  const unseenPayload = JSON.parse(unseenSource.payload) as { walletCents: number; shortfallCents: number };
  expect(() => recordFundingObservation({ ownerRef, businessId: null, beneficiaryId: "chief-of-staff", commitmentId: correction.body.proposalId,
    operationId, sourceEventId: unseenSource.eventId, sourceSequence: 4, observedAt: unseenSource.at,
    shortfallCents: unseenPayload.shortfallCents,
    termsRevision: createHash("sha256").update(JSON.stringify([operationId, 50_000, unseenPayload.walletCents])).digest("hex") }))
    .toThrow();
  const historicalReplay = recordFundingObservation({ ownerRef, businessId: null, beneficiaryId: "chief-of-staff", commitmentId: correction.body.proposalId,
    operationId, sourceEventId: first!.eventId, sourceSequence: 2, observedAt: first!.at, shortfallCents: 40_000,
    termsRevision: createHash("sha256").update(JSON.stringify([operationId, 50_000, 10_000])).digest("hex") });
  expect(historicalReplay).toBe(decisionId);
  await stop();
  await start();
  expect(await api("inbox/funding/" + decisionId)).toMatchObject({ body: { id: decisionId, state: "resolved", held: false } });
});

it("marks a real source event incomplete when its authenticated sequence is omitted", async () => {
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_DECISIONS", "0");
  const { operationId, proposalId } = await makeShortfall();
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_DECISIONS", "1");
  const first = source(operationId, 2)!;
  const payload = JSON.parse(first.payload) as { walletCents: number; shortfallCents: number };
  const result = recordFundingObservation({ ownerRef, businessId: null, beneficiaryId: "chief-of-staff", commitmentId: proposalId,
    operationId, sourceEventId: first.eventId, observedAt: first.at, shortfallCents: payload.shortfallCents,
    termsRevision: createHash("sha256").update(JSON.stringify([operationId, 50_000, payload.walletCents])).digest("hex") });
  expect(typeof result).toBe("string");
  const held = await api("inbox/funding/" + result);
  expect(held.body).toMatchObject({ id: result, state: "open", held: true, evidenceStatus: "incomplete" });
});

it("resolves only from the real affordable preview and keeps allocation effects separate", async () => {
  const { operationId, path, decisionId } = await makeShortfall();
  const before = walletOverview();
  deposit("500");
  const preview = await api(path + "/preview", { expectedRevision: 2 });
  expect(preview.status).toBe(200);
  expect(preview.body).toMatchObject({ state: "review", canConfirm: true, amountCents: 50_000 });
  expect((await api("inbox/funding/" + decisionId)).body).toMatchObject({ state: "resolved", held: false, evidenceStatus: "verified" });
  expect(walletOverview().balance).toBe(before.balance + 50_000);
  expect((await api("jobs")).body.jobs).toEqual([]);
});

it("keeps the commitment held when the saved preview evidence is tampered before reconciliation", async () => {
  const { operationId, path, decisionId } = await makeShortfall();
  deposit("500");
  const preview = await api(path + "/preview", { expectedRevision: 2 });
  expect(preview.body.state).toBe("review");
  withConversationAgent("chief-of-staff", db => db.transaction(() => {
    reopenDecision(db, decisionId);
    db.prepare("UPDATE cc_events SET payload='{}' WHERE operationId=? AND type='review' AND sequence=(SELECT revision FROM cc_operations WHERE id=?)")
      .run(operationId, operationId);
    syncAllocationDecision(db, operationId);
  }).immediate());
  const detail = await api("inbox/funding/" + decisionId);
  expect(detail.body).toMatchObject({ id: decisionId, state: "open", held: true, evidenceStatus: "ambiguous",
    reason: expect.stringContaining("does not prove an affordable current preview") });
  expect((await api("jobs")).body.jobs).toEqual([]);
});

it.each(["actor", "event revision", "turn scope"])("keeps the gap held when the sync seam has invalid %s provenance", async corruption => {
  const { operationId, path, decisionId } = await makeShortfall();
  deposit("500");
  const preview = await api(path + "/preview", { expectedRevision: 2 });
  expect(preview.body.state).toBe("review");
  withConversationAgent("chief-of-staff", db => db.transaction(() => {
    reopenDecision(db, decisionId);
    if (corruption === "actor") {
      db.prepare("UPDATE cc_events SET actorRef='untrusted-source' WHERE operationId=? AND type='review' AND sequence=(SELECT revision FROM cc_operations WHERE id=?)")
        .run(operationId, operationId);
    } else if (corruption === "event revision") {
      db.prepare("UPDATE cc_events SET revision=revision+1 WHERE operationId=? AND type='review' AND sequence=(SELECT revision FROM cc_operations WHERE id=?)")
        .run(operationId, operationId);
    } else {
      const turn = db.prepare<[string], { id: string; request: string }>(
        "SELECT t.id,t.request FROM cc_operations o JOIN cc_turns t ON t.id=o.turnId WHERE o.id=?").get(operationId)!;
      const request = JSON.parse(turn.request);
      request.scope = { kind: "business", businessId: "other-business" };
      db.prepare("UPDATE cc_turns SET request=? WHERE id=?").run(JSON.stringify(request), turn.id);
    }
    syncAllocationDecision(db, operationId);
  }).immediate());
  const detail = await api("inbox/funding/" + decisionId);
  expect(detail.body).toMatchObject({ id: decisionId, state: "open", held: true, evidenceStatus: "ambiguous" });
  expect(detail.body.reason).toBeTruthy();
});

it.each(["scope shape", "preview identifier", "budget integer", "recipient identifier"])(
  "rejects a self-consistently fingerprinted preview with invalid %s", async corruption => {
    const { operationId, path, decisionId } = await makeShortfall();
    deposit("500");
    const preview = await api(path + "/preview", { expectedRevision: 2 });
    expect(preview.body.state).toBe("review");
    withConversationAgent("chief-of-staff", db => db.transaction(() => {
      reopenDecision(db, decisionId);
      const row = db.prepare<[string], { payload: string }>(
        "SELECT payload FROM cc_events WHERE operationId=? AND type='review' AND sequence=(SELECT revision FROM cc_operations WHERE id=?)")
        .get(operationId, operationId)!;
      const saved = JSON.parse(row.payload);
      if (corruption === "scope shape") saved.scope.extra = "unexpected";
      else if (corruption === "preview identifier") saved.previewId = "not-an-opaque-preview-id";
      else if (corruption === "budget integer") {
        saved.seedCents = Number.MAX_SAFE_INTEGER + 1;
        saved.before.budgetCents = saved.seedCents;
        saved.after.budgetCents = saved.seedCents + saved.amountCents;
      } else saved.recipientName = "";
      saved.reviewedTermsFingerprint = walletAllocationFingerprint(saved);
      db.prepare("UPDATE cc_events SET payload=? WHERE operationId=? AND type='review' AND sequence=(SELECT revision FROM cc_operations WHERE id=?)")
        .run(JSON.stringify(saved), operationId, operationId);
      syncAllocationDecision(db, operationId);
    }).immediate());
    const detail = await api("inbox/funding/" + decisionId);
    expect(detail.body).toMatchObject({ id: decisionId, state: "open", held: true, evidenceStatus: "ambiguous" });
    expect(detail.body.reason).toBeTruthy();
  });

it.each(["expiry", "wallet changed"])("does not reconcile a %s preview for a first-time recovery", async staleReason => {
  const { operationId, path, decisionId } = await makeShortfall();
  deposit("500");
  const preview = await api(path + "/preview", { expectedRevision: 2 });
  expect(preview.body.state).toBe("review");
  withConversationAgent("chief-of-staff", db => db.transaction(() => {
    reopenDecision(db, decisionId);
  }).immediate());
  if (staleReason === "expiry") now = preview.body.expiresAt;
  else deposit("50");
  withConversationAgent("chief-of-staff", db => db.transaction(() => syncAllocationDecision(db, operationId)).immediate());
  const detail = await api("inbox/funding/" + decisionId);
  expect(detail.body).toMatchObject({ id: decisionId, state: "open", held: true, evidenceStatus: "ambiguous" });
  expect(detail.body.reason).toBeTruthy();
});

it("keeps a legacy equal-time preview held when the original observation has no source sequence", async () => {
  const { operationId, path, decisionId } = await makeShortfall();
  deposit("500");
  const preview = await api(path + "/preview", { expectedRevision: 2 });
  expect(preview.body.state).toBe("review");
  withConversationAgent("chief-of-staff", db => db.transaction(() => {
    reopenDecision(db, decisionId, null);
    syncAllocationDecision(db, operationId);
  }).immediate());
  const detail = await api("inbox/funding/" + decisionId);
  expect(detail.body).toMatchObject({ id: decisionId, state: "open", held: true, evidenceStatus: "ambiguous" });
  expect(detail.body.reason).toBeTruthy();
});

it("reconciles an actual completed Pay receipt with the exact newer source sequence", async () => {
  const { operationId, path, decisionId, proposalId } = await makeShortfall();
  deposit("500");
  const preview = await api(path + "/preview", { expectedRevision: 2 });
  expect(preview.body.state).toBe("review");
  withConversationAgent("chief-of-staff", db => db.transaction(() => reopenDecision(db, decisionId)).immediate());
  const approvalId = randomUUID();
  const completed = await api(path + "/confirm", { expectedRevision: preview.body.revision, previewId: preview.body.previewId, approvalId });
  expect(completed.body).toMatchObject({ state: "completed", receipt: { id: operationId, amount: 50_000 } });
  const sourceEvent = withConversationAgent("chief-of-staff", db => db.prepare<[string], { eventId: string; sequence: number; at: number; revision: number; actorRef: string; payload: string }>(
    "SELECT eventId,sequence,at,revision,actorRef,payload FROM cc_events WHERE operationId=? AND type='completed'").get(operationId)!);
  expect(sourceEvent.actorRef).toBe("chief-of-staff");
  expect(sourceEvent.revision).toBe(sourceEvent.sequence);
  expect(JSON.parse(sourceEvent.payload).receiptRef).toBe(operationId);
  const wrongSequence = withConversationAgent("chief-of-staff", db => db.transaction(() => resolveFunding(db, {
    ownerRef, businessId: null, beneficiaryId: "chief-of-staff", commitmentId: proposalId,
    decisionId, expectedRevision: 2, observedAt: sourceEvent.at, sourceEventId: sourceEvent.eventId,
    sourceOperationId: operationId, sourceSequence: sourceEvent.sequence - 1, outcome: "funds_available",
  })).immediate());
  expect(wrongSequence).toBe(false);
  expect((await api("inbox/funding/" + decisionId)).body).toMatchObject({ state: "open", held: true });
  const recovered = withConversationAgent("chief-of-staff", db => db.transaction(() => resolveFunding(db, {
    ownerRef, businessId: null, beneficiaryId: "chief-of-staff", commitmentId: proposalId,
    decisionId, expectedRevision: 2, observedAt: sourceEvent.at, sourceEventId: sourceEvent.eventId,
    sourceOperationId: operationId, sourceSequence: sourceEvent.sequence, outcome: "funds_available",
  })).immediate());
  expect(recovered).toBe(true);
  expect((await api("inbox/funding/" + decisionId)).body).toMatchObject({ state: "resolved", held: false, evidenceStatus: "verified" });
});
