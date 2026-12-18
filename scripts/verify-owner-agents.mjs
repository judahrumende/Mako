import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chromium } from "playwright";
import { createBrowserFixture, sendChatCompletion } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "archipelago-owner-agents-", allowPaid: "1", openRouterKeyProbe: true });
const requestReceived = Promise.withResolvers();
const release = Promise.withResolvers();
const destinations = ["Home", "Live", "Chief of Staff", "Agents", "Finance", "Settings"];
let page;
let jobUrl;
try {
  await fixture.startProvider(createServer(async (request, response) => {
    for await (const chunk of request) void chunk;
    requestReceived.resolve();
    await release.promise;
    sendChatCompletion(response, {
      id: "owner-observation", model: "z-ai/glm-5.3-flash",
      usage: { prompt_tokens: 20, completion_tokens: 8, cost: 0.0000014 },
      message: { content: "Verified fixture outcome." },
    });
  }));
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const origin = await fixture.listen(createDashboardServer());
  const post = async (path, body) => {
    const response = await fetch(origin + path, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.ok(response.ok, `${path}: ${response.status} ${await response.clone().text()}`);
    return response.json();
  };
  await fixture.launchBrowser(chromium, { channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" });
  const context = await fixture.newContext(origin, { viewport: { width: 1268, height: 789 }, reducedMotion: "reduce" });
  page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin + "/agents");
  await page.locator("main").getByRole("link", { name: "Set up an agent" }).waitFor();
  assert.equal(await page.locator("main").getByRole("link", { name: "Set up an agent" }).getAttribute("href"), "/agents/new");
  await page.route("**/api/agents?roster=*", route => route.abort());
  await page.reload();
  await page.locator("main").getByText("Agent status unavailable. Retrying…").waitFor();
  assert.equal(await page.locator("main").getByRole("link", { name: "Set up an agent" }).count(), 0);
  await page.unroute("**/api/agents?roster=*");
  await post("/api/agents", { id: "chief-of-staff", name: "Coral", instructions: "Coordinate validated businesses.", openRouterKey: "chief-fixture" });
  await post("/api/agents", { id: "supplier-scout", name: "Supplier Scout", instructions: "Compare approved supplier prices.", openRouterKey: "scout-fixture" });
  await page.goto(origin + "/agents");
  await page.locator(".agents-observation").getByText("Coordinate validated businesses.", { exact: true }).waitFor();
  const observation = page.locator(".agents-observation");
  await page.locator("#ws-expand").click();
  const nav = page.locator("#ws-sidebar .ws-navigation");
  assert.deepEqual(await nav.getByRole("link").allTextContents().then(items => items.map(item => item.trim())), destinations);
  assert.equal(await page.locator("main textarea").count(), 0);
  assert.equal(await page.locator("#ws-sidebar a[href='/agents/new']").count(), 0);
  const tree = page.locator("#ws-agent-tree");
  await tree.getByRole("button", { name: "Pin Supplier Scout", exact: true }).click({ timeout: 5000 });
  const unpin = tree.getByRole("button", { name: "Unpin Supplier Scout", exact: true });
  await unpin.waitFor();
  assert.equal(await unpin.getAttribute("aria-pressed"), "true");
  assert.equal(await unpin.evaluate(node => document.activeElement === node), true);
  await page.reload();
  await unpin.waitFor();
  await unpin.click();
  await tree.getByRole("button", { name: "Pin Supplier Scout", exact: true }).waitFor();
  await observation.getByRole("link", { name: /Supplier Scout/ }).click();
  await observation.getByText("Compare approved supplier prices.", { exact: true }).waitFor();
  await observation.getByText("No confirmed receipts", { exact: true }).waitFor();
  const run = post("/api/agents/supplier-scout/run", { requestId: crypto.randomUUID(), prompt: "Compare fixture prices." });
  await requestReceived.promise;
  await observation.getByRole("link", { name: /Compare fixture prices.*Waiting/ }).waitFor({ timeout: 15_000 });
  release.resolve();
  const recorded = await run;
  jobUrl = `${origin}/api/jobs/supplier-scout/${recorded.id}`;
  await observation.getByRole("link", { name: /Compare fixture prices.*Completed/ }).waitFor({ timeout: 15_000 });
  assert.equal(await observation.getByText("Recorded results", { exact: true }).locator("..").locator("dd").textContent(), "1");
  for (const width of [1440, 1268, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 600 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    if (width < 1200) {
      const contextButton = page.getByRole("button", { name: "Open agent context" });
      await contextButton.click();
      await page.getByRole("dialog", { name: "Agent context" }).getByRole("tab", { name: "Files" }).click();
      await page.keyboard.press("Escape");
      await contextButton.waitFor();
      assert.equal(await contextButton.evaluate(node => document.activeElement === node), true);
    }
    if (width < 768) {
      await page.locator("#ws-menu").click();
      await nav.waitFor();
      assert.deepEqual(await nav.getByRole("link").allTextContents().then(items => items.map(item => item.trim())), destinations);
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.activeElement.id === "ws-menu");
    }
  }
  await page.goto(origin + `/agents?bot=supplier-scout&run=${encodeURIComponent(recorded.id)}`);
  await page.locator(".agents-job-answer").getByText("Verified fixture outcome.").waitFor();
  assert.equal(await page.locator("main textarea").count(), 0);
  await page.goto(origin + "/agents?bot=supplier-scout&new=1");
  await page.getByRole("textbox", { name: "Message Supplier Scout" }).waitFor();
  await page.goto(origin + "/agents?bot=chief-of-staff&new=1");
  await page.getByRole("textbox", { name: "Message your Chief of Staff" }).waitFor();
  await page.goto(origin + "/agents/supplier-scout?tab=jobs");
  await page.getByRole("heading", { level: 1, name: "Supplier Scout" }).waitFor();
  assert.equal(await page.getByRole("link", { name: "Run a job", exact: true }).count(), 0);
  assert.deepEqual(errors, []);
  console.log("Verified empty/unavailable fleets, five destinations, hierarchy, recorded activity and performance, responsive drawers and legacy conversation/run links.");
} catch (error) {
  console.error(await page?.locator("main").innerText());
  if (jobUrl) console.error(await (await fetch(jobUrl)).text());
  throw error;
} finally {
  release.resolve();
  await fixture.dispose();
}
