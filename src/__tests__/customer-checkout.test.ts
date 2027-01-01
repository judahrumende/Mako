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
import {startCustomerCheckout,reconcileCustomerCheckout,activeCustomerSettlement,cancelCustomerCheckout} from "../commerce/customer-checkout.js";
import {createDeliveryServer} from "../dashboard/service-delivery.js";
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


function stripeFixture(){
  let session:Record<string,any>|undefined, creationCount=0, loseAck=false,loseExpireAck=false,expireCount=0;
  let state="open",wrong="",balanceStatus="available",refund=0,expireRace=false,expireDuringAccountVerificationFailure=false,accountChecks=0;
  let nextReadGate:Promise<void>|null=null,readStarted:(()=>void)|null=null,releaseRead:(()=>void)|null=null;
  const keys:string[]=[];
  vi.stubGlobal("fetch",vi.fn(async(url:string,options?:RequestInit)=>{
    const path=new URL(url).pathname;
    const live=process.env.ARCHIPELAGO_CUSTOMER_STRIPE_KEY!.includes("_live_");
    const response=(body:unknown)=>new Response(JSON.stringify(body),{status:200});
    if(path==="/v1/account"){
      accountChecks++;
      if(expireDuringAccountVerificationFailure&&accountChecks===3){state="expired";return response({object:"account",id:"acct_other",charges_enabled:true});}
      return response({object:"account",id:wrong==="seller"?"acct_other":"acct_fixture",charges_enabled:true});
    }
    if(path==="/v1/checkout/sessions" && options?.method==="POST"){
      const data=options.body as URLSearchParams;
      keys.push((options.headers as Record<string,string>)["Idempotency-Key"]);
      if(!session){
        creationCount++;
        session={object:"checkout.session",id:live?"cs_live_fixture":"cs_test_fixture",livemode:live,mode:"payment",
          client_reference_id:data.get("client_reference_id"),customer_email:data.get("customer_email"),
          amount_total:Number(data.get("line_items[0][price_data][unit_amount]")),currency:data.get("line_items[0][price_data][currency]"),
          metadata:{reference:data.get("metadata[reference]"),binding:data.get("metadata[binding]")},
          url:"https://checkout.stripe.com/c/pay/fixture",cancel_url:data.get("cancel_url"),status:"open",payment_status:"unpaid",payment_intent:null};
      }
      if(loseAck){loseAck=false;throw Error("lost acknowledgement");}
      return response(session);
    }
    if(path.endsWith("/expire")&&options?.method==="POST"){
      expireCount++;
      if(expireRace)state="captured";else state="expired";
      if(loseExpireAck){loseExpireAck=false;throw Error("lost expiry acknowledgement");}
      return response({...session,status:state==="expired"?"expired":"complete",payment_status:state==="expired"?"unpaid":"paid",
        payment_intent:state==="expired"?null:"pi_fixture"});
    }
    if(path.startsWith("/v1/checkout/sessions/")){
      const observed={...session,
      ...(wrong==="session"?{id:"cs_live_other"}:{}),
      ...(wrong==="order"?{client_reference_id:"OTHER"}:{}),status:state==="expired"?"expired":state==="open"?"open":state==="ambiguous"?"complete":"complete",
      payment_status:state==="open"||state==="expired"||state==="ambiguous"?"unpaid":"paid",
      payment_intent:state==="open"||state==="expired"||state==="ambiguous"?null:"pi_fixture"};
      if(nextReadGate){const gate=nextReadGate;nextReadGate=null;readStarted?.();await gate;}
      return response(observed);
    }
    if(path==="/v1/payment_intents/pi_fixture")return response({object:"payment_intent",id:"pi_fixture",livemode:live,
      amount:session!.amount_total,amount_received:session!.amount_total,currency:session!.currency,
      metadata:session!.metadata,status:state==="authorised"?"requires_capture":"succeeded",latest_charge:"ch_fixture"});
    if(path==="/v1/charges/ch_fixture")return response({object:"charge",id:"ch_fixture",payment_intent:wrong==="intent"?"pi_other":"pi_fixture",
      livemode:live,amount:session!.amount_total,amount_captured:session!.amount_total,currency:wrong==="currency"?"eur":session!.currency,
      created:Math.floor(Date.now()/1000),disputed:state==="disputed" || state==="lost",
      dispute:state==="lost"?"dp_fixture":null,refunded:refund===session!.amount_total,
      amount_refunded:refund,
      captured:true,paid:true,status:"succeeded",balance_transaction:"txn_fixture"});
    if(path==="/v1/disputes/dp_fixture")return response({object:"dispute",id:"dp_fixture",status:"lost",
      charge:wrong==="dispute"?"ch_other":"ch_fixture",amount:session!.amount_total,currency:session!.currency});
    if(path==="/v1/balance_transactions/txn_fixture")return response({object:"balance_transaction",id:"txn_fixture",
      source:wrong==="balance"?"ch_other":"ch_fixture",amount:wrong==="amount"?4899:session!.amount_total,
      currency:session!.currency,status:balanceStatus,fee:100});
    throw Error("Unexpected fixture request: "+path);
  }));
  return {keys,count:()=>creationCount,loseAck:()=>{loseAck=true;},loseExpireAck:()=>{loseExpireAck=true;},expireCount:()=>expireCount,state:(s:string)=>{state=s;},
    wrong:(s:string)=>{wrong=s;},balance:(s:string)=>{balanceStatus=s;},refund:(n:number)=>{refund=n;},expireRace:()=>{expireRace=true;},
    expireDuringAccountVerificationFailure:()=>{expireDuringAccountVerificationFailure=true;},
    holdNextRead(){let started!:()=>void,released!:()=>void;const startedPromise=new Promise<void>(r=>started=r);nextReadGate=new Promise<void>(r=>released=r);readStarted=started;releaseRead=released;return {started:startedPromise,release:()=>released()};}};
}

