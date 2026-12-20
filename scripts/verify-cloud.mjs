import { mkdir, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
const [label = "after", root = "artifacts/cloud"] = process.argv.slice(2);
const out = join(root, engine.name(), label);
await mkdir(out, { recursive: true });
const fixture = await createBrowserFixture({ prefix: "archipelago-cloud-", allowPaid: "0" });
const routes = {
  home: "/", live: "/live", teams: "/agents?view=teams", business: "/workspace?business=1", chief: "/chief", agents: "/agents", worker: "/agents/alpha", profile: "/agents/alpha/profile",
  jobs: "/jobs", run: "/jobs/new", walkthrough: "/jobs/walkthrough", orders: "/jobs?orders=1", sample: "/jobs/practice",
  sales: "/jobs/sales", inbox: "/inbox", finance: "/finance", purchases: "/finance?tab=purchases",
  invoices: "/finance?tab=invoices", goals: "/finance?tab=goals", growth: "/finance?tab=growth", onlinepay: "/finance?tab=checkout",
  settings: "/settings", checkout: "/settings/owner-checkout", help: "/help", classic: "/classic", sandbox: "/sandbox-checkout",
};
const sizes = [[1440,900],[390,844],[320,760],[1920,1080],[1512,982],[1280,800],[1024,768],[768,1024],[430,932],[375,812]];
const results = [];
const errors = [];
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { createConfiguredAgent } = await import("../src/local-config.ts");
  const { withFinance } = await import("../src/manual-finance.ts");
  const origin = await fixture.listen(createDashboardServer());
  await fixture.launchBrowser(engine);
  const context = await fixture.newContext(origin, { reducedMotion: "reduce" });
  const page = await context.newPage();
  page.on("pageerror", e => errors.push([page.url(), e.message]));
  async function capture(name, path) {
    const response = await page.goto(origin + path);
    if (!response.ok()) throw new Error(`${path}: ${response.status()}`);
    if (name === "setup") await page.waitForURL(origin + "/agents/new/chief-of-staff");
    await page.evaluate(() => document.fonts.ready);
    await page.waitForLoadState("networkidle");
    for (const theme of ["dark", "light"]) {
      await page.evaluate(value => window.archipelagoTheme.setPreference(value), theme);
      for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const state = await page.evaluate(() => ({
        overflow: Math.max(document.documentElement.scrollWidth - innerWidth, document.body.scrollWidth - document.body.clientWidth),
        wallpaper: getComputedStyle(document.body).backgroundImage.includes("halftone-clouds.png"),
        accent: getComputedStyle(document.documentElement).getPropertyValue("--coast-blue").trim(),
        themeApplied: document.documentElement.dataset.theme,
        brokenArtwork: Array.from(document.querySelectorAll('img[src^="/coast/"]')).some(img => img.complete && !img.naturalWidth),
        title: document.title,
        rail: document.querySelector(".ws-rail")?.getBoundingClientRect().width,
        heading: document.querySelector("h1")?.textContent,
      }));
      results.push({ name, path, width, theme, ...state });
      if (width === 1440 || width === 390 || state.overflow > 1) {
        await page.screenshot({path:join(out, `${name}-${width}${theme === "light" ? "-light" : ""}.jpg`), quality:85, animations:"disabled"});
      }
      }
    }
  }
  for (const [name, path] of [["fresh", "/"], ["fresh-agents", "/agents"], ["fresh-jobs", "/jobs"], ["fresh-inbox", "/inbox"]]) {
    await capture(name, path);
    const welcome = page.locator("main .mako-setup");
    await welcome.waitFor();
    assert.equal(await welcome.locator("a").getAttribute("href"), "/agents/new");
    assert.equal(await page.getByRole("heading", { name: "Setup guide" }).count(), 0);
    assert.ok(await welcome.evaluate(section => {
      const main = section.closest("main").getBoundingClientRect();
      const button = section.querySelector("a").getBoundingClientRect();
      return Math.abs(main.x + main.width / 2 - button.x - button.width / 2) < 2 &&
        getComputedStyle(section).backgroundColor === "rgba(0, 0, 0, 0)";
    }), name);
  }
  await capture("setup", "/agents/new");
  for (const [id,name] of [["chief-of-staff","Coral"],["alpha","Alexandria North Shore Commercial Operations"]]) {
    await createConfiguredAgent({id,name,instructions:"Review supplier records.",openRouterKey:"fixture"});
  }
  withFinance(f => {
    f.saveBudget({ seedCents: 50000, reserveCents: 1000, reinvestPercent: 50, minimumReturnPercent: 200 });
    f.confirm({ reference: "AP01", agent: "alpha", amountCents: 125099, receivedAt: Date.now(), statementId: "fixture" });
  });
  for (const [name,path] of Object.entries(routes)) await capture(name, path);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(origin + routes.checkout);
  const mutations = [];
  page.on("request", request => {
    if (request.method() !== "GET") mutations.push(request.url());
  });
  const wallet = page.locator(".owner-checkout");
  await wallet.getByRole("button", { name: "Mute the chime" }).click();
  await wallet.getByRole("button", { name: "Next card" }).click();
  await wallet.getByRole("button", { name: /^Pay with .*8210$/ }).click();
  await wallet.getByRole("button", { name: "Accept", exact: true }).click();
  await wallet.locator("[data-stage=complete]").waitFor();
  assert.match(await wallet.locator(".printer-paper").innerText(), /8210/);
  await page.screenshot({path:join(out, "receipt.jpg")});
  assert.deepEqual(mutations, []);
  await writeFile(join(out,"audit.json"), JSON.stringify({ results,errors },null,2));
  const failures = results.filter(x => x.overflow > 1 || !x.title.includes("Mako") || !x.wallpaper || x.brokenArtwork ||
    x.themeApplied !== x.theme || x.accent !== (x.theme === "dark" ? "#a6cbff" : "#245391"));
  console.log(out, results.length, failures.map(x=>[x.name,x.width,x.overflow,x.wallpaper,x.accent,x.themeApplied,x.brokenArtwork]), errors);
  if (errors.length || failures.length) process.exitCode = 1;
} finally {
  await fixture.dispose();
}
