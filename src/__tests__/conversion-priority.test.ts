import {afterEach,expect,it,vi} from "vitest";
import Database from "better-sqlite3";
import {mkdtempSync,rmSync,chmodSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
const env=vi.hoisted(()=>({dir:""}));
vi.mock("../fleet-paths.js",()=>({fleetDirectory:()=>env.dir}));
vi.mock("../commerce/customer-checkout.js",()=>({customerAcceptedBinding:(reference:string)=>({
  experimentId:reference==="other"?2:1,fulfilment:"csv"
})}));
vi.mock("../commerce/customer-payment-ledger.js",()=>({readCustomerPaymentLedger:(_now:number,reference:string)=>({
  payments:[{reference,state:reference==="reversed"?"reversed":"settled",currency:"AUD",netCents:1000}]
})}));
import {withOperationReadSnapshot,operationStore} from "../commerce/commercial-store.js";
import {conversionPriority} from "../commerce/conversion-priority.js";
import {leadResearchBrief} from "../commerce/lead-finder.js";
afterEach(()=>{if(env.dir)rmSync(env.dir,{recursive:true,force:true});env.dir="";});
it("uses only scoped authenticated enquiries and active net payments",()=>{
  env.dir=mkdtempSync(join(tmpdir(),"mako-conversion-"));
  const sales=new Database(join(env.dir,"sales.db"));
  sales.exec("CREATE TABLE accepted_proposals(reference TEXT,terms TEXT,acceptedAt INTEGER)");
  for(const [ref,trial,email] of [["paid",1,"a"],["reversed",1,"b"],["other",2,"c"]])
    sales.prepare("INSERT INTO accepted_proposals VALUES(?,?,10)").run(ref,JSON.stringify({experimentId:trial,recipient:email+"@example.com",serviceId:"csv"}));
  sales.close();chmodSync(join(env.dir,"sales.db"),0o600);
  const db=new Database(":memory:");
  try{
    db.exec(`CREATE TABLE finder_handoff_events(businessId TEXT,identity TEXT,observedAt INTEGER,evidence TEXT);
      CREATE TABLE discovery_trial_bindings(trialId INTEGER,businessId TEXT);
      INSERT INTO discovery_trial_bindings VALUES(1,'A'),(2,'B');
      CREATE TABLE portfolio_buyer_keys(key TEXT,buyer TEXT);
      CREATE TABLE portfolio_buyer_seen(business TEXT,buyer TEXT);
      CREATE TABLE portfolio_buyers(id TEXT,review INTEGER);
      INSERT INTO portfolio_buyers VALUES('a',0),('b',0),('c',0);
      INSERT INTO portfolio_buyer_seen VALUES('A','a'),('A','b'),('B','c');`);
    for(const name of ["a","b","c"])db.prepare("INSERT INTO portfolio_buyer_keys VALUES(?,?)")
      .run(createHash("sha256").update("email:"+name+"@example.com").digest("hex"),name);
    const put=db.prepare("INSERT INTO finder_handoff_events VALUES(?,?,10,?)");
    const evidence=JSON.stringify({sourceKind:"inbound",source:"inbound:123",fitEvidence:"supported",offerId:"csv"});
    put.run("A","a",evidence);put.run("A","a",evidence);put.run("B","c",evidence);
    const result=conversionPriority(db,"A",100);
    expect(result.available).toBe(true);
    expect(result.offers.get("csv")).toMatchObject({enquiries:1,paidOrders:1,net:{AUD:1000,USD:0}});
    expect(result.offers.get("csv")!.priority).toBeGreaterThan(0);
    expect(conversionPriority(db,"B",100).offers.get("csv")).toMatchObject({enquiries:1,paidOrders:1,net:{AUD:1000,USD:0}});
  }finally{db.close();}
});
it("keeps unsupported research out of the shortlist even with a priority bonus",()=>{
  const row={buyerId:"a",firstSeenAt:10,evidence:{identity:"a",source:"s",fit:"f",need:"n",observedAt:10,offerId:"csv",fitEvidence:"unsuitable" as const,contact:"unknown" as const},
    buyerDisposition:"repeat",qualification:{state:"watch",score:0,reasons:[],contact:"unknown" as const}};
  expect(leadResearchBrief([row],100,new Map([["csv",3]])).shortlist).toEqual([]);
});
it("prioritises verified outcomes between equally supported research candidates",()=>{
  const make=(id:string,offerId:string)=>({buyerId:id,firstSeenAt:10,
    evidence:{identity:id,source:"s",fit:"f",need:"n",observedAt:10,offerId,
      fitEvidence:"supported" as const,sourceKind:"request" as const,contact:"unknown" as const},
    buyerDisposition:"repeat",qualification:{state:"watch",score:0,reasons:[],contact:"unknown" as const}});
  const brief=leadResearchBrief([make("a","first"),make("b","second")],100,new Map([["second",2]]));
  expect(brief.shortlist.map(x=>x.row.buyerId)).toEqual(["b","a"]);
});

it("reads within the operation snapshot and leaves research usable when sales storage is unreadable",()=>{
  env.dir=mkdtempSync(join(tmpdir(),"mako-conversion-snapshot-"));
  const db=new Database(join(env.dir,"commercial-operation.db"));
  db.exec(`CREATE TABLE finder_handoff_events(businessId TEXT,identity TEXT,observedAt INTEGER,evidence TEXT);
    CREATE TABLE discovery_trial_bindings(trialId INTEGER,businessId TEXT);
    CREATE TABLE portfolio_buyer_keys(key TEXT,buyer TEXT);
    CREATE TABLE portfolio_buyer_seen(business TEXT,buyer TEXT);
    CREATE TABLE portfolio_buyers(id TEXT,review INTEGER);`);
  db.close();
  writeFileSync(join(env.dir,"sales.db"),"unreadable", {mode:0o600});
  withOperationReadSnapshot(()=>operationStore(false,operation=>{
    const result=conversionPriority(operation,"A",100);
    expect(result.available).toBe(false);
    expect(operation.prepare("SELECT 1 n").get()).toEqual({n:1});
  }));
});
