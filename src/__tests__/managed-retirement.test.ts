import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it,vi} from "vitest";
import {createConfiguredAgent} from "../local-config.js";
import {pauseFleet} from "../state/fleet-state.js";
import {growthAccounting} from "../growth-accounting.js";
import {growthCostFingerprint} from "../growth-cost-sources.js";
import {withFinanceDatabase} from "../manual-finance.js";
import {reconcileVentures,venturePage} from "../commerce/ventures.js";
import {recordAuthorizedStaffingEvidence} from "../commerce/authorized-staffing-evidence.js";
import {reconcileBaselineTeams,baselineRoster} from "../commerce/baseline-roster.js";
import {provisionManagedAgent,managedAgentId,managedAgent} from "../commerce/managed-agent.js";
import {cloneRequests,cloneWorkload} from "../commerce/clone-requests.js";
import {cloneDecisions} from "../commerce/clone-decisions.js";
import {provisionApprovedClone,reconcileCloneProvisioning} from "../commerce/clone-provisioning.js";
import {businessWorkMember,withCommercialJobs} from "../commerce/team-dispatch.js";
import {offerBusinessWork,dispatchBusinessWork,businessWorkClaims,withdrawBusinessWork,startBusinessWork,beginBusinessEffect} from "../commerce/work-claims.js";
import {managedCapacityAllowsAdmission,beginManagedDrain,readManagedDrain,proposeManagedRetirement,decideManagedRetirement,executeManagedRetirement,reconcileManagedDrains,proposeManagedHandover,acknowledgeManagedHandover} from "../commerce/managed-retirement.js";

vi.mock("../commerce/commercial-mandate.js",async orig=>({...await orig<typeof import("../commerce/commercial-mandate.js")>(),commercialEnabled:()=>true}));
vi.mock("../commerce/growth-service.js",async orig=>({...await orig<typeof import("../commerce/growth-service.js")>(),growthWorkerActive:()=>true}));
vi.mock("../inference/openai-session.js",async orig=>({...await orig<typeof import("../inference/openai-session.js")>(),openAiStatus:()=>({connected:true}),openAiKey:()=>"fixture"}));

vi.mock("../inference/chatgpt-session.js",async orig=>({...await orig<typeof import("../inference/chatgpt-session.js")>(),chatGptStatus:()=>({connected:true})}));

const week=7*86400000;
async function fleet(now:number){
  const home=mkdtempSync(join(tmpdir(),"managed-drain-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID","1");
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
      db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,?,0,NULL,NULL)").run(proposal,id,id,160);
    });
  }
  withFinanceDatabase((db,f)=>{
    f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200});
    growthAccounting(db).reconcile({evidence:"Fixture bank review",cashExpensesCents:0,laborCents:0,holdsCents:0,
      otherCommitmentsCents:0,reconciledAt:now,sourceFingerprint:growthCostFingerprint()!,usdRateCents:160});
  });
  reconcileVentures([{key:"method-9-plan-1-v1",name:"Retail",managerId:"retail",brief:"Stocked goods",
    startedAt:now-1000,exposure:0,netCents:null,pending:false,completed:false,priority:1,evidence:"Verified"}],now);
  const business=(venturePage().items as {id:string}[])[0].id;
  reconcileBaselineTeams(now);
  const peer=await provisionManagedAgent({id:managedAgentId("hire"),businessId:business,managerId:"retail",
    managerGeneration:1,role:"inventory-manager",revision:"business-stack-1",maximumCostNanos:10000000,
    reviewCondition:"Review demand",origin:{kind:"hire",id:"hire",revision:"r1"}},now,()=>true);
  expect(peer).toMatchObject({state:"active",reason:null});
  recordAuthorizedStaffingEvidence(business,"retail",0,{offer:{revision:"offer-1",description:"Stocked goods",
    fulfilment:"stock"},channels:[],commitments:[],access:[],needs:[]},now);
  return {business,peer:peer.id,close:()=>{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}};
}

