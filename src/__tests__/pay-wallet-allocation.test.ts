import { fork } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { agentDirectory, createConfiguredAgent, saveAgentProfile } from "../local-config.js";
import { pauseFleet } from "../state/fleet-state.js";
import { readFinanceOverview, withFinance } from "../manual-finance.js";
import { allocateReviewedWallet, recoverWalletAllocation, updateWallet, walletAllocationFingerprint, walletOverview, walletReceipt } from "../dashboard/pay-wallet.js";
import { reviewedAllocation } from "./fixtures/wallet-review.js";

const start = Date.parse("2026-12-27T09:00:00+08:00");
let home: string;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "mako-wallet-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_ALLOCATIONS", "1");
  vi.spyOn(Date, "now").mockReturnValue(start);
  await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Review records.", openRouterKey: "fixture" });
  withFinance(f => f.saveBudget({ seedCents: 20_000, reserveCents: 5_000, reinvestPercent: 25, minimumReturnPercent: 200 }));
  updateWallet({ kind: "issue", holder: "Alex Chen" });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

function deposit(amount: string) {
  const { version, seedCents } = walletOverview();
  updateWallet({ kind: "deposit", amount, version, seed: seedCents, confirmed: true, settled: true,
    id: randomUUID(), detail: "Deposit " + randomUUID().slice(0, 8) });
}

it("reopens one A$500 allocation after the acknowledgement is lost without changing purchase or revenue records", () => {
  deposit("800");
  const { intent, authority } = reviewedAllocation();
  expect(recoverWalletAllocation(intent)).toEqual({ status: "absent" });
  allocateReviewedWallet(intent, () => authority);
  const pay = walletOverview();
  expect(pay).toMatchObject({ balance: 30_000, seedCents: 70_000 });
  expect(pay.entries).toHaveLength(2);
  expect(pay.entries[0]).toMatchObject({ id: intent.operationId, amount: 50_000, kind: "allocate", recipient: "Coral" });
  expect(recoverWalletAllocation(intent)).toEqual({ status: "committed", receipt: pay.entries[0] });
  expect(readFinanceOverview(null)).toMatchObject({ bank: null, purchases: [], budget: {
    seedCents: 70_000, reserveCents: 5_000, reinvestPercent: 25, minimumReturnPercent: 200, revenueCents: 0, spentCents: 0,
  } });
});

it("rejects a revoked session or executor, changed scope, approval, limit, or pause at the point of effect", () => {
  deposit("800");
  const { intent, authority } = reviewedAllocation();
  for (const change of [{ activeExecutor: false }, { localOwner: false }, { sessionValid: false }, { lockdownClear: false },
    { enabled: false }, { scope: { kind: "portfolio", businessId: "another" } }, { sessionRef: "other" }, { ownerRef: "other" },
    { authorityRevision: "changed" }, { approvedFingerprint: "other" }, { approvalId: randomUUID() }, { limitCents: 49_999 },
    { limitCents: NaN }]) {
    expect(() => allocateReviewedWallet(intent, () => ({ ...authority, ...change } as typeof authority)))
      .toThrow(expect.objectContaining({ code: "forbidden" }));
  }
  pauseFleet(true);
  expect(() => allocateReviewedWallet(intent, () => authority)).toThrow(expect.objectContaining({ code: "forbidden" }));
  expect(recoverWalletAllocation(intent)).toEqual({ status: "absent" });
  expect(walletOverview()).toMatchObject({ balance: 80_000, seedCents: 20_000 });
});

it("holds one cent short, rejects an expired review and permits exact funds just before expiry", () => {
  deposit("499.99");
  const short = reviewedAllocation();
  expect(() => allocateReviewedWallet(short.intent, () => short.authority))
    .toThrow(expect.objectContaining({ code: "insufficient" }));
  expect(walletOverview()).toMatchObject({ balance: 49_999, seedCents: 20_000 });
  deposit("0.01");
  const expired = reviewedAllocation(50_000, start - 900_000);
  expect(() => allocateReviewedWallet(expired.intent, () => expired.authority))
    .toThrow(expect.objectContaining({ code: "expired" }));
  const fresh = reviewedAllocation(50_000, start - 899_999);
  expect(allocateReviewedWallet(fresh.intent, () => fresh.authority).receipt).toMatchObject({ balance: 0, seed: 70_000 });
});

