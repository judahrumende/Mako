import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it,vi} from "vitest";
import {createConfiguredAgent,setUnattended} from "../local-config.js";
import {privateWrite} from "../inference/chatgpt-session.js";
import {withFinance,withFinanceDatabase} from "../manual-finance.js";
import {BUSINESS_PLAYBOOKS} from "../business-playbook-catalog.js";
import {reconcileVentures} from "../commerce/ventures.js";
import {reconcileCustomerFinders,managerProspects} from "../commerce/customer-finder.js";
import {runDiscoverySchedules,discoveryScheduleStatus,type DiscoverySource} from "../commerce/discovery-scheduler.js";
import {commercialEnabled,commercialMandate,decideOperation,operationStore} from "../commerce/commercial-mandate.js";
import {fleetPaused,pauseFleet} from "../state/fleet-state.js";

vi.mock("../commerce/commercial-launch-clock.js",async original=>({...await original<typeof import("../commerce/commercial-launch-clock.js")>(),startCommercialClockIfReady:()=>{}}));
vi.mock("../commerce/growth-service.js",async original=>({...await original<typeof import("../commerce/growth-service.js")>(),growthWorkerActive:()=>true}));

it.each(["fleet-lockdown","mandate-disabled","emergency-marker"] as const)("observes the discovery gate under real %s",async boundary=>{
  const home=mkdtempSync(join(tmpdir(),"discovery-real-lockdown-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL",undefined);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN",undefined);
  const now=Date.now();
  try{
    const chiefDir=await createConfiguredAgent({id:"chief-of-staff",name:"Chief",instructions:"Fixture",openRouterKey:"fixture"});
    const chiefFile=join(chiefDir,"agent.json");
    writeFileSync(chiefFile,JSON.stringify({...JSON.parse(readFileSync(chiefFile,"utf8")),providerChain:["chatgpt","openai"],unattended:false}));
    setUnattended(chiefDir,{monthlyLimitNanos:100000000,maxRequestNanos:2000000});
    privateWrite("openai-connection.json",JSON.stringify({key:"fixture",checkedAt:now}));
    const managerId="mira",{method,plan}=BUSINESS_PLAYBOOKS[0];
    const assignment={method,plan,revision:"v1",procedure:"Manage",lessons:[],workerCapUsdCents:100};
    const dir=await createConfiguredAgent({id:managerId,name:managerId,instructions:"Manage",openRouterKey:"fixture",businessAssignment:assignment,proposalJobId:"approved-mira"});
    const file=join(dir,"agent.json");
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],unattended:{maxRequestNanos:10000000}}));
    withFinanceDatabase(db=>{
      db.exec("CREATE TABLE IF NOT EXISTS worker_approvals(jobId TEXT PRIMARY KEY,agentId TEXT,request TEXT,assignment TEXT,reference TEXT,reserved INTEGER,confirmedAt INTEGER,retiredAt INTEGER); CREATE TABLE IF NOT EXISTS growth_worker_commitments(jobId TEXT,agentId TEXT,reference TEXT,amountCents INTEGER,actualCents INTEGER,evidence TEXT,closedAt INTEGER);");
      const request={id:managerId,name:managerId,instructions:"Manage",provider:"openai",approval:{jobId:"approved-mira",fingerprint:"fixture",lessonIds:[],method,plan}};
      db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,?,NULL)").run("approved-mira",managerId,JSON.stringify(request),JSON.stringify(assignment),managerId,now);
      db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,100,0,NULL,NULL)").run("approved-mira",managerId,managerId);
    });
    withFinance(f=>{f.saveBank({name:"Fixture",bsb:"123456",accountNumber:"123456789"});f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200});});
    reconcileVentures([{key:`method-${method}-plan-${plan}-v1`,name:managerId,brief:"Offer",managerId,startedAt:now-1000,exposure:0,netCents:null,pending:true,completed:false,priority:1,evidence:"Fixture evidence"}],now);
    decideOperation(true,0,true,now);
    expect(commercialEnabled()).toBe(true);
    const [finder]=reconcileCustomerFinders();
    expect(finder?.status).toBe("active");
    let release!:()=>void,started!:()=>void;
    const ready=new Promise<void>(r=>{started=r;});
    const hold=new Promise<void>(r=>{release=r;});
    let reads=0;
    const source:DiscoverySource={id:"paid-lockdown",kind:"requests",candidates:()=>[finder.businessId],
      inventory:()=>({key:"approved-v1",permission:"Fixture-only paid request",dailyPages:2,dailyCostCents:20,pageCostCents:10,intervalMs:1000}),
      async read(){reads++;started();await hold;return {nextCursor:"saved-page",costCents:10,prospects:[{identity:"fixture-buyer",source:"paid-lockdown",observedAt:now-1000,fit:"Matches",need:"Fixture request",contact:"unknown"}]};}};
    const running=runDiscoverySchedules(now,[source]);
    await ready;
    if(boundary==="fleet-lockdown")pauseFleet(true);
    else if(boundary==="mandate-disabled")decideOperation(false,commercialMandate()!.revision,true,now+1);
    else writeFileSync(join(home,"emergency-lock.json"),"{}");
    expect(fleetPaused()).toBe(boundary==="fleet-lockdown");
    expect(commercialMandate()!.enabled).toBe(boundary==="mandate-disabled"?0:1);
    expect(commercialEnabled()).toBe(false);
    release();
    await running;
    if(boundary==="emergency-marker"){
      expect(managerProspects(finder.businessId,finder.managerId)).toHaveLength(0);
      expect(operationStore(false,db=>db.prepare("SELECT state,cursor FROM discovery_jobs WHERE businessId=? AND sourceId=?").get(finder.businessId,source.id)))
        .toEqual({state:"received",cursor:null});
      let additionalReads=0;
      const additional:DiscoverySource={...source,id:"paid-lockdown-second",async read(){additionalReads++;return {nextCursor:null,costCents:10,prospects:[]};}};
      await runDiscoverySchedules(now+1000,[additional]);
      expect(additionalReads).toBe(0);
      rmSync(join(home,"emergency-lock.json"),{force:true});
      expect(commercialEnabled()).toBe(true);
      await runDiscoverySchedules(now+2000,[source]);
      expect(reads).toBe(1);
      expect(managerProspects(finder.businessId,finder.managerId)).toHaveLength(1);
      return;
    }
    expect(managerProspects(finder.businessId,finder.managerId)).toHaveLength(0);
    expect(discoveryScheduleStatus(finder.businessId,finder.managerId,now,[source]).sources[0]).toMatchObject({state:"blocked",cursor:null,pagesToday:1,costTodayCents:10,completedPages:0});
    expect(operationStore(false,db=>db.prepare("SELECT state,cursor FROM discovery_jobs WHERE businessId=? AND sourceId=?").get(finder.businessId,source.id))).toEqual({state:"received",cursor:null});
    await runDiscoverySchedules(now+1000,[source]);
    expect(reads).toBe(1);
    if(boundary==="fleet-lockdown")pauseFleet(false);
    else decideOperation(true,commercialMandate()!.revision,true,now+2);
    expect(fleetPaused()).toBe(false);
    expect(commercialEnabled()).toBe(true);
    await runDiscoverySchedules(now+2000,[source]);
    expect(reads).toBe(1);
    expect(managerProspects(finder.businessId,finder.managerId)).toHaveLength(1);
    expect(discoveryScheduleStatus(finder.businessId,finder.managerId,now+2000,[source]).sources[0]).toMatchObject({state:"ready",cursor:"saved-page",pagesToday:1,costTodayCents:10,completedPages:1});
  }finally{pauseFleet(false);vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);
