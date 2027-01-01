import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import Database from "better-sqlite3";
import {expect,it,vi} from "vitest";
import {agentDirectory,createConfiguredAgent,stateFile} from "../local-config.js";
import {JobStore} from "../state/jobs.js";
import {createWorkloadEvidence} from "../commerce/workload-evidence.js";
import {createCloneRequests} from "../commerce/clone-requests.js";

it("coalesces real independent shortages and preserves a declined request across restart",async()=>{
  const home=mkdtempSync(join(tmpdir(),"clone-requests-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    for(const id of ["worker","peer","foreign"])await createConfiguredAgent({id,name:id,instructions:"Private",openRouterKey:"fixture"});
    const db=new Database(stateFile(agentDirectory("worker")));
    try{
      const jobs=new JobStore(db);
      const clock=vi.spyOn(Date,"now").mockReturnValue(100);
      jobs.enqueueOnce("sample","Private order");
      const claim=jobs.claim(100,5000,false,"sample")!;
      clock.mockReturnValue(1000);jobs.complete(claim,"Verified");
      for(let i=0;i<4;i++)jobs.enqueueOnce("order-"+i,"Private order");
      const team={businessId:"b",managerId:"manager",agentIds:["worker","peer"],generation:1,
        roles:{worker:"delivery-coordinator",peer:"delivery-coordinator"}};
      const authority=()=>[team];
      const evidence=createWorkloadEvidence(()=>[team]);
      const scope={businessId:"b",requesterId:"worker",role:"delivery-coordinator"};
      const plan={units:["sample",...Array.from({length:4},(_,i)=>"order-"+i)].map(id=>({id,ownerId:"worker",kind:"order",
        dueAt:5000,estimateMs:1000,independent:true,blocker:null,arrivedAt:1000})),
        capacity:[{businessId:"b",agentId:"worker",role:scope.role,start:1000,end:3000,unavailable:[],
          commitments:[],observedAt:1000,source:"Reviewed shift",kind:"active" as const}]};
      evidence.recordPlan("manager",scope,plan);
      const peerScope={...scope,requesterId:"peer"};
      evidence.recordPlan("manager",peerScope,plan);
      const requests=createCloneRequests(authority,evidence,()=>true);
      const first=requests.submit("worker",scope,1000);
      expect(first?.state).toBe("requested");
      expect(requests.submit("worker",scope,1000)?.id).toBe(first?.id);
      expect(requests.submit("peer",peerScope,1000)).toMatchObject({id:first?.id,contributors:["worker","peer"]});
      expect(()=>requests.submit("manager",{...scope,requesterId:"manager"},1000)).toThrow();
      expect(()=>requests.read("foreign","b",first!.id)).toThrow();
      jobs.enqueueOnce("unrelated","Existing assignment");
      const running=jobs.claim(1000,5000,false,"unrelated")!;
      jobs.complete(running,"Finished without waiting for staffing");
      expect(requests.read("worker","b",first!.id).state).toBe("requested");
      const declined=requests.decline("manager","b",first!.id,"Reschedule orders","New deadline",1001);
      expect(requests.decline("manager","b",first!.id,"Reschedule orders","New deadline",1002)).toEqual(declined);
      expect(()=>requests.decide("manager","b",first!.id,1002,"approved",()=>({
        reason:"Extra capacity",expiresAt:5000,maximumCostNanos:100
      }))).toThrow();
      expect(createCloneRequests(authority,evidence,()=>true).submit("worker",scope,1002)).toBeUndefined();
      const revised={...plan,units:plan.units.map(u=>({...u,dueAt:6000}))};
      evidence.recordPlan("manager",scope,revised);
      const fresh=requests.submit("worker",scope,1003)!;
      expect(fresh.id).not.toBe(first?.id);
      team.managerId="successor";team.generation=2;
      expect(()=>requests.decide("manager","b",fresh.id,1004,"approved",()=>({
        reason:"Stale",expiresAt:5000,maximumCostNanos:100
      }))).toThrow();
      expect(requests.refreshAuthority("successor","b",fresh.id,1004)).toMatchObject({
        id:fresh.id,originalManagerId:"manager",managerId:"successor",managerGeneration:2
      });
      const blocked={...revised,units:revised.units.map(u=>({...u,blocker:"carrier outage" as const}))};
      evidence.recordPlan("successor",scope,blocked);
      evidence.recordPlan("successor",peerScope,blocked);
      requests.reconcile(1005);
      expect(requests.read("successor","b",fresh.id)).toMatchObject({state:"withdrawn"});
      expect(()=>requests.read("foreign","b",fresh.id)).toThrow();
    }finally{db.close();}
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("keeps a pending request through a temporary pause, blocks approval and provisioning while paused, and resumes it",async()=>{
  const home=mkdtempSync(join(tmpdir(),"clone-pause-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    for(const id of ["worker","peer"])await createConfiguredAgent({id,name:id,instructions:"Private",openRouterKey:"fixture"});
    const db=new Database(stateFile(agentDirectory("worker")));
    try{
      const jobs=new JobStore(db);
      const clock=vi.spyOn(Date,"now").mockReturnValue(100);
      jobs.enqueueOnce("sample","Private order");
      const claim=jobs.claim(100,5000,false,"sample")!;
      clock.mockReturnValue(1000);jobs.complete(claim,"Verified");
      for(let i=0;i<4;i++)jobs.enqueueOnce("order-"+i,"Private order");
      const roles={worker:"delivery-coordinator",peer:"delivery-coordinator"};
      const team:{businessId:string;managerId:string;agentIds:string[];memberIds?:string[];generation:number;
        roles:Record<string,string>;pausedAgentIds?:string[]}={businessId:"b",managerId:"manager",
        agentIds:["worker","peer"],memberIds:["worker","peer"],generation:1,roles};
      const evidence=createWorkloadEvidence(()=>[team]);
      const scope={businessId:"b",requesterId:"worker",role:"delivery-coordinator"};
      const plan={units:["sample",...Array.from({length:4},(_,i)=>"order-"+i)].map(id=>({id,ownerId:"worker",kind:"order",
        dueAt:5000,estimateMs:1000,independent:true,blocker:null,arrivedAt:1000})),
        capacity:[{businessId:"b",agentId:"worker",role:scope.role,start:1000,end:3000,unavailable:[],
          commitments:[],observedAt:1000,source:"Reviewed shift",kind:"active" as const}]};
      evidence.recordPlan("manager",scope,plan);
      evidence.recordPlan("manager",{...scope,requesterId:"peer"},plan);
      const requests=createCloneRequests(()=>[team],evidence,()=>true);
      const first=requests.submit("worker",scope,1000)!;
      expect(first.state).toBe("requested");
      const approve=()=>requests.decide("manager","b",first.id,1002,"approved",()=>({
        reason:"Extra capacity",expiresAt:5000,maximumCostNanos:100
      }));

      // Temporary pause: cloneTeams drops the paused specialist from roles and agentIds.
      team.agentIds=["peer"];team.memberIds=["peer"];delete team.roles.worker;team.pausedAgentIds=["worker"];
      expect(()=>approve()).toThrow(/paused/);
      expect(requests.read("manager","b",first.id)).toMatchObject({state:"requested"});

      // Resume: the same pending request is reused, not superseded or recreated.
      team.agentIds=["worker","peer"];team.memberIds=["worker","peer"];team.roles.worker="delivery-coordinator";team.pausedAgentIds=[];
      expect(requests.read("worker","b",first.id).state).toBe("requested");
      expect(requests.submit("worker",scope,1003)?.id).toBe(first.id);
      expect(approve()).toMatchObject({id:first.id,state:"approved"});

      // Pausing again after approval blocks provisioning until resume.
      team.agentIds=["peer"];team.memberIds=["peer"];delete team.roles.worker;team.pausedAgentIds=["worker"];
      expect(()=>requests.provisioningState("manager","b",first.id,"peer-1",1004,"provisioning","Provisioning.")).toThrow(/paused/);
      expect(requests.read("manager","b",first.id)).toMatchObject({state:"approved"});
    }finally{db.close();}
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