it("drains a funded hire without removing baseline coverage and requires a sustained review",async()=>{
  const now=Date.now();
  const {business,peer,close}=await fleet(now);
  try{
    beginManagedDrain("retail",business,peer,now);
    expect(managedCapacityAllowsAdmission(business,peer)).toBe(false);
    expect(readManagedDrain("retail",business,peer)?.state).toBe("draining");
    offerBusinessWork("retail",{businessId:business,subject:{kind:"review",id:"one"},action:"review",
      revision:"r1",eligible:[peer],prompt:"Review stock",dueAt:now});
    expect(dispatchBusinessWork(business,peer,now)).toBeUndefined();
    expect(()=>proposeManagedRetirement("retail",business,peer,now+1)).toThrow();
    expect(()=>decideManagedRetirement("retail",business,peer,"retire",now+1)).toThrow();
    expect(baselineRoster(business)).toHaveLength(6);
    expect(businessWorkMember(business,peer)).toBe(true);
    expect(managedAgent(peer)?.state).toBe("active");
  }finally{close();}
},30000);

it("preserves a retained Agent and retires only after a sustained Chief review",async()=>{
  const now=Date.now();
  const {business,peer,close}=await fleet(now);
  try{
    const review=(start:number)=>{
      for(let day=1;day<=7;day++)reconcileManagedDrains(start+day*86400000);
      return start+week;
    };
    beginManagedDrain("retail",business,peer,now);
    const first=review(now);
    proposeManagedRetirement("retail",business,peer,first);
    expect(()=>decideManagedRetirement("retail",business,peer,"retire",first)).toThrow();
    expect(decideManagedRetirement("chief-of-staff",business,peer,"retain",first).state).toBe("retained");
    expect(managedCapacityAllowsAdmission(business,peer)).toBe(true);
    beginManagedDrain("retail",business,peer,first+1);
    const second=review(first+1);
    proposeManagedRetirement("retail",business,peer,second);
    decideManagedRetirement("chief-of-staff",business,peer,"retire",second);
    expect((await executeManagedRetirement("retail",business,peer,second)).state).toBe("retired");
    expect((await executeManagedRetirement("retail",business,peer,second+1)).state).toBe("retired");
    expect(managedAgent(peer)?.state).toBe("retired");
    expect(businessWorkMember(business,peer)).toBe(false);
    expect(baselineRoster(business)).toHaveLength(6);
  }finally{close();}
},30000);

it("transfers a ready customer case only after successor acknowledgement",async()=>{
  const now=Date.now();
  const {business,peer,close}=await fleet(now);
  try{
    const successor=await provisionManagedAgent({id:managedAgentId("successor"),businessId:business,managerId:"retail",
      managerGeneration:1,role:"inventory-manager",revision:"business-stack-1",maximumCostNanos:10000000,
      reviewCondition:"Review demand",origin:{kind:"clone",id:"successor",revision:"r1"}},now,()=>true);
    expect(successor.state).toBe("active");
    const subject={kind:"order",id:"order-1"};
    const work=offerBusinessWork("retail",{businessId:business,subject,action:"review",revision:"r1",
      eligible:[peer,successor.id],ownerId:peer,prompt:"Review order",dueAt:now});
    beginManagedDrain("retail",business,peer,now);
    const transfer=proposeManagedHandover("retail",business,peer,successor.id,subject,now);
    expect(dispatchBusinessWork(business,peer,now)).toBeUndefined();
    expect(()=>acknowledgeManagedHandover(peer,business,transfer,now)).toThrow();
    acknowledgeManagedHandover(successor.id,business,transfer,now);
    acknowledgeManagedHandover(successor.id,business,transfer,now);
    const claim=dispatchBusinessWork(business,successor.id,now)!;
    expect(claim).toMatchObject({key:work.key,effectId:work.effectId,claimant:successor.id});
    expect(dispatchBusinessWork(business,peer,now)).toBeUndefined();
  }finally{close();}
},30000);

