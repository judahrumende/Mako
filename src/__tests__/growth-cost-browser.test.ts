import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { growthAccounting } from "../growth-accounting.js";
import { growthCostFingerprint } from "../growth-cost-sources.js";
import { withFinanceDatabase } from "../manual-finance.js";

it.each(["light","dark"])("classifies an existing cost and allocates a shared cost in %s mode",async theme=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),"growth-browser-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  let server:ReturnType<typeof createDashboardServer>|undefined;
  let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
  try {
    withFinanceDatabase((db,finance)=>{
      finance.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:25,minimumReturnPercent:200});
      finance.confirm({reference:"INV",agent:"chief-of-staff",statementId:"deposit",amountCents:10000,receivedAt:Date.now()-1000});
      const growth=growthAccounting(db);
      growth.accept({reference:"INV",customerId:"buyer",kind:"audit",period:null,evidence:"Accepted",
        acceptedAt:Date.now(),deliveryCostCents:0,gstCents:0});
      growth.reconcile({evidence:"Bank statement",cashExpensesCents:200,laborCents:0,holdsCents:0,
        otherCommitmentsCents:0,reconciledAt:Date.now(),sourceFingerprint:growthCostFingerprint()!,usdRateCents:null});
      growth.allocateCost({sourceId:"RECEIPT",target:"INV",category:"cash",amountCents:100,evidence:"Original receipt"});
      db.exec("ALTER TABLE growth_cost_allocations DROP COLUMN purpose");
    });
    server=createDashboardServer();
    await new Promise<void>(resolve=>server!.listen(0,"127.0.0.1",resolve));
    const address=server.address();
    if(!address || typeof address==="string")throw Error("No loopback address.");
    browser=await chromium.launch({headless:true});
    const page=await browser.newPage();
    await page.goto(`http://127.0.0.1:${address.port}/finance?tab=growth&theme=${theme}`);
    await page.getByText("Verified profit",{exact:true}).waitFor();
    expect(await page.getByText("Verified profit",{exact:true}).locator("../..").innerText()).toContain("Unconfirmed");
    expect(await page.locator("html").getAttribute("data-theme")).toBe(theme);
    await page.getByText("Unclassified cost · RECEIPT",{exact:true}).click();
    const classify=page.getByRole("button",{name:"Classify cost"}).locator("..");
    await classify.getByLabel("Cost purpose",{exact:true}).selectOption("support");
    await classify.getByLabel("I confirm these records and this exact action.").check();
    const classified=page.waitForResponse(r=>r.url().endsWith("/api/growth") && r.request().method()==="POST");
    await page.getByRole("button",{name:"Classify cost"}).click();
    const response=await classified;
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON()).toMatchObject({action:"allocate-cost",sourceId:"RECEIPT",target:"INV",
      category:"cash",amountCents:100,evidence:"Original receipt",purpose:"support"});
    const profit=page.getByText("Verified profit",{exact:true}).locator("../..");
    await profit.getByText(/98[.,]00/).waitFor();
    expect(await profit.innerText()).toMatch(/98[.,]00/);
    await page.getByText("Customer and agent economics",{exact:true}).click();
    const allocate=page.getByRole("button",{name:"Allocate a reconciled cost"}).locator("..");
    await allocate.getByLabel("Cost purpose",{exact:true}).selectOption("shared");
    expect(await allocate.getByLabel("Cost target",{exact:true}).inputValue()).toBe("shared");
    await allocate.getByLabel("Unique transaction or time record ID").fill("SHARED");
    await allocate.getByLabel("Actual AUD cents").fill("50");
    await allocate.getByLabel("Verified expense or labor evidence").fill("Shared receipt");
    await allocate.getByLabel("I confirm these records and this exact action.").check();
    const allocated=page.waitForResponse(r=>r.url().endsWith("/api/growth") && r.request().method()==="POST");
    await page.getByRole("button",{name:"Allocate a reconciled cost"}).click();
    expect((await allocated).ok()).toBe(true);
  } finally {
    await browser?.close();
    if(server)await new Promise<void>((resolve,reject)=>server!.close(error=>error?reject(error):resolve()));
    vi.unstubAllEnvs();
    fs.rmSync(home,{recursive:true,force:true});
  }
},30_000);
