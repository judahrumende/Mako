import {expect,it,vi} from "vitest";
import {createBusinessSalesFixture} from "./fixtures/business-sales-fixture.js";
import {recordSalesReply} from "../sales.js";
import {createHash,randomUUID} from "node:crypto";
import {commercialTick as realCommercialTick} from "../dashboard/commercial-operation.js";
import {salesTick as realSalesTick} from "../dashboard/sales-service.js";
import {catalogueRevision,serviceMandate} from "../commerce/service-mandate.js";
import {communicationEffects} from "../commerce/communication-effects.js";
import {readFinanceOverview} from "../manual-finance.js";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {createDeliveryServer} from "../dashboard/service-delivery.js";
import {work} from "../agent/worker.js";
import {stateFile,agentDirectory} from "../local-config.js";
import {managerDeliveryLearningContext} from "../commerce/commercial-delivery-learning.js";
import Database from "better-sqlite3";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

it("funds eligible commercial roles from actual accepted orders and paid product pilots",async()=>{
  vi.stubEnv("ARCHIPELAGO_DELIVERY_ORIGIN","https://buyer.example.invalid");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_KEY","sk_live_fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_LIVE","1");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_ACCOUNT","acct_fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_ABN","51824753556");
  const fixture=await createBusinessSalesFixture({commercial:true});
  const buyerServer=createDeliveryServer("https://buyer.example.invalid");
  await new Promise<void>(r=>buyerServer.listen(0,"127.0.0.1",r));
  const address=buyerServer.address();
  if(!address || typeof address==="string")throw Error("No buyer listener.");
  const buyerOrigin="http://127.0.0.1:"+address.port;
  const {origin,actualFetch,post,payment,growth}=fixture;
  const realNow=Date.now.bind(Date);
  let clockOffset=0;
  const clock=vi.spyOn(Date,"now").mockImplementation(()=>realNow()+clockOffset);
  const clockEnv=()=>clockOffset?{FIXTURE_NOW:String(Date.now())}:{};
  let restartMode=false;
  // Use cold processes for dispatch, startup and replay-sensitive mutations.
  // Keep routine setup on the observation server to avoid repeatedly running
  // startup review between writes that do not exercise restart recovery.
  const restartRequest=async(kind:"owner"|"buyer"|"tick"|"plan"|"inbox",path:string,body:unknown)=>{
      const {stdout}=await promisify(execFile)(process.execPath,["--import","tsx",
        "src/__tests__/fixtures/commercial-process-mutation.ts",JSON.stringify({kind,path,body})],{
        env:{...process.env,...clockEnv(),FIXTURE_BRIDGE:fixture.bridgeOrigin,ARCHIPELAGO_OPENAI_KEY:undefined,
          ARCHIPELAGO_BUSINESS_MCP_KEY:undefined},timeout:60000,maxBuffer:4*1024*1024});
      const line=stdout.split("\n").find(x=>x.startsWith("MUTATION "));
      if(!line)throw Error("No process mutation response.");
      const result=JSON.parse(line.slice(9)) as {status:number;headers:Record<string,string>;body:string};
      return new Response(result.body,{status:result.status,headers:result.headers});
  };
  const commercialTick=async()=>restartMode
    ? (await restartRequest("tick","/tick",{name:"commercial"})).json() : realCommercialTick();
  const salesTick=async()=>restartMode
    ? (await restartRequest("tick","/tick",{name:"sales"})).json() : realSalesTick();
  const api=async(path:string,body:object)=>{
    const action = "action" in body ? body.action : undefined;
    const restart = restartMode && (
      (path === "/api/commercial-operation" && (action === "start" || action === "stop")) ||
      (path === "/api/commercial-operation/services" &&
        (action === "issue" || action === "checkout" || action === "reconcile-checkout" || action === "resume-service"))
    );
    const r=restart?await restartRequest("owner",path,body):
      await actualFetch(origin+path,{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(body)});
    const v=await r.json().catch(()=>null);
    expect(r.status,JSON.stringify(v)).toBeGreaterThanOrEqual(200);
    expect(r.status,JSON.stringify(v)).toBeLessThan(300);
    return v;
  };
  const sales=async(body:object)=>{
    const r=await post(body);const v=await r.json();
    expect(r.status,JSON.stringify(v)).toBe(200);return v;
  };
  const pay=async(body:object)=>{
    const r=await payment(body);const v=await r.json();
    expect(r.status,JSON.stringify(v)).toBe(200);return v;
  };
  const grow=async(body:object)=>{
    const r=await growth(body);const v=await r.json();
    expect(r.status,JSON.stringify(v)).toBe(200);return v;
  };
  try{
    await api("/api/openai",{key:"fixture"});
    await api("/api/agents",{id:"chief-of-staff",name:"Chief",instructions:"Review sales",provider:"openai"});
    await api("/api/payments",{action:"budget",seedCents:1000000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200,confirmed:true});
    await sales({action:"connect-business",key:fixture.key});
    await sales({action:"configure-business",market:"Australia",allowance:"5.00",enabled:true,approved:true});
    await sales({action:"provision-business-inbox",approved:true});
    await grow({action:"reconcile",evidence:"Fixture opening capital verified",cashExpensesCents:0,laborCents:0,holdsCents:0,otherCommitmentsCents:0,usdRateCents:160,approved:true});
    await sales({action:"restart-demand-test",hypothesis:"Australian supplier audits",market:"Australia",
      channel:"introductions",timeLimitMinutes:360,lossLimitAud:"10.00",usdRateCents:160,fxEvidence:"Fixture rate",approved:true});
    const invoices=[];
    for(let i=0;i<4;i++){
      const email="buyer"+i+"@example.invalid";
      const {lead}=await sales({action:"add-lead",organization:"Buyer "+i,sourceUrl:"https://buyer"+i+".example.invalid/",
        evidence:"Buyer requested an audit"});
      await sales({action:"qualify",id:lead.id,email,consent:"Buyer requested the fixed audit",approved:true});
      await sales({action:"record-demand-evidence",kind:"conversation",leadId:lead.id,
        evidence:"Buyer requested the fixed audit and has approved the scope",approved:true});
      const draft=await sales({action:"draft",id:lead.id});
      await sales({action:"send",id:draft.id,approved:true,qualifiedQuote:true});
      const replyId="accept-"+i;
      expect(recordSalesReply(lead.id,{id:replyId,from:email,text:"We accept the AUD 299 audit and scope.",receivedAt:Date.now()})).toBe(true);
      const invoice=await sales({action:"invoice",id:lead.id,replyId,approved:true,approvedFiles:true,
        before:"sku,unit_price\nABC,10.00",after:"sku,unit_price\nABC,12.50"});
      const state=await (await actualFetch(origin+"/api/sales")).json();
      const invoiceDraft=state.leads.find((l:{id:string})=>l.id===lead.id).messages.at(-1);
      await sales({action:"send",id:invoiceDraft.id,approved:true});
      await pay({action:"confirm",id:invoice.id,statementId:"bank-"+i,amount:"299.00",
        date:new Date().toISOString().slice(0,10),confirmed:true});
      invoices.push(invoice);
      if(i===3)break;
      const delivery=await sales({action:"draft-delivery",id:lead.id,orderId:invoice.id});
      await sales({action:"send",id:delivery.id,approved:true});
      await grow({action:"accept",id:invoice.id,customerId:"buyer-"+i,evidence:"Buyer accepted the delivered comparison",
        deliveryCostCents:0,legacyGstCents:0,taxEvidence:"Fixture seller is not GST registered",approved:true});
    }
    await grow({action:"reconcile",evidence:"Fixture bank and costs reconciled",cashExpensesCents:0,laborCents:0,
      holdsCents:0,otherCommitmentsCents:0,usdRateCents:160,approved:true});
    const products=[];
    for(let i=0;i<2;i++){
      const pilot=await grow({action:"issue",id:"product-"+i,customerId:"product-buyer-"+i,buyerEmail:"product"+i+"@example.invalid",
        kind:"product",customerEvidence:"Buyer approved the original synthetic kit",ownerConfirmed:true,rightsConfirmed:true,
        refundableTermsAgreed:true,approved:true});
      await grow({action:"settle",id:pilot.id,statementId:"product-bank-"+i,amountAud:"39.00",
        date:new Date().toISOString().slice(0,10),approved:true});
      products.push(pilot);
    }
    const result=await grow({action:"reconcile",evidence:"Fixture bank and costs reconciled after preorders",
      cashExpensesCents:0,laborCents:0,holdsCents:0,otherCommitmentsCents:0,usdRateCents:160,approved:true});
    expect(result.methods.find((m:{method:number})=>m.method===5).blocker).toBeNull();
    expect(products[0].reference).toBeTruthy();
    const propose=async(method:number,reference:string,name:string)=>{
      const proposal={name,instructions:"Manage the approved scope.",business:{
        availableBudget:100,maxLoss:200,candidates:[{method,plan:1,evidence:"funded",evidenceRef:reference,
          assessedOn:new Date().toISOString().slice(0,10),expectedReceipts:1000,downsideReceipts:0,
          maxSpend:100,workerCap:100,daysToCash:14,costs:{workerOpenRouter:100,managementOpenRouter:0,
            acquisition:0,tools:0,fees:0,refunds:0,laborAndSupport:0,other:0}}]}};
      fixture.proposalOutput="\u0060\u0060\u0060worker-proposal\n"+JSON.stringify(proposal)+"\n\u0060\u0060\u0060";
      const run=await api("/api/agents/chief-of-staff/run",{requestId:randomUUID(),prompt:"Review the funded business and propose one Worker."});
      expect(run.state).toBe("succeeded");
      await grow({action:"reconcile",evidence:"Fixture model charges reconciled",cashExpensesCents:0,laborCents:0,
        holdsCents:0,otherCommitmentsCents:0,usdRateCents:160,approved:true});
      const response=await actualFetch(origin+"/api/playbook-proposals/"+run.id);
      const review=await response.json();
      expect(response.status,JSON.stringify(review)).toBe(200);
      expect(review.kind).toBe("business");
      expect(review.recommended,JSON.stringify(review)).toEqual({method,plan:1});
      await api("/api/agents",{id:name,name:proposal.name,instructions:proposal.instructions,provider:"openai",
        proposalApproval:{jobId:run.id,fingerprint:review.fingerprint,method,plan:1,lessonIds:[]}});
    };
    const growthState=await (await growth()).json();
    const order=growthState.orders.find((o:{id:string})=>o.id===invoices[3].id);
    await propose(9,order.invoiceId,"audit-manager");
    await propose(5,products[0].reference,"product-manager");
    await sales({action:"configure-business",market:"Australia",allowance:"50.00",enabled:true,approved:true});
    const confirmReadiness=async()=>{
      let state=await (await actualFetch(origin+"/api/commercial-operation")).json();
      for(const item of state.readiness.items){
        if(item.status==="verified")continue;
        state=await api("/api/commercial-operation",{action:"readiness-confirm",id:item.id,
          source:"Isolated fixture review of "+item.id,confirmed:true,confirmation:item.confirmation});
      }
      expect(state.readiness.ready).toBe(true);
    };
    await confirmReadiness();
    const status=await (await actualFetch(origin+"/api/commercial-operation")).json();
    expect(status.blockers).toEqual([]);
    expect(status.channels,JSON.stringify(status.channels)).toEqual([]);
    expect(status.running).toBe(false);
    restartMode=true;
    await api("/api/commercial-operation",{action:"start",revision:status.revision,confirmation:status.confirmation,confirmed:true});
    const sentBeforeTick=fixture.sends;
    await commercialTick();
    expect(fixture.sends).toBe(sentBeforeTick);
    const running=await (await actualFetch(origin+"/api/commercial-operation")).json();
    expect(running.running).toBe(true);
    expect(running.commercialClock.launch).toEqual(expect.any(Number));
    expect(running.commercialClock.milestones[0].deadline).toBe(running.commercialClock.launch+7*86400000);
    expect(running.teams.map((t:{managerId:string})=>t.managerId).sort()).toEqual(["audit-manager","product-manager"]);
    expect(fixture.providerCalls).toBeGreaterThanOrEqual(2);
    const services=await api("/api/commercial-operation/services",{action:"select",ids:["csv-cleanup"],
      version:serviceMandate().version,catalogue:catalogueRevision,confirmed:true});
    expect(services.ids).toContain("csv-cleanup");
    await sales({action:"close-demand-test",evidence:"Audit pilot complete; validate approved digital services separately",approved:true});
    await sales({action:"restart-demand-test",hypothesis:"Validate named CSV service businesses",market:"Australia",
      channel:"inbound",serviceOnly:true,lossLimitAud:"100.00",usdRateCents:160,fxEvidence:"Fixture rate",approved:true});
    const finderState=await (await actualFetch(origin+"/api/commercial-operation/finders")).json();
    const finders=finderState.items;
    expect(finders).toHaveLength(2);
    const permissions:{businessId:string;buyerId:string;offerId:string;recipient:string;evidence:string;expiresAt:number;confirmed:boolean}[]=[];
    const recipientByOrg=[new Map([
      ["org:scoped-a.example.invalid","scoped-a-owner@example.invalid"],
      ["org:scoped-a-finance.example.invalid","scoped-a-finance@example.invalid"],
      ["org:scoped-b.example.invalid","scoped-b-owner@example.invalid"],
      ["org:scoped-c.example.invalid","scoped-c-owner@example.invalid"]
    ]),new Map([
      ["org:scoped1.example.invalid","scoped1@example.invalid"],
      ["org:scoped1-cancel.example.invalid","scoped1-cancel@example.invalid"]
    ])];
    const copies:{id:string;brand:string}[]=[];
    let scopedExperiment:number|undefined;
    for(const [i,f] of finders.entries()){
      const brand=i?"South Data":"North Data";
      const copy=await (await restartRequest("plan","/plan",{action:"save",template:"csv-cleanup",brand})).json();
      copies.push({id:copy.id,brand});
      await restartRequest("inbox","/inbox",{id:copy.id,account:fixture.email,approved:true});
      // A named incoming enquiry establishes each copy's actual service trial.
      const seedEmail="seed"+i+"@example.invalid";
      fixture.receive({id:"seed-"+i,threadId:"seed-thread-"+i,from:seedEmail,
        subject:"["+brand+"] CSV cleanup",text:"Please quote CSV cleanup for our file.",receivedAt:Date.now()});
      await sales({action:"check-replies"});
      const seedState=await (await actualFetch(origin+"/api/sales")).json();
      const lead=seedState.leads.find((l:{sourceUrl:string})=>l.sourceUrl==="mailto:"+seedEmail);
      expect(lead,JSON.stringify(seedState.leads)).toBeTruthy();
      await sales({action:"qualify",id:lead.id,email:seedEmail,consent:"Buyer requested this quote",approved:true});
    }
    await commercialTick();
    for(const [i,f] of finders.entries()){
      const copy=await (await restartRequest("plan","/plan",{action:"read",id:copies[i].id})).json();
      expect(copy.trial,JSON.stringify(copy)).toBeTruthy();
      if(i===0)scopedExperiment=copy.trial;
      await api("/api/commercial-operation",{action:"finder-source-bind",businessId:f.businessId,trialId:copy.trial,confirmed:true});
      const expiresAt=Date.now()+86400000;
      await sales({action:"communication-mandate",revision:0,approved:true,scope:{
        businessId:f.businessId,seller:fixture.email,offerId:"csv-cleanup",recipients:[...recipientByOrg[i].values()],
        channel:"email",classes:["introduction","reply"],maxPerRecipient:10,windowHours:24,maxPerWindow:100,expiresAt}});
      await sales({action:"communication-channel",businessId:f.businessId,seller:fixture.email,offerId:"csv-cleanup",
        revision:1,lawfulBasis:"Owner reviewed requested Australian email",platformBasis:"Provider allows requested email",expiresAt,approved:true});
      await api("/api/commercial-operation",{action:"introduction-seller",businessId:f.businessId,copyId:copies[i].id,revision:0,confirmed:true});
      for(const orgHost of [...recipientByOrg[i].keys()].map(identity=>identity.slice("org:".length))){
        await api("/api/commercial-operation",{action:"finder-public-request",businessId:f.businessId,serviceId:"csv-cleanup",
          url:"https://"+orgHost+"/request",organizationUrl:"https://"+orgHost,
          window:"current-"+orgHost,observedAt:Date.now()-1000,deadline:new Date(expiresAt).toISOString(),
          text:"Looking for help to clean our CSV file.",permission:"Owner verified public request permits research",
          status:"open",confirmed:true});
      }
    }
    await commercialTick();
    for(const [i,f] of finders.entries()){
      const r=await (await actualFetch(origin+"/api/commercial-operation/finders?businessId="+f.businessId)).json();
      const buyers=r.introductions.buyers.filter((b:{state:string;identity:string})=>b.state==="qualified" && recipientByOrg[i].has(b.identity));
      expect(buyers,JSON.stringify(r.introductions)).toHaveLength(recipientByOrg[i].size);
      for(const buyer of buyers){
        const permission={businessId:f.businessId,buyerId:buyer.buyerId,offerId:"csv-cleanup",
          recipient:recipientByOrg[i].get(buyer.identity)!,evidence:"Buyer requested this quote at this address",
          expiresAt:Date.now()+3600000,confirmed:true};
        permissions.push(permission);
        await api("/api/commercial-operation",{action:"introduction-permission",...permission});
      }
    }
    const cancelledPermission=permissions.find(p=>p.recipient==="scoped1-cancel@example.invalid")!;
    await api("/api/commercial-operation",{action:"introduction-withdraw",businessId:cancelledPermission.businessId,
      buyerId:cancelledPermission.buyerId,confirmed:true});
    await api("/api/commercial-operation",{action:"stop",revision:running.revision,confirmed:true});
    const beforeStop=fixture.sends;
    await salesTick();
    expect(fixture.sends).toBe(beforeStop);
    await grow({action:"reconcile",evidence:"Fixture model and inbox usage reconciled",cashExpensesCents:0,laborCents:0,
      holdsCents:0,otherCommitmentsCents:0,usdRateCents:160,approved:true});
    await confirmReadiness();
    const stopped=await (await actualFetch(origin+"/api/commercial-operation")).json();
    await api("/api/commercial-operation",{action:"start",revision:stopped.revision,confirmation:stopped.confirmation,confirmed:true});
    const budget=readFinanceOverview(null).budget;
    expect(budget.availableCents,JSON.stringify(budget)).toBeGreaterThan(0);
    // A search or send changes the cost evidence. Reconcile each tick before
    // the next Business can spend under its standing authority.
    for(let i=0;i<5 && fixture.sends<beforeStop+permissions.length;i++){
      await salesTick();
      await grow({action:"reconcile",evidence:"Fixture provider charges reconciled",cashExpensesCents:0,laborCents:0,
        holdsCents:0,otherCommitmentsCents:0,usdRateCents:160,approved:true});
    }
    await salesTick();
    const afterSend=await Promise.all(finders.map((f:{businessId:string})=>actualFetch(origin+"/api/commercial-operation/finders?businessId="+f.businessId).then(r=>r.json())));
    expect(fixture.sends,JSON.stringify(afterSend.map(v=>v.introductions.effects))).toBe(beforeStop+permissions.length-1);
    expect(afterSend[1].introductions.effects.some((e:{state:string;spec:{recipient:string}})=>
      e.state==="sent" && e.spec.recipient===cancelledPermission.recipient)).toBe(false);
    // An opt-out on the other Business is durable before any buyer quote or
    // checkout. It must suppress later automated contact for that address.
    const optOutPermission=permissions.find(p=>p.recipient==="scoped1@example.invalid")!;
    const optedOutIntro=afterSend[1].introductions.effects.find((e:{state:string;spec:{recipient:string}})=>
      e.state==="sent" && e.spec.recipient===optOutPermission.recipient);
    expect(optedOutIntro?.receipt.threadId).toEqual(expect.any(String));
    fixture.receive({id:"scoped-opt-out",threadId:optedOutIntro.receipt.threadId,from:optOutPermission.recipient,
      subject:"Re: ["+copies[1].brand+"] CSV cleanup",text:"Please stop contacting us.",receivedAt:Date.now()});
    await sales({action:"check-replies"});
    const sendsAfterOptOut=fixture.sends;
    await salesTick();
    const optedOutSales=await (await actualFetch(origin+"/api/sales")).json();
    expect(optedOutSales.scopedInboundReviews.find((r:{id:string})=>r.id==="scoped-opt-out")?.reason)
      .toMatch(/opted out/i);
    expect(fixture.sends).toBe(sendsAfterOptOut);
    const snapshot=async(token?:string,overrides:NodeJS.ProcessEnv={})=>{
      const counts=[fixture.sends,fixture.checkouts,fixture.providerCalls,fixture.searches];
      const {stdout}=await promisify(execFile)(process.execPath,["--import","tsx",
        "src/__tests__/fixtures/commercial-process-snapshot.ts",...(token?[token]:[])],
        {env:{...process.env,...clockEnv(),SNAPSHOT_BUSINESS:finders[0].businessId,ARCHIPELAGO_OPENAI_KEY:undefined,
          ARCHIPELAGO_BUSINESS_MCP_KEY:undefined,...overrides},timeout:15000,maxBuffer:4*1024*1024});
      const line=stdout.split("\n").find(x=>x.startsWith("SNAPSHOT "));
      if(!line)throw Error("No process snapshot.");
      expect([fixture.sends,fixture.checkouts,fixture.providerCalls,fixture.searches]).toEqual(counts);
      return JSON.parse(line.slice(9));
    };
    const primaryPermission=permissions.find(p=>p.recipient==="scoped-a-owner@example.invalid")!;
    const sent=afterSend[0].introductions.effects.find((e:{state:string;spec:{recipient:string}})=>
      e.state==="sent" && e.spec.recipient===primaryPermission.recipient);
    expect((await snapshot()).finder.introductions.effects).toContainEqual(expect.objectContaining({id:sent.id,state:"sent"}));
    const reconcile=()=>grow({action:"reconcile",evidence:"Fixture provider costs reconciled",
      cashExpensesCents:0,laborCents:0,holdsCents:0,otherCommitmentsCents:0,usdRateCents:160,approved:true});
    const introFor=(permission:typeof primaryPermission)=>afterSend.flatMap(r=>r.introductions.effects)
      .find(e=>e.state==="sent" && e.spec.recipient===permission.recipient)!;
    const receive=async(id:string,text:string,permission:typeof primaryPermission=primaryPermission)=>{
      const intro=introFor(permission);
      fixture.receive({id,threadId:intro.receipt!.threadId,from:permission.recipient,
        subject:"Re: ["+copies[0].brand+"] CSV cleanup",text,receivedAt:Date.now()});
      await sales({action:"check-replies"});
      await reconcile();
    };
    const paidPermissions=permissions.filter(p=>p.businessId===finders[0].businessId);
    for(const permission of paidPermissions){
      await receive("scoped-request-"+permission.recipient.split("@")[0],"Please send a quote for CSV cleanup.",permission);
    }
    const salesState=await (await actualFetch(origin+"/api/sales")).json();
    const leadsByRecipient=new Map<string,{id:string}>(paidPermissions.map(permission=>{
      const lead=salesState.leads.find((l:{sourceUrl:string})=>l.sourceUrl==="mailto:"+permission.recipient);
      expect(lead,JSON.stringify(salesState.leads)).toBeTruthy();
      return [permission.recipient,lead];
    }));
    for(const permission of paidPermissions){
      const lead=leadsByRecipient.get(permission.recipient)!;
      await sales({action:"qualify",id:lead.id,email:permission.recipient,
        consent:"Buyer explicitly requested the quote",approved:true});
    }
    const lead=leadsByRecipient.get(primaryPermission.recipient)!;
    const buyerProblem="Please send a quote for CSV cleanup.";
    const capacity={serviceId:"csv-cleanup",minutes:30,hourlyCents:6000,otherCents:100,availableMinutes:600,
      turnaroundHours:48,validUntil:Date.now()+5*86400000,evidence:"Measured fixture capacity",approved:true};
    const servicesPath="/api/commercial-operation/services";
    await api(servicesPath,{action:"capacity",...capacity});
    await api(servicesPath,{action:"capacity",...capacity,currency:"USD",maxPriceCents:300000,taxBps:0,taxEvidence:"Fixture tax review"});
    const reviewOffer=async()=>{
      expect(scopedExperiment).toEqual(expect.any(Number));
      const offerPath="/api/commercial-proof/offer";
      const readOffer=async()=>await (await actualFetch(origin+offerPath+"?experimentId="+scopedExperiment)).json();
      const observation=await readOffer();
      expect(observation.experimentId).toBe(scopedExperiment);
      expect(observation.observationId).toEqual(expect.any(String));
      expect(observation).toMatchObject({kind:"conversation",problem:buyerProblem});
      if(observation.reviewEvidence?.observationId===observation.observationId && observation.reviewEvidence.current)return observation;
      const evidence={observationId:observation.observationId,observedAt:Date.now(),
        buyerProblem:"Clean the supplied CSV",urgency:"Needed for the next reporting cycle",
        workaround:"Manual spreadsheet cleanup",
        price:{currency:"USD",amountMinor:250000,source:"https://fixture.example.org/buyer-budget"},
        cost:{currency:"USD",cashMinor:100,labourMinutes:30,hourlyMinor:6000,source:"https://fixture.example.org/capacity"},
        payment:{terms:"Hosted payment before delivery",source:"https://fixture.example.org/terms"}};
      const review=await api(offerPath,{experimentId:scopedExperiment,evidence,confirmed:true});
      expect(review.reviewEvidence).toMatchObject({...evidence,costFloorMinor:3100,current:true});
      expect((await readOffer()).reviewEvidence).toEqual(review.reviewEvidence);
      return review;
    };
    const sentQuotes=new Map<string,{id:string;body:string;proof:unknown;deliveryBy:string}>();
    const quoteKey=(recipient:string,line:string)=>recipient+"\n"+line;
    const quote=async(loseAcknowledgement=false,buyer:{permission:typeof primaryPermission;lead:{id:string}}={permission:primaryPermission,lead})=>{
      // Offer review evidence is bound to this buyer's latest observation.
      // Do not pre-seed all buyers: the public review route only records the
      // current experiment observation, so each buyer is reviewed just before
      // their exact quote is prepared.
      await sales({action:"record-demand-evidence",kind:"conversation",leadId:buyer.lead.id,experimentId:scopedExperiment,
        evidence:buyerProblem,approved:true});
      const offer=await reviewOffer();
      // Startup may already have prepared the next draft. Review that exact
      // draft when present, and create one only when none is pending.
      const prior=await (await actualFetch(origin+"/api/sales")).json();
      const pending=prior.leads.find((l:{id:string})=>l.id===buyer.lead.id).messages
        .slice().reverse().find((m:{state:string})=>m.state==="draft");
      const draft=pending??await sales({action:"draft",id:buyer.lead.id});
      const deliveryBy=new Date(Date.now()+3*86400000).toISOString().slice(0,10);
      const revision=await api(servicesPath,{action:"revise",messageId:draft.id,currency:"USD",priceCents:250000,
        turnaroundHours:48,deliveryBy,approved:true});
      expect(revision.proposal).toMatchObject({deliveryBy});
      expect(revision.proposal.quoteEvidence.offer).toEqual(offer);
      expect(revision.proposal.quoteEvidence.capacity).toMatchObject({minutes:30,availableMinutes:600,
        evidence:"Measured fixture capacity",validUntil:capacity.validUntil});
      expect(revision.proposal.quoteEvidence.checkedAt).toBeGreaterThanOrEqual(offer.reviewEvidence.observedAt);
      const state=await (await actualFetch(origin+"/api/sales")).json();
      const message=state.leads.find((l:{id:string})=>l.id===buyer.lead.id).messages.find((m:{id:string})=>m.id===draft.id);
      const line=message.body.split("\n").find((s:string)=>s.startsWith("I accept csv-cleanup USD"));
      expect(line).toBeTruthy();
      expect(message.body).toContain(`Delivery by ${deliveryBy} (UTC).`);
      sentQuotes.set(quoteKey(buyer.permission.recipient,line),{id:message.id,body:message.body,proof:revision.proposal.quoteEvidence,deliveryBy});
      if(loseAcknowledgement){
        const before=fixture.sends;
        fixture.uncertain=true;
        const lost=await post({action:"send",id:message.id,approved:true,qualifiedQuote:true,currency:"USD"});
        expect(lost.status).toBe(400);
        expect(fixture.sends).toBe(before+1);
        expect(fixture.sentMessages.filter(m=>m.text===message.body &&
          Array.isArray(m.to) && m.to.includes(buyer.permission.recipient))).toHaveLength(1);
        const recovered=await restartRequest("owner","/api/sales",{action:"check-sent",id:message.id});
        const recoveryResult=await recovered.json();
        expect(recovered.status,JSON.stringify(recoveryResult)).toBe(200);
        expect(fixture.sends).toBe(before+1);
        fixture.uncertain=false;
        const effect=communicationEffects().find(e=>e.spec.body===message.body);
        expect(effect).toMatchObject({state:"sent",spec:{recipient:buyer.permission.recipient,body:message.body},receipt:{id:expect.any(String),threadId:expect.any(String)}});
      }else await sales({action:"send",id:message.id,approved:true,qualifiedQuote:true,currency:"USD"});
      await reconcile();
      return line as string;
    };
    const issue=async(replyId:string,line:string,input:string,buyer:{permission:typeof primaryPermission;lead:{id:string}}={permission:primaryPermission,lead},recoveryAnchor=false)=>{
      await receive(replyId,line,buyer.permission);
      const status=await (await actualFetch(origin+servicesPath)).json();
      const request=status.requests.find((r:{replyId:string})=>r.replyId===replyId);
      expect(request).toBeTruthy();
      expect(request.experimentId).toBe(scopedExperiment);
      expect((await snapshot()).finder.finder.businessId).toBe(finders[0].businessId);
      const before=Date.now();
      const result=await api(servicesPath,{action:"issue",...request,input,approved:true,inputApproved:true});
      expect(result.invoice).toContain(line);
      expect(result.invoice).toContain(`Delivery by ${sentQuotes.get(quoteKey(buyer.permission.recipient,line))?.deliveryBy} (UTC).`);
      expect(result.priceCents).toBe(250000);
      const ownerOrder=result.orders.find((o:{reference:string})=>o.reference===result.reference);
      expect(ownerOrder).toMatchObject({reference:result.reference,replyId,serviceId:"csv-cleanup",
        experimentId:request.experimentId,currency:"USD",priceCents:250000,
        acceptedProposal:{messageId:sentQuotes.get(quoteKey(buyer.permission.recipient,line))?.id,body:sentQuotes.get(quoteKey(buyer.permission.recipient,line))?.body,
          acceptance:line,currency:"USD",priceCents:250000,turnaroundHours:48,
          deliveryBy:sentQuotes.get(quoteKey(buyer.permission.recipient,line))?.deliveryBy,recipient:buyer.permission.recipient,
          quoteEvidence:sentQuotes.get(quoteKey(buyer.permission.recipient,line))?.proof},
        transmittedAt:null,deliveryAcceptanceState:"pending"});
      expect(ownerOrder.issuedAt).toBeGreaterThanOrEqual(before);
      expect(ownerOrder.issuedAt).toBeLessThanOrEqual(Date.now());
      if(recoveryAnchor){
        const replay=await api(servicesPath,{action:"issue",...request,input,approved:true,inputApproved:true});
        expect(replay.reference).toBe(result.reference);
        expect(replay.token).toBe(result.token);
        expect(replay.orders).toHaveLength(result.orders.length);
        expect(replay.orders.find((o:{reference:string})=>o.reference===result.reference)).toMatchObject({
          issuedAt:ownerOrder.issuedAt,acceptedProposal:ownerOrder.acceptedProposal,transmittedAt:null});
        const changed=await restartRequest("owner",servicesPath,{action:"issue",...request,input:input+"\nchanged",
          approved:true,inputApproved:true});
        expect(changed.status).toBe(409);
      }
      return result;
    };
    const collect=async(token:string,path:string,body:object={})=>restartMode
      ? restartRequest("buyer",path,{token,...body})
      : actualFetch(buyerOrigin+path,{method:"POST",
        headers:{origin:"https://buyer.example.invalid","content-type":"application/json"},body:JSON.stringify({token,...body})});
    const restartReconcile=async(reference:string)=>{
      const counts=[fixture.sends,fixture.checkouts,fixture.providerCalls,fixture.searches];
      await api(servicesPath,{action:"reconcile-checkout",reference,approved:true});
      await api(servicesPath,{action:"reconcile-checkout",reference,approved:true});
      expect([fixture.sends,fixture.checkouts,fixture.providerCalls,fixture.searches]).toEqual(counts);
    };
    const settle=async(order:{reference:string;token:string},city:string,late=false,buyerIdentity="Scoped fixture buyer")=>{
      const sends=fixture.sends,checkouts=fixture.checkouts;
      const ownerOrder=(state:Awaited<ReturnType<typeof snapshot>>)=>
        state.services.orders.find((o:{reference:string})=>o.reference===order.reference);
      const issued=await snapshot(order.token);
      expect(issued.buyer.availability).not.toBe("available");
      expect(ownerOrder(issued)).toMatchObject({reference:order.reference,transmittedAt:null,
        deliveryAcceptanceState:"pending",downloadAttempts:0});
      expect((await collect(order.token,"/order/accept",{version:1})).status).toBe(404);
      expect(fixture.checkouts).toBe(checkouts);
      await api(servicesPath,{action:"checkout",reference:order.reference,provider:"stripe",approved:true});
      expect(fixture.checkouts).toBe(checkouts+1);
      const checkedOut=await snapshot(order.token);
      expect(checkedOut.buyer.availability).not.toBe("available");
      if(late){
        clockOffset=8*86400000;
        const dated=await snapshot(order.token);
        expect(dated.scoreboard.milestones[0]).toMatchObject({
          days:7,state:"elapsed",status:"missed",originalCents:750000,correctedCents:750000});
      }
      fixture.setCheckoutState(order.reference,true);
      await restartReconcile(order.reference);
      const rejectedIndependence=await actualFetch(origin+"/api/portfolio-scoreboard/independence",{method:"POST",
        headers:{origin,"content-type":"application/json"},body:JSON.stringify({reference:order.reference,
          buyerIdentity,evidence:"Unapproved fixture identity review",independent:true,
          approved:false,supersedes:null})});
      expect(rejectedIndependence.status).toBe(400);
      expect((await snapshot(order.token)).scoreboard.independenceReview)
        .toContainEqual(expect.objectContaining({reference:order.reference,previousId:null}));
      await api("/api/portfolio-scoreboard/independence",{reference:order.reference,
        buyerIdentity,evidence:"Verified independent fixture organisation",
        independent:true,approved:true,supersedes:null});
      if(late){
        const failed=await snapshot(order.token);
        expect(ownerOrder(failed)).toMatchObject({reference:order.reference,paid:true,review:true,ready:false,transmittedAt:null});
        expect((await collect(order.token,"/download")).status).toBe(404);
        await api(servicesPath,{action:"capacity",...capacity,validUntil:Date.now()+60*86400000,
          currency:"USD",maxPriceCents:300000,taxBps:0,taxEvidence:"Fixture tax review"});
        await api(servicesPath,{action:"resume-service",reference:order.reference,approved:true,
          evidence:"Owner rechecked available capacity and original inputs"});
      }
      const reconciled=await snapshot(order.token);
      expect(reconciled.buyer).toMatchObject({availability:"available",version:1,acceptance:"pending"});
      expect(ownerOrder(reconciled)).toMatchObject({reference:order.reference,paid:true,ready:true,
        transmittedAt:null,deliveryAcceptanceState:"pending"});
      const download=await collect(order.token,"/download");
      expect(download.status).toBe(200);
      const content=await download.text();
      expect(content).toContain(city);
      const checksum=createHash("sha256").update(content).digest("hex");
      const transmitted=await snapshot(order.token);
      const released=ownerOrder(transmitted);
      expect(transmitted.buyer).toMatchObject({acceptance:"pending",version:1});
      expect(released).toMatchObject({reference:order.reference,deliveryState:"transmitted",
        deliveryAcceptanceState:"pending",downloadAttempts:1,transmittedAt:expect.any(Number)});
      expect(released.transmittedAt).toBeGreaterThanOrEqual(released.issuedAt);
      expect(released.transmittedAt).toBeLessThanOrEqual(Date.now());
      expect((await collect(order.token,"/order/accept",{version:2})).status).toBe(404);
      const redownload=await collect(order.token,"/download");
      expect(redownload.status).toBe(200);
      expect(createHash("sha256").update(await redownload.text()).digest("hex")).toBe(checksum);
      expect((await collect(order.token,"/order/accept",{version:1})).status).toBe(200);
      const accepted=await snapshot(order.token);
      expect(accepted.buyer).toMatchObject({acceptance:"accepted",version:1});
      expect(ownerOrder(accepted)).toMatchObject({reference:order.reference,transmittedAt:released.transmittedAt,
        downloadAttempts:2,deliveryAcceptanceState:"accepted",buyerAcceptance:{version:1,at:expect.any(Number)}});
      const acceptance=ownerOrder(accepted).buyerAcceptance;
      expect(acceptance.at).toBeGreaterThanOrEqual(released.transmittedAt);
      expect(acceptance.at).toBeLessThanOrEqual(Date.now());
      expect((await collect(order.token,"/order/accept",{version:1})).status).toBe(200);
      await restartReconcile(order.reference);
      const replay=await snapshot(order.token);
      expect(ownerOrder(replay)).toMatchObject({reference:order.reference,transmittedAt:released.transmittedAt,
        downloadAttempts:2,buyerAcceptance:acceptance,deliveryAcceptanceState:"accepted"});
      expect(replay.services.orders.filter((o:{reference:string})=>o.reference===order.reference)).toHaveLength(1);
      expect(fixture.sends).toBe(sends);
      expect(fixture.checkouts).toBe(checkouts+1);
      return accepted;
    };
    const recordCostAndAccept=async(order:{reference:string},label:string)=>{
      await api(servicesPath,{action:"cost",reference:order.reference,cents:0,evidence:"Fixture "+label+" delivery costs confirmed",approved:true});
      await api(servicesPath,{action:"cost-component",reference:order.reference,category:"acquisition",cents:0,
        sourceId:"C8:"+order.reference+":acquisition",evidence:"Fixture "+label+" acquisition cost explicitly zero",approved:true});
      await api(servicesPath,{action:"cost-component",reference:order.reference,category:"fee",cents:0,
        sourceId:"C8:"+order.reference+":fee",evidence:"Fixture "+label+" payment fee explicitly zero",approved:true});
      await api(servicesPath,{action:"owner-labor",reference:order.reference,minutes:0,hourlyCents:0,
        sourceId:"C8:"+order.reference+":owner-time",evidence:"Fixture "+label+" Owner time explicitly zero",approved:true});
      await api(servicesPath,{action:"accept",reference:order.reference,
        evidence:"Owner checked the verified buyer acceptance for "+label,approved:true});
      await reconcile();
    };
    const buyerFor=(permission:typeof primaryPermission)=>({permission,lead:leadsByRecipient.get(permission.recipient)!});
    const first=await issue("scoped-accept-a",await quote(true,buyerFor(primaryPermission)),"city,count\nPerth,2",buyerFor(primaryPermission),true);
    await settle(first,"Perth",false,"ABN 111 222 333 44");
    const missingCostAcceptance=await actualFetch(origin+servicesPath,{method:"POST",headers:{origin,"content-type":"application/json"},
      body:JSON.stringify({action:"accept",reference:first.reference,evidence:"Buyer accepted the delivered comparison",approved:true})});
    expect(missingCostAcceptance.status).toBe(409);
    await recordCostAndAccept(first,"first independent organization");
    await commercialTick();
    const lessons=(await snapshot()).finder.deliveryLessons;
    expect(lessons).toHaveLength(1);
    expect(lessons[0].evidence).toMatchObject({context:expect.any(String),attemptedMethod:expect.any(String),
      observedResult:expect.any(String),mistake:expect.any(String),correctedProcedure:expect.any(String),
      evidence:expect.any(String),applicability:expect.any(String),counterexample:expect.any(String),confidence:expect.any(String)});
    await api("/api/commercial-operation",{action:"delivery-lesson-review",businessId:finders[0].businessId,
      version:lessons[0].version,decision:"promote",confirmed:true});
    expect((await snapshot()).finder.deliveryLessons[0].status).toBe("active");
    await api("/api/commercial-operation",{action:"delivery-lesson-review",businessId:finders[0].businessId,
      version:lessons[0].version,decision:"rollback",confirmed:true});
    await commercialTick();
    const retired=(await snapshot()).finder.deliveryLessons;
    expect(retired).toHaveLength(1);
    expect(retired[0].status).toBe("retired");
    // Keep one complete cold-process recovery anchor above. The additional
    // independent buyers still use the public owner and buyer HTTP routes,
    // without repeating every cold startup and replay assertion per buyer.
    restartMode=false;
    const buyerB=buyerFor(permissions.find(p=>p.recipient==="scoped-b-owner@example.invalid")!);
    const firstB=await issue("scoped-accept-b",await quote(false,buyerB),"city,count\nAdelaide,4",buyerB);
    await settle(firstB,"Adelaide",false,"ABN 222 333 444 55");
    await recordCostAndAccept(firstB,"second independent organization");
    const buyerC=buyerFor(permissions.find(p=>p.recipient==="scoped-c-owner@example.invalid")!);
    const firstC=await issue("scoped-accept-c",await quote(false,buyerC),"city,count\nBrisbane,5",buyerC);
    await settle(firstC,"Brisbane",false,"ABN 333 444 555 66");
    await recordCostAndAccept(firstC,"third independent organization");
    const uncompleted=await issue("scoped-expired-checkout-c",await quote(false,buyerC),"city,count\nDarwin,6",buyerC);
    // Expiry remains a cold reconciliation and download-denial check.
    restartMode=true;
    const checkoutsBeforeExpiry=fixture.checkouts;
    await api(servicesPath,{action:"checkout",reference:uncompleted.reference,provider:"stripe",approved:true});
    expect(fixture.checkouts).toBe(checkoutsBeforeExpiry+1);
    fixture.expireCheckout(uncompleted.reference);
    await restartReconcile(uncompleted.reference);
    const expiredSnapshot=await snapshot(uncompleted.token);
    expect(expiredSnapshot.services.orders.find((o:{reference:string})=>o.reference===uncompleted.reference))
      .toMatchObject({reference:uncompleted.reference,paid:false,ready:false,paymentState:"expired",transmittedAt:null});
    expect(expiredSnapshot.scoreboard.customer.netCents).toBe(750000);
    expect((await collect(uncompleted.token,"/download")).status).toBe(404);
    const repeatBuyer=buyerFor(permissions.find(p=>p.recipient==="scoped-a-finance@example.invalid")!);
    const repeatLine=await quote(false,repeatBuyer);
    const repeat=await issue("scoped-repeat-accept-a",repeatLine,"city,count\nSydney,3",repeatBuyer);
    expect(repeat.reference).not.toBe(first.reference);
    const final=await settle(repeat,"Sydney",true,"ABN 111 222 333 44");
    expect(final.live.orders).toHaveLength(4);
    expect(final.scoreboard.customer).toMatchObject({netCents:1000000,refundedCents:0});
    expect(final.scoreboard.milestones[0]).toMatchObject({days:7,status:"missed",originalCents:750000,correctedCents:750000});
    expect(final.scoreboard.milestones[1]).toMatchObject({days:30,status:"upcoming",originalCents:1000000,correctedCents:1000000});
    expect(final.services.retention.orderCohorts).toContainEqual(expect.objectContaining({
      cohort:String(scopedExperiment),paidBuyers:3,repeatBuyers:1,deliveredOrders:4,netCents:1000000,repeatCents:250000}));
    const missingRepeatCostAcceptance=await actualFetch(origin+servicesPath,{method:"POST",headers:{origin,"content-type":"application/json"},
      body:JSON.stringify({action:"accept",reference:repeat.reference,
        evidence:"Owner checked the verified repeat-buyer acceptance",approved:true})});
    expect(missingRepeatCostAcceptance.status).toBe(409);
    await recordCostAndAccept(repeat,"voluntary repeat from first independent organization");
    const sendsAtEnd=fixture.sends,checkoutsAtEnd=fixture.checkouts;
    await commercialTick();
    const replacements=(await snapshot()).finder.deliveryLessons;
    expect(replacements).toHaveLength(2);
    expect(replacements[0]).toMatchObject({status:"candidate",supersedes:lessons[0].version});
    await api("/api/commercial-operation",{action:"delivery-lesson-review",businessId:finders[0].businessId,
      version:replacements[0].version,decision:"promote",confirmed:true});
    await commercialTick();
    expect((await snapshot()).finder.deliveryLessons[0].status).toBe("active");
    const retention=await (await actualFetch(origin+servicesPath)).json();
    expect(retention.retention.links).toContainEqual(expect.objectContaining({
      reference:repeat.reference,originalReference:first.reference,repeatCents:250000,currency:"USD"}));
    await salesTick();
    expect(fixture.sends).toBe(sendsAtEnd);
    expect(fixture.checkouts).toBe(checkoutsAtEnd);
    // The real dispatcher waits for each new Manager's initial review.
    fixture.proposalOutput="VERIFY\nReview the verified delivery evidence.";
    for(const f of finders){
      const result=await work(f.managerId,true);
      expect(result.state,JSON.stringify(result)).toBe("succeeded");
      await reconcile();
    }
    let reused=false;
    for(let i=0;i<4 && !reused;i++){
      const {stdout}=await promisify(execFile)(process.execPath,["--import","tsx",
        "src/__tests__/fixtures/commercial-process-dispatch.ts"],{env:{...process.env,...clockEnv(),
        ARCHIPELAGO_OPENAI_KEY:undefined,ARCHIPELAGO_BUSINESS_MCP_KEY:undefined},timeout:15000});
      const queued=JSON.parse(stdout.trim());
      const db=new Database(stateFile(agentDirectory(finders[0].managerId)),{readonly:true});
      try{
        const jobs=db.prepare<[],{id:string;state:string;prompt:string}>("SELECT id,state,prompt FROM agent_jobs").all();
        reused=jobs.some(j=>j.state==="queued" && j.prompt.includes("delivery-verification") &&
          j.prompt.includes(finders[0].businessId+":"+finders[0].managerId) && j.prompt.length<=4000);
      }finally{db.close();}
      if(!reused){
        const next=queued.teams.find((t:{stage:string})=>t.stage==="queued");
        expect(next,JSON.stringify(queued)).toBeTruthy();
        const result=await work(next.managerId,true);
        expect(result.state,JSON.stringify(result)).toBe("succeeded");
        await reconcile();
      }
    }
    expect(reused).toBe(true);
    const target=finders[0].managerId;
    const calls=fixture.providerCalls;
    const consumed=await work(target,true);
    expect(consumed.state,JSON.stringify(consumed)).toBe("succeeded");
    expect(fixture.providerCalls).toBe(calls+1);
    expect(fixture.providerInputs.at(-1)).toContain("delivery-verification");
    expect(fixture.providerInputs.at(-1)).toContain(finders[0].businessId+":"+target);
    await reconcile();
    fixture.setCheckoutState(repeat.reference,true,50000);
    await restartReconcile(repeat.reference);
    const partial=await snapshot(repeat.token);
    expect(partial.live.orders).toHaveLength(4);
    expect(partial.live.orders).toContainEqual(expect.objectContaining({cents:250000,refunds:50000}));
    expect(partial.scoreboard.customer).toMatchObject({netCents:950000,refundedCents:50000});
    expect((await (await actualFetch(origin+servicesPath)).json()).retention.links)
      .toContainEqual(expect.objectContaining({reference:repeat.reference,repeatCents:200000}));
    const beforeReversal=partial.services.orders.find((o:{reference:string})=>o.reference===repeat.reference);
    fixture.setCheckoutState(repeat.reference,true,250000);
    await restartReconcile(repeat.reference);
    const reversed=await snapshot(repeat.token);
    expect(reversed.live.orders).toHaveLength(4);
    expect(reversed.scoreboard.customer).toMatchObject({netCents:750000,refundedCents:250000});
    expect(reversed.buyer).toMatchObject({availability:"suspended",version:1});
    expect((await collect(repeat.token,"/download")).status).toBe(404);
    expect((await collect(repeat.token,"/order/accept",{version:1})).status).toBe(404);
    await restartReconcile(repeat.reference);
    const afterReversal=await snapshot(repeat.token);
    const reversedOrder=afterReversal.services.orders.find((o:{reference:string})=>o.reference===repeat.reference);
    expect(reversedOrder).toMatchObject({reference:repeat.reference,reversed:true,deliveryState:"suspended",
      transmittedAt:beforeReversal.transmittedAt,downloadAttempts:beforeReversal.downloadAttempts,
      buyerAcceptance:beforeReversal.buyerAcceptance});
    expect(afterReversal.services.orders).toHaveLength(reversed.services.orders.length);
    clockOffset=31*86400000;
    const month=await snapshot(repeat.token);
    expect(month.scoreboard.milestones[0]).toMatchObject({days:7,status:"missed",originalCents:750000,correctedCents:750000});
    expect(month.scoreboard.milestones[1]).toMatchObject({days:30,state:"elapsed",status:"missed",originalCents:750000,correctedCents:750000});
    expect(month.scoreboard.customer).toMatchObject({netCents:750000,refundedCents:250000});
    expect(month.buyer.availability).toBe("suspended");
    const controlHome=mkdtempSync(join(tmpdir(),"mako-proof-control-"));
    try{
      const control=await snapshot(undefined,{ARCHIPELAGO_HOME:controlHome,FIXTURE_NOW:undefined,SNAPSHOT_BUSINESS:undefined});
      expect(control.scoreboard).toMatchObject({launch:null,customer:{netCents:null,refundedCents:null}});
      expect(control.live.orders).toEqual([]);
    }finally{rmSync(controlHome,{recursive:true,force:true});}
    const finalOperation=await (await actualFetch(origin+"/api/commercial-operation")).json();
    expect(finalOperation.commercialClock.launch).toBe(running.commercialClock.launch);
    expect(managerDeliveryLearningContext(finders[0].businessId,target)).toBe("");
    expect(fixture.sends).toBe(sendsAtEnd);
    expect(fixture.checkouts).toBe(checkoutsAtEnd);
  }finally{clock.mockRestore();buyerServer.closeAllConnections();await new Promise<void>(r=>buyerServer.close(()=>r()));await fixture.close();}
},600000);