it("recovers creation with one identity, verifies capture separately and suspends disputed settlement",async()=>{
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_KEY","sk_live_fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_LIVE","1");
  const f=stripeFixture(),reference=order();
  await expect(startCustomerCheckout({reference,provider:"stripe",approved:false})).rejects.toThrow();
  f.loseAck();
  await expect(startCustomerCheckout({reference,provider:"stripe",approved:true})).rejects.toThrow();
  const checkout=await startCustomerCheckout({reference,provider:"stripe",approved:true});
  expect(checkout.hostedUrl).toContain("https://checkout.stripe.com/");
  expect(f.count()).toBe(1);
  expect(f.keys[0]).toBe(f.keys[1]);
  f.state("authorised");
  expect(await reconcileCustomerCheckout(reference)).toMatchObject({state:"authorised"});
  expect(activeCustomerSettlement(reference)).toBeNull();
  f.state("captured");f.balance("pending");
  expect(await reconcileCustomerCheckout(reference)).toMatchObject({state:"held"});
  f.balance("available");
  expect(await reconcileCustomerCheckout(reference)).toMatchObject({state:"settled"});
  expect(activeCustomerSettlement(reference)).toMatchObject({reference,paymentId:"pi_fixture",amountCents:4900,currency:"AUD"});
  f.state("disputed");
  expect(await reconcileCustomerCheckout(reference)).toMatchObject({state:"disputed"});
  expect(activeCustomerSettlement(reference)).toBeNull();
});

it("records provider-confirmed checkout expiry without inventing a receipt or delivery",async()=>{
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_KEY","sk_live_fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_LIVE","1");
  const f=stripeFixture(),reference=order();
  await startCustomerCheckout({reference,provider:"stripe",approved:true});
  f.state("expired");
  const expired=await reconcileCustomerCheckout(reference);
  expect(expired).toMatchObject({state:"expired",paymentId:null});
  expect(activeCustomerSettlement(reference)).toBeNull();
  expect((await reconcileCustomerCheckout(reference)).state).toBe("expired");
  expect(activeCustomerSettlement(reference)).toBeNull();
  const create=vi.mocked(fetch).mock.calls.find(([url,init])=>new URL(String(url)).pathname==="/v1/checkout/sessions"&&init?.method==="POST")!;
  const token=new URL((create[1]!.body as URLSearchParams).get("cancel_url")!).searchParams.get("cancel_token")!;
  await expect(cancelCustomerCheckout(reference,token)).resolves.toMatchObject({state:"expired",cancelled:false});
});

