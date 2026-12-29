import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {withFinance} from "../manual-finance.js";
import {withSales} from "../sales-store.js";
import {demandStore} from "../sales-demand.js";
import {selectServices,catalogueRevision} from "../commerce/service-mandate.js";
import {serviceQuoteSchema,serviceQuote} from "../commerce/service-quotes.js";
import {recordProposalCapacity,initializeProposal,latestProposal,reviseServiceProposal} from "../commerce/service-proposals.js";
import {issueServiceOrder,serviceOrders,confirmMilestonePayment,reverseMilestonePayment,
  buyerMilestoneStatus,acceptMilestoneDelivery,downloadServiceOrder,resolveMilestoneCorrection} from "../commerce/service-orders.js";
import {readCustomerPaymentLedger} from "../commerce/customer-payment-ledger.js";
import {startCustomerCheckout,reconcileCustomerCheckout} from "../commerce/customer-checkout.js";
import {createDashboardServer} from "../dashboard/server.js";
import {createDeliveryServer} from "../dashboard/service-delivery.js";
import * as mandate from "../commerce/commercial-mandate.js";

vi.mock("../dashboard/dashboard-runtime.js",()=>({startDashboardRuntime:()=>{}}));
let home:string;
beforeEach(()=>{
  home=mkdtempSync(join(tmpdir(),"milestone-test-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_DELIVERY_ORIGIN","https://buyer.example.invalid");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_KEY","sk_live_fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_LIVE","1");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_ACCOUNT","acct_fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_ABN","51824753556");
  vi.spyOn(mandate,"commercialEnabled").mockReturnValue(true);
  const startedAt=Date.now()-1000;
  vi.spyOn(mandate,"commercialMandate").mockReturnValue({launch:startedAt,enabled:1,revision:1,binding:"fixture",
    lastCheck:null,report:null,term_run_id:"00000000-0000-4000-8000-000000000021",term_version:1,
    term_started_at:startedAt,expires_at:startedAt+30*86400000});
  selectServices(["csv-cleanup"],0,catalogueRevision,true);
  withFinance(f=>{
    f.saveBank({name:"Fixture",bsb:"032001",accountNumber:"123456"});
    f.saveBusinessIdentity({name:"Fixture",abn:"51824753556",contact:"seller@example.invalid",gst:"not-registered",approved:true});
  });
  recordProposalCapacity({serviceId:"csv-cleanup",minutes:20,hourlyCents:6000,otherCents:200,
    availableMinutes:40,turnaroundHours:48,validUntil:Date.now()+86400000,evidence:"Fixture capacity",approved:true});
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();vi.unstubAllGlobals();rmSync(home,{recursive:true,force:true});});
const stages=[
  {label:"First export",amountCents:1000,input:"city,total\nPerth,10"},
  {label:"Second export",amountCents:1800,input:"city,total\nSydney,20"},
  {label:"Final export",amountCents:2100,input:"city,total\nHobart,30"},
];
function order(){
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
  const revision={messageId:"draft",priceCents:4900,turnaroundHours:48,approved:true};
  expect(reviseServiceProposal({...revision,milestones:[...stages.slice(0,2)]})).toMatchObject({blocked:true});
  const revised=reviseServiceProposal({...revision,milestones:stages});
  if(revised.blocked)throw Error(revised.reason);
  const p=withSales(db=>latestProposal(db,"draft")!);
  withSales(db=>{
    db.prepare("UPDATE sales_messages SET state='sent',sentAt=? WHERE id='draft'").run(Date.now()-3000);
    db.prepare("INSERT INTO sales_replies VALUES ('reply','buyer','buyer@example.invalid',?,?)").run(p.acceptance,Date.now()-1000);
  });
  const req={leadId:"buyer",replyId:"reply",experimentId:2,serviceId:"csv-cleanup",input:stages[0].input,approved:true,inputApproved:true};
  expect(()=>issueServiceOrder({...req,input:"city,total\nOther,1"})).toThrow();
  const ticket=issueServiceOrder(req);
  expect(issueServiceOrder(req)).toEqual(ticket);
  return ticket;
}
const date=()=>new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(Date.now());
function bank(reference:string,amountAud:string,statementId:string){
  return confirmMilestonePayment({reference,amountAud,statementId,date:date(),approved:true});
}
it("releases only settled stages in order and corrects receipts without counting the order twice",async()=>{
  const ticket=order(), s=serviceOrders()[0].milestones!;
  expect(s.map(x=>x.amountCents)).toEqual([1000,1800,2100]);
  expect(()=>downloadServiceOrder(ticket.token)).toThrow();
  expect(()=>bank(s[0].reference,"9.99","stmt-partial")).toThrow();
  const dashboard=createDashboardServer();
  await new Promise<void>(resolve=>dashboard.listen(0,"127.0.0.1",resolve));
  const local="http://127.0.0.1:"+(dashboard.address() as {port:number}).port;
  const action=async(body:object)=>fetch(local+"/api/commercial-operation/services",{method:"POST",
    headers:{Origin:local,"Content-Type":"application/json"},body:JSON.stringify(body)});
  try{
    const confirm={action:"confirm-milestone",reference:s[0].reference,amountAud:"10.00",statementId:"stmt-first",date:date(),approved:true};
    expect((await action({...confirm,approved:false})).status).toBe(409);
    expect((await action(confirm)).status).toBe(200);
    expect((await action(confirm)).status).toBe(200);
    const invoice=await (await action({action:"invoice",reference:s[0].reference})).json() as {invoice:string};
    expect(invoice.invoice).toContain("Stage 1");
  }finally{await new Promise<void>(resolve=>dashboard.close(()=>resolve()));}
  expect(buyerMilestoneStatus(ticket.token)).toMatchObject({totalCents:4900,outstandingCents:3900});
  expect(()=>downloadServiceOrder(ticket.token,1)).toThrow();
  const server=createDeliveryServer("https://buyer.example.invalid");
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const addr=server.address() as {port:number};
  const post=(path:string,data:object)=>fetch("http://127.0.0.1:"+addr.port+path,{method:"POST",
    headers:{Origin:"https://buyer.example.invalid","Content-Type":"application/json"},body:JSON.stringify({token:ticket.token,...data})});
  try{
    expect((await post("/order/status",{})).status).toBe(200);
    const portal=await (await post("/order/status",{})).json();
    expect(portal.hasMilestones).toBe(true);
    expect((await post("/order-status",{})).status).toBe(200);
    expect((await post("/download",{ordinal:0})).status).toBe(200);
    expect((await post("/correction",{ordinal:0,evidence:"Please check the first export"})).status).toBe(200);
    expect(buyerMilestoneStatus(ticket.token).stages[0].correctionPending).toBe(true);
    resolveMilestoneCorrection(s[0].reference,"Buyer confirmed original export after review",true);
    expect(buyerMilestoneStatus(ticket.token).stages[0].correctionPending).toBe(false);
    // A later exact payment arrives before the middle stage.
    bank(s[2].reference,"21.00","stmt-final");
    expect((await post("/download",{ordinal:2})).status).toBe(404);
    bank(s[1].reference,"18.00","stmt-middle");
    expect((await post("/download",{ordinal:1})).status).toBe(200);
    expect((await post("/download",{ordinal:2})).status).toBe(200);
    expect(()=>acceptMilestoneDelivery(ticket.reference,"reply",true)).toThrow(/separate evidence/);
    acceptMilestoneDelivery(ticket.reference,"Buyer confirmed",true);
    acceptMilestoneDelivery(ticket.reference,"Buyer confirmed",true);
    expect(serviceOrders()[0].accepted).toBe(true);
    reverseMilestonePayment(s[1].reference,"Bank refund",true);
    expect(serviceOrders()[0].accepted).toBe(false);
    expect((await post("/download",{ordinal:2})).status).toBe(404);
    const ledger=readCustomerPaymentLedger().payments;
    expect(ledger).toHaveLength(3);
    expect(ledger.reduce((n,p)=>n+p.netCents,0)).toBe(3100);
    expect(ledger.find(p=>p.reference===s[1].reference)?.state).toBe("reversed");
    expect(buyerMilestoneStatus(ticket.token).outstandingCents).toBe(1800);
    expect((await post("/order-status",{token:"invalid"})).status).toBe(404);
  }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});

