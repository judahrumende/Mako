import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Database from "better-sqlite3";
import { it, expect, vi } from "vitest";
import { createConfiguredAgent, agentDirectory, stateFile } from "../local-config.js";
import { withFinanceDatabase } from "../manual-finance.js";
import { pauseFleet } from "../state/fleet-state.js";
import { commercialJobAllowed, dispatchTeams, teamRoster } from "../commerce/team-dispatch.js";
import { operationStore } from "../commerce/commercial-mandate.js";
import { work } from "../agent/worker.js";
import { JobStore } from "../state/jobs.js";

const gate=vi.hoisted(()=>({enabled:false,funded:true}));
vi.mock("../commerce/commercial-mandate.js",async orig=>({
  ...await orig<typeof import("../commerce/commercial-mandate.js")>(),
  commercialEnabled:()=>gate.enabled
}));
vi.mock("../commerce/growth-service.js",async orig=>({...await orig<typeof import("../commerce/growth-service.js")>(),growthWorkerActive:()=>gate.funded}));
vi.mock("../inference/openai-session.js",async orig=>({...await orig<typeof import("../inference/openai-session.js")>(),openAiStatus:()=>({connected:true})}));

it("coordinates real queues once and keeps private agent content scoped across restarts",async()=>{
  const home=mkdtempSync(join(tmpdir(),"commercial-team-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const chief="chief-of-staff";
  const assignment={method:9,plan:1,revision:"v1",procedure:"Check exceptions",lessons:[],workerCapUsdCents:100};
  const instructions="Check approved inputs.";
  function use<T>(id:string,action:(jobs:JobStore,db:Database.Database)=>T){
    const db=new Database(stateFile(agentDirectory(id)));
    try{return action(new JobStore(db,false),db);}finally{db.close();}
  }
  try{
    for(const id of [chief,"mira","lee","other"]){
      const assigned=id==="mira"||id==="lee";
      const jobId="approved-"+id;
      const dir=await createConfiguredAgent({id,name:id,instructions,openRouterKey:"fixture",
        ...(assigned?{businessAssignment:assignment,proposalJobId:jobId}:{})});
      const file=join(dir,"agent.json");
      const config=JSON.parse(readFileSync(file,"utf8"));
      writeFileSync(file,JSON.stringify({...config,providerChain:["chatgpt","openai"],unattended:{maxRequestNanos:10000000}}));
      if(assigned) withFinanceDatabase(db=>{
        db.exec(`CREATE TABLE IF NOT EXISTS worker_approvals(jobId TEXT PRIMARY KEY,agentId TEXT,request TEXT,assignment TEXT,reference TEXT,reserved INTEGER,confirmedAt INTEGER,retiredAt INTEGER);
          CREATE TABLE IF NOT EXISTS growth_worker_commitments(jobId TEXT,agentId TEXT,reference TEXT,amountCents INTEGER,actualCents INTEGER,evidence TEXT,closedAt INTEGER)`);
        const request={id,name:id,instructions,provider:"openai",approval:{jobId,fingerprint:"abc",lessonIds:[],method:9,plan:1}};
        db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,?,NULL)").run(jobId,id,JSON.stringify(request),JSON.stringify(assignment),id,id==="mira"?1:2);
        db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,100,0,NULL,NULL)").run(jobId,id,id);
      });
    }
    const tick=()=>dispatchTeams(Date.now());
    operationStore(true,db=>{
      db.exec("CREATE TABLE commercial_decisions(key TEXT PRIMARY KEY,at INTEGER NOT NULL,report TEXT NOT NULL)");
      const statuses=["selected","held","failed","inconclusive"];
      const report={at:123,deadline:456,pivots:[{businessId:"method-9-plan-1-v1",stage:"payment",
        action:{variable:"payment"},feasibility:{shortfallCents:300,limitingFactor:"cash",nextTest:"Check one settlement"}}],
        experiments:statuses.map(status=>({businessId:"method-9-plan-1-v1",corrective:{status}}))};
      db.prepare("INSERT INTO commercial_decisions VALUES('decision-1',123,?)").run(JSON.stringify(report));
    });
    expect(teamRoster()).toEqual([{businessId:"method-9-plan-1-v1",managerId:"mira",agentIds:["lee"]}]);
    expect(tick().queued).toEqual([]);
    gate.enabled=true;
    pauseFleet(true);
    expect(tick().queued).toEqual([]);
    pauseFleet(false);
    const [manager]=tick().queued;
    expect(manager).toMatch(/^commercial-team-/);
    const managerPrompt=use("mira",jobs=>jobs.get(manager)?.prompt??"");
    expect(managerPrompt).toContain("Persisted commercial decision for this Business.");
    expect(managerPrompt).toContain("shortfallCents");
    for(const status of ["selected","held","failed","inconclusive"])expect(managerPrompt).toContain(status);
    expect(tick().queued).toEqual([]);
    expect(commercialJobAllowed("mira",manager)).toBe(true);
    expect(commercialJobAllowed("lee",manager)).toBe(false);
    gate.enabled=false;
    expect(commercialJobAllowed("mira",manager)).toBe(false);
    gate.enabled=true;
    gate.funded=false;
    expect(commercialJobAllowed("mira",manager)).toBe(false);
    gate.funded=true;
    use("mira",(jobs,db)=>{
      db.prepare("UPDATE agent_jobs SET state='succeeded',output=? WHERE id=?").run("VERIFY\nprivate buyer data",manager);
      jobs.pause("Owner pause");
    });
    expect(tick().queued).toEqual([]);
    use("mira",jobs=>jobs.resume());
    const [worker]=tick().queued;
    expect(commercialJobAllowed("lee",worker)).toBe(true);
    use("lee",(jobs,db)=>{
      expect(jobs.get(worker)?.prompt).not.toContain("private buyer data");
      db.prepare("UPDATE agent_jobs SET state='succeeded',output=? WHERE id=?").run("READY\nsecret",worker);
    });
    expect(tick().teams[0].stage).toBe("reported");
    expect(tick().queued).toEqual([]);
    expect(use("other",jobs=>jobs.recent())).toEqual([]);
    expect(use(chief,jobs=>jobs.recent())).toHaveLength(2);
    expect(use("mira",jobs=>jobs.get(worker+"-report")?.output)).not.toContain("secret");
    use("lee",(jobs,db)=>{
      db.exec(`INSERT INTO chief_conversations(id,title,updatedAt) VALUES('thread','Buyer',10);
        INSERT INTO chief_messages(id,conversationId,text,prompt,createdAt,delegationId,sender)
        VALUES('work','thread','Check','Check',10,'delegation','Chief of Staff')`);
      jobs.enqueueOnce("worker-chat-work","Check","Scoped work draft");
    });
    const [revision]=tick().queued;
    expect(revision).toMatch(/^commercial-team-/);
    expect(revision).not.toBe(worker);
    expect(commercialJobAllowed("lee",revision)).toBe(true);
    expect(use("lee",jobs=>jobs.get(revision)?.prompt)).toContain("Scoped work draft");
    expect(tick().queued).toEqual([]);
    expect(teamRoster()[0].managerId).toBe("mira");
    gate.enabled=false;
    const fetchSpy=vi.spyOn(globalThis,"fetch").mockRejectedValue(new Error("No network allowed"));
    try{
      expect(await work("lee",true)).toMatchObject({state:"failed",jobId:revision});
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(use("lee",jobs=>jobs.pauseReason())).toBeFalsy();
    }finally{fetchSpy.mockRestore();}
  }finally{
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
  }
});