it("confirms Buyer cancellation only for the matching unpaid checkout and keeps retries safe",async()=>{
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_KEY","sk_live_fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_LIVE","1");
  const f=stripeFixture(),reference=order();
  await startCustomerCheckout({reference,provider:"stripe",approved:true});
  const session=(await import("../commerce/customer-checkout.js")).customerCheckout(reference)!;
  const calls=vi.mocked(fetch).mock.calls;
  const create= calls.find(([url,init])=>new URL(String(url)).pathname==="/v1/checkout/sessions"&&init?.method==="POST")!;
  const cancelUrl=new URL((create[1]!.body as URLSearchParams).get("cancel_url")!);
  const token=cancelUrl.searchParams.get("cancel_token")!;
  const server=createDeliveryServer("https://buyer.example.invalid");
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const address=server.address();if(!address||typeof address==="string")throw Error("No buyer listener.");
  try{
    const response=await new Promise<{text:string}>((resolve,reject)=>{
      import("node:http").then(({get})=>get(`http://127.0.0.1:${address.port}/payment-return?reference=${encodeURIComponent(reference)}&cancel_token=${token}`,res=>{
        let text="";res.setEncoding("utf8");res.on("data",chunk=>text+=chunk);res.on("end",()=>resolve({text}));
      }).on("error",reject));
    });
    expect(response.text).toContain("Your unpaid checkout was cancelled.");
    expect(await cancelCustomerCheckout(reference,token)).toMatchObject({state:"expired",cancelled:true});
    const expireCalls=vi.mocked(fetch).mock.calls.filter(([url,init])=>new URL(String(url)).pathname.endsWith("/expire")&&init?.method==="POST");
    expect(expireCalls).toHaveLength(1);
    expect(new URL(String(expireCalls[0]![0])).pathname).toBe(`/v1/checkout/sessions/${session.sessionId}/expire`);
    expect(expireCalls[0]![1]).toMatchObject({method:"POST"});
    expect(activeCustomerSettlement(reference)).toBeNull();
    await expect(cancelCustomerCheckout(reference,"0".repeat(64))).rejects.toThrow();
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
  expect(session.sessionId).toBeTruthy();
});

it("does not let a delayed open poll overwrite a confirmed Buyer cancellation",async()=>{
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_KEY","sk_live_fixture");vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_LIVE","1");
  const f=stripeFixture(),reference=order();await startCustomerCheckout({reference,provider:"stripe",approved:true});
  const call=vi.mocked(fetch).mock.calls.find(([url,init])=>new URL(String(url)).pathname==="/v1/checkout/sessions"&&init?.method==="POST")!;
  const token=new URL((call[1]!.body as URLSearchParams).get("cancel_url")!).searchParams.get("cancel_token")!;
  const gate=f.holdNextRead(),stalePoll=reconcileCustomerCheckout(reference);await gate.started;
  await expect(cancelCustomerCheckout(reference,token)).resolves.toMatchObject({state:"expired",cancelled:true});
  gate.release();
  await expect(stalePoll).resolves.toMatchObject({state:"expired"});
  expect((await reconcileCustomerCheckout(reference)).state).toBe("expired");
  expect(activeCustomerSettlement(reference)).toBeNull();
});

