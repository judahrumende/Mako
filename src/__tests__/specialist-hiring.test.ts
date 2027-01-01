import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {it,expect,vi} from "vitest";
import {createConfiguredAgent} from "../local-config.js";
import {businessStackCatalogue} from "../skills/business-stack.js";
import {withFinanceDatabase} from "../manual-finance.js";
import {growthAccounting} from "../growth-accounting.js";
import {growthCostFingerprint} from "../growth-cost-sources.js";
import {recordAuthorizedStaffingEvidence} from "../commerce/authorized-staffing-evidence.js";
import {reconcileVentures,venturePage} from "../commerce/ventures.js";
import {reconcileBaselineTeams} from "../commerce/baseline-roster.js";
import {recordBusinessOperatingEvidence} from "../commerce/team-staffing-assessment.js";
import {reconcileSpecialistHires} from "../commerce/specialist-hiring.js";
import {managedAgents,managedAgentId,provisionManagedAgent,managedHireReconciliation} from "../commerce/managed-agent.js";
import {teamRoster,withCommercialJobs} from "../commerce/team-dispatch.js";
import {dispatchAvailableBusinessWork,businessWorkAllowed,businessWorkClaims} from "../commerce/work-claims.js";
import {qualifyBusinessWork} from "./helpers/qualified-business-work.js";
import {work} from "../agent/worker.js";

function dispatchQualifiedFixtureWork(now:number){
  dispatchAvailableBusinessWork(now);
  for(const team of teamRoster())for(const item of businessWorkClaims(team.businessId))
    for(const agentId of item.eligible)qualifyBusinessWork(agentId,item);
  return dispatchAvailableBusinessWork(now);
}

const gate=vi.hoisted(()=>({enabled:true,publicationFailure:"" as ""|"before"|"after"}));
vi.mock("../local-config.js",async orig=>{
  const real=await orig<typeof import("../local-config.js")>();
  return {...real,createManagedConfiguredAgent:async(...args:Parameters<typeof real.createManagedConfiguredAgent>)=>{
    if(gate.publicationFailure==="before")throw Error("Fixture interrupted before publication.");
    const result=await real.createManagedConfiguredAgent(...args);
    if(gate.publicationFailure==="after")throw Error("Fixture lost publication acknowledgement.");
    return result;
  }};
});
vi.mock("../commerce/commercial-mandate.js",async orig=>({...await orig<typeof import("../commerce/commercial-mandate.js")>(),commercialEnabled:()=>gate.enabled}));
vi.mock("../commerce/growth-service.js",async orig=>({...await orig<typeof import("../commerce/growth-service.js")>(),growthWorkerActive:()=>true}));
vi.mock("../inference/openai-session.js",async orig=>({...await orig<typeof import("../inference/openai-session.js")>(),openAiStatus:()=>({connected:true}),openAiKey:()=>"fixture"}));
vi.mock("../inference/chatgpt-session.js",async orig=>({...await orig<typeof import("../inference/chatgpt-session.js")>(),chatGptStatus:()=>({connected:true})}));

function reconcileFinance(now:number){
  withFinanceDatabase((db,finance)=>{
    finance.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200});
    growthAccounting(db).reconcile({evidence:"Fixture bank review",cashExpensesCents:0,laborCents:0,
      holdsCents:0,otherCommitmentsCents:0,reconciledAt:now,sourceFingerprint:growthCostFingerprint()!,usdRateCents:160});
  });
}

