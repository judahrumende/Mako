import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it,vi} from "vitest";
import Database from "better-sqlite3";
import {createConfiguredAgent,stateFile} from "../local-config.js";
import {agentDirectory} from "../fleet-paths.js";
import {pauseFleet} from "../state/fleet-state.js";
import {growthAccounting} from "../growth-accounting.js";
import {growthCostFingerprint} from "../growth-cost-sources.js";
import {withFinanceDatabase} from "../manual-finance.js";
import {reconcileVentures,venturePage} from "../commerce/ventures.js";
import {recordAuthorizedStaffingEvidence} from "../commerce/authorized-staffing-evidence.js";
import {reconcileBaselineTeams,baselineRoster} from "../commerce/baseline-roster.js";
import {provisionManagedAgent,managedAgentId,managedAgent} from "../commerce/managed-agent.js";
import {operationStore} from "../commerce/commercial-mandate.js";
import {cloneRequests,cloneWorkload} from "../commerce/clone-requests.js";
import {cloneDecisions} from "../commerce/clone-decisions.js";
import {provisionApprovedClone,reconcileCloneProvisioning} from "../commerce/clone-provisioning.js";
import {businessWorkMember,withCommercialJobs} from "../commerce/team-dispatch.js";
import {offerBusinessWork as persistBusinessWork,dispatchBusinessWork,businessWorkClaims,withdrawBusinessWork,startBusinessWork,beginBusinessEffect} from "../commerce/work-claims.js";
import {offerQualifiedBusinessWork,qualifyBusinessWork} from "./helpers/qualified-business-work.js";
import {managedCapacityAllowsAdmission,beginManagedDrain,readManagedDrain,proposeManagedRetirement,decideManagedRetirement,executeManagedRetirement,reconcileManagedDrains,proposeManagedHandover,acknowledgeManagedHandover} from "../commerce/managed-retirement.js";

vi.mock("../commerce/commercial-mandate.js",async orig=>({...await orig<typeof import("../commerce/commercial-mandate.js")>(),commercialEnabled:()=>true}));
vi.mock("../commerce/growth-service.js",async orig=>({...await orig<typeof import("../commerce/growth-service.js")>(),growthWorkerActive:()=>true}));
vi.mock("../inference/openai-session.js",async orig=>({...await orig<typeof import("../inference/openai-session.js")>(),openAiStatus:()=>({connected:true}),openAiKey:()=>"fixture"}));

vi.mock("../inference/chatgpt-session.js",async orig=>({...await orig<typeof import("../inference/chatgpt-session.js")>(),chatGptStatus:()=>({connected:true})}));

function offerBusinessWork(managerId:string,workOffer:Parameters<typeof persistBusinessWork>[1]){
  return offerQualifiedBusinessWork(managerId,workOffer);
}