it("does not report cancellation when payment completed or provider status is ambiguous",async()=>{
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_KEY","sk_live_fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_LIVE","1");
  const f=stripeFixture(),reference=order();
  await startCustomerCheckout({reference,provider:"stripe",approved:true});
  const call=vi.mocked(fetch).mock.calls.find(([url,init])=>new URL(String(url)).pathname==="/v1/checkout/sessions"&&init?.method==="POST")!;
  const token=new URL((call[1]!.body as URLSearchParams).get("cancel_url")!).searchParams.get("cancel_token")!;
  f.state("captured");
  await expect(cancelCustomerCheckout(reference,token)).resolves.toMatchObject({state:"settled",cancelled:false});
  expect(activeCustomerSettlement(reference)).not.toBeNull();
});

it("keeps cancellation unconfirmed when payment wins the Stripe expiry race",async()=>{
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_KEY","sk_live_fixture");vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_LIVE","1");
  const f=stripeFixture(),reference=order();await startCustomerCheckout({reference,provider:"stripe",approved:true});
  const call=vi.mocked(fetch).mock.calls.find(([url,init])=>new URL(String(url)).pathname==="/v1/checkout/sessions"&&init?.method==="POST")!;
  const token=new URL((call[1]!.body as URLSearchParams).get("cancel_url")!).searchParams.get("cancel_token")!;
  f.expireRace();
  await expect(cancelCustomerCheckout(reference,token)).resolves.toMatchObject({state:"settled",cancelled:false});
  expect(activeCustomerSettlement(reference)).not.toBeNull();
});

it("confirms unpaid Buyer cancellation after Stripe expires the session but loses the expiry acknowledgement",async()=>{
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_KEY","sk_live_fixture");vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_LIVE","1");
  const f=stripeFixture(),reference=order();await startCustomerCheckout({reference,provider:"stripe",approved:true});
  const create=vi.mocked(fetch).mock.calls.find(([url,init])=>new URL(String(url)).pathname==="/v1/checkout/sessions"&&init?.method==="POST")!;
  const token=new URL((create[1]!.body as URLSearchParams).get("cancel_url")!).searchParams.get("cancel_token")!;
  const before=(await import("../commerce/customer-checkout.js")).customerCheckout(reference)!;
  f.loseExpireAck();
  await expect(cancelCustomerCheckout(reference,token)).resolves.toMatchObject({state:"expired",cancelled:true});
  const after=(await import("../commerce/customer-checkout.js")).customerCheckout(reference)!;
  expect(after.sessionId).toBe(before.sessionId);
  expect(after.state).toBe("expired");
  expect(f.expireCount()).toBe(1);
  await expect(cancelCustomerCheckout(reference,token)).resolves.toMatchObject({state:"expired",cancelled:true});
  expect(f.expireCount()).toBe(1);
  expect(activeCustomerSettlement(reference)).toBeNull();
  expect(withFinance(finance=>finance.orderPayments("chief-of-staff").some(payment=>payment.reference===reference))).toBe(false);
  expect(vi.mocked(fetch).mock.calls.some(([url])=>new URL(String(url)).pathname.includes("/delivery"))).toBe(false);
});

it("does not attribute an organic expiry to Buyer cancellation when Stripe account verification fails",async()=>{
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_KEY","sk_live_fixture");vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_LIVE","1");
  const f=stripeFixture(),reference=order();await startCustomerCheckout({reference,provider:"stripe",approved:true});
  const create=vi.mocked(fetch).mock.calls.find(([url,init])=>new URL(String(url)).pathname==="/v1/checkout/sessions"&&init?.method==="POST")!;
  const token=new URL((create[1]!.body as URLSearchParams).get("cancel_url")!).searchParams.get("cancel_token")!;
  f.expireDuringAccountVerificationFailure();
  await expect(cancelCustomerCheckout(reference,token)).resolves.toMatchObject({state:"expired",cancelled:false});
  expect(f.expireCount()).toBe(0);
  expect((await import("../commerce/customer-checkout.js")).customerCheckout(reference)).toMatchObject({state:"expired",sessionId:"cs_live_fixture"});
  expect(activeCustomerSettlement(reference)).toBeNull();
});

