import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import Database from "better-sqlite3";
import { growthAccountingReads } from "../growth-accounting.js";
import { confirmOperatingMandate, operatingMandate } from "../operating-mandate.js";
import { withFinance, withFinanceDatabase } from "../manual-finance.js";
import { bankReconciliation } from "../bank-reconciliation.js";
import { verifyFixtureTradingIdentity } from "./fixtures/trading-evidence.js";
import { products, productServices } from "../commerce/products/index.js";
import { productTool } from "../commerce/chief-product-tools.js";
import { acceptProductQuote,approveProductCopy,approveProductQuote,buyerProductView,confirmProductPayment,
  downloadProduct,draftProductQuote,fulfilDueProducts,issueProductInvoice,productWorkspace,quoteDigest,
  recordProductOutcome,reverseProductPayment,submitProductEnquiry } from "../commerce/product-workflow.js";

let home:string;
beforeEach(()=>{
  home=mkdtempSync(join(tmpdir(),"product-workflow-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL","");
  const m=operatingMandate();
  confirmOperatingMandate({policyVersion:m.policyVersion,expectedRevision:0,confirm:true,terms:{
    research:true,supplierAudits:false,manageTeams:false,customerReplies:true,openAi:true,
    tavily:false,agentMail:false,inboundOnly:true,monthlyAudCents:1000,monthlyUsdCents:0,
    reserveAudCents:0,growthPercent:0
  }});
  const identity={name:"Fixture",abn:"51824753556",contact:"owner@example.net",gst:"not-registered"};
  withFinance(f=>{f.saveBank({name:"Fixture",bsb:"123456",accountNumber:"123456789"});f.saveBusinessIdentity({...identity,approved:true});});
  verifyFixtureTradingIdentity(identity);
});
afterEach(()=>{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});});

it("restores product records and repairs interrupted finance commits without duplicating evidence",()=>{
  const saved=JSON.parse(productTool({action:"save",template:"colouring",brand:"Recovery Reef"},()=>{}));
  approveProductCopy(saved.id,true);
  const {token}=submitProductEnquiry({copyId:saved.id,buyer:"Buyer",email:"buyer@example.net",input:products.get("colouring")!.example,permission:true});
  const id=JSON.parse(productTool({action:"discover"},()=>{}))[0].id;
  draftProductQuote(id,new Date(Date.now()+7*86400000).toISOString().slice(0,10));
  const q=quoteDigest(id); approveProductQuote(id,q.hash!,true); acceptProductQuote(token,q.hash,true);
  const {reference}=issueProductInvoice(id,true);
  const price=productServices.find(s=>s.id==="colouring")!.priceCents;
  confirmProductPayment(reference,"recovery-deposit",(price/100).toFixed(2),
    new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(Date.now()),true);
  fulfilDueProducts(); downloadProduct(token);
  recordProductOutcome(reference,100,"Cost receipt","Buyer accepted",true);
  // Simulate a process stopping after the product commit and before the finance commit.
  const finance=new Database(join(home,"manual-finance.db"));
  try {
    finance.prepare("DELETE FROM growth_sale_tax WHERE reference=?").run(reference);
    finance.prepare("DELETE FROM growth_acceptances WHERE reference=?").run(reference);
    recordProductOutcome(reference,100,"Cost receipt","Buyer accepted",true);
    expect(finance.prepare("SELECT count(*) n FROM growth_acceptances WHERE reference=?").get(reference)).toEqual({n:1});
    expect(growthAccountingReads(finance).accepted()).toHaveLength(1);
    reverseProductPayment(reference,"Refund evidence",true);
    finance.prepare("DELETE FROM bank_reversals WHERE reference=?").run(reference);
    fulfilDueProducts();
    expect(finance.prepare("SELECT count(*) n FROM bank_reversals WHERE reference=?").get(reference)).toEqual({n:1});
    expect(growthAccountingReads(finance).accepted()).toHaveLength(0);
    expect(growthAccountingReads(finance).acceptanceHistory()).toMatchObject([{reference,deliveryCostCents:100}]);
    expect(()=>downloadProduct(token)).toThrow();
  } finally { finance.close(); }
  const backup=home+"-backup", restored=home+"-restore";
  try {
    const run=(...args:string[])=>execFileSync(process.execPath,["scripts/backup-restore.mjs",...args],{stdio:"pipe"});
    run("backup-fleet",home,backup); run("restore-fleet",backup,restored);
    vi.stubEnv("ARCHIPELAGO_HOME",restored);
    expect(productWorkspace().enquiries[0]).toMatchObject({reversed:1,acceptance:"Buyer accepted"});
    expect(()=>downloadProduct(token)).toThrow();
  } finally {rmSync(backup,{recursive:true,force:true});rmSync(restored,{recursive:true,force:true});}
},30000);

