import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createConfiguredAgent, setUnattended, stateFile } from "../local-config.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { withFinance } from "../manual-finance.js";
import { addSalesLead, qualifySalesLead } from "../sales.js";
import { pauseFleet } from "../state/fleet-state.js";
import { work } from "../agent/worker.js";
import { salesLead } from "../sales.js";
import { decideOperation } from "../commerce/commercial-mandate.js";
import { chiefConstitution } from "../commerce/chief-constitution.js";
import { runChiefCycle } from "../commerce/chief-cycle.js";

afterEach(() => vi.unstubAllEnvs());

async function fixture() {
  const home = mkdtempSync(join(tmpdir(), "chief-cycle-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", undefined);
  const directory = await createConfiguredAgent({id:"chief-of-staff",name:"Chief",instructions:"Review sales.",openRouterKey:"test"});
  const path = join(directory,"agent.json");
  writeFileSync(path, JSON.stringify({...JSON.parse(readFileSync(path,"utf8")),providerChain:["chatgpt","openai"],unattended:false}));
  const enable = () => setUnattended(directory,{monthlyLimitNanos:100000000,maxRequestNanos:2000000});
  const connect = () => privateWrite("openai-connection.json",JSON.stringify({key:"fixture",checkedAt:Date.now()}));
  const fund = () => withFinance(f=>f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200}));
  const approve = () => {
    withFinance(f=>f.saveBank({name:"Fixture",bsb:"123456",accountNumber:"123456789"}));
    decideOperation(true,0,true);
  };
  return {enable,connect,fund,approve,directory,dispose:()=>rmSync(home,{recursive:true,force:true})};
}

it("respects unattended authority, connection, budget, fleet and Chief pauses",async()=>{
  const f=await fixture();
  try {
    const review=()=>runChiefCycle(Date.now());
    expect(review().status).toBe("blocked");
    f.enable();
    expect(review().status).toBe("blocked");
    f.connect();
    expect(review().status).toBe("blocked");
    f.fund();
    expect(review().status).toBe("blocked");
    f.approve();
    pauseFleet(true);
    expect(review().status).toBe("blocked");
    pauseFleet(false);
    const db=createDatabase(stateFile(f.directory));
    try {
      new JobStore(db.raw,false).pause("Wait for owner");
      expect(review().status).toBe("blocked");
      expect(db.raw.prepare("select count(*) from agent_jobs").pluck().get()).toBe(0);
    } finally {db.close();}
  } finally {f.dispose();}
});

it("uses real sales records, coalesces across restarts and queues recovery only when eligible",async()=>{
  const f=await fixture();
  try{
    f.enable(); f.connect(); f.fund(); f.approve();
    const {lead}=addSalesLead({organization:"Private customer",sourceUrl:"https://example.com",evidence:"Private source"});
    qualifySalesLead(lead.id,"buyer@example.com","Fixture consent");
    const now=Date.now();
    const first=runChiefCycle(now);
    expect(first.status,first.reason).toBe("queued");
    const goal={deadline:now+86400000,remainingCents:1000000,status:"recovery"};
    expect(runChiefCycle(now+7200000,goal).status).toBe("idle");
    const db=createDatabase(stateFile(f.directory));
    try{
      const jobs=new JobStore(db.raw,false);
      const job=jobs.claimQueued(Date.now(),Date.now()+60000);
      if(job.kind!=="fresh") throw Error("Expected a claimable Chief review");
      expect(job.job.id).toBe(first.jobId);
      expect(job.job.prompt).toContain("draft_sales_message");
      expect(job.job.prompt).toContain("Chief constitution revision " + chiefConstitution().revision);
      expect(job.job.prompt).toContain('"priority":"eligible-contact"');
      expect(job.job.prompt).not.toMatch(/Private customer|Private source|buyer@example/);
      jobs.complete(job.job,"Review complete");
    } finally {db.close();}
    expect(runChiefCycle(now+3600001).status).toBe("idle");
    expect(runChiefCycle(now+5000,goal).status).toBe("idle");
    const recovery=runChiefCycle(now+7200000,goal);
    expect(recovery.status,recovery.reason).toBe("queued");
    expect(runChiefCycle(now+7200001,goal).status).toBe("idle");
    const check=createDatabase(stateFile(f.directory));
    try{
      expect(new JobStore(check.raw,false).get(recovery.jobId!)?.prompt).toContain("Recovery review");
      expect(check.raw.prepare("select count(*) from agent_jobs").pluck().get()).toBe(2);
    } finally {check.close();}
  } finally {f.dispose();}
});

