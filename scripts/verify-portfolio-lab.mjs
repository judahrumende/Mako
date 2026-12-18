// Node 22: node --import tsx scripts/verify-portfolio-lab.mjs
import Database from "better-sqlite3";
import { join } from "node:path";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, webkit } from "playwright";
import { moneyPreview } from "./money-preview.mjs";
import { verifyBuyer } from "./portfolio-buyer-check.mjs";

delete process.env.ARCHIPELAGO_PAY_STRIPE_SECRET;
const engines = [chromium, webkit].filter(e => !process.env.PLAYWRIGHT_ENGINE || process.env.PLAYWRIGHT_ENGINE === e.name());
assert.ok(engines.length, "Expected chromium or webkit");

async function journey(engine, theme, mobile) {
  const label = [engine.name(), theme, mobile ? "mobile" : "desktop"].join(" ");
  const { origin, fixture } = await moneyPreview();
  const endpoint = origin + "/api/portfolio-lab";
  function checkLedger(revenue, paid, count){
    const db=new Database(join(fixture.fleet,"private-practice.db"),{readonly:true,fileMustExist:true});
    try{
      assert.equal(db.pragma("integrity_check",{simple:true}),"ok");
      const active=table=>db.prepare("SELECT coalesce(sum(cents),0) FROM "+table+" WHERE reversedAt IS NULL").pluck().get();
      assert.equal(active("shop_credits"),revenue);
      assert.equal(active("pf_receipt"),paid);
      assert.equal(db.prepare("SELECT count(*) FROM pf_receipt").pluck().get(),count);
    }finally{db.close();}
  }
  const errors = [];
  const options = {
    viewport: mobile ? { width: 375, height: 812 } : { width: 1440, height: 900 },
    colorScheme: theme, reducedMotion: mobile ? "reduce" : "no-preference", serviceWorkers: "block",
  };
  async function isolatedPage(host) {
    const context = await fixture.newContext(host, options);
    await context.route("**/*", route => {
      const r = route.request();
      if (new URL(r.url()).origin === host &&
        (r.method() === "GET" || (r.method() === "POST" && (host !== origin || r.url() === endpoint)))) {
        return route.fallback();
      }
      errors.push("Unexpected " + r.method() + " " + new URL(r.url()).pathname);
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on("pageerror", e => errors.push(e.message));
    return page;
  }
  async function json(url, data) {
    const response = await fetch(url, data ? {
      method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(data),
    } : {});
    assert.equal(response.status, 200, label + " " + (data?.detail?.action ?? url));
    return response.json();
  }
  try {
    const wallet = await json(origin + "/api/pay-wallet");
    await fixture.launchBrowser(engine);
    const page = await isolatedPage(origin);
    const lab = page.locator("#lab");
    const ready = page.locator('#lab[data-ready="true"]');
    async function click(action, envelope = action) {
      await page.locator('#lab[aria-busy="false"]').waitFor();
      const control = (envelope==="shop"?page.locator(".lab-order"):page).locator(`[data-lab="${action}"]`);
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url() === endpoint && r.request().method() === "POST"
          && r.request().postDataJSON().action === envelope
          && (envelope !== "shop" || r.request().postDataJSON().detail.action === action)),
        control.click(),
      ]);
      assert.equal(response.status(), 200, label + " " + action);
      return response.json();
    }
    async function capture(stage) {
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
      assert.ok(await lab.evaluate(el => document.documentElement.scrollWidth <= innerWidth + 1 &&
        el.scrollWidth <= el.clientWidth + 1), label + " overflow at " + stage);
      if ((mobile && theme === "dark") || (!mobile && theme === "light")) {
        await page.screenshot({ path: `/tmp/lab-${engine.name()}-${stage}${mobile ? "-narrow" : ""}.png`,
          animations: "disabled", fullPage: true });
      }
    }
    const url = origin + "/portfolio?theme=" + theme;
    await page.goto(url);
    await page.locator("[data-lab=launch]").waitFor();
    await capture("setup");
    const result = await click("launch");
    await ready.waitFor();
    assert.equal(result.practice, true);
    assert.equal(new URL(result.origin).hostname, "127.0.0.1");
    assert.notEqual(result.origin, origin);
    assert.ok(result.finance.launch);
    assert.equal(result.authority.teams.length, 2);
    assert.equal(result.authority.mandate.availableCents, 1000);
    await capture("active");
    assert.equal((await click("hearing")).operations.cases.length, 1);
    const held = await click("reserve");
    assert.ok(held.authority.mandate.reservedCents > 0);
    assert.equal(held.authority.mandate.reservedCents + held.authority.mandate.availableCents, 1000);
    await click("pause");
    await page.locator('#lab[data-paused="true"]').waitFor();
    await page.reload();
    await page.locator('#lab[data-paused="true"]').waitFor();
    assert.equal((await click("resume")).operations.paused, false);
    const buyer = await isolatedPage(result.origin);
    let matched;
    const order = await verifyBuyer(buyer, result.origin,
      async detail => {
        if(detail.action==="settle" && matched){
          return (await json(endpoint,{id:randomUUID(),action:"shop",detail:matched})).shop;
        }
        // Use the actual owner screen, then replay the identical credit separately.
        await page.reload();
        await ready.waitFor();
        const state=await click(detail.action,"shop");
        if(detail.action==="settle"){
          matched={...detail,creditId:state.shop.orders[0].stages[0].creditId};
          checkLedger(detail.amountCents,0,0);
        }
        return state.shop;
      },
      async () => (await json(endpoint)).shop);
    await buyer.context().close();
    const accepted = await json(endpoint);
    assert.equal(accepted.finance.clock.paidCents, 0);
    assert.equal(accepted.statements[0].orderId, order.id);
    await page.reload();
    await ready.waitFor();
    const verified = await click("verify");
    const paid = verified.finance.clock.paidCents;
    assert.ok(paid > 0);
    assert.equal(paid, accepted.statements[0].cents);
    assert.equal(verified.finance.receipts.length, 1);
    checkLedger(order.totalCents,paid,1);
    const advanced = await click("advance");
    assert.ok(advanced.finance.now >= verified.finance.now + 86_400_000);
    for (const path of ["/portfolio", "/finance", "/chief", "/agents"]) {
      await page.waitForLoadState("networkidle");
      await page.goto(origin + path + "?theme=" + theme);
      await page.locator("[data-lab-clock]:visible").first().waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), label + " " + path);
      const current = await json(endpoint);
      assert.equal(current.finance.launch, result.finance.launch);
      assert.equal(current.finance.clock.paidCents, paid);
      assert.equal(current.authority.reservations.length, 1);
    }
    await page.waitForLoadState("networkidle");
    await page.goto(url);
    await ready.waitFor();
    await lab.getByRole("button",{name:"Release hold"}).click();
    await lab.locator('[data-lab="verify"]').waitFor();
    const remainder = await click("verify");
    assert.equal(remainder.finance.clock.paidCents,order.totalCents);
    assert.equal(remainder.finance.receipts.length,2);
    checkLedger(order.totalCents,order.totalCents,2);
    await page.locator(".lab-order summary").click();
    const reversed = await click("reverse", "shop");
    assert.equal(reversed.finance.clock.paidCents, 0);
    assert.equal(reversed.finance.revenueCents, 0);
    checkLedger(0,0,2);
    assert.equal(reversed.finance.receipts.length, 2);
    assert.ok(reversed.finance.receipts.every(r=>r.reversedAt));
    assert.equal(reversed.finance.receipts[0].orderId, order.id);
    assert.ok(reversed.finance.receipts[0].reversedAt >= advanced.finance.now);
    await page.locator(".lab-order").getByText("Reversed", { exact: true }).waitFor();
    for (let day = 2; day <= 7; day++) {
      const state = await click("advance");
      assert.equal(state.operations.recoveries.length, day === 7 ? 1 : 0);
    }
    await page.reload();
    await ready.waitFor();
    const recovered = await json(endpoint);
    assert.equal(recovered.finance.clock.status, "recovery");
    assert.deepEqual(recovered.finance.clock.missed, [result.finance.launch + 7 * 86_400_000]);
    assert.equal(recovered.operations.recoveries.length, 1);
    const [review] = recovered.operations.recoveries;
    assert.equal(review.gapCents, 100_000);
    assert.ok(review.plan.length);
    await lab.getByText(review.plan, { exact: false }).waitFor();
    await capture("recovery");
    assert.deepEqual(recovered.operations.selection.keep,[]);
    assert.ok(recovered.operations.experiments.length>=7);
    const handover=lab.locator('[data-detail="review"] summary');
    await handover.focus();
    await page.keyboard.press("Enter");
    for(const name of ["Score analyst","Hear both sides","Request Judge review","Transfer to Reviewer"]){
      await lab.getByRole("button",{name}).click();
    }
    await lab.getByText("Reviewer takes over.",{exact:true}).waitFor();
    const transferred=await json(endpoint);
    assert.deepEqual(transferred.authority.retired,["analyst"]);
    assert.equal(transferred.operations.lessons.length,1);
    assert.deepEqual(await json(origin + "/api/pay-wallet"), wallet);
    assert.deepEqual(errors, []);
    console.log(label, "passed, wallet unchanged");
  } catch (error) {
    console.error(label, errors);
    throw error;
  } finally {
    await fixture.dispose();
  }
}

for (const engine of engines) {
  for (const mobile of [false, true]) {
    for (const theme of ["light", "dark"]) await journey(engine, theme, mobile);
  }
}
