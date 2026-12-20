import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import Database from "better-sqlite3";
import {it,expect,vi} from "vitest";
import {createConfiguredAgent,agentDirectory,stateFile} from "../local-config.js";
import {withFinanceDatabase} from "../manual-finance.js";
import {reconcileVentures} from "../commerce/ventures.js";
import {reconcileCustomerFinders,handoffProspect,finderAssignment} from "../commerce/customer-finder.js";
import {reconcileBaselineTeams} from "../commerce/baseline-roster.js";
import {recordBusinessCase,dispatchBusinessCases,caseJobRole} from "../commerce/universal-dispatch.js";
import {reviewBusinessStackRevision} from "../skills/business-stack.js";
import {pauseFleet} from "../state/fleet-state.js";
import {reconcileUniversalIntake} from "../commerce/universal-intake.js";
import {commercialJobAllowed} from "../commerce/team-dispatch.js";
import {JobStore} from "../state/jobs.js";
const gate=vi.hoisted(()=>({enabled:true,funded:true}));
vi.mock("../commerce/commercial-mandate.js",async orig=>({...await orig<typeof import("../commerce/commercial-mandate.js")>(),commercialEnabled:()=>gate.enabled}));
vi.mock("../commerce/growth-service.js",async orig=>({...await orig<typeof import("../commerce/growth-service.js")>(),growthWorkerActive:()=>gate.funded}));
vi.mock("../inference/openai-session.js",async orig=>({...await orig<typeof import("../inference/openai-session.js")>(),openAiStatus:()=>({connected:true})}));

