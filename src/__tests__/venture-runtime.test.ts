import { mkdtempSync,rmSync,readFileSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent,setUnattended } from "../local-config.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { withFinance } from "../manual-finance.js";
import { commercialMandate,decideOperation } from "../commerce/commercial-mandate.js";
import { commercialTick } from "../dashboard/commercial-operation.js";
import { ventureJobActive,venturePage } from "../commerce/ventures.js";
import { growthService } from "../commerce/growth-service.js";
import { withSales } from "../sales-store.js";
import { demandStore } from "../sales-demand.js";
import { withCommercialJobs } from "../commerce/team-dispatch.js";

it("runs the scheduler from Sales, prepares one replacement and withdraws it on succession",async()=>{
  const home=mkdtempSync(join(tmpdir(),"venture-runtime-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL",undefined);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN",undefined);
  const chief="chief-of-staff";
  const now=Date.now(),start=now-4*86400000;
  try{
    const dir=await createConfiguredAgent({id:chief,name:"Chief",instructions:"Draft",openRouterKey:"fixture"});
    const file=join(dir,"agent.json");
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],unattended:false}));
    setUnattended(dir,{monthlyLimitNanos:100000000,maxRequestNanos:2000000});
    privateWrite("openai-connection.json",JSON.stringify({key:"fixture",checkedAt:Date.now()}));
    withFinance(f=>f.saveBank({name:"Fixture",bsb:"123456",accountNumber:"123456789"}));
    withFinance(f=>f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200}));
    const open=(at:number)=>withSales(db=>{
      demandStore(db);
      db.prepare(`INSERT INTO demand_experiments
        (hypothesis,market,channel,startedAt,timeLimitMinutes) VALUES ('private','private','inbound',?,60)`).run(at);
    });
    open(start);
    decideOperation(true,0,true,start+1);
    const tick=async()=>{
      await commercialTick();
      const result=JSON.parse(commercialMandate()!.report!);
      expect(result.error).toBeUndefined();
      return result;
    };
    const finishChief=()=>withCommercialJobs(chief,(_,db)=>db.prepare(
      "UPDATE agent_jobs SET state='succeeded',finished_at=? WHERE id GLOB 'commercial-chief-*'").run(Date.now()));
    expect((await tick()).ventures.active).toBe(1);
    finishChief();
    const first=(await tick()).assignment;
    expect(first.status).toBe("queued");
    expect(ventureJobActive(first.jobId)).toBe(true);
    expect(withSales(db=>demandStore(db).jobAttribution())).toContainEqual({
      jobId:first.jobId,experimentId:1,leadId:null
    });
    withCommercialJobs(chief,(_,db)=>db.prepare(
      "UPDATE agent_jobs SET state='succeeded',finished_at=? WHERE id GLOB 'commercial-venture-*'").run(Date.now()));
    withSales(db=>{
      db.prepare("INSERT INTO demand_time VALUES ('time',1,20,'private')").run();
      for(let i=0;i<10;i++){
        db.prepare(`INSERT INTO sales_leads (id,organization,sourceUrl,evidence,discoveredAt,stage)
          VALUES (?,'private',?,'private',?,'qualified')`).run(String(i),"https://example.invalid/"+i,start);
        db.prepare(`INSERT INTO sales_messages (id,leadId,subject,body,state,createdAt,sentAt)
          VALUES (?,?,'private','private','sent',?,?)`).run(String(i),String(i),start,start+10);
        db.prepare("INSERT INTO demand_quotes VALUES (?,1,?,29900,'private',?)").run(String(i),String(i),now-100);
      }
      demandStore(db).close("Finished");
    });
    expect(ventureJobActive(first.jobId)).toBe(false);
    growthService({action:"reconcile",approved:true,evidence:"Fixture cost review",cashExpensesCents:0,
      laborCents:0,holdsCents:0,otherCommitmentsCents:0});
    const review=await tick();
    expect(review.ventures).toMatchObject({active:0,retired:1});
    expect(review.assignment.status).toBe("queued");
    expect(ventureJobActive(review.assignment.jobId)).toBe(true);
    expect((await tick()).assignment).toBeUndefined();
    open(Date.now());
    expect((await tick()).ventures).toMatchObject({active:1,retired:1});
    expect(ventureJobActive(review.assignment.jobId)).toBe(false);
    expect(venturePage().items[0]).toMatchObject({generation:2,lesson:expect.stringContaining("10 offers")});
    decideOperation(false,1,false);
    expect(await commercialTick()).toBeUndefined();
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
