import assert from "node:assert/strict";
import {chromium, webkit} from "playwright";
import {moneyPreview} from "./money-preview.mjs";
delete process.env.ARCHIPELAGO_PAY_STRIPE_SECRET;
for (const engine of [chromium, webkit]) {
  const {origin,fixture} = await moneyPreview();
  try {
    const browser=await fixture.launchBrowser(engine);
    const page=await browser.newPage({viewport:engine===webkit?{width:360,height:810}:{width:1320,height:880},
      reducedMotion:engine===webkit?"reduce":"no-preference"});
    page.setDefaultTimeout(8500);
    const writes=[], errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    page.on("request",r=>{if(r.method()==="POST")writes.push(r.postDataJSON());});
    await page.addInitScript(()=>{window.print=()=>window.printed=true;});
    const button=name=>page.getByRole("button",{name,exact:true});
    const wallet=()=>fetch(origin+"/api/pay-wallet").then(r=>r.json());
    const send=body=>fetch(origin+"/api/pay-wallet",{method:"POST",headers:{"content-type":"application/json",origin},body:JSON.stringify(body)});
    const original=await wallet();
    await page.goto(origin+"/workspace");
    if (engine===webkit) await page.locator("#ws-menu").click();
    await page.locator('#ws-sidebar [href="/pay"]').first().click();
    await page.getByLabel("Name on card").fill("Alex Chen");
    await button("Create card").click();
    await button("$50").click();
    await page.getByLabel("Deposit reference").fill("DEP-501");
    await page.getByRole("checkbox").check();
    const tap=async label=>{
      await button("Review").click();
      await page.locator('[aria-label^="Pay with"]').click();
      if(label) await button(label).click();
      await page.locator('[data-stage="complete"]').waitFor();
      assert.equal(await page.evaluate(()=>document.body.scrollWidth<=innerWidth),true);
    };
    await tap("Record");
    assert.equal((await wallet()).balance,5000);
    const walletVersion = (await wallet()).version;
    assert.equal((await send({...writes[1],id:crypto.randomUUID(),version:walletVersion,detail:"demo1"})).status,400);
    await button("Pay Chief").click();
    await button("$100").click();
    assert.equal(await button("Review").isDisabled(),true);
    await button("$20").click();
    await page.getByLabel("Note · optional").fill("Operations");
    await tap();
    await button("Print receipt").click();
    assert.equal(await page.evaluate(()=>window.printed),true);
    assert.match(await page.locator(".printer-paper").innerText(),/Coral[\s\S]*20.00/);
    const after=await wallet();
    assert.equal(after.balance,3000);
    assert.equal(after.seedCents,original.seedCents+2000);
    assert.equal(after.entries.length,2);
    assert.equal(writes.length,3);
    assert.equal((await send(writes[2])).status,200);
    assert.equal((await send({...writes[2],id:crypto.randomUUID()})).status,400);
    assert.equal((await send({...writes[1],id:crypto.randomUUID(),version:after.version,seed:after.seedCents})).status,400);
    assert.equal((await wallet()).seedCents,after.seedCents);
    await page.reload();
    await page.locator(".pay-history button").last().click();
    await page.locator(".printer-paper").waitFor();
    await page.evaluate(()=>window.archipelagoTheme.setPreference("dark"));
    await page.emulateMedia({media:"print"});
    assert.ok((await page.locator(".printer-paper").boundingBox()).width>200);
    assert.deepEqual(errors,[]);
    console.log(engine.name(),"wallet, tap, allocation, receipt, print and replay passed");
  } finally {await fixture.dispose();}
}
