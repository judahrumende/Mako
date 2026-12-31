import {readBusinessWorkReport,recordBusinessWorkQualityFailure} from "../commerce/business-work-report.js";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { withFinanceDatabase } from "../manual-finance.js";
import { pauseFleet } from "../state/fleet-state.js";
import { withCommercialJobs } from "../commerce/team-dispatch.js";
import { operationStore } from "../commerce/commercial-store.js";
import { work } from "../agent/worker.js";
import * as localLoop from "../agent/local-loop.js";
import { offerBusinessWork, dispatchBusinessWork, businessWorkClaims, startBusinessWork, completeBusinessWork, beginBusinessEffect, confirmBusinessEffect, renewBusinessWork, reconcileBusinessWork, handoverBusinessSubject, businessWorkAllowed, withdrawBusinessWork, recoverExpiredBusinessWork, reconcileBoundBusinessEffect } from "../commerce/work-claims.js";

const gate=vi.hoisted(()=>({enabled:true,funded:true}));
vi.mock("../commerce/commercial-mandate.js",async orig=>({
  ...await orig<typeof import("../commerce/commercial-mandate.js")>(), commercialEnabled:()=>gate.enabled
}));
vi.mock("../commerce/growth-service.js",async orig=>({...await orig<typeof import("../commerce/growth-service.js")>(),growthWorkerActive:()=>gate.funded}));
vi.mock("../inference/openai-session.js",async orig=>({...await orig<typeof import("../inference/openai-session.js")>(),openAiStatus:()=>({connected:true})}));

async function fleet(two=false) {
  const home=mkdtempSync(join(tmpdir(),"work-claims-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const assignment={method:9,plan:1,revision:"v1",procedure:"Check exceptions",lessons:[],workerCapUsdCents:100};
  for(const id of ["chief-of-staff","mira","lee",...(two?["nora","zoe"]:[])]) {
    const assigned=id!=="chief-of-staff", jobId="approved-"+id;
    const binding=["nora","zoe"].includes(id)?{...assignment,method:10}:assignment;
    const dir=await createConfiguredAgent({id,name:id,instructions:"Check approved inputs.",openRouterKey:"fixture",
      ...(assigned?{businessAssignment:binding,proposalJobId:jobId}:{})});
    const file=join(dir,"agent.json"), config=JSON.parse(readFileSync(file,"utf8"));
    writeFileSync(file,JSON.stringify({...config,providerChain:["chatgpt","openai"],unattended:{maxRequestNanos:10000000}}));
    if(assigned) withFinanceDatabase(db=>{
      db.exec(`CREATE TABLE IF NOT EXISTS worker_approvals(jobId TEXT PRIMARY KEY,agentId TEXT,request TEXT,assignment TEXT,reference TEXT,reserved INTEGER,confirmedAt INTEGER,retiredAt INTEGER);
        CREATE TABLE IF NOT EXISTS growth_worker_commitments(jobId TEXT,agentId TEXT,reference TEXT,amountCents INTEGER,actualCents INTEGER,evidence TEXT,closedAt INTEGER)`);
      const request={id,name:id,instructions:"Check approved inputs.",provider:"openai",approval:{jobId,fingerprint:"abc",lessonIds:[],method:9,plan:1}};
      db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,?,NULL)").run(jobId,id,JSON.stringify(request),JSON.stringify(binding),id,["mira","nora"].includes(id)?1:2);
      db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,100,0,NULL,NULL)").run(jobId,id,id);
    });
  }
  return ()=>{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});};
}

const business="method-9-plan-1-v1";
const unit=(subject:string)=>({businessId:business,subject:{kind:"deliverable",id:subject},action:"review",revision:"v1",
  eligible:["mira","lee"],prompt:"Review the approved order.",dueAt:1000});

it("claims one canonical action and leaves another item available to the losing Agent",async()=>{
  const close=await fleet();
  try{
    offerBusinessWork("mira",unit("one"));
    offerBusinessWork("mira",unit("two"));
    const first=dispatchBusinessWork(business,"mira",1000);
    const second=dispatchBusinessWork(business,"lee",1000);
    expect(first?.subject.id).toBe("one");
    expect(second?.subject.id).toBe("two");
    expect(businessWorkClaims(business).map(c=>c.claimant).sort()).toEqual(["lee","mira"]);
    expect(withCommercialJobs("mira",jobs=>jobs.get(first!.jobId)?.state,true)).toBe("queued");
    expect(dispatchBusinessWork(business,"lee",1000)).toBeUndefined();
    const token=startBusinessWork("mira",first!.jobId,1001);
    expect(token.kind).toBe("started");
    completeBusinessWork(first!, "verified",1002);
    expect(dispatchBusinessWork(business,"mira",1003)).toBeUndefined();
  }finally{close();}
});

