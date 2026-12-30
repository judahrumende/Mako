import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { operationStore } from "../commerce/commercial-mandate.js";
import { recordVerifiedCustomerPayment } from "../commerce/customer-payment-ledger.js";
import { createDashboardServer } from "../dashboard/server.js";

vi.mock("../dashboard/dashboard-runtime.js",()=>({startDashboardRuntime:()=>{}}));
const day=86_400_000;

it("shows cumulative original and corrected USD receipts without mixing bank balance or currencies",async()=>{
  const home=mkdtempSync(join(tmpdir(),"scoreboard-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN",undefined);
  const launch=Date.now()-8*day;
  operationStore(true,db=>{
    db.prepare("INSERT INTO operation VALUES(1,?,0,1,'fixture',NULL,NULL)").run(launch);
    db.exec("CREATE TABLE commercial_launch(id INTEGER PRIMARY KEY,at INTEGER NOT NULL,revision INTEGER NOT NULL)");
    db.prepare("INSERT INTO commercial_launch VALUES(1,?,1)").run(launch);
  });
  const now=Date.now();
  const terms={reference:"order-1",business:"business-1",cohort:"1",sellerAbn:"51824753556",currency:"USD" as const,amountCents:25000};
  const observation={terms,source:terms,paymentId:"pay-1",eventId:"evt-1",revision:1,paidAt:launch+day,
    mode:"live" as const,independent:true,state:"settled" as const,capturedCents:25000,
    refundedCents:0,reversedCents:0,feeCents:500};
  try{
    await recordVerifiedCustomerPayment({provider:"fixture",verify:async()=>observation},"first");
    const server=createDashboardServer();
    await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
    try{
      const address=server.address();
      if(!address||typeof address==="string")throw Error("Missing address");
      const res=await fetch("http://127.0.0.1:"+address.port+"/api/portfolio-scoreboard");
      expect(res.status).toBe(200);
      const data=await res.json();
      expect(data.launch).toBe(launch);
      expect(data.milestones.map((m:{days:number})=>m.days)).toEqual([7,30,90,180,365]);
      expect(data.milestones[0].originalCents).toBe(0);
      expect(data.milestones[0].correctedCents).toBe(25000);
      expect(data.bank.balanceCents).toBeNull();
      expect(data.economics.profitCents).toBeNull();
      expect(data.economics.ownerPayoutCents).toBeNull();
      expect(data.checkedAt).toBeGreaterThanOrEqual(now);
    }finally{await new Promise<void>(r=>server.close(()=>r()));}
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("preserves the cutoff after a refund and requires reconciled owner bank evidence",async()=>{
  const home=mkdtempSync(join(tmpdir(),"scoreboard-refund-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN",undefined);
  const launch=Date.UTC(2025,0,1,12);
  vi.setSystemTime(launch+day);
  operationStore(true,db=>{
    db.prepare("INSERT INTO operation VALUES(1,?,0,1,'fixture',NULL,NULL)").run(launch);
    db.exec("CREATE TABLE commercial_launch(id INTEGER PRIMARY KEY,at INTEGER NOT NULL,revision INTEGER NOT NULL)");
    db.prepare("INSERT INTO commercial_launch VALUES(1,?,1)").run(launch);
  });
  const terms={reference:"usd-order",business:"business-1",cohort:"1",sellerAbn:"51824753556",currency:"USD" as const,amountCents:25000};
  const observation={terms,source:terms,paymentId:"pay-2",eventId:"event-1",revision:1,paidAt:launch+day,
    mode:"live" as const,independent:true,state:"settled" as const,capturedCents:25000,
    refundedCents:0,reversedCents:0,feeCents:500};
  const server=createDashboardServer();
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  const address=server.address();
  if(!address||typeof address==="string")throw Error("Missing address");
  const origin="http://127.0.0.1:"+address.port;
  const read=async()=>await (await fetch(origin+"/api/portfolio-scoreboard")).json();
  const save=async(body:unknown,authenticated=true)=>fetch(origin+"/api/portfolio-scoreboard/bank-evidence",{
    method:"POST",headers:{"Content-Type":"application/json",...(authenticated?{Origin:origin}:{})},body:JSON.stringify(body)});
  try{
    await recordVerifiedCustomerPayment({provider:"fixture",verify:async()=>observation},"first");
    vi.setSystemTime(launch+7*day);
    let data=await read();
    expect(data.milestones[0]).toMatchObject({state:"due",originalCents:25000,correctedCents:25000,gapCents:975000});
    vi.setSystemTime(launch+8*day);
    const statement={evidence:"fixture-statement",at:launch+8*day,openingCents:10000,outsideInCents:2000,
      outsideOutCents:1000,withdrawalsCents:500,obligationsCents:300,makoDebitsCents:0,
      credits:[{reference:"usd-order",netCents:24500}],balanceCents:35000,supersedes:null,approved:true};
    expect((await save(statement,false)).status).toBe(403);
    expect((await save({...statement,balanceCents:35001})).status).toBe(400);
    const recorded=await save(statement);
    expect(recorded.status).toBe(200);
    const {id}=await recorded.json();
    expect(await (await save(statement)).json()).toEqual({id});
    data=await read();
    expect(data.bank).toMatchObject({source:"owner-attested",balanceCents:35000,makoAttributionCents:24500,obligationsCents:300});
    await recordVerifiedCustomerPayment({provider:"fixture",verify:async()=>({...observation,eventId:"event-2",revision:2,
      state:"refunded",refundedCents:5000})},"refund");
    data=await read();
    expect(data.milestones[0]).toMatchObject({originalCents:25000,correctedCents:20000,status:"missed"});
    expect(data.customer).toMatchObject({netCents:20000,refundedCents:5000});
    expect(data.economics.ownerPayoutCents).toBeNull();
    expect(data.bank.requiresReview).toBe(true);
    expect(data.bank.at).toBe(statement.at);
    process.env.ARCHIPELAGO_PORTFOLIO_ORIGIN="https://child.example.invalid";
    expect((await fetch(origin+"/api/portfolio-scoreboard")).status).toBe(403);
  }finally{
    await new Promise<void>(r=>server.close(()=>r()));
    vi.useRealTimers();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
  }
});

it("checks all five inclusive cutoffs and flags a date-only boundary",async()=>{
  const home=mkdtempSync(join(tmpdir(),"scoreboard-cutoffs-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN",undefined);
  const launch=Date.UTC(2024,0,1,12);
  operationStore(true,db=>{
    db.prepare("INSERT INTO operation VALUES(1,?,0,1,'fixture',NULL,NULL)").run(launch);
    db.exec("CREATE TABLE commercial_launch(id INTEGER PRIMARY KEY,at INTEGER NOT NULL,revision INTEGER NOT NULL)");
    db.prepare("INSERT INTO commercial_launch VALUES(1,?,1)").run(launch);
  });
  const server=createDashboardServer();
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  const address=server.address();
  if(!address||typeof address==="string")throw Error("Missing address");
  const read=async()=>await (await fetch("http://127.0.0.1:"+address.port+"/api/portfolio-scoreboard")).json();
  try{
    const days=[7,30,90,180,365];
    for(const d of days){
      for(const delta of [-1,0,1]){
        const at=launch+d*day+delta;
        vi.setSystemTime(at);
        const reference="order-"+d+"-"+delta;
        const terms={reference,business:"b",cohort:"1",sellerAbn:"51824753556",currency:"USD" as const,amountCents:100};
        await recordVerifiedCustomerPayment({provider:"fixture",verify:async()=>({
          terms,source:terms,paymentId:reference,eventId:reference,revision:1,paidAt:at,
          mode:"live",independent:true,state:"settled",capturedCents:100,refundedCents:0,reversedCents:0,feeCents:0
        })},"fixture");
      }
    }
    for(const [index,d] of days.entries()){
      for(const delta of [-1,0,1]){
        vi.setSystemTime(launch+d*day+delta);
        const m=(await read()).milestones[index];
        const prior=index*3*100;
        expect(m.originalCents).toBe(prior+(delta===-1?100:200));
        expect(m.correctedCents).toBe(prior+(delta===-1?100:200));
        expect(m.state).toBe(delta===-1?"upcoming":delta===0?"due":"elapsed");
      }
    }
    const at=launch+365*day+day;
    vi.setSystemTime(at);
    const terms={reference:"date-only",business:"b",cohort:"1",sellerAbn:"51824753556",currency:"USD" as const,amountCents:999};
    await recordVerifiedCustomerPayment({provider:"fixture",verify:async()=>({
      terms,source:terms,paymentId:"date",eventId:"date",revision:1,paidAt:launch+365*day,
      timePrecision:"date",mode:"live",independent:true,state:"settled",capturedCents:999,
      refundedCents:0,reversedCents:0,feeCents:0
    })},"date");
    const data=await read();
    expect(data.milestones[4]).toMatchObject({correctedCents:1400,status:"review"});
    expect(data.reviewCount).toBeGreaterThan(0);
  }finally{
    await new Promise<void>(r=>server.close(()=>r()));
    vi.useRealTimers();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
  }
});

it("shows late-known exact-time evidence in corrected totals and reviews date-only deadline evidence",async()=>{
  const home=mkdtempSync(join(tmpdir(),"scoreboard-known-at-cutoff-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN",undefined);
  const launch=Date.UTC(2024,0,1,12),deadline=launch+365*day;
  vi.setSystemTime(deadline+1);
  operationStore(true,db=>{
    db.prepare("INSERT INTO operation VALUES(1,?,0,1,'fixture',NULL,NULL)").run(launch);
    db.exec("CREATE TABLE commercial_launch(id INTEGER PRIMARY KEY,at INTEGER NOT NULL,revision INTEGER NOT NULL)");
    db.prepare("INSERT INTO commercial_launch VALUES(1,?,1)").run(launch);
  });
  const server=createDashboardServer();
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  const address=server.address();
  if(!address||typeof address==="string")throw Error("Missing address");
  try{
    for(const [reference,timePrecision] of [["exact-known-after-cutoff","instant"],["date-known-after-cutoff","date"]] as const){
      const terms={reference,business:"b",cohort:"1",sellerAbn:"51824753556",currency:"USD" as const,amountCents:100};
      await recordVerifiedCustomerPayment({provider:"fixture",verify:async()=>({
        terms,source:terms,paymentId:reference,eventId:reference,revision:1,paidAt:deadline-1,timePrecision,
        mode:"live",independent:true,state:"settled",capturedCents:100,refundedCents:0,reversedCents:0,feeCents:0,
      })},"fixture");
    }
    const data=await (await fetch("http://127.0.0.1:"+address.port+"/api/portfolio-scoreboard")).json();
    expect(data.milestones[4]).toMatchObject({originalCents:0,correctedCents:100,status:"review"});
    expect(data.reviewCount).toBeGreaterThan(0);
  }finally{
    await new Promise<void>(r=>server.close(()=>r()));
    vi.useRealTimers();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
  }
});
