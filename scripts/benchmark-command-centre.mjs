// Run separately for each size, in a fresh Node process. JSON lines contain no
// chat text, buyer IDs or financial values. Keep stdout even on a failed gate.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cpus, loadavg, totalmem, platform, release, arch } from "node:os";
import { parseArgs } from "node:util";
import Database from "better-sqlite3";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";
import { performanceBatch } from "./command-centre-rollout.mjs";

const { values } = parseArgs({ options: {
  size: { type: "string" }, count: { type: "string", default: "200" }, funds: { type: "boolean" }, eligible: { type: "boolean" },
} });
const size = Number(values.size);
assert.ok(!values.funds || !values.eligible, "Choose one diagnostic");
assert.ok(size === 1 || size === 100, "Pass --size 1 or --size 100");
assert.ok(Number.isInteger(+values.count) && +values.count > 0 && +values.count <= 200, "Use 1–200 queries");

assert.equal(process.versions.node.split(".")[0], "22");
const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
const mode = values.eligible ? "eligible" : values.funds ? "operating_funds" : "portfolio";
const portfolioLead = size === 100 ? "97 of 100 assessed" : "1 of 1 assessed";
const single = values.funds
  ? { group: mode, operation: mode, text: "What are my operating funds?", lead: "A$200" }
  : { group: mode, operation: mode, text: "Which Businesses qualify?", lead: portfolioLead };

// A separate completion run against whole labelled groups from the frozen #481
// corpus. Never infer expected answers from resolveCommand or count uncovered
// requests as successfully completed. Explicit authority and context require
// different fixtures from this disconnected portfolio.
function completionCases() {
  const lines = readFileSync(new URL("../src/__tests__/fixtures/command-language.txt", import.meta.url), "utf8");
  const groups = new Map([
    ["portfolio", { group: "portfolio", operation: "portfolio", lead: portfolioLead }],
    ["earnings", { group: "earnings", operation: "finance", lead: "Reconciled net profit unknown" }],
    ["spendable", { group: "spendable", operation: "finance", lead: "Spendable now A$150.00" }],
    ["payouts", { group: "payouts", operation: "finance", lead: "Pre-launch" }],
    ["by:50000", { group: "increase", operation: "simulation", lead: "A$700", expected: 70000 }],
    ["to:50000", { group: "target", operation: "simulation", lead: "A$500", expected: 50000 }],
  ]);
  const cases = [];
  let label, eligible = 0;
  for (const text of lines.trim().split("\n")) {
    if (text.startsWith("# ")) { label = text.slice(2); continue; }
    if (label !== "clarify" && label !== "unsupported") eligible++;
    if (groups.has(label)) cases.push({ ...groups.get(label), text });
  }
  return { cases, eligible };
}
const workload = values.eligible ? completionCases() : { cases: Array(Number(values.count)).fill(single) };
const count = workload.cases.length;
const print = row => console.log(JSON.stringify(row));
const samples = [];
const deadline = 15000;
const fixture = await createBrowserFixture({ prefix: "mako-benchmark-", allowPaid: "0" });
for (const key of Object.keys(process.env)) {
  if (key.startsWith("ARCHIPELAGO_COMMAND_CENTRE_")) delete process.env[key];
}
process.env.ARCHIPELAGO_COMMAND_CENTRE_LOCAL = "1";
process.env.ARCHIPELAGO_COMMAND_CENTRE_PORTFOLIO = "1";
if (values.eligible) {
  process.env.ARCHIPELAGO_COMMAND_CENTRE_FINANCE = "1";
  process.env.ARCHIPELAGO_COMMAND_CENTRE_SIMULATIONS = "1";
}
let unexpected = 0, pageErrors = 0;
const guarded = fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname !== "127.0.0.1") unexpected++;
  return guarded(input, init);
};