it("rejects wrong seller and currency and never treats test capture as live settlement",async()=>{
  const f=stripeFixture(),reference=order();
  f.wrong("seller");
  await expect(startCustomerCheckout({reference,provider:"stripe",approved:true})).rejects.toThrow();
  f.wrong("");
  await startCustomerCheckout({reference,provider:"stripe",approved:true});
  f.state("captured");f.wrong("currency");
  await expect(reconcileCustomerCheckout(reference)).rejects.toThrow();
  f.wrong("");
  expect(await reconcileCustomerCheckout(reference)).toMatchObject({state:"settled",mode:"test"});
  expect(activeCustomerSettlement(reference)).toBeNull();
  await expect(startCustomerCheckout({reference,provider:"bank",approved:true})).rejects.toThrow();
});

it("binds the bank fallback once and denies a second provider",async()=>{
  stripeFixture();
  const reference=order();
  expect(await startCustomerCheckout({reference,provider:"bank",approved:true})).toMatchObject({provider:"bank",mode:"manual"});
  await expect(startCustomerCheckout({reference,provider:"stripe",approved:true})).rejects.toThrow();
  expect(activeCustomerSettlement(reference)).toBeNull();
});

it("requires independent USD costs and tax approval and never converts an AUD bank route",async()=>{
  expect(()=>recordProposalCapacity({serviceId:"csv-cleanup",currency:"USD",minutes:20,hourlyCents:6000,
    otherCents:200,availableMinutes:40,turnaroundHours:48,validUntil:Date.now()+86400000,
    evidence:"Measured fixture",approved:true})).toThrow();
  recordProposalCapacity({serviceId:"csv-cleanup",currency:"USD",minutes:20,hourlyCents:12000,
    otherCents:400,availableMinutes:40,turnaroundHours:48,validUntil:Date.now()+86400000,
    maxPriceCents:300000,taxBps:0,taxEvidence:"Approved tax treatment for USD fixture",evidence:"USD measured cost",approved:true});
  const f=stripeFixture(),reference=order("USD");
  await expect(startCustomerCheckout({reference,provider:"bank",approved:true})).rejects.toThrow();
  const result=await startCustomerCheckout({reference,provider:"stripe",approved:true});
  expect(result.binding).toMatchObject({currency:"USD",amountCents:250000});
  f.state("captured");
  expect(await reconcileCustomerCheckout(reference)).toMatchObject({state:"settled"});
  expect(activeCustomerSettlement(reference)).toBeNull();
});

it("rejects expired terms and invalidates previously fresh evidence on provider failure",async()=>{
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_KEY","sk_live_fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_LIVE","1");
  const f=stripeFixture(),reference=order();
  await startCustomerCheckout({reference,provider:"stripe",approved:true});
  f.state("captured");
  await reconcileCustomerCheckout(reference);
  expect(activeCustomerSettlement(reference)).not.toBeNull();
  expect(activeCustomerSettlement(reference,Date.now()+300001)).toBeNull();
  f.wrong("seller");
  await expect(reconcileCustomerCheckout(reference)).rejects.toThrow();
  expect(activeCustomerSettlement(reference)).toBeNull();
  const clock=vi.spyOn(Date,"now").mockReturnValue(Date.now()+86400001);
  try{expect(activeCustomerSettlement(reference)).toBeNull();}finally{clock.mockRestore();}
});

import {readCustomerPaymentLedger} from "../commerce/customer-payment-ledger.js";

