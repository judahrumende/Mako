import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {withFinance} from "../manual-finance.js";
import {withSales} from "../sales-store.js";
import {demandStore} from "../sales-demand.js";
import {selectServices,catalogueRevision,recordServiceCost,recordServiceCostComponent,recordServiceLabor} from "../commerce/service-mandate.js";
import {recordProposalCapacity,initializeProposal,latestProposal,reviseServiceProposal} from "../commerce/service-proposals.js";
import {serviceQuoteSchema,serviceQuote} from "../commerce/service-quotes.js";
import {issueServiceOrder,serviceInvoice,fulfilServiceOrders,downloadServiceOrder,serviceOrders,confirmServicePayment,acceptServiceDelivery,resumeServiceOrder} from "../commerce/service-orders.js";
import {checkServiceQuote} from "../commerce/service-quotes.js";
import {startCustomerCheckout,reconcileCustomerCheckout,refreshDueCustomerCheckouts} from "../commerce/customer-checkout.js";
import * as mandate from "../commerce/commercial-mandate.js";
import {matchCustomerBankEvidence,readCustomerPaymentLedger} from "../commerce/customer-payment-ledger.js";
import {fulfilService} from "../commerce/service-catalog.js";
import {serviceInput} from "../commerce/service-samples.js";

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


function stripeFixture(){
  let session:Record<string,any>|undefined, creationCount=0, loseAck=false;
  let state="open",wrong="",balanceStatus="available";
  const keys:string[]=[];
  vi.stubGlobal("fetch",vi.fn(async(url:string,options?:RequestInit)=>{
    const path=new URL(url).pathname;
    const live=process.env.ARCHIPELAGO_CUSTOMER_STRIPE_KEY!.includes("_live_");
    const response=(body:unknown)=>new Response(JSON.stringify(body),{status:200});
    if(path==="/v1/account")return response({object:"account",id:wrong==="seller"?"acct_other":"acct_fixture",charges_enabled:true});
    if(path==="/v1/checkout/sessions" && options?.method==="POST"){
      const data=options.body as URLSearchParams;
      keys.push((options.headers as Record<string,string>)["Idempotency-Key"]);
      if(!session){
        creationCount++;
        session={object:"checkout.session",id:live?"cs_live_fixture":"cs_test_fixture",livemode:live,mode:"payment",
          client_reference_id:data.get("client_reference_id"),customer_email:data.get("customer_email"),
          amount_total:Number(data.get("line_items[0][price_data][unit_amount]")),currency:data.get("line_items[0][price_data][currency]"),
          metadata:{reference:data.get("metadata[reference]"),binding:data.get("metadata[binding]")},
          url:"https://checkout.stripe.com/c/pay/fixture",status:"open",payment_status:"unpaid",payment_intent:null};
      }
      if(loseAck){loseAck=false;throw Error("lost acknowledgement");}
      return response(session);
    }
    if(path.startsWith("/v1/checkout/sessions/"))return response({...session,status:state==="open"?"open":"complete",
      payment_status:state==="open"?"unpaid":"paid",payment_intent:state==="open"?null:"pi_fixture"});
    if(path==="/v1/payment_intents/pi_fixture")return response({object:"payment_intent",id:"pi_fixture",livemode:live,
      amount:session!.amount_total,amount_received:session!.amount_total,currency:session!.currency,
      metadata:session!.metadata,status:state==="authorised"?"requires_capture":"succeeded",latest_charge:"ch_fixture"});
    if(path==="/v1/charges/ch_fixture")return response({object:"charge",id:"ch_fixture",payment_intent:"pi_fixture",
      livemode:live,amount:session!.amount_total,amount_captured:session!.amount_total,currency:wrong==="currency"?"eur":session!.currency,
      created:Math.floor(Date.now()/1000),disputed:state==="disputed",refunded:state==="refunded",amount_refunded:state==="refunded"?1:0,
      captured:true,paid:true,status:"succeeded",balance_transaction:"txn_fixture"});
    if(path==="/v1/balance_transactions/txn_fixture")return response({object:"balance_transaction",id:"txn_fixture",
      source:"ch_fixture",amount:session!.amount_total,currency:session!.currency,status:balanceStatus});
    throw Error("Unexpected fixture request: "+path);
  }));
  return {keys,count:()=>creationCount,loseAck:()=>{loseAck=true;},state:(s:string)=>{state=s;},
    wrong:(s:string)=>{wrong=s;},balance:(s:string)=>{balanceStatus=s;}};
}


