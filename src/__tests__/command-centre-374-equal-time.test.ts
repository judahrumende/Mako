import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { withFinance } from "../manual-finance.js";
import { createDashboardServer } from "../dashboard/server.js";
import { withConversationAgent } from "../conversations/conversation-records.js";
import { recordFundingObservation, resolveFunding } from "../conversations/command-decisions.js";

const ownerRef = "owner-374";
const obligation = { ownerRef, businessId: null, beneficiaryId: "chief-of-staff", commitmentId: "order-374" };
let home: string, origin: string, now: number;
let server: ReturnType<typeof createDashboardServer>;
async function start() {
  server = createDashboardServer({ allocationAuthority: { read: request => request.headers.cookie === "fixture=owner"
    ? { localOwner: true, sessionValid: true, ownerRef, sessionRef: "local", authorityRevision: "policy-1",
      scope: { kind: "portfolio" }, limitCents: 0, enabled: false, activeExecutor: false, lockdownClear: true, validUntil: now + 60_000 }
    : undefined } });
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
  now = Date.parse("2026-12-07T08:00:00+08:00");
  vi.spyOn(Date, "now").mockImplementation(() => now);
  await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Fixture", openRouterKey: "fixture" });
  withFinance(store => store.saveBudget({ seedCents: 20000, reserveCents: 5000, reinvestPercent: 25, minimumReturnPercent: 200 }));
  await start();
});
afterEach(async () => { await stop(); vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });
async function api(path: string) {
  const response = await fetch(origin + "/api/" + path, { headers: { origin, cookie: "fixture=owner" }, redirect: "error" });
  return { status: response.status, body: await response.json() };
}
async function sourceOperation() {
  const conversationId = randomUUID();
  const created = await fetch(origin + "/api/chief/conversations", { method: "POST", headers: { origin, cookie: "fixture=owner", "content-type": "application/json" }, body: JSON.stringify({ id: conversationId }) });
  expect(created.status).toBe(200);
  const response = await fetch(origin + "/api/chief/commands", { method: "POST", headers: { origin, cookie: "fixture=owner", "content-type": "application/json" }, body: JSON.stringify({ requestId: randomUUID(), conversationId, text: "What are my operating funds?", scope: { kind: "portfolio" }, modelSelection: null }) });
  expect(response.status).toBe(200);
  const operationId = (await response.json()).operationId as string;
  withConversationAgent("chief-of-staff", db => db.prepare(`UPDATE cc_operations SET type='wallet_allocation',canonicalArgs=?,proposalId=? WHERE id=?`)
    .run(JSON.stringify({ ownerRef, amountCents: 30000 }), obligation.commitmentId, operationId));
  return operationId;
}
function durableSource(operationId: string, sequence: number, type: "shortfall" | "review" | "completed" = "shortfall", at = now, shortfallCents = 30000) {
  const eventId = randomUUID();
  withConversationAgent("chief-of-staff", db => db.transaction(() => {
    db.prepare(`INSERT INTO cc_events(eventId,operationId,sequence,type,actorRef,at,revision,payload)
      VALUES (?,?,?,?,?,?,?,?)`).run(eventId, operationId, sequence, type, ownerRef, at, sequence,
        JSON.stringify(type === "shortfall" ? { walletCents: 30000 - shortfallCents, shortfallCents } : {}));
    db.prepare("UPDATE cc_operations SET state=?,revision=?,updatedAt=? WHERE id=? AND revision<?")
      .run(type, sequence, at, operationId, sequence);
  }).immediate());
  return { sourceEventId: eventId, sourceSequence: sequence };
}
function observe(operationId: string, shortfallCents: number, sourceEventId: string, sourceSequence?: number) {
  const walletCents = 30000 - shortfallCents;
  const termsRevision = createHash("sha256").update(JSON.stringify([operationId, 30000, walletCents])).digest("hex");
  return recordFundingObservation({ ...obligation, operationId, sourceEventId, ...(sourceSequence !== undefined && { sourceSequence }),
    observedAt: now, shortfallCents, termsRevision });
}

it("orders equal-time corrections across source operations and ignores exact replay after restart", async () => {
  const firstOperation = await sourceOperation();
  const firstSource = durableSource(firstOperation, 2);
  const id = observe(firstOperation, 30000, firstSource.sourceEventId, firstSource.sourceSequence);
  const correctionOperation = await sourceOperation();
  const correctionSource = durableSource(correctionOperation, 2, "shortfall", now, 15000);
  expect(observe(correctionOperation, 15000, correctionSource.sourceEventId, correctionSource.sourceSequence)).toBe(id);
  const corrected = await api("inbox/funding/" + id);
  expect(corrected.body).toMatchObject({ id, shortfallCents: 15000, revision: 2, evidenceStatus: "verified" });
  durableSource(firstOperation, 3, "review");
  expect(observe(firstOperation, 30000, firstSource.sourceEventId, firstSource.sourceSequence)).toBe(id);
  await stop();
  await start();
  expect(await api("inbox/funding/" + id)).toEqual(corrected);
});

it("keeps a conflicting equal-time observation held when its source revision is missing", async () => {
  const operationId = await sourceOperation();
  const id = observe(operationId, 30000, randomUUID());
  observe(operationId, 15000, randomUUID());
  const detail = await api("inbox/funding/" + id);
  expect(detail.body).toMatchObject({ id, shortfallCents: 30000, revision: 2, state: "open", held: true,
    evidenceStatus: "ambiguous", reason: expect.stringContaining("no comparable durable source revision") });
});

it("resolves equal-time recovery only with newer durable source order and replays after restart", async () => {
  const operationId = await sourceOperation();
  const source = durableSource(operationId, 2);
  const id = observe(operationId, 30000, source.sourceEventId, source.sourceSequence);
  const recovery = durableSource(operationId, 3, "review");
  const event = { ...obligation, decisionId: id, expectedRevision: 1, observedAt: now, outcome: "funds_available" as const,
    sourceEventId: recovery.sourceEventId, sourceOperationId: operationId, sourceSequence: recovery.sourceSequence };
  const resolve = () => withConversationAgent("chief-of-staff", db => db.transaction(() => resolveFunding(db, event)).immediate());
  expect(resolve()).toBe(true);
  expect(await api("inbox/funding/" + id)).toMatchObject({ body: { state: "resolved", held: false, evidenceStatus: "verified" } });
  durableSource(operationId, 4, "completed");
  await stop();
  await start();
  expect(resolve()).toBe(true);
  expect(await api("inbox/funding/" + id)).toMatchObject({ body: { state: "resolved", held: false } });
});

it("keeps equal-time recovery held and reports incomplete ordering without a source sequence", async () => {
  const operationId = await sourceOperation();
  const source = durableSource(operationId, 2);
  const id = observe(operationId, 30000, source.sourceEventId, source.sourceSequence);
  const recovery = durableSource(operationId, 3, "review");
  const recovered = withConversationAgent("chief-of-staff", db => db.transaction(() => resolveFunding(db, {
    ...obligation, decisionId: id, expectedRevision: 1, observedAt: now, sourceEventId: recovery.sourceEventId,
    sourceOperationId: operationId, outcome: "funds_available",
  })).immediate());
  expect(recovered).toBe(false);
  expect(await api("inbox/funding/" + id)).toMatchObject({ body: { state: "open", held: true, evidenceStatus: "ambiguous",
    reason: expect.stringContaining("valid durable source revision") } });
});