const week=7*86400000;
function afterProcessRestart(source:string){
  return execFileSync(process.execPath,["--import","tsx","--input-type=module","-e",source],
    {cwd:process.cwd(),encoding:"utf8",env:{...process.env,ARCHIPELAGO_ALLOW_PAID:"0"}}).trim();
}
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
    const restarted=JSON.parse(afterProcessRestart(`import {readManagedDrain} from "./src/commerce/managed-retirement.ts";
      console.log(JSON.stringify(readManagedDrain("retail",${JSON.stringify(business)},${JSON.stringify(peer)})));`));
    expect(restarted).toMatchObject({state:"draining",agentId:peer,businessId:business});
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
    withCommercialJobs(peer,jobs=>jobs.enqueueOnce("history-before-retirement","Completed historical Job"));
    const historyAt=Date.now();
    const historical=withCommercialJobs(peer,jobs=>jobs.claim(historyAt,historyAt+5000,false,"history-before-retirement"))!;
    withCommercialJobs(peer,jobs=>jobs.complete(historical,"Verified before Retirement"));
    withCommercialJobs(peer,(_jobs,db)=>db.prepare(`INSERT INTO provider_usage
      (attempt_id,started_at,purpose,provider,model,status,cost_nanos)
      VALUES('confirmed-before-retirement',?,'fixture','openai','fixture','actual',12345)`)
      .run(new Date(now).toISOString()));
    const initialAllocation=operationStore(false,db=>db.prepare(
      "SELECT ceiling FROM managed_allocations WHERE agent=?").pluck().get(peer));
    expect(initialAllocation).toBeGreaterThan(12345);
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
    expect(operationStore(false,db=>db.prepare("SELECT ceiling FROM managed_allocations WHERE agent=?")
      .pluck().get(peer))).toBe(12345);
    const retiredStore=new Database(stateFile(agentDirectory(peer)),{readonly:true,fileMustExist:true});
    try{
      expect(retiredStore.prepare("SELECT state FROM agent_jobs WHERE id=?").pluck()
        .get("history-before-retirement")).toBe("succeeded");
    }finally{retiredStore.close();}
    const restarted=JSON.parse(afterProcessRestart(`import {reconcileManagedDrains,readManagedDrain} from
      "./src/commerce/managed-retirement.ts";
      reconcileManagedDrains(${second+2});
      console.log(JSON.stringify(readManagedDrain("retail",${JSON.stringify(business)},${JSON.stringify(peer)})));`));
    expect(restarted).toMatchObject({state:"retired",agentId:peer});
    expect(managedAgent(peer)?.state).toBe("retired");
    expect(businessWorkMember(business,peer)).toBe(false);
    expect(baselineRoster(business)).toHaveLength(6);
  }finally{close();}
},30000);

