import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import Database from "better-sqlite3";
import {expect,it,vi} from "vitest";
import {agentDirectory,createConfiguredAgent,stateFile} from "../local-config.js";
import {JobStore} from "../state/jobs.js";
import {createWorkloadEvidence,type WorkloadPlan} from "../commerce/workload-evidence.js";

it("assesses actual scoped queues without hiring or touching another Business",async()=>{
  const home=mkdtempSync(join(tmpdir(),"workload-evidence-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    for(const id of ["worker","peer","foreign"])await createConfiguredAgent({id,name:id,instructions:"Private",openRouterKey:"fixture"});
    const db=new Database(stateFile(agentDirectory("worker")));
    try{
      const jobs=new JobStore(db);
      const clock=vi.spyOn(Date,"now").mockReturnValue(1000);
      jobs.enqueueOnce("sample","Private sample");
      const claimed=jobs.claim(1000,5000,false,"sample")!;
      clock.mockReturnValue(2000);
      jobs.complete(claimed,"Private result");
      clock.mockReturnValue(3000);
      for(let i=0;i<40;i++)jobs.enqueueOnce("order-"+i,"Private order");
      const evidence=createWorkloadEvidence(()=>[
        {businessId:"b",managerId:"manager",agentIds:["worker","peer"]},
        {businessId:"other",managerId:"other-manager",agentIds:["foreign"]}
      ]);
      const scope={businessId:"b",requesterId:"worker",role:"delivery"};
      const plan:WorkloadPlan={
        units:["sample",...Array.from({length:40},(_,i)=>"order-"+i)].map(id=>({
          id,ownerId:"worker",kind:"order",dueAt:28000,estimateMs:1000,independent:true,blocker:null,arrivedAt:3000
        })),
        capacity:[{businessId:"b",agentId:"worker",role:"delivery",start:3000,end:28000,
          unavailable:[],commitments:[],observedAt:3000,source:"Manager reviewed shift",kind:"active"}]
      };
      expect(()=>evidence.recordPlan("foreign",scope,plan)).toThrow("access denied");
      evidence.recordPlan("manager",scope,plan);
      const first=evidence.read("worker",scope,3000);
      expect(first.windows[0]).toMatchObject({gapMs:15000,gapUnits:15});
      expect(evidence.read("manager",scope,3000)).toEqual(first);
      expect(()=>evidence.read("peer",scope,3000)).toThrow("access denied");
      expect(()=>evidence.read("other-manager",scope,3000)).toThrow("access denied");
      plan.capacity.push({...plan.capacity[0],agentId:"peer",end:18000});
      evidence.recordPlan("manager",scope,plan);
      const next=evidence.read("worker",scope,3000);
      expect(next.windows[0].gapMs).toBe(0);
      expect(next.revision).not.toBe(first.revision);
      expect(next.evidenceChange).toContain("capacity");
      expect(jobs.running()).toBeUndefined();
      expect(db.prepare("SELECT count(*) FROM agent_jobs WHERE state='queued'").pluck().get()).toBe(40);

      jobs.enqueueOnce("paused","Paused fixture");
      const pausedPlan:WorkloadPlan={units:[{id:"paused",ownerId:"worker",kind:"order",dueAt:28000,
        estimateMs:1000,independent:true,blocker:"paused",arrivedAt:3000}],capacity:[plan.capacity[0]]};
      evidence.recordPlan("manager",scope,pausedPlan);
      const paused=evidence.read("worker",scope,3000);
      expect(paused.blockers).toEqual([{id:"paused",reason:"paused"}]);
      expect(paused.recommendation).toBe("block");
    }finally{db.close();vi.restoreAllMocks();}
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
