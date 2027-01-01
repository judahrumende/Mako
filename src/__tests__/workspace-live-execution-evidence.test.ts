import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { chromium, webkit } from "playwright";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent, stateFile } from "../local-config.js";
import { createDashboardServer } from "../dashboard/server.js";
import { submitAgentMessage, updateAgentConversation } from "../conversations/conversation-admission.js";
import { beginFileOperation, finishFileOperation } from "../state/conversation-files.js";
import { recordChiefActivity } from "../state/chief-activity.js";
import { JobStore } from "../state/jobs.js";

it("keeps scoped Job evidence, keyboard focus, and last confirmed time across Jobs refresh failures", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "workspace-live-job-evidence-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  const actualFetch = fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "127.0.0.1") throw new Error("Unexpected outbound request.");
    return actualFetch(input, init);
  });
  let server: ReturnType<typeof createDashboardServer> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    const directory = await createConfiguredAgent({
      id: "alpha", name: "Alpha", instructions: "Prepare a verified catalogue summary.", openRouterKey: "fixture",
    });
    const conversationId = randomUUID(), messageId = randomUUID();
    updateAgentConversation("alpha", { id: conversationId });
    submitAgentMessage("alpha", conversationId, {
      id: messageId, text: "Prepare a verified catalogue summary.", workMode: "files",
    });
    const jobId = `worker-chat-${messageId}`;
    const db = new Database(stateFile(directory));
    try {
      const jobs = new JobStore(db);
      const claim = jobs.claim(Date.now(), Date.now() + 120_000, true, jobId)!;
      recordChiefActivity(db, jobId, "writing");
      db.prepare(`INSERT INTO provider_usage(
        attempt_id,started_at,job_id,purpose,provider,model,requested_model,reported_model,status,cost_nanos
      ) VALUES(?,?,?,?,?,?,?,?, 'actual',123000000)`).run(
        randomUUID(), new Date().toISOString(), jobId, "worker", "openai", "fixture-model", "fixture-model", "fixture-model",
      );
      const artifact = beginFileOperation(db, jobId, "write_file", "reports/summary.md");
      finishFileOperation(db, artifact, "succeeded", "Saved verified copy.");
      const workspace = path.join(directory, "workspace");
      mkdirSync(path.join(workspace, "reports"), { recursive: true });
      writeFileSync(path.join(workspace, "reports", "summary.md"), "Verified fixture summary.");
      jobs.observe(claim, Date.now());

      server = createDashboardServer();
      await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Expected local dashboard server.");
      const origin = `http://127.0.0.1:${address.port}`;
      browser = await (process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium).launch();

      for (const { theme, width } of [{ theme: "light", width: 390 }, { theme: "dark", width: 1280 }] as const) {
        let failJobReads = false;
        const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
        await context.addInitScript(({ selectedTheme }) => {
          localStorage.setItem("archipelago.theme", selectedTheme);
        }, { selectedTheme: theme });
        await context.route("**/*", route => {
          const url = new URL(route.request().url());
          if (url.origin !== origin) return route.abort();
          if (failJobReads && url.pathname === `/api/jobs/alpha/${jobId}`) return route.abort();
          return route.continue();
        });
        const page = await context.newPage();
        try {
          await page.goto(`${origin}/jobs/alpha/${jobId}`);
          expect(await page.locator("html").getAttribute("data-theme")).toBe(theme);
          const activity = page.locator(".ws-run-disclosure");
          if (!await activity.evaluate(node => (node as HTMLDetailsElement).open)) await activity.locator("summary").click();
          await activity.getByText("Claim acquired", { exact: true }).waitFor({ timeout: 5_000 });
          await activity.getByText(/OpenAI API request started.*Usage reported/).waitFor({ timeout: 5_000 });
          await activity.getByText(/Wrote workspace file.*reports\/summary\.md.*Saved verified copy\./).waitFor({ timeout: 5_000 });
          const evidence = page.locator(".ws-run-activity");
          expect(await evidence.getAttribute("data-state")).toBe("running");

          failJobReads = true;
          const lastChecked = page.getByText(/^Last checked /);
          await lastChecked.waitFor({ timeout: 5_000 });
          const confirmedText = await lastChecked.textContent();
          const confirmedTimestamp = confirmedText?.replace(/^Last checked /, "").trim();
          expect(confirmedTimestamp).toBeTruthy();
          await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
          const stale = page.locator("[data-job-stale]");
          await stale.getByRole("button", { name: "Check status" }).waitFor({ timeout: 5_000 });
          expect(await stale.textContent()).toContain(`Last confirmed ${confirmedTimestamp}.`);
          const retry = stale.getByRole("button", { name: "Check status" });
          await retry.focus();
          const retryFailed = page.waitForEvent("requestfailed", request =>
            new URL(request.url()).pathname === `/api/jobs/alpha/${jobId}`);
          await page.keyboard.press("Enter");
          await retryFailed;
          expect(await retry.evaluate(node => node === document.activeElement)).toBe(true);
          expect(await stale.textContent()).toContain(`Last confirmed ${confirmedTimestamp}.`);
          await activity.getByText("Claim acquired", { exact: true }).waitFor({ timeout: 5_000 });
          await activity.getByText(/OpenAI API request started.*Usage reported/).waitFor({ timeout: 5_000 });
          await activity.getByText(/Wrote workspace file.*reports\/summary\.md.*Saved verified copy\./).waitFor({ timeout: 5_000 });
          expect(await evidence.getAttribute("data-state")).toBe("unconfirmed");

          failJobReads = false;
          await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
          await expect.poll(() => page.locator("[data-job-stale]").count()).toBe(0);
          expect(await evidence.getAttribute("data-state")).toBe("running");
          await page.reload();
          await expect.poll(() => page.locator(".ws-run-activity").getAttribute("data-state")).toBe("running");
          const refreshedActivity = page.locator(".ws-run-disclosure");
          if (!await refreshedActivity.evaluate(node => (node as HTMLDetailsElement).open)) await refreshedActivity.locator("summary").click();
          await refreshedActivity.getByText("Claim acquired", { exact: true }).waitFor({ timeout: 5_000 });
          await refreshedActivity.getByText(/OpenAI API request started.*Usage reported/).waitFor({ timeout: 5_000 });
          await refreshedActivity.getByText(/Wrote workspace file.*reports\/summary\.md.*Saved verified copy\./).waitFor({ timeout: 5_000 });

          // /live is a legacy redirect; Agents owns the current live job view.
          await page.goto(`${origin}/agents?bot=alpha&run=${jobId}`);
          await expect.poll(() => page.locator(".ws-run-activity").getAttribute("data-state")).toBe("running");
          const observedActivity = page.locator(".ws-run-disclosure");
          if (!await observedActivity.evaluate(node => (node as HTMLDetailsElement).open)) await observedActivity.locator("summary").click();
          await observedActivity.getByText("Claim acquired", { exact: true }).waitFor({ timeout: 5_000 });
          await observedActivity.getByText(/OpenAI API request started.*Usage reported/).waitFor({ timeout: 5_000 });
          await observedActivity.getByText(/Wrote workspace file.*reports\/summary\.md.*Saved verified copy\./).waitFor({ timeout: 5_000 });
          expect(await page.getByRole("link", { name: "View job record", exact: true }).getAttribute("href"))
            .toBe(`/jobs/alpha/${jobId}`);
        } finally {
          await context.close();
        }
      }
    } finally { db.close(); }
  } finally {
    await browser?.close();
    if (server) await new Promise<void>(resolve => { server!.close(() => resolve()); server!.closeAllConnections(); });
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 30_000);