// Start in capture phase before the app handles the real Enter key. A matching
// reply must be new, visible in the viewport and survive a paint opportunity.
// Both timestamps are from the page, excluding Playwright transport time.
function armClock(lead) {
  const previous = new Set([...document.querySelectorAll("[data-command-turn]")].map(r => r.dataset.commandTurn));
  window.painted = new Promise(resolve => {
    document.addEventListener("keydown", function submitted(event) {
      if (event.key !== "Enter") return;
      document.removeEventListener("keydown", submitted, true);
      const start = performance.now();
      function frame() {
        if (performance.now() - start >= 15000) return resolve(null);
        const reply = [...document.querySelectorAll("[data-command-turn]")].at(-1);
        if (!reply || previous.has(reply.dataset.commandTurn) || !reply.innerText.includes(lead) ||
            !reply.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return requestAnimationFrame(frame);
        const box = reply.getBoundingClientRect();
        if (box.top >= innerHeight || box.bottom <= 0 || !box.width) return requestAnimationFrame(frame);
        requestAnimationFrame(() => {
          if (!reply.isConnected || !reply.innerText.includes(lead)) return frame();
          resolve({ ms: performance.now() - start, id: reply.dataset.commandTurn });
        });
      }
      requestAnimationFrame(frame);
    }, true);
  });
}

async function measure(page, { text, operation, lead, expected }) {
  const editor = page.getByRole("textbox", { name: "Message your Chief of Staff" });
  const send = page.getByRole("button", { name: "Send message" });
  await editor.fill(text);
  // A reply can paint before the previous request has released its send lock.
  // Wait for readiness *before* pressing Enter. Never retry a submitted turn.
  if (!await send.isEnabled()) {
    try {
      await page.waitForFunction(button => !button.disabled, await send.elementHandle(), { timeout: 3000 });
    } catch (error) {
      if (error.name !== "TimeoutError") throw error;
      return { result: "refused", stage: "composer" };
    }
  }
  await page.evaluate(armClock, lead);
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/chief/commands"),
    editor.press("Enter"),
  ]);
  const body = await response.json();
  if (!response.ok()) return { result: body.code === "clarify" ? "clarified" :
    response.status() === 422 || response.status() === 403 ? "refused" : "error", status: response.status() };
  if (body.requestId !== response.request().postDataJSON().requestId || body.status !== "accepted" ||
      body.jobId !== null || body.approvalId !== null ||
      JSON.stringify(body).includes("private-")) return { result: "unsafe" };
  if (body.kind === "clarification") return { result: "clarified" };
  if (body.operationType !== operation || body.state !== "completed") return { result: "wrong-answer" };
  const row = key => body.rows.find(item => item.key === key);
  if (operation === "simulation" && (row("seed")?.recorded !== 20000 || row("seed")?.calculated !== expected ||
      row("reserve")?.calculated !== 5000 || row("additionalOwnerPayout")?.calculated !== null ||
      row("additionalProfit")?.calculated !== null)) return { result: "unsafe" };
  if (operation === "finance" && (row("profit")?.calculated !== null || row("ownerReceipts")?.recorded !== null ||
      row("ownerReceipts")?.reason !== "pre_launch")) return { result: "unsafe" };
  if (operation === "operating_funds" && body.rows[0]?.recorded !== 20000) return { result: "unsafe" };
  if (operation === "portfolio" && (body.coverage.total !== size || body.coverage.assessed !== (size === 1 ? 1 : 97) ||
      body.summary.qualified !== (size === 1 ? 1 : 96) ||
      body.summary.weeklyNetCents !== (size === 1 ? 70000 : null))) return { result: "unsafe" };
  if (!body.output.includes(lead)) return { result: "unknown" };
  const painted = await page.evaluate(() => window.painted);
  if (!painted || painted.ms >= deadline) return { result: "timeout", ms: deadline };
  if (painted.id !== body.requestId) return { result: "wrong-turn" };
  return { result: "rendered", ms: painted.ms };
}

// A withdrawal is outside the timed batch. The original saved turn must still
// render after reload and a new denied submission must remain editable.
async function withdraw(page) {
  const turn = page.locator("[data-command-turn]").last();
  const id = await turn.getAttribute("data-command-turn");
  const before = await turn.innerText();
  process.env.ARCHIPELAGO_COMMAND_CENTRE_PORTFOLIO = "0";
  await page.reload();
  const saved = page.locator(`[data-command-turn="${id}"]`);
  assert.equal(await saved.innerText(), before);
  const editor = page.getByRole("textbox", { name: "Message your Chief of Staff" });
  await editor.fill(single.text);
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/chief/commands"),
    page.getByRole("button", { name: "Send message" }).click(),
  ]);
  assert.ok([403, 422].includes(response.status()));
  assert.equal((await response.json()).rejection, true);
  await page.waitForFunction(element => !element.readOnly && !element.disabled, await editor.elementHandle());
  assert.equal(await editor.inputValue(), single.text);
  assert.equal(await saved.innerText(), before);
}

