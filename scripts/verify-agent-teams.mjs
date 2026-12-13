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
  const origin = await fixture.listen(createDashboardServer());
  await fixture.launchBrowser(process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium);
  const context = await fixture.newContext(origin, { reducedMotion: "reduce" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const main = page.locator("main");
  await page.goto(origin + "/agents");
  await main.getByText("Observe Coral.").waitFor();
  await page.locator("#ws-expand").click();
  await page.getByRole("button", { name: "Pin Worker 4949", exact: true }).click();
  await page.goto("about:blank");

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
  withTeamLock(db => {
    for (let i = 1; i <= 50; i++) {
      db.prepare("INSERT INTO transfers(workerId,managerId,previousRevision,transferredAt) VALUES (?,?,0,?)")
        .run(`worker-${i === 50 ? 4949 : i}`, `chief-${i}`, Date.now());
    }
    db.prepare("INSERT INTO chief_promotion VALUES (1,'fixture','chief-1','chief-2',50,?)").run(Date.now());
  });
  const roster = await fetch(origin + "/api/agents?roster=worker-4949").then(response => response.json());
  assert.equal(roster.agents.find(agent => agent.id === "worker-4949").managerId, "chief-50");
  assert.equal(roster.agents.find(agent => agent.id === "chief-of-staff").role, "principal");
  await page.goto(origin + "/agents");
  await main.getByText("Observe Coral.").waitFor();
  const pinned = main.getByRole("link", { name: /Principal Chief of Staff · Pinned chat/ });
  assert.equal(await pinned.getAttribute("href"), "/chief");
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
  await allTeams.click();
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
  }
  await directory.getByRole("button", { name: "Teams" }).click();
  await search.fill("Team 50");
  await directory.getByRole("button", { name: /Team 50/ }).click();
  await page.route("**/api/agents?roster=*", route => route.abort());
  await directory.getByText(/Last confirmed Teams/).waitFor();
  await directory.getByRole("link", { name: /Worker 4949/ }).waitFor();
  await page.unroute("**/api/agents?roster=*");
  const ledger = join(fixture.fleet, "teams.db");
  renameSync(ledger, ledger + ".saved");
  mkdirSync(ledger);
  await directory.getByText(/Some Team assignments are unavailable/).waitFor();
  assert.doesNotMatch(await directory.innerText(), /Managing Chief/);
  await main.getByText(/Manager unavailable/).waitFor();
  rmdirSync(ledger);
  await directory.getByRole("link", { name: /Coral.*Managing Chief/ }).waitFor();
  assert.doesNotMatch(await directory.innerText(), /Chief 50|Principal/);
  assert.ok(await search.evaluate(input => document.activeElement === input));
  renameSync(ledger + ".saved", ledger);
  await directory.getByRole("link", { name: /Chief 50.*Managing Chief/ }).waitFor();
  await directory.getByRole("link", { name: /Chief 50.*Managing Chief/ }).click();
  await main.getByText("Observe Chief 50.").waitFor();
  await pinned.click();
  await page.getByRole("textbox", { name: "Message your Chief of Staff" }).waitFor();
  assert.equal(new URL(page.url()).pathname, "/chief");
  await page.route("**/api/agents?roster=*", route => route.fulfill({ status: 403, json: { error: "Local access only." } }));
  await page.goto(origin + "/agents");
  await main.getByText("Agent access unavailable.").waitFor();
  assert.doesNotMatch(await main.innerText(), /Set up an agent|Worker 4949/);
  assert.deepEqual(errors, []);
  console.log("Verified Team 50, Worker 4949, Chief 50, pins, keyboard, stale and single-Chief recovery.");
} finally {
  await fixture.dispose();
}
