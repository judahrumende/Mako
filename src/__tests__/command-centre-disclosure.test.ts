import { portfolioCommand } from "../conversations/command-portfolio.js";
import { reconcileVentures } from "../commerce/ventures.js";
import { operatingFundsSimulation } from "../conversations/command-simulation.js";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { createDashboardServer } from "../dashboard/server.js";
import { submitChiefCommand } from "../conversations/command-records.js";
import { answerFinanceQuestion } from "../conversations/command-finance.js";
import { operationStore } from "../commerce/commercial-store.js";
import { recordOwnerReceipt } from "../commerce/owner-progress.js";
import { growthAccounting } from "../growth-accounting.js";
import { growthCostFingerprint } from "../growth-cost-sources.js";
import { withFinanceDatabase, withFinance } from "../manual-finance.js";

const now = Date.parse("2026-12-27T02:42:00.000Z");
let home: string, origin: string, server: ReturnType<typeof createDashboardServer>;
const outbound = vi.fn(() => { throw Error("Unexpected outbound request"); });
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "mako-disclosure-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", undefined);
  for (const flag of ["LOCAL", "EVIDENCE", "FINANCE"]) vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_" + flag, "1");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  const network = fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, options?: RequestInit) => {
    if (new URL(input instanceof Request ? input.url : String(input)).origin !== origin) return outbound();
    return network(input, { ...options, redirect: "error" });
  });
  await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Fixture", openRouterKey: "fixture" });
  server = createDashboardServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing test address");
  origin = "http://127.0.0.1:" + address.port;
});
afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(home, { recursive: true, force: true });
  expect(outbound).not.toHaveBeenCalled();
});
const budget = (seedCents: number) => withFinance(store => store.saveBudget({
  seedCents, reserveCents: 5000, reinvestPercent: 0, minimumReturnPercent: 200,
}));
async function api(path: string, status = 200, body?: unknown) {
  const response = await fetch(origin + "/api/" + path, body === undefined ? {} : {
    method: "POST", headers: { origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await response.json();
  expect(response.status, JSON.stringify(data)).toBe(status);
  return data;
}
function ask(text = "What are my operating funds?") {
  return api("chief/commands", 200, { requestId: randomUUID(), conversationId: null,
    text, scope: { kind: "portfolio" }, modelSelection: null });
}
function source(turn: { requestId: string; conversationId: string; operationId: string }, id = "budget", row = "seed") {
  const search = new URLSearchParams({ conversationId: turn.conversationId, operationId: turn.operationId, row });
  return "chief/commands/" + turn.requestId + "/sources/" + id + "?" + search;
}

it("opens the dated budget behind a saved answer without changing the chat, Pay or Jobs", async () => {
  budget(20_000);
  const turn = await ask();
  const before = await api("pay-wallet");
  const inspect = await api(source(turn));
  expect(inspect).toMatchObject({
    source: { kind: "finance", revision: turn.sources[0].revision, observedAt: now, availability: "current" },
    claim: { key: "seed", recorded: 20_000, currency: "AUD" }, href: "/finance?tab=overview", freshness: "current",
  });
  expect(JSON.stringify(inspect)).not.toContain(turn.text);
  expect((await api("chief/conversations/" + turn.conversationId)).messages).toMatchObject([{ command: turn }]);
  expect(await api("pay-wallet")).toEqual(before);
  expect(await api("jobs")).toMatchObject({ jobs: [] });
});

it("dates stale evidence and shows a changed budget separately without refreshing the frozen answer", async () => {
  budget(20_000);
  const turn = await ask();
  vi.setSystemTime(now + 60_001);
  expect(await api(source(turn))).toMatchObject({ freshness: "stale", claim: { recorded: 20_000 } });
  budget(30_000);
  expect(await api(source(turn))).toMatchObject({ freshness: "changed", claim: { recorded: 20_000 },
    latest: { claim: { recorded: 30_000 }, source: { observedAt: now + 60_001 } } });
  expect(await api("chief/commands/" + turn.requestId)).toEqual(turn);
  const absent = await api(source({ ...turn, requestId: randomUUID() }), 404);
  for (const path of [source({ ...turn, operationId: randomUUID() }), source({ ...turn, conversationId: randomUUID() }),
    source(turn, "payouts"), source(turn, "budget", "reserve"), source(turn) + "&row=seed"]) {
    expect(await api(path, 404)).toEqual(absent);
  }
  await api(source(turn), 405, {});
  const denied = await fetch(origin + "/api/" + source(turn), { headers: { origin: "https://unrelated.invalid" } });
  expect(denied.status).toBe(403);
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_EVIDENCE", "0");
  expect(await api(source(turn), 404)).toEqual(absent);
  expect(await api("pay-wallet")).toMatchObject({ seedCents: 30_000, entries: [] });
  expect(await api("jobs")).toMatchObject({ jobs: [] });
});

it("keeps the A$420 report and discloses the A$320 correction from an independent reversal", async () => {
  const launch = now - 86_400_000;
  operationStore(true, db => {
    db.prepare("INSERT INTO operation(id,launch,enabled,revision,binding,lastCheck,report) VALUES(1,?,0,1,'fixture',NULL,NULL)").run(launch);
    db.exec("CREATE TABLE commercial_launch(id INTEGER PRIMARY KEY, at INTEGER, revision INTEGER)");
    db.prepare("INSERT INTO commercial_launch VALUES(1,?,1)").run(launch);
  });
  budget(20_000);
  withFinanceDatabase((db, finance) => {
    const ledger = growthAccounting(db);
    for (const reference of ["FIRST", "SECOND"]) {
      finance.confirm({ reference, agent: "chief-of-staff", statementId: "private-bank-" + reference,
        amountCents: 100_000, receivedAt: launch });
      ledger.accept({ reference, customerId: "private-buyer-" + reference, evidence: "Accepted", kind: "audit",
        period: null, acceptedAt: launch, deliveryCostCents: 0, gstCents: 0 });
    }
    ledger.reconcile({ evidence: "Costs checked", cashExpensesCents: 0, laborCents: 0, holdsCents: 0,
      otherCommitmentsCents: 0, reconciledAt: now, sourceFingerprint: growthCostFingerprint()!, usdRateCents: 160 });
  });
  for (const [reference, cents] of [["FIRST", 32_000], ["SECOND", 10_000]] as const) {
    recordOwnerReceipt(launch, { reference, statementId: "private-payout-" + reference, cents, confirmed: true });
  }
  const report = () => submitChiefCommand({ requestId: randomUUID(), conversationId: null, scope: { kind: "portfolio" },
    text: "What have I earned, what can I spend and what have I actually received?", modelSelection: null }, answerFinanceQuestion);
  const original = report();
  expect(original.output).toContain("A$420.00");
  vi.setSystemTime(now + 30_000);
  withFinance(finance => finance.reverse("SECOND", "chief-of-staff", "private-refund"));
  vi.setSystemTime(now + 60_000);
  const path = source(original, "payouts", "ownerReceipts");
  const evidence = await api(path);
  expect(evidence).toMatchObject({ freshness: "corrected", claim: { recorded: 42_000 },
    correction: { recorded: 32_000, at: now + 30_000 }, href: "/finance?tab=goals" });
  expect(JSON.stringify(evidence)).not.toMatch(/private-|FIRST|SECOND/i);
  expect(await api(path)).toEqual(evidence);
  expect((await api("chief/conversations/" + original.conversationId)).messages).toMatchObject([{ command: original }]);
  expect(report().output).toContain("A$320.00");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_FINANCE", "0");
  expect(await api(path, 404)).toEqual({ error: "This evidence is unavailable." });
  expect(await api("jobs")).toMatchObject({ jobs: [] });
});

it("explains simulation arithmetic, policy and evidence gaps without trusting source prose or links", async () => {
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_SIMULATIONS", "1");
  budget(20_000);
  const turn = submitChiefCommand({ requestId: randomUUID(), conversationId: null, scope: { kind: "portfolio" },
    text: "What would happen if I gave you A$500 more?", modelSelection: null }, (request, at) => {
    const result = operatingFundsSimulation(request, at)!;
    return { ...result, sources: result.sources.map(ref => ({ ...ref, detail: "private-customer", href: "https://private.invalid" })) };
  });
  const seed = await api(source(turn));
  expect(seed).toMatchObject({ claim: { recorded: 20_000, calculated: 70_000, additionalOperatingCents: 50_000 } });
  expect(JSON.stringify(seed)).not.toContain("private");
  expect(await api(source(turn, "pilot", "pilotCeiling"))).toMatchObject({
    source: { kind: "policy", revision: "initial-pilot-10000-aud-cents", availability: "assumption" }, claim: { recorded: 10_000 } });
  expect(await api(source(turn, "demand", "additionalProfit"))).toMatchObject({ freshness: "unknown",
    claim: { calculated: null, reason: "insufficient_demand_evidence" }, source: { observedAt: null, revision: null } });
  budget(30_000);
  expect(await api(source(turn))).toMatchObject({ freshness: "changed", recalculate: true,
    claim: { calculated: 70_000 }, latest: { claim: { recorded: 30_000 } } });
  expect((await api("chief/conversations/" + turn.conversationId)).messages).toHaveLength(1);
  expect(await api("pay-wallet")).toMatchObject({ seedCents: 30_000, entries: [] });
});

it("returns only the selected Business assessment and rechecks its visibility", async () => {
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_PORTFOLIO", "1");
  reconcileVentures(["north", "south"].map(key => ({
    key, name: key, brief: "private", startedAt: now - 14 * 86_400_000,
    exposure: 10, netCents: 100_000, pending: false, completed: false, priority: 1, evidence: "private",
  })), now);
  const turn = submitChiefCommand({ requestId: randomUUID(), conversationId: null, scope: { kind: "portfolio" },
    text: "Which Businesses qualify?", modelSelection: null }, portfolioCommand);
  const [first, second] = turn.rows;
  const path = source(turn, "portfolio", String(first.key));
  const evidence = await api(path);
  expect(evidence).toMatchObject({ claim: { key: first.key, calculated: null, reason: "missing_trading_days" },
    source: { kind: "portfolio", revision: first.revision } });
  expect(JSON.stringify(evidence)).not.toContain(String(second.key));
  expect(JSON.stringify(evidence)).not.toContain("private");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_PORTFOLIO", "0");
  expect(await api(path, 404)).toEqual({ error: "This evidence is unavailable." });
});

it("opens only the saved Business claim while its exact context is still available", async () => {
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_PORTFOLIO", "1");
  const inputs = ["north", "south"].map(key => ({
    key, name: key, brief: "private", startedAt: now - 14 * 86_400_000,
    exposure: 10, netCents: 100_000, pending: false, completed: false, priority: 1, evidence: "private",
  }));
  reconcileVentures(inputs, now);
  const { businesses } = await api("chief/context");
  const [, north, south] = businesses;
  const { scope, contextRevision } = north;
  const turn = await api("chief/commands", 200, { requestId: randomUUID(), conversationId: null,
    scope, contextRevision, text: "Which Businesses qualify?", modelSelection: null });
  expect(turn.rows).toMatchObject([{ key: scope.businessId }]);
  const path = source(turn, "portfolio", scope.businessId);
  const evidence = await api(path);
  expect(evidence).toMatchObject({ claim: { key: scope.businessId, calculated: null },
    source: { kind: "portfolio", revision: turn.rows[0].revision } });
  expect(JSON.stringify(evidence)).not.toContain(south.scope.businessId);
  expect(JSON.stringify(evidence)).not.toContain("private");
  const unavailable = { error: "This evidence is unavailable." };
  expect(await api(source(turn, "portfolio", south.scope.businessId), 404)).toEqual(unavailable);
  reconcileVentures(inputs.map(input => ({ ...input, netCents: 40_000 })), now + 1000);
  expect(await api(path, 404)).toEqual(unavailable);
  reconcileVentures(inputs.slice(1), now + 2000);
  expect(await api(path, 404)).toEqual(unavailable);
  expect(await api("chief/commands/" + turn.requestId)).toEqual(turn);
  expect(await api("jobs")).toMatchObject({ jobs: [] });
});

it("binds each comparison to its own addition on the same saved operating budget", async () => {
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_SIMULATIONS", "1");
  budget(20_000);
  const turn = submitChiefCommand({ requestId: randomUUID(), conversationId: null, scope: { kind: "portfolio" },
    text: "Compare A$250 and A$500", modelSelection: null }, (request, at) => {
    const baseline = operatingFundsSimulation({ ...request, text: "What if I gave you A$250 more?" }, at)!;
    const alternatives = [{ additionalCents: 25_000, resultingCents: 45_000 }, { additionalCents: 50_000, resultingCents: 70_000 }];
    return { ...baseline, alternatives, assumptions: { preservePermissions: true },
      rows: [...alternatives.map((option, i) => ({ key: "option-" + i, recorded: 20_000,
        calculated: option.resultingCents, source: "budget" })), ...baseline.rows.slice(1)] };
  });
  expect(await api(source(turn, "budget", "option-1"))).toMatchObject({
    claim: { key: "option-1", recorded: 20_000, calculated: 70_000, additionalOperatingCents: 50_000 },
  });
  expect(await api(source(turn, "budget", "reserve"))).toMatchObject({ claim: { recorded: 5000 } });
});