it("requires authenticated live provider evidence for the exact stage and excludes refunded amounts",async()=>{
  const ticket=order(), stages=serviceOrders()[0].milestones!;
  let session:Record<string,any>={},refund=0,wrongAmount=false;
  vi.stubGlobal("fetch",vi.fn(async(url:string,options?:RequestInit)=>{
    const path=new URL(url).pathname;
    const response=(v:unknown)=>new Response(JSON.stringify(v),{status:200});
    if(path==="/v1/account")return response({object:"account",id:"acct_fixture",charges_enabled:true});
    if(path==="/v1/checkout/sessions" && options?.method==="POST"){
      const body=options.body as URLSearchParams;
      session={object:"checkout.session",id:"cs_live_fixture",livemode:true,mode:"payment",
        client_reference_id:body.get("client_reference_id"),customer_email:body.get("customer_email"),
        amount_total:Number(body.get("line_items[0][price_data][unit_amount]")),currency:"aud",
        metadata:{reference:body.get("metadata[reference]"),binding:body.get("metadata[binding]")},
        url:"https://checkout.stripe.com/c/pay/fixture",status:"open",payment_status:"unpaid",payment_intent:null};
      return response(session);
    }
    if(path.startsWith("/v1/checkout/sessions/"))return response({...session,status:"complete",payment_status:"paid",payment_intent:"pi_fixture"});
    if(path==="/v1/payment_intents/pi_fixture")return response({object:"payment_intent",id:"pi_fixture",livemode:true,
      amount:session.amount_total,amount_received:session.amount_total,currency:"aud",metadata:session.metadata,status:"succeeded",latest_charge:"ch_fixture"});
    if(path==="/v1/charges/ch_fixture")return response({object:"charge",id:"ch_fixture",payment_intent:"pi_fixture",livemode:true,
      amount:wrongAmount?999:session.amount_total,amount_captured:session.amount_total,currency:"aud",
      created:Math.floor(Date.now()/1000),disputed:false,refunded:refund===session.amount_total,amount_refunded:refund,
      captured:true,paid:true,status:"succeeded",balance_transaction:"txn_fixture"});
    if(path==="/v1/balance_transactions/txn_fixture")return response({object:"balance_transaction",id:"txn_fixture",
      source:"ch_fixture",amount:session.amount_total,currency:"aud",status:"available",fee:100});
    throw Error("Unexpected provider call "+path);
  }));
  await expect(startCustomerCheckout({reference:ticket.reference,provider:"stripe",approved:true})).rejects.toThrow();
  await startCustomerCheckout({reference:stages[1].reference,provider:"stripe",approved:true});
  wrongAmount=true;
  await expect(reconcileCustomerCheckout(stages[1].reference)).rejects.toThrow();
  expect(serviceOrders()[0].milestones![1].paid).toBe(false);
  wrongAmount=false;
  await reconcileCustomerCheckout(stages[1].reference);
  expect(serviceOrders()[0].milestones![1]).toMatchObject({paid:true,eligible:false});
  expect(()=>downloadServiceOrder(ticket.token,1)).toThrow();
  bank(stages[0].reference,"10.00","stmt-first");
  downloadServiceOrder(ticket.token,0).complete();
  downloadServiceOrder(ticket.token,1).complete();
  refund=500;
  await reconcileCustomerCheckout(stages[1].reference);
  expect(serviceOrders()[0].milestones![1]).toMatchObject({paid:false,reversed:true});
  const payments=readCustomerPaymentLedger().payments;
  expect(payments).toHaveLength(2);
  expect(payments.reduce((n,p)=>n+p.netCents,0)).toBe(2300);
  expect(buyerMilestoneStatus(ticket.token).outstandingCents).toBe(2600);
});

