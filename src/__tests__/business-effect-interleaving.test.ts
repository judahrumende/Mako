import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { withFinanceDatabase } from "../manual-finance.js";
import { growthAccounting } from "../growth-accounting.js";
import { createGrowthPilotStore } from "../growth-pilots.js";
import { commercialChecks, decideOperation, operationStore } from "../commerce/commercial-mandate.js";
import { pauseFleet } from "../state/fleet-state.js";
import {
  type BusinessEffectBinding, beginBusinessEffect, businessWorkClaims, completeBusinessWork, confirmBusinessEffect,
  dispatchBusinessWork, offerBusinessWork, reconcileBoundBusinessEffect, reconcileBusinessWork,
  recoverExpiredBusinessWork, startBusinessWork, withdrawBusinessWork,
} from "../commerce/work-claims.js";

const subject = { kind: "thread", id: "same-fixture-thread" };
const stale = "Business work claim is no longer authorized.";

function recoverySeedSweep(initialSeed: number, count: number): number[] {
  let state = initialSeed >>> 0;
  return Array.from({ length: count }, () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  });
}

const recoverySeeds = [3, 6, 47, 83, ...recoverySeedSweep(0x381c7, 4)] as const;

function seededRecoveryOrder(seed: number) {
  let state = seed >>> 0;
  const bit = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 30) & 1;
  };
  return {
    recoverBeforePeerStarts: bit() === 0,
    reconcileBeforePeerCompletes: bit() === 0,
  };
}

it("uses all four seeded recovery/peer-completion order combinations", () => {
  expect(new Set(recoverySeeds.map(seed => JSON.stringify(seededRecoveryOrder(seed)))).size).toBe(4);
});

it("derives a stable replayable sweep from the fixed seed 0x381c7", () => {
  expect(recoverySeedSweep(0x381c7, 4)).toEqual([2001756826, 459340923, 2568773516, 1331104186]);
});

async function setup() {
  privateWrite("openai-connection.json", JSON.stringify({ key: "fixture", checkedAt: Date.now() }));
  const instructions = "Review the local fixture only.";
  async function configure(id: string, revision?: number) {
    const businessAssignment = revision ? { method: 5, plan: 1, revision: "v" + revision, procedure: instructions,
      lessons: [], workerCapUsdCents: 100 } : undefined;
    const jobId = "approved-" + id;
    const dir = await createConfiguredAgent({ id, name: id, instructions, openRouterKey: "fixture",
      ...(businessAssignment && { businessAssignment, proposalJobId: jobId }) });
    const file = join(dir, "agent.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")),
      providerChain: ["chatgpt", "openai"], unattended: { maxRequestNanos: 10000000 } }));
    if (!businessAssignment) return;
    return withFinanceDatabase((db, finance) => {
      const pilots = createGrowthPilotStore(db, finance);
      const pilot = pilots.issue({ id, customerId: id, buyerEmail: id + "@example.org", kind: "product",
        ownerConfirmed: true, customerEvidence: "Fixture buyer", rightsConfirmed: true, refundableTermsAgreed: true },
      { productPreorderReady: true, softwareReady: false });
      pilots.settle(id, { statementId: id, amountCents: pilot.amountCents, receivedAt: Date.now() });
      growthAccounting(db).reserveWorker(jobId, id, pilot.reference, 100);
      // Seed a pre-existing approved assignment. Dispatch rechecks funding and the saved configuration.
      db.exec(`CREATE TABLE IF NOT EXISTS worker_approvals(jobId TEXT PRIMARY KEY, agentId TEXT UNIQUE,
        request TEXT, assignment TEXT, reference TEXT, reserved INTEGER, confirmedAt INTEGER, retiredAt INTEGER)`);
      const request = { id, name: id, instructions, provider: "openai",
        approval: { jobId, fingerprint: "fixture", lessonIds: [], method: 5, plan: 1 } };
      db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,1,NULL)")
        .run(jobId, id, JSON.stringify(request), JSON.stringify(businessAssignment), pilot.reference);
      return { provider: "fixture", account: "ledger-" + id, operationId: subject.id, reservationId: pilot.reference };
    });
  }
  await configure("chief-of-staff");
  withFinanceDatabase((_, finance) => {
    finance.saveBank({ name: "Fixture", bsb: "123456", accountNumber: "123456789" });
    finance.saveBudget({ seedCents: 10000, reserveCents: 1000, reinvestPercent: 50, minimumReturnPercent: 200 });
  });
  const a = (await configure("mira", 1))!;
  const b = (await configure("nora", 2))!;
  expect(commercialChecks().blockers).toEqual([]);
  decideOperation(true, 0, true);
  return { a, b };
}