it("suspends stale receipt proof on broken Stripe links and distinguishes an exact lost dispute",async()=>{
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_KEY","sk_live_fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_LIVE","1");
  const fixture=stripeFixture(),reference=order();
  await startCustomerCheckout({reference,provider:"stripe",approved:true});
  const ledger=()=>readCustomerPaymentLedger(Date.now(),reference);
  for(const mismatch of ["seller","order","session","intent","currency","balance","amount","dispute"]){
    fixture.wrong("");
    fixture.state("captured");
    await reconcileCustomerCheckout(reference);
    expect(activeCustomerSettlement(reference)).toMatchObject({paymentId:"pi_fixture"});
    expect(ledger().payments).toMatchObject([{state:"settled",netCents:4900,bankStatementId:null}]);
    fixture.wrong(mismatch);
    if(mismatch==="dispute")fixture.state("lost");
    await expect(reconcileCustomerCheckout(reference)).rejects.toThrow();
    expect(activeCustomerSettlement(reference)).toBeNull();
    expect(ledger().payments).toMatchObject([{state:"unverified",netCents:0,bankStatementId:null}]);
    expect(ledger().review).toContainEqual(expect.objectContaining({reference}));
  }
  fixture.wrong("");
  fixture.state("lost");
  await reconcileCustomerCheckout(reference);
  expect(activeCustomerSettlement(reference)).toBeNull();
  expect(ledger().payments).toMatchObject([{state:"reversed",netCents:0,reversedCents:4900,bankStatementId:null}]);
});

it("attributes a confirmed bank invoice once and corrects its reversal without losing the original",async()=>{
  const reference=order();
  await startCustomerCheckout({reference,provider:"bank",approved:true});
  const receivedAt=Date.now();
  withFinance(f=>f.confirm({reference,agent:"chief-of-staff",statementId:"WESTPAC-1",amountCents:4900,receivedAt}));
  const first=readCustomerPaymentLedger();
  expect(first.payments).toMatchObject([{reference,business:expect.any(String),cohort:"2",currency:"AUD",
    amountCents:4900,netCents:4900,provider:"bank",bankStatementId:"WESTPAC-1"}]);
  expect(readCustomerPaymentLedger().payments).toEqual(first.payments);
  withFinance(f=>f.reverse(reference,"chief-of-staff","Bank reversed the transfer"));
  expect(readCustomerPaymentLedger().payments).toMatchObject([{reference,amountCents:4900,
    reversedCents:4900,netCents:0,state:"reversed"}]);
});

import {recordVerifiedCustomerPayment,customerReceiptsAt} from "../commerce/customer-payment-ledger.js";

it("orders verified provider revisions and preserves deadline knowledge through later corrections",async()=>{
  const initial=Date.now()-5000, deadline=initial+1000;
  const terms={reference:"ORDER-1",business:"North",cohort:"trial-3",sellerAbn:"51824753556",
    currency:"USD" as const,amountCents:10000};
  const observation={terms,source:{reference:terms.reference,sellerAbn:terms.sellerAbn,currency:terms.currency,amountCents:terms.amountCents},paymentId:"PAY-1",eventId:"EVENT-1",revision:1,
    paidAt:initial,mode:"live" as const,independent:true,state:"settled" as const,
    capturedCents:10000,refundedCents:0,reversedCents:0,feeCents:300};
  const adapter={provider:"paypal",verify:async(id:string)=>({...observation,eventId:id,
    revision:id==="EVENT-2"?2:1,refundedCents:id==="EVENT-2"?2500:0,
    state:id==="EVENT-2"?"refunded" as const:"settled" as const})};
  const clock=vi.spyOn(Date,"now");
  clock.mockReturnValue(initial);
  await recordVerifiedCustomerPayment(adapter,"EVENT-1");
  clock.mockReturnValue(deadline+1000);
  await recordVerifiedCustomerPayment(adapter,"EVENT-2");
  await recordVerifiedCustomerPayment(adapter,"EVENT-1");
  expect(customerReceiptsAt(deadline,deadline).payments).toMatchObject([{netCents:10000}]);
  expect(customerReceiptsAt(deadline).payments).toMatchObject([{netCents:7500,refundedCents:2500}]);
});

