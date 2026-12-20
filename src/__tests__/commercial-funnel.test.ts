import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach,expect,it,vi} from "vitest";
import {commercialAcceptedOrderReferences,readCommercialFunnel,readCommercialFunnelPage,readScopedCommercialFunnel,managerCommercialFunnel} from "../commerce/commercial-funnel.js";

afterEach(()=>{vi.unstubAllEnvs();});
it("reports an unconfigured fleet without inventing evidence and denies unknown Managers",()=>{
  const home=mkdtempSync(join(tmpdir(),"funnel-empty-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    expect(readCommercialFunnel()).toEqual({availability:"available",cohorts:[]});
    expect(()=>managerCommercialFunnel("other","manager")).toThrow();
  }finally{rmSync(home,{recursive:true,force:true});}
});

import {operationStore} from "../commerce/commercial-mandate.js";
import {withSales} from "../sales-store.js";
import {createHash} from "node:crypto";
import Database from "better-sqlite3";
import * as salesStore from "../sales-store.js";

const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
function seed(){
  const now=Date.now(),home=mkdtempSync(join(tmpdir(),"funnel-evidence-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  operationStore(true,db=>{
    db.exec(`CREATE TABLE ventures(id TEXT,managerId TEXT,state TEXT);
      CREATE TABLE customer_finders(businessId TEXT,managerId TEXT);
      CREATE TABLE acquisition_observations(event TEXT,business TEXT,buyer TEXT,sourceId TEXT,at INTEGER,relevant INTEGER);
      CREATE TABLE portfolio_buyers(id TEXT,review INTEGER,suppressed INTEGER,owner TEXT);
      CREATE TABLE portfolio_buyer_keys(key TEXT,buyer TEXT);
      CREATE TABLE finder_qualification_sources(businessId TEXT,buyer TEXT,source TEXT,observedAt INTEGER,evidence TEXT);
      INSERT INTO ventures VALUES('b1','m1','active'),('b2','m2','active');
      INSERT INTO customer_finders VALUES('b1','m1'),('b2','m2');
      INSERT INTO portfolio_buyers VALUES('buyer1',0,0,'b1'),('buyer2',0,0,'b2');`);
    for(const [business,buyer,email] of [["b1","buyer1","one@example.org"],["b2","buyer2","two@example.org"]]){
      const p={identity:email,source:"request",observedAt:now-1000,fit:"Fit",need:"CSV",contact:"allowed",
        sourceKind:"request",offerId:"csv-cleanup",fitEvidence:"supported"};
      db.prepare("INSERT INTO acquisition_observations VALUES(?,?,?,?,?,1)").run(hash(JSON.stringify([business,buyer,p.source,p.observedAt,null])),business,buyer,"requests",now-1000);
      db.prepare("INSERT INTO portfolio_buyer_keys VALUES(?,?)").run(hash("email:"+email),buyer);
      db.prepare("INSERT INTO finder_qualification_sources VALUES(?,?,?,?,?)").run(business,buyer,"request",now-1000,JSON.stringify(p));
    }
  });
  withSales(db=>{
    db.exec(`CREATE TABLE communication_effects(id TEXT,businessId TEXT,recipient TEXT,spec TEXT,
      state TEXT,claimedAt INTEGER,receipt TEXT);
      CREATE TABLE communication_inbound(account TEXT,id TEXT,threadId TEXT,"from" TEXT,receivedAt INTEGER);`);
    const spec={businessId:"b1",seller:"seller@example.org",recipient:"one@example.org",offerId:"csv-cleanup",messageClass:"introduction"};
    db.prepare("INSERT INTO communication_effects VALUES(?,?,?,?,?,?,?)")
      .run("effect","b1","one@example.org",JSON.stringify(spec),"sent",now-500,JSON.stringify({id:"sent",threadId:"thread"}));
  });
  return {home,now};
}
it("measures a permitted no-reply cohort without assigning another Business's contact",()=>{
  const {home,now}=seed();
  try{
    const a=managerCommercialFunnel("b1","m1",now)[0], b=managerCommercialFunnel("b2","m2",now)[0];
    const count=(c:typeof a,n:string)=>c.stages.find(s=>s.name===n)?.count;
    expect(count(a,"eligible exposure")).toBe(1);
    expect(count(a,"engagement")).toBe(0);
    expect(a.conversionObservedAt).toBe(now-500);
    expect(b.conversionObservedAt).toBeNull();
    expect(a.bottleneck.stage).toBe("engagement");
    expect(count(b,"eligible exposure")).toBe(0);
    expect(b.bottleneck.stage).toBe("eligible exposure");
    expect(()=>managerCommercialFunnel("b1","m2",now)).toThrow();
  }finally{rmSync(home,{recursive:true,force:true});}
});

it("keeps the latest exposure time while preserving the first exposure for conversion",()=>{
  const {home,now}=seed();
  try{
    withSales(db=>{
      const original=db.prepare("SELECT spec,receipt FROM communication_effects WHERE id='effect'").get() as {spec:string;receipt:string};
      db.prepare("INSERT INTO communication_effects VALUES(?,?,?,?,?,?,?)")
        .run("later","b1","one@example.org",original.spec,"sent",now-100,original.receipt);
    });
    const cohort=managerCommercialFunnel("b1","m1",now)[0];
    expect(cohort.conversionObservedAt).toBe(now-100);
    expect(cohort.conversion).toEqual({exposed:1,paid:0});
  }finally{rmSync(home,{recursive:true,force:true});}
});

import {recordVerifiedCustomerPayment} from "../commerce/customer-payment-ledger.js";

it("separates an accepted unpaid quote from a paid order with failed delivery",async()=>{
  const {home,now}=seed();
  vi.useFakeTimers();
  vi.setSystemTime(now-200);
  try{
    operationStore(true,db=>{
      db.exec(`CREATE TABLE discovery_trial_bindings(businessId TEXT,trialId INTEGER,serviceId TEXT,enabled INTEGER,approvedAt INTEGER);
        CREATE TABLE introduction_sellers(seq INTEGER PRIMARY KEY,businessId TEXT,body TEXT);
        INSERT INTO discovery_trial_bindings VALUES('b1',2,'csv-cleanup',1,${now-2000});`);
      db.prepare("INSERT INTO introduction_sellers VALUES(1,'b1',?)")
        .run(JSON.stringify({businessId:"b1",copyId:"copy",seller:"seller@example.org",offerId:"csv-cleanup",enabled:1,revision:1}));
    });
    const proposal={messageId:"quote",revision:1,leadId:"lead",experimentId:2,serviceId:"csv-cleanup",
      brand:"North",recipient:"one@example.org",currency:"AUD",priceCents:4900,seller:{abn:"51824753556"}};
    withSales(db=>{
      db.exec(`CREATE TABLE business_copies(id TEXT,brand TEXT,template TEXT);
        CREATE TABLE business_inboxes(copyId TEXT,account TEXT);
        INSERT INTO business_copies VALUES('copy','North','csv-cleanup');
        INSERT INTO business_inboxes VALUES('copy','seller@example.org');
        CREATE TABLE service_quotes(messageId TEXT,experimentId INTEGER,serviceId TEXT,priceCents INTEGER);
        CREATE TABLE service_proposals(messageId TEXT,revision INTEGER,terms TEXT);
        CREATE TABLE service_orders(reference TEXT,leadId TEXT,replyId TEXT,messageId TEXT,experimentId INTEGER,
          serviceId TEXT,priceCents INTEGER,issuedAt INTEGER,gstCents INTEGER,transmittedAt INTEGER,review INTEGER);
        CREATE TABLE accepted_proposals(reference TEXT,messageId TEXT,replyId TEXT,terms TEXT,acceptedAt INTEGER);`);
      db.prepare("INSERT INTO sales_leads(id,organization,sourceUrl,evidence,discoveredAt,stage,email) VALUES ('lead','Fixture','https://example.org/lead','fit',?,'qualified','one@example.org')").run(now-900);
      db.prepare("INSERT INTO sales_messages(id,leadId,subject,body,state,createdAt,sentAt) VALUES ('quote','lead','Quote','Terms','sent',?,?)").run(now-800,now-700);
      db.prepare("INSERT INTO service_quotes VALUES('quote',2,'csv-cleanup',4900)").run();
      db.prepare("INSERT INTO service_proposals VALUES('quote',1,?)").run(JSON.stringify(proposal));
      db.prepare("INSERT INTO service_orders VALUES('order','lead','reply','quote',2,'csv-cleanup',4900,?,0,NULL,1)").run(now-600);
      db.prepare("INSERT INTO accepted_proposals VALUES('order','quote','reply',?,?)").run(JSON.stringify(proposal),now-600);
    });
    const count=(name:string)=>managerCommercialFunnel("b1","m1",Date.now())[0].stages.find(s=>s.name===name)?.count;
    expect(count("accepted quote")).toBe(1);
    expect(count("payment")).toBe(0);
    expect(managerCommercialFunnel("b1","m1",Date.now())[0].bottleneck.stage).toBe("payment");
    const terms={reference:"order",business:"North",cohort:"2",sellerAbn:"51824753556",currency:"AUD" as const,amountCents:4900};
    await recordVerifiedCustomerPayment({provider:"fixture",verify:async()=>({
      terms,source:{reference:"order",sellerAbn:terms.sellerAbn,currency:"AUD",amountCents:4900},
      paymentId:"payment",eventId:"held",revision:1,paidAt:now-400,mode:"live",independent:false,
      state:"held",capturedCents:4900,refundedCents:0,reversedCents:0,feeCents:100
    })},"held");
    expect(count("pending payment")).toBe(1);
    expect(count("payment")).toBe(0);
    expect(managerCommercialFunnel("b1","m1",Date.now())[0].financial.taxCents).toBeNull();
    vi.setSystemTime(now-100);
    await recordVerifiedCustomerPayment({provider:"fixture",verify:async()=>({
      terms,source:{reference:"order",sellerAbn:terms.sellerAbn,currency:"AUD",amountCents:4900},
      paymentId:"payment",eventId:"event",revision:2,paidAt:now-400,mode:"live",independent:true,
      state:"settled",capturedCents:4900,refundedCents:0,reversedCents:0,feeCents:100
    })},"event");
    expect(count("payment")).toBe(1);
    expect(count("delivery")).toBe(0);
    const result=managerCommercialFunnel("b1","m1",Date.now())[0];
    expect(result.bottleneck.stage).toBe("delivery");
    expect(result.receipts.netCents).toBe(4900);
    expect(result.conversion).toEqual({exposed:1,paid:1});
    expect(result.stages.find(s=>s.name==="profitability")?.count).toBeNull();
    vi.setSystemTime(now);
    // Transport completion alone does not establish acceptance.
    withSales(db=>db.prepare("UPDATE service_orders SET transmittedAt=?,review=0 WHERE reference='order'").run(now-50));
    expect(count("delivery")).toBe(0);
    withSales(db=>{
      db.exec("CREATE TABLE service_delivery_acceptances(reference TEXT,acceptedAt INTEGER)");
      db.prepare("INSERT INTO service_delivery_acceptances VALUES('order',?)").run(now-10);
    });
    expect(count("delivery")).toBe(1);
    operationStore(true,db=>{
      db.exec(`CREATE TABLE service_costs(id INTEGER PRIMARY KEY,reference TEXT,cents INTEGER,evidence TEXT,at INTEGER);
        INSERT INTO service_costs VALUES(1,'order',700,'fixture',${now});
        CREATE TABLE discovery_attempts(sourceId TEXT,cost INTEGER,state TEXT,businessId TEXT,createdAt INTEGER);
        INSERT INTO discovery_attempts VALUES('requests',300,'failed','b1',${now-1000});`);
    });
    const financial=managerCommercialFunnel("b1","m1",Date.now())[0].financial;
    expect(financial).toMatchObject({currency:"AUD",acquisitionCents:300,orderCostCents:700,
      feeCents:100,taxCents:0,contributionBeforeSharedCents:3800});
    expect(financial.settlement).toMatchObject({observations:1,minMs:400,maxMs:400});
    await recordVerifiedCustomerPayment({provider:"fixture",verify:async()=>({
      terms,source:{reference:"order",sellerAbn:terms.sellerAbn,currency:"AUD",amountCents:4900},
      paymentId:"payment",eventId:"refund",revision:3,paidAt:now-400,mode:"live",independent:true,
      state:"refunded",capturedCents:4900,refundedCents:4900,reversedCents:0,feeCents:100
    })},"refund");
    expect(count("payment")).toBe(0);
    expect(count("refunds")).toBe(1);
    expect(managerCommercialFunnel("b1","m1",Date.now())[0].receipts.netCents).toBe(0);
    expect(managerCommercialFunnel("b1","m1",Date.now())[0].financial).toMatchObject({
      acquisitionCents:300,orderCostCents:700,feeCents:100,contributionBeforeSharedCents:-1100,
      settlement:{observations:0,minMs:null,maxMs:null}});
    expect(managerCommercialFunnel("b1","m1",Date.now())[0].costs.attributableCents).toBe(1100);
  }finally{vi.useRealTimers();rmSync(home,{recursive:true,force:true});}
});

it("counts current recipient permission separately from research and deduplicates buyers",()=>{
  const {home,now}=seed();
  try{
    operationStore(true,db=>{
      db.exec(`CREATE TABLE introduction_sellers(seq INTEGER PRIMARY KEY,businessId TEXT,body TEXT);
        CREATE TABLE introduction_permissions(seq INTEGER PRIMARY KEY,businessId TEXT,buyerId TEXT,body TEXT);`);
      const seller={businessId:"b1",copyId:"copy",seller:"seller@example.org",offerId:"csv-cleanup",enabled:1,revision:2};
      db.prepare("INSERT INTO introduction_sellers VALUES(1,'b1',?)").run(JSON.stringify(seller));
      const permission={businessId:"b1",buyerId:"buyer1",offerId:"csv-cleanup",recipient:"one@example.org",
        evidence:"Confirmed recipient permission",expiresAt:now+60000,revision:1,enabled:1,sellerRevision:2};
      db.prepare("INSERT INTO introduction_permissions VALUES(1,'b1','buyer1',?)").run(JSON.stringify(permission));
      // A second observation of the same buyer and a withdrawn permission do not add buyers.
      db.prepare("INSERT INTO acquisition_observations VALUES(?,?,?,?,?,1)").run("duplicate","b1","buyer1","requests",now-100);
      db.prepare("INSERT INTO introduction_permissions VALUES(2,'b1','buyer1',?)")
        .run(JSON.stringify({...permission,revision:2,enabled:0}));
    });
    const count=(business:string,manager:string,name:string)=>managerCommercialFunnel(business,manager,now)[0]
      .stages.find(s=>s.name===name)?.count;
    expect(count("b1","m1","discovery")).toBe(1);
    expect(count("b1","m1","permission")).toBe(0);
    expect(count("b2","m2","permission")).toBe(0);
    operationStore(true,db=>{
      const p=JSON.parse((db.prepare("SELECT body FROM introduction_permissions WHERE seq=1").get() as {body:string}).body);
      db.prepare("INSERT INTO introduction_permissions VALUES(3,'b1','buyer1',?)").run(JSON.stringify({...p,revision:3}));
    });
    expect(count("b1","m1","permission")).toBe(1);
    expect(managerCommercialFunnel("b1","m1",now)[0].evidenceStrength).toBe("inconclusive");
  }finally{rmSync(home,{recursive:true,force:true});}
});

import {readCommercialFeasibility,readCommercialFeasibilityPage,readCommercialFeasibilityDetail,recordPlanningEvidence} from "../commerce/commercial-feasibility.js";
import {readCommercialProofProjection} from "../commerce/commercial-proof-projection.js";
import {evaluateDecision} from "../commerce/commercial-decisions.js";
import {createServer} from "node:http";
import {commercialProofRoute} from "../dashboard/commercial-proof-route.js";
import {runCommercialDecisions,readCommercialDecisions} from "../commerce/commercial-decisions.js";
import {decideOperation} from "../commerce/commercial-mandate.js";
import {createConfiguredAgent,setUnattended} from "../local-config.js";
import {privateWrite} from "../inference/chatgpt-session.js";
import {withFinance} from "../manual-finance.js";
import {readFileSync,writeFileSync} from "node:fs";

it("uses only scoped accepted USD orders and current owner observations for a planning scenario",async()=>{
  const {home,now}=seed();
  try{
    operationStore(true,db=>{
      db.exec(`CREATE TABLE discovery_trial_bindings(businessId TEXT,trialId INTEGER,serviceId TEXT,enabled INTEGER,approvedAt INTEGER);
        CREATE TABLE introduction_sellers(seq INTEGER PRIMARY KEY,businessId TEXT,body TEXT);
        CREATE TABLE commercial_launch(id INTEGER PRIMARY KEY,at INTEGER,revision INTEGER);
        INSERT INTO commercial_launch VALUES(1,${now-3600000},1);
        INSERT INTO discovery_trial_bindings VALUES('b1',2,'csv-cleanup',1,${now-2000}),('b2',2,'csv-cleanup',1,${now-2000});`);
      for(const [i,b] of [[1,"b1"],[2,"b2"]] as const)
        db.prepare("INSERT INTO introduction_sellers VALUES(?,?,?)")
          .run(i,b,JSON.stringify({businessId:b,copyId:"copy"+i,seller:"seller"+i,offerId:"csv-cleanup",enabled:1,revision:1}));
      db.prepare("INSERT INTO operation VALUES(1,?,0,1,'fixture',NULL,NULL)").run(now-3600000);
    });
    withSales(db=>{
      db.exec(`CREATE TABLE business_copies(id TEXT,brand TEXT,template TEXT);
        CREATE TABLE business_inboxes(copyId TEXT,account TEXT);
        INSERT INTO business_copies VALUES('copy1','North','csv-cleanup'),('copy2','South','csv-cleanup');
        INSERT INTO business_inboxes VALUES('copy1','seller1'),('copy2','seller2');
        CREATE TABLE service_quotes(messageId TEXT,experimentId INTEGER,serviceId TEXT,priceCents INTEGER);
        CREATE TABLE service_proposals(messageId TEXT,revision INTEGER,terms TEXT);
        CREATE TABLE service_orders(reference TEXT,leadId TEXT,replyId TEXT,messageId TEXT,experimentId INTEGER,
          serviceId TEXT,priceCents INTEGER,issuedAt INTEGER,gstCents INTEGER,transmittedAt INTEGER,review INTEGER);
        CREATE TABLE accepted_proposals(reference TEXT,messageId TEXT,replyId TEXT,terms TEXT,acceptedAt INTEGER);`);
      for(const [i,brand,email,price] of [[1,"North","one@example.org",250000],[2,"South","two@example.org",10000]] as const){
        const lead="lead"+i,quote="quote"+i,order="order"+i;
        const p={messageId:quote,revision:1,leadId:lead,experimentId:2,serviceId:"csv-cleanup",
          brand,recipient:email,currency:"USD",priceCents:price};
        db.prepare("INSERT INTO sales_leads(id,organization,sourceUrl,evidence,discoveredAt,stage,email) VALUES (?,'Fixture',?,'fit',?,'qualified',?)")
          .run(lead,"https://example.org/lead"+i,now-900,email);
        db.prepare("INSERT INTO sales_messages(id,leadId,subject,body,state,createdAt,sentAt) VALUES (?,?,'Quote','Terms','sent',?,?)")
          .run(quote,lead,now-800,now-700);
        db.prepare("INSERT INTO service_quotes VALUES(?,2,'csv-cleanup',?)").run(quote,price);
        db.prepare("INSERT INTO service_proposals VALUES(?,1,?)").run(quote,JSON.stringify(p));
        db.prepare("INSERT INTO service_orders VALUES(?,?,?, ?,2,'csv-cleanup',?,?,0,NULL,1)")
          .run(order,lead,"reply"+i,quote,price,now-600);
        db.prepare("INSERT INTO accepted_proposals VALUES(?,?,?,?,?)").run(order,quote,"reply"+i,JSON.stringify(p),now-500);
      }
    });
    withSales(db=>db.prepare("UPDATE service_orders SET review=0").run());
    expect(commercialAcceptedOrderReferences("b1","m1",now)).toEqual(["order1"]);
    expect(commercialAcceptedOrderReferences("b2","m2",now)).toEqual(["order2"]);
    expect(()=>commercialAcceptedOrderReferences("b1","m2",now)).toThrow();
    withSales(db=>db.prepare("UPDATE service_orders SET review=1").run());
    const terms={reference:"order1",business:"North",cohort:"2",sellerAbn:"51824753556",currency:"USD" as const,amountCents:250000};
    await recordVerifiedCustomerPayment({provider:"fixture",verify:async()=>({
      terms,source:{reference:"order1",sellerAbn:terms.sellerAbn,currency:"USD",amountCents:250000},
      paymentId:"pay1",eventId:"event1",revision:1,paidAt:now-100,mode:"live",independent:true,
      state:"settled",capturedCents:250000,refundedCents:0,reversedCents:0,feeCents:100
    })},"event1");
    let at=Date.now();
    const first=readCommercialFeasibility(at).cohorts.find(c=>c.businessId==="b1")!;
    const second=readCommercialFeasibility(at).cohorts.find(c=>c.businessId==="b2")!;
    expect(first.scenario.evidence.priceUsdCents?.value).toBe(250000);
    expect(second.scenario.evidence.priceUsdCents?.value).toBe(10000);
    const scope=first.planningScope!;
    const e=(value:number)=>({value,source:"Owner capacity and permission register",observedAt:at});
    const evidence={reachableBuyers:e(20),deliverySlots:e(3),settlementDelayMs:e(1000)};
    expect(()=>recordPlanningEvidence({...scope,businessId:"wrong"},evidence,at)).toThrow();
    expect(()=>recordPlanningEvidence(scope,{...evidence,reachableBuyers:e(Number.MAX_SAFE_INTEGER)},at)).toThrow();
    expect(()=>recordPlanningEvidence(scope,{...evidence,deliverySlots:e(Number.MAX_SAFE_INTEGER)},at)).toThrow();
    expect(()=>recordPlanningEvidence(scope,{...evidence,deliverySlots:{...e(3),observedAt:at-30*86400000}},at)).toThrow();
    expect(()=>recordPlanningEvidence(scope,{...evidence,deliverySlots:{...e(3),observedAt:at+1}},at)).toThrow();
    const server=createServer((request,response)=>{
      void commercialProofRoute({request,response,pathname:"/api/commercial-proof/feasibility",searchParams:new URLSearchParams()})
        .catch(()=>{response.writeHead(500);response.end();});
    });
    await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
    const address=server.address();
    if(!address || typeof address==="string")throw Error("No local address");
    const origin="http://127.0.0.1:"+address.port;
    const post=(confirmed:boolean,local:boolean)=>fetch(origin+"/api/commercial-proof/feasibility",{
      method:"POST",headers:{"Content-Type":"application/json",...(local?{Origin:origin}:{})},
      body:JSON.stringify({scope,evidence,confirmed})
    });
    try{
      expect((await post(true,false)).status).toBe(403);
      expect((await post(false,true)).status).toBe(400);
      const overflow=await fetch(origin+"/api/commercial-proof/feasibility",{
        method:"POST",headers:{"Content-Type":"application/json",Origin:origin},
        body:JSON.stringify({scope,evidence:{...evidence,reachableBuyers:e(Number.MAX_SAFE_INTEGER),
          deliverySlots:e(Number.MAX_SAFE_INTEGER)},confirmed:true})
      });
      expect(overflow.status).toBe(400);
      const recovered=await fetch(origin+"/api/commercial-proof/feasibility");
      expect(recovered.status).toBe(200);
      expect((await recovered.json()).cohorts.find((c:{businessId:string})=>c.businessId==="b1").scenario.ceilingCents).toBeNull();
      expect((await post(true,true)).status).toBe(200);
    }finally{await new Promise<void>(r=>server.close(()=>r()));}
    at=Date.now();
    // One observed conversion supports three additional orders, limited by delivery slots.
    const saved=readCommercialFeasibility(at).cohorts.find(c=>c.businessId==="b1")!;
    expect(saved.scenario.ceilingCents).toBe(750000);
    recordPlanningEvidence(scope,{...evidence,deliverySlots:e(2)},at);
    // The scheduler must persist the scoped capacity test in its daily experiment.
    withSales(db=>{
      db.exec("ALTER TABLE service_orders ADD COLUMN downloadedAt INTEGER; ALTER TABLE service_orders ADD COLUMN output TEXT");
    });
    const dir=await createConfiguredAgent({id:"chief-of-staff",name:"Chief",instructions:"Review",openRouterKey:"fixture"});
    const file=join(dir,"agent.json");
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],unattended:false}));
    setUnattended(dir,{monthlyLimitNanos:100000000,maxRequestNanos:2000000});
    privateWrite("openai-connection.json",JSON.stringify({key:"fixture",checkedAt:at}));
    withFinance(f=>f.saveBank({name:"Fixture",bsb:"123456",accountNumber:"123456789"}));
    withFinance(f=>f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200}));
    decideOperation(true,1,true,at);
    runCommercialDecisions(at);
    const experiment=readCommercialDecisions().latest.experiments.find((e:{businessId:string})=>e.businessId==="b1");
    expect(experiment).toMatchObject({variable:"pause offer",test:"Pause new offers for the affected Business while reviewing the failed delivery. Preserve existing obligations."});
    const fullFunnel=readCommercialFunnel(at);
    const pageFunnel=readCommercialFunnelPage(1,1,at);
    expect(pageFunnel.total).toBe(fullFunnel.cohorts.length);
    expect(pageFunnel.cohorts).toEqual(fullFunnel.cohorts.slice(1,2));
    const fullFeasibility=readCommercialFeasibility(at);
    const pageFeasibility=readCommercialFeasibilityPage(1,1,at);
    expect(pageFeasibility.total).toBe(fullFeasibility.cohorts.length);
    expect(pageFeasibility.cohorts).toEqual(fullFeasibility.cohorts.slice(1,2));
    expect(readScopedCommercialFunnel(scope,at).cohorts)
      .toEqual(fullFunnel.cohorts.filter(c=>c.businessId===scope.businessId && c.trialId===scope.trialId && c.source===scope.source));
    const projection=readCommercialProofProjection(at);
    const decision=evaluateDecision({launch:now-3600000,now:at,netCents:projection.score.customer.netCents,
      refundCents:null,reversedCents:null,bank:null,unknowns:[],backlog:null,credibleBuys:0,
      capacityCents:null,days:[],cohorts:projection.funnel.cohorts,
      milestones:projection.score.milestones,feasibility:projection.feasibility});
    expect(readCommercialFeasibilityDetail(scope,at)?.scenario.ceilingCents).toBe(500000);
    expect(decision.pivots.find(p=>p.businessId==="b1")?.feasibility)
      .toEqual(readCommercialFeasibilityDetail(scope,at)?.scenario);
    expect(decision.pivots.find(p=>p.businessId==="b1")?.feasibility?.shortfallCents).toBe(250000);
    expect(decision.warnings).toContain("A scoped conditional scenario falls short of the target. Review its limiting factor and next test.");
    expect(readCommercialFeasibilityDetail({...scope,source:"wrong"},at)).toBeNull();
    expect(readCommercialFeasibilityDetail({...scope,deadline:scope.deadline+1},at)).toBeNull();
    recordPlanningEvidence(scope,evidence,at);
    expect(readCommercialFeasibility(at).cohorts.find(c=>c.businessId==="b2")!.scenario.ceilingCents).toBeNull();
    expect(readCommercialFeasibility(at+30*86400000).cohorts.every(c=>c.scenario.ceilingCents===null)).toBe(true);
    recordPlanningEvidence(scope,{...evidence,deliverySlots:null},at);
    expect(readCommercialFeasibility(at).cohorts.find(c=>c.businessId==="b1")!.scenario.ceilingCents).toBeNull();
    // A price revision can make previously representable counts too large.
    // Reject the new snapshot before it reaches the store.
    recordPlanningEvidence(scope,{...evidence,deliverySlots:{...e(3),observedAt:at-30*86400000+1}},at);
    const stale=readCommercialFeasibilityDetail(scope,at+2)!;
    expect(stale.evidenceStates.deliverySlots).toBe("stale");
    expect(stale.scenario.ceilingCents).toBeNull();
    recordPlanningEvidence(scope,evidence,at);
    const largePrice=4_000_000_000_000_000;
    withSales(db=>{
      db.prepare("UPDATE service_quotes SET priceCents=? WHERE messageId='quote1'").run(largePrice);
      db.prepare("UPDATE service_orders SET priceCents=? WHERE reference='order1'").run(largePrice);
      db.prepare("UPDATE service_proposals SET terms=json_set(terms,'$.priceCents',?) WHERE messageId='quote1'").run(largePrice);
      db.prepare("UPDATE accepted_proposals SET terms=json_set(terms,'$.priceCents',?) WHERE reference='order1'").run(largePrice);
      db.prepare("UPDATE customer_adapter_events SET payload=json_set(payload,'$.terms.amountCents',?,'$.capturedCents',?) WHERE reference='order1'")
        .run(largePrice,largePrice);
    });
    expect(()=>recordPlanningEvidence(scope,{...evidence,reachableBuyers:e(1000),deliverySlots:e(1000)},at)).toThrow();
    const revised=readCommercialFeasibility(at).cohorts.find(c=>c.businessId==="b1")!.scenario;
    expect(revised.ceilingCents).toBeNull();
    expect(revised.missing).toContain("scenario amount within safe range");
    withSales(db=>{
      db.prepare("UPDATE service_proposals SET terms=json_set(terms,'$.currency','AUD') WHERE messageId='quote1'").run();
      db.prepare("UPDATE accepted_proposals SET terms=json_set(terms,'$.currency','AUD') WHERE reference='order1'").run();
    });
    const mismatched=readCommercialFeasibilityDetail(scope,at)!;
    expect(mismatched.evidenceStates.priceUsdCents).toBe("currency-mismatched");
    expect(mismatched.scenario.ceilingCents).toBeNull();
  }finally{rmSync(home,{recursive:true,force:true});}
});


