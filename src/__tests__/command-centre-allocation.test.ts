import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { JobStore } from "../state/jobs.js";
import { readUsage, spendingTotals } from "../state/provider-usage.js";
import { pauseFleet } from "../state/fleet-state.js";
import { agentDirectory, saveAgentProfile, stateFile, createConfiguredAgent } from "../local-config.js";
import { createDashboardServer } from "../dashboard/server.js";
import { updateWallet, walletOverview } from "../dashboard/pay-wallet.js";
import { readFinanceOverview, withFinance } from "../manual-finance.js";

let home: string, origin: string, cookie: string;
let server: ReturnType<typeof createDashboardServer>;
const start = Date.parse("2026-12-27T10:00:00+08:00");
const instruction = "Allocate A$500 from my Owner wallet";
const outgoing: string[] = [];
function authority() {
  return {
    localOwner: true, sessionValid: true, ownerRef: randomUUID(), sessionRef: randomUUID(),
    authorityRevision: "policy-1", scope: { kind: "portfolio" as const }, limitCents: 100_000,
    enabled: true, activeExecutor: true, lockdownClear: true, validUntil: start + 86_400_000,
  };
}
let access: ReturnType<typeof authority>;
let atAuthorityBoundary: (() => void) | undefined;
async function listen() {
  server = createDashboardServer({ allocationAuthority: {
    read: request => {
      atAuthorityBoundary?.();
      return request.headers.cookie === cookie ? access : undefined;
    },
    withExecutor: run => {
      if (!access.activeExecutor) throw new Error("No lease");
      return run();
    },
  } });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing local listener.");
  origin = "http://127.0.0.1:" + address.port;
}
async function stop() {
  await new Promise<void>(resolve => server.close(() => resolve()));
}
function deposit(amount: string) {
  const { version, seedCents } = walletOverview();
  updateWallet({ kind: "deposit", amount, version, seed: seedCents, confirmed: true, settled: true,
    id: randomUUID(), detail: "Fixture " + randomUUID().slice(0, 8) });
}
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "mako-chief-allocation-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", undefined);
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_LOCAL", "1");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_ALLOCATIONS", "0");
  vi.spyOn(Date, "now").mockReturnValue(start);
  const original = fetch;
  outgoing.length = 0;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== origin) {
      outgoing.push(url.hostname);
      throw new Error("External request blocked.");
    }
    return original(input, { ...init, redirect: "error" });
  });
  cookie = "fixture=" + randomUUID();
  access = authority();
  atAuthorityBoundary = undefined;
  await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Disposable", openRouterKey: "fixture" });
  withFinance(store => store.saveBudget({ seedCents: 20000, reserveCents: 5000, reinvestPercent: 25, minimumReturnPercent: 200 }));
  updateWallet({ kind: "issue", holder: "Alex Chen" });
  await listen();
});
afterEach(async () => {
  await stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
  expect(outgoing).toEqual([]);
});

