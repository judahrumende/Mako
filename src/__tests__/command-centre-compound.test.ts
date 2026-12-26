import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { createDashboardServer } from "../dashboard/server.js";
import { withFinance } from "../manual-finance.js";

let home: string, origin: string, server: ReturnType<typeof createDashboardServer>;
const scope = { kind: "portfolio" };
const command = (text: string, conversationId: string | null = null) =>
  ({ requestId: randomUUID(), conversationId, scope, text, modelSelection: null });
const external = vi.fn(() => { throw Error("Unexpected external request"); });

async function open() {
  server = createDashboardServer();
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
  await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Fixture", openRouterKey: "fixture" });
  withFinance(store => store.saveBudget({ seedCents: 20000, reserveCents: 5000, reinvestPercent: 25, minimumReturnPercent: 200 }));
  await open();
});
afterEach(async () => {
  if (server?.listening) await close();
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