it("serializes independent dispatchers and records one effect across restart",async()=>{
  const close=await fleet();
  try {
    const home=process.env.ARCHIPELAGO_HOME!;
    offerBusinessWork("mira",{...unit("canonical"),aliases:["alternate"]});
    const alias=offerBusinessWork("mira",{...unit("alternate")});
    expect(alias.subject.id).toBe("canonical");
    const childFile=join(process.cwd(),"src/__tests__/fixtures/business-work-claim-dispatch-child.ts");
    const gateRegister=join(process.cwd(),"src/__tests__/fixtures/business-work-claim-gates-register.mjs");
    const children=["mira","lee"].map(agent=>{
      const child=spawn(process.execPath,["--import","tsx","--import",gateRegister,childFile,agent,home],
        {env:{...process.env,ARCHIPELAGO_HOME:home},stdio:["ignore","pipe","pipe"]});
      let output="";
      child.stdout.on("data",data=>output+=data);
      child.stderr.on("data",data=>output+=data);
      let deadlineHit=false;
      let forceKill:ReturnType<typeof setTimeout>|undefined;
      let deadline:ReturnType<typeof setTimeout>|undefined;
      const done=new Promise<void>((resolve,reject)=>{
        deadline=setTimeout(()=>{
          deadlineHit=true;
          child.kill("SIGTERM");
          forceKill=setTimeout(()=>{if(child.exitCode===null)child.kill("SIGKILL");},1000);
        },20000);
        child.once("error",error=>{
          if(deadline)clearTimeout(deadline);
          if(forceKill)clearTimeout(forceKill);
          reject(error);
        });
        child.once("close",(code,signal)=>{
          if(deadline)clearTimeout(deadline);
          if(forceKill)clearTimeout(forceKill);
          if(deadlineHit)reject(Error(`Child ${agent} exceeded its 20000ms deadline: ${output}`));
          else if(code===0)resolve();
          else reject(Error(`Child ${agent} exited ${code??signal}: ${output}`));
        });
      });
      void done.catch(()=>{});
      return {child,done};
    });
    try {
      const until=Date.now()+15000;
      while (!["mira","lee"].every(agent=>existsSync(join(home,"ready-"+agent)))) {
        if (Date.now()>until) throw Error("Dispatch barrier timed out.");
        await delay(10);
      }
      writeFileSync(join(home,"go"),"go");
      await Promise.all(children.map(c=>c.done));
    } finally {
      for (const {child} of children) if (child.exitCode===null) child.kill("SIGKILL");
      await Promise.all(children.map(({done})=>done.catch(()=>undefined)));
    }
    const results=["mira","lee"].map(agent=>JSON.parse(readFileSync(join(home,"result-"+agent),"utf8")));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(readFileSync(join(home,"provider-receipts"),"utf8").trim().split("\n")).toHaveLength(1);
    expect(businessWorkClaims(business)).toMatchObject([{state:"completed",output:"verified"}]);
    expect(dispatchBusinessWork(business,"mira",1005)).toBeUndefined();
    expect(dispatchBusinessWork(business,"lee",1005)).toBeUndefined();
  } finally { close(); }
},30000);

it("keeps protected owners, rejects stale generations and reconciles uncertain effects",async()=>{
  const close=await fleet();
  try {
    const protectedWork={...unit("order-1"),subject:{kind:"order",id:"order-1"},ownerId:"mira"};
    offerBusinessWork("mira",protectedWork);
    expect(dispatchBusinessWork(business,"lee",1000)).toBeUndefined();
    const claim=dispatchBusinessWork(business,"mira",1000)!;
    startBusinessWork("mira",claim.jobId,1001);
    renewBusinessWork(claim,1002,"Checking order");
    expect(businessWorkClaims(business)[0]).toMatchObject({claimant:"mira",progress:"Checking order",expiresAt:901002});
    const binding={provider:"fixture",account:"original",operationId:"op-1",reservationId:"reservation-1"};
    beginBusinessEffect(claim,1003,binding);
    expect(()=>beginBusinessEffect(claim,1004)).toThrow();
    expect(()=>completeBusinessWork(claim,"result",1004)).toThrow();
    expect(()=>reconcileBusinessWork("mira",claim,{kind:"retry-safe",evidence:"Lease expired"},901003)).toThrow();
    const blocked=reconcileBusinessWork("mira",claim,{kind:"unknown",evidence:"Provider acknowledgement lost"},901003);
    expect(blocked.state).toBe("blocked");
    expect(()=>completeBusinessWork(claim,"late",901004)).toThrow();
    expect(businessWorkAllowed("mira",claim.jobId,901004)).toBe(false);
    handoverBusinessSubject(business,"mira",protectedWork.subject,"mira","lee","Owner approved transfer",901005);
    expect(dispatchBusinessWork(business,"lee",901006)).toBeUndefined();
    const transferred=businessWorkClaims(business)[0];
    expect(await reconcileBoundBusinessEffect("mira",transferred,901006,async()=>({kind:"unknown"}))).toBe(false);
    expect(await reconcileBoundBusinessEffect("mira",transferred,901006,async original=>({kind:"confirmed",binding:original,receipt:"receipt-1"}))).toBe(true);
    reconcileBusinessWork("mira",transferred,{kind:"completed",evidence:"Provider confirmed receipt",receipt:"receipt-1",output:"verified"},901007);
    expect(businessWorkClaims(business)[0]).toMatchObject({state:"completed",output:"verified"});
  } finally { close(); }
});