it("runs every scoped offer through Chief, buyer approval, exact settlement, delivery and reversal",()=>{
  expect(productServices).toHaveLength(50);
  const date=new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(Date.now());
  const due=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
  const orders:{token:string;reference:string}[]=[];
  for(const service of productServices){
    const p=products.get(service.id)!;
    const saved=JSON.parse(productTool({action:"save",template:service.id,brand:"Brand "+service.id},()=>{}));
    approveProductCopy(saved.id,true);
    const {token}=submitProductEnquiry({copyId:saved.id,buyer:"Fixture buyer",email:service.id+"@example.net",input:p.example,permission:true});
    const review=JSON.parse(productTool({action:"discover"},()=>{}));
    const enquiry=review.find((r:{copyId:string})=>r.copyId===saved.id);
    expect(enquiry).toBeTruthy();
    expect(()=>draftProductQuote(enquiry.id,"")).toThrow();
    const quote=draftProductQuote(enquiry.id,due);
    expect(quote.dueDate).toBe(due);
    expect(()=>acceptProductQuote(token,quoteDigest(enquiry.id).hash,true)).toThrow();
    const q=quoteDigest(enquiry.id);
    approveProductQuote(enquiry.id,q.hash!,true);
    acceptProductQuote(token,q.hash,true);
    const {reference}=issueProductInvoice(enquiry.id,true);
    expect(issueProductInvoice(enquiry.id,true).reference).toBe(reference);
    expect(()=>downloadProduct(token)).toThrow();
    expect(()=>confirmProductPayment(reference,"bad-"+service.id,"0.01",date,true)).toThrow();
    confirmProductPayment(reference,"deposit-"+service.id,(service.priceCents/100).toFixed(2),date,true);
    fulfilDueProducts();
    expect(downloadProduct(token)).toEqual(p.build(p.example));
    recordProductOutcome(reference,0,"Fixture costs","Separate buyer acceptance "+service.id,true);
    orders.push({token,reference});
  }
  expect(productWorkspace().enquiries.filter(e=>e.acceptance)).toHaveLength(50);
  for(const {token,reference} of orders){
    reverseProductPayment(reference,"Fixture refund",true);
    reverseProductPayment(reference,"Fixture refund",true);
    expect(()=>downloadProduct(token)).toThrow();
  }
  expect(productWorkspace().enquiries.filter(e=>e.reversed)).toHaveLength(50);
  expect(()=>downloadProduct("invalid")).toThrow();
},120000);

it("pages actual enquiries and requires scoped inspection before a Chief drafts",()=>{
  const saved=JSON.parse(productTool({action:"save",template:"colouring",brand:"Review Reef"},()=>{}));
  approveProductCopy(saved.id,true);
  for(let i=0;i<51;i++)submitProductEnquiry({copyId:saved.id,buyer:"Buyer",email:"buyer@example.net",
    input:products.get("colouring")!.example,permission:true});
  const first=JSON.parse(productTool({action:"discover"},()=>{}));
  const older=JSON.parse(productTool({action:"discover",id:String(first.at(-1).cursor)},()=>{}));
  expect(first).toHaveLength(50); expect(older).toHaveLength(1);
  const review=JSON.parse(productTool({action:"inspect",id:older[0].id},()=>{}));
  expect(review.untrustedBuyerData.input).toBe(products.get("colouring")!.example);
  const draft={action:"draft",id:older[0].id,dueDate:new Date(Date.now()+7*86400000).toISOString().slice(0,10)};
  expect(()=>productTool(draft,()=>{})).toThrow();
  expect(JSON.parse(productTool({...draft,reviewHash:review.reviewHash},()=>{})).priceCents).toBe(review.priceCents);
});

