import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chromium, webkit } from "playwright";
import { createConfiguredAgent, agentDirectory, stateFile } from "../local-config.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { agentOperation } from "../dashboard/agent-operations.js";
import { getAgentDetail } from "../dashboard/agent-service.js";
import { createDashboardServer } from "../dashboard/server.js";

let home: string;
let origin: string;
let server: ReturnType<typeof createDashboardServer>;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "provider-owner-review-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  await createConfiguredAgent({ id: "alpha", name: "Alex", instructions: "Fixture owner review", openRouterKey: "fixture" });
  const db = createDatabase(stateFile(agentDirectory("alpha")));
  try {
    const job = new JobStore(db.raw).enqueue("Fixture owner review");
    db.raw.prepare(`INSERT INTO provider_usage
      (attempt_id,started_at,job_id,purpose,provider,model,status,reserved_cost_nanos,reserved_tokens)
      VALUES (?,?,?,?,?,?,?,?,?)`).run("attempt-1", "2026-12-30T10:11:12.000Z", job,
        "agent_turn", "openrouter", "fixture-model", "unresolved", 20_000_000, 900);
  } finally { db.close(); }
  server = createDashboardServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test server address.");
  origin = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it("records Owner-only reconciliation outcomes without adding provider activity", async () => {
  await expect(agentOperation("alpha", "reconcile", { attemptId: "attempt-1", costNanos: 0 })).resolves.toEqual({ ok: true });
  await expect(agentOperation("alpha", "reconcile", { attemptId: "attempt-1", costNanos: 0 }))
    .rejects.toThrow("No unresolved usage with that attempt ID.");
  const afterDuplicate = await (await fetch(origin + "/api/inbox/provider-usage")).json();
  expect(afterDuplicate.items).toMatchObject([{
    attemptId: "attempt-1", outcome: "confirmed-no-charge", attemptedAt: expect.any(Number),
    reconciliation: expect.stringContaining("confirmed no charge"),
  }]);
  let db = createDatabase(stateFile(agentDirectory("alpha")));
  try {
    expect(db.raw.prepare("SELECT agent_id AS agentId,attempt_id AS attemptId,outcome FROM owner_usage_reconciliations")
      .get()).toEqual({ agentId: "alpha", attemptId: "attempt-1", outcome: "confirmed-no-charge" });
    const jobId = db.raw.prepare("SELECT job_id FROM provider_usage WHERE attempt_id='attempt-1'").pluck().get();
    db.raw.prepare(`INSERT INTO provider_usage
      (attempt_id,started_at,job_id,purpose,provider,model,status,reserved_cost_nanos)
      VALUES (?,?,?,?,?,?,?,?)`).run("attempt-2", "2026-12-30T10:12:12.000Z", jobId,
        "agent_turn", "openrouter", "fixture-model", "unresolved", 30_000_000);
  } finally { db.close(); }
  await expect(agentOperation("alpha", "reconcile", { attemptId: "attempt-2", costNanos: 123_456_789 })).resolves.toEqual({ ok: true });
  db = createDatabase(stateFile(agentDirectory("alpha")));
  let chargeTime: number;
  try {
    chargeTime = db.raw.prepare("SELECT attempted_at FROM owner_usage_reconciliations WHERE attempt_id='attempt-2'").pluck().get() as number;
  } finally { db.close(); }
  const decisions = await (await fetch(origin + "/api/inbox/provider-usage")).json();
  expect(decisions.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ attemptId: "attempt-1", outcome: "confirmed-no-charge",
      reconciliation: expect.stringContaining("confirmed no charge"),
      evidenceNeeded: "No further provider check is needed for this recorded outcome." }),
    expect.objectContaining({ attemptId: "attempt-2", outcome: "confirmed-charge", attemptedAt: chargeTime,
      reconciliation: expect.stringContaining(new Date(chargeTime).toISOString()),
      evidenceNeeded: "No further provider check is needed for this recorded outcome.",
      risk: "The Owner recorded a provider-confirmed charge; this does not assert Job completion." }),
  ]));
  expect((await getAgentDetail("alpha"))?.usageReviews).toEqual(expect.arrayContaining([
    expect.objectContaining({ attemptId: "attempt-1", outcome: "confirmed-no-charge", attemptedAt: expect.any(Number), costNanos: 0 }),
    expect.objectContaining({ attemptId: "attempt-2", outcome: "confirmed-charge", attemptedAt: chargeTime, costNanos: 123_456_789 }),
  ]));
  await expect(agentOperation("alpha", "reconcile", { attemptId: "attempt-1", costNanos: -1 }))
    .rejects.toThrow("Enter the confirmed charge as integer USD nanos.");
  await expect(agentOperation("alpha", "reconcile", { attemptId: "missing-attempt", costNanos: 1 }))
    .rejects.toThrow("No unresolved usage with that attempt ID.");
  db = createDatabase(stateFile(agentDirectory("alpha")));
  try {
    expect(db.raw.prepare("SELECT attempt_id AS attemptId,outcome FROM owner_usage_reconciliations ORDER BY attempt_id")
      .all()).toEqual([
      { attemptId: "attempt-1", outcome: "confirmed-no-charge" },
      { attemptId: "attempt-2", outcome: "confirmed-charge" },
      { attemptId: "missing-attempt", outcome: "identity-mismatch" },
    ]);
    expect(db.raw.prepare("SELECT COUNT(*) AS count FROM provider_usage WHERE attempt_id='missing-attempt'").get())
      .toEqual({ count: 0 });
  } finally { db.close(); }
});