it("stops on changed source, pause, funding loss and foreign Business access",async()=>{
  const close=await fleet();
  try {
    offerBusinessWork("mira",unit("one"));
    const claim=dispatchBusinessWork(business,"mira",1000)!;
    expect(businessWorkAllowed("mira",claim.jobId,1001)).toBe(true);
    expect(businessWorkAllowed("lee",claim.jobId,1001)).toBe(false);
    expect(dispatchBusinessWork("another-business","lee",1001)).toBeUndefined();
    pauseFleet(true);
    expect(businessWorkAllowed("mira",claim.jobId,1001)).toBe(false);
    pauseFleet(false);
    gate.funded=false;
    expect(businessWorkAllowed("mira",claim.jobId,1001)).toBe(false);
    gate.funded=true;
    const changed=offerBusinessWork("mira",{...unit("one"),revision:"v2",prompt:"Updated order."});
    expect(changed.state).toBe("blocked");
    expect(()=>startBusinessWork("mira",claim.jobId,1002)).toThrow();
    reconcileBusinessWork("mira",changed,{kind:"retry-safe",evidence:"No work started"},1003);
    expect(dispatchBusinessWork(business,"lee",1004)?.effectId).toBe(claim.effectId);
    withdrawBusinessWork("mira",businessWorkClaims(business)[0],"Cancelled",1005);
    expect(businessWorkClaims(business)[0].state).toBe("withdrawn");
  } finally { close(); }
});

it("executes claimed work through the real Agent queue without a second attempt",async()=>{
  const close=await fleet();
  const draft=vi.spyOn(localLoop,"runTextDraft").mockImplementation(async options=>{
    options.active();
    options.saveProgress({kind:"done",output:"Verified fixture result",messages:[]});
  });
  try {
    const now=Date.now();
    offerBusinessWork("mira",{...unit("live-queue"),dueAt:now});
    const claim=dispatchBusinessWork(business,"lee",now)!;
    expect(await work("lee",true)).toMatchObject({state:"succeeded",jobId:claim.jobId});
    expect(businessWorkClaims(business)[0]).toMatchObject({state:"completed",output:"Verified fixture result"});
    expect(await work("lee",true)).toMatchObject({state:"idle"});
    expect(draft).toHaveBeenCalledTimes(1);
  } finally { draft.mockRestore();close(); }
});

it("separates identical subjects by Business and records protected handover",async()=>{
  const close=await fleet(true);
  try {
    const order={...unit("shared-label"),subject:{kind:"thread",id:"shared-label"},ownerId:"mira"};
    offerBusinessWork("mira",order);
    const other={...order,businessId:"method-10-plan-1-v1",eligible:["nora","zoe"],ownerId:"nora"};
    offerBusinessWork("nora",other);
    expect(dispatchBusinessWork(business,"nora",1000)).toBeUndefined();
    expect(dispatchBusinessWork(other.businessId,"nora",1000)?.effectId).not.toBe(businessWorkClaims(business)[0].effectId);
    handoverBusinessSubject(business,"mira",order.subject,"mira","lee","Recorded owner handover",1001);
    expect(dispatchBusinessWork(business,"mira",1002)).toBeUndefined();
    expect(dispatchBusinessWork(business,"lee",1002)?.claimant).toBe("lee");
    expect(businessWorkClaims(other.businessId)).toHaveLength(1);
  } finally { close(); }
});

