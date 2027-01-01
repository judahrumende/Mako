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
    const copies:{id:string;brand:string}[]=[];
    const trials:number[]=[];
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
      trials.push(copy.trial);
      if(i===0)scopedExperiment=copy.trial;
      await api("/api/commercial-operation",{action:"finder-source-bind",businessId:f.businessId,trialId:copy.trial,confirmed:true});
      const expiresAt=Date.now()+86400000;
      const recipient="scoped"+i+"@example.invalid";
      await sales({action:"communication-mandate",revision:0,approved:true,scope:{
        businessId:f.businessId,seller:fixture.email,offerId:"csv-cleanup",recipients:[recipient],
        channel:"email",classes:["introduction","reply"],maxPerRecipient:10,windowHours:24,maxPerWindow:100,expiresAt}});
      await sales({action:"communication-channel",businessId:f.businessId,seller:fixture.email,offerId:"csv-cleanup",
        revision:1,lawfulBasis:"Owner reviewed requested Australian email",platformBasis:"Provider allows requested email",expiresAt,approved:true});
      await api("/api/commercial-operation",{action:"introduction-seller",businessId:f.businessId,copyId:copies[i].id,revision:0,confirmed:true});
      await api("/api/commercial-operation",{action:"finder-public-request",businessId:f.businessId,serviceId:"csv-cleanup",
        url:"https://scoped"+i+".example.invalid/request",organizationUrl:"https://scoped"+i+".example.invalid",
        window:"current",observedAt:Date.now()-1000,deadline:new Date(expiresAt).toISOString(),
        text:"Looking for help to clean our CSV file.",permission:"Owner verified public request permits research",
        status:"open",confirmed:true});
    }
    await commercialTick();
    for(const [i,f] of finders.entries()){
      const r=await (await actualFetch(origin+"/api/commercial-operation/finders?businessId="+f.businessId)).json();
      const buyer=r.introductions.buyers.find((b:{state:string})=>b.state==="qualified");
      expect(buyer,JSON.stringify(r.introductions)).toBeTruthy();
      const permission={businessId:f.businessId,buyerId:buyer.buyerId,offerId:"csv-cleanup",
        recipient:"scoped"+i+"@example.invalid",evidence:"Buyer requested this quote at this address",
        expiresAt:Date.now()+3600000,confirmed:true};
      permissions.push(permission);
      await api("/api/commercial-operation",{action:"introduction-permission",...permission});
    }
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
    expect(fixture.sends,JSON.stringify(afterSend.map(v=>v.introductions.effects))).toBe(beforeStop+permissions.length);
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
    const sent=afterSend[0].introductions.effects.find((e:{state:string})=>e.state==="sent");
    expect((await snapshot()).finder.introductions.effects).toContainEqual(expect.objectContaining({id:sent.id,state:"sent"}));
    const reconcile=()=>grow({action:"reconcile",evidence:"Fixture provider costs reconciled",
      cashExpensesCents:0,laborCents:0,holdsCents:0,otherCommitmentsCents:0,usdRateCents:160,approved:true});
    const receiveFor=async(index:number,id:string,text:string)=>{
      const sentEffect=afterSend[index].introductions.effects.find((e:{state:string})=>e.state==="sent");
      expect(sentEffect).toBeTruthy();
      fixture.receive({id,threadId:sentEffect.receipt.threadId,from:permissions[index].recipient,
        subject:"Re: ["+copies[index].brand+"] CSV cleanup",text,receivedAt:Date.now()});
      await sales({action:"check-replies"});
      await reconcile();
    };
    const receive=(id:string,text:string)=>receiveFor(0,id,text);
    await receive("scoped-request-0","Please send a quote for CSV cleanup.");
    const salesState=await (await actualFetch(origin+"/api/sales")).json();
    const lead=salesState.leads.find((l:{sourceUrl:string})=>l.sourceUrl==="mailto:"+permissions[0].recipient);
    expect(lead).toBeTruthy();
    await sales({action:"qualify",id:lead.id,email:permissions[0].recipient,consent:"Buyer explicitly requested the quote",approved:true});
    const buyerProblem="Please send a quote for CSV cleanup.";
    await sales({action:"record-demand-evidence",kind:"conversation",leadId:lead.id,experimentId:scopedExperiment,
      evidence:buyerProblem,approved:true});
    const capacity={serviceId:"csv-cleanup",minutes:30,hourlyCents:6000,otherCents:100,availableMinutes:600,
      turnaroundHours:48,validUntil:Date.now()+5*86400000,evidence:"Measured fixture capacity",approved:true};
    const servicesPath="/api/commercial-operation/services";
    await api(servicesPath,{action:"capacity",...capacity});
    await api(servicesPath,{action:"capacity",...capacity,currency:"USD",maxPriceCents:300000,taxBps:0,taxEvidence:"Fixture tax review"});
    const reviewOfferFor=async(experimentId:number,problem:string)=>{
      const offerPath="/api/commercial-proof/offer";
      const readOffer=async()=>await (await actualFetch(origin+offerPath+"?experimentId="+experimentId)).json();
      const observation=await readOffer();
      expect(observation.experimentId).toBe(experimentId);
      expect(observation.observationId).toEqual(expect.any(String));
      expect(observation).toMatchObject({kind:"conversation",problem});
      if(observation.reviewEvidence?.observationId===observation.observationId && observation.reviewEvidence.current)return observation;
      const evidence={observationId:observation.observationId,observedAt:Date.now(),
        buyerProblem:"Clean the supplied CSV",urgency:"Needed for the next reporting cycle",
        workaround:"Manual spreadsheet cleanup",
        price:{currency:"USD",amountMinor:250000,source:"https://fixture.example.org/buyer-budget"},
        cost:{currency:"USD",cashMinor:100,labourMinutes:30,hourlyMinor:6000,source:"https://fixture.example.org/capacity"},
        payment:{terms:"Hosted payment before delivery",source:"https://fixture.example.org/terms"}};
      const review=await api(offerPath,{experimentId,evidence,confirmed:true});
      expect(review.reviewEvidence).toMatchObject({...evidence,costFloorMinor:3100,current:true});
      expect((await readOffer()).reviewEvidence).toEqual(review.reviewEvidence);
      return review;
    };
    const reviewOffer=()=>reviewOfferFor(scopedExperiment!,buyerProblem);
    const sentQuotes=new Map<string,{id:string;body:string;proof:unknown;deliveryBy:string}>();
    const quoteFor=async(index:number,quoteLead:{id:string},loseAcknowledgement=false)=>{
      const experimentId=trials[index];
      const problem=index===0?buyerProblem:"Please quote CSV cleanup for the second Business.";
      const offer=await reviewOfferFor(experimentId,problem);
      // Startup may already have prepared the next draft. Review that exact
      // draft when present, and create one only when none is pending.
      const prior=await (await actualFetch(origin+"/api/sales")).json();
      const pending=prior.leads.find((l:{id:string})=>l.id===quoteLead.id).messages
        .slice().reverse().find((m:{state:string})=>m.state==="draft");
      const draft=pending??await sales({action:"draft",id:quoteLead.id});
      const deliveryBy=new Date(Date.now()+3*86400000).toISOString().slice(0,10);
      const revision=await api(servicesPath,{action:"revise",messageId:draft.id,currency:"USD",priceCents:250000,
        turnaroundHours:48,deliveryBy,approved:true});
      expect(revision.proposal).toMatchObject({deliveryBy});
      expect(revision.proposal.quoteEvidence.offer).toEqual(offer);
      expect(revision.proposal.quoteEvidence.capacity).toMatchObject({minutes:30,availableMinutes:600,
        evidence:"Measured fixture capacity",validUntil:capacity.validUntil});
      expect(revision.proposal.quoteEvidence.checkedAt).toBeGreaterThanOrEqual(offer.reviewEvidence.observedAt);
      const state=await (await actualFetch(origin+"/api/sales")).json();
      const message=state.leads.find((l:{id:string})=>l.id===quoteLead.id).messages.find((m:{id:string})=>m.id===draft.id);
      const line=message.body.split("\n").find((s:string)=>s.startsWith("I accept csv-cleanup USD"));
      expect(line).toBeTruthy();
      expect(message.body).toContain(`Delivery by ${deliveryBy} (UTC).`);
      sentQuotes.set(line,{id:message.id,body:message.body,proof:revision.proposal.quoteEvidence,deliveryBy});
      if(loseAcknowledgement){
        const before=fixture.sends;
        fixture.uncertain=true;
        const lost=await post({action:"send",id:message.id,approved:true,qualifiedQuote:true,currency:"USD"});
        expect(lost.status).toBe(400);
        expect(fixture.sends).toBe(before+1);
        expect(fixture.sentMessages.filter(m=>m.text===message.body &&
          Array.isArray(m.to) && m.to.includes(permissions[index].recipient))).toHaveLength(1);
        const recovered=await restartRequest("owner","/api/sales",{action:"check-sent",id:message.id});
        const recoveryResult=await recovered.json();
        expect(recovered.status,JSON.stringify(recoveryResult)).toBe(200);
        expect(fixture.sends).toBe(before+1);
        fixture.uncertain=false;
        const effect=communicationEffects().find(e=>e.spec.body===message.body);
        expect(effect).toMatchObject({state:"sent",spec:{recipient:permissions[index].recipient,body:message.body},receipt:{id:expect.any(String),threadId:expect.any(String)}});
      }else await sales({action:"send",id:message.id,approved:true,qualifiedQuote:true,currency:"USD"});
      await reconcile();
      return line as string;
    };
    const quote=(loseAcknowledgement=false)=>quoteFor(0,lead,loseAcknowledgement);
    const issue=async(replyId:string,line:string,input:string,index=0)=>{
      await receiveFor(index,replyId,line);
      const status=await (await actualFetch(origin+servicesPath)).json();
      const request=status.requests.find((r:{replyId:string})=>r.replyId===replyId);
      expect(request).toBeTruthy();
      expect(request.experimentId).toBe(trials[index]);
      expect((await snapshot(undefined,{SNAPSHOT_BUSINESS:finders[index].businessId})).finder.finder.businessId).toBe(finders[index].businessId);
      const before=Date.now();
      const result=await api(servicesPath,{action:"issue",...request,input,approved:true,inputApproved:true});
      expect(result.invoice).toContain(line);
      expect(result.invoice).toContain(`Delivery by ${sentQuotes.get(line)?.deliveryBy} (UTC).`);
      expect(result.priceCents).toBe(250000);
      const ownerOrder=result.orders.find((o:{reference:string})=>o.reference===result.reference);
      expect(ownerOrder).toMatchObject({reference:result.reference,replyId,serviceId:"csv-cleanup",
        experimentId:request.experimentId,currency:"USD",priceCents:250000,
        acceptedProposal:{messageId:sentQuotes.get(line)?.id,body:sentQuotes.get(line)?.body,
          acceptance:line,currency:"USD",priceCents:250000,turnaroundHours:48,
          deliveryBy:sentQuotes.get(line)?.deliveryBy,recipient:permissions[index].recipient,
          quoteEvidence:sentQuotes.get(line)?.proof},
        transmittedAt:null,deliveryAcceptanceState:"pending"});
      expect(ownerOrder.issuedAt).toBeGreaterThanOrEqual(before);
      expect(ownerOrder.issuedAt).toBeLessThanOrEqual(Date.now());
      const replay=await api(servicesPath,{action:"issue",...request,input,approved:true,inputApproved:true});
      expect(replay.reference).toBe(result.reference);
      expect(replay.token).toBe(result.token);
      expect(replay.orders).toHaveLength(result.orders.length);
      expect(replay.orders.find((o:{reference:string})=>o.reference===result.reference)).toMatchObject({
        issuedAt:ownerOrder.issuedAt,acceptedProposal:ownerOrder.acceptedProposal,transmittedAt:null});
      const changed=await restartRequest("owner",servicesPath,{action:"issue",...request,input:input+"\nchanged",
        approved:true,inputApproved:true});
      expect(changed.status).toBe(409);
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
    const settle=async(order:{reference:string;token:string},city:string,late=false)=>{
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
          days:7,state:"elapsed",status:"missed",originalCents:500000,correctedCents:500000});
      }
      fixture.setCheckoutState(order.reference,true);
      await restartReconcile(order.reference);
      await api("/api/portfolio-scoreboard/independence",{reference:order.reference,
        buyerIdentity:"Scoped fixture buyer",evidence:"Verified independent fixture organisation",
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
    const first=await issue("scoped-accept-0",await quote(true),"city,count\nPerth,2");
    await settle(first,"Perth");
    // Drive the second Business through its own trial, buyer reply and order.
    // The fixture ledger is keyed by order reference, so a full reversal of
    // this order cannot borrow the first Business's independent receipt.
    const secondProblem="Please quote CSV cleanup for the second Business.";
    await receiveFor(1,"scoped-request-1",secondProblem);
    const secondSalesState=await (await actualFetch(origin+"/api/sales")).json();
    const secondLead=secondSalesState.leads.find((l:{sourceUrl:string})=>l.sourceUrl==="mailto:"+permissions[1].recipient);
    expect(secondLead).toBeTruthy();
    await sales({action:"qualify",id:secondLead.id,email:permissions[1].recipient,
      consent:"Second Business buyer explicitly requested the quote",approved:true});
    await sales({action:"record-demand-evidence",kind:"conversation",leadId:secondLead.id,
      experimentId:trials[1],evidence:secondProblem,approved:true});
    const secondLine=await quoteFor(1,secondLead);
    const second=await issue("scoped-accept-1",secondLine,"city,count\nAdelaide,4",1);
    const secondOwner=(state:Awaited<ReturnType<typeof snapshot>>)=>
      state.services.orders.find((o:{reference:string})=>o.reference===second.reference);
    const secondIssued=await snapshot(second.token,{SNAPSHOT_BUSINESS:finders[1].businessId});
    expect(secondIssued.finder.finder.businessId).toBe(finders[1].businessId);
    expect(secondOwner(secondIssued)).toMatchObject({reference:second.reference,experimentId:trials[1],paid:false,
      deliveryState:"pending",deliveryAcceptanceState:"pending"});
    await api(servicesPath,{action:"checkout",reference:second.reference,provider:"stripe",approved:true});
    fixture.setCheckoutState(second.reference,true,250000);
    await restartReconcile(second.reference);
    const reversedBeforeRelease=await snapshot(second.token,{SNAPSHOT_BUSINESS:finders[1].businessId});
    expect(reversedBeforeRelease.buyer).toMatchObject({availability:"suspended",version:1,acceptance:"pending"});
    expect(secondOwner(reversedBeforeRelease)).toMatchObject({reference:second.reference,reversed:true,paid:false,
      ready:false,transmittedAt:null,deliveryState:"suspended",deliveryAcceptanceState:"pending"});
    expect((await collect(second.token,"/download")).status).toBe(404);
    expect((await collect(second.token,"/order/accept",{version:1})).status).toBe(404);
    await restartReconcile(second.reference);
    expect((await snapshot(second.token,{SNAPSHOT_BUSINESS:finders[1].businessId})).services.orders)
      .toHaveLength(reversedBeforeRelease.services.orders.length);
    fixture.setCheckoutState(second.reference,true);
    await restartReconcile(second.reference);
    await api("/api/portfolio-scoreboard/independence",{reference:second.reference,
      buyerIdentity:"Second Business fixture buyer",evidence:"Verified separate fixture organization for the second Business",
      independent:true,approved:true,supersedes:null});
    const recoveredSecond=await snapshot(second.token,{SNAPSHOT_BUSINESS:finders[1].businessId});
    expect(recoveredSecond.buyer).toMatchObject({availability:"available",version:1,acceptance:"pending"});
    expect(secondOwner(recoveredSecond)).toMatchObject({reference:second.reference,reversed:false,paid:true,
      ready:true,transmittedAt:null,deliveryAcceptanceState:"pending"});
    expect((await collect(second.token,"/download")).status).toBe(200);
    expect((await collect(second.token,"/order/accept",{version:1})).status).toBe(200);
    const acceptedSecond=await snapshot(second.token,{SNAPSHOT_BUSINESS:finders[1].businessId});
    expect(secondOwner(acceptedSecond)).toMatchObject({reference:second.reference,reversed:false,paid:true,
      deliveryState:"transmitted",deliveryAcceptanceState:"accepted",buyerAcceptance:{version:1,at:expect.any(Number)}});
    await restartReconcile(second.reference);
    const replayedSecond=await snapshot(second.token,{SNAPSHOT_BUSINESS:finders[1].businessId});
    expect(replayedSecond.services.orders.filter((o:{reference:string})=>o.reference===second.reference)).toHaveLength(1);
    expect(secondOwner(replayedSecond)).toMatchObject({buyerAcceptance:secondOwner(acceptedSecond).buyerAcceptance,
      deliveryAcceptanceState:"accepted"});
    expect(replayedSecond.scoreboard.customer).toMatchObject({netCents:500000,refundedCents:0});
    await api(servicesPath,{action:"cost",reference:first.reference,cents:0,evidence:"Fixture delivery costs confirmed",approved:true});
    await reconcile();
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
    const repeatLine=await quote();
    const repeat=await issue("scoped-repeat-accept-0",repeatLine,"city,count\nSydney,3");
    expect(repeat.reference).not.toBe(first.reference);
    const final=await settle(repeat,"Sydney",true);
    expect(final.live.orders).toHaveLength(3);
    expect(final.scoreboard.customer).toMatchObject({netCents:750000,refundedCents:0});
    expect(final.scoreboard.milestones[0]).toMatchObject({days:7,status:"missed",originalCents:500000,correctedCents:500000});
    expect(final.scoreboard.milestones[1]).toMatchObject({days:30,status:"upcoming",originalCents:750000,correctedCents:750000});
    await api(servicesPath,{action:"cost",reference:repeat.reference,cents:0,evidence:"Fixture repeat costs confirmed",approved:true});
    await reconcile();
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
    expect(partial.live.orders).toHaveLength(3);
    expect(partial.live.orders).toContainEqual(expect.objectContaining({cents:250000,refunds:50000}));
    expect(partial.scoreboard.customer).toMatchObject({netCents:700000,refundedCents:50000});
    expect((await (await actualFetch(origin+servicesPath)).json()).retention.links)
      .toContainEqual(expect.objectContaining({reference:repeat.reference,repeatCents:200000}));
    const beforeReversal=partial.services.orders.find((o:{reference:string})=>o.reference===repeat.reference);
    fixture.setCheckoutState(repeat.reference,true,250000);
    await restartReconcile(repeat.reference);
    const reversed=await snapshot(repeat.token);
    expect(reversed.live.orders).toHaveLength(3);
    expect(reversed.scoreboard.customer).toMatchObject({netCents:500000,refundedCents:250000});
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
    expect(month.scoreboard.milestones[0]).toMatchObject({days:7,status:"missed",originalCents:500000,correctedCents:500000});
    expect(month.scoreboard.milestones[1]).toMatchObject({days:30,state:"elapsed",status:"missed",originalCents:500000,correctedCents:500000});
    expect(month.scoreboard.customer).toMatchObject({netCents:500000,refundedCents:250000});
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
