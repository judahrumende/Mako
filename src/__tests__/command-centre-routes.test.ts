import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { initializeAgent } from "../local-config.js";
import { readFinanceOverview, withFinance } from "../manual-finance.js";
import { updateWallet } from "../dashboard/pay-wallet.js";
import { readAgentSnapshot } from "../state/agent-snapshot.js";
import { readUsage, spendingTotals } from "../state/provider-usage.js";
import { dispatchAgentMessage } from "../agent/conversation-dispatch.js";
import { salesSummary, salesOrderHistory } from "../sales.js";
import { communicationEffects } from "../commerce/communication-effects.js";
import { commercialLaunchClock } from "../commerce/commercial-launch-clock.js";
import { workspaceOwnerDecisions } from "../dashboard/chief-service.js";

it("reopens one dated Chief simulation after a lost acknowledgement, a budget change and rollback without effects", async () => {
  const home = mkdtempSync(join(tmpdir(), "mako-463-http-"));
  const id = "chief-of-staff";
  let server: ReturnType<typeof createDashboardServer> | undefined;
  let origin = "";
  async function start() {
    const dashboard = server = createDashboardServer();
    await new Promise<void>(resolve => dashboard.listen(0, "127.0.0.1", resolve));
    const address = dashboard.address();
    if (!address || typeof address === "string") throw Error("Missing dashboard address");
    origin = "http://127.0.0.1:" + address.port;
  }
  async function stop() {
    const running = server;
    if (running) await new Promise<void>(resolve => running.close(() => resolve()));
    server = undefined;
  }
  const original = fetch;
  let outgoing = 0;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== origin) { ++outgoing; throw Error("Unexpected external request"); }
    return original(input, { ...init, redirect: "error" });
  });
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
  try {
    vi.stubEnv("ARCHIPELAGO_HOME", home);
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", undefined);
    vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_LOCAL", "1");
    vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_SIMULATIONS", "1");
    vi.stubEnv("ARCHIPELAGO_KEY_CHIEF_OF_STAFF", "");
    vi.spyOn(Date, "now").mockReturnValue(1798339320000);
    await initializeAgent(id, "Observe only.");
    budget(20000);
    updateWallet({ kind: "issue", holder: "Test Owner" });
    updateWallet({ kind: "deposit", id: "11111111-1111-4111-8111-111111111111", amount: "800",
      detail: "Fixture deposit", confirmed: true, settled: true, seed: 20000, version: null });
    await start();
    const input = { requestId: "22222222-2222-4222-8222-222222222222", conversationId: null, scope: {kind: "portfolio"},
      modelSelection: null, text: "What would happen if I gave you A$500 more?" };
    const saved = "chief/commands/" + input.requestId;
    const before = await api("pay-wallet");
    expect(before).toMatchObject({ seedCents: 20000, balance: 80000 });
    const finance = readFinanceOverview(null);
    const inbox = workspaceOwnerDecisions();
    expect(await api(saved)).toEqual({status:"absent"});
    await api("chief/commands", input);
    await stop();
    await start();
    const receipt = await api(saved);
    expect(receipt).toMatchObject({ requestId: input.requestId, kind: "simulation", status: "accepted",
      currency:"AUD", observedAt: 1798339320000, jobId:null, approvalId:null, rows: [
        {recorded:20000,calculated:70000}, {recorded:5000,calculated:5000}, {recorded:10000,calculated:10000},
        {calculated:null}, {calculated:null}
      ] });
    expect(receipt.output).toContain("Simulation · No changes made");
    expect(await api("chief/commands", input)).toEqual(receipt);
    await api("chief/commands", { ...input, text: "What if I gave you A$750 more?" }, 409);
    await api("chief/commands", { ...input, requestId: "33333333-3333-4333-8333-333333333333",
      conversationId: receipt.conversationId, text: "Yes, do it" }, 422);
    expect(await api("pay-wallet")).toEqual(before);
    expect(readFinanceOverview(null)).toEqual(finance);
    expect(workspaceOwnerDecisions()).toEqual(inbox);
    budget(30000);
    vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_SIMULATIONS", "0");
    vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_LOCAL", "0");
    await stop();
    await start();
    expect(await api(saved)).toEqual(receipt);
    expect(await api("chief/commands", input)).toEqual(receipt);
    const chat = await api("chief/conversations/" + receipt.conversationId);
    expect(chat.messages).toMatchObject([{id:input.requestId, command:receipt, jobId:null, output:receipt.output}]);
    expect(chat.workSession.active).toBe(false);
    expect(await api("pay-wallet")).toMatchObject({seedCents:30000,balance:80000,entries:before.entries});
    expect(await api("jobs")).toMatchObject({jobs:[],partial:[]});
    expect(dispatchAgentMessage(id)).toBeUndefined();
    expect(readAgentSnapshot(id, db => [readUsage(db).attempts, spendingTotals(db,1).lifetime])).toEqual([0,0]);
    expect(salesSummary()).toMatchObject({total:0});
    expect(salesOrderHistory()).toEqual([]);
    expect(communicationEffects()).toEqual([]);
    expect(commercialLaunchClock().launch).toBeNull();
    expect(outgoing).toBe(0);
  } finally {
    await stop();
    vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
    rmSync(home, { recursive:true, force:true });
  }
});
