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

it("records one scoped approval and recovers its notification without activating a peer",async()=>{
  const home=mkdtempSync(join(tmpdir(),"clone-decisions-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    await createConfiguredAgent({id:"worker",name:"worker",instructions:"Private",openRouterKey:"fixture"});
    const db=new Database(stateFile(agentDirectory("worker")));
    try{
      const jobs=new JobStore(db);
      vi.spyOn(Date,"now").mockReturnValue(100);
      jobs.enqueueOnce("sample","Private order");
      const claim=jobs.claim(100,5000,false,"sample")!;
      vi.spyOn(Date,"now").mockReturnValue(1000);
      jobs.complete(claim,"Verified");
      for(let i=0;i<4;i++)jobs.enqueueOnce("order-"+i,"Private order");
      const team={businessId:"b",managerId:"manager",agentIds:["worker"],generation:1,roles:{worker:"delivery-coordinator"}};
      const evidence=createWorkloadEvidence(()=>[team]);
      const scope={businessId:"b",requesterId:"worker",role:"delivery-coordinator"};
      const plan={
        units:["sample",...Array.from({length:4},(_,i)=>"order-"+i)].map(id=>({id,ownerId:"worker",kind:"order",
          dueAt:5000,estimateMs:1000,independent:true,blocker:null,arrivedAt:1000})),
        capacity:[{businessId:"b",agentId:"worker",role:scope.role,start:1000,end:3000,unavailable:[],
          commitments:[],observedAt:1000,source:"Reviewed shift",kind:"active" as const}]};
      evidence.recordPlan("manager",scope,plan);
      const requests=createCloneRequests(()=>[team],evidence,()=>true);
      const request=requests.submit("worker",scope,1000)!;
      const authority=()=>({maximumCostNanos:100,availableCostNanos:100,slots:1,missing:[] as string[],
        privateAccess:[] as string[]});
      const decisions=createCloneDecisions(requests,authority,()=>[team]);
      decisions.reconcile(1001);
      const approved=requests.read("worker","b",request.id);
      expect(approved).toMatchObject({state:"approved",role:"delivery-coordinator",maximumCostNanos:100,
        decision:{approverId:"manager",at:1001,maximumCostNanos:100}});
      expect(decisions.notifications("worker","b")).toHaveLength(1);
      decisions.reconcile(1002);
      expect(createCloneDecisions(requests,authority,()=>[team]).notifications("worker","b")).toEqual(decisions.notifications("worker","b"));
      expect(()=>decisions.notifications("foreign","b")).toThrow();
      requests.releaseApproval("manager","b",request.id,1003,true);
      const changed={...plan,units:plan.units.map(u=>({...u,dueAt:6000}))};
      evidence.recordPlan("manager",scope,changed);
      const next=requests.submit("worker",scope,1004)!;
      const restricted=createCloneDecisions(requests,()=>({maximumCostNanos:100,availableCostNanos:0,slots:1,
        missing:["Owner must reconcile the budget."],privateAccess:["Owner must authorize the private account."]}),()=>[team]);
      expect(restricted.decide("manager","b",next.id,1005)).toMatchObject({state:"declined",
        decision:{review:{requirement:{owner:"Owner"}}}});
      expect(restricted.notifications("worker","b")).toHaveLength(2);
      evidence.recordPlan("manager",scope,{...changed,units:changed.units.map(u=>({...u,dueAt:7000}))});
      const stale=requests.submit("worker",scope,1006)!;
      evidence.recordPlan("manager",scope,{...changed,units:changed.units.map(u=>({...u,blocker:"carrier outage"}))});
      expect(decisions.decide("manager","b",stale.id,1007).state).toBe("superseded");
      expect(requests.read("worker","b",stale.id)).toMatchObject({state:"superseded",
        alternative:"Resolve the recorded blocker before assigning more Agents."});

    }finally{db.close();}
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("holds the last slot for one approval and releases an unused approval only once",async()=>{
  const home=mkdtempSync(join(tmpdir(),"clone-capacity-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    for(const id of ["one","two"]){
      await createConfiguredAgent({id,name:id,instructions:"Private",openRouterKey:"fixture"});
      const db=new Database(stateFile(agentDirectory(id)));
      try{
        const jobs=new JobStore(db);
        vi.spyOn(Date,"now").mockReturnValue(100);
        jobs.enqueueOnce("sample","Private order");
        const claim=jobs.claim(100,5000,false,"sample")!;
        vi.spyOn(Date,"now").mockReturnValue(1000);jobs.complete(claim,"Verified");
        for(let i=0;i<4;i++)jobs.enqueueOnce("order-"+i,"Private order");
      }finally{db.close();}
    }
    const team={businessId:"b",managerId:"manager",agentIds:["one","two"],generation:1,
      roles:{one:"delivery-coordinator",two:"seo"}};
    const evidence=createWorkloadEvidence(()=>[team]);
    const requests=createCloneRequests(()=>[team],evidence,()=>true);
    const ids:string[]=[];
    for(const id of team.agentIds){
      const scope={businessId:"b",requesterId:id,role:team.roles[id as "one"|"two"]};
      evidence.recordPlan("manager",scope,{
        units:["sample",...Array.from({length:4},(_,i)=>"order-"+i)].map(job=>({id:job,ownerId:id,kind:"order",
          dueAt:5000,estimateMs:1000,independent:true,blocker:null,arrivedAt:1000})),
        capacity:[{businessId:"b",agentId:id,role:scope.role,start:1000,end:3000,unavailable:[],
          commitments:[],observedAt:1000,source:"Reviewed shift",kind:"active"}]});
      ids.push(requests.submit(id,scope,1000)!.id);
    }
    const authority=(_r:unknown,db:Database.Database)=>({
      maximumCostNanos:100,availableCostNanos:100,
      slots:1-(db.prepare("SELECT count(*) FROM clone_requests WHERE state='approved'").pluck().get() as number),
      missing:[],privateAccess:[]
    });
    const decisions=createCloneDecisions(requests,authority,()=>[team]);
    expect(decisions.decide("manager","b",ids[0],1001).state).toBe("approved");
    expect(decisions.decide("manager","b",ids[1],1001)).toMatchObject({state:"declined",
      decision:{review:{requirement:{owner:"Manager"}}}});
    const cancelled=requests.releaseApproval("manager","b",ids[0],1002,true);
    expect(cancelled.state).toBe("cancelled");
    expect(requests.releaseApproval("manager","b",ids[0],1003,true)).toEqual(cancelled);
    expect(decisions.decide("manager","b",ids[1],1004).state).toBe("declined");
    expect(decisions.notifications("one","b")).toHaveLength(1);
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