it("retires a confirmed clone without replaying its publication or rehearsal",async()=>{
  const now=Date.now();
  const {business,peer,close}=await fleet(now);
  try{
    vi.spyOn(Date,"now").mockReturnValue(now-2000);
    withCommercialJobs(peer,j=>j.enqueueOnce("sample","Private completed work"));
    const sample=withCommercialJobs(peer,j=>j.claim(now-2000,now+5000,false,"sample"))!;
    vi.spyOn(Date,"now").mockReturnValue(now-1000);
    withCommercialJobs(peer,j=>j.complete(sample,"Verified"));
    const units=withCommercialJobs(peer,j=>Array.from({length:8},(_,i)=>{
      const id="pending-"+i;j.enqueueOnce(id,"Private review");
      return {id,ownerId:peer,kind:"review",dueAt:now+5000,estimateMs:1000,independent:true,blocker:null,arrivedAt:now-1000};
    }));
    const scope={businessId:business,requesterId:peer,role:"inventory-manager"};
    cloneWorkload.recordPlan("retail",scope,{units:[{id:"sample",ownerId:peer,kind:"review",dueAt:now+5000,
      estimateMs:1000,independent:true,blocker:null,arrivedAt:now-3000},...units],
      capacity:[{businessId:business,agentId:peer,role:scope.role,start:now-2000,end:now+1000,
        observedAt:now-1000,source:"Reviewed shift",kind:"active",unavailable:[],commitments:[]}]});
    vi.restoreAllMocks();
    const request=cloneRequests.submit(peer,scope,now)!;
    expect(cloneDecisions.decide("retail",business,request.id,now).state).toBe("approved");
    expect((await provisionApprovedClone("retail",business,request.id,now)).state).toBe("active");
    const clone=managedAgentId(request.id);
    const rehearsal=businessWorkClaims(business).find(w=>w.subject.kind==="clone-rehearsal")!;
    withdrawBusinessWork("retail",rehearsal,"Rehearsal no longer needed",now);
    beginManagedDrain("retail",business,clone,now);
    for(let day=1;day<=7;day++)reconcileManagedDrains(now+day*86400000);
    proposeManagedRetirement("retail",business,clone,now+week);
    decideManagedRetirement("chief-of-staff",business,clone,"retire",now+week);
    expect((await executeManagedRetirement("retail",business,clone,now+week)).state).toBe("retired");
    expect(await reconcileCloneProvisioning(now+week)).toMatchObject([{state:"active",peerId:clone}]);
    expect(managedAgent(clone)?.state).toBe("retired");
    expect(businessWorkMember(business,clone)).toBe(false);
    expect(baselineRoster(business)).toHaveLength(6);
  }finally{vi.restoreAllMocks();close();}
},30000);

it("restarts the review after a pause and restores the same peer when demand returns",async()=>{
  const now=Date.now();
  const {business,peer,close}=await fleet(now);
  try{
    beginManagedDrain("retail",business,peer,now);
    pauseFleet(true);
    reconcileManagedDrains(now+86400000);
    expect(readManagedDrain("retail",business,peer)?.snapshot.paused).toBe(true);
    pauseFleet(false);
    reconcileManagedDrains(now+2*86400000);
    expect(readManagedDrain("retail",business,peer)?.startedAt).toBe(now+2*86400000);
    offerBusinessWork("retail",{businessId:business,subject:{kind:"review",id:"returned"},action:"review",
      revision:"r1",eligible:[peer],prompt:"Review stock",dueAt:now+2*86400000});
    reconcileManagedDrains(now+2*86400000+1);
    expect(readManagedDrain("retail",business,peer)?.state).toBe("retained");
    expect(managedCapacityAllowsAdmission(business,peer)).toBe(true);
    expect(dispatchBusinessWork(business,peer,now+2*86400000+1)?.claimant).toBe(peer);
  }finally{pauseFleet(false);close();}
},30000);

it("keeps an ambiguous effect and its owner until reconciliation",async()=>{
  const now=Date.now();
  const {business,peer,close}=await fleet(now);
  try{
    const subject={kind:"order",id:"uncertain"};
    offerBusinessWork("retail",{businessId:business,subject,action:"review",revision:"r1",
      eligible:[peer],ownerId:peer,prompt:"Review order",dueAt:now});
    const claim=dispatchBusinessWork(business,peer,now)!;
    startBusinessWork(peer,claim.jobId,now+1);
    beginBusinessEffect(claim,now+2,{provider:"fixture",account:"private",operationId:"order-1",reservationId:null});
    beginManagedDrain("retail",business,peer,now+3);
    for(let day=1;day<=7;day++)reconcileManagedDrains(now+3+day*86400000);
    const drain=readManagedDrain("retail",business,peer)!;
    expect(drain.snapshot.obligations.join(" ")).toContain(claim.effectId);
    expect(drain.snapshot.owner).toBe("retail");
    expect(()=>proposeManagedRetirement("retail",business,peer,now+3+week)).toThrow();
    expect(managedAgent(peer)?.state).toBe("active");
  }finally{close();}
},30000);