it("executes through capped worker tools and stops at the draft without sending",async()=>{
  const f=await fixture();
  try{
    f.enable(); f.connect(); f.fund(); f.approve();
    const {lead}=addSalesLead({organization:"Buyer",sourceUrl:"https://example.com",evidence:"Private source"});
    qualifySalesLead(lead.id,"buyer@example.com","Fixture consent");
    let calls=0;
    vi.stubGlobal("fetch",async(input:RequestInfo | URL)=>{
      const url=String(input instanceof Request?input.url:input);
      if(url==="https://api.openai.com/v1/responses/input_tokens") return Response.json({input_tokens:40});
      if(url!=="https://api.openai.com/v1/responses") throw Error("Unexpected request");
      calls++;
      const output=calls===1 ?
        [{type:"function_call",call_id:"lead",namespace:"workspace",name:"sales_list",arguments:"{}"}] :
        calls===2 ?
        [{type:"function_call",call_id:"draft",namespace:"workspace",name:"draft_sales_message",arguments:JSON.stringify({
          lead_id:lead.id,subject:"Price comparison",body:"We can compare two approved supplier exports for AUD 299. Reply stop to opt out."
        })}] :
        [{type:"message",content:[{type:"output_text",text:"Review the draft."}]}];
      return new Response("data: "+JSON.stringify({type:"response.completed",response:{
        id:"fixture-"+calls,model:"gpt-6-luna",usage:{input_tokens:40,output_tokens:20},output
      }})+"\n\n",{headers:{"Content-Type":"text/event-stream"}});
    });
    const review=runChiefCycle(Date.now());
    expect(review.status,review.reason).toBe("queued");
    expect(await work("chief-of-staff",true)).toMatchObject({state:"succeeded",jobId:review.jobId});
    expect(calls).toBe(3);
    expect(salesLead(lead.id).messages).toMatchObject([{state:"draft",sentAt:null}]);
    decideOperation(false,1,false);
    expect(runChiefCycle(Date.now()+7200000).status).toBe("blocked");
  } finally {vi.unstubAllGlobals(); f.dispose();}
});

it("queues a bounded review when many growth plans are available",async()=>{
  const f=await fixture();
  try{
    f.enable(); f.connect(); f.fund(); f.approve();
    const plan={decision:"decline expansion",policy:{reconciled:false,obligationsClear:false},evidence:{observedDays:30,deliveredOrders:5},
      scenarios:[30,90,180,365].map(day=>({day,orders:5,contributionCents:1000,withoutLargestBuyerCents:500})),
      policyReady:false};
    const growthPlan={availability:"available",authorizesSpending:false,recurring:[],
      plans:Array.from({length:20},(_,i)=>({businessId:"business-"+i,trialId:i+1,source:null,plan}))};
    const goal={deadline:null,remainingCents:1000000,status:"recovery",growthPlan} as unknown as
      NonNullable<Parameters<typeof runChiefCycle>[1]>;
    const result=runChiefCycle(Date.now(),goal);
    expect(result.status,result.reason).toBe("queued");
    const db=createDatabase(stateFile(f.directory));
    try{
      const prompt=new JobStore(db.raw,false).get(result.jobId!)!.prompt;
      expect(prompt.length).toBeLessThanOrEqual(4000);
      expect(prompt).toContain("decline expansion");
      expect(prompt).toContain("no spending authority");
      expect(prompt).toContain("Recovery review");
    }finally{db.close();}
  }finally{f.dispose();}
});
