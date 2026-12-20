import {expect,it,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

const trace=vi.hoisted(()=>({opens:0,sql:[] as string[],inventory:[] as string[],size:0}));
vi.mock("better-sqlite3",async importOriginal=>{
  const original=await importOriginal<typeof import("better-sqlite3")>();
  return {...original,default:new Proxy(original.default,{
    construct(target,args){
      trace.opens++;
      const [file,options]=args;
      return Reflect.construct(target,[file,{...options,verbose:(sql:string)=>trace.sql.push(sql)}]);
    }
  })};
});
vi.mock("../commerce/commercial-funnel.js",()=>({
  readCommercialFunnel:()=>({availability:"available",cohorts:Array.from({length:trace.size},(_,i)=>
    ["directory","referrals"].map(source=>({businessId:"b"+i,trialId:1,source,until:1_700_000_000_000,
      conversion:null,priceUsdCents:null}))).flat()})
}));
vi.mock("../commerce/portfolio-scoreboard.js",()=>({
  readPortfolioScoreboard:()=>({milestones:[{deadline:1_700_086_400_000,targetCents:1000,correctedCents:0}]})
}));
vi.mock("../commerce/customer-finder.js",()=>({
  finderAssignmentsBatch:(ids:string[])=>new Map(ids.map(id=>[id,{status:"active"}]))
}));
vi.mock("../commerce/discovery-sources.js",()=>({
  discoverySources:()=>["directory","referrals"].map(id=>({
    id,kind:"requests",
    candidates:()=>Array.from({length:trace.size},(_,i)=>"b"+i),
    inventory:()=>{throw Error("Unexpected single inventory read");},
    inventoryBatch:(ids:string[])=>{
      trace.inventory.push(id);
      return new Map(ids.map(b=>[b,{key:id+":"+b,permission:"Read only",dailyPages:1,
        dailyCostCents:0,pageCostCents:0,intervalMs:1000}]));
    }
  }))
}));
import {operationStore} from "../commerce/commercial-mandate.js";
import {readCommercialProofProjection} from "../commerce/commercial-proof-projection.js";

it("resolves each mixed-source inventory once and bounds operation-store reads",()=>{
  const home=mkdtempSync(join(tmpdir(),"mixed-commercial-proof-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const now=1_700_000_000_000;
  try{
    operationStore(true,db=>{
      db.exec("CREATE TABLE discovery_attempts(businessId TEXT,sourceId TEXT,scopeKey TEXT,state TEXT,createdAt INTEGER)");
      const insert=db.prepare("INSERT INTO discovery_attempts VALUES(?,?,?,'complete',?)");
      for(let i=0;i<100;i++)for(const source of ["directory","referrals"])
        insert.run("b"+i,source,source+":b"+i,now);
    });
    const measure=(size:number)=>{
      trace.size=size;trace.opens=0;trace.sql=[];trace.inventory=[];
      const result=readCommercialProofProjection(now);
      expect(result.funnel.cohorts).toHaveLength(size*2);
      expect(result.access).toHaveLength(size*2);
      expect(result.access.every(a=>a.state==="available")).toBe(true);
      expect(trace.inventory).toEqual(["directory","referrals"]);
      return {opens:trace.opens,queries:trace.sql.length};
    };
    const small=measure(10),large=measure(100);
    expect(large).toEqual(small);
    expect(large.opens).toBe(1);
    expect(large.queries).toBeLessThanOrEqual(10);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