function claim(manager: string, revision: number, now: number) {
  const businessId = "method-5-plan-1-v" + revision;
  offerBusinessWork(manager, { businessId, subject, ownerId: manager, action: "review",
    revision: "v1", eligible: [manager], prompt: "Private review for " + manager, dueAt: now });
  return dispatchBusinessWork(businessId, manager, now)!;
}

function effects() {
  return operationStore(false, db => db.prepare(`SELECT e.effectId,e.workKey,e.generation,e.state,e.receipt,
    b.provider,b.account,b.operationId,b.reservationId FROM business_work_effects e
    LEFT JOIN business_work_effect_bindings b USING(effectId) ORDER BY b.account`).all());
}

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "c7-"));
  vi.stubEnv("ARCHIPELAGO_HOME", join(root, "fleet"));
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", undefined);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN", undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("rejects a peer effect identity before a provider lookup can settle the held work", async () => {
  const { a, b } = await setup();
  const first = claim("mira", 1, 1000);
  startBusinessWork("mira", first.jobId, 1001);
  beginBusinessEffect(first, 1002, a);
  const peer = claim("nora", 2, 2000);
  startBusinessWork("nora", peer.jobId, 2001);
  beginBusinessEffect(peer, 2002, b);
  confirmBusinessEffect(peer, "receipt-b", 2003);
  expect(first.effectId).not.toBe(peer.effectId);
  const now = first.expiresAt! + 1;
  const [held] = recoverExpiredBusinessWork(first.businessId, now);
  const before = effects();
  expect(held).toMatchObject({ state: "blocked", effectId: first.effectId });
  expect(before).toMatchObject([{ ...a, effectId: first.effectId, state: "unknown", receipt: null },
    { ...b, effectId: peer.effectId, state: "confirmed", receipt: "receipt-b" }]);
  // Simulate an adapter that looks up the supplied ID and echoes the requested account.
  const inspect = vi.fn(async (binding: BusinessEffectBinding, effectId: string) => {
    if (effectId !== peer.effectId) return { kind: "unknown" as const };
    return { kind: "confirmed" as const, binding, receipt: "receipt-b" };
  });
  const outcome = await Promise.allSettled([
    reconcileBoundBusinessEffect("mira", { ...held, effectId: peer.effectId }, now, inspect),
  ]);
  expect.soft(inspect).not.toHaveBeenCalled();
  expect.soft(effects()).toEqual(before);
  expect(outcome).toEqual([{ status: "rejected", reason: new Error("Claim changed.") }]);
});