it("routes a disputed delivery through one accountable Care lead and scoped helpers",async()=>{
  const home=mkdtempSync(join(tmpdir(),"universal-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const now=Date.now(), assignment={method:9,plan:1,revision:"v1",procedure:"Review",lessons:[],workerCapUsdCents:100};
  const instructions="Check approved inputs.";
  function use<T>(fn:(jobs:JobStore,db:Database.Database)=>T){
    const db=new Database(stateFile(agentDirectory("mira")));
    try{return fn(new JobStore(db,false),db);}finally{db.close();}
  }
  try{
    for(const id of ["chief-of-staff","mira"]){
      const jobId="approved-"+id;
      const dir=await createConfiguredAgent({id,name:id,instructions,openRouterKey:"fixture",
        ...(id==="mira"?{businessAssignment:assignment,proposalJobId:jobId}:{})});
      const file=join(dir,"agent.json"), config=JSON.parse(readFileSync(file,"utf8"));
      writeFileSync(file,JSON.stringify({...config,providerChain:["chatgpt","openai"],unattended:{maxRequestNanos:10000000}}));
      if(id==="mira")withFinanceDatabase(db=>{
        db.exec(`CREATE TABLE IF NOT EXISTS worker_approvals(jobId TEXT PRIMARY KEY,agentId TEXT,request TEXT,assignment TEXT,reference TEXT,reserved INTEGER,confirmedAt INTEGER,retiredAt INTEGER);
          CREATE TABLE IF NOT EXISTS growth_worker_commitments(jobId TEXT,agentId TEXT,reference TEXT,amountCents INTEGER,actualCents INTEGER,evidence TEXT,closedAt INTEGER)`);
        const request={id,name:id,instructions,provider:"openai",approval:{jobId,fingerprint:"abc",lessonIds:[],method:9,plan:1}};
        db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,?,NULL)").run(jobId,id,JSON.stringify(request),JSON.stringify(assignment),id,1);
        db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,100,0,NULL,NULL)").run(jobId,id,id);
      });
    }
    reconcileVentures([{key:"method-9-plan-1-v1",name:"Mira",brief:"Offer",managerId:"mira",startedAt:now-1000,exposure:0,netCents:null,pending:false,completed:false,priority:1,evidence:"Funded"}],now);
    reconcileCustomerFinders(); const [baseline]=reconcileBaselineTeams(now);
    const finder=finderAssignment(baseline.businessId)!;
    handoffProspect(baseline.businessId,finder.id,{identity:"Buyer",source:"https://example.org/request",
      observedAt:now-1000,fit:"Supported service",need:"Clean a CSV",contact:"unknown",
      sourceKind:"request",fitEvidence:"supported",offerId:"csv-cleanup",deadline:now+60000});
    expect(reconcileUniversalIntake(now)).toBe(1);
    const [sales]=dispatchBusinessCases(now).queued;
    expect(caseJobRole("mira",sales)?.role).toBe("sales-assistant");
    expect(use(j=>j.get(sales)?.prompt)).toContain("Research handoff grants no contact permission.");
    use((_,db)=>db.prepare("UPDATE agent_jobs SET state='succeeded',output=? WHERE id=?")
      .run(JSON.stringify({evidence:["https://example.org/request"],blocker:"",next:"Review permission",proposal:"Check contact permission."}),sales));
    dispatchBusinessCases(now);
    const input={businessId:baseline.businessId,managerId:"mira",subject:"order-1",kind:"damaged-dispute" as const,
      revision:"r1",observedAt:now,source:"complaint-1",evidence:"Damaged delivery; amount disputed."};
    recordBusinessCase(input);
    expect(()=>recordBusinessCase({...input,managerId:"other"})).toThrow();
    const result=dispatchBusinessCases(now);
    expect(result.queued).toHaveLength(1);
    const lead=result.queued[0];
    expect(commercialJobAllowed("mira",lead)).toBe(true);
    expect(commercialJobAllowed("other",lead)).toBe(false);
    expect(dispatchBusinessCases(now+1).queued).toEqual([]);
    gate.funded=false;
    expect(commercialJobAllowed("mira",lead)).toBe(false);
    gate.funded=true;
    use((_,db)=>db.prepare("UPDATE agent_jobs SET state='succeeded',output=? WHERE id=?")
      .run(JSON.stringify({evidence:["complaint-1"],blocker:"",next:"Review reply",proposal:"Acknowledge damage and disputed amount."}),lead));
    const helper=dispatchBusinessCases(now+2).queued[0];
    expect(helper).toBeTruthy();
    expect(use(j=>j.get(helper)?.prompt)).not.toContain("Damaged delivery; amount disputed.");
    expect(caseJobRole("mira",helper)?.role).toBe("delivery-coordinator");
    expect(dispatchBusinessCases(now+3).queued).toEqual([]);
    const finish=(id:string,source:string)=>use((_,db)=>db.prepare(
      "UPDATE agent_jobs SET state='succeeded',output=? WHERE id=?")
      .run(JSON.stringify({evidence:[source],blocker:"",next:"Manager review",proposal:"Review the recorded evidence."}),id));
    finish(helper,input.source);
    const money=dispatchBusinessCases(now+4).queued[0];
    expect(caseJobRole("mira",money)?.role).toBe("money-monitor");
    finish(money,input.source);
    expect(dispatchBusinessCases(now+5).queued).toEqual([]);
    expect(use(j=>j.get(money+"-case-report")?.state)).toBe("succeeded");
    const routes=[["discovery","customer-finder"],["enquiry","sales-assistant"],["order","delivery-coordinator"],
      ["receipt","money-monitor"],["complaint","customer-care"],["offer-contradiction","offer-analyst"]] as const;
    for(const [kind,role] of routes){
      const source="source-"+kind;
      recordBusinessCase({...input,kind,subject:kind,source,revision:"r1"});
      const [id]=dispatchBusinessCases(now+6).queued;
      expect(caseJobRole("mira",id)?.role).toBe(role);
      expect(commercialJobAllowed("other",id)).toBe(false);
      pauseFleet(true);
      expect(commercialJobAllowed("mira",id)).toBe(false);
      pauseFleet(false);
      finish(id,source);
      dispatchBusinessCases(now+7);
    }
    recordBusinessCase({...input,kind:"enquiry",subject:"new",source:"new-source"});
    const [stale]=dispatchBusinessCases(now+8).queued;
    recordBusinessCase({...input,kind:"enquiry",subject:"new",source:"new-source",revision:"r2",observedAt:now+1});
    expect(commercialJobAllowed("mira",stale)).toBe(false);
    reviewBusinessStackRevision("sales-assistant","business-stack-1","retired");
    expect(dispatchBusinessCases(now+9).queued).toEqual([]);
    reviewBusinessStackRevision("sales-assistant","business-stack-1","approved");
  }finally{gate.funded=true;vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
