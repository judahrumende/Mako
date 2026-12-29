import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { initializeAgent } from "../local-config.js";
import { readFinanceOverview, withFinance } from "../manual-finance.js";
import { updateWallet } from "../dashboard/pay-wallet.js";
import { readAgentSnapshot } from "../state/agent-snapshot.js";
import { readUsage, spendingTotals } from "../state/provider-usage.js";
import { dispatchAgentMessage } from "../agent/conversation-dispatch.js";
import { communicationEffects } from "../commerce/communication-effects.js";
import { commercialLaunchClock } from "../commerce/commercial-launch-clock.js";
import { workspaceOwnerDecisions } from "../dashboard/chief-service.js";

const chief = "chief-of-staff";
let home: string, origin: string;
let server: ReturnType<typeof createDashboardServer>;
const outgoing: string[] = [];

async function start() {
  server = createDashboardServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing dashboard address");
  origin = "http://127.0.0.1:" + address.port;
}

async function stop() {
  await new Promise<void>(resolve => server.close(() => resolve()));
}

async function api(path: string, body?: unknown, status = 200) {
  const response = await fetch(origin + "/api/" + path, body ? {
    method: "POST", headers: { origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
  } : {});
  const data = await response.json();
  expect(response.status, JSON.stringify(data)).toBe(status);
  return data;
}

function budget(seedCents: number) {
  withFinance(f => f.saveBudget({ seedCents, reserveCents: 5000, reinvestPercent: 25, minimumReturnPercent: 200 }));
}

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "mako-comparison-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", undefined);
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_LOCAL", "1");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_SIMULATIONS", "1");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_COMPARISONS", "1");
  vi.stubEnv("ARCHIPELAGO_KEY_CHIEF_OF_STAFF", "");
  vi.spyOn(Date, "now").mockReturnValue(1798339320000);
  const original = fetch;
  outgoing.length = 0;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== origin) { outgoing.push(url.hostname); throw Error("Unexpected external request"); }
    return original(input, { ...init, redirect: "error" });
  });
  await initializeAgent(chief, "Observe only.");
  budget(20000);
  updateWallet({ kind: "issue", holder: "Test Owner" });
  updateWallet({ kind: "deposit", id: "11111111-1111-4111-8111-111111111111", amount: "800",
    detail: "Fixture deposit", confirmed: true, settled: true, seed: 20000, version: null });
  await start();
});

afterEach(async () => {
  await stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
  expect(outgoing).toEqual([]);
});

const commands = "chief/commands";
function question(text: string, conversationId: string | null = null, referenceId?: string) {
  return { requestId: randomUUID(), conversationId, scope: { kind: "portfolio" }, modelSelection: null, text, referenceId };
}
const initial = () => api(commands, question("What would happen if I gave you A$500 more?"));

it("reopens a linked A$750 follow-up against the original A$200 after a budget change and lost acknowledgement", async () => {
  const original = await initial();
  expect(original).toMatchObject({ kind: "simulation", rows: [
    { recorded: 20000, calculated: 70000 }, { recorded: 5000, calculated: 5000 }, { recorded: 10000 }, {}, {},
  ] });
  budget(30000);
  const wallet = await api("pay-wallet");
  const finance = readFinanceOverview(null);
  const inbox = workspaceOwnerDecisions();
  const followUp = question("What about A$750?", original.conversationId);
  await api(commands, followUp);
  await stop();
  await start();
  const linked = await api(commands + "/" + followUp.requestId);
  expect(linked).toMatchObject({ kind: "simulation", baselineId: original.requestId, parentRequestId: original.requestId,
    jobId: null, approvalId: null, assumptions: { additionalOperatingCents: 75000, preservePermissions: true },
    rows: [{ recorded: 20000, calculated: 95000 }, { recorded: 5000, calculated: 5000 }, { recorded: 10000, calculated: 10000 },
      { calculated: null, reason: "insufficient_demand_evidence" }, { calculated: null, reason: "insufficient_payout_evidence" }] });
  expect(linked.sources[0].revision).toBe(original.sources[0].revision);
  expect(linked.output).toContain("A$200 → A$950");
  expect(linked.output).not.toContain("A$700");
  expect(await api(commands, followUp)).toEqual(linked);
  const chat = await api("chief/conversations/" + original.conversationId);
  expect(chat.messages).toMatchObject([{ command: original }, { command: linked }]);
  expect(chat.workSession.active).toBe(false);
  expect(await api("pay-wallet")).toEqual(wallet);
  expect(readFinanceOverview(null)).toEqual(finance);
  expect(workspaceOwnerDecisions()).toEqual(inbox);
  expect(await api("jobs")).toMatchObject({ jobs: [], partial: [] });
  expect(dispatchAgentMessage(chief)).toBeUndefined();
  expect(readAgentSnapshot(chief, db => [readUsage(db).attempts, spendingTotals(db, 1).lifetime])).toEqual([0, 0]);
  expect(communicationEffects()).toEqual([]);
  expect(commercialLaunchClock().launch).toBeNull();
});

