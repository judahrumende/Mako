import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it,vi} from "vitest";
import {createConfiguredAgent} from "../local-config.js";
import * as localConfig from "../local-config.js";
import {withFinanceDatabase} from "../manual-finance.js";
import {growthAccounting} from "../growth-accounting.js";
import {growthCostFingerprint} from "../growth-cost-sources.js";
import {reconcileVentures,venturePage} from "../commerce/ventures.js";
import {reconcileBaselineTeams} from "../commerce/baseline-roster.js";
import {cloneRequests,cloneWorkload} from "../commerce/clone-requests.js";
import {cloneDecisions} from "../commerce/clone-decisions.js";
import {provisionApprovedClone,reconcileCloneProvisioning} from "../commerce/clone-provisioning.js";
import * as managed from "../commerce/managed-agent.js";
import {businessWorkMember,withCommercialJobs} from "../commerce/team-dispatch.js";
import {dispatchAvailableBusinessWork,dispatchBusinessWork,offerBusinessWork,startBusinessWork,completeBusinessWork,businessWorkClaims} from "../commerce/work-claims.js";
import {pauseFleet} from "../state/fleet-state.js";
import {work} from "../agent/worker.js";

vi.mock("../commerce/commercial-mandate.js",async orig=>({...await orig<typeof import("../commerce/commercial-mandate.js")>(),commercialEnabled:()=>true}));
vi.mock("../commerce/growth-service.js",async orig=>({...await orig<typeof import("../commerce/growth-service.js")>(),growthWorkerActive:()=>true}));
vi.mock("../inference/openai-session.js",async orig=>({...await orig<typeof import("../inference/openai-session.js")>(),openAiStatus:()=>({connected:true}),openAiKey:()=>"fixture"}));
vi.mock("../inference/chatgpt-session.js",async orig=>({...await orig<typeof import("../inference/chatgpt-session.js")>(),chatGptStatus:()=>({connected:true})}));

async function fleet(now:number,cap=100){
  const assignment={method:9,plan:1,revision:"v1",procedure:"Manage",lessons:[],workerCapUsdCents:cap};
  for(const id of ["chief-of-staff","retail"]){
    const proposal="approved-"+id;
    const dir=await createConfiguredAgent({id,name:id,instructions:"Manage",openRouterKey:"fixture",
      ...(id==="retail"?{businessAssignment:assignment,proposalJobId:proposal}:{})});
    const file=join(dir,"agent.json");
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],
      monthlyLimitNanos:cap*10000000,unattended:{maxRequestNanos:10000000}}));
    if(id==="retail")withFinanceDatabase(db=>{
      db.exec(`CREATE TABLE worker_approvals(jobId TEXT PRIMARY KEY,agentId TEXT,request TEXT,assignment TEXT,reference TEXT,reserved INTEGER,confirmedAt INTEGER,retiredAt INTEGER);
        CREATE TABLE IF NOT EXISTS growth_worker_commitments(jobId TEXT,agentId TEXT,reference TEXT,amountCents INTEGER,actualCents INTEGER,evidence TEXT,closedAt INTEGER)`);
      const request={id,name:id,instructions:"Manage",provider:"openai",approval:{jobId:proposal,fingerprint:"abc",lessonIds:[],method:9,plan:1}};
      db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,1,NULL)").run(proposal,id,JSON.stringify(request),JSON.stringify(assignment),id);
      db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,?,0,NULL,NULL)").run(proposal,id,id,Math.ceil(cap*1.6));
    });
  }
  reconcileVentures([{key:"method-9-plan-1-v1",name:"Retail",managerId:"retail",brief:"Stocked goods",
    startedAt:now-1000,exposure:0,netCents:null,pending:false,completed:false,priority:1,evidence:"Verified"}],now);
  const business=(venturePage().items as {id:string}[])[0].id;
  reconcileBaselineTeams(now);
  withFinanceDatabase((db,f)=>{
    f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200});
    growthAccounting(db).reconcile({evidence:"Fixture bank review",cashExpensesCents:0,laborCents:0,holdsCents:0,
      otherCommitmentsCents:0,reconciledAt:now,sourceFingerprint:growthCostFingerprint()!,usdRateCents:160});
  });
  const source=await managed.provisionManagedAgent({id:managed.managedAgentId("source-hire"),
    businessId:business,managerId:"retail",managerGeneration:1,role:"delivery-coordinator",revision:"business-stack-1",
    maximumCostNanos:10000000,reviewCondition:"Review source",origin:{kind:"hire",id:"source-hire",revision:"r1"}},now,()=>true);
  expect(source.state).toBe("active");
  return {business,source:source.id};
}

