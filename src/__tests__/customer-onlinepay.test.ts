import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {withFinance} from "../manual-finance.js";
import {withSales} from "../sales-store.js";
import {demandStore} from "../sales-demand.js";
import {selectServices,catalogueRevision} from "../commerce/service-mandate.js";
import {recordProposalCapacity,initializeProposal,latestProposal,reviseServiceProposal} from "../commerce/service-proposals.js";
import {serviceQuoteSchema,serviceQuote} from "../commerce/service-quotes.js";
import {issueServiceOrder} from "../commerce/service-orders.js";
import {startCustomerCheckout,reconcileCustomerCheckout,activeCustomerSettlement} from "../commerce/customer-checkout.js";
import * as mandate from "../commerce/commercial-mandate.js";

let home:string;
beforeEach(()=>{
  home=mkdtempSync(join(tmpdir(),"customer-checkout-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_DELIVERY_ORIGIN","https://buyer.example.invalid");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_KEY","sk_test_fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_ACCOUNT","acct_fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_ABN","51824753556");
  vi.spyOn(mandate,"commercialEnabled").mockReturnValue(true);
  selectServices(["csv-cleanup"],0,catalogueRevision,true);
  withFinance(f=>{
    f.saveBank({name:"Fixture",bsb:"032001",accountNumber:"123456"});
    f.saveBusinessIdentity({name:"Fixture",abn:"51824753556",contact:"seller@example.invalid",gst:"not-registered",approved:true});
  });
  recordProposalCapacity({serviceId:"csv-cleanup",minutes:20,hourlyCents:6000,otherCents:200,
    availableMinutes:40,turnaroundHours:48,validUntil:Date.now()+86400000,evidence:"Measured fixture",approved:true});
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();vi.unstubAllGlobals();rmSync(home,{recursive:true,force:true});});

function order(currency:"AUD"|"USD"="AUD"){
  withSales(db=>db.transaction(()=>{
    demandStore(db);serviceQuoteSchema(db);
    const now=Date.now(),expires=now+3600000,quote=serviceQuote("csv-cleanup",expires);
    db.prepare("INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes,automatic,serviceId) VALUES (2,'test','AU','inbound',?,60,1,'csv-cleanup')").run(now-9000);
    db.prepare("INSERT INTO sales_leads(id,organization,sourceUrl,evidence,discoveredAt,stage,email,consentAt) VALUES ('buyer','test','https://example.invalid','evidence',?,'qualified','buyer@example.invalid',?)").run(now-9000,now-8000);
    db.prepare("INSERT INTO demand_parallel_leads VALUES ('buyer',2)").run();
    db.prepare("INSERT INTO sales_messages(id,leadId,subject,body,state,createdAt,kind) VALUES ('draft','buyer',?,?,'draft',?,'quote')").run(quote.subject,quote.body,now-7000);
    db.prepare("INSERT INTO service_quotes VALUES ('draft',2,'csv-cleanup',?,?)").run(quote.priceCents,expires);
    initializeProposal(db,"draft","buyer",2,"csv-cleanup",expires);
  })());
  if(currency==="USD"){
    const result=reviseServiceProposal({messageId:"draft",currency:"USD",priceCents:250000,turnaroundHours:48,approved:true});
    if(result.blocked)throw Error(result.reason);
  }
  withSales(db=>db.transaction(()=>{
    const p=latestProposal(db,"draft")!;
    db.prepare("UPDATE sales_messages SET state='sent',sentAt=? WHERE id='draft'").run(Date.now()-3000);
    db.prepare("INSERT INTO sales_replies VALUES ('reply','buyer','buyer@example.invalid',?,?)").run(p.acceptance,Date.now()-1000);
  })());
  return issueServiceOrder({leadId:"buyer",replyId:"reply",experimentId:2,serviceId:"csv-cleanup",
    input:"city,total\nPerth,10",approved:true,inputApproved:true}).reference;
}



it("blocks OnlinePay without explicit approval and a configured live merchant",async()=>{
  const reference=order();
  await expect(startCustomerCheckout({reference,provider:"onlinepay" as never,approved:false})).rejects.toThrow();
  await expect(startCustomerCheckout({reference,provider:"onlinepay" as never,approved:true})).rejects.toThrow();
});
it("offers the configured test merchant and recovers an uncertain creation without another POST",async()=>{
  const reference=order();
  const {onlinePay}=await import("../dashboard/onlinepay.js");
  const id="11111111-1111-1111-1111-111111111111";
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_ONLINEPAY_MODE","test");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_ONLINEPAY_ABN","51824753556");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_ONLINEPAY_ENTITY",id);
  let checkout:Record<string,unknown>|null=null, creates=0;
  vi.stubGlobal("fetch",vi.fn(async(url:string,options?:RequestInit)=>{
    const response=(body:unknown)=>new Response(JSON.stringify(body));
    if(options?.method==="POST"){
      creates++;
      const b=JSON.parse(String(options.body));
      checkout={...b,id,url:"https://test.vfims.com/v2/checkout/"+id+"/view"};
      throw Error("timeout");
    }
    return response(checkout?[checkout]:[]);
  }));
  await onlinePay({action:"connect",mode:"test",userId:id,apiKey:"fixture",entityId:id,contractId:id,threeDsId:id});
  await expect(startCustomerCheckout({reference,provider:"onlinepay" as never,approved:true})).rejects.toThrow();
  const recovered=await startCustomerCheckout({reference,provider:"onlinepay" as never,approved:true});
  expect(recovered).toMatchObject({provider:"onlinepay",mode:"test",state:"open"});
  expect(creates).toBe(1);
  expect(activeCustomerSettlement(reference)).toBeNull();
});