it("compares each alternative to the same seed, preserving order and the original dated evidence", async () => {
  const original = await initial();
  const id = original.conversationId;
  await api(commands, question("What about A$750?", id));
  budget(30000);
  vi.mocked(Date.now).mockReturnValue(1798339440000);
  const comparison = await api(commands, question("Compare A$250, A$500 and A$1,000", id));
  expect(comparison).toMatchObject({ baselineId: original.requestId, baselineObservedAt: 1798339320000,
    observedAt: 1798339440000, alternatives: [
      { additionalCents: 25000, resultingCents: 45000 }, { additionalCents: 50000, resultingCents: 70000 },
      { additionalCents: 100000, resultingCents: 120000 },
    ], jobId: null, approvalId: null });
  expect(comparison.sources[0]).toMatchObject({ revision: original.sources[0].revision, observedAt: original.observedAt });
  expect(comparison.sources[0].detail).toContain("A$200 + A$1,000 = A$1,200");
  expect(comparison.sources[1]).toMatchObject({ id: "pilot", availability: "assumption",
    detail: expect.stringMatching(/assum.*initial pilot.*lifetime.*A\$100.*unknown/i) });
  expect(comparison.rows).toContainEqual(expect.objectContaining({ key: "pilotCeiling", label: "Pilot ceiling (assumption)" }));
  expect(comparison.output).toContain("A$200 → A$450");
  expect(comparison.output).toContain("Additional profit · Unknown");
  expect(comparison.assumptions.additionalOperatingCents).toBeUndefined();
  expect(await api(commands + "/" + original.requestId)).toEqual(original);
  const ambiguous = await api(commands, question("What about A$900?", id), 422);
  expect(ambiguous.message).toMatch(/which simulation/i);
  const selected = await api(commands, question("What about A$900?", id, original.requestId));
  expect(selected.rows[0]).toMatchObject({ recorded: 20000, calculated: 110000 });
  expect(selected.assumptions.additionalOperatingCents).toEqual(90000);
  await api(commands, question("Yes, do it", id, comparison.requestId), 422);
  expect(await api("pay-wallet")).toMatchObject({ seedCents: 30000, balance: 80000 });
});