it("holds a crashed Business through peer completion and fences receipt replay on restore", async () => {
  const { a, b } = await setup();
  const first = claim("mira", 1, 1000);
  expect(a.reservationId).not.toBe(b.reservationId);
  const ledger = join(root, "provider.jsonl");
  const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { appendFileSync } from "node:fs";
    import { startBusinessWork, beginBusinessEffect } from "./src/commerce/work-claims.ts";
    const [job, binding, path] = process.argv.slice(1);
    const { claim } = startBusinessWork("mira", job, 1001);
    const effectId = beginBusinessEffect(claim, 1002, JSON.parse(binding));
    appendFileSync(path, JSON.stringify({ effectId, binding: JSON.parse(binding), receipt: "receipt-a" }) + "\\n");
    process.kill(process.pid, "SIGKILL");
  `, first.jobId, JSON.stringify(a), ledger], { encoding: "utf8", timeout: 30000 });
  expect(child.error).toBeUndefined();
  expect(child.signal, child.stderr).toBe("SIGKILL");
  const peer = claim("nora", 2, 2000);
  startBusinessWork("nora", peer.jobId, 2001);
  expect(first.effectId).not.toBe(peer.effectId);
  const now = first.expiresAt! + 1;
  const [held] = recoverExpiredBusinessWork(first.businessId, now);
  expect(held).toMatchObject({ state: "blocked", effectId: first.effectId });
  expect(recoverExpiredBusinessWork(peer.businessId, now)).toEqual([]);
  expect(() => beginBusinessEffect(first, now, a)).toThrow(new Error(stale));
  expect(() => confirmBusinessEffect(first, "late", now)).toThrow(new Error(stale));
  expect(() => completeBusinessWork(first, "late", now)).toThrow(new Error(stale));
  pauseFleet(true);
  expect(() => beginBusinessEffect(peer, now, b)).toThrow(new Error(stale));
  pauseFleet(false);
  expect(beginBusinessEffect(peer, now + 1, b)).toBe(peer.effectId);
  expect(() => beginBusinessEffect(peer, now + 2, b))
    .toThrow(new Error("Effect already attempted. Reconcile its original identity."));
  confirmBusinessEffect(peer, "receipt-b", now + 3);
  completeBusinessWork(peer, "private-nora", now + 4);
  const before = effects();
  expect(before).toEqual([
    { ...a, workKey: first.key, generation: first.generation, effectId: first.effectId, state: "unknown", receipt: null },
    { ...b, workKey: peer.key, generation: peer.generation, effectId: peer.effectId, state: "confirmed", receipt: "receipt-b" },
  ]);
  expect(businessWorkClaims(first.businessId)).toEqual([held]);
  expect(businessWorkClaims(peer.businessId)).toEqual([{ ...peer, state: "completed", progress: "Completed", output: "private-nora" }]);
  expect(() => startBusinessWork("mira", peer.jobId, now + 5)).toThrow("does not belong to this Agent");
  const inspect = vi.fn(async () => ({ kind: "unknown" as const }));
  await expect(reconcileBoundBusinessEffect("nora", held, now + 5, inspect)).rejects.toThrow("Current Business Manager required");
  expect(inspect).not.toHaveBeenCalled();
  expect(await reconcileBoundBusinessEffect("mira", held, now + 6, inspect)).toBe(false);
  expect(inspect).toHaveBeenCalledWith(a, first.effectId);
  expect(() => reconcileBusinessWork("mira", held, { kind: "retry-safe", evidence: "timeout" }, now + 7))
    .toThrow("Reconcile the original external effect first");
  await expect(reconcileBoundBusinessEffect("mira", held, now + 8, async () =>
    ({ kind: "confirmed", binding: b, receipt: "receipt-b" }))).rejects.toThrow("Provider evidence does not match");
  expect(effects()).toEqual(before);
  const records = readFileSync(ledger, "utf8").trim().split("\n").map(line => JSON.parse(line));
  expect(records).toEqual([{ effectId: first.effectId, binding: a, receipt: "receipt-a" }]);
  const lookup = async (binding: BusinessEffectBinding, effectId: string) => {
    const record = records.find(row => row.effectId === effectId && row.binding.account === binding.account);
    if (!record) return { kind: "unknown" as const };
    return { kind: "confirmed" as const, binding: record.binding, receipt: record.receipt };
  };
  const race = await Promise.allSettled([1, 2].map(() => reconcileBoundBusinessEffect("mira", held, now + 9, lookup)));
  expect(race.filter(r => r.status === "fulfilled")).toEqual([{ status: "fulfilled", value: true }]);
  expect(race.filter(r => r.status === "rejected")).toEqual([{ status: "rejected", reason: new Error("Effect changed.") }]);
  reconcileBusinessWork("mira", held, { kind: "completed", evidence: "verified", output: "private-mira", receipt: "receipt-a" }, now + 10);
  expect(startBusinessWork("mira", first.jobId, now + 11)).toEqual({ kind: "completed", output: "private-mira" });
  expect(startBusinessWork("nora", peer.jobId, now + 11)).toEqual({ kind: "completed", output: "private-nora" });
  expect(effects()).toEqual([{ ...before[0] as object, state: "confirmed", receipt: "receipt-a" }, before[1]]);
}, 60000);

it.each(recoverySeeds)("keeps an independent Business and provider receipt exact across seeded recovery order %i", async seed => {
  const order = seededRecoveryOrder(seed);
  const { a, b } = await setup();
  const first = claim("mira", 1, 1000);
  const ledger = join(root, `provider-${seed}.jsonl`);
  const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { appendFileSync } from "node:fs";
    import { startBusinessWork, beginBusinessEffect } from "./src/commerce/work-claims.ts";
    const [job, binding, path] = process.argv.slice(1);
    const { claim } = startBusinessWork("mira", job, 1001);
    const effectId = beginBusinessEffect(claim, 1002, JSON.parse(binding));
    appendFileSync(path, JSON.stringify({ effectId, binding: JSON.parse(binding), receipt: "receipt-a" }) + "\\n");
    process.kill(process.pid, "SIGKILL");
  `, first.jobId, JSON.stringify(a), ledger], { encoding: "utf8", timeout: 30000 });
  expect(child.error).toBeUndefined();
  expect(child.signal, child.stderr).toBe("SIGKILL");

  const peer = claim("nora", 2, 2000);
  const now = first.expiresAt! + 1;
  let held;
  if (order.recoverBeforePeerStarts) {
    [held] = recoverExpiredBusinessWork(first.businessId, now);
    startBusinessWork("nora", peer.jobId, 2001);
  } else {
    startBusinessWork("nora", peer.jobId, 2001);
    [held] = recoverExpiredBusinessWork(first.businessId, now);
  }
  expect(held).toMatchObject({ state: "blocked", effectId: first.effectId });
  expect(recoverExpiredBusinessWork(peer.businessId, now)).toEqual([]);

  pauseFleet(true);
  expect(() => beginBusinessEffect(peer, now, b)).toThrow(new Error(stale));
  pauseFleet(false);
  expect(beginBusinessEffect(peer, now + 1, b)).toBe(peer.effectId);
  expect(() => beginBusinessEffect(peer, now + 2, b))
    .toThrow(new Error("Effect already attempted. Reconcile its original identity."));
  confirmBusinessEffect(peer, "receipt-b", now + 3);

  const before = effects();
  expect(before).toEqual([
    { ...a, workKey: first.key, generation: first.generation, effectId: first.effectId, state: "unknown", receipt: null },
    { ...b, workKey: peer.key, generation: peer.generation, effectId: peer.effectId, state: "confirmed", receipt: "receipt-b" },
  ]);
  const records = readFileSync(ledger, "utf8").trim().split("\n").map(line => JSON.parse(line));
  expect(records).toEqual([{ effectId: first.effectId, binding: a, receipt: "receipt-a" }]);

  const lookup = vi.fn(async (binding: BusinessEffectBinding, effectId: string) => {
    if (effectId !== first.effectId || JSON.stringify(binding) !== JSON.stringify(a)) return { kind: "unknown" as const };
    return { kind: "confirmed" as const, binding, receipt: records[0].receipt as string };
  });
  const reconcile = async () => Promise.allSettled([1, 2].map(() =>
    reconcileBoundBusinessEffect("mira", held, now + 9, lookup)));
  if (order.reconcileBeforePeerCompletes) {
    const race = await reconcile();
    expect(race.filter(result => result.status === "fulfilled")).toEqual([{ status: "fulfilled", value: true }]);
    expect(race.filter(result => result.status === "rejected")).toEqual([
      { status: "rejected", reason: new Error("Effect changed.") },
    ]);
    reconcileBusinessWork("mira", held, { kind: "completed", evidence: "verified", output: "private-mira", receipt: "receipt-a" }, now + 10);
    completeBusinessWork(peer, "private-nora", now + 11);
  } else {
    completeBusinessWork(peer, "private-nora", now + 8);
    const race = await reconcile();
    expect(race.filter(result => result.status === "fulfilled")).toEqual([{ status: "fulfilled", value: true }]);
    expect(race.filter(result => result.status === "rejected")).toEqual([
      { status: "rejected", reason: new Error("Effect changed.") },
    ]);
    reconcileBusinessWork("mira", held, { kind: "completed", evidence: "verified", output: "private-mira", receipt: "receipt-a" }, now + 10);
  }

  expect(lookup).toHaveBeenCalledTimes(2);
  expect(lookup).toHaveBeenNthCalledWith(1, a, first.effectId);
  expect(lookup).toHaveBeenNthCalledWith(2, a, first.effectId);
  expect(readFileSync(ledger, "utf8").trim().split("\n")).toHaveLength(1);
  expect(startBusinessWork("mira", first.jobId, now + 12)).toEqual({ kind: "completed", output: "private-mira" });
  expect(startBusinessWork("nora", peer.jobId, now + 12)).toEqual({ kind: "completed", output: "private-nora" });
  expect(effects()).toEqual([{ ...before[0] as object, state: "confirmed", receipt: "receipt-a" }, before[1]]);
}, 60000);