it("rechecks the finance lock at milestone transmission and rejects quote evidence as delivery acceptance",()=>{
  const ticket=order(), stages=serviceOrders()[0].milestones!;
  bank(stages[0].reference,"10.00","stmt-first");
  const transfer=downloadServiceOrder(ticket.token,0);
  reverseMilestonePayment(stages[0].reference,"Fixture reversal",true);
  expect(()=>transfer.complete()).toThrow(/active milestone payment/i);
  expect(serviceOrders()[0].milestones![0].released).toBe(false);
});

it("does not release a paid milestone from an old or missing run binding under a new run",()=>{
  const ticket=order(),stage=serviceOrders()[0].milestones![0];
  bank(stage.reference,"10.00","stmt-run-boundary");
  vi.mocked(mandate.commercialEnabled).mockReturnValue(false);
  expect(()=>downloadServiceOrder(ticket.token,0)).toThrow();
  vi.mocked(mandate.commercialEnabled).mockReturnValue(true);
  const startedAt=Date.now()-1000;
  vi.spyOn(mandate,"commercialMandate").mockReturnValue({launch:startedAt,enabled:1,revision:2,binding:"new-run",
    lastCheck:null,report:null,term_run_id:"00000000-0000-4000-8000-000000000022",term_version:1,
    term_started_at:startedAt,expires_at:startedAt+30*86400000});
  expect(()=>downloadServiceOrder(ticket.token,0)).toThrow();
  withSales(db=>db.prepare(`UPDATE service_orders SET commercialRunId=NULL,commercialTermVersion=NULL,
    commercialTermStartedAt=NULL,commercialTermExpiresAt=NULL WHERE reference=?`).run(ticket.reference));
  expect(()=>downloadServiceOrder(ticket.token,0)).toThrow();
  expect(serviceOrders()[0].milestones![0].released).toBe(false);
});