try {
  const { createConfiguredAgent, stateFile } = await import("../src/local-config.ts");
  const { withFinance } = await import("../src/manual-finance.ts");
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { seedScalePortfolio } = await import("../src/__tests__/fixtures/command-scale.ts");
  const { readUsage, spendingTotals } = await import("../src/state/provider-usage.ts");
  const directory = await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Fixture", openRouterKey: "fixture" });
  withFinance(store => store.saveBudget({ seedCents: 20000, reserveCents: 5000, reinvestPercent: 25, minimumReturnPercent: 200 }));
  seedScalePortfolio(size, Date.now());
  const origin = await fixture.listen(createDashboardServer());
  const browser = await fixture.launchBrowser(engine, { headless: true });
  const context = await fixture.newContext(origin, { viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
  const page = await context.newPage();
  const beforePay = await fetch(origin + "/api/pay-wallet").then(r => r.json());
  const beforeFinance = await fetch(origin + "/api/payments").then(r => r.json());
  page.setDefaultTimeout(deadline);
  page.on("pageerror", () => pageErrors++);
  page.on("request", request => {
    if (new URL(request.url()).origin !== origin || request.url().endsWith("/messages") && request.method() === "POST") unexpected++;
  });
  print({ type: "conditions", mode, size, count, deadline, platform: platform(), release: release(), arch: arch(),
    cpu: cpus()[0].model, cores: cpus().length, ram: totalmem(), node: process.version, engine: engine.name(),
    browser: browser.version(), load: loadavg(), at: new Date().toISOString(), viewport: "1440x900", headless: true });
  await page.goto(origin + "/chief?new=1");
  await page.getByRole("textbox", { name: "Message your Chief of Staff" }).waitFor();
  for (let i = 0; i < count; i++) {
    let sample;
    try {
      sample = await measure(page, workload.cases[i]);
    } catch (error) {
      sample = error.name === "TimeoutError" ? { result: "timeout", ms: deadline } : { result: "error" };
    }
    samples.push(sample);
    print({ type: "query", ordinal: i + 1, group: workload.cases[i].group, ...sample });
    if (unexpected || sample.result === "unsafe") break;
    if (sample.result === "timeout" || sample.result === "error") await page.reload();
  }
  let withdrawal = "unverified";
  if (mode === "portfolio" && !unexpected && samples.at(-1)?.result === "rendered") {
    try { await withdraw(page); withdrawal = "retained"; }
    catch { withdrawal = "failed"; }
  }
  const db = new Database(stateFile(directory), { readonly: true });
  try {
    if (readUsage(db).attempts || spendingTotals(db, 1).lifetime) unexpected++;
  } finally { db.close(); }
  const afterPay = await fetch(origin + "/api/pay-wallet").then(r => r.json());
  const afterFinance = await fetch(origin + "/api/payments").then(r => r.json());
  if (JSON.stringify(beforePay) !== JSON.stringify(afterPay) ||
      JSON.stringify(beforeFinance.budget) !== JSON.stringify(afterFinance.budget)) unexpected++;
  const jobs = await fetch(origin + "/api/jobs?group=all").then(r => r.json());
  if (jobs.jobs.length || jobs.partial.length) unexpected++;
  const batch = performanceBatch(size, samples);
  const gate = mode === "portfolio" && batch.passed && !unexpected && !pageErrors && withdrawal === "retained";
  if (values.eligible) {
    const { completed, timeouts, errors, refused, clarified, unknown } = batch;
    print({ type: "completion", eligible: workload.eligible, covered: count, attempted: samples.length,
      unverified: workload.eligible - samples.length, completed, timeouts, errors, refused, clarified, unknown,
      unexpected, pageErrors, gate });
  } else {
    print({ type: "summary", mode, ...batch, unexpected, pageErrors, withdrawal, load: loadavg(), gate });
  }
  if (!gate) process.exitCode = 1;
} finally {
  await fixture.dispose();
}
