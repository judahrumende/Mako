import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { generateKeyPairSync, sign } from "node:crypto";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "product-ui-", allowPaid: "0" });
const buyerOrigin = "https://products.example.invalid";
const probe = createServer();
await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
const port = probe.address().port;
await new Promise(resolve => probe.close(resolve));
process.env.ARCHIPELAGO_PRODUCT_PORT = String(port);
process.env.ARCHIPELAGO_PRODUCT_ORIGIN = buyerOrigin;
try {
  const { confirmOperatingMandate, operatingMandate } = await import("../src/operating-mandate.ts");
  const { withFinance } = await import("../src/manual-finance.ts");
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { products } = await import("../src/commerce/products/index.ts");
  const { policyVersion } = operatingMandate();
  confirmOperatingMandate({policyVersion, expectedRevision:0, confirm:true, terms:{
    research:true,supplierAudits:false,manageTeams:false,customerReplies:true,openAi:true,
    tavily:false,agentMail:false,inboundOnly:true,monthlyAudCents:1000,monthlyUsdCents:0,
    reserveAudCents:0,growthPercent:0
  }});
  const identity={name:"Fixture",abn:"51824753556",contact:"owner@example.net",gst:"not-registered"};
  withFinance(f=>{f.saveBank({name:"Fixture",bsb:"123456",accountNumber:"123456789"});
    f.saveBusinessIdentity({...identity,approved:true});});
  const keys={register:generateKeyPairSync("ed25519"),adviser:generateKeyPairSync("ed25519")};
  for(const kind of ["register","adviser"]){
    process.env[`ARCHIPELAGO_${kind.toUpperCase()}_PUBLIC_KEY`]=keys[kind].publicKey.export({type:"spki",format:"pem"}).toString();
    const payload=JSON.stringify({...identity,kind,checkedAt:Date.now(),reference:`fixture-${kind}-1`,
      ...(kind==="register"?{active:true,gstRegistered:false}:{registerReference:"fixture-register-1",outcome:"reviewed"})});
    const signature=sign(null,Buffer.from(payload),keys[kind].privateKey).toString("base64");
    withFinance(f=>f.importTradingEvidence({approved:true,expectedRevision:1,evidence:{payload,signature}}));
  }
  const origin=await fixture.listen(createDashboardServer());
  await fixture.launchBrowser(process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium);
  const context=await fixture.newContext(origin,{acceptDownloads:true,reducedMotion:"reduce"});
  const page=await context.newPage();
  page.setDefaultTimeout(10000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("dialog",d=>d.accept());
  await page.goto(origin+"/settings");
  await page.getByRole("link",{name:"Open product workflows"}).click();
  await page.getByRole("navigation",{name:"Main navigation"}).waitFor();
  for(const theme of ["light","dark"]){
    await page.evaluate(t=>window.archipelagoTheme.setPreference(t),theme);
    for(const width of [1440,768,390,320]){
      await page.setViewportSize({width,height:850});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),theme+" "+width+" overflow");
    }
  }
  await context.route(buyerOrigin+"/**",async route=>{
    const req=route.request(), u=new URL(req.url());
    const response=await fetch("http://127.0.0.1:"+port+u.pathname+u.search,{
      method:req.method(),headers:{"content-type":req.headers()["content-type"]||"text/plain",origin:buyerOrigin},
      ...(req.method()==="POST"?{body:req.postDataBuffer()}: {})
    });
    await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});
  });
  for(const theme of ["light","dark"]){
    await page.evaluate(t=>window.archipelagoTheme.setPreference(t),theme);
    await page.setViewportSize({width:theme==="light"?1280:390,height:900});
    await page.getByLabel("Product", {exact:true}).selectOption("colouring");
    await page.getByLabel("Brand", {exact:true}).fill("Browser Reef "+theme);
    await page.getByRole("button",{name:"Save private copy"}).click();
    if(theme==="light")await page.getByRole("button",{name:"Start buyer listener"}).click();
    await page.getByRole("button",{name:"Approve publication and price"}).click();
    const copy=await (await fetch(origin+"/api/product-workflows")).json();
    const id=copy.copies.find(c=>c.plan.brand==="Browser Reef "+theme).id;
    const buyer=await context.newPage();
    await buyer.emulateMedia({colorScheme:theme});
    await buyer.setViewportSize({width:theme==="light"?1280:390,height:850});
    buyer.on("pageerror",e=>errors.push(e.message));
    await buyer.goto(buyerOrigin+"/services/"+id);
    await buyer.getByLabel("Your name").fill("Fixture Buyer");
    await buyer.getByLabel("Email").fill("buyer-"+theme+"@example.net");
    await buyer.getByLabel("Authorised input").fill(products.get("colouring").example);
    await buyer.getByRole("checkbox").check();
    await buyer.getByRole("button",{name:"Request quote"}).click();
    await buyer.getByText("Awaiting quote approval.",{exact:false}).waitFor();
    await page.reload();
    const due=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
    await page.getByLabel("Payment due date (UTC)").fill(due);
    await page.getByRole("button",{name:"Draft quote"}).click();
    await page.getByRole("button",{name:"Review and approve quote"}).click();
    await buyer.getByRole("button",{name:"Refresh order"}).click();
    await buyer.getByRole("button",{name:"Accept exact quote"}).click();
    await page.reload();
    await page.getByRole("button",{name:"Issue invoice"}).click();
    const current=await (await fetch(origin+"/api/product-workflows")).json();
    const price=current.catalogue.find(p=>p.id==="colouring").priceCents;
    await page.getByLabel("Bank transaction ID").fill("browser-deposit-"+theme);
    await page.getByLabel("Amount AUD").fill((price/100).toFixed(2));
    await page.getByLabel("Date received").fill(new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(Date.now()));
    await page.getByRole("button",{name:"Confirm bank receipt"}).click();
    await page.getByRole("status").filter({hasText:"Bank receipt confirmed."}).waitFor();
    const generate=page.getByRole("button",{name:"Generate verified file"});
    if(await generate.isVisible())await generate.click();
    await buyer.getByRole("button",{name:"Refresh order"}).click();
    const downloadPromise=buyer.waitForEvent("download");
    await buyer.getByRole("button",{name:"Download file"}).click();
    const download=await downloadPromise;
    const expected=products.get("colouring").build(products.get("colouring").example);
    assert.equal(download.suggestedFilename(),expected.filename);
    assert.equal(await readFile(await download.path(),"utf8"),expected.content);
    await page.reload();
    await page.getByLabel("Actual cost in cents").fill("0");
    await page.getByLabel("Cost evidence").fill("No delivery costs in fixture");
    await page.getByLabel("Separate buyer acceptance evidence").fill("Buyer confirmed receipt in fixture");
    await page.getByRole("button",{name:"Record outcome"}).click();
    await page.getByText("Reverse a bank receipt").click();
    await page.getByLabel("Reversal reason").fill("Fixture refund");
    await page.getByRole("button",{name:"Reverse receipt"}).click();
    await page.getByRole("status").filter({hasText:"Receipt reversed."}).waitFor();
    await buyer.getByRole("button",{name:"Refresh order"}).click();
    await buyer.getByText("The bank receipt was reversed. File access has ended.",{exact:true}).waitFor();
    assert.equal(await buyer.getByRole("button",{name:"Download file"}).count(),0);
    await buyer.close();
  }
  assert.deepEqual(errors,[]);
  console.log("Verified owner and isolated buyer workflow, download and reversal in both themes.");
} finally { await fixture.dispose(); }