it("measures three days of actual undated queue growth without a recorded plan",async()=>{
  const now=Date.now();
  const {business,peer,close}=await fleet(now);
  const day=86400000;
  const clock=vi.spyOn(Date,"now");
  try{
    for(let d=3;d>=1;d--){
      const at=now-d*day+1000;
      clock.mockReturnValue(at);
      for(let i=0;i<2;i++)offerBusinessWork("retail",{businessId:business,
        subject:{kind:"stock-review",id:`${d}-${i}`},action:"stock-review",revision:"r1",
        eligible:[peer],prompt:"Review stock",dueAt:null});
      const claim=dispatchBusinessWork(business,peer,at)!;
      startBusinessWork(peer,claim.jobId,at);
      const job=withCommercialJobs(peer,j=>j.claim(at,at+10000,false,claim.jobId))!;
      clock.mockReturnValue(at+100);
      withCommercialJobs(peer,j=>j.complete(job,"Verified"));
      const {completeBusinessWork}=await import("../commerce/work-claims.js");
      completeBusinessWork(claim,"Verified",at+100);
      const next=dispatchBusinessWork(business,peer,at+101)!;
      startBusinessWork(peer,next.jobId,at+101);
      const second=withCommercialJobs(peer,j=>j.claim(at+101,at+10000,false,next.jobId))!;
      withCommercialJobs(peer,j=>j.complete(second,"Verified"));
      completeBusinessWork(next,"Verified",at+102);
      clock.mockReturnValue(at+103);
      offerBusinessWork("retail",{businessId:business,subject:{kind:"stock-review",id:`extra-${d}`},
        action:"stock-review",revision:"r1",eligible:[peer],prompt:"Review stock",dueAt:null});
    }
    clock.mockReturnValue(now);
    const result=cloneWorkload.read(peer,{businessId:business,requesterId:peer,role:"inventory-manager"},now);
    expect(result.growth.map(w=>[w.arrivals,w.completions])).toEqual([[3,2],[3,2],[3,2]]);
    expect(result.sustained).toBe(true);
    expect(result.recommendation).toBe("review-growth");
  }finally{vi.restoreAllMocks();close();}
},30000);

it("restores a draining clone from scoped demand and hands over a safe case on successor dispatch after restart",async()=>{
  const now=Date.now();
  const {business,peer,close}=await fleet(now);
  try{
    const clone=await provisionManagedAgent({id:managedAgentId("clone-lifecycle"),businessId:business,managerId:"retail",
      managerGeneration:1,role:"inventory-manager",revision:"business-stack-1",maximumCostNanos:10000000,
      reviewCondition:"Review demand",origin:{kind:"clone",id:"clone-lifecycle",revision:"r1"}},now,()=>true);
    expect(clone.state).toBe("active");
    beginManagedDrain("retail",business,clone.id,now);
    const {reconcileManagedCapacity}=await import("../commerce/managed-retirement.js");
    for(let i=0;i<2;i++)offerBusinessWork("retail",{businessId:business,
      subject:{kind:"stock-review",id:"demand-"+i},action:"review",revision:"r1",
      eligible:[peer],prompt:"Review stock",dueAt:now+10000});
    await reconcileManagedCapacity(now+1);
    expect(readManagedDrain("retail",business,clone.id)?.state).toBe("retained");
    expect(managedCapacityAllowsAdmission(business,clone.id)).toBe(true);
    for(const w of businessWorkClaims(business).filter(w=>w.subject.kind==="stock-review"))
      withdrawBusinessWork("retail",w,"Demand resolved",now+2);
    const subject={kind:"order",id:"owned-order"};
    const work=offerBusinessWork("retail",{businessId:business,subject,action:"review",revision:"r1",
      eligible:[clone.id],ownerId:clone.id,prompt:"Review order",dueAt:now+10000});
    beginManagedDrain("retail",business,clone.id,now+3);
    expect(()=>proposeManagedHandover("retail",business,clone.id,"retail",subject,now+3)).toThrow();
    await reconcileManagedCapacity(now+4);
    expect(dispatchBusinessWork(business,clone.id,now+5)).toBeUndefined();
    expect(businessWorkClaims(business).find(w=>w.key===work.key)?.eligible).toEqual([clone.id]);
    await reconcileManagedCapacity(now+6);
    const claim=dispatchBusinessWork(business,peer,now+7);
    expect(claim).toMatchObject({key:work.key,effectId:work.effectId,claimant:peer});
    expect(dispatchBusinessWork(business,clone.id,now+8)).toBeUndefined();
  }finally{close();}
},30000);