it("keeps branded copies independent and rejects reused names and changed quotes",()=>{
  const a=JSON.parse(productTool({action:"save",template:"colouring",brand:"Blue Reef"},()=>{}));
  const b=JSON.parse(productTool({action:"save",template:"colouring",brand:"Green Reef"},()=>{}));
  expect(a.id).not.toBe(b.id);
  expect(()=>productTool({action:"save",template:"salon-posts",brand:"Blue Reef"},()=>{})).toThrow();
  approveProductCopy(a.id,true);
  const p=products.get("colouring")!;
  expect(()=>submitProductEnquiry({copyId:b.id,buyer:"Buyer",email:"b@example.net",input:p.example,permission:true})).toThrow();
  expect(()=>submitProductEnquiry({copyId:a.id,buyer:"Buyer",email:"b@example.net",input:p.example,permission:false})).toThrow();
});

it("serves the isolated buyer pages and rejects cross-origin or owner API access",async()=>{
  const {createServer}=await import("node:http");
  const {productRoutes}=await import("../dashboard/product-routes.js");
  async function listen(server:import("node:http").Server){
    await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
    const a=server.address();if(!a||typeof a==="string")throw Error("No listener.");return a.port;
  }
  async function close(server:import("node:http").Server){
    server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));
  }
  const probe=createServer(), port=await listen(probe);await close(probe);
  vi.stubEnv("ARCHIPELAGO_PRODUCT_PORT",String(port));
  vi.stubEnv("ARCHIPELAGO_PRODUCT_ORIGIN","https://products.example.invalid");
  const routes=productRoutes();
  const server=createServer((request,response)=>{
    const url=new URL(request.url??"/","http://127.0.0.1");
    void routes.owner({request,response,pathname:url.pathname,searchParams:url.searchParams}).then(v=>{
      if(v===false){response.writeHead(404);response.end();}
    });
  });
  try{
    const owner="http://127.0.0.1:"+await listen(server), buyer="http://127.0.0.1:"+port;
    const post=(url:string,origin:string,body:object)=>fetch(url,{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(body)});
    expect((await post(owner+"/api/product-workflows",owner,{action:"start",confirmed:true})).status).toBe(200);
    const copy=saveForHttp();
    approveProductCopy(copy.id,true);
    const page=await fetch(buyer+"/services/"+copy.id);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Request quote");
    expect((await fetch(buyer+"/api/product-workflows")).status).toBe(404);
    const data={copyId:copy.id,buyer:"Buyer",email:"buyer@example.net",input:products.get("colouring")!.example,permission:true};
    expect((await post(buyer+"/api/enquiry","https://wrong.example.invalid",data)).status).toBe(404);
    const response=await post(buyer+"/api/enquiry","https://products.example.invalid",data);
    expect(response.status).toBe(200);
    const {token}=await response.json();
    const view=await post(buyer+"/api/view","https://products.example.invalid",{token});
    expect(await view.json()).toMatchObject({quote:null,accepted:false});
  }finally{routes.close();await close(server);}
  function saveForHttp(){return JSON.parse(productTool({action:"save",template:"colouring",brand:"HTTP Reef"},()=>{}));}
});

it("isolates stale published terms and allows withdrawal without approving stale copies", async()=>{
  const {publicProducts}=await import("../commerce/product-workflow.js");
  const save=(brand:string)=>JSON.parse(productTool({action:"save",template:"colouring",brand},()=>{})).id as string;
  const stale=save("Stale Reef"), valid=save("Current Reef");
  approveProductCopy(stale,true); approveProductCopy(valid,true);
  const db=new Database(join(home,"product-workflows.db"));
  try {
    const plan=JSON.parse((db.prepare("SELECT plan FROM copies WHERE id=?").get(stale) as {plan:string}).plan);
    plan.productTerms.scope="Old scope";
    db.prepare("UPDATE copies SET plan=? WHERE id=?").run(JSON.stringify(plan),stale);
    expect(publicProducts().map(p=>p.id)).toEqual([valid]);
    expect(()=>approveProductCopy(stale,true)).toThrow();
    expect(approveProductCopy(stale,false)).toMatchObject({approved:false});
    expect(publicProducts().map(p=>p.id)).toEqual([valid]);
  } finally {db.close();}
});

