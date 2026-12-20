import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { demandStore } from "../sales-demand.js";
import { withSales } from "../sales-store.js";

let home:string;
beforeEach(()=>{
  home=mkdtempSync(join(tmpdir(),"parallel-demand-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
});
afterEach(()=>{
  vi.unstubAllEnvs();
  rmSync(home,{recursive:true,force:true});
});

const setup = { hypothesis:"Audit small files", market:"Australia", channel:"inbound" as const,
  offerVersion:"small" as const, timeLimitMinutes:120, businessCeilingMills:150, lossLimitCents:70,
  usdRateCents:150,fxEvidence:"Fixture rate" };
const scope = (index:number) => ({ parentId:1, opportunityKey:"key-"+index, hypothesis:"Niche "+index,
  market:"Australia", now:Date.now() });

it("migrates a singleton store and preserves the manual test across replay, closure and restart",()=>{
  withSales(db=>{
    db.exec(`CREATE TABLE demand_experiments (
      id INTEGER PRIMARY KEY, hypothesis TEXT NOT NULL, market TEXT NOT NULL, channel TEXT NOT NULL,
      startedAt INTEGER NOT NULL, closedAt INTEGER, closeReason TEXT, timeLimitMinutes INTEGER NOT NULL);
      CREATE UNIQUE INDEX demand_one_active ON demand_experiments((1)) WHERE closedAt IS NULL;`);
    db.prepare("INSERT INTO demand_experiments VALUES(1,'Manual','Australia','partners',?,NULL,NULL,30)").run(Date.now());
    const store=demandStore(db);
    const id=store.startParallel(scope(2));
    expect(id).toBe(2);
    expect(store.current()).toMatchObject({id:1,automatic:0,channel:"partners"});
    expect(store.history().map(t=>t.id)).toEqual([1]);
    expect(demandStore(db,id).current()).toMatchObject({id:2,automatic:1,parentId:1,channel:"partners",timeLimitMinutes:30});
    expect(()=>store.startParallel({...scope(2),market:"Other"})).toThrow("different");
    expect(()=>store.startParallel({...scope(3),parentId:id})).toThrow("parent");
    demandStore(db,id).close("Stopped");
    store.close("Stopped by owner");
  });
  withSales(db=>{
    const store=demandStore(db);
    expect(store.startParallel(scope(2))).toBe(2);
    expect(()=>demandStore(db,2).requireActive()).toThrow("Stopped");
    expect(()=>store.startParallel(scope(3))).toThrow("parent");
    expect(()=>demandStore(db,987).requireActive()).toThrow();
  });
});

it("enforces the 3000 open trial ceiling, exact scoped evidence and no duplicated budget",()=>{
  withSales(db=>db.transaction(()=>{
    const store=demandStore(db);
    store.start(setup);
    const started=performance.now();
    for (let i=2;i<=3000;i++) store.startParallel(scope(i));
    console.log("2,999 parallel trials admitted in ms",Math.round(performance.now()-started));
    expect(()=>store.startParallel(scope(3001))).toThrow("3000");
    expect(db.prepare(`SELECT COUNT(*) n,SUM(lossLimitCents) loss,SUM(businessCeilingMills) spend
      FROM demand_experiments WHERE closedAt IS NULL`).get()).toEqual({n:3000,loss:70,spend:150});
    const a=demandStore(db,2), b=demandStore(db,3000);
    expect(b.current()).toMatchObject({offerVersion:"small",channel:"inbound",usdRateCents:null,fxEvidence:null});
    a.recordTime("effort",20,"Fixture");
    expect(b.current()?.minutes).toBe(0);
    expect(()=>b.recordTime("effort",20,"Fixture")).toThrow();
    b.linkJob("assignment",null);
    expect(()=>a.linkJob("assignment",null)).toThrow();
    expect(a.jobAttribution()).toEqual([]);
    expect(b.jobAttribution()).toEqual([{jobId:"assignment",leadId:null,experimentId:3000}]);
    expect(b.history().map(t=>t.id)).toEqual([3000]);
    db.prepare("INSERT INTO sales_leads(id,organization,sourceUrl,evidence,discoveredAt,stage) VALUES('lead','Fixture','https://example.invalid','fixture',1,'qualified')").run();
    db.prepare("INSERT INTO demand_parallel_leads VALUES('lead',2)").run();
    const evidence={id:"obs",kind:"conversation" as const,leadId:"lead",sourceUrl:null,evidence:"Fixture"};
    a.observe(evidence);
    expect(()=>b.observe({...evidence,id:"obs2"})).toThrow("another experiment");
    expect(()=>store.observe({...evidence,id:"obs3"})).toThrow("another experiment");
    expect(()=>b.quote("message","lead",9900,"Fixture",Date.now()+60000)).toThrow("another experiment");
    a.close("Finished");
    expect(store.startParallel(scope(3001))).toBe(3001);
    expect(b.requireActive().id).toBe(3000);
    expect(store.requireActive().id).toBe(1);
  }).immediate());
});

it("distinguishes automatic expiry from withdrawal and superseded approval",()=>{
  withSales(db=>{
    const store=demandStore(db);
    store.start(setup);
    db.prepare("UPDATE demand_experiments SET startedAt=? WHERE id=1").run(Date.now()-15*86400000);
    store.closeIfBlocked();
    expect(store.parallelTemplate()).toMatchObject({id:1,automaticStop:1});
    const id=store.startParallel(scope(7));
    const child=demandStore(db,id);
    expect(child.requireActive()).toMatchObject({id,businessCeilingMills:0,lossLimitCents:0});
    expect(()=>store.requireActive()).toThrow("14-day");
    store.close("Operator withdrew automatic work.");
    expect(store.current()?.closeReason).toBe("Operator withdrew automatic work.");
    expect(store.parallelTemplate()).toBeUndefined();
    expect(()=>child.requireActive()).toThrow("withdrawn");
    expect(()=>store.startParallel(scope(8))).toThrow("parent");
    store.start({...setup,hypothesis:"New approved hypothesis"});
    expect(store.parallelTemplate()?.id).toBe(3);
    expect(()=>child.requireActive()).toThrow("superseded");
    expect(()=>store.startParallel(scope(8))).toThrow("parent");
    expect(store.startParallel({...scope(8),parentId:3})).toBe(4);
  });
});