it("shows exact unknown evidence in the narrow Inbox in both themes and keeps its existing action keyboard reachable", async () => {
  const response = await fetch(origin + "/api/inbox/provider-usage");
  expect(response.status).toBe(200);
  const data = await response.json();
  expect(data.items).toMatchObject([{
    cause: "provider-usage-unverified", attemptId: "attempt-1", jobId: expect.any(String),
    reservation: expect.stringContaining("USD 0.02"), reconciliation: "Not yet checked by the Owner.",
    action: { href: "/agents/alpha?tab=jobs#reviews" },
  }]);
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
      await page.goto(origin + "/inbox?group=charges");
      for (const theme of ["light", "dark"]) {
        await page.evaluate(value => window.archipelagoTheme.setPreference(value), theme);
        await page.getByText("Provider usage · Alex · unverified", { exact: true }).waitFor();
        await page.getByText(/Job .+ · Attempt attempt-1 · openrouter · Started/).waitFor();
        await page.getByText("Not yet checked by the Owner.", { exact: true }).waitFor();
        await page.getByText(/Up to USD 0\.020000000 was reserved/).waitFor();
        await page.getByText(/Check the provider usage for this exact attempt/).waitFor();
        expect(await page.locator("html").getAttribute("data-theme")).toBe(theme);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
        const action = page.getByRole("link", { name: /Provider usage · Alex/ });
        await action.focus();
        await page.keyboard.press("Enter");
        await page.waitForURL(origin + "/agents/alpha?tab=jobs#reviews");
        if (theme === "light") await page.goto(origin + "/inbox?group=charges");
      }
      await page.close();
    } finally { await browser.close(); }
  }
});

it("keeps the confirmed Owner result visible in the existing Job usage review", async () => {
  await expect(agentOperation("alpha", "reconcile", { attemptId: "attempt-1", costNanos: 0 })).resolves.toEqual({ ok: true });
  const db = createDatabase(stateFile(agentDirectory("alpha")));
  try {
    const jobId = db.raw.prepare("SELECT job_id FROM provider_usage WHERE attempt_id='attempt-1'").pluck().get();
    db.raw.prepare(`INSERT INTO provider_usage
      (attempt_id,started_at,job_id,purpose,provider,model,status,reserved_cost_nanos)
      VALUES (?,?,?,?,?,?,?,?)`).run("attempt-2", "2026-12-30T10:12:12.000Z", jobId,
        "agent_turn", "openrouter", "fixture-model", "unresolved", 30_000_000);
  } finally { db.close(); }
  await expect(agentOperation("alpha", "reconcile", { attemptId: "attempt-2", costNanos: 123_456_789 })).resolves.toEqual({ ok: true });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
    await page.goto(origin + "/agents/alpha?tab=jobs#reviews");
    await page.getByText("Owner recorded a provider-confirmed no-charge result.", { exact: true }).waitFor();
    await page.getByText("Owner recorded a provider-confirmed charge: USD 0.123456789.", { exact: true }).waitFor();
    expect(await page.getByText(/Checked .+ AWST/).count()).toBe(2);
    expect(await page.getByRole("button", { name: "Check charge" }).count()).toBe(0);
    await page.close();
  } finally { await browser.close(); }
});