it.each([
  ["Business", "UPDATE business_work SET businessId='changed' WHERE key=?", "Claim changed."],
  ["job", "UPDATE business_work SET jobId='changed' WHERE key=?", "Claim changed."],
  ["effect", "UPDATE business_work SET effectId='changed' WHERE key=?", "Claim changed."],
  ["attempt", "UPDATE business_work_effects SET generation=generation+1 WHERE workKey=?", "Effect changed."],
  ["work link", "UPDATE business_work_effects SET workKey='changed' WHERE workKey=?", "Effect changed."],
  ["request", "UPDATE business_work_effect_bindings SET operationId='changed' WHERE effectId=?", "Effect changed."],
  ["account", "UPDATE business_work_effect_bindings SET account='changed' WHERE effectId=?", "Effect changed."],
  ["reservation", "UPDATE business_work_effect_bindings SET reservationId=NULL WHERE effectId=?", "Effect changed."],
] as const)("discards evidence when the persisted %s changes during inspection", async (_, sql, message) => {
  const { a } = await setup();
  const first = claim("mira", 1, 1000);
  startBusinessWork("mira", first.jobId, 1001);
  beginBusinessEffect(first, 1002, a);
  const now = first.expiresAt! + 1;
  const [held] = recoverExpiredBusinessWork(first.businessId, now);
  const lookup = vi.fn(async () => ({ kind: "confirmed" as const, binding: a, receipt: "late" }));
  const pending = reconcileBoundBusinessEffect("mira", held, now, lookup);
  expect(lookup).toHaveBeenCalledWith(a, first.effectId);
  // The lookup has yielded, but its continuation cannot run until this turn finishes.
  const target = sql.endsWith("effectId=?") ? first.effectId : first.key;
  expect(operationStore(true, db => db.prepare(sql).run(target).changes)).toBe(1);
  const changed = effects();
  await expect(pending).rejects.toThrow(new Error(message));
  expect(effects()).toEqual(changed);
  expect(changed).toMatchObject([{ state: "unknown", receipt: null }]);
});

