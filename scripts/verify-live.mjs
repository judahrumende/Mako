import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "archipelago-live-" });
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const origin = await fixture.listen(createDashboardServer());
  const browser = await fixture.launchBrowser(process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium);
  const pages = [];
  for (const theme of ["light", "dark"]) {
    const context = await fixture.newContext(origin, { reducedMotion: "reduce" });
    await context.addInitScript(value => localStorage.setItem("archipelago.theme", value), theme);
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    pages.push(page);
    await page.goto(origin + "/");
    const main = page.getByRole("main");
    await main.getByRole("link", { name: "Set up an agent" }).waitFor();
    const nav = page.getByRole("navigation", { name: "Main navigation" });
    assert.deepEqual((await nav.getByRole("link").allTextContents()).map(text => text.trim()),
      ["Home", "Chief chat", "Live", "Chief of Staff", "Finance", "Settings"]);
    await nav.getByRole("link", { name: "Live" }).click();
    await main.getByRole("link", { name: "Set up an agent" }).click();
    await page.waitForURL("**/agents/new/chief-of-staff*");
    await page.goto(origin + "/live#working");
    await page.getByRole("button", { name: "Search workspace" }).click();
    await page.getByRole("combobox").fill("Live");
    await page.getByRole("dialog").getByRole("option", { name: "Live", exact: true }).click();
    await page.waitForURL(origin + "/live");
  }
  const { createConfiguredAgent, stateFile } = await import("../src/local-config.ts");
  const { createDatabase } = await import("../src/state/database.ts");
  const { JobStore } = await import("../src/state/jobs.ts");
  const { workspaceJobs } = await import("../src/jobs/workspace-reads.ts");
  const { recordChiefActivity, saveResponseDraft } = await import("../src/state/chief-activity.ts");
  const { submitAgentMessage, updateAgentConversation } = await import("../src/conversations/conversation-admission.ts");
  const { initializeSubagents, startSubagent } = await import("../src/state/subagents.ts");
  const { saveResearchAllowance, reserveResearch, finishResearch } = await import("../src/state/conversation-research.ts");
  const directory = await createConfiguredAgent({
    id: "chief-of-staff", name: "Coral", instructions: "Coordinate the fleet.", openRouterKey: "fixture",
  });
  const db = createDatabase(stateFile(directory));
  const workerDb = createDatabase(stateFile(await createConfiguredAgent({
    id: "alpha", name: "Alpha", instructions: "Review catalogs.", openRouterKey: "fixture",
  })));
  const peerDb = createDatabase(stateFile(await createConfiguredAgent({
    id: "beta", name: "Beta", instructions: "Review invoices.", openRouterKey: "fixture",
  })));
  try {
    const jobs = new JobStore(db.raw);
    const worker = new JobStore(workerDb.raw);
    const peer = new JobStore(peerDb.raw);
    for (const page of pages) {
      const nav = page.getByRole("navigation", { name: "Main navigation" });
      const working = page.getByRole("region", { name: "Working now" });
      const action = "Preparing the approved catalog report";
      const row = working.getByRole("button", { name: new RegExp(action) });
      const live = nav.getByRole("link", { name: "Live · 1 agent working" });
      const now = Date.now();
      const id = jobs.enqueue("Inspect catalog", now - 30_000);
      await page.reload();
      await working.getByText("No agents working.").waitFor();
      assert.equal(await live.count(), 0);
      assert.equal(jobs.get(id).state, "queued");
      const claim = jobs.claim(now - 30_000, now + 300_000);
      recordChiefActivity(db.raw, id, "catalog");
      await page.reload();
      await working.getByText(/Execution unconfirmed/).waitFor();
      assert.equal(await live.count(), 0);
      jobs.observe(claim);
      await page.goto(origin + "/workspace");
      await live.waitFor();
      await page.getByRole("main").getByRole("link", { name: "1 agent working" }).click();
      await page.waitForURL(origin + "/live#working");
      await row.waitFor();
      await row.getByText(/^\d+s$/).waitFor();
      await row.press("Enter");
      const inspect = working.getByRole("link", { name: "Open Coral’s job" });
      assert.equal(await inspect.getAttribute("href"), `/jobs/chief-of-staff/${id}`);
      await row.press("Space");
      await inspect.waitFor({ state: "hidden" });
      for (const width of [1440, 1024, 768, 390, 320]) {
        await page.setViewportSize({ width, height: 600 });
        const lines = await row.getByText(action).evaluate(node => node.offsetHeight / parseFloat(getComputedStyle(node).lineHeight));
        assert.ok(lines <= 1.1, `${width}: ${lines} lines`);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      const conversationId = randomUUID();
      const message = randomUUID();
      updateAgentConversation("alpha", { id: conversationId });
      submitAgentMessage("alpha", conversationId, { id: message, text: "Review catalog", workMode: "files" });
      const jobId = `worker-chat-${message}`;
      const task = worker.claim(Date.now(), Date.now() + 300_000, true, jobId);
      const scope = { agentId: "alpha", conversationId, jobId };
      initializeSubagents(workerDb.raw);
      const child = randomUUID();
      startSubagent(workerDb.raw, scope, child, "Catalog helper", "Private task details", { provider: "openai", model: "fixture" }, []);
      saveResearchAllowance(true, 5);
      const search = reserveResearch(scope, "Catalog", undefined, child);
      finishResearch(search.id, { status: "succeeded", sources: [{ title: "Catalog listing", url: "https://example.com", snippet: "Discovery" }] });
      for (const kind of ["prepare", "files", "skills", "sales", "goals", "workflow", "catalog", "finances"]) {
        recordChiefActivity(workerDb.raw, jobId, kind);
      }
      saveResponseDraft(workerDb.raw, jobId, "Draft findings");
      peer.enqueue("Review invoices");
      const peerTask = peer.claim(Date.now(), Date.now() + 300_000);
      saveResponseDraft(peerDb.raw, peerTask.id, "Beta invoice draft");
      const observedJobs = () => workspaceJobs("all", null).jobs.map(job => [job.agentId, job.id, job.state]);
      const before = observedJobs();
      await nav.getByRole("link", { name: "Live · 3 agents working" }).waitFor();
      assert.match(await working.getByRole("button").first().innerText(), /Alpha/);
      const alpha = working.getByRole("button", { name: /Alpha/ });
      await alpha.press("Space");
      await working.getByText("Draft findings").waitFor();
      await working.getByText(/Provisional response/).waitFor();
      await working.getByText("Subagent · Catalog helper").waitFor();
      await working.getByText("Catalog listing", { exact: true }).waitFor();
      await working.getByText("Tool · Checking business finances").waitFor();
      assert.doesNotMatch(await working.innerText(), /Private task details/);
      const original = working.getByRole("link", { name: "Open Alpha’s job" });
      assert.equal(await original.getAttribute("href"), `/jobs/alpha/${jobId}`);
      await page.setViewportSize({ width: 320, height: 600 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const evidence = working.getByRole("region", { name: "Alpha’s activity" });
      await working.getByRole("button", { name: /Beta/ }).press("Enter");
      const peerEvidence = working.getByRole("region", { name: "Beta’s activity" });
      await peerEvidence.getByText("Beta invoice draft").waitFor();
      assert.doesNotMatch(await peerEvidence.innerText(), /Catalog listing|Draft findings/);
      assert.doesNotMatch(await evidence.innerText(), /Beta invoice draft/);
      await evidence.focus();
      const position = await evidence.evaluate(node => { node.scrollTop = 42; return node.scrollTop; });
      assert.ok(position > 0, "Evidence fixture must overflow the narrow viewport");
      saveResponseDraft(workerDb.raw, jobId, "Revised findings");
      await working.getByText("Revised findings").waitFor();
      assert.ok(await evidence.evaluate(node => node === document.activeElement));
      assert.equal(await evidence.evaluate(node => node.scrollTop), position);
      const endpoint = `**/api/jobs/alpha/${jobId}`;
      await page.route(endpoint, async route => {
        const response = await route.fetch();
        const data = await response.json();
        data.evidenceAvailability.sources = "unavailable";
        data.sources = [];
        await route.fulfill({ json: data });
      });
      await evidence.getByText(/Source records unavailable. Showing last confirmed records/).waitFor();
      await evidence.getByText("Catalog listing", { exact: true }).waitFor();
      await page.unroute(endpoint);
      await evidence.getByText(/Source records unavailable/).waitFor({ state: "hidden" });
      assert.deepEqual(observedJobs(), before);
      await page.setViewportSize({ width: 1440, height: 900 });
      await row.press("Enter");
      await inspect.waitFor();
      await original.focus();
      worker.interrupt(task, "Unavailable", "fail");
      peer.complete(peerTask, "Invoice reviewed");
      await live.waitFor();
      assert.ok(await working.getByRole("heading", { name: "Working now" }).evaluate(node => node === document.activeElement));
      assert.doesNotMatch(await working.innerText(), /Revised findings|Catalog listing/);
      assert.equal(await working.getByRole("button").count(), 1);
      jobs.pause("Owner paused");
      worker.pause("Owner paused");
      peer.pause("Owner paused");
      await working.getByText("Automation paused.").waitFor();
      assert.equal(await live.count(), 0);
      jobs.resume();
      worker.resume();
      peer.resume();
      await row.waitFor();
      jobs.complete(claim, "Done");
      await working.getByText("No agents working.").waitFor();
      assert.equal(await live.count(), 0);
      jobs.enqueue("Later", Date.now() + 600_000);
      await page.reload();
      await working.getByText(/Next scheduled job in/).waitFor();
      assert.equal(await row.count(), 0);
      await page.route("**/api/chief/overview", route => route.abort());
      await page.reload();
      await working.getByText(/Activity unavailable/).waitFor();
      await page.unroute("**/api/chief/overview");
    }
  } finally {
    db.close();
    workerDb.close();
    peerDb.close();
  }
  await browser.close();
} finally {
  await fixture.dispose();
}
