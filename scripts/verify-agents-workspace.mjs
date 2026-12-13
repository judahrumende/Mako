import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { createBrowserFixture, sendChatCompletion } from "./verification-fixture.mjs";

const evidence = await mkdtemp(join(tmpdir(), "archipelago-agents-proof-"));
console.log(`Evidence: ${evidence}`);
const browserFixture = await createBrowserFixture({ prefix: "archipelago-agents-fleet-", allowPaid: "1", openRouterKeyProbe: true });
let page;
let calls = 0;
try {
  await browserFixture.startProvider(createServer(async (req, res) => {
    for await (const chunk of req) void chunk;
    sendChatCompletion(res, {
      id: `workspace-visual-fixture-${++calls}`, model: "z-ai/glm-5.3-flash", usage: { prompt_tokens: 20, completion_tokens: 8, cost: 0.0000014 },
      message: { content: "I reviewed the owner’s requested comparison. The verified inputs need to be supplied before confirming the final figures.\n\nKeep `freight_cost` separate from landed cost in the draft. The next step is to review the source records." },
    });
  }));
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const origin = await browserFixture.listen(createDashboardServer());
  const post = async (path, body) => {
    const response = await fetch(origin + path, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.ok(response.ok, `${path} ${response.status}: ${await response.clone().text()}`);
    return response.json();
  };
  await browserFixture.launchBrowser(chromium, { channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" });
  const context = await browserFixture.newContext(origin, { viewport: { width: 1268, height: 789 }, reducedMotion: "reduce" });
  page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const capture = async name => { await page.evaluate(() => document.fonts.ready); await page.screenshot({ path: join(evidence, `${name}.png`) }); };
  const readCanvasRoles = () => page.evaluate(() => {
    const roleFill = role => {
      const probe = document.createElement("span");
      probe.style.cssText = `position:fixed;visibility:hidden;background:var(${role})`;
      document.documentElement.append(probe);
      const fill = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return fill;
    };
    return {
      theme: document.documentElement.dataset.theme,
      canvas: roleFill("--ac-canvas"),
      alias: roleFill("--canvas"),
    };
  });
  await page.goto(origin + "/agents");
  await page.locator("main").getByText("You don’t have any agents yet.", { exact: true }).waitFor();
  assert.equal(await page.locator("main").getByRole("link", { name: "Set up an agent" }).getAttribute("href"), "/agents/new");
  await capture("agents-empty");
  const agents = [["chief-of-staff", "Coral"], ["supplier-scout", "Supplier Scout"], ["review-buddy", "Review buddy"], ["ledger", "Ledger"], ["daily-brief", "Daily brief"], ["docs-helper", "Docs helper"]];
  for (const [id, name] of agents) await post("/api/agents", { id, name, instructions: "Use plain language.", openRouterKey: `${id}-fixture` });
  await page.goto(origin + "/agents?bot=supplier-scout&view=overview");
  const workforce = page.locator(".agents-observation-workforce");
  await workforce.getByRole("heading", { name: "Workforce milestone" }).waitFor();
  const workforceText = await workforce.innerText();
  assert.match(workforceText, /Launch day · target 1/);
  assert.match(workforceText, /Stored 6 · Active 0 · Idle 6 · Queued 0 · Suspended 0 · State unavailable 0 · Retired Unavailable/);
  assert.match(workforceText, /No schedule shortfall recorded/);
  assert.match(workforceText, /Live capacity unverified/);
  assert.match(workforceText, /Retired workforce identities are not recorded/);
  const avatar = await readFile(resolve("design-reference/archipelago-design-system/assets/coral.png"));
  await post("/api/chief/profile", { name: "Coral", avatar: `data:image/png;base64,${avatar.toString("base64")}`, description: "Chief of Staff", preference: "" });
  await page.goto(origin + "/agents?bot=chief-of-staff&auto=1");
  await page.locator("#chief-message").waitFor();
  await page.locator("#chief-message").fill("Review the freight assumptions and compare landed costs.");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.locator("#chief-history").getByText(/I reviewed the owner’s requested comparison/).waitFor({ timeout: 20000 });
  await page.locator("#chief-message").fill("Review the freight assumptions and compare landed costs.\nKeep the surcharge separate until I've checked it.");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.locator("#chief-history .chief-answer").nth(1).getByText(/Keep/).waitFor({ timeout: 20000 });
  await page.locator("#chief-message").fill("Unsaved follow-up");
  const receipt = page.locator("#chief-history .ws-run-disclosure").last();
  await receipt.locator("summary").click();
  await receipt.getByText(/glm-5.3-flash/).waitFor();
  await page.setViewportSize({ width: 1199, height: 789 });
  await page.getByRole("button", { name: "Open agent context" }).click();
  await page.getByRole("tab", { name: "Sources" }).click();
  await page.getByText("No sources linked to this work.", { exact: true }).waitFor();
  assert.equal(await page.locator("#chief-message").inputValue(), "Unsaved follow-up");
  assert.equal(await receipt.evaluate(el => el.open), true);
  await page.getByRole("tab", { name: "Sources" }).press("Home");
  assert.equal(await page.getByRole("tab", { name: "Home", exact: true }).getAttribute("aria-selected"), "true");
  const profile = page.getByRole("button", { name: "Edit Chief profile" });
  await profile.click();
  await page.getByRole("dialog", { name: "Chief of Staff profile" }).waitFor();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.activeElement.id === "chief-profile-open");
  await page.keyboard.press("Escape");
  const manageChats = page.getByRole("button", { name: "Manage chats" });
  await manageChats.click();
  await page.getByRole("button", { name: "Archived", exact: true }).click();
  await page.getByText("No archived conversations.", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.activeElement.id === "chief-conversations-open");
  const needs = page.locator('.agents-group[data-agents-key="Needs you"]');
  await page.getByRole("button", { name: "Open agent context" }).click();
  await needs.locator("summary").click();
  await page.getByRole("tab", { name: "Connectors", exact: true }).click();
  await page.locator(".agents-context-body").getByRole("link", { name: /Business tools.*Not configured/ }).waitFor();
  await page.getByRole("tab", { name: "Home", exact: true }).click();
  assert.equal(await needs.evaluate(node => node.open), false);
  await needs.locator("summary").click();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1268, height: 789 });
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await page.getByRole("button", { name: "Open agent context" }).click();
  const readCloudRoles = () => page.evaluate(() => {
    const roleFill = (selector, role) => {
      const owner = document.querySelector(selector);
      const probe = document.createElement("span");
      probe.style.cssText = `position:fixed;visibility:hidden;background:var(${role})`;
      owner.append(probe);
      const fill = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return fill;
    };
    const fill = node => getComputedStyle(node).backgroundColor;
    const selectedAgentRows = [...document.querySelectorAll('.agents-bot-row[aria-current="true"]')];
    const selectedAgent = selectedAgentRows[0];
    const selectedAgentStyle = selectedAgent && getComputedStyle(selectedAgent);
    const selectedAgentBounds = selectedAgent?.getBoundingClientRect();
    const unselectedAgentRows = [...document.querySelectorAll(".agents-bot-row:not([aria-current])")];
    return {
      canvasRole: roleFill(".agents-center", "--ac-canvas"),
      canvasFill: fill(document.querySelector(".agents-center")),
      panelRole: roleFill(".agents-inspector", "--cloud-panel"),
      inspectorFill: fill(document.querySelector(".agents-inspector")),
      inkRole: roleFill(".agents-inspector", "--ac-ink"),
      inspectorInk: getComputedStyle(document.querySelector(".agents-inspector")).color,
      series4: roleFill(":root", "--ac-series-4"),
      workingRole: roleFill(".agents-inspector", "--ac-working"),
      attentionRole: roleFill(".agents-inspector", "--ac-attention"),
      selectedAgentCount: selectedAgentRows.length,
      selectedAgentVisible: Boolean(selectedAgent && selectedAgentStyle.display !== "none" && selectedAgentStyle.visibility !== "hidden" && selectedAgentStyle.opacity !== "0" && selectedAgentBounds.width > 0 && selectedAgentBounds.height > 0),
      selectedAgentFill: selectedAgentStyle?.backgroundColor ?? null,
      unselectedAgentFills: unselectedAgentRows.map(fill),
      composerFill: fill(document.querySelector("#chief-composer .mp-composer")),
      sendFill: fill(document.querySelector("#chief-send")),
      activeTabAccentRole: roleFill('.agents-work-tab[aria-selected="true"]', "--ac-accent"),
      activeTabAccent: getComputedStyle(document.querySelector('.agents-work-tab[aria-selected="true"]'), "::after").backgroundColor,
    };
  });
  const assertSelectedAgentIsDistinct = (roles, theme) => {
    const alpha = Number(roles.selectedAgentFill?.match(/rgba?\([^/]+[,/]\s*([\d.]+)\s*\)$/)?.[1] ?? 1);
    assert.equal(roles.selectedAgentCount, 1, `${theme} has one selected Agent row`);
    assert.equal(roles.selectedAgentVisible, true, `${theme} selected Agent row is visible`);
    assert.ok(alpha > 0, `${theme} selected Agent row has a nontransparent fill`);
    assert.ok(roles.unselectedAgentFills.length > 0, `${theme} has an unselected Agent row for comparison`);
    assert.ok(roles.unselectedAgentFills.every(fill => fill !== roles.selectedAgentFill), `${theme} selected Agent row fill differs from every unselected row`);
  };
  const geometry = await page.evaluate(() => {
    const rect = selector => document.querySelector(selector).getBoundingClientRect();
    const bounds = selector => {
      const node = document.querySelector(selector);
      const box = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return {
        left: box.left, right: box.right, top: box.top, bottom: box.bottom,
        width: box.width, height: box.height,
        visible: style.display !== "none" && style.visibility !== "hidden" && box.width > 0 && box.height > 0,
      };
    };
    const color = selector => getComputedStyle(document.querySelector(selector)).backgroundColor;
    const w = selector => Math.round(rect(selector).width);
    const h = selector => Math.round(rect(selector).height);
    const tokens = getComputedStyle(document.documentElement);
    const tokenPx = value => {
      const amount = parseFloat(value);
      if (value.endsWith("rem")) return amount * parseFloat(getComputedStyle(document.documentElement).fontSize);
      if (value.endsWith("vw")) return amount * innerWidth / 100;
      return amount;
    };
    const clamp = (min, preferred, max) => Math.min(max, Math.max(min, preferred));
    const navMin = tokenPx(tokens.getPropertyValue("--ac-nav-min").trim());
    const navMax = tokenPx(tokens.getPropertyValue("--ac-nav-max").trim());
    const navShare = tokenPx(tokens.getPropertyValue("--ac-nav-share").trim());
    const contextMin = tokenPx(tokens.getPropertyValue("--ac-context-min").trim());
    const contextMax = tokenPx(tokens.getPropertyValue("--ac-context-max").trim());
    const contextShare = tokenPx(tokens.getPropertyValue("--ac-context-share").trim());
    const layoutColumns = getComputedStyle(document.querySelector(".agents-layout")).gridTemplateColumns.split(/\s+/).map(parseFloat);
    return {
      left: w("#ws-sidebar"), center: w(".agents-center"), inspector: w(".agents-inspector"),
      tabs: h(".agents-work-header"), footer: h(".agents-statusbar"),
      navBounds: bounds("#ws-sidebar"), centerBounds: bounds(".agents-center"),
      inspectorBounds: bounds(".agents-inspector"), composerBounds: bounds("#chief-composer .mp-composer"),
      navExpanded: document.querySelector("#ws-expand").getAttribute("aria-expanded") === "true",
      contextExpanded: document.querySelector(".agents-context-trigger").getAttribute("aria-expanded") === "true",
      layoutColumns, expectedNav: clamp(navMin, navShare, navMax), expectedContext: clamp(contextMin, contextShare, contextMax),
      contextMin, contextMax, viewport: { width: innerWidth, height: innerHeight },
      overflow: { horizontal: document.documentElement.scrollWidth > innerWidth + 1, vertical: document.documentElement.scrollHeight > innerHeight + 1 },
      canvas: color(".agents-center"), nav: color("#ws-sidebar"), inspectorFill: color(".agents-inspector"),
      composer: color("#chief-composer .mp-composer"), send: color("#chief-send"),
      font: getComputedStyle(document.body).fontFamily, geistLoaded: document.fonts.check('14px Geist'),
    };
  });
  console.log("Geometry", geometry);
  assert.equal(geometry.navExpanded, true, "the navigation panel is open through its real control");
  assert.equal(geometry.contextExpanded, true, "the context panel is open through its real control");
  assert.ok(geometry.navBounds.visible && geometry.inspectorBounds.visible, "both opened panels are visible");
  assert.ok(Math.abs(geometry.left - geometry.expectedNav) <= 1, "expanded navigation follows the documented width tokens");
  assert.ok(Math.abs(geometry.layoutColumns[1] - geometry.expectedContext) <= 1, "the inspector track follows the documented width tokens");
  assert.ok(geometry.inspector >= geometry.contextMin - 1 && geometry.inspector <= geometry.contextMax + 1, "the visible inspector stays within its documented width range");
  assert.ok(geometry.navBounds.right <= geometry.centerBounds.left + 1, "navigation does not overlap the conversation");
  assert.ok(geometry.centerBounds.right <= geometry.inspectorBounds.left + 1, "conversation does not overlap the inspector");
  assert.ok(geometry.inspectorBounds.right <= geometry.viewport.width + 1, "inspector stays inside the viewport");
  assert.ok(geometry.composerBounds.visible && geometry.composerBounds.bottom <= geometry.viewport.height + 1, "composer is visible inside the viewport");
  assert.deepEqual(geometry.overflow, { horizontal: false, vertical: false }, "the opened desktop layout does not overflow the viewport");
  const cloudRoles = await readCloudRoles();
  assert.equal(cloudRoles.canvasFill, cloudRoles.canvasRole, "Agents canvas uses the shared Cloud canvas role");
  assert.equal(cloudRoles.inspectorFill, cloudRoles.panelRole, "Agents inspector uses the shared Cloud panel role");
  assert.equal(cloudRoles.inspectorInk, cloudRoles.inkRole, "Agents inspector text uses the shared Cloud ink role");
  assert.equal(cloudRoles.workingRole, cloudRoles.series4, "working status on a Cloud surface uses the shared Files color role");
  assert.equal(cloudRoles.attentionRole, cloudRoles.series4, "attention status on a Cloud surface uses the shared Files color role");
  assertSelectedAgentIsDistinct(cloudRoles, "dark");
  const selectedFill = await page.locator('#ws-agent-tree .agents-bot-row[aria-current="true"]').evaluate(node => {
    const previousValue = node.style.getPropertyValue("background-color");
    const previousPriority = node.style.getPropertyPriority("background-color");
    node.style.setProperty("background-color", "transparent", "important");
    return { previousValue, previousPriority };
  });
  try {
    const canaryRoles = await readCloudRoles();
    assert.throws(() => assertSelectedAgentIsDistinct(canaryRoles, "dark canary"), /nontransparent fill/);
  } finally {
    await page.locator('#ws-agent-tree .agents-bot-row[aria-current="true"]').evaluate((node, previous) => {
      if (previous.previousValue) node.style.setProperty("background-color", previous.previousValue, previous.previousPriority);
      else node.style.removeProperty("background-color");
    }, selectedFill);
  }
  assert.equal(cloudRoles.activeTabAccent, cloudRoles.activeTabAccentRole, "active work tab uses the shared Cloud accent role");
  const reference = await context.newPage();
  const cloudReference = pathToFileURL(resolve("design-reference/cloud-library/index.html")).href;
  const referenceRoot = pathToFileURL(resolve("design-reference")).href;
  await reference.route(`${referenceRoot}/**`, route => route.continue());
  await reference.goto(cloudReference);
  await reference.locator(".composer .send").waitFor();
  const fills = await reference.locator(".composer").evaluate(node =>
    [node, node.querySelector(".send")].map(control => getComputedStyle(control).backgroundColor));
  await reference.close();
  const surface = await page.evaluate(() => {
    const card = document.createElement("section");
    card.className = "ar-card";
    document.body.append(card);
    const color = getComputedStyle(card).backgroundColor;
    card.remove();
    return color;
  });
  assert.equal(surface, cloudRoles.panelRole, "workspace cards use the shared Cloud panel role");
  assert.deepEqual([geometry.composer, geometry.send], fills, "composer and send match the approved Cloud reference");
  assert.ok(geometry.font.includes("Geist") && geometry.geistLoaded);
  assert.match(await page.locator(".agents-statusbar").textContent(), /Local workspace/);
  await capture("agents-receipt-1268");
  await receipt.locator("summary").click();
  await capture("agents-1268");
  const picker = page.locator("#chief-model-trigger");
  const modelDialog = page.getByRole("dialog", { name: "Choose model" });
  await picker.click();
  const glm = modelDialog.getByRole("radio", { name: "GLM 5.3 Flash · OpenRouter · None" });
  assert.equal(await glm.getAttribute("aria-checked"), "true");
  await capture("agents-model-picker-1268");
  await glm.click();
  await picker.click();
  const poll = page.waitForResponse(response => response.url() === `${origin}/api/chief/overview`, { timeout: 12000 });
  await poll;
  assert.equal(await glm.getAttribute("aria-checked"), "true");
  assert.equal(await glm.evaluate(node => node === document.activeElement), true);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => {
    const trigger = document.getElementById("chief-model-trigger");
    return trigger === document.activeElement;
  }, undefined, { timeout: 2000 });
  assert.equal(await page.locator("#chief-message").inputValue(), "Unsaved follow-up");
  for (const width of [1440, 1000, 390, 320]) {
    await page.setViewportSize({ width, height: 789 });
    await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth + 1);
    if (width === 1000) assert.equal(await page.locator("#ws-rail").evaluate(node => node.getBoundingClientRect().width), 68);
    await capture(`agents-${width}`);
    await picker.click();
    const bounds = await modelDialog.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width + 1 && bounds.y + bounds.height <= 790);
    assert.equal(await glm.getAttribute("aria-checked"), "true");
    await capture(`agents-model-picker-${width}`);
    await page.keyboard.press("Escape");
    if (width < 1200) {
      const trigger = page.getByRole("button", { name: "Open agent context" });
      await trigger.click();
      await page.getByRole("tab", { name: "Files", exact: true }).click();
      await capture(`agents-context-${width}`);
      await page.keyboard.press("Escape");
      assert.equal(await trigger.evaluate(el => el === document.activeElement), true);
      assert.equal(await page.locator("#chief-message").inputValue(), "Unsaved follow-up");
    }
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
  await page.setViewportSize({ width: 390, height: 789 });
  await page.locator("#ws-menu").click();
  await page.locator("#ws-agent-tree").getByText("Supplier Scout", { exact: true }).waitFor();
  await capture("agents-navigation-390");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.activeElement.id === "ws-menu");
  // Visual-only adapter records exercise presentations the current host cannot
  // produce (parallel external runners and their local discovery previews).
  await page.setViewportSize({ width: 1268, height: 789 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  let stale = false;
  await page.route("**/api/chief/overview", async route => {
    const response = await route.fetch();
    const data = await response.json();
    const now = Date.now();
    const record = (id, title, state, runner, minutes) => ({
      id, title, state, runner, agentId: "chief-of-staff", agentName: "Coral",
      startedAt: now - minutes * 60_000, lastObservedAt: now, fresh: !stale && state === "running",
      activity: state === "running" ? "Preparing response" : undefined,
      finishedAt: state === "succeeded" ? now : null, dueAt: now,
    });
    data.active = [
      record("visual-claude-run", "Review freight quote", "running", "claude-code", 6),
      record("visual-codex-run", "Compare landed costs", "running", "codex", 2),
      { ...record("visual-codex-wait", "Refresh freight rates", "running", "codex", 12), activity: "Waiting for response" },
      ...data.active,
    ];
    data.recent = [record("visual-codex-closed", "Normalise CSV rows", "succeeded", "codex", 3), ...data.recent];
    data.scheduled = [{ ...record("visual-plan", "Verify currency rounding", "queued", null, 0),
      startedAt: null, lastObservedAt: null, dueAt: now + 86_400_000 }, ...data.scheduled];
    data.sources = [{ title: "Freight rates · November", url: "https://example.com/freight", snippet: "Public search excerpt; full page not verified." }];
    data.searchUnavailable = stale;
    await route.fulfill({ response, json: data });
  });
  await page.goto(origin + "/agents");
  const live = page.locator("#ws-agent-tree").getByRole("link", { name: /Review freight quote/ });
  await live.waitFor();
  await page.locator(".agents-context-identity").getByText("2 working", { exact: true }).waitFor();
  assert.equal(await live.locator("img").getAttribute("alt"), "Claude Code");
  await page.waitForFunction(() => {
    const ring = document.querySelector('[data-agents-key="job-chief-of-staff-visual-claude-run"] .ac-spinner');
    return ring && getComputedStyle(ring).animationName === "ac-spin";
  });
  const liveNode = await live.elementHandle();
  const closed = page.locator("#ws-agent-tree").getByRole("link", { name: /Normalise CSV rows/ });
  assert.equal(await closed.locator("img").getAttribute("alt"), "Codex");
  assert.equal(await closed.locator('[data-state="done"]').count(), 1);
  const waiting = page.locator("#ws-agent-tree").getByRole("link", { name: /Refresh freight rates/ });
  assert.equal(await waiting.locator(".ac-spinner").count(), 0);
  await page.getByRole("tab", { name: "Sources" }).click();
  await page.getByLabel("Work context").selectOption("agent");
  const source = page.locator(".agents-context-body").getByRole("button", { name: /Freight rates/ });
  await source.click();
  await page.getByRole("dialog", { name: "Source details" }).getByText(/No verified page read/).waitFor();
  await capture("agents-source-preview-fixture");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.activeElement.classList.contains("ac-source"));
  await page.getByRole("tab", { name: "Home", exact: true }).click();
  await capture("agents-concurrent-visual-fixture");
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await live.locator(".ac-spinner").evaluate(node => getComputedStyle(node).animationName), "none");
  stale = true;
  await live.locator('[data-state="unavailable"]').waitFor();
  assert.equal(await live.locator(".ac-spinner").count(), 0);
  assert.equal(await live.evaluate((node, original) => node === original, liveNode), true);
  await capture("agents-stale-visual-fixture");
  await page.unroute("**/api/chief/overview");
  const launched = await post("/api/agents/supplier-scout/run", { requestId: crypto.randomUUID(), prompt: "Review the supplier quote and explain the differences." });
  await page.goto(origin + `/agents?bot=supplier-scout&run=${encodeURIComponent(launched.id)}`);
  await page.locator(".agents-job-answer").getByText(/I reviewed/).waitFor();
  await capture("agents-worker-run");
  assert.equal(await page.locator("main textarea").count(), 0);
  await page.goto(origin + "/jobs/new?agent=supplier-scout");
  const task = page.getByLabel("What should the agent do?");
  await task.waitFor();
  await task.fill("Review the next quote before dispatch.");
  await page.getByRole("button", { name: "Review job" }).click();
  assert.equal(await page.locator("#run-preview").textContent(), "Review the next quote before dispatch.");
  assert.equal(await page.getByRole("button", { name: "Start job" }).isVisible(), true);
  await capture("agents-worker-review");
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const route of ["/chief", "/workspace", "/agents", "/agents/chief-of-staff", "/agents?agent=chief-of-staff", "/jobs", "/jobs/new", "/inbox", "/work", "/finance", "/settings", "/help", "/agents/new", "/jobs/walkthrough", "/work?view=sample", "/classic"]) {
    await page.goto(origin + route);
    await page.evaluate(() => document.fonts.ready);
    const theme = await readCanvasRoles();
    assert.equal(theme.theme, "dark", route);
    assert.equal(theme.alias, theme.canvas, `${route} shared canvas alias follows the Cloud canvas role`);
    assert.match(await page.evaluate(() => getComputedStyle(document.body).fontFamily), /Geist/, route);
    console.log("Theme verified", route);
  }
  await page.goto(origin + "/settings");
  await page.getByRole("radio", { name: "Light", exact: true }).check();
  await page.goto(origin + "/agents?bot=chief-of-staff&auto=1");
  await page.locator(".agents-inspector").waitFor();
  const lightTheme = await readCanvasRoles();
  assert.equal(lightTheme.theme, "light");
  assert.equal(lightTheme.alias, lightTheme.canvas, "light shared canvas alias follows the Cloud canvas role");
  const lightCloudRoles = await readCloudRoles();
  assert.equal(lightCloudRoles.canvasFill, lightCloudRoles.canvasRole, "light Agents canvas uses the shared Cloud canvas role");
  assert.equal(lightCloudRoles.inspectorFill, lightCloudRoles.panelRole, "light Agents inspector uses the shared Cloud panel role");
  assert.equal(lightCloudRoles.inspectorInk, lightCloudRoles.inkRole, "light Agents inspector text uses the shared Cloud ink role");
  assert.equal(lightCloudRoles.workingRole, lightCloudRoles.series4, "light working status uses the shared Files color role");
  assert.equal(lightCloudRoles.attentionRole, lightCloudRoles.series4, "light attention status uses the shared Files color role");
  assertSelectedAgentIsDistinct(lightCloudRoles, "light");
  const lightSelectedFill = await page.locator('#ws-agent-tree .agents-bot-row[aria-current="true"]').evaluate(node => {
    const previousValue = node.style.getPropertyValue("background-color");
    const previousPriority = node.style.getPropertyPriority("background-color");
    node.style.setProperty("background-color", "transparent", "important");
    return { previousValue, previousPriority };
  });
  try {
    const lightCanaryRoles = await readCloudRoles();
    assert.throws(() => assertSelectedAgentIsDistinct(lightCanaryRoles, "light canary"), /nontransparent fill/);
  } finally {
    await page.locator('#ws-agent-tree .agents-bot-row[aria-current="true"]').evaluate((node, previous) => {
      if (previous.previousValue) node.style.setProperty("background-color", previous.previousValue, previous.previousPriority);
      else node.style.removeProperty("background-color");
    }, lightSelectedFill);
  }
  assert.equal(lightCloudRoles.activeTabAccent, lightCloudRoles.activeTabAccentRole, "light active work tab uses the shared Cloud accent role");
  assert.deepEqual([lightCloudRoles.composerFill, lightCloudRoles.sendFill], fills, "light composer and send match the approved Cloud reference");
  await capture("agents-light");
  await page.goto(origin + "/settings");
  await page.getByRole("radio", { name: "System", exact: true }).check();
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(origin + "/agents");
  await page.locator(".agents-inspector").waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");
  assert.deepEqual(errors, []);
  console.log("Agents route, model picker, receipts, draft, inspector, responsive layouts, and sitewide theme verified.");
} catch (error) {
  await page?.screenshot({ path: join(evidence, "failure.png") });
  console.error(await page?.locator("main").innerText());
  throw error;
} finally {
  await browserFixture.dispose();
}