it("suspends a disputed payment, releases it and corrects a partial refund exactly once",async()=>{
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_KEY","sk_live_fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_LIVE","1");
  const f=stripeFixture(),reference=order();
  await startCustomerCheckout({reference,provider:"stripe",approved:true});
  f.state("captured");
  await reconcileCustomerCheckout(reference);
  expect(readCustomerPaymentLedger().payments).toMatchObject([{reference,netCents:4900,feeCents:100}]);
  f.state("disputed");
  await reconcileCustomerCheckout(reference);
  expect(readCustomerPaymentLedger().payments).toMatchObject([{state:"disputed",netCents:0}]);
  f.state("captured");
  await reconcileCustomerCheckout(reference);
  expect(readCustomerPaymentLedger().payments).toMatchObject([{state:"settled",netCents:4900}]);
  f.refund(1000);
  await reconcileCustomerCheckout(reference);
  await reconcileCustomerCheckout(reference);
  const result=readCustomerPaymentLedger().payments[0];
  expect(result).toMatchObject({state:"refunded",refundedCents:1000,netCents:3900});
  expect(result.history.map(h=>h.state)).toEqual(["unverified","settled","disputed","settled","refunded"]);
  f.refund(4900);
  await reconcileCustomerCheckout(reference);
  expect(readCustomerPaymentLedger().payments).toMatchObject([{state:"refunded",refundedCents:4900,netCents:0}]);
});

it("rejects conflicting adapter events and keeps test evidence separate from live",async()=>{
  const now=Date.now();
  const terms={reference:"ORDER-2",business:"North",cohort:"trial-3",sellerAbn:"51824753556",
    currency:"USD" as const,amountCents:10000};
  const observation={terms,source:{reference:terms.reference,sellerAbn:terms.sellerAbn,currency:terms.currency,amountCents:terms.amountCents},
    paymentId:"PAY-2",eventId:"E-1",revision:1,paidAt:now-1000,mode:"live" as const,independent:true,
    state:"settled" as const,capturedCents:10000,refundedCents:0,reversedCents:0,feeCents:300};
  const record=(o:typeof observation|Omit<typeof observation,"mode"> & {mode:"test"})=>
    recordVerifiedCustomerPayment({provider:"paypal",verify:async()=>o},"lookup");
  await record({...observation,mode:"test"});
  await record(observation);
  expect(readCustomerPaymentLedger().payments.filter(p=>p.netCents>0)).toHaveLength(1);
  await expect(record({...observation,refundedCents:1000})).rejects.toThrow("Conflicting");
  expect(readCustomerPaymentLedger().payments.filter(p=>p.netCents>0)).toHaveLength(0);
  expect(readCustomerPaymentLedger().review).toEqual(expect.arrayContaining([expect.objectContaining({reference:"ORDER-2"})]));
});

import {matchCustomerBankEvidence} from "../commerce/customer-payment-ledger.js";

it("matches existing bank evidence without creating or counting a second receipt",async()=>{
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_KEY","sk_live_fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_LIVE","1");
  const f=stripeFixture(),reference=order();
  await startCustomerCheckout({reference,provider:"stripe",approved:true});
  f.state("captured");await reconcileCustomerCheckout(reference);
  const input={reference,paymentId:"pi_fixture",statementId:"WESTPAC-MATCH",sellerAbn:"51824753556",approved:true};
  expect(()=>matchCustomerBankEvidence(input)).toThrow();
  withFinance(fin=>fin.confirm({reference,agent:"chief-of-staff",statementId:input.statementId,amountCents:4800,receivedAt:Date.now()}));
  expect(readCustomerPaymentLedger().review).toEqual(expect.arrayContaining([expect.objectContaining({reference})]));
  expect(()=>matchCustomerBankEvidence({...input,sellerAbn:"00000000000"})).toThrow();
  matchCustomerBankEvidence(input);matchCustomerBankEvidence(input);
  expect(readCustomerPaymentLedger().payments).toMatchObject([{reference,netCents:4900,bankStatementId:input.statementId}]);
  withFinance(fin=>fin.reverse(reference,"chief-of-staff","Bank reversal"));
  expect(readCustomerPaymentLedger().payments).toMatchObject([{reference,state:"reversed",netCents:0}]);
});