it("reflects an independent bank reversal after delivery and replays its reason",()=>{
  const saved=JSON.parse(productTool({action:"save",template:"colouring",brand:"Bank Reef"},()=>{}));
  approveProductCopy(saved.id,true);
  const {token}=submitProductEnquiry({copyId:saved.id,buyer:"Buyer",email:"buyer@example.net",
    input:products.get("colouring")!.example,permission:true});
  const id=productWorkspace().enquiries[0].id;
  draftProductQuote(id,new Date(Date.now()+7*86400000).toISOString().slice(0,10));
  const q=quoteDigest(id); approveProductQuote(id,q.hash!,true); acceptProductQuote(token,q.hash,true);
  const {reference}=issueProductInvoice(id,true);
  const price=productServices.find(s=>s.id==="colouring")!.priceCents;
  confirmProductPayment(reference,"bank-credit",(price/100).toFixed(2),
    new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(Date.now()),true);
  fulfilDueProducts(); downloadProduct(token);
  recordProductOutcome(reference,100,"Cost receipt","Buyer accepted",true);
  const finance=new Database(join(home,"manual-finance.db"));
  try {
    // A product commit survived an interrupted finance commit.
    finance.prepare("DELETE FROM growth_sale_tax WHERE reference=?").run(reference);
    finance.prepare("DELETE FROM growth_acceptances WHERE reference=?").run(reference);
  } finally {finance.close();}
  const result=withFinanceDatabase((fd,f)=>bankReconciliation(fd,f)("chief-of-staff",
    [{reference,amountCents:price}],[{kind:"debit",statementId:"bank-debit",reference,
      reversesStatementId:"bank-credit",amountCents:price,receivedAt:Date.now()}]));
  expect(result).toMatchObject([{outcome:"reversed"}]);
  expect(buyerProductView(token)).toMatchObject({reversed:true,ready:false});
  expect(productWorkspace().enquiries[0]).toMatchObject({reversed:1,reversalReason:"Bank debit BANK-DEBIT reverses BANK-CREDIT."});
  const restored=new Database(join(home,"manual-finance.db"));
  try {
    expect(growthAccountingReads(restored).acceptanceHistory()).toMatchObject([{reference,deliveryCostCents:100}]);
    expect(growthAccountingReads(restored).accepted()).toHaveLength(0);
  } finally {restored.close();}
  expect(()=>downloadProduct(token)).toThrow();
  expect(()=>confirmProductPayment(reference,"bank-credit",(price/100).toFixed(2),
    new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(Date.now()),true)).toThrow();
});

it("pins generator versions and preserves valid legacy copies",async()=>{
  const {publicProducts}=await import("../commerce/product-workflow.js");
  const save=(brand:string)=>JSON.parse(productTool({action:"save",template:"colouring",brand},()=>{})).id as string;
  const current=save("Version Reef"), legacy=save("Legacy Reef");
  const db=new Database(join(home,"product-workflows.db"));
  try {
    const read=db.prepare("SELECT plan FROM copies WHERE id=?");
    const write=db.prepare("UPDATE copies SET plan=? WHERE id=?");
    const plan=(id:string)=>JSON.parse((read.get(id) as {plan:string}).plan);
    const newer=plan(current), older=plan(legacy);
    expect(newer.productTerms.generatorVersion).toBe(1);
    newer.productTerms.generatorVersion=999;
    delete older.productTerms.generatorVersion;
    write.run(JSON.stringify(newer),current);write.run(JSON.stringify(older),legacy);
    expect(save("Legacy Reef")).toBe(legacy);
    expect(()=>approveProductCopy(current,true)).toThrow();
    approveProductCopy(legacy,true);
    expect(publicProducts().map(p=>p.id)).toEqual([legacy]);
    const {token}=submitProductEnquiry({copyId:legacy,buyer:"Buyer",email:"buyer@example.net",
      input:products.get("colouring")!.example,permission:true});
    const id=productWorkspace().enquiries[0].id;
    draftProductQuote(id,new Date(Date.now()+7*86400000).toISOString().slice(0,10));
    const q=quoteDigest(id);approveProductQuote(id,q.hash!,true);acceptProductQuote(token,q.hash,true);
    const {reference}=issueProductInvoice(id,true);
    const price=productServices.find(s=>s.id==="colouring")!.priceCents;
    confirmProductPayment(reference,"legacy-credit",(price/100).toFixed(2),
      new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(Date.now()),true);
    fulfilDueProducts();
    expect(downloadProduct(token)).toEqual(products.get("colouring")!.build(products.get("colouring")!.example));
  } finally {db.close();}
});