function workload(business:string,source:string,role:string,now:number){
  vi.spyOn(Date,"now").mockReturnValue(now-2000);
  withCommercialJobs(source,j=>j.enqueueOnce("sample","Private completed work"));
  const sample=withCommercialJobs(source,j=>j.claim(now-2000,now+5000,false,"sample"))!;
  vi.spyOn(Date,"now").mockReturnValue(now-1000);
  withCommercialJobs(source,j=>j.complete(sample,"Verified"));
  const units=withCommercialJobs(source,j=>Array.from({length:8},(_,i)=>{
    const id="pending-"+i;j.enqueueOnce(id,"Private review");
    return {id,ownerId:source,kind:"review",dueAt:now+5000,estimateMs:1000,independent:true,blocker:null,arrivedAt:now-1000};
  }));
  const scope={businessId:business,requesterId:source,role};
  cloneWorkload.recordPlan("retail",scope,{units:[{id:"sample",ownerId:source,kind:"review",
    dueAt:now+5000,estimateMs:1000,independent:true,blocker:null,arrivedAt:now-3000},...units],
    capacity:[{businessId:business,agentId:source,role,start:now-2000,end:now+1000,observedAt:now-1000,
      source:"Reviewed shift",kind:"active",unavailable:[],commitments:[]}]});
  vi.restoreAllMocks();
  return scope;
}