it.each([false,true])("requires an exact live bank receipt (partial=%s) and suspends on reversal",async(partial)=>{
  const {onlinePay}=await import("../dashboard/onlinepay.js");
  const {reconcileCustomerCheckout}=await import("../commerce/customer-checkout.js");
  const {matchCustomerBankEvidence,readCustomerPaymentLedger}=await import("../commerce/customer-payment-ledger.js");
  const {fulfilServiceOrders,downloadServiceOrder,serviceInvoice}=await import("../commerce/service-orders.js");
  const id="11111111-1111-1111-1111-111111111111", sessionId="22222222-2222-2222-2222-222222222222",
    transactionId="33333333-3333-3333-3333-333333333333";
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_ONLINEPAY_MODE","live");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_ONLINEPAY_ABN","51824753556");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_ONLINEPAY_ENTITY",id);
  const reference=order(),{token}=serviceInvoice(reference);
  await expect(startCustomerCheckout({reference,provider:"onlinepay",approved:true})).rejects.toThrow();
  vi.stubEnv("ARCHIPELAGO_ONLINEPAY_LIVE","1");
  let checkout:Record<string,unknown>={},currency="AUD",captured="49.00",related:unknown[]=[];
  vi.stubGlobal("fetch",vi.fn(async(url:string,options?:RequestInit)=>{
    const path=new URL(url).pathname;
    const response=(v:unknown)=>new Response(JSON.stringify(v));
    if(path.endsWith("/checkout") && options?.method==="POST"){
      checkout={...JSON.parse(String(options.body)),id:sessionId,url:"https://test.vfims.com/v2/checkout/"+sessionId+"/view"};
      return response(checkout);
    }
    if(path.endsWith("/checkout/"+sessionId))return response({...checkout,transaction_id:transactionId});
    if(path.endsWith("/transaction/"+transactionId))return response({id:transactionId,entity_id:id,merchant_reference:reference,
      currency_code:currency,amount:"49.00",transaction_type:"SALE",transaction_status:"APPROVED",
      created_at:new Date().toISOString(),payment_summary:{captured_amount:captured}});
    if(path.endsWith("/transactions"))return response(related);
    if(path.endsWith("/checkout"))return response([]);
    throw Error("Unexpected request "+path);
  }));
  await onlinePay({action:"connect",mode:"live",userId:id,apiKey:"fixture",entityId:id,contractId:id,threeDsId:id});
  await expect(startCustomerCheckout({reference,provider:"onlinepay",approved:false})).rejects.toThrow();
  await startCustomerCheckout({reference,provider:"onlinepay",approved:true});
  currency="USD";
  await expect(reconcileCustomerCheckout(reference)).rejects.toThrow();
  currency="AUD";captured="20.00";
  expect(await reconcileCustomerCheckout(reference)).toMatchObject({state:"held"});
  captured="49.00";
  expect(await reconcileCustomerCheckout(reference)).toMatchObject({state:"captured"});
  expect(await reconcileCustomerCheckout(reference)).toMatchObject({state:"captured"});
  expect(activeCustomerSettlement(reference)).toBeNull();
  expect(fulfilServiceOrders()).toBe(0);
  const match={reference,paymentId:transactionId,statementId:"BANK-1",sellerAbn:"51824753556",approved:true};
  withFinance(f=>f.confirm({reference,agent:"chief-of-staff",statementId:"BANK-1",amountCents:partial?2000:4900,receivedAt:Date.now()}));
  if(partial){
    expect(()=>matchCustomerBankEvidence(match)).toThrow();
    expect(activeCustomerSettlement(reference)).toBeNull();
    expect(fulfilServiceOrders()).toBe(0);
    return;
  }
  expect(()=>matchCustomerBankEvidence({...match,sellerAbn:"00000000000"})).toThrow();
  expect(()=>matchCustomerBankEvidence({...match,approved:false})).toThrow();
  matchCustomerBankEvidence(match);
  matchCustomerBankEvidence(match);
  expect(readCustomerPaymentLedger().payments.find(p=>p.reference===reference)).toMatchObject({state:"settled",netCents:4900});
  expect(fulfilServiceOrders()).toBe(1);
  expect(downloadServiceOrder(token).file.content).toContain("Perth");
  related=[{id:"refund",parent_id:transactionId,transaction_type:"REFUND",transaction_status:"APPROVED"}];
  expect(await reconcileCustomerCheckout(reference)).toMatchObject({state:"disputed"});
  expect(()=>downloadServiceOrder(token)).toThrow();
  related=[];
  await reconcileCustomerCheckout(reference);
  withFinance(f=>f.reverse(reference,"chief-of-staff","Fixture reversal"));
  expect(readCustomerPaymentLedger().payments.find(p=>p.reference===reference)).toMatchObject({state:"reversed",netCents:0});
  expect(()=>downloadServiceOrder(token)).toThrow();
});
