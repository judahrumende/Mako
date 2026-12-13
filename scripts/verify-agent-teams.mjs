import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "agent-teams-", allowPaid: "0" });
try {
  process.env.ARCHIPELAGO_FIXTURE_URL = "http://127.0.0.1:1";
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { createConfiguredAgent } = await import("../src/local-config.ts");
  const { createDatabase } = await import("../src/state/database.ts");
  const { withTeamLock } = await import("../src/team-ownership.ts");
  const add = (id, name, teamChief = false) => createConfiguredAgent({
    id, name, teamChief, instructions: `Observe ${name}.`, openRouterKey: "fixture",
  });
  await add("chief-of-staff", "Coral");
  await add("worker-4949", "Worker 4949");
  const key = join(fixture.fleet, "agents", "worker-4949", "credentials", "openrouter.key");
  renameSync(key, key + ".saved");
  const origin = await fixture.listen(createDashboardServer());
  const worker = async selection => (await fetch(`${origin}/api/agents?roster=${selection}`).then(response => response.json()))
    .agents.find(agent => agent.id === "worker-4949");
  assert.equal((await worker("")).attentionCount, 1);
  assert.equal((await worker("worker-4949")).attentionCount, 1);
  const profile = join(fixture.fleet, "agents", "worker-4949", "agent.json");
  renameSync(profile, profile + ".saved");
  assert.equal((await worker("")).state, "unavailable");
  renameSync(profile + ".saved", profile);
  await fixture.launchBrowser(process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium);
  const context = await fixture.newContext(origin, { reducedMotion: "reduce" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const main = page.locator("main");
  const originalChat = crypto.randomUUID();
  const laterChat = crypto.randomUUID();
  function recordChat(id, text) {
    const db = createDatabase(join(fixture.fleet, "agents", "chief-of-staff", "state.db"));
    try {
      db.raw.prepare("INSERT INTO chief_conversations(id,title,updatedAt) VALUES (?,?,?)").run(id, text, Date.now());
      db.raw.prepare(`INSERT INTO chief_messages(id,conversationId,text,prompt,createdAt,dispatchError)
        VALUES (?,?,?,?,?,?)`).run(crypto.randomUUID(), id, text, text, Date.now(), "Fixture stopped.");
    } finally { db.close(); }
  }
  recordChat(originalChat, "Original Owner instructions");
  await page.goto(origin + "/agents");
  await main.getByText("Observe Coral.").waitFor();
  const pinned = main.getByRole("link", { name: /Coral.*Pinned chat/ });
  const pinnedUrl = `/chief?chat=${originalChat}`;
  assert.equal(await pinned.getAttribute("href"), pinnedUrl);
  await page.locator("#ws-expand").click();
  await page.locator('a[href="/agents/worker-4949?tab=settings"]').filter({ hasText: "Check agent setup" }).waitFor();
  const tree = page.locator("#ws-agent-tree");
  await tree.getByText("Filters").press("Enter");
  await tree.getByRole("combobox", { name: "Agent status" }).selectOption("attention");
  await tree.getByRole("link", { name: /Worker 4949.*Needs a key/ }).waitFor();
  await tree.getByRole("combobox", { name: "Agent status" }).selectOption("all");
  await tree.getByText("Filters").press("Enter");
  renameSync(key + ".saved", key);
  assert.equal((await worker("")).attentionCount, 0);
  await page.getByRole("button", { name: "Pin Worker 4949", exact: true }).click();
  await page.goto("about:blank");
  recordChat(laterChat, "Later Owner instructions");

  // The current creation flow forms two Teams. Seed a larger historical ledger for browsing.
  const template = join(fixture.fleet, "template.db");
  createDatabase(template).close();
  function addIdle(id, name, teamChief) {
    const directory = join(fixture.fleet, "agents", id);
    mkdirSync(directory);
    writeFileSync(join(directory, "agent.json"), JSON.stringify({
      name, teamChief, instructions: `Observe ${name}.`, keyEnv: "ARCHIPELAGO_KEY_FIXTURE",
      lifetimeLimitNanos: 1_000_000, dailyLimitNanos: 1_000_000, maxTurns: 1,
    }));
    copyFileSync(template, join(directory, "state.db"));
  }
  for (let i = 1; i <= 50; i++) {
    addIdle(`chief-${i}`, `Chief ${i}`, true);
    if (i < 50) addIdle(`worker-${i}`, `Worker ${i}`, false);
  }
  for (let i = 100; i < 112; i++) addIdle(`worker-${i}`, `Worker ${i}`, false);
  withTeamLock(db => {
    for (let i = 1; i <= 50; i++) {
      db.prepare("INSERT INTO transfers(workerId,managerId,previousRevision,transferredAt) VALUES (?,?,0,?)")
        .run(`worker-${i === 50 ? 4949 : i}`, `chief-${i}`, Date.now());
    }
    db.prepare("INSERT INTO chief_promotion VALUES (1,'fixture','chief-1','chief-2',2,?)").run(Date.now());
  });
  const roster = await fetch(origin + "/api/agents?roster=worker-4949").then(response => response.json());
  assert.equal(roster.agents.find(agent => agent.id === "worker-4949").managerId, "chief-50");
  assert.equal(roster.agents.find(agent => agent.id === "chief-of-staff").role, "principal");
  await page.goto(origin + "/agents");
  await main.getByText("Observe Coral.").waitFor();
  assert.match(await pinned.innerText(), /Principal Chief of Staff · Pinned chat/);
  assert.equal(await pinned.getAttribute("href"), pinnedUrl);
  const search = main.getByRole("searchbox", { name: "Find Teams or agents" });
  await search.fill("Team 50");
  await search.press("Enter");
  await main.getByRole("link", { name: /Chief 50.*Managing Chief/ }).waitFor();
  await main.getByRole("link", { name: /Worker 4949/ }).click();
  await main.getByText("Observe Worker 4949.").waitFor();
  await main.getByRole("link", { name: /Chief 50.*Managing Chief/ }).waitFor();
  await page.getByRole("button", { name: "Unpin Worker 4949", exact: true }).waitFor();
  assert.ok(await page.locator("#ws-agent-tree a").count() < 60);
  assert.ok(await main.getByRole("link").count() < 40);
  const directory = main.getByRole("region", { name: "Fleet hierarchy" });
  const allTeams = directory.getByRole("button", { name: "All Teams" });
  const next = directory.getByRole("button", { name: "Next" });
  const previous = directory.getByRole("button", { name: "Previous" });
  const focused = locator => locator.evaluate(node => document.activeElement === node);
  await allTeams.press("Enter");
  await next.press("Enter");
  assert.ok(await focused(directory.getByRole("button", { name: /^Team 13\b/ })));
  await previous.press("Space");
  await directory.getByRole("button", { name: /^Team 1\b/ }).press("Enter");
  await next.press("Enter");
  assert.ok(await focused(directory.getByRole("link", { name: /Worker 111/ })));
  await previous.press("Enter");
  await next.focus();
  withTeamLock(db => db.exec(`INSERT INTO transfers(workerId,managerId,previousRevision,transferredAt)
    VALUES ('worker-1','chief-3',1,1), ('worker-2','chief-3',2,1)`));
  await next.waitFor({ state: "hidden" });
  assert.ok(await focused(search), "Next disappeared without handing off focus");
  await allTeams.press("Enter");
  await directory.getByRole("button", { name: /Team 2\b.*Chief 2.*0 Workers/ }).press("Enter");
  await directory.getByText("No Workers recorded.").waitFor();
  await allTeams.press("Enter");
  await search.fill("Team 49");
  await directory.getByRole("button", { name: /Team 49/ }).click();
  await allTeams.click();
  await search.fill("Team 50");
  await directory.getByRole("button", { name: /Team 50/ }).click();
  await directory.getByRole("link", { name: /Chief 50.*Managing Chief/ }).waitFor();
  assert.doesNotMatch(await directory.innerText(), /Chief 49/);
  const move = (manager, prior) => withTeamLock(db =>
    db.prepare("INSERT INTO transfers(workerId,managerId,previousRevision,transferredAt) VALUES ('worker-4949',?,?,?)")
      .run(manager, prior, Date.now()).lastInsertRowid);
  const revision = move("chief-49", 50);
  await directory.getByRole("link", { name: /Chief 49.*Managing Chief/ }).waitFor();
  move("chief-50", revision);
  await directory.getByRole("link", { name: /Chief 50.*Managing Chief/ }).waitFor();
  await directory.getByRole("button", { name: "Chiefs of Staff" }).click();
  await search.fill("chief-49");
  await directory.getByRole("link", { name: /Chief 49/ }).waitFor();
  await directory.getByRole("button", { name: "Agents" }).click();
  await search.fill("worker-4949");
  await directory.getByRole("link", { name: /Worker 4949/ }).waitFor();
  for (const theme of ["light", "dark"]) {
    await page.evaluate(value => window.archipelagoTheme.setPreference(value), theme);
    for (const width of [1440, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 600 });
      assert.ok(await directory.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && document.body.scrollWidth <= innerWidth + 1), `${theme} ${width}`);
    }
    await directory.getByRole("button", { name: "Teams", exact: true }).press("Enter");
    await next.press("Enter");
    await directory.getByRole("button", { name: /^Team 13\b/ }).press("Enter");
    await directory.getByRole("link", { name: /Chief 13.*Managing Chief/ }).waitFor();
    await allTeams.press("Enter");
    await search.fill("Team 50");
    await search.press("Enter");
    await directory.getByRole("link", { name: /Worker 4949/ }).waitFor();
    const open = page.getByRole("button", { name: "Open agent context" });
    await open.press("Enter");
    const drawer = page.getByRole("dialog", { name: "Agent context" });
    const close = drawer.getByRole("button", { name: "Close context" });
    assert.ok(await focused(close));
    await page.keyboard.press("Tab");
    assert.ok(await focused(drawer.getByRole("tab", { selected: true })));
    await page.keyboard.press("ArrowRight");
    assert.ok(await focused(drawer.getByRole("tab", { selected: true })));
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "hidden" });
    assert.ok(await focused(open));
    await page.locator("#ws-menu").press("Enter");
    await tree.getByText("Filters").press("Enter");
    const filter = tree.getByRole("searchbox", { name: "Search agents" });
    await filter.fill("worker-4949");
    await tree.getByRole("link", { name: /Worker 4949/ }).waitFor();
    await filter.fill("");
    await tree.getByText("Filters").press("Enter");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.activeElement.id === "ws-menu");
  }
  await page.route("**/api/agents?roster=*", route => route.abort());
  await directory.getByText(/Last confirmed Teams/).waitFor();
  await directory.getByRole("link", { name: /Worker 4949/ }).waitFor();
  await page.unroute("**/api/agents?roster=*");
  await allTeams.focus();
  const ledger = join(fixture.fleet, "teams.db");
  renameSync(ledger, ledger + ".saved");
  withTeamLock(() => {});
  await directory.getByRole("link", { name: /Coral.*Managing Chief/ }).waitFor();
  assert.ok(await focused(search), "All Teams disappeared without handing off focus");
  await pinned.focus();
  renameSync(ledger, ledger + ".single");
  mkdirSync(ledger);
  await directory.getByText(/Some Team assignments are unavailable/).waitFor();
  assert.doesNotMatch(await directory.innerText(), /Managing Chief/);
  await main.getByText(/Manager unavailable/).waitFor();
  assert.ok(await focused(pinned));
  rmdirSync(ledger);
  await directory.getByRole("link", { name: /Coral.*Managing Chief/ }).waitFor();
  assert.doesNotMatch(await directory.innerText(), /Chief 50|Principal/);
  assert.ok(await focused(pinned));
  renameSync(ledger + ".saved", ledger);
  await directory.getByRole("link", { name: /Chief 50.*Managing Chief/ }).waitFor();
  await directory.getByRole("link", { name: /Chief 50.*Managing Chief/ }).click();
  await main.getByText("Observe Chief 50.").waitFor();
  const editor = page.getByRole("textbox", { name: "Message your Chief of Staff" });
  await page.goto(`${origin}/chief?chat=${laterChat}`);
  await page.locator(".chief-bubble").getByText("Later Owner instructions").waitFor();
  await page.route("**/api/chief/conversations/*/messages", route => route.abort());
  await editor.fill("Keep this pending draft");
  await page.getByRole("button", { name: "Send message" }).click();
  await page.getByRole("button", { name: "Retry same message" }).waitFor();
  await page.goto(`${origin}/agents?bot=chief-50&view=overview`);
  await pinned.click();
  const transcript = page.locator(".chief-bubble").getByText("Original Owner instructions");
  await transcript.waitFor();
  await page.reload();
  await transcript.waitFor();
  assert.equal(new URL(page.url()).searchParams.get("chat"), originalChat);
  await page.locator("#chief-recover-link").click();
  await page.getByRole("button", { name: "Retry same message" }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("chat"), laterChat);
  assert.equal(await editor.inputValue(), "Keep this pending draft");
  await page.route("**/api/agents?roster=*", route => route.fulfill({ status: 403, json: { error: "Local access only." } }));
  await page.goto(origin + "/agents");
  await main.getByText("Agent access unavailable.").waitFor();
  assert.doesNotMatch(await main.innerText(), /Set up an agent|Worker 4949/);
  assert.deepEqual(errors, []);
  console.log("Verified Team 50, Worker 4949, Chief 50, pins, keyboard, stale and single-Chief recovery.");
} finally {
  await fixture.dispose();
}
