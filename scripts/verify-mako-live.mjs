import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { join } from "node:path";
import { createBrowserFixture } from "./verification-fixture.mjs";

const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
const fixture = await createBrowserFixture({ prefix:"mako-live-", allowPaid:"0" });
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { recordVerifiedCustomerPayment } = await import("../src/commerce/customer-payment-ledger.ts");
  const origin = await fixture.listen(createDashboardServer());
  await fixture.launchBrowser(engine);
  const context = await fixture.newContext(origin, { viewport:{width:1440,height:820} });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (m.text().includes("Content Security Policy")) errors.push(m.text()); });
  const polls = [];
  page.on("request", r => { if (new URL(r.url()).pathname === "/api/mako-live") polls.push(Date.now()); });
  await page.goto(origin + "/finance/live");
  await page.waitForSelector('#cash[data-n="$0"]');
  await page.waitForSelector('header b:text("LIVE")');
  await page.evaluate(() => {
    window.flightLabels = [];
    const canvas = document.querySelector("canvas");
    new MutationObserver(() => {
      const label = canvas.getAttribute("aria-label");
      if (label.startsWith("Order in") && window.flightLabels.at(-1) !== label) window.flightLabels.push(label);
    }).observe(canvas, { attributes:true, attributeFilter:["aria-label"] });
  });
  const now = Date.now();
  function event(city, latitude, longitude, id) {
    const terms = { reference:"private-order-"+id,business:"Business "+id,cohort:"trial",
      sellerAbn:"51824753556",currency:"USD",amountCents:12345 };
    return { terms,source:{reference:terms.reference,sellerAbn:terms.sellerAbn,
      currency:terms.currency,amountCents:terms.amountCents},paymentId:"private-payment-"+id,
      eventId:"private-event-"+id,revision:1,paidAt:now,mode:"live",independent:true,
      state:"settled",capturedCents:12345,refundedCents:0,reversedCents:0,feeCents:300,
      location:city ? {city,latitude,longitude,authorization:"private-consent"} : undefined };
  }
  const records = [event("Sydney",-33.9,151.2,"A"),event("London",51.5,-0.1,"B"),event(null,0,0,"C")];
  const record = o => recordVerifiedCustomerPayment({provider:"fixture",verify:async()=>o},o.eventId);
  await Promise.all(records.map(record));
  await page.waitForSelector('#cash[data-n="$370.35"]');
  await page.waitForSelector('canvas[aria-label*="Order in"]');
  const snap = async name => {
    if (process.env.EVIDENCE) await page.screenshot({path:join(process.env.EVIDENCE,engine.name()+"-"+name+".png"),fullPage:true});
  };
  await page.waitForTimeout(950);
  await snap("flight");
  await page.waitForFunction(() => window.flightLabels.length === 2, { timeout:15000 });
  await page.waitForTimeout(2500);
  await page.getByRole("button",{name:"Explore orders"}).click();
  assert.match(await page.locator("article").innerText(),/Sydney/);
  assert.doesNotMatch(await page.locator("article").innerText(),/private-/);
  await page.keyboard.press("Escape");
  await record({...records[0],eventId:"private-refund",revision:2,state:"refunded",refundedCents:2345});
  await page.waitForSelector('#cash[data-n="$346.90"]');
  assert.equal(await page.evaluate(() => window.flightLabels.length), 2);
  await page.route("**/api/mako-live",r=>r.fulfill({status:503,body:"{}"}));
  await page.waitForSelector('header b:text("STALE")');
  assert.equal(await page.locator("#cash").getAttribute("data-n"),"$346.90");
  await page.unroute("**/api/mako-live");
  await page.waitForSelector('header b:text("LIVE")');
  await page.click("#pause");
  const count = polls.length;
  await page.waitForTimeout(2700);
  assert.equal(polls.length,count);
  await page.click("#pause");
  await page.waitForSelector('header b:text("LIVE")');
  await page.emulateMedia({reducedMotion:"reduce"});
  for (const width of [1440,1024,768,390,320]) {
    await page.setViewportSize({width,height:820});
    for (const dark of [false,true]) {
      if ((await page.locator("body").evaluate(b=>b.classList.contains("dark"))) !== dark) await page.click("#theme");
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth), "overflow "+width);
      const canvas = page.locator("canvas");
      await canvas.focus();
      await page.keyboard.press("ArrowRight");
      const box = await canvas.boundingBox();
      if (box) {
        await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
        await page.mouse.down();
        await page.mouse.move(box.x+box.width/2+20,box.y+box.height/2);
        await page.mouse.up();
      }
      if (width===1440 || width===390) await snap(width+(dark?"-dark":"-light"));
    }
  }
  await page.click("#kit");
  assert.match(await page.locator("article").innerText(),/Lilita One/i);
  await page.keyboard.press("Escape");
  assert.ok(polls.length>=3);
  assert.ok(polls[1]-polls[0]>=2100 && polls[1]-polls[0]<4000);
  assert.deepEqual(errors,[]);
  console.log(engine.name(),"verified Live polling, corrections, motion, themes and responsive controls");
} finally { await fixture.dispose(); }