it("produces and releases only after matching live settlement, then suspends access on dispute",async()=>{
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_KEY","sk_live_fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_LIVE","1");
  recordProposalCapacity({serviceId:"csv-cleanup",currency:"USD",minutes:20,hourlyCents:12000,
    otherCents:400,availableMinutes:40,turnaroundHours:48,validUntil:Date.now()+86400000,
    maxPriceCents:300000,taxBps:0,taxEvidence:"Approved tax treatment",evidence:"Measured USD cost",approved:true});
  const f=stripeFixture(),reference=order("USD"),{token}=serviceInvoice(reference);
  await startCustomerCheckout({reference,provider:"stripe",approved:true});
  expect(fulfilServiceOrders()).toBe(0);
  f.state("captured");
  await reconcileCustomerCheckout(reference);
  expect(fulfilServiceOrders()).toBe(1);
  expect(fulfilServiceOrders()).toBe(0);
  const interrupted=downloadServiceOrder(token);
  expect(serviceOrders()[0].transmittedAt).toBeNull();
  downloadServiceOrder(token).complete();
  const stamp=serviceOrders()[0].transmittedAt;
  interrupted.complete();
  expect(serviceOrders()[0].transmittedAt).toBe(stamp);
  recordServiceCost(reference,0,"Synthetic zero delivery cost");
  recordServiceCostComponent({reference,category:"acquisition",cents:0,sourceId:"ACQ-STRIPE-1",evidence:"Owner confirmed synthetic test invoice had no paid acquisition",approved:true});
  recordServiceCostComponent({reference,category:"fee",cents:0,sourceId:"FEE-STRIPE-1",evidence:"Owner reviewed processor fixture charge; no fee was recorded",approved:true});
  recordServiceLabor({reference,minutes:0,hourlyCents:0,sourceId:"NO-LABOR-STRIPE",evidence:"Owner confirmed no direct labor was required",approved:true});
  acceptServiceDelivery({reference,approved:true,evidence:"Buyer confirmed the delivered file"});
  expect(serviceOrders()[0]).toMatchObject({paymentState:"settled",productionState:"verified",deliveryState:"transmitted",
    deliveryAcceptanceState:"accepted",saleState:"accepted"});
  f.state("disputed");
  await reconcileCustomerCheckout(reference);
  expect(()=>downloadServiceOrder(token)).toThrow();
  expect(serviceOrders()[0]).toMatchObject({deliveryAcceptanceState:"accepted",saleState:"pending",deliveryState:"suspended"});
});

it("continues polling other orders after a malformed checkout fails",async()=>{
  const f=stripeFixture(),reference=order();
  await startCustomerCheckout({reference,provider:"stripe",approved:true});
  withSales(db=>db.exec(`INSERT INTO customer_checkouts
    (reference,binding,bindingHash,provider,mode,sellerAccount,state,sessionId,createdAt,expiresAt)
    VALUES('SV00000000000000','{invalid','bad','stripe','test','acct_fixture','open','cs_test_bad',1,9999999999999)`));
  const clock=vi.spyOn(Date,"now").mockReturnValue(Date.now()+61000);
  try{
    expect(await refreshDueCustomerCheckouts(1)).toEqual({refreshed:0,failed:1});
    f.state("captured");
    expect(await refreshDueCustomerCheckouts(1)).toEqual({refreshed:1,failed:0});
  }finally{clock.mockRestore();}
});