it("does not let an older provider revision replace a later one",async()=>{
  const now=Date.now(), terms={reference:"ORDER-3",business:"North",cohort:"trial-3",sellerAbn:"51824753556",
    currency:"USD" as const,amountCents:10000};
  const adapter={provider:"paypal",verify:async(id:string)=>({terms,source:{reference:terms.reference,sellerAbn:terms.sellerAbn,
    currency:terms.currency,amountCents:terms.amountCents},paymentId:"PAY-3",eventId:id,revision:id==="new"?2:1,
    paidAt:now-1000,mode:"live" as const,independent:true,state:id==="new"?"reversed" as const:"settled" as const,
    capturedCents:10000,refundedCents:0,reversedCents:id==="new"?10000:0,feeCents:null})};
  await recordVerifiedCustomerPayment(adapter,"new");
  await recordVerifiedCustomerPayment(adapter,"old");
  expect(readCustomerPaymentLedger().payments).toMatchObject([{reference:terms.reference,state:"reversed",netCents:0}]);
});

import {recordCustomerIndependence} from "../commerce/customer-independence.js";
import {createDashboardServer} from "../dashboard/server.js";

it("requires separate buyer independence evidence for native receipts and retains its correction",async()=>{
  const reference=order();
  await startCustomerCheckout({reference,provider:"bank",approved:true});
  withFinance(f=>f.confirm({reference,agent:"chief-of-staff",statementId:"WESTPAC-2",amountCents:4900,receivedAt:Date.now()}));
  expect(readCustomerPaymentLedger().payments[0]).toMatchObject({state:"settled",independentAt:null});
  const input={reference,buyerIdentity:"Independent buyer registration 123",evidence:"Buyer registration checked",
    independent:true,approved:true,supersedes:null as number|null};
  expect(()=>recordCustomerIndependence({...input,buyerIdentity:"51824753556"})).toThrow();
  expect(()=>recordCustomerIndependence({...input,approved:false})).toThrow();
  const id=recordCustomerIndependence(input);
  expect(readCustomerPaymentLedger().payments[0].independentAt).toBeGreaterThan(0);
  expect(()=>recordCustomerIndependence(input)).toThrow();
  recordCustomerIndependence({...input,independent:false,supersedes:id});
  expect(readCustomerPaymentLedger().payments[0].independentAt).toBeNull();
});

it("keeps native USD receipts out of Live until buyer independence is confirmed",async()=>{
  const realFetch=globalThis.fetch;
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_KEY","sk_live_fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_LIVE","1");
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN","http://127.0.0.1:1");
  recordProposalCapacity({serviceId:"csv-cleanup",currency:"USD",minutes:20,hourlyCents:12000,
    otherCents:400,availableMinutes:40,turnaroundHours:48,validUntil:Date.now()+86400000,
    maxPriceCents:300000,taxBps:0,taxEvidence:"Approved tax treatment for USD fixture",evidence:"USD measured cost",approved:true});
  const f=stripeFixture(),reference=order("USD");
  await startCustomerCheckout({reference,provider:"stripe",approved:true});
  f.state("captured");
  expect(await reconcileCustomerCheckout(reference)).toMatchObject({state:"settled"});
  const server=createDashboardServer();
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  try{
    const address=server.address();
    if(!address||typeof address==="string")throw Error("Missing address");
    const read=async()=>await (await realFetch("http://127.0.0.1:"+address.port+"/api/mako-live")).json();
    expect((await read()).orders).toHaveLength(0);
    const input={reference,buyerIdentity:"Independent buyer registration 123",evidence:"Buyer registration checked",
      independent:true,approved:true,supersedes:null as number|null};
    const id=recordCustomerIndependence(input);
    const confirmed=await read();
    expect(confirmed.orders).toHaveLength(1);
    expect(confirmed.orders[0]).toMatchObject({cents:250000,refunds:0});
    expect(JSON.stringify(confirmed)).not.toContain(reference);
    recordCustomerIndependence({...input,independent:false,supersedes:id});
    expect((await read()).orders).toHaveLength(0);
  }finally{await new Promise<void>(r=>server.close(()=>r()));}
});