async function api(path: string, body?: unknown, status = 200, headers: Record<string, string> = {}) {
  const result = await fetch(origin + "/api/" + path, {
    method: body === undefined ? "GET" : "POST", headers: { cookie, origin, "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const response = await result.json();
  expect(result.status, JSON.stringify(response)).toBe(status);
  return response;
}
function propose(text = instruction) {
  return api("chief/commands", { text, requestId: randomUUID(), scope: { kind: "portfolio" }, conversationId: null, modelSelection: null });
}
const operation = (id: string) => "chief/operations/" + id;
const history = (id: string) => api("chief/conversations/" + id);

it("refuses forwarded controls on an active local preview even with the Owner cookie", async () => {
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_ALLOCATIONS", "1");
  deposit("800");
  const proposal = await propose();
  const path = operation(proposal.operationId);
  const preview = await api(path + "/preview", { expectedRevision: 1 });
  expect(preview.canConfirm).toBe(true);
  const forwarded = { "x-mako-forwarded": "1" };
  await api(path, undefined, 403, forwarded);
  await api(path + "/preview", { expectedRevision: preview.revision }, 403, forwarded);
  await api(path + "/confirm", { expectedRevision: preview.revision, previewId: preview.previewId, approvalId: randomUUID() }, 403, forwarded);
  await api(path + "/cancel", { expectedRevision: preview.revision, cancellationId: randomUUID() }, 403, forwarded);
  expect(await api(path)).toMatchObject({ state: "review", previewId: preview.previewId });
  expect(await api("pay-wallet")).toMatchObject({ balance: 80000, seedCents: 20000 });
});

it("reviews and declines the exact Chief proposal with execution disabled, then reopens it without an effect", async () => {
  deposit("800");
  const before = await api("pay-wallet");
  const proposal = await propose();
  expect(proposal).toMatchObject({ kind: "proposal", state: "needs_approval", amountCents: 50000, jobId: null, approvalId: null });
  const path = operation(proposal.operationId);
  const preview = await api(path + "/preview", { expectedRevision: 1 });
  expect(preview).toMatchObject({
    state: "review", canConfirm: false, proposalId: proposal.proposalId, recipientName: "Coral",
    before: { walletCents: 80000, budgetCents: 20000 }, after: { walletCents: 30000, budgetCents: 70000 },
    reserveCents: 5000, amountCents: 50000, expiresAt: start + 900000, currency: "AUD",
  });
  const cancel = { expectedRevision: preview.revision, cancellationId: randomUUID() };
  expect(await api(path + "/cancel", cancel)).toMatchObject({ state: "cancelled" });
  expect(await api(path + "/cancel", cancel)).toMatchObject({ state: "cancelled" });
  await stop();
  await listen();
  expect((await history(proposal.conversationId)).messages[0].command.allocation.state).toBe("cancelled");
  expect(await api("pay-wallet")).toEqual(before);
  expect((await api("jobs")).jobs).toEqual([]);
});

async function review(amount = "800") {
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_ALLOCATIONS", "1");
  deposit(amount);
  const proposal = await propose();
  const path = operation(proposal.operationId);
  const preview = await api(path + "/preview", { expectedRevision: 1 });
  const approval = { expectedRevision: preview.revision, previewId: preview.previewId, approvalId: randomUUID() };
  return { proposal, path, preview, approval };
}

it("confirms once, then recovers the same Pay receipt and current figures from Chief across restarts", async () => {
  const { proposal, path, preview, approval } = await review();
  expect(preview.canConfirm).toBe(true);
  const [result, duplicate] = await Promise.all([api(path + "/confirm", approval), api(path + "/confirm", approval)]);
  expect(result).toMatchObject({ state: "completed", receipt: { id: proposal.operationId, recipient: "Coral",
    amount: 50000, balance: 30000, seed: 70000 }, canConfirm: false });
  expect(duplicate.receipt).toEqual(result.receipt);
  await api(path + "/confirm", { ...approval, approvalId: randomUUID() }, 409);
  await stop();
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_ALLOCATIONS", "0");
  await listen();
  const command = (await history(proposal.conversationId)).messages[0].command;
  const pay = await api("pay-wallet");
  expect(pay.entries).toHaveLength(2);
  expect(pay).toMatchObject({ balance: 30000, seedCents: 70000 });
  expect(command.allocation.receipt).toEqual(result.receipt);
  expect(command.allocation.current).toEqual({ walletCents: 30000, budgetCents: 70000 });
  expect((await api("chief/commands/" + proposal.requestId)).allocation.receipt.id).toBe(pay.entries[0].id);
  expect((await api("jobs")).jobs).toEqual([]);
  expect(JSON.stringify(command)).not.toContain(access.sessionRef);
  expect(JSON.stringify(command)).not.toContain(access.ownerRef);
});

it("races distinct approval identities on one Chief preview and recovers only the winning receipt", async () => {
  const { proposal, path, preview } = await review();
  const approvals = [randomUUID(), randomUUID()];
  const results = await Promise.all(approvals.map(approvalId => fetch(origin + "/api/" + path + "/confirm", {
    method: "POST", headers: { cookie, origin, "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevision: preview.revision, previewId: preview.previewId, approvalId }),
  }).then(async response => ({ status: response.status, body: await response.json() }))));
  expect(results.map(result => result.status).sort()).toEqual([200, 409]);
  const winnerIndex = results.findIndex(result => result.status === 200);
  const winner = results[winnerIndex];
  expect(winner.body).toMatchObject({ state: "completed", receipt: { id: proposal.operationId,
    amount: 50_000, balance: 30_000, seed: 70_000 }, canConfirm: false });
  expect(results[1 - winnerIndex].body).toMatchObject({ code: "conflict", retryable: false });
  const replay = await api(path + "/confirm", { expectedRevision: preview.revision,
    previewId: preview.previewId, approvalId: approvals[winnerIndex] });
  expect(replay.receipt).toEqual(winner.body.receipt);
  const pay = await api("pay-wallet");
  expect(pay).toMatchObject({ balance: 30_000, seedCents: 70_000,
    entries: [expect.objectContaining({ id: proposal.operationId, kind: "allocate", amount: 50_000 }), expect.any(Object)] });
  expect(pay.entries.map((entry: { kind: string }) => entry.kind).sort()).toEqual(["allocate", "deposit"]);
  expect(readFinanceOverview(null)).toMatchObject({ bank: null, purchases: [], budget: {
    seedCents: 70_000, reserveCents: 5_000, revenueCents: 0, spentCents: 0,
  } });
  expect((await api("jobs")).jobs).toEqual([]);
});

it("blocks forwarded or unauthenticated requests, a lost lease, revoked access, pause, lockdown and altered terms", async () => {
  const { path, approval, proposal } = await review();
  for (const headers of [{ cookie: "" }, { forwarded: "for=127.0.0.1" }, { "x-forwarded-host": "localhost" },
    { "x-mako-remote": "1" }, { "x-real-ip": "127.0.0.1" }, { origin: "https://example.invalid" }]) {
    await api(path + "/confirm", approval, 403, headers as Record<string, string>);
  }
  await api(path + "/confirm", { ...approval, amountCents: 1 }, 400);
  await api(path + "/confirm", { ...approval, previewId: randomUUID() }, 409);
  await api(path + "/confirm", { ...approval, expectedRevision: 1 }, 409);
  await api(path + "/confirm", { ...approval, confirmed: true }, 400);
  pauseFleet(true);
  await api(path + "/confirm", approval, 403);
  pauseFleet(false);
  const initial = access;
  for (const change of [{ localOwner: false }, { sessionValid: false }, { ownerRef: randomUUID() },
    { sessionRef: randomUUID() }, { authorityRevision: "policy-2" }, { limitCents: 49999 },
    { lockdownClear: false }, { enabled: false }, { activeExecutor: false }]) {
    access = { ...initial, ...change };
    await api(path + "/confirm", approval, 403);
  }
  access = { ...initial, sessionValid: false };
  await api("chief/conversations/" + proposal.conversationId, undefined, 400);
  expect((await api("pay-wallet")).entries).toHaveLength(1);
  expect((await api("jobs")).jobs).toEqual([]);
  const db = new Database(stateFile(agentDirectory("chief-of-staff")), { readonly: true });
  try {
    expect(readUsage(db).attempts).toBe(0);
    expect(spendingTotals(db, 1).lifetime).toBe(0);
  } finally { db.close(); }
});

it("expires at 15 minutes, preserves the proposal and accepts only a fresh review at 899999 ms", async () => {
  const { path, preview, approval } = await review("500");
  vi.mocked(Date.now).mockReturnValue(start + 900000);
  await api(path + "/confirm", approval, 410);
  expect(await api(path)).toMatchObject({ state: "expired", canConfirm: false });
  const next = await api(path + "/preview", { expectedRevision: preview.revision });
  expect(next.proposalId).toBe(preview.proposalId);
  expect(next.previewId).not.toBe(preview.previewId);
  await api(path + "/confirm", approval, 409);
  vi.mocked(Date.now).mockReturnValue(start + 1799999);
  expect(await api(path + "/confirm", { expectedRevision: next.revision, previewId: next.previewId,
    approvalId: randomUUID() })).toMatchObject({ state: "completed", receipt: { balance: 0, seed: 70000 } });
});

it("applies a shorter authority deadline and never rounds up a one-cent shortfall or invents a deposit", async () => {
  access.validUntil = start + 60000;
  const { path, preview } = await review("499.99");
  expect(preview).toMatchObject({ state: "shortfall", shortfallCents: 1, walletCents: 49999, canConfirm: false });
  expect(preview.previewId).toBeUndefined();
  await api(path + "/confirm", { expectedRevision: preview.revision, previewId: randomUUID(), approvalId: randomUUID() }, 409);
  expect((await api("pay-wallet")).entries).toHaveLength(1);
  deposit("0.01");
  const refreshed = await api(path + "/preview", { expectedRevision: preview.revision });
  expect(refreshed).toMatchObject({ expiresAt: start + 60000, after: { walletCents: 0 } });
  vi.mocked(Date.now).mockReturnValue(start + 60000);
  await api(path + "/confirm", { expectedRevision: refreshed.revision, previewId: refreshed.previewId, approvalId: randomUUID() }, 403);
  expect(await api("pay-wallet")).toMatchObject({ balance: 50000, seedCents: 20000 });
});

it("keeps unrelated Job completion out of funding terms and requires refresh after a balance or recipient change", async () => {
  const { path, preview, approval } = await review();
  const db = new Database(stateFile(agentDirectory("chief-of-staff")));
  try {
    const jobs = new JobStore(db);
    jobs.message("alpha", "Review a fixture.", start);
    jobs.complete(jobs.claim(start, start + 60000)!, "Reviewed.");
  } finally { db.close(); }
  expect((await api(path)).canConfirm).toBe(true);
  updateWallet({ kind: "allocate", amount: "100", id: randomUUID(), seed: 20000, detail: "Other",
    confirmed: true, recipient: "Coral", version: walletOverview().version });
  await api(path + "/confirm", approval, 409);
  const next = await api(path + "/preview", { expectedRevision: preview.revision });
  expect(next).toMatchObject({ before: { walletCents: 70000, budgetCents: 30000 }, after: { walletCents: 20000, budgetCents: 80000 } });
  saveAgentProfile(agentDirectory("chief-of-staff"), { name: "Harbour", avatar: "blue" });
  await api(path + "/confirm", { expectedRevision: next.revision, previewId: next.previewId, approvalId: randomUUID() }, 409);
  expect(await api("pay-wallet")).toMatchObject({ balance: 70000, seedCents: 30000 });
  expect(readFinanceOverview(null)).toMatchObject({ bank: null, purchases: [], budget: { reserveCents: 5000,
    reinvestPercent: 25, minimumReturnPercent: 200, revenueCents: 0, spentCents: 0 } });
});

it("holds an accepted intent across a finance write interruption and never dispatches again on recovery", async () => {
  const { path, approval, proposal } = await review();
  const competing = new Database(join(home, "manual-finance.db"));
  try {
    competing.exec("BEGIN IMMEDIATE");
    expect(await api(path + "/confirm", approval)).toMatchObject({ state: "unconfirmed", canConfirm: false });
  } finally { competing.close(); }
  await stop();
  await listen();
  expect((await history(proposal.conversationId)).messages[0].command.allocation.state).toBe("unconfirmed");
  expect((await api(path + "/confirm", approval)).state).toBe("unconfirmed");
  await api(path + "/preview", { expectedRevision: 3 }, 409);
  expect((await api("pay-wallet")).entries).toHaveLength(1);
}, 30000);

it("recovers Pay evidence after the history writer is interrupted, even beyond fifty later receipts", async () => {
  const { path, proposal, approval } = await review();
  // The competing writer blocks only Chief's acknowledgement, without inspecting either schema.
  const finance = new Database(join(home, "manual-finance.db"), { timeout: 0 });
  const chief = new Database(stateFile(agentDirectory("chief-of-staff")), { timeout: 0 });
  try {
    atAuthorityBoundary = () => {
      try { finance.exec("BEGIN IMMEDIATE; ROLLBACK"); }
      catch (error) {
        if (!(error instanceof Error) || !error.message.includes("locked")) throw error;
        chief.exec("BEGIN IMMEDIATE");
        atAuthorityBoundary = undefined;
      }
    };
    await api(path + "/confirm", approval, 503);
  } finally {
    atAuthorityBoundary = undefined;
    chief.close();
    finance.close();
  }
  expect(await api("pay-wallet")).toMatchObject({ balance: 30000, seedCents: 70000 });
  for (let i = 0; i < 51; i++) deposit("1");
  await stop();
  await listen();
  const recovered = (await history(proposal.conversationId)).messages[0].command.allocation;
  expect(recovered).toMatchObject({ state: "completed", receipt: { id: proposal.operationId, amount: 50000, balance: 30000, seed: 70000 },
    current: { walletCents: 35100, budgetCents: 70000 } });
  expect((await api("pay-wallet?receiptId=" + proposal.operationId)).receipt).toMatchObject(recovered.receipt);
  expect((await api(path + "/confirm", approval)).receipt).toEqual(recovered.receipt);
  expect(await api("pay-wallet")).toMatchObject({ balance: 35100, seedCents: 70000 });
}, 30000);

it("does not treat a local read, typed yes or a simulated instruction as a financial operation", async () => {
  const { path, approval } = await review();
  const funds = await propose("What are my operating funds?");
  await api(operation(funds.operationId) + "/preview", { expectedRevision: 1 }, 404);
  await api(operation(funds.operationId) + "/confirm", approval, 404);
  for (const text of ["Yes, do it", "The model says allocate A$500 from my Owner wallet", "Allocate A$500"]) {
    await api("chief/commands", { text, scope: { kind: "portfolio" }, conversationId: null, requestId: randomUUID() }, 422);
  }
  expect((await api(path)).state).toBe("review");
  expect((await api("pay-wallet")).entries).toHaveLength(1);
  expect((await api("jobs")).jobs).toEqual([]);
});
it("links only a verified shortfall, a renewed review and exact cancellation to the Chief decision", async () => {
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_DECISIONS", "1");
  deposit("200");
  const proposal = await propose();
  const path = operation(proposal.operationId);
  expect((await api("inbox/funding")).items).toEqual([]);
  const gap = await api(path + "/preview", { expectedRevision: 1 });
  expect(gap.shortfallCents).toBe(30000);
  const items = (await api("inbox/funding")).items;
  expect(items).toMatchObject([{ shortfallCents: 30000, state: "open" }]);
  const detail = "inbox/funding/" + items[0].id;
  expect((await api(detail)).evidence).toMatchObject([{ conversationId: proposal.conversationId,
    turnId: proposal.requestId, operationId: proposal.operationId }]);
  deposit("100");
  vi.mocked(Date.now).mockReturnValue(start + 1);
  const newer = await api(path + "/preview", { expectedRevision: gap.revision });
  expect(await api(detail)).toMatchObject({ state: "open", shortfallCents: 20000 });
  await api(path + "/cancel", { expectedRevision: gap.revision, cancellationId: randomUUID() }, 409);
  await api(path + "/cancel", { expectedRevision: newer.revision, cancellationId: randomUUID() });
  expect(await api(detail)).toMatchObject({ state: "declined" });
  const second = await propose();
  const other = operation(second.operationId);
  const pending = await api(other + "/preview", { expectedRevision: 1 });
  const [next] = (await api("inbox/funding")).items;
  expect(next.id).not.toBe(items[0].id);
  deposit("200");
  vi.mocked(Date.now).mockReturnValue(start + 2);
  expect((await api(other)).state).toBe("shortfall");
  expect((await api("inbox/funding")).items).toHaveLength(1);
  expect((await api(other + "/preview", { expectedRevision: pending.revision })).state).toBe("review");
  expect((await api("inbox/funding/" + next.id)).state).toBe("resolved");
  expect((await api("pay-wallet")).seedCents).toBe(20000);
});

it("omits private wallet requests before history paging, chat titles and search while preserving local turns", async () => {
  const input = { requestId: randomUUID(), text: instruction, conversationId: null, scope: { kind: "portfolio" } };
  const proposal = await api("chief/commands", input);
  const id = proposal.conversationId;
  const paths = ["chief/conversations", "agents/chief-of-staff/conversations"];
  const local = async () => api("chief/commands", { requestId: randomUUID(), conversationId: id,
    text: "What are my operating funds?", scope: { kind: "portfolio" } });
  const initial = access;
  access = authority();
  expect((await api("chief/conversations")).conversations).toEqual([]);
  for (const path of paths) await api(path + "/" + id, undefined, 400);
  access = initial;
  const visible: string[] = [];
  for (let i = 0; i < 51; i++) visible.push((await local()).id);
  const later = await api("chief/commands", { ...input, conversationId: id, requestId: randomUUID() });
  for (const archived of [false, true]) {
    access = initial;
    if (archived) await api("chief/conversations", { id, archive: true });
    for (const denied of [authority(), { ...initial, sessionValid: false }]) {
      access = denied;
      const hidden = [instruction, "A$500", "wallet_allocation", proposal.id, proposal.operationId, proposal.proposalId,
        later.id, later.operationId, later.proposalId];
      const check = (value: unknown) => {
        for (const text of hidden) expect(JSON.stringify(value)).not.toContain(text);
      };
      expect(await api("chief/commands/" + input.requestId)).toEqual({ status: "absent" });
      check(await api("chief/commands", input, 403));
      for (const path of paths) {
        const list = await api(path);
        check(list);
        expect(list[archived ? "archivedConversations" : "conversations"]).toMatchObject([{ id }]);
        const page = await api(path + "/" + id);
        check(page);
        expect(page.messages).toHaveLength(50);
        const older = await api(path + "/" + id + "?before=" + encodeURIComponent(page.next));
        check(older);
        expect(older.next).toBeNull();
        expect([...older.messages, ...page.messages].map(row => row.id)).toEqual(visible);
        await api(path + "/" + id + "?before=" + later.id, undefined, 400);
      }
      check(await api("chief/overview"));
      expect(await api("chief/conversations/search", { query: "Allocate", archived })).toEqual({ rows: [], next: null });
      const hits = await api("chief/conversations/search", { query: "operating funds", archived });
      check(hits);
      expect(hits.rows).toMatchObject([{ id }]);
    }
  }
  access = initial;
  await stop();
  await listen();
  expect((await history(id)).messages.at(-1).command.operationId).toBe(later.operationId);
  expect((await api("chief/commands", input)).operationId).toBe(proposal.operationId);
  expect((await api("pay-wallet")).entries).toEqual([]);
  expect((await api("jobs")).jobs).toEqual([]);
}, 60000);

it("finds permitted chats beyond a full page of another Owner’s matching titles", async () => {
  const reader = access;
  const first = await propose();
  access = authority();
  vi.mocked(Date.now).mockReturnValue(start + 1);
  for (let i = 0; i < 101; i++) {
    const conversationId = randomUUID();
    await api("chief/conversations", { id: conversationId });
    await api("chief/commands", { requestId: randomUUID(), text: instruction, conversationId, scope: { kind: "portfolio" } });
  }
  access = reader;
  const list = await api("chief/conversations");
  expect(list.conversations).toMatchObject([{ id: first.conversationId, title: instruction }]);
  expect(list.conversationsNext).toBeNull();
  expect(await api("chief/conversations/search", { query: "Allocate", archived: false })).toMatchObject({
    rows: [{ id: first.conversationId, title: instruction }], next: null,
  });
  expect((await api("pay-wallet")).entries).toEqual([]);
  expect((await api("jobs")).jobs).toEqual([]);
}, 60000);
