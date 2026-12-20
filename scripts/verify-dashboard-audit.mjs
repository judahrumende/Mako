import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createBrowserFixture, sendChatCompletion } from "./verification-fixture.mjs";

const root = resolve(".");
const playwright = process.env.PLAYWRIGHT_MODULE ?? "playwright";
const browserEngine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? "webkit" : "chromium";
const { [browserEngine]: launcher } = await import(isAbsolute(playwright) ? pathToFileURL(playwright) : playwright);
const out = await mkdtemp(join(tmpdir(), "archipelago-dashboard-proof-"));
console.log(`Evidence: ${out}`);
const browserFixture = await createBrowserFixture({ prefix: "archipelago-dashboard-fleet-", allowPaid: "1", openRouterKeyProbe: true });
const { fleet } = browserFixture;
const incoming = Promise.withResolvers();
const release = Promise.withResolvers();
const chatIncoming = Promise.withResolvers();
const chatRelease = Promise.withResolvers();
let providerCalls = 0;
const fixture = createServer(async (req, res) => {
  for await (const chunk of req) void chunk;
  const call = ++providerCalls;
  if (call === 1) {
    incoming.resolve();
    await release.promise;
  } else {
    chatIncoming.resolve();
    await chatRelease.promise;
  }
  sendChatCompletion(res, {
    id: `local-draft-${call}`, model: "z-ai/glm-5.3-flash",
    usage: { prompt_tokens: 20, completion_tokens: 8, cost: 0.0000014 },
    message: { content: "# The original fixture draft" },
  });
});
try {
  await browserFixture.startProvider(fixture);
  const { createDashboardServer } = await import(pathToFileURL(join(root, "src/dashboard/server.ts")));
  const origin = await browserFixture.listen(createDashboardServer());
  assert.equal((await fetch(origin + "/index.html")).status, 404);
  assert.equal((await fetch(origin + "/missing")).status, 404);
  assert.deepEqual((await (await fetch(origin + "/api/agents")).json()).agents, []);
  const seedAgent = async (id, name) => {
    const response = await fetch(origin + "/api/agents", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({
        id, name, instructions: "Use plain language.",
        openRouterKey: `${id}-openrouter`,
      }),
    });
    assert.equal(response.status, 201);
  };
  const browser = await browserFixture.launchBrowser(launcher, { channel: process.env.PLAYWRIGHT_CHANNEL, headless: true });
  const desktop = { width: 1440, height: 900 };
  const phone = { width: 390, height: 844 };
  const tabToLink = browserEngine === "webkit" ? "Alt+Tab" : "Tab";
  const context = await browserFixture.newContext(origin, { viewport: desktop, reducedMotion: "reduce" });
  const page = await context.newPage();
  const browserErrors = [];
  page.on("pageerror", error => browserErrors.push(`${page.url()}: ${error.stack ?? error.message}`));
  page.setDefaultTimeout(7500);
  const visit = async (route, title) => {
    await page.goto(origin + route);
    if (title === "Home") {
      // The confirmed empty fleet hides the Home header in favour of setup.
      assert.equal(await page.title(), "Home · Mako");
      await page.getByRole("heading", { level: 1, name: title, exact: true })
        .or(page.locator(".home-welcome").getByText("You don’t have any agents yet.", { exact: true })).waitFor();
    } else {
      await page.getByRole("heading", { level: 1, name: title, exact: true }).waitFor();
    }
  };
  const capture = label => page.screenshot({ path: join(out, `${label}.png`), animations: "disabled" });
  const visibleText = text => page.getByText(text, { exact: true }).waitFor();

  await visit("/", "Home");
  await page.locator("main").getByText("You don’t have any agents yet.", { exact: true }).waitFor();
  assert.equal(await page.locator("main").getByRole("link", { name: "Set up an agent" }).getAttribute("href"), "/agents/new");
  assert.doesNotMatch(await page.locator("main").innerText(), /\bsample\b/i);
  await capture("home-first-visit");
  await page.route("**/api/purchase-notifications", route => route.abort());
  await page.reload();
  await page.getByText("Some workspace activity is unavailable. Checking again automatically.").waitFor();
  await page.unroute("**/api/purchase-notifications");
  await visit("/jobs/new", "Run a job");
  await page.getByRole("status").getByText("You don’t have any agents yet.", { exact: true }).waitFor();
  assert.equal(await page.locator("#run-answers").isVisible(), false);
  assert.equal(await page.locator("#run-review").isVisible(), false);
  await visit("/jobs", "Jobs");
  await page.locator("main").getByRole("link", { name: "Try a practice job" }).click();
  await page.getByRole("heading", { name: "Follow a practice job" }).waitFor();
  const still = page.locator("#job-walkthrough .ss-stage[data-still]");
  await still.waitFor();
  assert.equal(await still.locator(".aj-result").getAttribute("data-open"), "true");
  await page.locator("main").getByRole("link", { name: "Try a practice job" }).click();
  await page.waitForURL("**/jobs/practice");
  await page.getByRole("button", { name: "Use these files" }).click();
  await page.getByRole("button", { name: "Compare prices" }).click();
  await page.getByText("ABC-1", { exact: true }).waitFor();
  const comparison = page.locator(".ws-supplier-comparison");
  assert.deepEqual(await comparison.locator(".ws-comparison-summary dd").allTextContents(), ["1", "1", "1"]);
  await comparison.getByText("+$2.50", { exact: false }).waitFor();
  await comparison.getByText("View all differences", { exact: true }).click();
  await comparison.locator("tbody tr").first().waitFor();
  assert.equal(await comparison.locator("tbody tr").count(), 3);
  await page.goto(origin + "/jobs/walkthrough");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.reload();
  const stage = page.locator("#job-walkthrough .ss-stage");
  await stage.locator('[data-target="start"]').waitFor();
  await stage.locator(".aj-result[data-open]").waitFor({ timeout: 15000 });
  const replay = page.getByRole("button", { name: "Replay walkthrough" });
  await replay.click();
  assert.equal(await replay.evaluate(element => document.activeElement === element), true);
  await stage.locator('[data-target="start"]').waitFor();
  await page.setViewportSize(phone);
  await page.locator('#job-walkthrough .ss-stage[data-layout="compact"]').waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize(desktop);
  await visit("/", "Home");
  const startSetup = page.locator("main").getByRole("link", { name: "Set up an agent" });
  await startSetup.hover();
  const opacity = () => startSetup.evaluate(element => Number(getComputedStyle(element).opacity));
  const hover = await opacity();
  await page.mouse.down();
  // The current primary control shows its pressed state through opacity.
  await page.waitForFunction(({ element, hover }) => element.matches(":active") && Number(getComputedStyle(element).opacity) < hover,
    { element: await startSetup.elementHandle(), hover });
  assert.ok(await opacity() < hover);
  await page.mouse.move(0, 0);
  await page.mouse.up();
  await visit("/jobs/new?mode=demo", "Compare two example files");
  await page.waitForURL("**/jobs/practice");
  assert.equal(providerCalls, 0);
  assert.deepEqual((await (await fetch(origin + "/api/agents")).json()).agents, []);
  await capture("sample-job-result");

  await visit("/agents/new", "Set up Chief of Staff");
  await page.waitForURL("**/agents/new/chief-of-staff");
  await capture("chief-setup-desktop");
  await page.getByLabel("Agent name", { exact: true }).fill("Browser audit draft");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("heading", { name: "Plan your investment" }).waitFor();
  assert.equal(await page.getByLabel("Starting investment (AUD)").inputValue(), "20.00");
  assert.equal(await page.locator("#agent-instructions").isVisible(), false);
  await page.locator("#chief-forecast-visual .ss-chart").waitFor();
  await page.getByLabel("Starting investment (AUD)").fill("10");
  await page.locator("#chief-forecast-summary").getByText(/projected receipts are zero/).waitFor();
  await page.getByLabel("Starting investment (AUD)").fill("30");
  await page.locator("#chief-forecast-summary").getByText(/2 paid audits close/).waitFor();
  assert.equal(await page.locator("#chief-forecast-total").textContent(), "AUD 598.00");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.waitForFunction(() => !document.querySelector("#chief-forecast-visual .ss-chart")?.hasAttribute("data-still"));
  const endBar = page.locator("#chief-forecast-visual .ss-chart__bar").last();
  const beforeFall = await endBar.evaluate(node => Number.parseFloat(getComputedStyle(node).height));
  await page.getByRole("slider", { name: "Adjust starting investment" }).fill("10");
  await page.waitForFunction(before => {
    const bar = document.querySelector("#chief-forecast-visual .ss-chart__bar:last-child");
    const height = Number.parseFloat(getComputedStyle(bar).height);
    return height > 2.1 && height < before - 1;
  }, beforeFall);
  await page.waitForFunction(() => Number.parseFloat(getComputedStyle(document.querySelector("#chief-forecast-visual .ss-chart__bar:last-child")).height) <= 2.1);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByLabel("Starting investment (AUD)").fill("30");
  await capture("chief-forecast-desktop");
  await page.setViewportSize(phone);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await capture("chief-forecast-phone");
  await page.getByRole("button", { name: "Continue with this amount" }).click();
  await page.setViewportSize(phone);
  await page.getByLabel("Account name", { exact: true }).fill("Fixture receiving account");
  await page.getByRole("button", { name: "Save and continue" }).click();
  await page.getByRole("heading", { name: "Set up your banking" }).waitFor();
  await page.getByLabel("BSB", { exact: true }).fill("123-456");
  await page.getByLabel("Account number", { exact: true }).fill("123456789");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await capture("chief-bank-phone");
  await page.getByRole("button", { name: "Save and continue" }).click();
  await page.setViewportSize({ width: 320, height: 640 });
  assert.equal(await page.getByLabel("Starting funds (AUD)").inputValue(), "30");
  await page.getByLabel("Starting funds (AUD)").fill("100");
  await page.getByLabel("Cash reserve (AUD)").fill("20");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await capture("chief-spending-narrow");
  await page.getByRole("button", { name: "Save and continue" }).click();
  await page.setViewportSize(desktop);
  const savedMoney = await (await fetch(origin + "/api/payments")).json();
  assert.equal(savedMoney.bank.bsb, "123456");
  assert.equal(savedMoney.budget.seedCents, 10000);
  assert.equal(savedMoney.budget.reserveCents, 2000);
  assert.ok(await page.evaluate(() => !Object.values(sessionStorage).some(value => value.includes("123456789"))));
  await page.getByLabel("OpenRouter API key", { exact: true }).fill("unsaved-fixture-key");
  assert.ok(await page.evaluate(() => !Object.values(sessionStorage).some(value => value.includes("unsaved-fixture-key"))));
  await page.reload();
  await page.getByRole("heading", { name: "Connect OpenRouter" }).waitFor();
  assert.equal(await page.getByLabel("OpenRouter API key", { exact: true }).inputValue(), "");
  assert.equal(await page.locator("#agent-name").inputValue(), "Browser audit draft");
  await page.getByRole("button", { name: "Discard setup draft" }).click();
  assert.equal(await page.getByLabel("Agent name", { exact: true }).inputValue(), "Chief of Staff");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  assert.equal(await page.getByLabel("Starting investment (AUD)").inputValue(), "100.00");
  await page.getByRole("button", { name: "Continue with this amount" }).click();
  assert.equal(await page.getByLabel("Account number", { exact: true }).inputValue(), "123456789");
  await page.getByRole("button", { name: "Save and continue" }).click();
  assert.equal(await page.getByLabel("Starting funds (AUD)").inputValue(), "100.00");
  await page.getByRole("button", { name: "Save and continue" }).click();
  const key = page.getByLabel("OpenRouter API key", { exact: true });
  await key.fill("result with spaces");
  await key.press("Tab");
  await visibleText("Paste the full OpenRouter key without spaces.");
  assert.equal(await key.getAttribute("aria-invalid"), "true");
  assert.match(await key.getAttribute("aria-describedby"), /openrouter-key-error/);
  await key.fill("fixture-chief-key");
  assert.equal(await key.getAttribute("aria-invalid"), null);
  await page.getByRole("button", { name: "Show key", exact: true }).click();
  assert.equal(await page.locator("#openrouter-key").getAttribute("type"), "text");
  await page.getByRole("button", { name: "Hide key", exact: true }).click();
  await page.getByRole("button", { name: "Continue to shared tools" }).click();
  await page.getByRole("button", { name: "Skip for now" }).click();
  assert.equal(await page.getByRole("button", { name: "Edit instructions", exact: true }).isVisible(), false);
  await page.getByRole("button", { name: "Edit investment", exact: true }).click();
  assert.equal(await page.evaluate(() => document.activeElement.id), "chief-investment");
  await page.getByLabel("Starting investment (AUD)").fill("125");
  const budgetConfirmation = "Change the saved spending limits for the entire workspace?";
  let confirmation;
  page.once("dialog", async dialog => {
    confirmation = { type: dialog.type(), message: dialog.message() };
    await dialog.dismiss();
  });
  await page.getByRole("button", { name: "Save and return to review" }).click();
  assert.deepEqual(confirmation, { type: "confirm", message: budgetConfirmation });
  assert.deepEqual((await (await fetch(origin + "/api/payments")).json()).budget, savedMoney.budget);
  assert.equal(await page.getByLabel("Starting investment (AUD)").inputValue(), "125");
  confirmation = undefined;
  page.once("dialog", async dialog => {
    confirmation = { type: dialog.type(), message: dialog.message() };
    if (confirmation.type === "confirm" && confirmation.message === budgetConfirmation) await dialog.accept();
    else await dialog.dismiss();
  });
  const budgetRequest = page.waitForRequest(request => request.url() === origin + "/api/payments" && request.method() === "POST");
  await page.getByRole("button", { name: "Save and return to review" }).click();
  assert.deepEqual(confirmation, { type: "confirm", message: budgetConfirmation });
  assert.deepEqual((await budgetRequest).postDataJSON(), {
    action: "budget", seedCents: 12500, reserveCents: savedMoney.budget.reserveCents,
    reinvestPercent: savedMoney.budget.reinvestPercent,
    minimumReturnPercent: savedMoney.budget.minimumReturnPercent, confirmed: true,
  });
  await page.getByRole("button", { name: "Create Chief of Staff" }).click();
  await page.getByRole("heading", { level: 1, name: "What can I help with?", exact: true }).waitFor();
  assert.match(page.url(), /\/chief/);
  await capture("chief-conversation");
  await visit("/agents/chief-of-staff", "Chief of Staff");
  const chiefConfig = JSON.parse(await readFile(join(fleet, "agents/chief-of-staff/agent.json"), "utf8"));
  assert.match(chiefConfig.instructions, /starting funds AUD 125\.00/);
  assert.match(chiefConfig.instructions, /Never claim a sale is guaranteed/);
  assert.ok(chiefConfig.instructions.length > 2000);
  const agentJobs = async () => (await (await fetch(origin + "/api/agents/chief-of-staff")).json()).jobs;
  assert.deepEqual(await agentJobs(), []);
  await capture("chief-overview");
  await page.getByRole("link", { name: "Money", exact: true }).click();
  await page.getByText("Westpac deposit details", { exact: true }).click();
  assert.equal(await page.getByLabel("Account number", { exact: true }).inputValue(), "123456789");
  await page.getByRole("link", { name: "Overview", exact: true }).click();
  await page.getByRole("link", { name: "Check connection", exact: true }).click();
  await page.getByText("Manage key", { exact: true }).click();
  await page.getByRole("button", { name: "Check key", exact: true }).click();
  const keyDialog = page.getByRole("dialog", { name: "Check key" });
  await keyDialog.getByRole("button", { name: "Check key", exact: true }).click();
  await visibleText("Saved key checked. The connection step is complete.");
  await visit("/workspace", "Home");
  const chiefSummary = async () => (await (await fetch(origin + "/api/agents")).json()).agents.find(agent => agent.id === "chief-of-staff");
  assert.ok((await chiefSummary()).connectionCheckedAt);
  await page.reload();
  await page.getByRole("heading", { level: 1, name: "Home", exact: true }).waitFor();
  await writeFile(join(fleet, "agents/chief-of-staff/credentials/openrouter.key"), "rotated-fixture-key");
  await page.reload();
  assert.ok(!(await chiefSummary()).connectionCheckedAt);

  await seedAgent("draft-agent", "Draft agent");
  await seedAgent("price-audit", "Price audit");
  for (const [size, viewport] of [
    ["desktop", desktop], ["tablet", { width: 1024, height: 768 }],
    ["rail", { width: 768, height: 768 }], ["phone", phone], ["narrow", { width: 320, height: 800 }],
  ]) {
    await page.setViewportSize(viewport);
    for (const [name, route, title] of [
      ["home", "/workspace", "Home"], ["chief", "/chief?new=1", "What can I help with?"], ["agents", "/agents", "Agents"], ["agent", "/agents/chief-of-staff", "Chief of Staff"],
      ["jobs", "/jobs", "Jobs"], ["setup", "/agents/new", "Create agent"],
      ["orders", "/jobs?orders=1", "Jobs"], ["finance", "/finance", "Finance"],
      ["settings", "/settings", "Settings"],
    ]) {
      await visit(route, title);
      await page.waitForFunction(() => {
        const view = document.querySelector("#workspace-view");
        return !view || view.getAttribute("aria-busy") === "false";
      });
      if (name === "chief" && (size === "phone" || size === "narrow")) {
        await page.locator(".chief-mode").getByText("Test fixture", { exact: true }).waitFor();
      }
      const skip = page.getByRole("link", { name: "Skip to content" });
      if (route === "/jobs?orders=1") {
        // Opening the orders link intentionally focuses its expanded disclosure.
        const orders = page.getByRole("button", { name: "Orders", exact: true });
        assert.equal(await orders.getAttribute("aria-expanded"), "true");
        assert.equal(await orders.evaluate(el => el === document.activeElement), true);
        await skip.focus();
      } else {
        await page.keyboard.press(tabToLink);
      }
      await page.waitForFunction(() => document.activeElement === document.querySelector(".skip-link"));
      assert.equal(await skip.evaluate(el => el === document.activeElement), true, `${route} @ ${size} skip link`);
      assert.ok(await skip.evaluate(el => {
        const box = el.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && box.top >= 0 && box.left >= 0 &&
          box.bottom <= innerHeight && box.right <= innerWidth;
      }), `${route} @ ${size} visible skip link`);
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.activeElement === document.querySelector("main"));
      assert.equal(await page.locator("main").evaluate(el => el === document.activeElement), true, `${route} @ ${size} main focus`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${route} @ ${size} overflow`);
      await page.evaluate(() => { document.activeElement.blur(); scrollTo(0, 0); });
      if (size === "desktop" || size === "phone") await capture(`${name}-${size}`);
    }
  }

  await page.setViewportSize(phone);
  await visit("/agents", "Agents");
  const menu = page.locator("#ws-menu");
  await menu.click();
  const sidebar = page.getByRole("navigation", { name: "Main navigation" });
  await sidebar.waitFor();
  await page.getByRole("button", { name: "Close navigation", exact: true }).waitFor();
  assert.equal(await sidebar.getByRole("link", { name: "Agents" }).evaluate(el => el === document.activeElement), true);
  await page.keyboard.press("Escape");
  await sidebar.waitFor({ state: "hidden" });
  assert.equal(await menu.evaluate(el => el === document.activeElement), true);
  await menu.click();
  for (let i = 0; i < 14; i++) await page.keyboard.press("Tab");
  assert.equal(await menu.getAttribute("aria-expanded"), "true");
  assert.equal(await page.locator("main").evaluate(el => el.contains(document.activeElement)), false);
  await page.getByRole("button", { name: "Close navigation", exact: true }).click();
  await sidebar.waitFor({ state: "hidden" });
  await page.waitForFunction(() => document.getElementById("ws-menu").getAttribute("aria-expanded") === "false");
  await menu.click();
  await page.locator(".agents-filter summary").click();
  await page.getByLabel("Search agents").fill("price");
  await page.locator("#ws-agent-tree .agents-bot-row").filter({ hasText: "Price audit" }).waitFor();
  assert.equal(await page.locator("#ws-agent-tree .agents-bot-row").filter({ hasText: "Draft agent" }).count(), 0);
  await page.goto(origin + "/#agents");
  await page.waitForURL(origin + "/agents");
  await page.goto(origin + "/agents?agent=chief-of-staff#providers");
  await page.getByRole("heading", { name: "Connection and model" }).waitFor();

  await visit("/settings", "Settings");
  const darkTheme = page.getByRole("radio", { name: "Dark", exact: true });
  const systemTheme = page.getByRole("radio", { name: "System", exact: true });
  await darkTheme.check();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");
  assert.match(await page.evaluate(() => getComputedStyle(document.body).backgroundImage), /halftone-clouds\.png/);
  const fieldColor = () => page.evaluate(() => {
    // Custom properties retain light-dark() until a color property resolves it.
    const probe = document.createElement("span");
    probe.style.backgroundColor = "var(--cloud-field)";
    document.body.append(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  });
  const darkField = await fieldColor();
  await page.reload();
  await darkTheme.waitFor();
  assert.equal(await darkTheme.isChecked(), true);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");
  await capture("settings-dark-phone");
  await systemTheme.check();
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
  assert.match(await page.evaluate(() => getComputedStyle(document.body).backgroundImage), /halftone-clouds\.png/);
  assert.notEqual(await fieldColor(), darkField);
  const refreshSettings = page.getByRole("button", { name: "Check again" });
  await refreshSettings.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("status").getByText("This workspace uses a test fixture for jobs.").waitFor();
  assert.equal(await refreshSettings.evaluate(el => el === document.activeElement), true);

  for (const mode of ["off", "error"]) {
    const readinessRoute = route => mode === "off"
      ? route.fulfill({ json: { mode: "off" } }) : route.fulfill({ status: 503 });
    await page.route("**/api/workspace-readiness", readinessRoute);
    try {
      await visit("/jobs/new", "Run a job");
      await page.getByText(mode === "off" ? "Real jobs are off." : "Couldn’t check real jobs.", { exact: false }).waitFor();
      assert.equal(await page.locator("#run-answers").isVisible(), false);
      assert.equal(await page.locator("#run-review").isVisible(), false);
    } finally {
      await page.unroute("**/api/workspace-readiness", readinessRoute);
    }
  }
  await page.setViewportSize(desktop);
  await page.goto(origin + "/jobs/new?agent=chief-of-staff&first=1");
  await page.getByLabel("What should the Chief of Staff do?").waitFor();
  await page.getByRole("button", { name: "Review job" }).click();
  const runPost = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith("/chief-of-staff/run"));
  await page.getByRole("button", { name: "Start job" }).click();
  const { requestId } = (await runPost).postDataJSON();
  await Promise.race([incoming.promise, new Promise((_, reject) => {
    setTimeout(() => reject(new Error("Fixture did not receive the run.")), 7500).unref();
  })]);
  await visibleText("Running job");
  await page.reload();
  await page.getByRole("heading", { name: "Check your last run" }).waitFor();
  const checkStatus = page.getByRole("button", { name: "Check status" });
  const jobRoute = `/jobs/chief-of-staff/dashboard-${requestId}`;
  await page.route(`${origin}/api${jobRoute}`, route => route.abort(), { times: 1 });
  await checkStatus.click();
  await visibleText("Couldn’t check the job. Try again when Mako is back.");
  await checkStatus.click();
  await page.waitForURL(origin + jobRoute);
  const currentStep = page.locator(".ws-job-status .ws-run-label");
  await currentStep.filter({ hasText: "Waiting for response" }).waitFor();
  assert.equal(await currentStep.textContent(), "Waiting for response");
  const jobDisclosure = page.locator(".ws-job-status .ws-run-disclosure");
  await jobDisclosure.locator("summary").click();
  await capture("job-working");
  const instructions = page.getByRole("button", { name: "Task instructions", exact: true });
  await instructions.click();
  await instructions.focus();
  release.resolve();
  await page.getByText("The original fixture draft", { exact: true }).waitFor({ timeout: 15000 });
  assert.equal(await currentStep.textContent(), "Completed");
  assert.equal(await jobDisclosure.evaluate(el => el.open), true);
  assert.equal(await instructions.evaluate(el => el === document.activeElement), true);
  assert.equal(await instructions.getAttribute("aria-expanded"), "true");
  assert.equal(await page.locator(".ws-job-status > p.ws-muted").textContent(), "Review the result before using it.");
  await capture("job-finished-desktop");
  const shortcutPanel = page.locator("#ws-sidebar");
  const collapseSidebar = page.getByRole("button", { name: "Collapse sidebar", exact: true });
  if (await collapseSidebar.isVisible()) await collapseSidebar.click();
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  const pinnedJob = shortcutPanel.getByRole("button", { name: /Pin Write a short plan/ });
  await pinnedJob.click();
  await shortcutPanel.getByRole("button", { name: /Unpin Write a short plan/ }).waitFor();
  await page.getByRole("button", { name: "Collapse sidebar", exact: true }).click();
  assert.equal(await shortcutPanel.isVisible(), false);
  await page.reload();
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await shortcutPanel.getByRole("button", { name: /Unpin Write a short plan/ }).waitFor();
  await shortcutPanel.getByRole("button", { name: "Search workspace" }).click();
  const search = page.getByRole("dialog", { name: "Search workspace" });
  const foundJobs = page.waitForResponse(response => response.url().includes("/api/jobs?title=") && response.ok());
  await search.getByRole("combobox").fill("practical business");
  assert.ok((await (await foundJobs).json()).jobs.some(job => `/jobs/${job.agentId}/${job.id}` === jobRoute));
  await search.getByRole("option", { name: /Write a short plan/, selected: true }).waitFor();
  await page.keyboard.press("Enter");
  await page.waitForURL(origin + jobRoute);
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.setViewportSize(phone);
  await capture("job-finished-phone");
  await page.reload();
  await page.getByText("The original fixture draft", { exact: true }).waitFor();
  assert.equal((await agentJobs()).length, 1);
  assert.equal(providerCalls, 1);
  console.log("Chief setup, job recovery, exact status reads and durable results verified.");

  await page.setViewportSize(desktop);
  await page.goto(origin + "/#revenue-goals");
  await page.waitForURL(origin + "/finance?tab=goals");
  const revenueDisclosure = page.locator("#revenue-settings summary");
  await revenueDisclosure.waitFor();
  await revenueDisclosure.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  const week = page.locator('input[name="week"]');
  assert.equal(await week.evaluate(el => el === document.activeElement), true);
  const targets = async () => (await (await fetch(origin + "/api/revenue-goals")).json()).targets;
  const original = await targets();
  const edited = original.week > 1 ? original.week - 1 : Math.min(2, original.month);
  await week.fill(String(edited));
  await page.getByRole("button", { name: "Save targets" }).click();
  await visibleText("Targets saved.");
  assert.equal((await targets()).week, edited);
  await week.fill(String(original.month + 1));
  await page.getByRole("button", { name: "Save targets" }).click();
  await visibleText("Each target must be at least as high as the previous one.");
  assert.equal((await targets()).week, edited);
  await capture("revenue-validation");
  const { withFinance } = await import(pathToFileURL(join(root, "src/manual-finance.ts")));
  withFinance(finance => [4000, 6500, 4000].forEach((amountCents, index) => finance.confirm({
    reference: `guide-deposit-${index}`, agent: "price-audit", statementId: `guide-statement-${index}`,
    amountCents, receivedAt: Date.now() - (index * 2 + 1) * 86_400_000,
  })));
  for (const [size, viewport] of [["desktop", desktop], ["phone", phone], ["narrow", { width: 320, height: 640 }]]) {
    const device = size !== "desktop";
    const guidedContext = await browserFixture.newContext(origin, { viewport, reducedMotion: "reduce", isMobile: device, hasTouch: device });
    const guided = await guidedContext.newPage();
    const activate = control => device ? control.tap() : control.click();
    guided.setDefaultTimeout(7500);
    guided.on("pageerror", error => browserErrors.push(error.message));
    await guided.goto(origin + "/agents/new");
    await guided.getByRole("heading", { name: "What should your agent do?" }).waitFor();
    assert.equal(await guided.locator("#ws-rail").count(), 0);
    const progress = guided.getByRole("progressbar", { name: "Agent setup steps completed" });
    assert.equal(await progress.getAttribute("max"), "4");
    assert.equal(await progress.getAttribute("value"), "0");
    await guided.screenshot({ path: join(out, `guided-choice-${size}.png`) });
    await activate(guided.getByText("Write my own task", { exact: true }));
    assert.ok(await guided.getByRole("radio", { name: /Write my own task/ }).isChecked());
    await activate(guided.getByRole("button", { name: "Use this job" }));
    assert.equal(await progress.getAttribute("max"), "5");
    await guided.getByLabel("Instructions", { exact: true }).fill("Draft a short checklist.");
    await guided.getByRole("button", { name: "Use these instructions" }).click();
    await guided.getByLabel("Agent name", { exact: true }).fill(`Guide test ${size}`);
    await guided.getByRole("button", { name: "Continue to connection" }).click();
    await guided.getByLabel("OpenRouter API key").fill("temporary-browser-fixture");
    await activate(guided.getByRole("link", { name: "Try a practice job" }));
    await activate(guided.getByRole("button", { name: "Use these files" }));
    await activate(guided.getByRole("button", { name: "Compare prices" }));
    await guided.getByRole("heading", { name: "What changed", exact: true }).waitFor();
    await guided.locator(".ws-price-visual").getByText("Now $12.50", { exact: true }).waitFor();
    await guided.screenshot({ path: join(out, `practice-result-${size}.png`) });
    await activate(guided.getByRole("link", { name: "Back to setup" }));
    await guided.getByRole("heading", { name: "Connect OpenRouter" }).waitFor();
    assert.equal(await guided.getByLabel("OpenRouter API key").inputValue(), "");
    assert.equal(await guided.locator("#agent-name").inputValue(), `Guide test ${size}`);
    assert.equal(await guided.locator("#agent-instructions").inputValue(), "Draft a short checklist.");
    assert.equal(await progress.getAttribute("value"), "3");
    await guided.getByLabel("OpenRouter API key").fill("guide-fixture-key");
    await guided.getByRole("button", { name: "Review setup" }).click();
    await guided.getByRole("button", { name: "Edit name" }).click();
    await guided.getByRole("button", { name: "Save and return to review" }).click();
    assert.equal(await progress.getAttribute("value"), "4");
    assert.ok(await guided.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await guided.getByRole("button", { name: "Create agent", exact: true }).click();
    await guided.getByRole("heading", { name: "Agent created" }).waitFor();
    assert.equal(await guided.getByRole("link", { name: "Give it a job" }).count(), 0);
    const createdId = new URL(guided.url()).pathname.split("/").at(-1);
    await guided.goto(`${origin}/jobs/new?agent=${encodeURIComponent(createdId)}`);
    await guided.getByRole("heading", { name: "Describe the job" }).waitFor();
    await guided.getByRole("button", { name: "Change agent" }).click();
    await guided.getByRole("combobox", { name: "Agent" }).waitFor();
    await guided.getByRole("button", { name: "Continue to task" }).click();
    await guided.getByLabel("What should the agent do?").fill("Draft an audit summary.");
    await guided.getByRole("button", { name: "Review job" }).click();
    await guided.getByRole("heading", { name: "Review your job" }).waitFor();
    await guided.goto(origin + "/finance");
    const range = guided.getByRole("slider", { name: "Day on the money received chart" });
    await range.waitFor();
    assert.match(await guided.locator(".ws-receipt-plot .ws-money-value").textContent(), /145\.00/);
    const previous = await range.getAttribute("aria-valuetext");
    await range.press("ArrowLeft");
    assert.notEqual(await range.getAttribute("aria-valuetext"), previous);
    await guided.getByRole("combobox", { name: "Period" }).selectOption("30");
    await guided.waitForFunction(() => document.querySelector(".ws-receipt-picker input")?.max === "29");
    await guided.screenshot({ path: join(out, `finance-trend-${size}.png`) });
    assert.equal(await guided.locator("#finance-tabs a[href*='tab=calendar']").count(), 0);
    const calendar = guided.locator("#finance-overview > #calendar");
    const days = calendar.locator(".finance-calendar-day:not(.outside)");
    await days.first().click();
    assert.equal(await calendar.locator(".finance-calendar-day").count(), 42);
    await days.first().press("ArrowRight");
    assert.equal(await days.nth(1).getAttribute("aria-pressed"), "true");
    assert.match(await calendar.locator(".ws-calendar-amount strong").textContent(), /AUD/);
    await calendar.getByRole("button", { name: "Show whole month" }).click();
    assert.equal(await calendar.locator('[aria-pressed="true"]').count(), 0);
    assert.ok(await guided.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await guidedContext.close();
  }
  await page.setViewportSize(desktop);
  await page.goto(origin + "/chief?new=1");
  await page.getByRole("heading", { name: "What can I help with?", exact: true }).waitFor();
  const dockedSidebar = page.getByRole("button", { name: "Collapse sidebar", exact: true });
  if (await dockedSidebar.isVisible()) await dockedSidebar.click();
  await page.getByRole("button", { name: "Expand sidebar" }).waitFor();
  const chiefGeometry = await page.evaluate(() => {
    const rect = selector => document.querySelector(selector).getBoundingClientRect();
    const header = rect(".chief-header"), rail = rect(".ws-rail"), sidebar = rect("#ws-sidebar");
    const composer = rect("#chief-composer"), pane = document.body.getBoundingClientRect();
    return { toolbarLeft: header.left, toolbarHeight: header.height, railWidth: rail.width, sidebarWidth: sidebar.width,
      paneCenter: pane.left + pane.width / 2,
      composerCenter: composer.left + composer.width / 2, composerWidth: composer.width,
      composerHeight: composer.height,
      composerRadius: parseFloat(getComputedStyle(document.querySelector("#chief-composer .mp-composer")).borderRadius) };
  });
  assert.equal(chiefGeometry.toolbarLeft, 68);
  assert.ok(chiefGeometry.toolbarHeight >= 44);
  assert.equal(chiefGeometry.sidebarWidth, 0);
  assert.equal(chiefGeometry.railWidth, 68);
  assert.equal(await page.locator("#chief-card").isVisible(), false);
  await page.locator('#chief-welcome-avatar img[src="/coast/mascots/orbit.svg"]').evaluate(img => img.decode());
  assert.ok(Math.abs(chiefGeometry.composerCenter - chiefGeometry.paneCenter) <= 1, JSON.stringify(chiefGeometry));
  assert.ok(Math.abs(chiefGeometry.composerWidth - 700) <= 1, JSON.stringify(chiefGeometry));
  assert.ok(chiefGeometry.composerHeight >= 80);
  assert.equal(chiefGeometry.composerRadius, 28);
  await page.getByLabel("Message your Chief of Staff").fill("Summarize today's work.");
  await page.locator("#chief-card-open").click();
  await page.locator("#chief-card").waitFor();
  assert.equal((await page.locator("#chief-card").boundingBox()).width, 368);
  await page.locator("#chief-card-close").click();
  assert.equal(await page.locator("#chief-card-open").getAttribute("aria-expanded"), "false");
  assert.equal(await page.locator("#chief-message").inputValue(), "Summarize today's work.");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await Promise.race([chatIncoming.promise, new Promise((_, reject) => {
    setTimeout(() => reject(new Error("Fixture did not receive the Chief message.")), 7500).unref();
  })]);
  const thinking = page.locator("#chief-history .ws-run-disclosure > summary").filter({ hasText: /Waiting for response/ });
  await thinking.waitFor();
  await page.locator(".ws-waiting-dots").waitFor();
  const checkGlass = async role => {
    const surface = page.locator(`[data-cloud="${role}"]:visible`).first();
    await surface.waitFor();
    const style = await surface.evaluate((el, role) => {
      const css = getComputedStyle(el);
      const probe = document.createElement("span");
      // Pending activity is presented as a workspace panel.
      probe.style.backgroundColor = role === "pending" ? "var(--cloud-panel)" : "var(--chat-glass)";
      el.append(probe);
      const glass = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return { background: css.backgroundColor, glass, radius: parseFloat(css.borderRadius),
        border: parseFloat(css.borderTopWidth), borderStyle: css.borderTopStyle };
    }, role);
    assert.equal(style.background, style.glass, role);
    assert.notEqual(style.background, "rgba(0, 0, 0, 0)", role);
    assert.ok(style.radius > 0, role);
    if (role === "pending" || role === "composer") {
      assert.ok(style.border > 0 && style.borderStyle !== "none", role);
    }
  };
  for (const role of ["owner", "pending", "composer"]) await checkGlass(role);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  assert.equal(await thinking.locator(".ws-waiting-dots i").first().evaluate(el => getComputedStyle(el).animationName), "none");
  await thinking.click();
  await capture("chief-thinking");
  const chatUrl = page.url();
  await page.reload();
  await thinking.waitFor();
  assert.equal(page.url(), chatUrl);
  assert.equal(await thinking.evaluate(el => el.parentElement.open), true);
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await thinking.locator(".ws-waiting-dots i").first().evaluate(el => getComputedStyle(el).animationName), "none");
  assert.equal(await page.locator("#chief-history .ws-run-section").filter({ hasText: "Thinking summary" }).isVisible(), false);
  chatRelease.resolve();
  await page.locator("#chief-history").getByText("The original fixture draft", { exact: true }).waitFor();
  assert.equal(await page.locator("#chief-history .ws-run-disclosure").evaluate(el => el.open), true);
  assert.equal(providerCalls, 2);
  const answerType = await page.locator(".chief-answer").first().evaluate(element => {
    const style = getComputedStyle(element);
    return { font: parseFloat(style.fontSize), leading: parseFloat(style.lineHeight) };
  });
  await checkGlass("answer");
  await capture("cloud-chat");
  assert.equal(answerType.font, 15);
  assert.ok(answerType.leading >= 22 && answerType.leading <= 24);
  await page.locator("#chief-activity-open").click();
  await page.locator("#chief-activity-dialog[open]").waitFor();
  assert.equal(await page.locator("#chief-activity-dialog").evaluate(dialog => dialog.matches(":modal")), false);
  await page.locator("#chief-activity-body").getByText("No job executing.", { exact: true }).waitFor();
  assert.match(await page.locator("#chief-activity-body").innerText(), /Finished/);
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page.locator("#chief-activity-body").getByRole("heading", { name: "Recent results" }).waitFor();
  assert.equal(await page.locator("#chief-activity-body").getByText("No job executing.", { exact: true }).isVisible(), false);
  await page.getByRole("button", { name: "All", exact: true }).click();
  await capture("chief-activity-desktop");
  await page.setViewportSize(phone);
  await page.waitForFunction(() => document.querySelector("#chief-activity-dialog").matches(":modal"));
  await capture("chief-activity-phone");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector("#chief-activity-dialog").open
    && document.activeElement === document.querySelector("#chief-conversation-menu summary"));
  await page.setViewportSize(desktop);
  await page.locator("#chief-card-open").click();
  await page.locator("#chief-card-edit").click();
  await page.getByLabel("Display name").fill("Alex");
  await page.setViewportSize(phone);
  await page.waitForFunction(() => !document.querySelector("#chief-layout").classList.contains("has-profile"));
  assert.equal(await page.locator("#chief-card-dialog").evaluate(dialog => dialog.open), false);
  assert.equal(await page.locator("#chief-profile-dialog").evaluate(dialog => dialog.matches(":modal")), true);
  assert.equal(await page.getByLabel("Display name").inputValue(), "Alex");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector("#chief-profile-dialog").open
    && document.activeElement.id === "chief-card-open");
  await page.setViewportSize(desktop);
  await page.locator("#chief-card-edit").click();
  await page.getByLabel("Display name").fill("Alex");
  await page.getByRole("button", { name: "Coral avatar", exact: true }).click();
  await page.locator('#chief-avatar-preview img[src^="data:image/png;base64,"]').waitFor();
  const coralAvatar = await page.locator("#chief-avatar-preview img").getAttribute("src");
  assert.match(coralAvatar, /^data:image\/png;base64,/);
  await page.getByRole("button", { name: "Save profile" }).click();
  await page.locator("#chief-profile-dialog").waitFor({ state: "hidden" });
  await page.waitForFunction(src => document.querySelector("#chief-card-avatar img")?.getAttribute("src") === src, coralAvatar);
  await page.reload();
  await page.waitForFunction(src => document.querySelector("#chief-card-avatar img")?.getAttribute("src") === src, coralAvatar);
  await page.locator("#chief-card-edit").click();
  await page.getByRole("button", { name: "Sage avatar" }).click();
  const image = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 24;
    const context = canvas.getContext("2d");
    context.fillStyle = "#52705d";
    context.fillRect(0, 0, 24, 24);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await page.locator("#chief-avatar-file").setInputFiles({ name: "avatar.png", mimeType: "image/png", buffer: Buffer.from(image, "base64") });
  await page.locator("#chief-avatar-preview img").waitFor();
  await page.getByRole("button", { name: "Save profile" }).click();
  await page.locator("#chief-profile-dialog").waitFor({ state: "hidden" });
  await page.locator("#chief-card-name").getByText("Alex", { exact: true }).waitFor();
  await page.getByLabel("Message your Chief of Staff").fill("Unsaved fixture follow-up");
  await page.waitForFunction(() => Object.values(JSON.parse(sessionStorage.getItem("archipelago.conversation:chief-of-staff:v1") ?? "{}").drafts ?? {})
    .includes("Unsaved fixture follow-up"));
  await page.reload();
  await page.locator("#chief-card-name").getByText("Alex", { exact: true }).waitFor();
  await page.locator("#chief-card-avatar img").waitFor();
  await page.waitForFunction(() => document.querySelector("#chief-message").value === "Unsaved fixture follow-up");
  assert.equal(await page.getByLabel("Message your Chief of Staff").inputValue(), "Unsaved fixture follow-up");
  await page.getByLabel("Message your Chief of Staff").fill("");
  assert.equal(await page.locator("#chief-card .chief-card-content").evaluate(el => getComputedStyle(el).animationName), "none");
  await page.locator("#chief-card-open").click();
  await page.locator("#chief-card-open").click();
  await page.locator("#chief-recent-open").focus();
  await page.setViewportSize(phone);
  await page.waitForFunction(() => document.querySelector("#chief-card-dialog").open && document.activeElement.id === "chief-recent-open");
  await page.setViewportSize(desktop);
  await page.waitForFunction(() => !document.querySelector("#chief-card-dialog").open && document.activeElement.id === "chief-recent-open");
  await page.locator("#chief-conversation-menu summary").click();
  await page.locator("#chief-rename-open").click();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.activeElement === document.querySelector("#chief-conversation-menu summary"));
  await capture("chief-completed");
  await page.locator("#chief-card-open").click();
  await page.setViewportSize(phone);
  const phoneGeometry = await page.evaluate(() => ({
    width: innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    overflow: [...document.querySelectorAll("body *")].filter(el => el.getClientRects().length && el.getBoundingClientRect().right > innerWidth + 1)
      .slice(0, 12).map(el => ({ tag: el.tagName, id: el.id, class: el.getAttribute("class"), right: el.getBoundingClientRect().right })),
  }));
  assert.ok(phoneGeometry.scrollWidth <= phoneGeometry.width + 1, JSON.stringify(phoneGeometry));
  await capture("chief-phone");
  await page.setViewportSize({ width: 320, height: 844 });
  await page.waitForFunction(() => {
    const name = document.querySelector("#chief-name");
    return name.clientWidth > 0 && name.scrollWidth <= name.clientWidth + 1;
  });
  assert.ok(await page.evaluate(() => [...document.querySelectorAll(".chief-header .chief-icon-control")]
    .filter(element => element.getClientRects().length)
    .every(element => element.getBoundingClientRect().width >= 44 && element.getBoundingClientRect().height >= 44)));
  await capture("chief-narrow");
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await page.waitForFunction(() => {
    const editor = document.querySelector("#chief-message");
    return editor.scrollHeight <= editor.clientHeight + 1;
  });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await capture("chief-enlarged-text");
  await page.evaluate(() => document.documentElement.style.removeProperty("font-size"));
  await page.setViewportSize(phone);
  await page.locator("#chief-conversation-menu summary").click();
  await page.getByRole("button", { name: "Archive", exact: true }).click();
  await page.getByRole("dialog", { name: "Archive chat" }).getByRole("button", { name: "Archive chat", exact: true }).click();
  await page.getByRole("heading", { name: "What can I help with?", exact: true }).waitFor();
  await page.getByRole("button", { name: "Chats", exact: true }).click();
  await page.getByRole("button", { name: "Archived", exact: true }).click();
  await page.getByRole("dialog", { name: "Chats" }).getByRole("link", { name: /Summarize today's work/ }).click();
  await page.locator("#chief-conversation-menu summary").click();
  await page.getByRole("button", { name: "Restore chat", exact: true }).click();
  await page.locator("#chief-archive-open:not([hidden])").waitFor({ state: "attached" });
  await page.locator("#chief-history").getByText("The original fixture draft", { exact: true }).waitFor();
  assert.equal(await page.locator("#chief-history .ws-run-disclosure").evaluate(el => el.open), true);
  console.log("Chief chat, real thinking state, reduced motion, reload recovery, and saved personalization verified.");
  assert.deepEqual(browserErrors, []);
  console.log("Workspace navigation, full-screen setup, practice, job composition, finance chart, and revenue validation verified.");

  const help = await browser.newPage({ viewport: phone });
  await help.route("**/*", route => /^https?:/.test(route.request().url()) ? route.abort() : route.continue());
  await help.goto(pathToFileURL(join(root, "Setup Help.html")).href);
  await help.keyboard.press(tabToLink);
  assert.equal(await help.getByRole("link", { name: "Skip to content" }).evaluate(el => el === document.activeElement), true);
  await help.getByRole("button", { name: "Fix it" }).click();
  await help.getByRole("heading", { name: "Run the setup check" }).waitFor();
  await help.screenshot({ path: join(out, "setup-help-phone.png") });
  console.log("Standalone setup help verified.");
} finally {
  release.resolve();
  chatRelease.resolve();
  await browserFixture.dispose();
}
