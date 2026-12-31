import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {reconcileCustomerRepeats,retentionSnapshot} from "../commerce/customer-retention.js";
import {withSales} from "../sales-store.js";

const evidence=vi.hoisted(()=>({
  orders:[] as Array<{reference:string;experimentId:number;serviceId:string;issuedAt:number;accepted:boolean;
    review:boolean;transmittedAt:number;priceCents:number;currency:"AUD"}>,
  bindings:{} as Record<string,{business:string;buyer:string;seller:{abn:string}}>,
  identities:{} as Record<string,string|null>,
  payments:[] as Array<{reference:string;business:string;cohort:string;sellerAbn:string;currency:"AUD";
    amountCents:number;netCents:number;independentAt:number|null;state:"settled";history:Array<{state:"settled";netCents:number}>;paidAt:number}>
}));
vi.mock("../commerce/service-orders.js",()=>({serviceOrders:()=>evidence.orders}));
vi.mock("../commerce/customer-checkout.js",()=>({customerAcceptedBinding:(reference:string)=>evidence.bindings[reference]??null}));
vi.mock("../commerce/customer-independence.js",()=>({readCustomerIdentity:(reference:string)=>evidence.identities[reference]??null}));
vi.mock("../commerce/customer-payment-ledger.js",()=>({readCustomerPaymentLedger:()=>({payments:evidence.payments})}));
vi.mock("../commerce/service-mandate.js",()=>({approvedServiceIds:()=>[]}));

let home:string;
beforeEach(()=>{
  home=mkdtempSync(join(tmpdir(),"commercial-customer-cohort-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  evidence.orders=[];
  evidence.bindings={};
  evidence.identities={};
  evidence.payments=[];
});
afterEach(()=>{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});});

function addDeliveredOrder(input:{reference:string;experimentId:number;issuedAt:number;buyer:string;organization:string}){
  const sellerAbn="51824753556";
  evidence.orders.push({reference:input.reference,experimentId:input.experimentId,issuedAt:input.issuedAt,
    serviceId:"csv-cleanup",accepted:true,review:false,transmittedAt:input.issuedAt+10,priceCents:4900,currency:"AUD"});
  evidence.bindings[input.reference]={business:"fixture-business",buyer:input.buyer,seller:{abn:sellerAbn}};
  evidence.identities[input.reference]="verified-org:"+input.organization;
  evidence.payments.push({reference:input.reference,business:"fixture-business",cohort:String(input.experimentId),
    sellerAbn,currency:"AUD",amountCents:4900,netCents:4800,independentAt:input.issuedAt+5,state:"settled",
    history:[{state:"settled",netCents:4800}],paidAt:input.issuedAt});
}

function persistDeliveredOrders(){
  withSales(db=>{
    db.exec(`CREATE TABLE business_copies(id TEXT NOT NULL,experimentId INTEGER NOT NULL);
      CREATE TABLE service_orders(reference TEXT PRIMARY KEY,messageId TEXT NOT NULL,leadId TEXT NOT NULL,experimentId INTEGER NOT NULL);`);
    const lead=db.prepare(`INSERT INTO sales_leads(id,organization,sourceUrl,evidence,discoveredAt,stage,email)
      VALUES(?,?,?,?,?,'qualified',?)`);
    const message=db.prepare(`INSERT INTO sales_messages(id,leadId,subject,body,state,createdAt,sentAt,threadId,account)
      VALUES(?,?,?,'Exact accepted and delivered fixture scope','sent',?,?,?,?)`);
    const order=db.prepare("INSERT INTO service_orders(reference,messageId,leadId,experimentId) VALUES(?,?,?,?)");
    for(const item of evidence.orders){
      const leadId="lead-"+item.reference,messageId="message-"+item.reference;
      const recipient=evidence.bindings[item.reference].buyer;
      lead.run(leadId,"Independent fixture organization","https://"+item.reference+".example.invalid/",
        "Exact accepted service offer",item.issuedAt,recipient);
      message.run(messageId,leadId,"Accepted fixture order",item.issuedAt+1,item.issuedAt+2,
        "thread-"+item.reference,"seller@example.invalid");
      order.run(item.reference,messageId,leadId,item.experimentId);
      db.prepare("INSERT INTO business_copies(id,experimentId) VALUES(?,?)").run("fixture-business",item.experimentId);
    }
  });
}

it("counts three independent first customers once when one organization repeats through a different contact",()=>{
  addDeliveredOrder({reference:"original-a",experimentId:7,issuedAt:100,buyer:"owner@org-a.example.invalid",organization:"org-a"});
  addDeliveredOrder({reference:"first-b",experimentId:7,issuedAt:200,buyer:"owner@org-b.example.invalid",organization:"org-b"});
  addDeliveredOrder({reference:"first-c",experimentId:7,issuedAt:300,buyer:"owner@org-c.example.invalid",organization:"org-c"});
  addDeliveredOrder({reference:"repeat-a",experimentId:12,issuedAt:400,buyer:"finance@org-a.example.invalid",organization:"org-a"});
  addDeliveredOrder({reference:"unverified-identity",experimentId:7,issuedAt:500,
    buyer:"unknown@example.invalid",organization:"unverified"});
  evidence.identities["unverified-identity"]=null;
  persistDeliveredOrders();

  reconcileCustomerRepeats();

  expect(retentionSnapshot().links).toContainEqual({reference:"repeat-a",originalReference:"original-a",cohort:"7",
    repeatCents:4800,currency:"AUD"});
  expect(retentionSnapshot().links.some(link=>link.reference==="unverified-identity")).toBe(false);
  expect(retentionSnapshot().orderCohorts).toContainEqual({businessId:"fixture-business",cohort:"7",month:"1970-01",
    currency:"AUD",paidBuyers:3,repeatBuyers:1,deliveredOrders:4,netCents:19200,repeatCents:4800});
});