it("holds unacknowledged work, retires after exact handover, and preserves confirmed cost through restart",async()=>{
  const now=Date.now();
  const {business,peer,close}=await fleet(now);
  const clock=vi.spyOn(Date,"now");
  try{
    const successor=await provisionManagedAgent({id:managedAgentId("retirement-successor"),businessId:business,
      managerId:"retail",managerGeneration:1,role:"inventory-manager",revision:"business-stack-1",
      maximumCostNanos:10000000,reviewCondition:"Review demand",
      origin:{kind:"clone",id:"retirement-successor",revision:"r1"}},now,()=>true);
    withCommercialJobs(peer,(_jobs,db)=>db.prepare(`INSERT INTO provider_usage
      (attempt_id,started_at,purpose,provider,model,status,cost_nanos)
      VALUES('confirmed-before-handover',?,'fixture','openai','fixture','actual',12345)`)
      .run(new Date(now).toISOString()));
    clock.mockReturnValue(now-2000);
    withCommercialJobs(peer,jobs=>jobs.enqueueOnce("history-before-handover","Completed historical Job"));
    const history=withCommercialJobs(peer,jobs=>jobs.claim(now-2000,now+5000,false,"history-before-handover"))!;
    clock.mockReturnValue(now-1000);
    withCommercialJobs(peer,jobs=>jobs.complete(history,"Verified before handover"));
    clock.mockRestore();
    const subject={kind:"order",id:"retirement-handover"};
    const work=offerBusinessWork("retail",{businessId:business,subject,action:"review",revision:"r1",
      eligible:[peer,successor.id],ownerId:peer,prompt:"Review order",dueAt:now});
    beginManagedDrain("retail",business,peer,now+1);
    const handover=proposeManagedHandover("retail",business,peer,successor.id,subject,now+2);
    for(let day=1;day<=7;day++)reconcileManagedDrains(now+day*86400000);
    const blockedAt=now+week+2;
    reconcileManagedDrains(blockedAt);
    expect(readManagedDrain("retail",business,peer)?.snapshot.obligations).toEqual(
      ["Responsibility order:retirement-handover requires acknowledged transfer."]);
    expect(()=>proposeManagedRetirement("retail",business,peer,blockedAt))
      .toThrow("A sustained, settled review without returning demand is required.");
    expect(readManagedDrain("retail",business,peer)).toMatchObject({state:"draining",decision:null});
    expect(operationStore(false,db=>db.prepare("SELECT state FROM managed_handover WHERE id=?").pluck().get(handover)))
      .toBe("proposed");
    const pending=JSON.parse(afterProcessRestart(`import {operationStore} from "./src/commerce/commercial-mandate.ts";
      console.log(JSON.stringify(operationStore(false,db=>({
        handover:db.prepare("SELECT state,body FROM managed_handover WHERE id=?").get(${JSON.stringify(handover)}),
        work:db.prepare("SELECT generation,effectId FROM business_work WHERE key=?").get(${JSON.stringify(work.key)})
      }))));`));
    expect(pending.handover.state).toBe("proposed");
    expect(JSON.parse(pending.handover.body).acknowledgedAt).toBeNull();
    expect(pending.work).toEqual({generation:work.generation,effectId:work.effectId});

    acknowledgeManagedHandover(successor.id,business,handover,blockedAt+1);
    const transferred=businessWorkClaims(business).find(w=>w.key===work.key)!;
    expect(transferred).toMatchObject({generation:work.generation+1,effectId:work.effectId,state:"ready",claimant:null});
    expect(operationStore(false,db=>db.prepare(`SELECT ownerId FROM business_work_subjects
      WHERE businessId=? AND kind=? AND subjectId=?`).pluck().get(business,subject.kind,subject.id))).toBe(successor.id);
    const finalReview=blockedAt+2;
    reconcileManagedDrains(finalReview);
    expect(readManagedDrain("retail",business,peer)?.snapshot.obligations).toEqual([]);
    expect(proposeManagedRetirement("retail",business,peer,finalReview).state).toBe("proposed");
    expect(decideManagedRetirement("chief-of-staff",business,peer,"retire",finalReview).state).toBe("authorized");
    expect((await executeManagedRetirement("retail",business,peer,finalReview)).state).toBe("retired");
    expect(operationStore(false,db=>db.prepare("SELECT ceiling FROM managed_allocations WHERE agent=?").pluck().get(peer)))
      .toBe(12345);
    const firstRows=operationStore(false,db=>({
      retirementEvents:db.prepare("SELECT COUNT(*) FROM managed_drain_events WHERE agentId=? AND event='retired'").pluck().get(peer),
      owners:db.prepare(`SELECT COUNT(*) FROM business_work_subjects
        WHERE businessId=? AND kind=? AND subjectId=? AND ownerId=?`).pluck().get(business,subject.kind,subject.id,successor.id)
    }));
    const restarted=JSON.parse(afterProcessRestart(`import {reconcileManagedDrains,readManagedDrain} from
      "./src/commerce/managed-retirement.ts";
      import {operationStore} from "./src/commerce/commercial-mandate.ts";
      import Database from "better-sqlite3";
      import {agentDirectory} from "./src/fleet-paths.ts";
      import {stateFile} from "./src/local-config.ts";
      reconcileManagedDrains(${finalReview+1});
      const agentDb=new Database(stateFile(agentDirectory(${JSON.stringify(peer)})),{readonly:true,fileMustExist:true});
      const cost=agentDb.prepare("SELECT COUNT(*) count,SUM(cost_nanos) total FROM provider_usage WHERE attempt_id='confirmed-before-handover'").get();
      agentDb.close();
      console.log(JSON.stringify({drain:readManagedDrain("retail",${JSON.stringify(business)},${JSON.stringify(peer)}),
        retirementEvents:operationStore(false,db=>db.prepare(
          "SELECT COUNT(*) FROM managed_drain_events WHERE agentId=? AND event='retired'").pluck().get(${JSON.stringify(peer)})),
        ceiling:operationStore(false,db=>db.prepare(
          "SELECT ceiling FROM managed_allocations WHERE agent=?").pluck().get(${JSON.stringify(peer)})),cost}));`));
    expect(restarted.drain.state).toBe("retired");
    expect(restarted.retirementEvents).toBe(1);
    expect(restarted.ceiling).toBe(12345);
    expect(restarted.cost).toEqual({count:1,total:12345});
    expect(firstRows.retirementEvents).toBe(1);
    expect(firstRows.owners).toBe(1);
    const retiredStore=new Database(stateFile(agentDirectory(peer)),{readonly:true,fileMustExist:true});
    try{expect(retiredStore.prepare("SELECT state FROM agent_jobs WHERE id=?").pluck().get("history-before-handover")).toBe("succeeded");}
    finally{retiredStore.close();}
    const costDb=new Database(stateFile(agentDirectory(peer)),{readonly:true,fileMustExist:true});
    let costRows:{count:number;total:number|null}|undefined;
    try{costRows=costDb.prepare(
      "SELECT COUNT(*) count,SUM(cost_nanos) total FROM provider_usage WHERE attempt_id='confirmed-before-handover'").get() as
        {count:number;total:number|null};}
    finally{costDb.close();}
    expect(costRows).toEqual({count:1,total:12345});
  }finally{clock.mockRestore();close();}
},30000);