it("checks even freshly fingerprinted totals, beneficiary, currency and budget against Pay before committing", () => {
  deposit("800");
  const { intent, authority } = reviewedAllocation();
  for (const change of [{ after: { walletCents: 30_001, budgetCents: 70_000 } },
    { before: { walletCents: 80_001, budgetCents: 20_000 } }, { recipientId: "other" }, { recipientName: "Avery" },
    { currency: "USD" }, { previewId: "" }, { approvalId: "" }, { amountCents: 1.5 }]) {
    const changed = { ...intent, ...change } as typeof intent;
    changed.reviewedTermsFingerprint = walletAllocationFingerprint(changed);
    expect(() => allocateReviewedWallet(changed, () => ({ ...authority, approvalId: changed.approvalId,
      approvedFingerprint: changed.reviewedTermsFingerprint }))).toThrow(expect.objectContaining({ code: "conflict" }));
  }
  withFinance(f => f.saveBudget({ ...f.budget(), reserveCents: 5_001 }));
  expect(() => allocateReviewedWallet(intent, () => authority)).toThrow(expect.objectContaining({ code: "conflict" }));
  const next = reviewedAllocation();
  deposit("0.01");
  expect(() => allocateReviewedWallet(next.intent, () => next.authority)).toThrow(expect.objectContaining({ code: "conflict" }));
  expect(walletOverview()).toMatchObject({ balance: 80_001, seedCents: 20_000 });
});

it("binds the original operation, preview and approval and never treats a Pay form as a Chief replay", () => {
  deposit("800");
  const { intent, authority } = reviewedAllocation();
  const { receipt } = allocateReviewedWallet(intent, () => authority);
  expect(allocateReviewedWallet(intent, () => authority)).toEqual({ receipt, replayed: true });
  for (const change of [{ operationId: randomUUID() }, { approvalId: randomUUID() }, { previewId: randomUUID() },
    { proposalId: randomUUID() }, { recipientName: "Other" }, { sessionRef: "other" }, { ownerRef: "other" },
    { confirmedAt: start + 1 }, { authorityRevision: "other" }, { budgetRevision: "changed" }, { expiresAt: start + 1 }]) {
    const changed = { ...intent, ...change };
    changed.reviewedTermsFingerprint = walletAllocationFingerprint(changed);
    expect(recoverWalletAllocation(changed)).toEqual({ status: "conflict" });
    expect(() => allocateReviewedWallet(changed, () => authority)).toThrow(expect.objectContaining({ code: "conflict" }));
  }
  expect(() => updateWallet({ id: receipt.id, kind: "allocate", amount: "500", detail: receipt.detail,
    recipient: "Other", confirmed: true })).toThrow("This reference is already in use.");
  expect(walletOverview()).toMatchObject({ balance: 30_000, seedCents: 70_000 });
});

it("holds missing finance evidence and never treats an unavailable wallet as permission to retry", () => {
  deposit("800");
  const { intent, authority } = reviewedAllocation();
  allocateReviewedWallet(intent, () => authority);
  vi.stubEnv("ARCHIPELAGO_HOME", join(home, "unavailable"));
  expect(recoverWalletAllocation(intent)).toEqual({ status: "unconfirmed" });
  expect(() => allocateReviewedWallet(intent, () => authority)).toThrow(expect.objectContaining({ code: "unconfirmed" }));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  expect(recoverWalletAllocation(intent)).toMatchObject({ status: "committed", receipt: { id: intent.operationId } });
});

it("rolls back the entire allocation if the Owner loses authority before the final commit", () => {
  deposit("800");
  const { intent, authority } = reviewedAllocation();
  let valid = true;
  expect(() => allocateReviewedWallet(intent, () => {
    const current = { ...authority, sessionValid: valid };
    valid = false;
    return current;
  })).toThrow(expect.objectContaining({ code: "forbidden" }));
  expect(recoverWalletAllocation(intent)).toEqual({ status: "absent" });
  expect(walletOverview()).toMatchObject({ balance: 80_000, seedCents: 20_000 });
  expect(allocateReviewedWallet(intent, () => authority).receipt).toMatchObject({ balance: 30_000, seed: 70_000 });
});

