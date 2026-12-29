import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { updateWallet, walletOverview } from "../dashboard/pay-wallet.js";
import { createDashboardServer } from "../dashboard/server.js";
import { recordFundingObservation, syncAllocationDecision } from "../conversations/command-decisions.js";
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
  await stop();
  await start();
  expect(await api("inbox/funding/" + decisionId)).toEqual(corrected);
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
    db.prepare("UPDATE cc_operations SET state='open' WHERE id=?").run(decisionId);
    db.prepare("UPDATE cc_events SET payload='{}' WHERE operationId=? AND type='review' AND sequence=(SELECT revision FROM cc_operations WHERE id=?)")
      .run(operationId, operationId);
    syncAllocationDecision(db, operationId);
  }).immediate());
  const detail = await api("inbox/funding/" + decisionId);
  expect(detail.body).toMatchObject({ id: decisionId, state: "open", held: true, evidenceStatus: "ambiguous",
    reason: expect.stringContaining("does not prove an affordable current preview") });
  expect((await api("jobs")).body.jobs).toEqual([]);
});