it("restores the same Agent when demand returns after Chief authorization",async()=>{
  const now=Date.now();
  const {business,peer,close}=await fleet(now);
  try{
    beginManagedDrain("retail",business,peer,now);
    for(let day=1;day<=7;day++)reconcileManagedDrains(now+day*86400000);
    proposeManagedRetirement("retail",business,peer,now+week);
    decideManagedRetirement("chief-of-staff",business,peer,"retire",now+week);
    expect(readManagedDrain("retail",business,peer)?.state).toBe("authorized");

    const returned=offerBusinessWork("retail",{businessId:business,subject:{kind:"review",id:"post-authorization"},
      action:"review",revision:"r1",eligible:[peer],prompt:"Review returned stock",dueAt:now+week+1});
    await expect(executeManagedRetirement("retail",business,peer,now+week+1)).rejects.toThrow();
    reconcileManagedDrains(now+week+2);
    expect(readManagedDrain("retail",business,peer)?.state).toBe("retained");
    expect(managedAgent(peer)?.state).toBe("active");
    expect(managedCapacityAllowsAdmission(business,peer)).toBe(true);
    expect(dispatchBusinessWork(business,peer,now+week+2)?.key).toBe(returned.key);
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
    const restarted=JSON.parse(afterProcessRestart(`import {operationStore} from "./src/commerce/commercial-mandate.ts";
      console.log(JSON.stringify(operationStore(false,db=>db.prepare(
        "SELECT state FROM managed_handover WHERE id=? AND businessId=?").get(
          ${JSON.stringify(transfer)},${JSON.stringify(business)}))));`));
    expect(restarted).toEqual({state:"proposed"});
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

it("does not count a historical review with unknown commitments",async()=>{
  const now=Date.now();
  const {business,peer,close}=await fleet(now);
  try{
    operationStore(true,db=>db.prepare("DELETE FROM business_operating_evidence WHERE business=? AND manager=?")
      .run(business,"retail"));
    beginManagedDrain("retail",business,peer,now);
    reconcileManagedDrains(now+86400000);
    expect(readManagedDrain("retail",business,peer)?.snapshot.commitments).toBeNull();

    recordAuthorizedStaffingEvidence(business,"retail",0,{offer:{revision:"offer-2",description:"Stocked goods",
      fulfilment:"stock"},channels:[],commitments:[],access:[],needs:[]},now+86400000+1);
    for(let day=2;day<=7;day++)reconcileManagedDrains(now+day*86400000);
    expect(()=>proposeManagedRetirement("retail",business,peer,now+week)).toThrow();
    expect(readManagedDrain("retail",business,peer)?.state).toBe("draining");
  }finally{close();}
},30000);

it("starts a fresh continuous window after missing evidence returns",async()=>{
  const now=Date.now();
  const {business,peer,close}=await fleet(now);
  try{
    operationStore(true,db=>db.prepare("DELETE FROM business_operating_evidence WHERE business=? AND manager=?")
      .run(business,"retail"));
    beginManagedDrain("retail",business,peer,now);
    expect(readManagedDrain("retail",business,peer)?.snapshot.commitments).toBeNull();

    recordAuthorizedStaffingEvidence(business,"retail",0,{offer:{revision:"offer-restored",description:"Stocked goods",
      fulfilment:"stock"},channels:[],commitments:[],access:[],needs:[]},now+1000);
    const recoveredAt=now+2000;
    reconcileManagedDrains(recoveredAt);
    expect(readManagedDrain("retail",business,peer)?.startedAt).toBe(recoveredAt);
    expect(()=>proposeManagedRetirement("retail",business,peer,recoveredAt+week-1)).toThrow();

    for(let day=1;day<=7;day++)reconcileManagedDrains(recoveredAt+day*86400000);
    expect(proposeManagedRetirement("retail",business,peer,recoveredAt+week).state).toBe("proposed");
  }finally{close();}
},30000);

it("persists same-day unknown evidence and resets its review on recovery",async()=>{
  const now=Date.now();
  const {business,peer,close}=await fleet(now);
  try{
    beginManagedDrain("retail",business,peer,now);
    reconcileManagedDrains(now+86400000);
    operationStore(true,db=>db.prepare("DELETE FROM business_operating_evidence WHERE business=? AND manager=?")
      .run(business,"retail"));
    reconcileManagedDrains(now+86400000+1);
    const unknown=operationStore(false,db=>db.prepare(`SELECT body FROM managed_drain_events
      WHERE agentId=? AND at=? AND event='review' ORDER BY seq DESC LIMIT 1`).pluck()
      .get(peer,now+86400000+1) as string|undefined);
    expect(unknown && (JSON.parse(unknown) as {snapshot:{commitments:number|null}}).snapshot.commitments).toBeNull();

    recordAuthorizedStaffingEvidence(business,"retail",0,{offer:{revision:"offer-midwindow",description:"Stocked goods",
      fulfilment:"stock"},channels:[],commitments:[],access:[],needs:[]},now+86400000+2);
    const recoveredAt=now+86400000+3;
    reconcileManagedDrains(recoveredAt);
    expect(readManagedDrain("retail",business,peer)?.startedAt).toBe(recoveredAt);
    expect(()=>proposeManagedRetirement("retail",business,peer,now+week)).toThrow();
    for(let day=1;day<=7;day++)reconcileManagedDrains(recoveredAt+day*86400000);
    expect(proposeManagedRetirement("retail",business,peer,recoveredAt+week).state).toBe("proposed");
  }finally{close();}
},30000);

it("invalidates prior proposed and authorized retirement after unknown evidence and requires fresh decisions",async()=>{
  const now=Date.now();
  const {business,peer,close}=await fleet(now);
  try{
    beginManagedDrain("retail",business,peer,now);
    for(let day=1;day<=7;day++)reconcileManagedDrains(now+day*86400000);
    const first=now+week;
    proposeManagedRetirement("retail",business,peer,first);
    expect(decideManagedRetirement("chief-of-staff",business,peer,"retire",first).state).toBe("authorized");
    const allocationBefore=operationStore(false,db=>db.prepare(
      "SELECT ceiling FROM managed_allocations WHERE agent=?").pluck().get(peer));

    operationStore(true,db=>db.prepare("DELETE FROM business_operating_evidence WHERE business=? AND manager=?")
      .run(business,"retail"));
    const unknownAt=first+1;
    await expect(executeManagedRetirement("retail",business,peer,unknownAt)).rejects.toThrow();
    expect(readManagedDrain("retail",business,peer)?.state).toBe("authorized");
    expect(operationStore(false,db=>db.prepare("SELECT ceiling FROM managed_allocations WHERE agent=?").pluck().get(peer)))
      .toBe(allocationBefore);
    reconcileManagedDrains(unknownAt);
    expect(readManagedDrain("retail",business,peer)).toMatchObject({state:"draining",decision:null,
      snapshot:{commitments:null}});
    const persistedReset=JSON.parse(afterProcessRestart(`import {readManagedDrain} from "./src/commerce/managed-retirement.ts";
      console.log(JSON.stringify(readManagedDrain("retail",${JSON.stringify(business)},${JSON.stringify(peer)})));`));
    expect(persistedReset).toMatchObject({state:"draining",decision:null,snapshot:{commitments:null}});
    expect(()=>proposeManagedRetirement("retail",business,peer,unknownAt)).toThrow();
    expect(()=>decideManagedRetirement("chief-of-staff",business,peer,"retire",unknownAt)).toThrow();

    recordAuthorizedStaffingEvidence(business,"retail",0,{offer:{revision:"offer-after-authorized-unknown",
      description:"Stocked goods",fulfilment:"stock"},channels:[],commitments:[],access:[],needs:[]},unknownAt+1);
    const recoveredAt=unknownAt+2;
    reconcileManagedDrains(recoveredAt);
    expect(readManagedDrain("retail",business,peer)).toMatchObject({state:"draining",startedAt:recoveredAt,
      decision:null,snapshot:{commitments:0}});
    expect(()=>proposeManagedRetirement("retail",business,peer,recoveredAt+week-1)).toThrow();
    for(let day=1;day<=7;day++)reconcileManagedDrains(recoveredAt+day*86400000);
    const fresh=recoveredAt+week;
    expect(proposeManagedRetirement("retail",business,peer,fresh).state).toBe("proposed");
    expect(decideManagedRetirement("chief-of-staff",business,peer,"retire",fresh).state).toBe("authorized");
  }finally{close();}
},30000);

it("rejects malformed persisted review observations",async()=>{
  for(const malformed of ["missing","negative","wrong-shape","invalid-json","wrong-identity","wrong-time"] as const){
    const now=Date.now();
    const {business,peer,close}=await fleet(now);
    try{
      beginManagedDrain("retail",business,peer,now);
      for(let day=1;day<=7;day++)reconcileManagedDrains(now+day*86400000);
      operationStore(true,db=>{
        const row=db.prepare<[string],{seq:number;body:string}>(`SELECT seq,body FROM managed_drain_events
          WHERE agentId=? AND event='review' ORDER BY at,seq LIMIT 1`).get(peer);
        expect(row).toBeDefined();
        if(malformed==="invalid-json"){
          db.prepare("UPDATE managed_drain_events SET body='{' WHERE seq=?").run(row!.seq);
          return;
        }
        const body=JSON.parse(row!.body) as {agentId:string;snapshot:unknown};
        if(malformed==="wrong-shape")body.snapshot={};
        else if(malformed==="wrong-identity")body.agentId="another-agent";
        else if(malformed==="missing")delete (body.snapshot as Record<string,unknown>).commitments;
        else if(malformed==="negative")(body.snapshot as Record<string,unknown>).commitments=-1;
        else (body.snapshot as Record<string,unknown>).at=(body.snapshot as {at:number}).at+1;
        db.prepare("UPDATE managed_drain_events SET body=? WHERE seq=?").run(JSON.stringify(body),row!.seq);
      });
      expect(()=>proposeManagedRetirement("retail",business,peer,now+week)).toThrow();
    }finally{close();}
  }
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
      eligible:[clone.id,peer],ownerId:clone.id,prompt:"Review order",dueAt:now+10000});
    beginManagedDrain("retail",business,clone.id,now+3);
    const handover=proposeManagedHandover("retail",business,clone.id,peer,subject,now+3);
    acknowledgeManagedHandover(peer,business,handover,now+4);
    await reconcileManagedCapacity(now+4);
    expect(dispatchBusinessWork(business,clone.id,now+5)).toBeUndefined();
    expect(businessWorkClaims(business).find(w=>w.key===work.key)?.eligible).toContain(peer);
    await reconcileManagedCapacity(now+6);
    qualifyBusinessWork(peer,businessWorkClaims(business).find(w=>w.key===work.key)!);
    const claim=dispatchBusinessWork(business,peer,now+7);
    expect(claim).toMatchObject({key:work.key,effectId:work.effectId,claimant:peer});
    expect(dispatchBusinessWork(business,clone.id,now+8)).toBeUndefined();
  }finally{close();}
},30000);
