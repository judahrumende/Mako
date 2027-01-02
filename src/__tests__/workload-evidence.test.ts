import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import Database from "better-sqlite3";
import {expect,it,vi} from "vitest";
import {agentDirectory,createConfiguredAgent,stateFile} from "../local-config.js";
import {JobStore} from "../state/jobs.js";
import {createWorkloadEvidence,type WorkloadPlan} from "../commerce/workload-evidence.js";
import {operationStore} from "../commerce/commercial-store.js";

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
      plan.capacity.push({...plan.capacity[0],agentId:"peer",end:28000,
        commitments:[{start:4000,end:6000}]});
      evidence.recordPlan("manager",scope,plan);
      const next=evidence.read("worker",scope,3000);
      expect(next.windows[0].gapMs).toBe(0);
      expect(next.revision).not.toBe(first.revision);
      expect(next.evidenceChange).toContain("capacity");

      operationStore(true,db=>{
        db.exec("CREATE TABLE managed_drains(agentId TEXT PRIMARY KEY,businessId TEXT NOT NULL,body TEXT NOT NULL)");
        db.prepare("INSERT INTO managed_drains VALUES(?,?,?)")
          .run("peer","b",JSON.stringify({businessId:"b",agentId:"peer",state:"draining"}));
      });
      const draining=evidence.read("manager",scope,3000);
      expect(draining.windows[0]).toMatchObject({totalMs:25000,gapMs:15000});
      expect(draining.commitments).toContainEqual({agentId:"peer",start:4000,end:6000});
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

