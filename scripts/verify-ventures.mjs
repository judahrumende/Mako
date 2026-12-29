import assert from "node:assert/strict";
import { join } from "node:path";
import Database from "better-sqlite3";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture=await createBrowserFixture({prefix:"archipelago-ventures-",allowPaid:"0"});
try{
  const {createDashboardServer}=await import("../src/dashboard/server.ts");
  const {saveOperationReport}=await import("../src/commerce/commercial-mandate.ts");
  const {reconcileVentures}=await import("../src/commerce/ventures.ts");
  const now=Date.now(),startedAt=now-96*3600000;
  saveOperationReport(0,now,{});
  const db=new Database(join(fixture.fleet,"commercial-operation.db"));
  db.prepare("INSERT INTO operation(id,launch,enabled,revision,binding,lastCheck,report) VALUES (1,?,0,1,'fixture',NULL,NULL)").run(startedAt);
  db.close();
  const inputs=Array.from({length:12},(_,i)=>({
    key:"fixture-"+i,name:"Business "+i,brief:"Fixture review",startedAt,exposure:20,
    netCents:i===0?-500:i===1?null:1000,pending:false,completed:i===0,priority:12-i,
    evidence:"Fixture measured trial "+i,
  }));
  reconcileVentures(inputs,now);
  reconcileVentures(inputs,now+1);
  const origin=await fixture.listen(createDashboardServer());
  const engine=process.env.PLAYWRIGHT_ENGINE==="webkit"?webkit:chromium;
  await fixture.launchBrowser(engine);
  const context=await fixture.newContext(origin,{reducedMotion:"reduce"});
  const page=await context.newPage();
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  let reads=0;
  page.on("request",request=>{
    if(request.url().includes("/commercial-operation/ventures?")){
      assert.equal(request.method(),"GET");
      reads++;
    }
  });
  for(const theme of ["light","dark"]){
    for(const width of [320,1440]){
      await page.setViewportSize({width,height:900});
      const before=reads;
      await page.goto(origin+`/settings?theme=${theme}&width=${width}#commercial`);
      await page.evaluate(value=>window.archipelagoTheme.setPreference(value),theme);
      const panel=page.locator("#commercial details").filter({hasText:"Businesses ·"}).first();
      const summary=panel.locator("summary").first();
      await summary.waitFor();
      assert.equal(before,reads);
      assert.match(await summary.innerText(),/11 of .* active · 10 with positive contribution · 1 retired/);
      await summary.press("Enter");
      await panel.getByText("1–10 of 11 active").waitFor();
      assert.equal(await panel.locator("details").count(),10);
      await panel.getByRole("button",{name:"Next"}).click();
      await panel.getByText("11–11 of 11 active").waitFor();
      await panel.getByRole("button",{name:"Previous"}).click();
      await panel.getByText("1–10 of 11 active").waitFor();
      await panel.getByRole("button",{name:"Show retired"}).click();
      await panel.getByText("1–1 of 1 retired").waitFor();
      await panel.locator("details summary").first().click();
      await panel.getByText(/Manager ·/).first().waitFor();
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      await page.route("**/commercial-operation/ventures?*",route=>route.fulfill({status:503,json:{error:"Unavailable"}}));
      await panel.getByRole("button",{name:"Reload list"}).click();
      await panel.getByText(/Showing last known/).waitFor();
      assert.equal(await panel.locator("details").count(),1);
      await page.unroute("**/commercial-operation/ventures?*");
      console.log(engine.name(),theme,width,"passed");
    }
  }
  assert.deepEqual(errors,[]);
}finally{
  await fixture.dispose();
}
