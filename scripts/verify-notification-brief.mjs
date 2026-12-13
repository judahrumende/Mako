import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { chromium, webkit } from "playwright";

const root = process.cwd();
const run = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "archipelago-brief-"));
const home = join(run, "home");
const fleet = join(run, "fleet");
const loopback = join(run, "loopback.mjs");
mkdirSync(home, { mode: 0o700 });
mkdirSync(fleet, { mode: 0o700 });
writeFileSync(loopback, `const original = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (!["127.0.0.1", "::1", "localhost"].includes(url.hostname)) throw new Error("Outbound access blocked by verification.");
  return original(input, { ...init, redirect: "error" });
};`);

const child = spawn(process.execPath, ["--import", "tsx", "src/dashboard/server.ts"], {
  cwd: root,
  env: {
    PATH: process.env.PATH,
    HOME: home,
    TMPDIR: run,
    ARCHIPELAGO_HOME: fleet,
    PORT: "0",
    NODE_OPTIONS: `--import=${loopback}`,
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let output = "";
child.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
child.stderr.setEncoding("utf8").on("data", chunk => { output += chunk; });
let browser;

try {
  let origin;
  for (let attempt = 0; attempt < 100 && !origin; attempt++) {
    origin = /^Archipelago dashboard ready at (http:\/\/127\.0\.0\.1:\d+)/m.exec(output)?.[1];
    if (origin) break;
    if (child.exitCode !== null) throw new Error(`Dashboard exited before listening.\n${output}`);
    await new Promise(resolveDelay => setTimeout(resolveDelay, 50));
  }
  assert.ok(origin, `Dashboard did not become ready.\n${output}`);

  const response = await fetch(`${origin}/api/notifications/brief?period=day`, { redirect: "error" });
  assert.equal(response.status, 200);
  const brief = await response.json();
  assert.equal(brief.period.id, "day");
  assert.equal(brief.receipts.count, 0);
  assert.equal(brief.receipts.amountCents, 0);
  assert.equal(brief.costs.count, 0);
  assert.equal(brief.costs.amountCents, 0);
  assert.deepEqual(brief.problems, []);
  assert.ok(brief.unavailable.includes("Money"));
  assert.ok(brief.unavailable.includes("Customers"));

  const invalid = await fetch(`${origin}/api/notifications/brief?period=all-time`, { redirect: "error" });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: "Choose day, week or month." });

  process.env.ARCHIPELAGO_HOME = fleet;
  const { createConfiguredAgent } = await import("../src/local-config.ts");
  const { withFinance } = await import("../src/manual-finance.ts");
  await createConfiguredAgent({
    id: "chief-of-staff", name: "Fixture Chief", instructions: "Coordinate.", openRouterKey: "fixture",
  });
  withFinance(finance => finance.confirm({
    reference: "AP-QUIET", agent: "chief-of-staff", statementId: "bank-quiet",
    amountCents: 5000, receivedAt: Date.now(),
  }));
  const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
  browser = await engine.launch({ headless: true });
  const page = await browser.newPage();
  await page.setViewportSize({ width: Number(process.env.VERIFY_WIDTH ?? 1280), height: 900 });
  await page.route("**/*", route =>
    route.request().url().startsWith(`${origin}/`) || route.request().url().startsWith("data:")
      ? route.continue() : route.abort());
  const theme = process.env.ARCHIPELAGO_THEME === "light" ? "light" : "dark";
  await page.addInitScript(({ theme }) => {
    localStorage.setItem("archipelago.theme", theme);
    localStorage.setItem("archipelago.notificationQuietHours", JSON.stringify({ start: "23:00", end: "07:00" }));
    Object.defineProperty(Date.prototype, "getHours", { value: () => 23 });
    Object.defineProperty(Date.prototype, "getMinutes", { value: () => 30 });
  }, { theme });
  await page.goto(`${origin}/`);
  assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("archipelago.deferredNotices") ?? "[]").length > 0);
  await page.getByRole("button", { name: "Notifications" }).click();
  await page.evaluate(() => dispatchEvent(new Event("online")));
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("archipelago.deferredNotices") ?? "[]").length > 0);
  assert.equal(await page.locator("[data-sonner-toast]").count(), 0);
  await page.getByLabel("Quiet hours start").fill("00:00");
  await page.getByLabel("Quiet hours end").fill("00:01");
  await page.evaluate(() => dispatchEvent(new Event("online")));
  await page.locator("[data-sonner-toast]").first().waitFor();
  assert.ok(await page.locator("[data-sonner-toast]").count() > 0);
  const briefing = await page.getByRole("dialog", { name: "Notifications" }).innerText();
  assert.ok(briefing.includes("Today · UTC"));
  console.log("Notification briefing passed: empty day, invalid period, quiet-hour deferral and delivery.");
} finally {
  await browser?.close();
  child.kill("SIGTERM");
  await new Promise(resolveExit => {
    if (child.exitCode !== null) return resolveExit();
    child.once("exit", resolveExit);
  });
  rmSync(run, { recursive: true, force: true });
}
