import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { createDashboardServer } from "../dashboard/server.js";
import { updateWallet, walletOverview } from "../dashboard/pay-wallet.js";
import { withFinance } from "../manual-finance.js";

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
async function listen() {
  server = createDashboardServer({ allocationAuthority: {
    read: request => request.headers.cookie === cookie ? access : undefined,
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