it("recovers the original evidence outside recent history while disabled, without overwriting newer totals", () => {
  deposit("800");
  const { intent, authority } = reviewedAllocation();
  const original = allocateReviewedWallet(intent, () => authority).receipt;
  for (let n = 0; n < 51; n++) deposit("0.01");
  vi.mocked(Date.now).mockReturnValue(start + 900_000);
  const fresh = reviewedAllocation(1);
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_ALLOCATIONS", undefined);
  expect(() => allocateReviewedWallet(fresh.intent, () => fresh.authority)).toThrow(expect.objectContaining({ code: "forbidden" }));
  pauseFleet(true);
  const latest = walletOverview();
  expect(latest.entries).toHaveLength(50);
  expect(latest.entries).not.toContainEqual(original);
  expect(latest).toMatchObject({ balance: 30_051, seedCents: 70_000 });
  expect(walletReceipt(intent.operationId)).toEqual(original);
  expect(recoverWalletAllocation(intent)).toEqual({ status: "committed", receipt: original });
  expect(allocateReviewedWallet(intent, () => authority)).toEqual({ receipt: original, replayed: true });
  expect(walletOverview()).toEqual(latest);
}, 60_000);

it.each(["same", "different"])("commits once across processes with %s confirmation request IDs", async mode => {
  deposit("800");
  const saved = reviewedAllocation();
  const requestId = randomUUID();
  const ids = [requestId, mode === "same" ? requestId : randomUUID()];
  const clients = ids.map(() => fork("src/__tests__/fixtures/wallet-confirm.ts", [], {
    execArgv: ["--import", "tsx"], env: { ...process.env, ARCHIPELAGO_HOME: home },
  }));
  try {
    await Promise.all(clients.map(async client => {
      const [ready] = await once(client, "message");
      expect(ready).toBe("ready");
    }));
    const replies: unknown[] = [];
    const exits = clients.map(client => once(client, "exit"));
    clients.forEach((client, index) => {
      client.on("message", reply => replies.push(reply));
      client.send({ ...saved, requestId: ids[index] });
    });
    expect(await Promise.all(exits)).toEqual([[0, null], [0, null]]);
    const pay = walletOverview();
    expect(pay).toMatchObject({ balance: 30_000, seedCents: 70_000 });
    expect(pay.entries).toHaveLength(2);
    expect(replies).toEqual([{ requestId: expect.any(String), receipt: pay.entries[0] }]);
    expect(recoverWalletAllocation(saved.intent)).toEqual({ status: "committed", receipt: pay.entries[0] });
  } finally {
    clients.forEach(client => { if (client.exitCode === null) client.kill(); });
  }
}, 90_000);

it("requires a new review if the Chief changes while the allocation is being authorised", () => {
  deposit("800");
  const { intent, authority } = reviewedAllocation();
  let initial = true;
  expect(() => allocateReviewedWallet(intent, () => {
    if (!initial) saveAgentProfile(agentDirectory("chief-of-staff"), { name: "Harbour", avatar: "blue" });
    initial = false;
    return authority;
  })).toThrow(expect.objectContaining({ code: "conflict" }));
  expect(walletOverview()).toMatchObject({ balance: 80_000, seedCents: 20_000, chief: "Harbour" });
  expect(recoverWalletAllocation(intent)).toEqual({ status: "absent" });
});

it("keeps a preview single-use even if a new operation with fresh balances reuses it", () => {
  deposit("800");
  const first = reviewedAllocation();
  allocateReviewedWallet(first.intent, () => first.authority);
  const second = reviewedAllocation(10_000);
  const reused = { ...second.intent, previewId: first.intent.previewId };
  reused.reviewedTermsFingerprint = walletAllocationFingerprint(reused);
  expect(() => allocateReviewedWallet(reused, () => ({ ...second.authority, approvedFingerprint: reused.reviewedTermsFingerprint })))
    .toThrow(expect.objectContaining({ code: "conflict" }));
  expect(walletOverview()).toMatchObject({ balance: 30_000, seedCents: 70_000 });
});

it("leaves interrupted pre-dispatch intent untouched and honours a shorter approval deadline", () => {
  deposit("800");
  const { intent, authority } = reviewedAllocation();
  intent.expiresAt = start + 1_000;
  intent.reviewedTermsFingerprint = walletAllocationFingerprint(intent);
  authority.approvedFingerprint = intent.reviewedTermsFingerprint;
  vi.mocked(Date.now).mockReturnValue(intent.expiresAt);
  expect(recoverWalletAllocation(intent)).toEqual({ status: "absent" });
  expect(() => allocateReviewedWallet(intent, () => authority)).toThrow(expect.objectContaining({ code: "expired" }));
  expect(walletOverview()).toMatchObject({ balance: 80_000, seedCents: 20_000 });
});