it("recovers the original independently funded peer and offers one private rehearsal",async()=>{
  const home=mkdtempSync(join(tmpdir(),"clone-provision-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID","1");
  const now=Date.now();
  try{
    const {business,source}=await fleet(now);
    const scope=workload(business,source,"delivery-coordinator",now);
    const assessment=cloneWorkload.read(source,scope,now);
    expect(assessment.recommendation,JSON.stringify(assessment)).toBe("clone");
    const request=cloneRequests.submit(source,scope,now)!;
    expect(cloneDecisions.decide("retail",business,request.id,now)).toMatchObject({state:"approved"});
    pauseFleet(true);
    expect(await provisionApprovedClone("retail",business,request.id,now)).toMatchObject({state:"blocked"});
    expect(managed.managedAgents()).toHaveLength(1);
    pauseFleet(false);
    const real=managed.provisionManagedAgent;
    const attempt=vi.spyOn(managed,"provisionManagedAgent").mockRejectedValueOnce(Error("Interrupted before publication"))
      .mockImplementationOnce(async(...args)=>{await real(...args);throw Error("Interrupted before acknowledgement");});
    expect(await provisionApprovedClone("retail",business,request.id,now)).toMatchObject({state:"blocked"});
    expect(await provisionApprovedClone("retail",business,request.id,now)).toMatchObject({state:"blocked"});
    attempt.mockRestore();
    const recovered=await reconcileCloneProvisioning(now);
    const peer=managed.managedAgentId(request.id);
    expect(recovered).toMatchObject([{state:"active",peerId:peer}]);
    expect(managed.managedAgents()).toHaveLength(2);
    expect(businessWorkMember(business,peer)).toBe(true);
    expect(businessWorkMember("other-business",peer)).toBe(false);
    expect(()=>offerBusinessWork("retail",{businessId:"other-business",subject:{kind:"review",id:"x"},
      action:"review",revision:"r1",eligible:[peer],prompt:"Private",dueAt:now})).toThrow();
    const claims=dispatchAvailableBusinessWork(now);
    expect(claims).toHaveLength(1);
    expect(claims[0].claimant).toBe(peer);
    expect(await reconcileCloneProvisioning(now)).toMatchObject([{state:"active",peerId:peer}]);
    expect(dispatchAvailableBusinessWork(now)).toEqual([]);
    vi.stubGlobal("fetch",vi.fn(async(input:RequestInfo|URL)=>{
      if(String(input).endsWith("/input_tokens"))return Response.json({input_tokens:40});
      if(!String(input).endsWith("/v1/responses"))throw Error("Unexpected network");
      return new Response(`data: ${JSON.stringify({type:"response.completed",response:{
        id:"fixture-clone",model:"gpt-6-luna",usage:{input_tokens:40,output_tokens:20},
        output:[{type:"message",content:[{type:"output_text",text:"Private rehearsal completed."}]}]}})}\n\n`,
        {headers:{"Content-Type":"text/event-stream"}});
    }));
    expect(await work(peer,true)).toMatchObject({state:"succeeded",jobId:claims[0].jobId});
    expect(withCommercialJobs(peer,j=>j.get(claims[0].jobId)?.output,true)).toContain("Private rehearsal completed");
    expect(withCommercialJobs(source,j=>j.get("pending-0")?.state,true)).toBe("queued");
  }finally{vi.restoreAllMocks();vi.unstubAllGlobals();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);

it("releases an expired allocation only when publication is confirmed absent",async()=>{
  const home=mkdtempSync(join(tmpdir(),"clone-expiry-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID","1");
  const now=Date.now();
  try{
    const {business,source}=await fleet(now,2);
    const scope=workload(business,source,"delivery-coordinator",now);
    const request=cloneRequests.submit(source,scope,now)!;
    expect(cloneDecisions.decide("retail",business,request.id,now).state).toBe("approved");
    vi.spyOn(localConfig,"createManagedConfiguredAgent").mockRejectedValueOnce(Error("Publication interrupted"));
    expect(await provisionApprovedClone("retail",business,request.id,now)).toMatchObject({state:"blocked"});
    const peer=managed.managedAgentId(request.id);
    expect(managed.managedAgent(peer)).toMatchObject({state:"blocked"});
    expect(await provisionApprovedClone("retail",business,request.id,now+3600001)).toMatchObject({state:"expired"});
    const replacement=await managed.provisionManagedAgent({id:managed.managedAgentId("replacement"),
      businessId:business,managerId:"retail",managerGeneration:1,role:"inventory-manager",
      revision:"business-stack-1",maximumCostNanos:10000000,reviewCondition:"Review source",
      origin:{kind:"hire",id:"replacement",revision:"r1"}},now+3600001,()=>true);
    expect(replacement.state).toBe("active");
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);

it("reserves the last affordable peer for only one approval and replays the same decision",async()=>{
  const home=mkdtempSync(join(tmpdir(),"clone-last-slot-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID","1");
  const now=Date.now();
  try{
    const {business,source}=await fleet(now,3);
    const other=await managed.provisionManagedAgent({id:managed.managedAgentId("other-hire"),
      businessId:business,managerId:"retail",managerGeneration:1,role:"inventory-manager",
      revision:"business-stack-1",maximumCostNanos:10000000,reviewCondition:"Review source",
      origin:{kind:"hire",id:"other-hire",revision:"r1"}},now,()=>true);
    expect(other.state).toBe("active");
    const scopes=[workload(business,source,"delivery-coordinator",now),
      workload(business,other.id,"inventory-manager",now)];
    const requests=scopes.map(s=>cloneRequests.submit(s.requesterId,s,now)!);
    const decisions=await Promise.all(requests.map(async r=>cloneDecisions.decide("retail",business,r.id,now)));
    expect(decisions.map(r=>r.state)).toEqual(["approved","declined"]);
    expect(cloneDecisions.decide("retail",business,requests[0].id,now)).toEqual(decisions[0]);
    expect(await provisionApprovedClone("retail",business,requests[0].id,now)).toMatchObject({state:"active"});
    expect(managed.managedAgents()).toHaveLength(3);
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);

it("automatically provisions a peer from measured queue demand and divides forty results",async()=>{
  const home=mkdtempSync(join(tmpdir(),"clone-queue-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID","1");
  const now=Date.now()+60000;
  try{
    const {business,source}=await fleet(now);
    const scope={businessId:business,requesterId:source,role:"delivery-coordinator"};
    const offer=(id:string,dueAt:number)=>offerBusinessWork("retail",{businessId:business,
      subject:{kind:"review",id},action:"review",revision:"v1",eligible:[source],
      prompt:"Review independent private item "+id,dueAt});
    let clock=now-100000;
    const timer=vi.spyOn(Date,"now").mockImplementation(()=>clock);
    function begin(agent:string){
      const claim=dispatchBusinessWork(business,agent,clock);
      if(!claim)return;
      startBusinessWork(agent,claim.jobId,clock);
      const job=withCommercialJobs(agent,j=>j.claim(clock,clock+60000,false,claim.jobId))!;
      return {agent,claim,job};
    }
    function end(run:NonNullable<ReturnType<typeof begin>>){
      withCommercialJobs(run.agent,j=>j.complete(run.job,run.claim.subject.id));
      completeBusinessWork(run.claim,run.claim.subject.id,clock);
    }
    for(let i=0;i<40;i++)offerBusinessWork("retail",{businessId:business,
      subject:{kind:"serial-check",id:"serial-"+i},action:"serial-review",revision:"v1",
      eligible:[source],prompt:"Review private serial item.",dueAt:now+5000});
    const serialStart=clock;
    for(let i=0;i<40;i++){
      const run=begin(source)!;
      clock+=1000;
      end(run);
    }
    const serialElapsed=clock-serialStart;
    clock=now-20000;
    timer.mockImplementation(()=>clock);
    offer("sample",now+5000);
    const sample=dispatchBusinessWork(business,source,now-20000)!;
    startBusinessWork(source,sample.jobId,now-20000);
    const sampleJob=withCommercialJobs(source,j=>j.claim(now-20000,now+60000,false,sample.jobId))!;
    clock=now-10000;
    withCommercialJobs(source,j=>j.complete(sampleJob,"Measured"));
    completeBusinessWork(sample,"Measured",now-10000);
    clock=now;
    const ids=Array.from({length:40},(_,i)=>"unit-"+i);
    ids.forEach(id=>offer(id,now+5000));
    const before=cloneWorkload.read(source,scope,now);
    expect(before.recommendation,JSON.stringify(before)).toBe("clone");
    cloneDecisions.reconcile(now);
    const request=cloneRequests.listForManager("retail",business).find(r=>r.state==="approved")!;
    expect(request).toBeTruthy();
    const result=await provisionApprovedClone("retail",business,request.id,now);
    expect(result.state).toBe("active");
    const peer=result.peerId!;
    const after=cloneWorkload.read(source,scope,now);
    expect(after.windows[0].totalMs).toBeGreaterThan(before.windows[0].totalMs);
    const parallelStart=clock;
    for(let i=0;i<42;i++){
      const a=begin(source),b=begin(peer);
      if(!a&&!b)break;
      clock+=1000;
      if(a)end(a);
      if(b)end(b);
    }
    expect(clock-parallelStart).toBeLessThan(serialElapsed);
    const results=businessWorkClaims(business).filter(w=>w.subject.kind==="review"&&w.subject.id!=="sample");
    expect(results).toHaveLength(40);
    expect(results.every(w=>w.state==="completed")).toBe(true);
    expect(results.map(w=>w.output).sort()).toEqual([...ids].sort());
    expect(new Set(results.map(w=>w.claimant))).toEqual(new Set([source,peer]));
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},60000);
