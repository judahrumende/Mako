import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { moneyPreview } from "./money-preview.mjs";

const { fixture, origin } = await moneyPreview();
try {
  for (const engine of [chromium,webkit]) {
    const browser = await fixture.launchBrowser(engine);
    const context = await fixture.newContext(origin, { locale:"en-AU", viewport:{width:1340,height:930}, reducedMotion:"reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on("pageerror",e=>errors.push(e.message));
    page.on("console",msg=>{if(/style-src/.test(msg.text()) && !errors.includes(page.url())) { errors.push(page.url()); console.log(page.url(),msg.location()); }});
    for (const [name,path] of Object.entries({home:"/",finance:"/finance",teams:"/agents?view=teams",profile:"/agents/avery/profile",checkout:"/settings/owner-checkout"})) {
      await page.goto(origin+path,{waitUntil:"networkidle"});
      if (process.argv[2] && engine===chromium) {
        for (const width of [1340,390]) {
          await page.setViewportSize({width,height:width===390?844:930});
          for (const theme of ["light","dark"]) {
            await page.evaluate(t=>window.archipelagoTheme.setPreference(t),theme);
            await page.waitForTimeout(150);
            await page.screenshot({path:process.argv[2]+'/'+name+'-'+width+'-'+theme+'.jpg',quality:91});
          }
        }
      }
      if (name === "checkout") {
        await page.getByRole("button",{name:"Mute the chime"}).click();
        await page.getByRole("button",{name:"Next card"}).click();
        await page.getByRole("button",{name:/^Pay with .*8210$/}).click();
        await page.getByRole("button",{name:"Accept",exact:true}).click();
        await page.locator("[data-stage=complete]").waitFor();
      }
      if (name === "teams") {
        await page.getByRole("searchbox",{ name:"Find an agent" }).fill("avery");
        assert.equal(await page.locator(".fleet-entry:visible").count(),1);
        await page.locator(".fleet-entry:visible summary").click();
        await page.locator(".fleet-entry:visible").getByText("Tokens this month").waitFor();
        await page.getByRole("button",{ name:/^Working/ }).click();
        await page.getByText("No matching agents.").waitFor();
      }
      if (!["home","finance"].includes(name)) continue;
      const slider = page.getByRole("slider",{ name:"Day on the money received chart" });
      await page.getByRole("radio",{name:"Daily",exact:true}).click();
      await slider.press("Home");
      await slider.press("ArrowRight");
      assert.match(await slider.getAttribute("aria-valuetext"),/299\.00/);
      await page.getByRole("radio",{name:"Cumulative"}).click();
      await slider.press("End");
      assert.match(await slider.getAttribute("aria-valuetext"),/2,047\.00/);
      await page.locator(".money-scrub").click({position:{x:1,y:15}});
      assert.equal(await slider.inputValue(),"0");
      await page.getByRole("button",{name:"Hide chart amounts"}).click();
      assert.equal(await slider.count(),0);
      await page.getByRole("button",{name:"Show chart amounts"}).click();
      await page.getByRole("combobox",{name:"Period"}).selectOption("30");
      await page.locator('receipt-graph [max="29"]').waitFor();
      assert.equal(await page.getByRole("radio",{name:"Cumulative"}).getAttribute("aria-checked"),"true");
    }
    await page.goto(origin + "/sandbox-checkout");
    await page.getByRole("button",{name:"Use example files"}).click();
    const card = page.locator(".ar-bank-card");
    await card.click();
    await page.getByRole("button",{name:"Back",exact:true}).click();
    await card.dragTo(page.locator(".ar-reader-display"));
    await page.getByRole("button",{name:"Simulate successful payment"}).click();
    await page.locator(".ar-paper").getByText("No money was charged.").waitFor();
    await page.emulateMedia({ media:"print" });
    assert.equal(await page.locator("#sandbox-download").isVisible(),false);
    assert.ok(await page.locator(".ar-paper").isVisible());
    assert.deepEqual(errors, []);
    console.log(engine.name(), "passed");
    await browser.close();
  }
} finally { await fixture.dispose(); }