it("pages identities in one batch and only projects selected buyers and Sales evidence",()=>{
  const {home,now}=seed();
  const prepare=vi.spyOn(Database.prototype,"prepare");
  const sales=vi.spyOn(salesStore,"readSales");
  try{
    operationStore(true,db=>{
      const venture=db.prepare("INSERT INTO ventures VALUES(?,?,'active')");
      const finder=db.prepare("INSERT INTO customer_finders VALUES(?,?)");
      const buyer=db.prepare("INSERT INTO portfolio_buyers VALUES(?,0,0,?)");
      const observation=db.prepare("INSERT INTO acquisition_observations VALUES(?,?,?,?,?,1)");
      const source=db.prepare("INSERT INTO finder_qualification_sources VALUES(?,?,?,?,?)");
      const insert=(business:string,id:string,sourceId:string)=>{
        const p={identity:id,source:"request",observedAt:now-1000,offerId:"csv-cleanup",
          sourceKind:"request",fitEvidence:"supported",contact:"allowed",fit:"Fit",need:"CSV"};
        buyer.run(id,business);
        observation.run(hash(JSON.stringify([business,id,p.source,p.observedAt,null])),business,id,sourceId,now-1000);
        source.run(business,id,p.source,p.observedAt,JSON.stringify(p));
      };
      for(let i=0;i<150;i++){
        const b="zz"+String(i).padStart(3,"0");
        venture.run(b,b);finder.run(b,b);insert(b,"buyer-"+b,"requests");
      }
      for(let i=0;i<100;i++)insert("b1","a"+String(i).padStart(3,"0"),"source-"+String(i).padStart(3,"0"));
    });
    prepare.mockClear();sales.mockClear();
    const page=readCommercialFunnelPage(0,1,now);
    expect(page.availability).toBe("available");
    expect(page.total).toBe(252);
    expect(page.cohorts).toHaveLength(1);
    expect(page.cohorts[0]).toMatchObject({businessId:"b1",source:"source-000"});
    const sql=prepare.mock.calls.map(([q])=>String(q));
    expect(sql.filter(q=>q.includes("GROUP BY business,cohortTrial,sourceId"))).toHaveLength(1);
    expect(sql.filter(q=>q.includes("SELECT buyer,sourceId,at,evidence"))).toHaveLength(1);
    expect(sql.filter(q=>q.includes("SELECT recipient,spec,claimedAt,receipt"))).toHaveLength(1);
    expect(sales).toHaveBeenCalledTimes(1);
    const next=readCommercialFunnelPage(100,2,now);
    expect(next.cohorts.map(c=>[c.businessId,c.source])).toEqual([["b1","requests"],["b2","requests"]]);
    sales.mockClear();
    expect(readCommercialFunnel(now).cohorts).toHaveLength(252);
    expect(sales).toHaveBeenCalledTimes(1);
  }finally{prepare.mockRestore();sales.mockRestore();rmSync(home,{recursive:true,force:true});}
});