it("edits a hypothetical reserve, follows that exact scenario and rejects mismatched or stale references", async () => {
  const original = await initial();
  const id = original.conversationId;
  const pay = await api("pay-wallet");
  const finance = readFinanceOverview(null);
  const revision = question("Recalculate with A$750 more and a protected reserve of A$60.", id, original.requestId);
  const edited = await api(commands, revision);
  expect(edited).toMatchObject({ baselineId: original.requestId, parentRequestId: original.requestId,
    changedInputs: ["additionalOperatingCents", "reserveCents"], assumptions: { reserveCents: 6000, additionalOperatingCents: 75000 },
    rows: [{ recorded: 20000, calculated: 95000 }, { recorded: 5000, calculated: 6000 }, { calculated: 10000 },
      { calculated: null }, { calculated: null }] });
  expect(edited.output).toContain("A$50 → A$60");
  expect(edited.output).toContain("A$500 → A$750");
  const linked = await api(commands, question("What about A$250?", id, edited.requestId));
  expect(linked).toMatchObject({ baselineId: original.requestId, parentRequestId: edited.requestId,
    changedInputs: ["additionalOperatingCents"], assumptions: { reserveCents: 6000, additionalOperatingCents: 25000 } });
  expect(linked.rows[0]).toMatchObject({ recorded: 20000, calculated: 45000 });
  expect(linked.rows[1]).toMatchObject({ recorded: 5000, calculated: 6000 });
  expect(linked.output).not.toContain("A$50 unchanged");
  const other = randomUUID();
  await api("chief/conversations", { id: other });
  await api(commands, question("What about A$750?", other, original.requestId), 422);
  await api(commands, { ...revision, referenceId: edited.requestId }, 409);
  await api(commands, question("Recalculate with A$0 more and a protected reserve of A$5.", id, original.requestId), 422);
  await api(commands, question("Recalculate with A$1 more and a protected reserve of A$500.", id, original.requestId), 422);
  await api(commands, question("What about A$1.123?", id, original.requestId), 422);
  await api(commands, { ...revision, requestId: randomUUID(), approvalId: randomUUID() }, 400);
  await api(commands, question("Yes, do it", id, original.requestId), 422);
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_COMPARISONS", "0");
  await api(commands, { ...revision, requestId: randomUUID() }, 422);
  expect(await api(commands, revision)).toEqual(edited);
  expect(await api(commands + "/" + original.requestId)).toEqual(original);
  expect((await api("chief/conversations/" + id)).messages).toHaveLength(3);
  expect(await api("pay-wallet")).toEqual(pay);
  expect(readFinanceOverview(null)).toEqual(finance);
  expect(await api("jobs")).toMatchObject({ jobs: [] });
});

it("keeps comparisons and follow-ups out of provider Jobs even after rollout is disabled", async () => {
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_COMPARISONS", "0");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_SIMULATIONS", "0");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_LOCAL", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", origin + "/unexpected");
  for (const text of ["What would happen if I gave you A$500 more?", "What about A$750?",
    "Compare A$250, A$500 and A$1,000", "Recalculate with A$750 more and a protected reserve of A$60."]) {
    await api("chief/conversations/messages", { id: randomUUID(), text }, 400);
  }
  expect(await api("jobs")).toMatchObject({ jobs: [] });
  expect(dispatchAgentMessage(chief)).toBeUndefined();
});

it("preserves a target amount, asks between independent baselines and never dispatches an acknowledgement", async () => {
  const original = await api(commands, question("What if we raised the budget to A$700?"));
  const id = original.conversationId;
  const target = await api(commands, question("What about A$750?", id));
  expect(target).toMatchObject({ mode: "to", assumptions: { additionalOperatingCents: 55000 } });
  expect(target.rows[0]).toMatchObject({ recorded: 20000, calculated: 75000 });
  budget(30000);
  await api(commands, question("What if I gave you A$200 more?", id));
  const comparison = question("Compare A$250 and A$500", id);
  expect(await api(commands, comparison, 422)).toMatchObject({ code: "clarify" });
  const first = await api(commands, { ...comparison, referenceId: original.requestId });
  expect(first.alternatives).toMatchObject([{ resultingCents: 45000 }, { resultingCents: 70000 }]);
  await api(commands, question("Yes, do it", id), 422);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", origin + "/unexpected");
  await api("chief/conversations/" + id + "/messages", { id: randomUUID(), text: "Yes, do it" }, 400);
  expect(await api("jobs")).toMatchObject({ jobs: [] });
  expect(await api("pay-wallet")).toMatchObject({ seedCents: 30000, balance: 80000 });
});

it("keeps a follow-up in the current automatic chat even when none of its topic words match", async () => {
  const original = await initial();
  const followUp = { ...question("What about A$750?"), contextConversationId: original.conversationId };
  const linked = await api(commands, followUp);
  expect(linked).toMatchObject({ conversationId: original.conversationId, parentRequestId: original.requestId });
  const compare = { ...question("Compare A$250 and A$500"), contextConversationId: original.conversationId };
  const result = await api(commands, compare);
  expect(result).toMatchObject({ conversationId: original.conversationId, baselineId: original.requestId });
  expect(result.alternatives).toMatchObject([{ resultingCents: 45000 }, { resultingCents: 70000 }]);
  vi.mocked(Date.now).mockReturnValue(1798350120000);
  await api(commands, { ...followUp, requestId: randomUUID() }, 422);
  expect(await api(commands, followUp)).toEqual(linked);
});
