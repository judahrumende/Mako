// Opt-in scheduler stress. Authority and handoff are simulated, while claims,
// leases, source pages and cursor persistence use the real SQLite scheduler.
import Database from "better-sqlite3";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {performance} from "node:perf_hooks";
import {expect,it,vi} from "vitest";
import {operationStore} from "../commerce/commercial-mandate.js";
import {runDiscoverySchedules,type DiscoverySource} from "../commerce/discovery-scheduler.js";

vi.mock("../commerce/commercial-mandate.js",async original=>({
  ...await original<typeof import("../commerce/commercial-mandate.js")>(),
  commercialEnabled:()=>true
}));
vi.mock("../commerce/customer-finder.js",async original=>{
  const real=await original<typeof import("../commerce/customer-finder.js")>();
  const {operationStore}=await import("../commerce/commercial-store.js");
  return {...real,
    finderAssignment:(businessId:string)=>({id:"finder-"+businessId,status:"active",businessId}),
    finderAssignmentsBatch:(ids:readonly string[])=>new Map(ids.map(businessId=>[
      businessId,{id:"finder-"+businessId,status:"active",businessId}
    ])),
    handoffProspects:(businessId:string,_finderId:string,rows:{identity:string}[])=>{
      // Simulate authority and admission. The receipt is durable and replay-safe.
      operationStore(true,db=>db.transaction(()=>{
        const insert=db.prepare("INSERT OR IGNORE INTO benchmark_receipts VALUES(?,?)");
        for(const row of rows)insert.run(businessId,row.identity);
      }).immediate());
      return {inserted:rows.length};
    }
  };
});
it.runIf(process.env.ARCHIPELAGO_FLEET_BENCH==="1")("drains 3000 non-empty local source positions",async()=>{
  const home=mkdtempSync(join(tmpdir(),"finder-fleet-bench-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    operationStore(true,db=>{
      db.exec("CREATE TABLE customer_finders(businessId TEXT PRIMARY KEY,id TEXT,managerId TEXT,generation INTEGER,paused INTEGER); CREATE TABLE benchmark_receipts(businessId TEXT,identity TEXT,PRIMARY KEY(businessId,identity))");
      const insert=db.prepare("INSERT INTO customer_finders VALUES(?,?,?,1,0)");
      db.transaction(()=>{
        for(let i=0;i<3000;i++)insert.run("b"+i,"finder-b"+i,"m"+i);
      }).immediate();
    });
    const now=Date.now(),seen=new Set<string>();
    const sample=process.env.ARCHIPELAGO_ASIC_SAMPLE;
    const companies=new Map<number,{acn:string;name:string}[]>();
    let attribution="",published=0;
    if(sample){
      const db=new Database(sample,{readonly:true,fileMustExist:true});
      try{
        const snapshot=db.prepare<[],{url:string;published:number}>("SELECT url,published FROM snapshot").get()!;
        attribution=snapshot.url;published=snapshot.published;
        const rows=db.prepare<[],{acn:string;name:string}>("SELECT acn,name FROM companies ORDER BY rowid LIMIT 100000").all();
        expect(new Set(rows.map(x=>x.acn)).size).toBe(100000);
        for(let i=0;i<200;i++)companies.set(i,rows.slice(500*i,500*i+500));
      }finally{db.close();}
    }
    const expected=sample?1500000:3000;
    let active=0,peak=0,calls=0;
    const source:DiscoverySource={
      id:"fleet-local",kind:"requests",localBulk:true,
      inventory:()=>({key:"fixture-v1",permission:"Synthetic fixture only",dailyPages:200,
        dailyCostCents:0,pageCostCents:0,intervalMs:1000}),
      async read({businessId}){
        active++;peak=Math.max(peak,active);calls++;seen.add(businessId);
        await Promise.resolve();active--;
        if(sample)return {nextCursor:null,costCents:0,prospects:companies.get(Number(businessId.slice(1))%200)!.map(r=>({
          identity:"au-acn:"+r.acn,source:attribution+"#acn="+r.acn,observedAt:published,
          fit:r.name,need:"Registry only",sourceKind:"directory" as const,fitEvidence:"unverified" as const,contact:"unknown" as const
        }))};
        return {nextCursor:null,costCents:0,prospects:[{
          identity:"domain:"+businessId+".example",source:"fixture:"+businessId,
          observedAt:now-1000,fit:"Synthetic fit",need:"Synthetic request",
          sourceKind:"request",fitEvidence:"supported",offerId:"fixture",contact:"unknown"
        }]};
      }
    };
    const start=performance.now();
    let ticks=0;
    while(seen.size<3000 && ticks<3000 && performance.now()-start<180000){
      await runDiscoverySchedules(now,[source]);ticks++;
    }
    const elapsed=performance.now()-start;
    const counts=operationStore(false,db=>({
      receipts:db.prepare("SELECT count(*) n FROM benchmark_receipts").get() as {n:number},
      completed:db.prepare("SELECT count(*) n FROM discovery_attempts WHERE state='complete'").get() as {n:number},
      bytes:Number(db.pragma("page_count",{simple:true}))*Number(db.pragma("page_size",{simple:true}))
    }));
    console.log("FLEET_BENCH",JSON.stringify({positions:seen.size,calls,ticks,peak,elapsedMs:Math.round(elapsed),
      receipts:counts.receipts.n,completed:counts.completed.n,dbMiB:Math.round(counts.bytes/1048576),
      rawObservations:counts.receipts.n,distinctInputIdentities:sample?100000:3000,relevantMatches:null,
      note:sample?"100k real ACNs repeated across positions, simulated authority and handoff.": "One synthetic prospect per position. Authority and handoff simulated. No live provider."}));
    expect(seen.size).toBe(3000);
    expect(counts.receipts.n).toBe(expected);
    expect(counts.completed.n).toBe(3000);
    expect(peak).toBeLessThanOrEqual(4);
    expect(counts.bytes).toBeLessThan((sample?500:180)*1024*1024);
  }finally{
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
  }
},210000);
