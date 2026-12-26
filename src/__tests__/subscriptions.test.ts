import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {withFinance} from "../manual-finance.js";
import {withSales} from "../sales-store.js";
import * as mandate from "../commerce/commercial-mandate.js";
import {createSubscriptionOffer,inspectSubscription,authoriseSubscription,cancelSubscription,refreshSubscriptions,subscriptionReceipts} from "../commerce/subscriptions.js";
import {copySchema} from "../commerce/business-copies.js";
import {demandStore} from "../sales-demand.js";
import {selectServices,catalogueRevision} from "../commerce/service-mandate.js";

let home:string;
beforeEach(()=>{
  home=mkdtempSync(join(tmpdir(),"subscriptions-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_DELIVERY_ORIGIN","https://buyer.example.invalid");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_KEY","sk_test_fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_ACCOUNT","acct_fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_ABN","51824753556");
  vi.spyOn(mandate,"commercialEnabled").mockReturnValue(true);
  selectServices(["csv-cleanup"],0,catalogueRevision,true);
  withFinance(f=>f.saveBusinessIdentity({name:"Fixture",abn:"51824753556",contact:"seller@example.invalid",gst:"not-registered",approved:true}));
  withSales(db=>{
    demandStore(db);copySchema(db);
    db.prepare("INSERT INTO business_copies(id,template,brand,identity,snapshot) VALUES ('copy','csv-cleanup','Fixture brand','fixture brand','{}')").run();
  });
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();vi.unstubAllGlobals();rmSync(home,{recursive:true,force:true});});

it("requires explicit authority and exposes the exact recurring terms",async()=>{
  const offer=createSubscriptionOffer({businessId:"copy",buyer:"buyer@example.invalid",input:"a,b\n1,2",approved:true});
  expect(inspectSubscription(offer.token)).toMatchObject({seller:"Fixture",business:"Fixture brand",amountCents:4900,currency:"AUD",interval:"month",status:"awaiting authorisation"});
  await expect(authoriseSubscription(offer.token,false)).rejects.toThrow();
  expect(()=>inspectSubscription("invalid")).toThrow();
});

import {createDeliveryServer} from "../dashboard/service-delivery.js";
import {createDashboardServer} from "../dashboard/server.js";
import {readCustomerPaymentLedger} from "../commerce/customer-payment-ledger.js";
import {downloadSubscription,refreshSubscription} from "../commerce/subscriptions.js";
import {createServer,type Server} from "node:http";
import {subscriptionBuyer} from "../dashboard/subscription-buyer.js";

function stripeFixture(suffix="fixture"){
  let session:Record<string,any>|undefined,sub:Record<string,any>|undefined;
  let lostCreate=true,lostCancel=true,renewal=false,failed=true,refund=0,wrong=false,prepaid=false;
  let chargeOffset=0,disputed:boolean|undefined=false;
  let balanceGate:{started:()=>void;wait:Promise<void>}|undefined;
  const keys:string[]=[];
  const live=process.env.ARCHIPELAGO_CUSTOMER_STRIPE_KEY!.includes("_live_");
  const sessionId="cs_"+(live?"live":"test")+"_"+suffix;
  let initial=Math.floor(Date.now()/1000);
  const month=30*86400;
  const nativeFetch=globalThis.fetch;
  const response=(body:unknown)=>new Response(JSON.stringify(body),{status:200});
  vi.stubGlobal("fetch",vi.fn(async(url:RequestInfo|URL,options?:RequestInit)=>{
    const u=new URL(String(url));
    if(u.hostname==="127.0.0.1")return nativeFetch(url,options);
    if(u.origin!=="https://api.stripe.com")throw Error("Network disabled");
    const path=u.pathname;
    if(path==="/v1/account")return response({object:"account",id:wrong?"acct_other":"acct_fixture",charges_enabled:true});
    if(path==="/v1/checkout/sessions" && options?.method==="POST"){
      keys.push((options.headers as Record<string,string>)["Idempotency-Key"]);
      if(!session){
        // The provider's first billing period begins when checkout is created.
        initial=Math.floor(Date.now()/1000);
        const d=options.body as URLSearchParams;
        session={object:"checkout.session",id:sessionId,livemode:live,mode:"subscription",
          client_reference_id:d.get("client_reference_id"),customer_email:d.get("customer_email"),
          metadata:{binding:d.get("metadata[binding]")},url:"https://checkout.stripe.com/c/pay/fixture",
          status:"open",subscription:null,customer:"cus_fixture"};
        sub={object:"subscription",id:"sub_fixture",livemode:live,customer:"cus_fixture",
          metadata:{binding:d.get("metadata[binding]"),offer:d.get("client_reference_id")},
          items:{has_more:false,data:[{quantity:1,price:{id:"price_fixture",unit_amount:4900,currency:"aud",
            recurring:{interval:"month",interval_count:1}}}]},cancel_at_period_end:false,status:"active"};
      }
      if(lostCreate){lostCreate=false;throw Error("Acknowledgement lost");}
      return response(session);
    }
    if(path==="/v1/checkout/sessions/"+sessionId)return response(session);
    if(path==="/v1/checkout/sessions/"+sessionId+"/expire"){
      session!.status="expired";return response(session);
    }
    if(path==="/v1/subscriptions/sub_fixture"){
      if(options?.method==="POST"){
        sub!.cancel_at_period_end=true;
        if(lostCancel){lostCancel=false;throw Error("Cancellation acknowledgement lost");}
      }
      return response(sub);
    }
    if(path==="/v1/invoices"){
      const invoice=(i:number)=>{
        const suffix=i?"renewal":"initial",start=initial+i*month;
        const paid=!i||!failed;
        return {object:"invoice",id:"in_"+suffix,subscription:"sub_fixture",customer:"cus_fixture",livemode:live,
          currency:"aud",total:4900,status:paid?"paid":"open",paid,attempted:true,amount_paid:paid?4900:0,
          charge:paid?"ch_"+suffix:null,payment_intent:paid?"pi_"+suffix:null,
          lines:{has_more:false,data:[{type:"subscription",proration:false,price:{id:"price_fixture"},amount:4900,
            period:{start,end:start+month}}]}};
      };
      return response({object:"list",has_more:false,data:renewal?[invoice(1),invoice(0)]:[invoice(0)]});
    }
    if(path.startsWith("/v1/charges/")){
      const suffix=path.split("_").at(-1)!;
      return response({object:"charge",id:"ch_"+suffix,invoice:"in_"+suffix,customer:"cus_fixture",
        livemode:live,currency:"aud",amount:4900,amount_captured:4900,captured:true,paid:true,
        created:initial+(suffix==="renewal" && !prepaid?month:0)+chargeOffset,amount_refunded:suffix==="initial"?refund:0,
        balance_transaction:"txn_"+suffix,payment_intent:"pi_"+suffix,disputed});
    }
    if(path.startsWith("/v1/balance_transactions/")){
      const suffix=path.split("_").at(-1)!;
      if(balanceGate){
        const gate=balanceGate;balanceGate=undefined;gate.started();await gate.wait;
      }
      return response({object:"balance_transaction",id:"txn_"+suffix,source:"ch_"+suffix,amount:4900,currency:"aud",status:"available"});
    }
    throw Error("Unexpected provider request "+path);
  }));
  return {keys,get initial(){return initial;},month,complete:()=>{session!.status="complete";session!.subscription="sub_fixture";session!.customer_details={email:session!.customer_email};},
    renewal:()=>{renewal=true;},prepay:()=>{prepaid=true;},retry:()=>{failed=false;},refund:()=>{refund=4900;},wrong:()=>{wrong=true;},
    refundAmount:(n:number)=>{refund=n;},chargeOffset:(n:number)=>{chargeOffset=n;},disputed:(v:boolean|undefined)=>{disputed=v;},
    holdNextBalance:()=>{
      let started!:()=>void,release!:()=>void;
      const reached=new Promise<void>(r=>{started=r;});
      const wait=new Promise<void>(r=>{release=r;});
      balanceGate={started,wait};return {reached,release};
    }};
}
async function listen(server:Server){
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  return "http://127.0.0.1:"+(server.address() as {port:number}).port;
}
async function close(server:Server){
  await new Promise<void>((resolve,reject)=>server.close(err=>err?reject(err):resolve()));
}

it("authorises, reconciles distinct periods, retries uncertain effects, cancels and corrects one refund",async()=>{
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_KEY","sk_live_fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_LIVE","1");
  const provider=stripeFixture();
  let now=provider.initial*1000;
  vi.spyOn(Date,"now").mockImplementation(()=>now);
  const dashboard=createDashboardServer(),buyerServer=createDeliveryServer("https://buyer.example.invalid");
  const dashboardUrl=await listen(dashboard),buyerUrl=await listen(buyerServer);
  try{
    const ownerPost=await fetch(dashboardUrl+"/api/subscriptions",{method:"POST",
      headers:{Origin:dashboardUrl,"Content-Type":"application/json"},
      body:JSON.stringify({businessId:"copy",buyer:"buyer@example.invalid",input:"a,b\n1,2",approved:true,
        independenceEvidence:"Verified independent fixture buyer"})});
    expect(ownerPost.status).toBe(200);
    const {created}=await ownerPost.json() as {created:{token:string}};
    const call=async(action:string,extra={})=>fetch(buyerUrl+"/subscription",{method:"POST",
      headers:{Origin:"https://buyer.example.invalid","Content-Type":"application/json"},
      body:JSON.stringify({token:created.token,action,...extra})});
    expect((await fetch(buyerUrl+"/subscription")).status).toBe(200);
    expect((await call("authorise",{approved:false})).status).toBe(409);
    expect((await call("authorise",{approved:true})).status).toBe(409);
    expect((await call("authorise",{approved:true})).status).toBe(200);
    expect(provider.keys).toHaveLength(2);
    expect(provider.keys[0]).toBe(provider.keys[1]);
    provider.complete();
    expect(await refreshSubscriptions()).toEqual({refreshed:1,failed:0});
    expect(readCustomerPaymentLedger().payments).toMatchObject([{reference:"in_initial",netCents:4900,state:"settled"}]);
    expect((await downloadSubscription(created.token,"in_initial")).filename).toBeTruthy();
    const retention=async()=>await (await fetch(dashboardUrl+"/api/subscriptions")).json() as {
      retention:{cohorts:{paidBuyers:number;eligibleBuyers:number;retainedBuyers:number;cancelledBuyers:number;
        settledPeriods:number;deliveredPeriods:number;netCents:number}[]}};
    expect((await retention()).retention.cohorts[0]).toMatchObject({
      paidBuyers:1,eligibleBuyers:0,retainedBuyers:0,settledPeriods:1,deliveredPeriods:1,netCents:4900});
    now+=provider.month*1000;
    provider.renewal();
    expect(await refreshSubscriptions()).toEqual({refreshed:1,failed:0});
    expect(readCustomerPaymentLedger().payments).toHaveLength(1);
    expect((await retention()).retention.cohorts[0]).toMatchObject({
      eligibleBuyers:1,retainedBuyers:0,settledPeriods:1,netCents:4900});
    await expect(downloadSubscription(created.token,"in_renewal")).rejects.toThrow();
    provider.retry();
    now+=61000;
    expect(await refreshSubscriptions()).toEqual({refreshed:1,failed:0});
    expect(readCustomerPaymentLedger().payments.map(p=>p.netCents)).toEqual([4900,4900]);
    expect((await retention()).retention.cohorts[0]).toMatchObject({
      paidBuyers:1,eligibleBuyers:1,retainedBuyers:1,settledPeriods:2,deliveredPeriods:1,netCents:9800});
    expect((await call("cancel",{approved:false})).status).toBe(409);
    expect((await call("cancel",{approved:true})).status).toBe(409);
    expect((await call("cancel",{approved:true})).status).toBe(200);
    expect((await retention()).retention.cohorts[0]).toMatchObject({
      eligibleBuyers:1,retainedBuyers:1,cancelledBuyers:1,activeBuyers:0,netCents:9800});
    provider.refundAmount(1000);now+=61000;
    expect(await refreshSubscriptions()).toEqual({refreshed:1,failed:0});
    expect((await retention()).retention.cohorts[0]).toMatchObject({
      eligibleBuyers:1,retainedBuyers:1,settledPeriods:2,netCents:8800});
    provider.refund();now+=61000;
    expect(await refreshSubscriptions()).toEqual({refreshed:1,failed:0});
    const payments=readCustomerPaymentLedger().payments;
    expect(payments.find(p=>p.reference==="in_initial")).toMatchObject({state:"refunded",netCents:0,refundedCents:4900});
    expect(payments.find(p=>p.reference==="in_renewal")).toMatchObject({state:"settled",netCents:4900});
    await expect(downloadSubscription(created.token,"in_initial")).rejects.toThrow();
    expect((await downloadSubscription(created.token,"in_renewal")).filename).toBeTruthy();
    expect((await retention()).retention.cohorts[0]).toMatchObject({
      eligibleBuyers:0,retainedBuyers:0,cancelledBuyers:0,settledPeriods:1,deliveredPeriods:1,netCents:4900});
    provider.wrong();
    await expect(downloadSubscription(created.token,"in_renewal")).rejects.toThrow();
    expect(readCustomerPaymentLedger().payments.every(p=>p.netCents===0)).toBe(true);
  }finally{await close(buyerServer);await close(dashboard);}
});

it.skipIf(!process.env.ARCHIPELAGO_SUBSCRIPTION_BROWSER)("shows subscription terms in the workspace and buyer surface in both themes",async()=>{
  const {chromium,webkit}=await import("playwright");
  let buyerUrl="";
  const dashboard=createDashboardServer(),buyerServer=createServer((req,res)=>{void subscriptionBuyer(req,res,buyerUrl);});
  const dashboardUrl=await listen(dashboard);buyerUrl=await listen(buyerServer);
  try{
    const offer=createSubscriptionOffer({businessId:"copy",buyer:"buyer@example.invalid",input:"a,b\n1,2",approved:true});
    for(const engine of [chromium,webkit]){
      const browser=await engine.launch();
      try{
        for(const theme of ["light","dark"]){
          const page=await browser.newPage({viewport:{width:theme==="light"?1280:390,height:850},reducedMotion:"reduce"});
          await page.addInitScript(t=>localStorage.setItem("archipelago.theme",t),theme);
          await page.goto(dashboardUrl+"/settings#commercial");
          const panel=page.getByText("Recurring subscriptions",{exact:true});
          await panel.waitFor();await panel.click();
          await page.getByText(/per month · Trim field edges/).waitFor();
          expect(await page.evaluate(()=>document.documentElement.dataset.theme)).toBe(theme);
          expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
          await page.emulateMedia({colorScheme:theme as "light"|"dark"});
          await page.goto(buyerUrl+"/subscription#"+offer.token);
          await page.getByText("AUD $49.00 every month",{exact:true}).waitFor();
          await page.getByLabel("I authorise the displayed monthly charges until I cancel.").check();
          expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
          await page.close();
        }
      }finally{await browser.close();}
    }
    // The buyer surface requires its configured HTTPS origin for mutations.
    // Its HTTP fixture serves the real page while a browser request supplies that origin.
    const html=await fetch(buyerUrl+"/subscription");
    expect(html.status).toBe(200);
    expect(inspectSubscription(offer.token).scope).toContain("One output per month");
  }finally{await close(buyerServer);await close(dashboard);}
},60000);

it("excludes test payments and expires an unfinished checkout",async()=>{
  const provider=stripeFixture();
  const offer=createSubscriptionOffer({businessId:"copy",buyer:"buyer@example.invalid",input:"a,b\n1,2",approved:true});
  expect(()=>createSubscriptionOffer({businessId:"copy",buyer:"buyer@example.invalid",input:"a,b\n1,2",approved:true})).toThrow();
  await expect(authoriseSubscription(offer.token,true)).rejects.toThrow();
  await authoriseSubscription(offer.token,true);
  provider.complete();
  await refreshSubscriptions();
  expect(inspectSubscription(offer.token).periods[0]).toMatchObject({state:"settled",eligible:false});
  expect(subscriptionReceipts()).toMatchObject([{mode:"test",state:"settled",netCents:0,simulatedNetCents:4900,eligible:false}]);
  expect(readCustomerPaymentLedger().payments).toHaveLength(0);
  await expect(downloadSubscription(offer.token,"in_initial")).rejects.toThrow();

  const another=createSubscriptionOffer({businessId:"copy",buyer:"other@example.invalid",input:"a,b\n1,2",approved:true});
  // A second fixture represents a separate hosted checkout.
  const second=stripeFixture("second");
  await expect(authoriseSubscription(another.token,true)).rejects.toThrow();
  await authoriseSubscription(another.token,true);
  await cancelSubscription(another.token,true);
  expect(inspectSubscription(another.token).status).toBe("cancelled");
  await expect(authoriseSubscription(another.token,true)).rejects.toThrow();
  expect(second.keys).toHaveLength(2);
});

it("keeps provider credentials unused while the fleet is paused",async()=>{
  const {pauseFleet}=await import("../state/fleet-state.js");
  const provider=stripeFixture();
  const offer=createSubscriptionOffer({businessId:"copy",buyer:"buyer@example.invalid",input:"a,b\n1,2",approved:true});
  pauseFleet(true);
  await expect(authoriseSubscription(offer.token,true)).rejects.toThrow();
  expect(await refreshSubscriptions()).toEqual({refreshed:0,failed:0});
  expect(provider.keys).toHaveLength(0);
});

async function authorisedLive(){
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_KEY","sk_live_fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_LIVE","1");
  const provider=stripeFixture();
  const offer=createSubscriptionOffer({businessId:"copy",buyer:"buyer@example.invalid",input:"a,b\n1,2",approved:true,
    independenceEvidence:"Verified independent fixture buyer"});
  await expect(authoriseSubscription(offer.token,true)).rejects.toThrow();
  await authoriseSubscription(offer.token,true);
  provider.complete();
  return {provider,offer};
}

it("does not count a prepaid future period until its start",async()=>{
  const {provider,offer}=await authorisedLive();
  let now=Date.now();
  vi.spyOn(Date,"now").mockImplementation(()=>now);
  provider.renewal();provider.retry();provider.prepay();
  await refreshSubscription(offer.token);
  const {subscriptionRetention}=await import("../commerce/subscriptions.js");
  expect(readCustomerPaymentLedger().payments.map(p=>p.reference)).toEqual(["in_initial"]);
  expect(subscriptionRetention().cohorts[0]).toMatchObject({
    settledPeriods:1,eligibleBuyers:0,retainedBuyers:0,netCents:4900});
  await expect(downloadSubscription(offer.token,"in_renewal")).rejects.toThrow();
  now+=provider.month*1000;
  expect(readCustomerPaymentLedger().payments.map(p=>p.reference).sort()).toEqual(["in_initial","in_renewal"]);
  expect(subscriptionRetention().cohorts[0]).toMatchObject({
    settledPeriods:2,eligibleBuyers:1,retainedBuyers:1,netCents:9800});
});

it("rejects future charge timestamps and missing dispute evidence before releasing output",async()=>{
  const {provider,offer}=await authorisedLive();
  provider.chargeOffset(3600);
  await expect(downloadSubscription(offer.token,"in_initial")).rejects.toThrow("Charge mismatch.");
  expect(subscriptionReceipts().every(r=>r.netCents===0 && !r.eligible)).toBe(true);
  provider.chargeOffset(0);
  provider.disputed(undefined);
  await expect(downloadSubscription(offer.token,"in_initial")).rejects.toThrow("Charge mismatch.");
  expect(subscriptionReceipts().every(r=>r.netCents===0 && !r.eligible)).toBe(true);
  provider.disputed(false);
  expect((await downloadSubscription(offer.token,"in_initial")).filename).toBeTruthy();
});

it("does not release against stale settled evidence when a concurrent check observes a refund",async()=>{
  const {provider,offer}=await authorisedLive();
  await refreshSubscription(offer.token);
  provider.refund();
  const gate=provider.holdNextBalance();
  const download=downloadSubscription(offer.token,"in_initial");
  await gate.reached;
  // A second provider response was captured before the refund became visible.
  provider.refundAmount(0);
  try{await refreshSubscription(offer.token);}finally{gate.release();}
  await expect(download).rejects.toThrow();
  expect(subscriptionReceipts().every(r=>!r.eligible && r.netCents===0)).toBe(true);
});
