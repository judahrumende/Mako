import { afterEach,beforeEach,expect,it,vi } from "vitest";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { confirmOperatingMandate,operatingMandate } from "../operating-mandate.js";
import { withFinance } from "../manual-finance.js";
import { verifyFixtureTradingIdentity } from "./fixtures/trading-evidence.js";
import { productTool } from "../commerce/chief-product-tools.js";
import { products,productServices } from "../commerce/products/index.js";
import { acceptProductQuote,approveProductCopy,approveProductQuote,buyerProductView,confirmProductPayment,
  downloadProduct,draftProductQuote,fulfilProduct,issueProductInvoice,productWorkspace,quoteDigest,
  reconcileProductFinance,submitProductEnquiry } from "../commerce/product-workflow.js";

let home:string;
beforeEach(()=>{
  home=mkdtempSync(join(tmpdir(),"product-lifecycle-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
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

function acceptedOrder(brand:string) {
  const saved=JSON.parse(productTool({action:"save",template:"colouring",brand},()=>{}));
  approveProductCopy(saved.id,true);
  const {token}=submitProductEnquiry({copyId:saved.id,buyer:"Buyer",email:"buyer@example.net",
    input:products.get("colouring")!.example,permission:true});
  const id=productWorkspace().enquiries.find(r=>r.copyId===saved.id)!.id;
  draftProductQuote(id,new Date(Date.now()+7*86400000).toISOString().slice(0,10));
  const q=quoteDigest(id);approveProductQuote(id,q.hash!,true);acceptProductQuote(token,q.hash,true);
  return {id,token};
}

it("fulfils and downloads an accepted paid order using its saved terms after catalogue changes",()=>{
  const {id,token}=acceptedOrder("Pinned Reef");
  const service=productServices.find(s=>s.id==="colouring")!;
  const original={scope:service.scope,inputGuide:service.inputGuide,priceCents:service.priceCents};
  try {
    Object.assign(service,{scope:"New scope",inputGuide:"New guide",priceCents:original.priceCents+100});
    const {reference,invoice}=issueProductInvoice(id,true);
    expect(invoice).toContain(original.scope);
    confirmProductPayment(reference,"pinned-credit",(original.priceCents/100).toFixed(2),
      new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(Date.now()),true);
    expect(fulfilProduct(reference)).toEqual({ready:true});
    expect(downloadProduct(token)).toEqual(products.get("colouring")!.build(products.get("colouring")!.example));
    expect(fulfilProduct(reference)).toEqual({ready:true});
  } finally {Object.assign(service,original);}
});

it("validates buyer tokens before finance reconciliation and limits it to the buyer",()=>{
  const a=acceptedOrder("Scoped Reef");
  const {reference}=issueProductInvoice(a.id,true);
  const b=acceptedOrder("Other Reef");
  issueProductInvoice(b.id,true);
  const db=new Database(join(home,"product-workflows.db"));
  try {
    // An unrelated interrupted record cannot be reconciled without its cost evidence.
    db.prepare("UPDATE enquiries SET acceptance='buyer accepted',cost=0,costEvidence=NULL WHERE id=?").run(b.id);
    expect(()=>reconcileProductFinance()).toThrow();
    expect(()=>buyerProductView("invalid")).toThrow("Record unavailable.");
    expect(buyerProductView(a.token)).toMatchObject({accepted:true,reversed:false});
    expect(reference).toBeTruthy();
  } finally {db.close();}
});