it("keeps a draining peer's assigned work attributed while excluding its capacity",async()=>{
  const home=mkdtempSync(join(tmpdir(),"workload-drain-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    for(const id of ["worker","peer"])await createConfiguredAgent({id,name:id,instructions:"Private",openRouterKey:"fixture"});
    const workerDb=new Database(stateFile(agentDirectory("worker")));
    const peerDb=new Database(stateFile(agentDirectory("peer")));
    const clock=vi.spyOn(Date,"now").mockReturnValue(1000);
    try{
      const workerJobs=new JobStore(workerDb);
      workerJobs.enqueueOnce("observed-order","Finished order");
      const observed=workerJobs.claim(1000,5000,false,"observed-order")!;
      clock.mockReturnValue(2000);
      workerJobs.complete(observed,"Delivered");

      const peerJobs=new JobStore(peerDb);
      clock.mockReturnValue(2500);
      peerJobs.enqueueOnce("assigned-order","Existing assigned order");
      const assigned=peerJobs.claim(2500,5000,false,"assigned-order")!;

      operationStore(true,db=>{
        db.exec(`CREATE TABLE business_work_subjects(
          businessId TEXT NOT NULL,kind TEXT NOT NULL,subjectId TEXT NOT NULL,ownerId TEXT,
          PRIMARY KEY(businessId,kind,subjectId));
          CREATE TABLE business_work(
          key TEXT PRIMARY KEY,businessId TEXT NOT NULL,kind TEXT NOT NULL,subjectId TEXT NOT NULL,
          action TEXT NOT NULL,revision TEXT NOT NULL,eligible TEXT NOT NULL,prompt TEXT NOT NULL,dueAt INTEGER NOT NULL,
          claimant TEXT,generation INTEGER NOT NULL,expiresAt INTEGER,state TEXT NOT NULL,
          jobId TEXT UNIQUE,effectId TEXT NOT NULL UNIQUE,progress TEXT NOT NULL,output TEXT);
          CREATE TABLE business_work_events(
          sequence INTEGER PRIMARY KEY,workKey TEXT NOT NULL,generation INTEGER NOT NULL,at INTEGER NOT NULL,
          event TEXT NOT NULL,evidence TEXT NOT NULL);
          CREATE TABLE managed_drains(agentId TEXT PRIMARY KEY,businessId TEXT NOT NULL,body TEXT NOT NULL);`);
        const insert=db.prepare(`INSERT INTO business_work(
          key,businessId,kind,subjectId,action,revision,eligible,prompt,dueAt,claimant,generation,
          expiresAt,state,jobId,effectId,progress,output)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
        const work=(key:string,state:string,claimant:string|null,jobId:string|null,eligible:string[])=>{
          db.prepare("INSERT INTO business_work_subjects VALUES('b','service',?,NULL)").run(key);
          insert.run(key,"b","service",key,"order","r1",JSON.stringify(eligible),"Fixture order",28000,
            claimant,1,10000,state,jobId,"effect-"+key,"Recorded fixture work",null);
        };
        work("observed","completed","worker",observed.id,["worker"]);
        work("assigned","assigned","peer",assigned.id,["peer"]);
        for(let i=0;i<40;i++)work("ready-"+i,"ready",null,null,["worker"]);
        db.prepare("INSERT INTO managed_drains VALUES(?,?,?)")
          .run("peer","b",JSON.stringify({businessId:"b",agentId:"peer",state:"draining"}));
      });

      const evidence=createWorkloadEvidence(()=>[{businessId:"b",managerId:"manager",agentIds:["worker","peer"],
        roles:{worker:"delivery",peer:"delivery"}}]);
      const result=evidence.read("manager",{businessId:"b",requesterId:"worker",role:"delivery"},3000);
      expect(result.windows[0]).toMatchObject({totalMs:25000,gapMs:15000});
      expect(result.commitments).toContainEqual({agentId:"peer",start:2500,end:3500});
    }finally{workerDb.close();peerDb.close();vi.restoreAllMocks();}
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("uses observed queue durations and keeps funding and provider throttling as blockers",async()=>{
  const home=mkdtempSync(join(tmpdir(),"workload-queue-evidence-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    await createConfiguredAgent({id:"worker",name:"worker",instructions:"Private",openRouterKey:"fixture"});
    const store=new Database(stateFile(agentDirectory("worker")));
    const clock=vi.spyOn(Date,"now").mockReturnValue(1000);
    try{
      const jobs=new JobStore(store);
      const completed=jobs.enqueueOnce("completed-order","Observed order");
      const claimed=jobs.claim(1000,5000,false,"completed-order");
      clock.mockReturnValue(2000);
      jobs.complete(claimed!,"Order done");
      const funding=jobs.enqueueOnce("funding-order","Blocked funding order");
      const throttle=jobs.enqueueOnce("throttle-order","Blocked throttle order");
      const fundingClaim=jobs.claim(2000,5000,false,"funding-order");
      jobs.interrupt(fundingClaim!,{kind:"budget",description:"Approved spending limit reached."},"fail");
      const throttleClaim=jobs.claim(2000,5000,false,"throttle-order");
      jobs.interrupt(throttleClaim!,{kind:"definitive-throttle",description:"Provider rejected the request with HTTP 429."},"fail");
      operationStore(true,db=>{
        db.exec(`CREATE TABLE business_work_subjects(businessId TEXT,kind TEXT,subjectId TEXT,ownerId TEXT,
          PRIMARY KEY(businessId,kind,subjectId));
          CREATE TABLE business_work(key TEXT PRIMARY KEY,businessId TEXT,kind TEXT,subjectId TEXT,action TEXT,revision TEXT,
            eligible TEXT,prompt TEXT,dueAt INTEGER,claimant TEXT,generation INTEGER,expiresAt INTEGER,state TEXT,
            jobId TEXT UNIQUE,effectId TEXT UNIQUE,progress TEXT,output TEXT);
          CREATE TABLE business_work_events(sequence INTEGER PRIMARY KEY,workKey TEXT,generation INTEGER,at INTEGER,event TEXT,evidence TEXT);`);
        const insert=db.prepare(`INSERT INTO business_work VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
        const add=(key:string,state:string,claimant:string|null,job:string|null)=>{
          db.prepare("INSERT INTO business_work_subjects VALUES('b','service',?,NULL)").run(key);
          insert.run(key,"b","service",key,"order","r1",JSON.stringify(["worker"]),"Fixture order",28000,
            claimant,1,10000,state,job,"effect-"+key,"Recorded",null);
        };
        add("completed","completed","worker",completed);
        add("funding","blocked","worker",funding);
        add("throttle","blocked","worker",throttle);
        for(let i=0;i<40;i++)add("ready-"+i,"ready",null,null);
      });
      const evidence=createWorkloadEvidence(()=>[{businessId:"b",managerId:"manager",agentIds:["worker","alias"],
        roles:{worker:"delivery",alias:"delivery"}}],(_,id)=>id==="alias"?"worker":id);
      const result=evidence.read("manager",{businessId:"b",requesterId:"worker",role:"delivery"},3000);
      expect(result.windows[0]).toMatchObject({units:40,requiredMs:40000,gapMs:15000,unknown:false});
      expect(result.missing).not.toContain("Observed duration for order");
      expect(result.recommendation).toBe("clone");
      expect(result.blockers).toEqual([
        {id:"funding",reason:"funding"},{id:"throttle",reason:"provider throttling"}
      ]);
      jobs.pause("Owner paused this Agent");
      const paused=evidence.read("manager",{businessId:"b",requesterId:"worker",role:"delivery"},3000);
      expect(paused.missing).toContain("Current compatible capacity");
      expect(paused.recommendation).toBe("observe");
      jobs.resume();
      store.prepare("UPDATE agent_jobs SET work_ms=0 WHERE id=?").run(completed);
      const unknown=evidence.read("manager",{businessId:"b",requesterId:"worker",role:"delivery"},3000);
      expect(unknown.windows[0]).toMatchObject({unknown:true,gapMs:0});
      expect(unknown.recommendation).toBe("observe");
      store.prepare("UPDATE agent_jobs SET work_ms=1000 WHERE id=?").run(completed);
      const busyId=jobs.enqueueOnce("busy-untracked","Unattributed running work");
      jobs.claim(3000,9000,false,"busy-untracked");
      const busy=evidence.read("manager",{businessId:"b",requesterId:"worker",role:"delivery"},3000);
      expect(busy.missing).toContain("Current compatible capacity");
      expect(busy.recommendation).toBe("observe");
      expect(jobs.get(busyId)?.state).toBe("running");
    }finally{store.close();vi.restoreAllMocks();}
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
