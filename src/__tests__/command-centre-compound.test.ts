import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { recordFundingObservation, resolveFunding } from "../conversations/command-decisions.js";
import { withConversationAgent } from "../conversations/conversation-records.js";
import { withWorkerLock } from "../dispatch-lock.js";
import { seedDeclines, now, mixed } from "./fixtures/command-compound.js";
import { createConfiguredAgent } from "../local-config.js";
import { createDashboardServer } from "../dashboard/server.js";
import { withFinance } from "../manual-finance.js";

let directory: string, home: string, origin: string, server: ReturnType<typeof createDashboardServer>;
const scope = { kind: "portfolio" } as const;
let permitted: boolean, walletAccess: boolean, readable: boolean;
let businesses: string[];
const ownerRef = randomUUID();
const command = (text: string, conversationId: string | null = null) =>
  ({ requestId: randomUUID(), conversationId, scope, text, modelSelection: null });
const external = vi.fn(() => { throw Error("Unexpected external request"); });

async function open() {
  const reviewAuthority = {
    owner: () => ownerRef,
    canRead: (owner: string, business: string) => readable && owner === ownerRef && businesses.includes(business),
    allows: (owner: string, business: string) => permitted && owner === ownerRef && businesses.includes(business),
  };
  server = createDashboardServer({
    reviewAuthority,
    allocationAuthority: { read: () => ({
      ownerRef, localOwner: true, sessionValid: walletAccess, sessionRef: "fixture", authorityRevision: "v1",
      enabled: true, activeExecutor: true, lockdownClear: true, scope, limitCents: 100_000, validUntil: now + 86_400_000,
    }), withExecutor: run => run() },
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Dashboard unavailable");
  origin = "http://127.0.0.1:" + address.port;
}
async function close() {
  await new Promise<void>(resolve => server.close(() => resolve()));
}
async function api(path: string, body?: unknown, status = 200) {
  const response = await fetch(origin + "/api/" + path, body === undefined ? {} : {
    method: "POST", headers: { origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const result = await response.json();
  expect(response.status, JSON.stringify(result)).toBe(status);
  return result;
}
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "chief-compound-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", undefined);
  for (const name of ["LOCAL", "COMPOUND", "FINANCE"]) vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_" + name, "1");
  const original = fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    new URL(input instanceof Request ? input.url : String(input)).origin === origin
      ? original(input, { ...init, redirect: "error" }) : external());
  businesses = [];
  permitted = readable = walletAccess = true;
  vi.spyOn(Date, "now").mockReturnValue(now);
  directory = await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Fixture", openRouterKey: "fixture" });
  withFinance(store => store.saveBudget({ seedCents: 20000, reserveCents: 5000, reinvestPercent: 25, minimumReturnPercent: 200 }));
  await open();
});
afterEach(async () => {
  if (server?.listening) await close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
  expect(external).not.toHaveBeenCalled();
});

it("recovers ordered earnings and a separate funding clarification after a lost acknowledgement", async () => {
  const input = command("Check earnings and allocate A$500");
  const pay = await api("pay-wallet");
  const first = await api("chief/commands", input);
  expect(first).toMatchObject({ kind: "compound", jobId: null, children: [
    { ordinal: 0, operationType: "finance", state: "completed", output: expect.stringContaining("Reconciled net profit") },
    { ordinal: 1, state: "clarify", output: expect.stringContaining("A$500") },
  ] });
  expect(new Set(first.children.map((c: { operationId: string }) => c.operationId)).size).toBe(2);
  await close();
  await open();
  expect(await api("chief/commands/" + input.requestId)).toEqual(first);
  expect(await api("chief/commands", input)).toEqual(first);
  await api("chief/commands", { ...input, text: "Check earnings and allocate A$501" }, 409);
  expect((await api("chief/conversations/" + first.conversationId)).messages).toMatchObject([{ command: first }]);
  expect(await api("jobs")).toMatchObject({ jobs: [] });
  expect(await api("pay-wallet")).toEqual(pay);
});

it("keeps an unbound cancellation local and refuses ordinal guesses or model suggestions", async () => {
  const prior = await api("chief/commands", command("What are my operating funds?"));
  const cancel = command("Cancel that", prior.conversationId);
  const reply = await api("chief/commands", cancel);
  expect(reply).toMatchObject({ kind: "clarification", choices: [], jobId: null });
  await api("chief/commands", command("The second one", prior.conversationId), 422);
  await api("chief/commands", { ...command("Both", prior.conversationId), choices: ["guessed"] }, 400);
  await api("chief/commands", { ...command("The second one", prior.conversationId), referenceId: prior.requestId }, 422);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", origin + "/unexpected");
  for (const text of ["Cancel that", "The second one", "Both", "Check earnings and allocate A$500"]) {
    await api("chief/conversations/messages", { id: randomUUID(), text }, 400);
  }
  expect((await api("chief/conversations/" + prior.conversationId)).messages).toHaveLength(2);
  expect(await api("jobs")).toMatchObject({ jobs: [] });
});

function reviews() {
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
  for (const name of ["REVIEWS", "PORTFOLIO", "ALLOCATIONS"]) vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_" + name, "1");
  businesses = seedDeclines(directory);
}

it("admits two eligible Jobs once and retains an independently reviewable funding request in recorded order", async () => {
  reviews();
  const input = command(mixed);
  await withWorkerLock(directory, async () => {
    const [first, replay] = await Promise.all([api("chief/commands", input), api("chief/commands", input)]);
    expect(first.children).toMatchObject([
      { ordinal: 0, operationType: "finance", state: "completed" },
      { ordinal: 1, operationType: "business_review", label: "Beacon", state: "waiting" },
      { ordinal: 2, operationType: "business_review", label: "Harbour", state: "waiting" },
      { ordinal: 3, operationType: "wallet_allocation", amountCents: 50_000, state: "needs_approval" },
    ]);
    expect(replay.children).toEqual(first.children);
    expect(JSON.stringify(first)).not.toContain(ownerRef);
    const [, a, b, funding] = first.children;
    expect((await api("jobs")).jobs.map((j: { id: string }) => j.id).sort()).toEqual([a.jobId, b.jobId].sort());
    expect(await api("chief/operations/" + funding.operationId)).toMatchObject({ state: "needs_approval", amountCents: 50_000 });
    expect(await api("pay-wallet")).toMatchObject({ seedCents: 20_000, balance: 80_000 });
    await close();
    await open();
    expect((await api("chief/conversations/" + first.conversationId)).messages).toMatchObject([{ command: { children: first.children } }]);
    expect((await api("chief/commands", input)).children).toEqual(first.children);
    expect((await api("jobs")).jobs).toHaveLength(2);
    return true;
  }).then(result => expect(result).toBe(true));
});

it("uses the recorded choice order and rechecks scope, permission and target before stopping a Job", async () => {
  reviews();
  await withWorkerLock(directory, async () => {
    const work = await api("chief/commands", command(mixed));
    const [, a, b, funding] = work.children;
    const all = await api("chief/commands", command("Cancel that", work.conversationId));
    expect(all.choices.map((choice: { operationId: string }) => choice.operationId)).toEqual([
      a.operationId, b.operationId, funding.operationId,
    ]);
    await api("chief/commands", command("Cancel the third job", work.conversationId), 422);
    expect(await api("chief/operations/" + funding.operationId)).toMatchObject({ state: "needs_approval" });
    const ask = await api("chief/commands", command("Cancel those jobs", work.conversationId));
    expect(ask).toMatchObject({ kind: "clarification", choices: [
      { label: "Beacon", operationId: a.operationId }, { label: "Harbour", operationId: b.operationId },
    ] });
    const states = async () => (await api("chief/commands/" + work.requestId)).children.map((c: { state: string }) => c.state);
    expect(await states()).toEqual(["completed", "waiting", "waiting", "needs_approval"]);
    const response = { ...command("The second one", work.conversationId), referenceId: ask.requestId };
    const other = await api("chief/conversations", { id: randomUUID(), title: "Another topic" });
    await api("chief/commands", { ...response, conversationId: other.id }, 422);
    permitted = false;
    const recovered = await api("chief/commands", response);
    expect(recovered.targets).toMatchObject([{ operationId: b.operationId, state: "stopped" }]);
    permitted = true;
    await api("chief/commands", command("What are my operating funds?", work.conversationId));
    await api("chief/commands", command("The second one", work.conversationId), 422);
    await api("chief/operations/" + a.operationId + "/stop", { conversationId: work.conversationId, cancellationId: randomUUID() });
    await api("chief/commands", { ...response, text: "Both" }, 409);
    expect(await states()).toEqual(["completed", "stopped", "stopped", "needs_approval"]);
    await close();
    await open();
    const stopped = await api("chief/commands", response);
    expect(stopped).toMatchObject({ targets: [{ operationId: b.operationId, jobId: b.jobId, state: "stopped" }] });
    expect(await api("chief/commands", response)).toEqual(stopped);
    await api("chief/commands", { ...response, referenceId: work.requestId }, 409);
    expect(await states()).toEqual(["completed", "stopped", "stopped", "needs_approval"]);
    expect(await api("chief/operations/" + funding.operationId)).toMatchObject({ state: "needs_approval" });
    expect((await api("chief/commands/" + ask.requestId)).choices).toEqual(ask.choices);
    return true;
  }).then(result => expect(result).toBe(true));
});

it("holds only dependent reviews through expiry and decline and never retargets them to a later proposal", async () => {
  reviews();
  await withWorkerLock(directory, async () => {
    const input = command(mixed + " and investigate two declines only after approval");
    const work = await api("chief/commands", input);
    const funding = work.children[3];
    const pending = work.children.slice(4);
    expect(pending).toHaveLength(2);
    for (const child of pending) {
      expect(child).toMatchObject({ state: "waiting_approval", dependsOn: [funding.operationId] });
      expect(child.jobId).toBeUndefined();
    }
    const endpoint = "chief/operations/" + funding.operationId;
    const review = await api(endpoint + "/preview", { expectedRevision: 1 });
    vi.mocked(Date.now).mockReturnValue(review.expiresAt);
    await api(endpoint + "/confirm", { expectedRevision: review.revision, previewId: review.previewId, approvalId: randomUUID() }, 410);
    expect((await api("jobs")).jobs).toHaveLength(2);
    await api(endpoint + "/cancel", { expectedRevision: review.revision, cancellationId: randomUUID() });
    await close();
    await open();
    const reopened = await api("chief/commands", input);
    expect(reopened.children.slice(4)).toMatchObject(pending.map((child: { operationId: string }) =>
      ({ operationId: child.operationId, state: "blocked", dependsOn: [funding.operationId] })));
    const other = await api("chief/commands", command("Allocate A$100 from my Owner wallet", work.conversationId));
    await confirm(other.operationId);
    expect((await api("jobs")).jobs).toHaveLength(2);
    expect((await api("chief/commands/" + input.requestId)).children.slice(4)).toEqual(reopened.children.slice(4));
    return true;
  }).then(result => expect(result).toBe(true));
}, 20000);

async function confirm(operationId: string) {
  const endpoint = "chief/operations/" + operationId;
  const review = await api(endpoint + "/preview", { expectedRevision: 1 });
  const approval = { expectedRevision: review.revision, previewId: review.previewId, approvalId: randomUUID() };
  expect(await api(endpoint + "/confirm", approval)).toMatchObject({ state: "completed" });
  return { endpoint, approval };
}

it("starts dependent Jobs once from the exact confirmed Pay receipt and rechecks current permissions", async () => {
  reviews();
  await withWorkerLock(directory, async () => {
    const proposal = await api("chief/commands", command("Allocate A$500 from my Owner wallet"));
    const input = command("Investigate two declines only after approval", proposal.conversationId);
    const waiting = await api("chief/commands", input);
    expect(waiting.children).toMatchObject([{ dependsOn: [proposal.operationId] }, { dependsOn: [proposal.operationId] }]);
    expect((await api("jobs")).jobs).toHaveLength(0);
    const { endpoint, approval } = await confirm(proposal.operationId);
    const work = await api("chief/commands/" + input.requestId);
    expect(work.children).toMatchObject(waiting.children.map((child: { operationId: string }) =>
      ({ operationId: child.operationId, state: "waiting", jobId: expect.any(String) })));
    await close();
    await open();
    await api(endpoint + "/confirm", approval);
    expect((await api("chief/commands", input)).children).toEqual(work.children);
    expect((await api("jobs")).jobs).toHaveLength(2);
    expect(await api("pay-wallet")).toMatchObject({ seedCents: 70_000, balance: 30_000 });
    const held = await api("chief/commands", command("Allocate A$100 from my Owner wallet and investigate two declines only after approval", work.conversationId));
    permitted = false;
    await confirm(held.children[0].operationId);
    expect((await api("jobs")).jobs).toHaveLength(2);
    return true;
  }).then(result => expect(result).toBe(true));
}, 20000);

it("resolves a frozen comparison ordinal to a funding question, never to an approval or a Job", async () => {
  for (const name of ["SIMULATIONS", "COMPARISONS"]) vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_" + name, "1");
  const initial = await api("chief/commands", command("What if I gave you A$500 more?"));
  const chat = initial.conversationId;
  const list = await api("chief/commands", command("Compare A$250, A$750 and A$500", chat));
  const ordinal = await api("chief/commands", command("The second one", chat));
  expect(ordinal).toMatchObject({ kind: "clarification", parentRequestId: list.requestId,
    amountCents: 75_000, jobId: null, approvalId: null });
  await api("chief/commands", { ...command("Cancel the second one", chat), referenceId: list.requestId }, 422);
  await api("chief/commands", { ...command("Yes, do it", chat), referenceId: list.requestId }, 422);
  const answer = await api("chief/commands", { ...command("Yes, do it", chat), referenceId: initial.requestId });
  expect(answer).toMatchObject({ kind: "clarification", parentRequestId: initial.requestId, amountCents: 50_000 });
  expect(answer.output).toContain("Owner wallet");
  expect((await api("chief/commands/" + list.requestId)).alternatives).toEqual(list.alternatives);
  expect(await api("pay-wallet")).toMatchObject({ seedCents: 20_000, entries: [] });
  expect((await api("jobs")).jobs).toHaveLength(0);
});

it("clarifies Cancel that and stops Both only for the two named choices", async () => {
  reviews();
  await withWorkerLock(directory, async () => {
    const work = await api("chief/commands", command("Investigate two declines"));
    const choice = await api("chief/commands", command("Cancel that", work.conversationId));
    expect(choice.choices).toMatchObject([{ label: "Beacon" }, { label: "Harbour" }]);
    const receipt = await api("chief/commands", command("Both", work.conversationId));
    expect(receipt.targets).toMatchObject(work.children.map((child: { operationId: string }) =>
      ({ operationId: child.operationId, state: "stopped" })));
    expect((await api("jobs")).jobs).toHaveLength(2);
    return true;
  }).then(result => expect(result).toBe(true));
}, 20000);

it("checks review and wallet authority independently on saved results, linked choices and history", async () => {
  reviews();
  await withWorkerLock(directory, async () => {
    const input = command(mixed);
    const work = await api("chief/commands", input);
    const ask = await api("chief/commands", command("Cancel that", work.conversationId));
    for (const [allowReview, allowWallet] of [[false, true], [true, false]]) {
      readable = allowReview;
      walletAccess = allowWallet;
      const receipt = await api("chief/commands/" + work.requestId);
      expect(receipt).toEqual({ status: "absent" });
      for (const denied of [
        await api("chief/commands", input, 403),
        await api("chief/commands/" + ask.requestId, undefined, 403),
        await api("chief/conversations/" + work.conversationId, undefined, 403),
      ]) expect(JSON.stringify(denied)).not.toMatch(/Beacon|Harbour|amountCents|children|choices|allocate/i);
    }
    readable = walletAccess = true;
    permitted = false;
    expect((await api("chief/commands", input)).children).toEqual(work.children);
    expect((await api("jobs")).jobs).toHaveLength(2);
    return true;
  }).then(result => expect(result).toBe(true));
}, 20000);

it("keeps dependent work held when a Pay receipt has no linked funding recovery event", async () => {
  reviews();
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_DECISIONS", "1");
  await withWorkerLock(directory, async () => {
    const work = await api("chief/commands", command(mixed + " and investigate two declines only after approval"));
    const funding = work.children[3];
    const endpoint = "chief/operations/" + funding.operationId;
    const review = await api(endpoint + "/preview", { expectedRevision: 1 });
    const obligation = { ownerRef, businessId: null, beneficiaryId: "chief-of-staff", commitmentId: funding.proposalId };
    const decisionId = recordFundingObservation({ ...obligation, operationId: funding.operationId, sourceEventId: randomUUID(),
      observedAt: now, shortfallCents: 100, termsRevision: "verified-fixture" });
    const approval = { expectedRevision: review.revision, previewId: review.previewId, approvalId: randomUUID() };
    expect(await api(endpoint + "/confirm", approval)).toMatchObject({ state: "completed" });
    expect((await api("jobs")).jobs).toHaveLength(2);
    expect((await api("chief/commands/" + work.requestId)).children.slice(4)).toMatchObject([
      { state: "waiting_approval" }, { state: "waiting_approval" },
    ]);
    const receiptEvent = withConversationAgent("chief-of-staff", db => db.prepare<[string], { eventId: string; at: number }>(`
      SELECT eventId,at FROM cc_events WHERE operationId=? AND type='completed' ORDER BY sequence DESC LIMIT 1`)
      .get(funding.operationId));
    expect(receiptEvent).toBeDefined();
    vi.mocked(Date.now).mockReturnValue(receiptEvent!.at + 1);
    expect(withConversationAgent("chief-of-staff", db => db.transaction(() => resolveFunding(db, {
      ...obligation, decisionId, expectedRevision: 1, observedAt: receiptEvent!.at, sourceEventId: receiptEvent!.eventId,
      sourceOperationId: funding.operationId, outcome: "funds_available",
    })).immediate())).toBe(false);
    expect((await api("chief/commands/" + work.requestId)).children.slice(4)).toMatchObject([
      { state: "waiting_approval" }, { state: "waiting_approval" },
    ]);
    await api(endpoint + "/confirm", approval);
    expect((await api("jobs")).jobs).toHaveLength(2);
    return true;
  }).then(result => expect(result).toBe(true));
}, 20000);

it("keeps dependent Jobs unstarted after an interrupted Pay write, restart and approval replay", async () => {
  reviews();
  await withWorkerLock(directory, async () => {
    const input = command("Allocate A$500 from my Owner wallet and investigate two declines only after approval");
    const work = await api("chief/commands", input);
    const endpoint = "chief/operations/" + work.children[0].operationId;
    const review = await api(endpoint + "/preview", { expectedRevision: 1 });
    const approval = { expectedRevision: review.revision, previewId: review.previewId, approvalId: randomUUID() };
    const competing = new Database(join(home, "manual-finance.db"));
    try {
      competing.exec("BEGIN IMMEDIATE");
      expect(await api(endpoint + "/confirm", approval)).toMatchObject({ state: "unconfirmed", canConfirm: false });
    } finally { competing.close(); }
    await close();
    await open();
    expect((await api(endpoint + "/confirm", approval)).state).toBe("unconfirmed");
    const recovered = await api("chief/commands", input);
    expect(recovered.children).toMatchObject([{ state: "unconfirmed" }, { state: "blocked" }, { state: "blocked" }]);
    expect((await api("chief/conversations/" + work.conversationId)).messages[0].command.children).toEqual(recovered.children);
    expect((await api("jobs")).jobs).toHaveLength(0);
    expect(await api("pay-wallet")).toMatchObject({ seedCents: 20_000, balance: 80_000 });
    return true;
  }).then(result => expect(result).toBe(true));
}, 30000);