it("isolates an edition whose pinned output fails verification and preserves its order",()=>{
  const reference=order(),invoice=serviceInvoice(reference);
  withSales(db=>db.prepare("INSERT INTO service_edition_quotes VALUES('draft',0,'Edition','Summary',?,?)")
    .run("city,total\\nPerth,10","invalid-checksum"));
  confirmServicePayment({reference,statementId:"fixture",amountAud:"49.00",approved:true,
    date:new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(Date.now())});
  expect(fulfilServiceOrders()).toBe(0);
  expect(serviceOrders()[0]).toMatchObject({reference,review:true,paid:true});
  expect(serviceInvoice(reference)).toEqual(invoice);
  expect(()=>downloadServiceOrder(invoice.token)).toThrow();
  expect(()=>withSales(db=>checkServiceQuote(db,{id:"draft",body:""},2,"csv-cleanup"))).toThrow(/review/i);
  expect(()=>resumeServiceOrder(reference,true,"Investigated")).toThrow();
  withSales(db=>db.exec("DELETE FROM service_edition_quotes WHERE messageId='draft'"));
  resumeServiceOrder(reference,true,"Restored original verified input");
  expect(fulfilServiceOrders()).toBe(1);
  expect(downloadServiceOrder(invoice.token).file.content).toContain("Perth");
});

it("rechecks service permission before releasing a previously verified file",()=>{
  const reference=order(),{token}=serviceInvoice(reference);
  confirmServicePayment({reference,statementId:"fixture",amountAud:"49.00",approved:true,
    date:new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(Date.now())});
  expect(fulfilServiceOrders()).toBe(1);
  selectServices([],1,catalogueRevision,true);
  expect(()=>downloadServiceOrder(token)).toThrow(/permission/i);
  expect(serviceOrders()[0]).toMatchObject({paid:true,transmittedAt:null});
});

it("suspends Stripe access when the matching bank receipt is reversed",async()=>{
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_KEY","sk_live_fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_LIVE","1");
  const f=stripeFixture(),reference=order(),{token}=serviceInvoice(reference);
  await startCustomerCheckout({reference,provider:"stripe",approved:true});
  f.state("captured");
  await reconcileCustomerCheckout(reference);
  expect(fulfilServiceOrders()).toBe(1);
  withFinance(finance=>{
    finance.confirm({reference,agent:"chief-of-staff",statementId:"MATCHED-BANK",amountCents:4900,receivedAt:Date.now()});
  });
  expect(readCustomerPaymentLedger()).toMatchObject({payments:[{reference,state:"settled"}]});
  matchCustomerBankEvidence({reference,paymentId:"pi_fixture",statementId:"MATCHED-BANK",sellerAbn:"51824753556",approved:true});
  expect(readCustomerPaymentLedger().payments).toMatchObject([{reference,bankStatementId:"MATCHED-BANK",state:"settled"}]);
  expect(downloadServiceOrder(token).file.content).toContain("Perth");
  withFinance(finance=>finance.reverse(reference,"chief-of-staff","Bank reversal"));
  expect(()=>downloadServiceOrder(token)).toThrow(/payment/i);
  expect(serviceOrders()[0]).toMatchObject({paid:false,reversed:true,deliveryState:"suspended"});
});

it("keeps the seller rehearsal sample outside receipts and accepts only one exact fixture settlement",()=>{
  const sample=serviceInput("csv-cleanup");
  const artifact=fulfilService("csv-cleanup",sample);
  expect(artifact).toMatchObject({
    filename:"cleaned.csv",
    mime:"text/csv",
    content:'"sku","price"\r\n"A","10"\r\n"B","20"\r\n',
  });
  expect(serviceOrders()).toEqual([]);
  expect(withFinance(finance=>finance.budget().revenueCents)).toBe(0);

  const reference=order();
  const date=new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(Date.now());
  expect(()=>confirmServicePayment({reference,statementId:"fixture-bank",amountAud:"48.99",date,approved:true}))
    .toThrow(/exact service invoice amount/);
  expect(serviceOrders()[0].paid).toBe(false);
  expect(withFinance(finance=>finance.budget().revenueCents)).toBe(0);

  const settlement={reference,statementId:"fixture-bank",amountAud:"49.00",date,approved:true};
  confirmServicePayment(settlement);
  confirmServicePayment(settlement);
  expect(serviceOrders()[0]).toMatchObject({paid:true,priceCents:4900});
  expect(withFinance(finance=>finance.budget().revenueCents)).toBe(4900);
  expect(withFinance(finance=>finance.orderPayments("chief-of-staff").filter(payment=>payment.reference===reference)))
    .toHaveLength(1);
});