async function setupFleet(now:number){
  const assignment={method:9,plan:1,revision:"v1",procedure:"Manage",lessons:[],workerCapUsdCents:100};
  for(const id of ["chief-of-staff","retail"]){
    const proposal="approved-"+id;
    const dir=await createConfiguredAgent({id,name:id,instructions:"Manage",openRouterKey:"fixture",
    ...(id==="retail"?{businessAssignment:assignment,proposalJobId:proposal}:{})});
    const file=join(dir,"agent.json");
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],
    monthlyLimitNanos:1000000000,unattended:{maxRequestNanos:10000000}}));
    if(id==="retail")withFinanceDatabase(db=>{
    db.exec(`CREATE TABLE worker_approvals(jobId TEXT PRIMARY KEY,agentId TEXT,request TEXT,assignment TEXT,reference TEXT,reserved INTEGER,confirmedAt INTEGER,retiredAt INTEGER);
      CREATE TABLE IF NOT EXISTS growth_worker_commitments(jobId TEXT,agentId TEXT,reference TEXT,amountCents INTEGER,actualCents INTEGER,evidence TEXT,closedAt INTEGER)`);
    const request={id,name:id,instructions:"Manage",provider:"openai",approval:{jobId:proposal,fingerprint:"abc",lessonIds:[],method:9,plan:1}};
    db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,1,NULL)").run(proposal,id,JSON.stringify(request),JSON.stringify(assignment),id);
    db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,160,0,NULL,NULL)").run(proposal,id,id);
    });
  }
  reconcileFinance(now);
  reconcileVentures([{key:"method-9-plan-1-v1",name:"Retail",managerId:"retail",brief:"Stocked goods",
    startedAt:now-1000,exposure:0,netCents:null,pending:false,completed:false,priority:1,evidence:"Verified"}],now);
  const business=(venturePage().items as {id:string}[])[0].id;
  reconcileBaselineTeams(now);
  return business;
}
it("hires one Inventory Manager, runs the dated stock review, and replays without another identity",async()=>{
  const home=mkdtempSync(join(tmpdir(),"specialist-hire-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID","1");
  const now=Date.now();
  try{
    const business=await setupFleet(now);
    const facts={offer:{revision:"offer-1",description:"Stocked goods",fulfilment:"stock" as const},channels:[],commitments:[],access:[],
      needs:[{kind:"stock-tracking" as const,reference:"stock-ledger",revision:"stock-1",observedAt:now-1000,
        dueAt:now+86400000,reason:"Check stock shortage before shipment",result:"Review stock shortages"}]};
    recordAuthorizedStaffingEvidence(business,"retail",0,facts,now);
    const [hire]=await reconcileSpecialistHires(now);
    expect(hire.state).toBe("offered");
    const peer=hire.agentId!;
    expect(managedAgents()).toMatchObject([{id:peer,role:"inventory-manager",state:"active",managerId:"retail"}]);
    expect(teamRoster()).toMatchObject([{managerId:"retail",agentIds:[peer]}]);
    const [claim]=dispatchQualifiedFixtureWork(now);
    expect(claim.claimant).toBe(peer);
    expect(withCommercialJobs(peer,j=>j.get(claim.jobId)?.prompt,true)).toContain(new Date(now+86400000).toISOString());
    expect((await reconcileSpecialistHires(now+1))[0].agentId).toBe(peer);
    expect(dispatchQualifiedFixtureWork(now+1).map(item=>item.jobId)).toEqual([claim.jobId]);
    const fetchSpy=vi.fn(async(input:RequestInfo|URL)=>{
      if(String(input).endsWith("/input_tokens"))return Response.json({input_tokens:40});
      if(!String(input).endsWith("/v1/responses"))throw Error("Unexpected network");
      return new Response(`data: ${JSON.stringify({type:"response.completed",response:{
        id:"fixture-stock",model:"gpt-6-luna",usage:{input_tokens:40,output_tokens:20},
        output:[{type:"message",content:[{type:"output_text",text:"Stock shortage review: reconcile 2 units before shipment."}]}]
      }})}\n\n`,{headers:{"Content-Type":"text/event-stream"}});
    });
    vi.stubGlobal("fetch",fetchSpy);
    expect(await work(peer,true)).toMatchObject({state:"succeeded",jobId:claim.jobId});
    expect(withCommercialJobs(peer,j=>j.get(claim.jobId)?.output,true)).toContain("Stock shortage review");
    recordBusinessOperatingEvidence(business,"retail",1,{...facts,needs:[]},now+2);
    expect(dispatchQualifiedFixtureWork(now+2)).toEqual([]);
    expect(await reconcileSpecialistHires(now+2)).toEqual([]);
    expect(managedAgents()).toHaveLength(1);
  }finally{vi.unstubAllGlobals();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("hires only the eligible specialist for each supported need and never for withdrawn needs",async()=>{
  const home=mkdtempSync(join(tmpdir(),"specialist-matrix-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const now=Date.now();
  try{
    const business=await setupFleet(now);
    const cases=[
      ["audience-plan","marketing",[],{}],["content-assets","content-creator",[],{}],
      ["site-search","seo",["site"],{}],["paid-acquisition","advertising",["paid"],{approved:true}],
      ["referral-channel","partnership-finder",["referral"],{eligible:true}],
      ["supplier-sourcing","supplier-finder",[],{}],["stock-tracking","inventory-manager",[],{}],
      ["purchase","procurement",[],{approved:true}],["technical-defect","developer",[],{}],
      ["visual-design","designer",[],{}],["human-vacancy","recruitment",[],{approved:true}]
    ] as const;
    let revision=0;
    for(const [kind,role,channels,flags] of cases){
      const facts={offer:{revision:"offer-1",description:"Stocked goods",fulfilment:"stock" as const},
        channels:channels.map(kind=>({kind,reference:"channel",revision:"c1",observedAt:now-1000,
          authorized:true,measurable:true})),commitments:[],access:[],
        needs:[{kind,reference:"need-"+kind,revision:"n1",observedAt:now-1000,
          dueAt:now+86400000,reason:"Specific capability needed",result:"Private review",...flags}]};
      recordBusinessOperatingEvidence(business,"retail",revision++,{...facts,needs:[]},now);
      expect(await reconcileSpecialistHires(now)).toEqual([]);
      recordBusinessOperatingEvidence(business,"retail",revision++,facts as Parameters<typeof recordBusinessOperatingEvidence>[3],now);
      const before=managedAgents().length;
      const [result]=await reconcileSpecialistHires(now);
      expect(result).toMatchObject({state:"offered"});
      expect(managedAgents()).toHaveLength(before+1);
      expect(managedAgents().find(a=>a.id===result.agentId)).toMatchObject({role,businessId:business,state:"active"});
    }
    expect(teamRoster()[0].agentIds).toHaveLength(11);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);

it("blocks an unfunded hire without publishing an Agent",async()=>{
  const home=mkdtempSync(join(tmpdir(),"specialist-unfunded-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const now=Date.now();
  try{
    const business=await setupFleet(now);
    withCommercialJobs("retail",(_,db)=>db.prepare(`INSERT INTO provider_usage
      (attempt_id,started_at,purpose,provider,model,status,cost_nanos) VALUES(?,?,?,'openai','fixture','actual',?)`)
      .run("spent",new Date(now).toISOString(),"fixture",990000000));
    reconcileFinance(now);
    recordBusinessOperatingEvidence(business,"retail",0,{
      offer:{revision:"1",description:"Stocked goods",fulfilment:"stock"},channels:[],commitments:[],access:[],
      needs:[{kind:"stock-tracking",reference:"stock",revision:"1",observedAt:now, dueAt:now+1000,
        reason:"Stock shortage",result:"Review shortage"}]
    },now);
    expect((await reconcileSpecialistHires(now))[0]).toMatchObject({state:"blocked"});
    expect(managedAgents()).toMatchObject([{state:"blocked",reason:expect.stringContaining("remaining need 10000000 nanos")}]);
    expect(managedHireReconciliation(business,"retail")).toMatchObject({intents:1,confirmed:0,reservedNanos:0,
      unresolved:[{requestedNanos:20000000,reservedNanos:0}]});
    expect(teamRoster()[0].agentIds).toEqual([]);
    expect(dispatchAvailableBusinessWork(now)).toEqual([]);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("denies queued work as soon as the underlying need is withdrawn",async()=>{
  const home=mkdtempSync(join(tmpdir(),"specialist-withdrawn-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const now=Date.now();
  try{
    const business=await setupFleet(now);
    const facts={offer:{revision:"1",description:"Stocked goods",fulfilment:"stock" as const},
      channels:[],commitments:[],access:[],needs:[{kind:"stock-tracking" as const,reference:"stock",
        revision:"1",observedAt:now,dueAt:now+1000,reason:"Stock shortage",result:"Review shortage"}]};
    recordBusinessOperatingEvidence(business,"retail",0,facts,now);
    await reconcileSpecialistHires(now);
    const [claim]=dispatchQualifiedFixtureWork(now);
    expect(businessWorkAllowed(claim.claimant!,claim.jobId,now)).toBe(true);
    recordBusinessOperatingEvidence(business,"retail",1,{...facts,needs:[]},now+1);
    expect(businessWorkAllowed(claim.claimant!,claim.jobId,now+1)).toBe(false);
    expect(await reconcileSpecialistHires(now+1)).toEqual([]);
    expect(managedAgents()).toHaveLength(1);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("coalesces competing hire intents for the same Business capability",async()=>{
  const home=mkdtempSync(join(tmpdir(),"specialist-coalesce-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const now=Date.now();
  try{
    const business=await setupFleet(now);
    recordBusinessOperatingEvidence(business,"retail",0,{
      offer:{revision:"1",description:"Stocked goods",fulfilment:"stock"},channels:[],commitments:[],access:[],
      needs:[{kind:"stock-tracking",reference:"stock",revision:"1",observedAt:now,dueAt:now+1000,
        reason:"Stock shortage",result:"Review shortage"}]
    },now);
    await reconcileSpecialistHires(now);
    const [first]=managedAgents();
    const origin={kind:"hire" as const,id:"different-review",revision:"different-evidence"};
    const second=await provisionManagedAgent({...first,id:managedAgentId(origin.id),origin},now,()=>true);
    expect(second.id).toBe(first.id);
    expect(managedAgents()).toHaveLength(1);
    expect(teamRoster()[0].agentIds).toEqual([first.id]);
    expect(managedHireReconciliation(business,"retail")).toEqual({
      intents:1,confirmed:1,reservedNanos:20000000,unresolved:[]});
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it.each(["before","after"] as const)("recovers the same funded hire after interruption %s publication",async failure=>{
  const home=mkdtempSync(join(tmpdir(),"specialist-recovery-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const now=Date.now();
  try{
    const business=await setupFleet(now);
    recordBusinessOperatingEvidence(business,"retail",0,{
      offer:{revision:"1",description:"Stocked goods",fulfilment:"stock"},channels:[],commitments:[],access:[],
      needs:[{kind:"stock-tracking",reference:"stock",revision:"1",observedAt:now,dueAt:now+1000,
        reason:"Stock shortage",result:"Review shortage"}]
    },now);
    gate.publicationFailure=failure;
    expect((await reconcileSpecialistHires(now))[0].state).toBe("blocked");
    const [pending]=managedAgents();
    expect(managedHireReconciliation(business,"retail")).toMatchObject({
      intents:1,confirmed:0,reservedNanos:20000000,unresolved:[{id:pending.id}]});
    gate.publicationFailure="";
    expect((await reconcileSpecialistHires(now+1))[0]).toMatchObject({state:"offered",agentId:pending.id});
    expect(managedHireReconciliation(business,"retail")).toEqual({
      intents:1,confirmed:1,reservedNanos:20000000,unresolved:[]});
    const [first]=dispatchQualifiedFixtureWork(now+1);
    const replay=dispatchQualifiedFixtureWork(now+2);
    expect(replay.map(item=>item.jobId)).toEqual([first.jobId]);
  }finally{gate.publicationFailure="";vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("keeps competing roles within the last approved allowance",async()=>{
  const home=mkdtempSync(join(tmpdir(),"specialist-last-slot-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const now=Date.now();
  try{
    const business=await setupFleet(now);
    const generation=(venturePage().items as {generation:number}[])[0].generation;
    withCommercialJobs("retail",(_,db)=>db.prepare(`INSERT INTO provider_usage
      (attempt_id,started_at,purpose,provider,model,status,cost_nanos) VALUES(?,?,?,'openai','fixture','actual',?)`)
      .run("spent",new Date(now).toISOString(),"fixture",980000000));
    reconcileFinance(now);
    const intents=["inventory-manager","developer"].map(role=>{
      const revision=businessStackCatalogue().roles.find(r=>r.role===role)!.revision;
      const origin={kind:"hire" as const,id:"review-"+role,revision:"1"};
      return {id:managedAgentId(origin.id),businessId:business,managerId:"retail",managerGeneration:generation,
        role,revision,maximumCostNanos:20000000,reviewCondition:"Review on change.",origin};
    });
    const raced=await Promise.allSettled(intents.map(i=>provisionManagedAgent(i,now,()=>true)));
    expect(raced[0].status).toBe("fulfilled");
    await provisionManagedAgent(intents[1],now+1,()=>true);
    expect(managedHireReconciliation(business,"retail")).toMatchObject({
      intents:2,confirmed:1,reservedNanos:20000000,
      unresolved:[{role:"developer",reason:expect.stringContaining("remaining need 20000000 nanos"),reservedNanos:0}]});
    expect(teamRoster()[0].agentIds).toEqual([intents[0].id]);
    await expect(provisionManagedAgent(intents[1],now+2,()=>false)).rejects.toThrow("Current Manager authority");
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it.each(["before","after"] as const)("holds uncertain publication and releases only confirmed unused funding %s publication",async failure=>{
  const home=mkdtempSync(join(tmpdir(),"specialist-withdrawal-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const now=Date.now();
  try{
    const business=await setupFleet(now);
    const facts={offer:{revision:"1",description:"Stocked goods",fulfilment:"stock" as const},
      channels:[],commitments:[],access:[],needs:[{kind:"stock-tracking" as const,reference:"stock",
        revision:"1",observedAt:now,dueAt:now+1000,reason:"Stock shortage",result:"Review shortage"}]};
    recordBusinessOperatingEvidence(business,"retail",0,facts,now);
    gate.publicationFailure=failure;
    await reconcileSpecialistHires(now);
    recordBusinessOperatingEvidence(business,"retail",1,{...facts,needs:[]},now+1);
    await reconcileSpecialistHires(now+1);
    await reconcileSpecialistHires(now+2);
    expect(managedHireReconciliation(business,"retail")).toMatchObject(failure==="before"
      ? {intents:1,confirmed:0,reservedNanos:0,unresolved:[]}
      : {intents:1,confirmed:0,reservedNanos:20000000,unresolved:[{state:"blocked"}]});
    gate.publicationFailure="";
    recordBusinessOperatingEvidence(business,"retail",2,facts,now+3);
    expect((await reconcileSpecialistHires(now+3))[0]).toMatchObject({state:"offered"});
    expect(managedHireReconciliation(business,"retail")).toMatchObject({
      confirmed:1,reservedNanos:20000000,unresolved:[]});
  }finally{gate.publicationFailure="";vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("keeps identical needs separate while enforcing the fleet's protected cash",async()=>{
  const home=mkdtempSync(join(tmpdir(),"specialist-fleet-funding-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const now=Date.now();
  try{
    const first=await setupFleet(now);
    const assignment={method:10,plan:1,revision:"v1",procedure:"Manage",lessons:[],workerCapUsdCents:100};
    const dir=await createConfiguredAgent({id:"retail-two",name:"retail",instructions:"Manage",openRouterKey:"fixture",
      businessAssignment:assignment,proposalJobId:"approved-retail-two"});
    const file=join(dir,"agent.json");
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],
      monthlyLimitNanos:1000000000,unattended:{maxRequestNanos:10000000}}));
    withFinanceDatabase((db,finance)=>{
      finance.saveBudget({seedCents:1200,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200});
      const request={id:"retail-two",name:"retail",instructions:"Manage",provider:"openai",
        approval:{jobId:"approved-retail-two",fingerprint:"abc",lessonIds:[],method:10,plan:1}};
      db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,1,NULL)")
        .run("approved-retail-two","retail-two",JSON.stringify(request),JSON.stringify(assignment),"retail-two");
      db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,160,0,NULL,NULL)")
        .run("approved-retail-two","retail-two","retail-two");
      growthAccounting(db).reconcile({evidence:"Fixture bank review",cashExpensesCents:0,laborCents:0,
        holdsCents:0,otherCommitmentsCents:0,reconciledAt:now,sourceFingerprint:growthCostFingerprint()!,usdRateCents:160});
    });
    reconcileVentures([
      {key:"method-9-plan-1-v1",name:"Retail",managerId:"retail",brief:"Stocked goods",startedAt:now-1000,
        exposure:0,netCents:null,pending:false,completed:false,priority:1,evidence:"Verified"},
      {key:"method-10-plan-1-v1",name:"Retail",managerId:"retail-two",brief:"Stocked goods",startedAt:now-1000,
        exposure:0,netCents:null,pending:false,completed:false,priority:1,evidence:"Verified"}
    ],now);
    const second=(venturePage().items as {id:string;managerId:string}[]).find(b=>b.managerId==="retail-two")!.id;
    reconcileBaselineTeams(now);
    const facts={offer:{revision:"1",description:"Stocked goods",fulfilment:"stock" as const},channels:[],
      commitments:[],access:[],needs:[{kind:"stock-tracking" as const,reference:"stock",revision:"1",
        observedAt:now,dueAt:now+1000,reason:"Stock shortage",result:"Review shortage"}]};
    recordAuthorizedStaffingEvidence(first,"retail",0,facts,now);
    recordAuthorizedStaffingEvidence(second,"retail-two",0,facts,now);
    const blocked=await reconcileSpecialistHires(now);
    expect(blocked.filter(r=>r.state==="blocked")).toHaveLength(2);
    expect(managedAgents().filter(a=>a.state==="active")).toEqual([]);
    withFinanceDatabase((db,finance)=>{
      finance.saveBudget({seedCents:1400,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200});
      growthAccounting(db).reconcile({evidence:"Additional verified seed",cashExpensesCents:0,laborCents:0,
        holdsCents:0,otherCommitmentsCents:0,reconciledAt:now+1,sourceFingerprint:growthCostFingerprint()!,usdRateCents:160});
    });
    await Promise.all([reconcileSpecialistHires(now+1),reconcileSpecialistHires(now+1)]);
    await reconcileSpecialistHires(now+2);
    const active=managedAgents().filter(a=>a.state==="active");
    expect(active.map(a=>a.businessId).sort()).toEqual([first,second].sort());
    expect(new Set(active.map(a=>a.id)).size).toBe(2);
    expect(managedHireReconciliation(first,"retail").reservedNanos).toBe(20000000);
    expect(managedHireReconciliation(second,"retail-two").reservedNanos).toBe(20000000);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("rejects the old Manager and resumes the original pending hire under the new Manager",async()=>{
  const home=mkdtempSync(join(tmpdir(),"specialist-handover-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const now=Date.now();
  try{
    const business=await setupFleet(now);
    const facts={offer:{revision:"1",description:"Stocked goods",fulfilment:"stock" as const},
      channels:[],commitments:[],access:[],needs:[{kind:"stock-tracking" as const,reference:"stock",
        revision:"1",observedAt:now,dueAt:now+1000,reason:"Stock shortage",result:"Review shortage"}]};
    recordAuthorizedStaffingEvidence(business,"retail",0,facts,now);
    gate.publicationFailure="before";
    await reconcileSpecialistHires(now);
    const [pending]=managedAgents();
    const assignment={method:9,plan:1,revision:"v1",procedure:"Manage",lessons:[],workerCapUsdCents:100};
    const dir=await createConfiguredAgent({id:"replacement",name:"Replacement",instructions:"Manage",openRouterKey:"fixture",
      businessAssignment:assignment,proposalJobId:"approved-replacement"});
    const file=join(dir,"agent.json");
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],
      monthlyLimitNanos:1000000000,unattended:{maxRequestNanos:10000000}}));
    withFinanceDatabase(db=>{
      db.prepare("UPDATE worker_approvals SET retiredAt=? WHERE agentId='retail'").run(now+1);
      db.prepare("UPDATE growth_worker_commitments SET closedAt=? WHERE agentId='retail'").run(now+1);
      const request={id:"replacement",name:"Replacement",instructions:"Manage",provider:"openai",
        approval:{jobId:"approved-replacement",fingerprint:"abc",lessonIds:[],method:9,plan:1}};
      db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,1,NULL)")
        .run("approved-replacement","replacement",JSON.stringify(request),JSON.stringify(assignment),"replacement");
      db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,160,0,NULL,NULL)")
        .run("approved-replacement","replacement","replacement");
    });
    reconcileVentures([{key:"method-9-plan-1-v1",name:"Retail",managerId:"replacement",brief:"Stocked goods",
      startedAt:now-1000,exposure:0,netCents:null,pending:false,completed:false,priority:1,evidence:"Verified"}],now+1);
    await expect(provisionManagedAgent(pending,now+1,()=>true)).rejects.toThrow("Current Manager authority");
    expect(()=>recordAuthorizedStaffingEvidence(business,"retail",1,facts,now+1)).toThrow();
    expect(recordAuthorizedStaffingEvidence(business,"replacement",0,facts,now+1)).toBe(2);
    gate.publicationFailure="";
    expect((await reconcileSpecialistHires(now+1))[0]).toMatchObject({state:"offered",agentId:pending.id});
    expect(managedAgents()).toMatchObject([{id:pending.id,managerId:"replacement",state:"active"}]);
    expect(managedHireReconciliation(business,"replacement")).toMatchObject({confirmed:1,reservedNanos:20000000});
    expect(()=>managedHireReconciliation(business,"retail")).toThrow();
  }finally{gate.publicationFailure="";vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