it("keeps the original binding private from adapter mutation and rejects a stale attempt", async () => {
  const { a } = await setup();
  const first = claim("mira", 1, 1000);
  startBusinessWork("mira", first.jobId, 1001);
  beginBusinessEffect(first, 1002, a);
  const now = first.expiresAt! + 1;
  const [held] = recoverExpiredBusinessWork(first.businessId, now);
  const before = effects();
  await expect(reconcileBoundBusinessEffect("mira", held, now, async binding => {
    binding.account = "other";
    return { kind: "not-dispatched", binding, evidence: "absent on other account" };
  })).rejects.toThrow(new Error("Provider evidence does not match."));
  expect(effects()).toEqual(before);
  const inspect = vi.fn(async () => ({ kind: "unknown" as const }));
  await expect(reconcileBoundBusinessEffect("mira", first, now, inspect)).rejects.toThrow(new Error("Claim changed."));
  expect(inspect).not.toHaveBeenCalled();
});

it("reconciles an uncertain provider effect after work is withdrawn without reopening the work", async () => {
  const { a } = await setup();
  const first = claim("mira", 1, 1000);
  startBusinessWork("mira", first.jobId, 1001);
  beginBusinessEffect(first, 1002, a);
  const ledger = join(root, "provider-withdrawn.jsonl");
  writeFileSync(ledger, JSON.stringify({ effectId: first.effectId, binding: a, receipt: "receipt-a" }) + "\n");

  const now = first.expiresAt! + 1;
  const [held] = recoverExpiredBusinessWork(first.businessId, now);
  let finishLookup: ((result: { kind: "confirmed"; binding: BusinessEffectBinding; receipt: string }) => void) | undefined;
  const inFlight = reconcileBoundBusinessEffect("mira", held, now + 1,
    () => new Promise(resolve => { finishLookup = resolve; }));
  expect(finishLookup).toBeDefined();
  withdrawBusinessWork("mira", held, "Manager withdrew the work after provider dispatch", now + 2);
  finishLookup!({ kind: "confirmed", binding: a, receipt: "receipt-a" });
  await expect(inFlight).rejects.toThrow(new Error("Claim changed."));
  expect(effects()).toMatchObject([{ effectId: first.effectId, state: "unknown", receipt: null }]);

  const [withdrawn] = businessWorkClaims(first.businessId);
  expect(withdrawn).toMatchObject({ key: first.key, effectId: first.effectId, state: "withdrawn" });
  const lookup = vi.fn(async (binding: BusinessEffectBinding, effectId: string) => {
    const [record] = readFileSync(ledger, "utf8").trim().split("\n").map(line => JSON.parse(line));
    if (record.effectId !== effectId || JSON.stringify(record.binding) !== JSON.stringify(binding)) {
      return { kind: "unknown" as const };
    }
    return { kind: "confirmed" as const, binding, receipt: record.receipt as string };
  });

  await expect(reconcileBoundBusinessEffect("mira", withdrawn, 1004, lookup)).resolves.toBe(true);

  expect(lookup).toHaveBeenCalledWith(a, first.effectId);
  expect(effects()).toMatchObject([{ effectId: first.effectId, state: "confirmed", receipt: "receipt-a" }]);
  expect(businessWorkClaims(first.businessId)).toMatchObject([{ key: first.key, state: "withdrawn" }]);
  expect(dispatchBusinessWork(first.businessId, "mira", 1005)).toBeUndefined();
  expect(readFileSync(ledger, "utf8").trim().split("\n")).toHaveLength(1);
});