it("uses the durable Business identity when a Team has a legacy key",async()=>{
  const close=await fleet();
  try {
    operationStore(true,db=>{
      db.exec("CREATE TABLE ventures(id TEXT PRIMARY KEY,key TEXT,managerId TEXT,state TEXT)");
      db.prepare("INSERT INTO ventures VALUES(?,?,?,'active')").run("business-1",business,"mira");
    });
    const a=offerBusinessWork("mira",{...unit("one"),businessId:"business-1"});
    const b=offerBusinessWork("mira",unit("one"));
    expect(a.key).toBe(b.key);
    expect(b.businessId).toBe("business-1");
    expect(dispatchBusinessWork(business,"lee",1000)?.businessId).toBe("business-1");
    expect(businessWorkClaims("business-1")).toEqual(businessWorkClaims(business));
    operationStore(true,db=>db.prepare("UPDATE ventures SET state='retired' WHERE id='business-1'").run());
    expect(dispatchBusinessWork("business-1","mira",1001)).toBeUndefined();
  } finally { close(); }
});


it("reclaims an expired unstarted claim and fences its old claimant",async()=>{
  const close=await fleet();
  try {
    offerBusinessWork("mira",unit("interrupted"));
    const old=dispatchBusinessWork(business,"mira",1000)!;
    expect(dispatchBusinessWork(business,"lee",901001)).toBeUndefined();
    expect(recoverExpiredBusinessWork(business,901001)).toMatchObject([{state:"ready"}]);
    const next=dispatchBusinessWork(business,"lee",901002)!;
    expect(next.effectId).toBe(old.effectId);
    expect(next.generation).toBeGreaterThan(old.generation);
    expect(()=>startBusinessWork("mira",old.jobId,901003)).toThrow();
    expect(()=>renewBusinessWork(old,901003)).toThrow();
    expect(()=>completeBusinessWork(old,"late",901003)).toThrow();
    startBusinessWork("lee",next.jobId,901003);
    completeBusinessWork(next,"verified",901004);
  } finally { close(); }
});

it("seed 3812026 recovers one Business without replaying or leaking work into its healthy peer",async()=>{
  const close=await fleet(true);
  try{
    const base=1_700_000_000_000+381_2026;
    const otherBusiness="method-10-plan-1-v1";
    const funding=withFinanceDatabase(db=>db.prepare(`SELECT a.agentId,a.assignment,c.reference,c.amountCents
      FROM worker_approvals a JOIN growth_worker_commitments c ON c.jobId=a.jobId
      WHERE a.agentId IN ('mira','nora') ORDER BY a.agentId`).all());
    expect(funding.map(row=>({agentId:row.agentId,method:JSON.parse(row.assignment).method,
      reference:row.reference,amountCents:row.amountCents}))).toEqual([
      {agentId:"mira",method:9,reference:"mira",amountCents:100},
      {agentId:"nora",method:10,reference:"nora",amountCents:100},
    ]);
    const subject={kind:"order",id:"same-label"};
    const alphaOffer={...unit(subject.id),subject,ownerId:"mira"};
    const betaOffer={...unit(subject.id),businessId:otherBusiness,subject,ownerId:"nora",eligible:["nora","zoe"]};
    offerBusinessWork("mira",alphaOffer);
    offerBusinessWork("nora",betaOffer);

    const interrupted=dispatchBusinessWork(business,"mira",base)!;
    startBusinessWork("mira",interrupted.jobId,base+1);
    expect(dispatchBusinessWork(otherBusiness,"mira",base+2)).toBeUndefined();

    const healthy=dispatchBusinessWork(otherBusiness,"nora",base+3)!;
    expect(healthy.effectId).not.toBe(interrupted.effectId);
    startBusinessWork("nora",healthy.jobId,base+4);
    const binding={provider:"fixture-provider",account:"synthetic-account-beta",operationId:"op-beta-same-label",reservationId:"reserve-beta-1"};
    beginBusinessEffect(healthy,base+5,binding);
    const ledger=join(process.env.ARCHIPELAGO_HOME!,"fixture-provider-ledger.jsonl");
    const receipt={businessId:otherBusiness,account:binding.account,operationId:binding.operationId,id:"receipt-beta-1"};
    appendFileSync(ledger,JSON.stringify(receipt)+"\n");
    confirmBusinessEffect(healthy,receipt.id,base+6);
    completeBusinessWork(healthy,"Beta order verified",base+7);
    expect(dispatchBusinessWork(otherBusiness,"nora",base+8)).toBeUndefined();

    const recovered=recoverExpiredBusinessWork(business,base+15*60_000+2);
    expect(recovered).toMatchObject([{businessId:business,subject,state:"blocked",generation:expect.any(Number)}]);
    expect(recovered[0].generation).toBeGreaterThan(interrupted.generation);
    expect(businessWorkClaims(otherBusiness)).toMatchObject([{state:"completed",output:"Beta order verified"}]);
    expect(()=>startBusinessWork("mira",interrupted.jobId,base+15*60_000+3)).toThrow();
    expect(()=>completeBusinessWork(interrupted,"late Alpha result",base+15*60_000+3)).toThrow();

    handoverBusinessSubject(business,"mira",subject,"mira","lee","Fixture owner authorizes the retry handover",base+15*60_000+4);
    const alpha=businessWorkClaims(business)[0];
    reconcileBusinessWork("mira",alpha,{kind:"retry-safe",evidence:"Local fixture confirms dispatch never began."},base+15*60_000+5);
    const replacement=dispatchBusinessWork(business,"lee",base+15*60_000+6)!;
    expect(replacement.subject).toEqual(subject);
    expect(replacement.effectId).toBe(interrupted.effectId);
    expect(replacement.generation).toBeGreaterThan(interrupted.generation);
    startBusinessWork("lee",replacement.jobId,base+15*60_000+7);
    completeBusinessWork(replacement,"Alpha order verified",base+15*60_000+8);

    const receipts=readFileSync(ledger,"utf8").trim().split("\n").map(line=>JSON.parse(line));
    expect(receipts).toEqual([receipt]);
    expect(businessWorkClaims(business).map(claim=>claim.state)).toEqual(["completed"]);
    expect(businessWorkClaims(otherBusiness).map(claim=>claim.state)).toEqual(["completed"]);
    expect(()=>reconcileBusinessWork("mira",businessWorkClaims(otherBusiness)[0],
      {kind:"retry-safe",evidence:"wrong Business"},base+15*60_000+8)).toThrow();
  }finally{close();}
});

