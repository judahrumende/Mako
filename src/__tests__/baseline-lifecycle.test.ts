import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import Database from "better-sqlite3";
import {it,expect,vi} from "vitest";
import {createConfiguredAgent,agentDirectory,stateFile} from "../local-config.js";
import {withFinanceDatabase} from "../manual-finance.js";
import {JobStore} from "../state/jobs.js";
import {reconcileVentures} from "../commerce/ventures.js";
import {reconcileCustomerFinders,pauseCustomerFinder,finderAssignment} from "../commerce/customer-finder.js";
import {reconcileBaselineTeams,baselineRoster,baselineTeamEligibility,resolveBaselineMatch} from "../commerce/baseline-roster.js";

const gate=vi.hoisted(()=>({funded:true}));
vi.mock("../commerce/commercial-mandate.js",async orig=>({...await orig<typeof import("../commerce/commercial-mandate.js")>(),commercialEnabled:()=>true}));
vi.mock("../commerce/growth-service.js",async orig=>({...await orig<typeof import("../commerce/growth-service.js")>(),growthWorkerActive:()=>gate.funded}));

it("upgrades a funded team without replacing paused Finder, ambiguous peers or running work",async()=>{
  const home=mkdtempSync(join(tmpdir(),"baseline-lifecycle-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const now=Date.now();
  const assignment={method:9,plan:1,revision:"v1",procedure:"Check exceptions",lessons:[],workerCapUsdCents:100};
  const instructions="Check approved inputs.";
  try{
    for(const [index,id] of ["mira","lee","pat"].entries()){
      const jobId="approved-"+id;
      const dir=await createConfiguredAgent({id,name:id,instructions,openRouterKey:"fixture",businessAssignment:assignment,proposalJobId:jobId});
      const file=join(dir,"agent.json");
      writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],unattended:{maxRequestNanos:10000000}}));
      withFinanceDatabase(db=>{
        db.exec(`CREATE TABLE IF NOT EXISTS worker_approvals(jobId TEXT PRIMARY KEY,agentId TEXT,request TEXT,assignment TEXT,reference TEXT,reserved INTEGER,confirmedAt INTEGER,retiredAt INTEGER);
          CREATE TABLE IF NOT EXISTS growth_worker_commitments(jobId TEXT,agentId TEXT,reference TEXT,amountCents INTEGER,actualCents INTEGER,evidence TEXT,closedAt INTEGER)`);
        const request={id,name:id,instructions,provider:"openai",approval:{jobId,fingerprint:"abc",lessonIds:[],method:9,plan:1}};
        db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,?,NULL)").run(jobId,id,JSON.stringify(request),JSON.stringify(assignment),id,index+1);
        db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,100,0,NULL,NULL)").run(jobId,id,id);
      });
    }
    reconcileVentures([{key:"method-9-plan-1-v1",name:"Audit",brief:"Audit",managerId:"mira",
      startedAt:now-1000,exposure:0,netCents:null,pending:false,completed:false,priority:1,evidence:"Funded"},
      {key:"trial:unfunded",name:"Trial",brief:"Trial",startedAt:now-1000,exposure:0,netCents:null,pending:false,completed:false,priority:1,evidence:"Unfunded",automatic:true}],now);
    const finder=reconcileCustomerFinders()[0];
    pauseCustomerFinder(finder.businessId,true);
    writeFileSync(join(home,"skill-roles.json"),JSON.stringify({roles:["lee","pat"].map(agent=>({
      business:finder.businessId,role:"sales-assistant",agent,skills:[]
    }))}));
    const db=new Database(stateFile(agentDirectory("lee")));
    let before:number;
    try{
      const jobs=new JobStore(db,false);
      jobs.enqueueOnce("existing-handoff","Preserve handoff");
      jobs.claim(Date.now()+1000,Date.now()+60000);
      before=jobs.recent().length;
    }finally{db.close();}
    const rows=reconcileBaselineTeams(now);
    expect(rows).toHaveLength(6);
    expect(rows.find(r=>r.role==="customer-finder")).toMatchObject({assignmentId:finder.id,status:"paused"});
    expect(finderAssignment(finder.businessId)?.status).toBe("paused");
    expect(rows.find(r=>r.role==="sales-assistant")?.status).toBe("unavailable");
    resolveBaselineMatch(finder.businessId,"sales-assistant","lee");
    expect(baselineRoster(finder.businessId).find(r=>r.role==="sales-assistant")).toMatchObject({linkedAgentId:"lee",status:"active"});
    expect(reconcileBaselineTeams(now+1).map(r=>r.assignmentId)).toEqual(rows.map(r=>r.assignmentId));
    expect(baselineTeamEligibility().filter(t=>!t.eligible)).toHaveLength(1);
    const reopened=new Database(stateFile(agentDirectory("lee")));
    try{expect(new JobStore(reopened,false).recent()).toHaveLength(before!);}finally{reopened.close();}
    gate.funded=false;
    expect(baselineRoster(finder.businessId).find(r=>r.role==="sales-assistant")?.status).toBe("unfunded");
    expect(reconcileBaselineTeams(now+2)).toHaveLength(6);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
