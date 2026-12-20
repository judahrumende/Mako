import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { agentDirectory, createConfiguredAgent, stateFile } from "../local-config.js";
import { withFinance } from "../manual-finance.js";

const home = mkdtempSync(join(tmpdir(), "archipelago-profile-"));
let server: ReturnType<typeof createDashboardServer>;
let origin: string;

beforeAll(async () => {
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
  for (const [id, name] of [["chief-of-staff", "Coral"], ["ledger", "Ledger"]] as const) {
    await createConfiguredAgent({ id, name, instructions: "PRIVATE_INSTRUCTIONS", openRouterKey: "PRIVATE_KEY" });
  }
  server = createDashboardServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  origin = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const profile = (id: string, options?: RequestInit) => fetch(`${origin}/api/agents/${id}/profile`, options);

it("shows the Chief's team without exposing other agents or instructions on a Worker profile", async () => {
  const chief = await profile("chief-of-staff");
  expect(chief.status).toBe(200);
  const data = await chief.json();
  expect(data).toMatchObject({ name: "Coral", fleet: { workers: [{ id: "ledger", name: "Ledger" }] } });
  expect(JSON.stringify(data)).not.toContain("PRIVATE_");
  const worker = await (await profile("ledger")).json();
  expect(worker).toMatchObject({ name: "Ledger", fleet: null, story: null });
  expect(JSON.stringify(worker)).not.toMatch(/PRIVATE_|Coral/);
  expect((await profile("absent")).status).toBe(404);
});

it("keeps a Worker's receipts separate from fleet receipts and excludes reversals", async () => {
  withFinance(finance => {
    const receipt = { agent: "ledger", receivedAt: Date.now(), amountCents: 3000 };
    finance.confirm({ ...receipt, reference: "AP001", statementId: "bank-1" });
    finance.confirm({ ...receipt, reference: "AP002", statementId: "bank-2", amountCents: 9000 });
    finance.reverse("AP002", "ledger", "Refund issued");
    finance.confirm({ ...receipt, agent: "chief-of-staff", reference: "AP003", statementId: "bank-3", amountCents: 1200 });
  });
  expect((await (await profile("ledger")).json()).finance?.ledger?.revenueCents).toBe(3000);
  expect((await (await profile("chief-of-staff")).json()).finance?.ledger?.revenueCents).toBe(4200);
});

it("saves a Worker identity locally and rejects foreign origins and invalid avatars", async () => {
  const save = (source: string, avatar: string) => profile("ledger", {
    method: "POST", headers: { Origin: source, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Accounts", avatar, instructions: "Changed instructions" }),
  });
  expect((await save("https://example.org", "ink")).status).toBe(403);
  expect((await save(origin, "bad")).status).toBe(400);
  expect((await save(origin, "sage")).status).toBe(200);
  const data = await (await profile("chief-of-staff")).json();
  expect(data.fleet.workers).toMatchObject([{ id: "ledger", name: "Accounts", avatar: "sage" }]);
});

it("counts helper tokens once, keeps Worker usage separate, and includes peaks before the chart", async () => {
  const db = new Database(stateFile(agentDirectory("ledger")));
  const today = new Date().toISOString();
  try {
    const insert = db.prepare(`INSERT INTO provider_usage
      (attempt_id, started_at, purpose, provider, model, status, input_tokens, output_tokens)
      VALUES (?, ?, ?, ?, 'recorded-model', 'actual', ?, ?)`);
    insert.run("old", "2020-06-11T00:00:00Z", "agent_turn", "openai", 800, 100);
    insert.run("plan", today, "agent_turn", "chatgpt", 21, 14);
    insert.run("helper", today, "subagent", "openai", 6, 9);
    insert.run("partial", today, "agent_turn", "openai", null, null);
    insert.run("total-only", today, "agent_turn", "openai", null, null);
    db.prepare("UPDATE provider_usage SET reported_total_tokens = 20 WHERE attempt_id = 'total-only'").run();
  } finally { db.close(); }
  const data = await (await profile("ledger")).json();
  expect(data.usage).toMatchObject({
    lifetime: 970, last30: 70, partial: true, peak: { date: "2020-06-11", total: 900 },
    days: [{ date: today.slice(0, 10), total: 70, partial: true }],
  });
  expect((await (await profile("chief-of-staff")).json()).usage.lifetime).toBe(0);
});

it("keeps an older approved procedure distinct from the current catalog", async () => {
  await createConfiguredAgent({ id: "archive", name: "Archive", instructions: "PRIVATE_INSTRUCTIONS", openRouterKey: "fixture",
    businessAssignment: { method: 1, plan: 1, revision: "earlier", lessons: [], workerCapUsdCents: 100,
      procedure: "Method 1: Archive checks. Plan 1: Verify records.\nApproved customer price: AUD 25.00\n1. audit: Verify records. Check: PRIVATE_CHECK" } });
  const data = await (await profile("archive")).json();
  expect(data.story).toMatchObject({ label: "Archive checks", price: "AUD 25.00" });
  expect(data.story.steps).toContainEqual(expect.objectContaining({ title: "Audit", detail: "Verify records." }));
  expect(JSON.stringify(data)).not.toMatch(/Subscription tools|PRIVATE_CHECK|PRIVATE_INSTRUCTIONS/);
});