it("divides forty independent results as peers become available without moving active work",async()=>{
  const close=await fleet();
  try{
    const base=Date.now()+60000;
    const ids=Array.from({length:40},(_,i)=>"item-"+i);
    for(const id of ids)offerBusinessWork("mira",unit(id));
    const first=dispatchBusinessWork(business,"mira",base+0)!;
    expect(startBusinessWork("mira",first.jobId,base+1).kind).toBe("started");
    const peer=dispatchBusinessWork(business,"lee",base+1)!;
    expect(peer.subject.id).not.toBe(first.subject.id);
    startBusinessWork("lee",peer.jobId,base+2);
    withCommercialJobs("lee",j=>j.complete(j.claim(base+2,base+1000,false,peer.jobId)!,peer.subject.id));
    completeBusinessWork(peer,peer.subject.id,base+3);
    withCommercialJobs("mira",j=>j.complete(j.claim(base+2,base+1000,false,first.jobId)!,first.subject.id));
    completeBusinessWork(first,first.subject.id,base+4);
    let now=base+5;
    for(let i=0;i<19;i++){
      const a=dispatchBusinessWork(business,"mira",now)!;
      const b=dispatchBusinessWork(business,"lee",now)!;
      expect(a.subject.id).not.toBe(b.subject.id);
      startBusinessWork("mira",a.jobId,now);
      startBusinessWork("lee",b.jobId,now);
      withCommercialJobs("mira",j=>j.complete(j.claim(now,now+1000,false,a.jobId)!,a.subject.id));
      withCommercialJobs("lee",j=>j.complete(j.claim(now,now+1000,false,b.jobId)!,b.subject.id));
      completeBusinessWork(a,a.subject.id,now+1);
      completeBusinessWork(b,b.subject.id,now+1);
      now+=2;
    }
    const results=businessWorkClaims(business);
    expect(results.filter(r=>r.state==="completed")).toHaveLength(40);
    expect(results.map(r=>r.output).sort()).toEqual([...ids].sort());
    expect(results.filter(r=>r.claimant==="mira")).toHaveLength(20);
    expect(results.filter(r=>r.claimant==="lee")).toHaveLength(20);
    recordBusinessWorkQualityFailure("mira",results[0],"Reviewed fixture quality failure",now);
    recordBusinessWorkQualityFailure("mira",results[0],"Reviewed fixture quality failure",now);
    const report=readBusinessWorkReport("mira",business,now);
    expect(report.totals).toMatchObject({completed:40,unresolved:0,withdrawn:0,
      qualityFailures:1,knownCostNanos:0,unknownCostJobs:40});
    expect(report.agents.map(a=>a.completed).sort()).toEqual([20,20]);
    expect(()=>readBusinessWorkReport("nora",business,now)).toThrow();
  }finally{close();}
},30000);
