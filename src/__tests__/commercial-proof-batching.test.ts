import {expect,it,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

const trace=vi.hoisted(()=>({opens:0,sql:[] as string[]}));
vi.mock("better-sqlite3",async importOriginal=>{
  const original=await importOriginal<typeof import("better-sqlite3")>();
  const Database=original.default;
  return {...original,default:new Proxy(Database,{
    construct(target,args){
      trace.opens++;
      const [file,options]=args;
      return Reflect.construct(target,[file,{...options,verbose:(sql:string)=>trace.sql.push(sql)}]);
    }
  })};
});
import {operationStore} from "../commerce/commercial-mandate.js";
import {readDiscoveryAccessBatch} from "../commerce/discovery-access.js";
import {projectCommercialFeasibility} from "../commerce/commercial-feasibility.js";

it("keeps planning and access query and connection counts bounded as the portfolio grows",()=>{
  const home=mkdtempSync(join(tmpdir(),"commercial-proof-batch-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const now=1_700_000_000_000,deadline=now+86400000;
  try{
    operationStore(true,db=>{
      db.exec(`CREATE TABLE discovery_attempts(businessId TEXT,sourceId TEXT,scopeKey TEXT,state TEXT,createdAt INTEGER);
        CREATE TABLE directory_observations(seq INTEGER PRIMARY KEY,businessId TEXT);
        CREATE TABLE commercial_planning_evidence(id INTEGER PRIMARY KEY,businessId TEXT,trialId INTEGER,
          source TEXT,deadline INTEGER,recordedAt INTEGER,evidence TEXT);`);
      const insert=db.prepare("INSERT INTO commercial_planning_evidence VALUES(?,?,?,?,?,?,?)");
      for(let i=0;i<100;i++){
        insert.run(i+1,"b"+i,1,"licensed-directory",deadline,now,
          JSON.stringify({reachableBuyers:{value:20,source:"register",observedAt:now},
            deliverySlots:{value:3,source:"register",observedAt:now},
            settlementDelayMs:{value:1000,source:"register",observedAt:now}}));
        db.prepare("INSERT INTO directory_observations VALUES(?,?)").run(i+1,"b"+i);
        db.prepare("INSERT INTO discovery_attempts VALUES(?,?,?,'complete',?)")
          .run("b"+i,"licensed-directory",JSON.stringify(["licensed-directory","b"+i,i+1]),now);
      }
    });
    function measure(n:number){
      trace.opens=0;trace.sql=[];
      const cohorts=Array.from({length:n},(_,i)=>({businessId:"b"+i,trialId:1,source:"licensed-directory",until:now,
        conversion:{exposed:10,paid:2},conversionObservedAt:now,
        priceUsdCents:{value:100,source:"quote",observedAt:now}}));
      const score={milestones:[{deadline,targetCents:1000,correctedCents:0}]} as unknown as
        Parameters<typeof projectCommercialFeasibility>[0];
      const funnel={availability:"available",cohorts} as unknown as Parameters<typeof projectCommercialFeasibility>[1];
      const result=projectCommercialFeasibility(score,funnel,now);
      const access=readDiscoveryAccessBatch(cohorts.map(c=>({businessId:c.businessId,sourceId:c.source})),now);
      expect(access.every(a=>a.state==="available")).toBe(true);
      expect(result.cohorts).toHaveLength(n);
      expect(result.cohorts.every(c=>c.scenario.ceilingCents===300)).toBe(true);
      expect(access).toHaveLength(n);
      return {opens:trace.opens,queries:trace.sql.length,
        planning:trace.sql.filter(s=>s.includes("FROM commercial_planning_evidence WHERE")).length,
        access:trace.sql.filter(s=>s.includes("JOIN discovery_attempts a")).length};
    }
    const small=measure(10),large=measure(100);
    expect(small.planning).toBe(1);expect(small.access).toBe(1);
    expect(large).toEqual(small);
    expect(large.planning).toBe(1);expect(large.access).toBe(1);
    const score={milestones:[{deadline,targetCents:1000,correctedCents:0}]} as unknown as
      Parameters<typeof projectCommercialFeasibility>[0];
    const cohort={businessId:"b0",trialId:1,source:"licensed-directory",until:now,
      conversion:{exposed:10,paid:2},priceUsdCents:{value:100,source:"quote",observedAt:now}};
    for(const [conversionObservedAt,state,ceiling] of [
      [now,"current",300],[now-30*86400000,"stale",null],[null,"unknown",null]
    ] as const){
      const funnel={availability:"available",cohorts:[{...cohort,conversionObservedAt}]} as unknown as
        Parameters<typeof projectCommercialFeasibility>[1];
      const result=projectCommercialFeasibility(score,funnel,now).cohorts[0];
      expect(result.evidenceStates.conversion).toBe(state);
      expect(result.scenario.ceilingCents).toBe(ceiling);
      if(state==="stale")expect(result.scenario.sample).toEqual(cohort.conversion);
    }
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
