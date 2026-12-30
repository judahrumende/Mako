import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import Database from "better-sqlite3";
import {expect,it,vi} from "vitest";
import {agentDirectory,createConfiguredAgent,stateFile} from "../local-config.js";
import {JobStore} from "../state/jobs.js";
import {createWorkloadEvidence} from "../commerce/workload-evidence.js";
import {createCloneRequests} from "../commerce/clone-requests.js";
import {createCloneDecisions} from "../commerce/clone-decisions.js";
import {operationStore} from "../commerce/commercial-store.js";
import {managedAgents} from "../commerce/managed-agent.js";

async function fixture(){
  const home=mkdtempSync(join(tmpdir(),"clone-authority-boundary-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  await createConfiguredAgent({id:"worker",name:"Worker",instructions:"Private synthetic work",openRouterKey:"fixture"});
  const db=new Database(stateFile(agentDirectory("worker")));
  try{
    const jobs=new JobStore(db);
    vi.spyOn(Date,"now").mockReturnValue(100);
    jobs.enqueueOnce("sample","Synthetic completed review");
    const sample=jobs.claim(100,5000,false,"sample")!;
    vi.spyOn(Date,"now").mockReturnValue(1000);
    jobs.complete(sample,"Synthetic completed");
    for(let i=0;i<4;i++)jobs.enqueueOnce(`unit-${i}`,"Synthetic private review");
  }finally{db.close();vi.restoreAllMocks();}
  const team={businessId:"business-a",managerId:"manager-a",memberIds:["worker"],agentIds:["worker"],generation:1,
    roles:{worker:"delivery-coordinator"}};
  const scope={businessId:team.businessId,requesterId:"worker",role:"delivery-coordinator"};
  const evidence=createWorkloadEvidence(()=>[team]);
  evidence.recordPlan("manager-a",scope,{
    units:[{id:"sample",ownerId:"worker",kind:"review",dueAt:5000,estimateMs:1000,
      independent:true,blocker:null,arrivedAt:0},...Array.from({length:4},(_,i)=>({id:`unit-${i}`,ownerId:"worker",
      kind:"review",dueAt:5000,estimateMs:1000,independent:true,blocker:null,arrivedAt:1000}))],
    capacity:[{businessId:team.businessId,agentId:"worker",role:scope.role,start:1000,end:2000,
      unavailable:[],commitments:[],observedAt:1000,source:"Synthetic reviewed shift",kind:"active" as const}]
  });
  const requests=createCloneRequests(()=>[team],evidence,()=>true);
  const request=requests.submit("worker",scope,1000)!;
  const approved=()=>({maximumCostNanos:100,availableCostNanos:100,slots:1,
    missing:[] as string[],privateAccess:[] as string[]});
  return {home,team,scope,evidence,requests,request,approved};
}

it("records supersession when requester role or membership changes before decision",async()=>{
  const f=await fixture();
  try{
    f.team.roles.worker="inventory-manager";
    const decisions=createCloneDecisions(f.requests,f.approved,()=>[f.team]);
    const result=decisions.decide(f.team.managerId,f.team.businessId,f.request.id,1001);
    expect(result).toMatchObject({state:"superseded",reason:expect.stringMatching(/role/i)});
    expect(f.requests.read(f.team.managerId,f.team.businessId,f.request.id)).toEqual(result);
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(f.home,{recursive:true,force:true});}
});

it("records supersession when the requester is removed from the Business",async()=>{
  const f=await fixture();
  try{
    f.team.agentIds=[];
    const decisions=createCloneDecisions(f.requests,f.approved,()=>[f.team]);
    const result=decisions.decide(f.team.managerId,f.team.businessId,f.request.id,1001);
    expect(result).toMatchObject({state:"superseded",reason:expect.stringMatching(/member/i)});
    expect(result.alternative).toContain("Business membership");
    expect(f.requests.read(f.team.managerId,f.team.businessId,f.request.id)).toEqual(result);
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(f.home,{recursive:true,force:true});}
});

it("records supersession when the reviewed role binding is missing",async()=>{
  const f=await fixture();
  try{
    f.team.agentIds=[];
    delete f.team.roles.worker;
    const decisions=createCloneDecisions(f.requests,f.approved,()=>[f.team]);
    const result=decisions.decide(f.team.managerId,f.team.businessId,f.request.id,1001);
    expect(result).toMatchObject({state:"superseded",reason:expect.stringMatching(/binding is missing/i)});
    expect(result.alternative).toContain("approved role binding");
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(f.home,{recursive:true,force:true});}
});

it("keeps an eligible unlinked baseline requester in the Business membership boundary",async()=>{
  const f=await fixture();
  try{
    const baselineId="baseline-role";
    f.team.memberIds=["worker",baselineId];
    f.team.agentIds.push(baselineId);
    f.team.roles[baselineId]=f.scope.role;
    await createConfiguredAgent({id:baselineId,name:"Baseline role",instructions:"Synthetic baseline work",openRouterKey:"fixture"});
    const evidence={...f.evidence,read:(actor:string,scope:typeof f.scope,now:number,db?:Database.Database)=>
      f.evidence.read("worker",{...scope,requesterId:"worker"},now,db)};
    const requests=createCloneRequests(()=>[f.team],evidence,()=>true);
    const request=requests.submit(baselineId,{...f.scope,requesterId:baselineId},1000)!;
    const decisions=createCloneDecisions(requests,f.approved,()=>[f.team]);
    const result=decisions.decide(f.team.managerId,f.team.businessId,request.id,1001);
    expect(result.state).toBe("approved");
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(f.home,{recursive:true,force:true});}
});

it("rechecks requester role inside the request write transaction",async()=>{
  const f=await fixture();
  try{
    let changed=false;
    const racingEvidence={...f.evidence,read(actor:string,scope:typeof f.scope,now:number,db?:Database.Database){
      const result=f.evidence.read(actor,scope,now,db);
      if(!changed){changed=true;f.team.roles.worker="inventory-manager";}
      return result;
    }};
    const racingRequests=createCloneRequests(()=>[f.team],racingEvidence,()=>true);
    const before=racingRequests.listForManager(f.team.managerId,f.team.businessId);
    expect(()=>racingRequests.submit("worker",f.scope,1000)).toThrow("Specialist required");
    expect(racingRequests.listForManager(f.team.managerId,f.team.businessId)).toEqual(before);
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(f.home,{recursive:true,force:true});}
});

it("declines private access and protected funding needs without granting a peer",async()=>{
  const f=await fixture();
  try{
    const decisions=createCloneDecisions(f.requests,()=>({maximumCostNanos:100,availableCostNanos:0,slots:1,
      missing:["Owner must preserve protected commitments in the funded allowance."],
      privateAccess:["Owner authorization for the required private account is missing."]}),()=>[f.team]);
    const result=decisions.decide(f.team.managerId,f.team.businessId,f.request.id,1001);
    expect(result).toMatchObject({state:"declined",decision:{review:{requirement:{owner:"Owner"}}}});
    expect(result.reason).toContain("private account");
    expect(result.reason).toContain("protected commitments");
    expect(managedAgents()).toEqual([]);
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(f.home,{recursive:true,force:true});}
});

it("replays one approval without adding a duplicate decision event",async()=>{
  const f=await fixture();
  try{
    const decisions=createCloneDecisions(f.requests,f.approved,()=>[f.team]);
    const first=decisions.decide(f.team.managerId,f.team.businessId,f.request.id,1001);
    const replay=decisions.decide(f.team.managerId,f.team.businessId,f.request.id,1002);
    expect(replay).toEqual(first);
    expect(operationStore(false,db=>db.prepare("SELECT state FROM clone_request_events WHERE request=? ORDER BY seq")
      .pluck().all(f.request.id))).toEqual(["requested","approved"]);
  }finally{
    vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(f.home,{recursive:true,force:true});
  }
});

it("keeps a request scoped to its Business when another Business manager tries its id",async()=>{
  const f=await fixture();
  try{
    const other={businessId:"business-b",managerId:f.team.managerId,agentIds:["other-worker"],generation:1,
      roles:{"other-worker":"delivery-coordinator"}};
    const requests=createCloneRequests(()=>[f.team,other],f.evidence,()=>true);
    const decisions=createCloneDecisions(requests,f.approved,()=>[f.team,other]);
    expect(()=>decisions.decide(other.managerId,other.businessId,f.request.id,1001)).toThrow();
    expect(requests.read(f.team.managerId,f.team.businessId,f.request.id)).toEqual(f.request);
    expect(requests.listForManager(other.managerId,other.businessId)).toEqual([]);
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(f.home,{recursive:true,force:true});}
});

it("lets only a current specialist request a peer in its own role",async()=>{
  const f=await fixture();
  try{
    const before=f.requests.listForManager(f.team.managerId,f.team.businessId);
    expect(()=>f.requests.submit(f.team.managerId,{...f.scope,requesterId:f.team.managerId},1001)).toThrow();
    expect(()=>f.requests.submit("worker",{...f.scope,role:"inventory-manager"},1001)).toThrow("Specialist required");
    expect(()=>f.requests.submit("outsider",{...f.scope,requesterId:"outsider"},1001)).toThrow();
    expect(()=>f.requests.submit("worker",{...f.scope,businessId:"business-b"},1001)).toThrow();
    expect(f.requests.listForManager(f.team.managerId,f.team.businessId)).toEqual(before);
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(f.home,{recursive:true,force:true});}
});