it("continues only paid transmitted milestones from the original run after expiry",()=>{
  const startedAt=Date.now()-1000,expiresAt=startedAt+30*86400000;
  vi.mocked(mandate.commercialMandate).mockReturnValue({launch:startedAt,enabled:1,revision:1,binding:"fixture",
    lastCheck:null,report:null,term_run_id:"00000000-0000-4000-8000-000000000041",term_version:1,
    term_started_at:startedAt,expires_at:expiresAt});
  const clock=vi.spyOn(Date,"now").mockReturnValue(startedAt+1000);
  const ticket=order(),stages=serviceOrders()[0].milestones!;
  bank(stages[0].reference,"10.00","stmt-transmitted-stage");
  const sent=downloadServiceOrder(ticket.token,0);
  sent.complete();
  bank(stages[1].reference,"18.00","stmt-unreleased-stage");
  clock.mockReturnValue(expiresAt+1);
  vi.mocked(mandate.commercialEnabled).mockReturnValue(false);
  const retry=downloadServiceOrder(ticket.token,0);
  expect(retry.file.filename).toBe(stages[0].filename);
  retry.complete();
  expect(serviceOrders()[0].milestones![0].released).toBe(true);
  expect(()=>downloadServiceOrder(ticket.token,1)).toThrow();
  expect(serviceOrders()[0].milestones![1].released).toBe(false);
});

it("bounds milestone acknowledgement to the original customer delivery window",()=>{
  const startedAt=Date.now()-1000,expiresAt=startedAt+30*86400000;
  vi.mocked(mandate.commercialMandate).mockReturnValue({launch:startedAt,enabled:1,revision:1,binding:"fixture",
    lastCheck:null,report:null,term_run_id:"00000000-0000-4000-8000-000000000042",term_version:1,
    term_started_at:startedAt,expires_at:expiresAt});
  const clock=vi.spyOn(Date,"now").mockReturnValue(startedAt+1000);
  const ticket=order(),stages=serviceOrders()[0].milestones!;
  for(const [ordinal,stage] of stages.entries()){
    bank(stage.reference,(stage.amountCents/100).toFixed(2),"stmt-ack-window-"+ordinal);
    downloadServiceOrder(ticket.token,ordinal).complete();
  }
  clock.mockReturnValue(startedAt+90*86400000+1000);
  expect(()=>acceptMilestoneDelivery(ticket.reference,"Buyer accepted all delivered stages",true)).toThrow();
});

it("rejects milestone acknowledgement when any transmitted stage predates its order",()=>{
  const ticket=order(),stages=serviceOrders()[0].milestones!;
  for(const [ordinal,stage] of stages.entries()){
    bank(stage.reference,(stage.amountCents/100).toFixed(2),"stmt-stage-time-"+ordinal);
    downloadServiceOrder(ticket.token,ordinal).complete();
  }
  const issuedAt=serviceOrders()[0].issuedAt;
  withSales(db=>db.prepare("UPDATE service_milestones SET transmittedAt=? WHERE reference=?")
    .run(issuedAt-1,stages[0].reference));
  expect(()=>acceptMilestoneDelivery(ticket.reference,"Buyer accepted all delivered stages",true)).toThrow();
});
