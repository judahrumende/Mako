import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reconcileVentures } from "../commerce/ventures.js";
import { venturePage } from "../commerce/ventures.js";
import { assessBusinessStaffing, recordBusinessOperatingEvidence, readBusinessStaffingAssessment } from "../commerce/team-staffing-assessment.js";

vi.mock("../commerce/growth-service.js",async original=>({...await original<typeof import("../commerce/growth-service.js")>(),growthWorkerActive:()=>true}));

const now=Date.parse("2026-12-20T10:00:00Z");
let home:string;
beforeEach(()=>{
  home=mkdtempSync(join(tmpdir(),"staffing-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  reconcileVentures(["retail","reports"].map((managerId,i)=>({
    key:"method-"+(i+1)+"-plan-1-v1",name:managerId,managerId,brief:"Offer",
    startedAt:now-1000,exposure:0,netCents:null,pending:true,completed:false,priority:1,evidence:"Operating offer"
  })),now);
});
afterEach(()=>{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});});
function business(manager:string){
  return (venturePage().items as {id:string;managerId:string}[]).find(v=>v.managerId===manager)!.id;
}
it("recommends dated stock tracking only for the Business with stock, and invalidates withdrawn evidence",()=>{
  const retail=business("retail"),reports=business("reports");
  recordBusinessOperatingEvidence(retail,"retail",0,{
    offer:{revision:"offer-1",description:"Ship stocked products",fulfilment:"stock"},
    channels:[],commitments:[],access:[],needs:[{kind:"stock-tracking",reference:"stock-ledger",
      revision:"stock-1",observedAt:now-500,dueAt:now+86400000,
      reason:"Count stock before tomorrow's shipment",result:"Reconciled available stock"}]
  },now);
  const first=assessBusinessStaffing(retail,"retail",now);
  expect(first).toMatchObject({businessId:retail,decision:"hire",role:"inventory-manager",
    evidence:[expect.objectContaining({reference:"stock-ledger",observedAt:now-500})]});
  expect(assessBusinessStaffing(retail,"retail",now+1)).toEqual(first);
  expect(assessBusinessStaffing(reports,"reports",now).decision).toBe("none");
  expect(()=>assessBusinessStaffing(retail,"reports",now)).toThrow();
  recordBusinessOperatingEvidence(retail,"retail",1,{
    offer:{revision:"offer-2",description:"Withdrawn",fulfilment:"withdrawn"},
    channels:[],commitments:[],access:[],needs:[]
  },now+2);
  expect(readBusinessStaffingAssessment(retail,"retail")).toBeUndefined();
  expect(assessBusinessStaffing(retail,"retail",now+2).decision).toBe("none");
});

const source={reference:"operating-record",revision:"r1",observedAt:now-500};
const need=(kind:import("../commerce/team-staffing-assessment.js").StaffingNeedKind)=>({
  ...source,kind,reason:"Specific work is required",result:"Verified result",dueAt:now+86400000
});
const offer={revision:"offer-1",description:"Digital report",fulfilment:"digital" as const};
const channel=(kind:"site"|"paid"|"referral"|"other",authorized:boolean,measurable:boolean)=>({
  ...source,kind,authorized,measurable
});

it.each([
  ["audience-plan","marketing",[],{}],
  ["content-assets","content-creator",[],{}],
  ["site-search","seo",[channel("site",true,false)],{}],
  ["paid-acquisition","advertising",[channel("paid",true,true)],{approved:true}],
  ["referral-channel","partnership-finder",[channel("referral",true,false)],{eligible:true}],
  ["supplier-sourcing","supplier-finder",[],{}],
  ["stock-tracking","inventory-manager",[],{}],
  ["purchase","procurement",[],{approved:true}],
  ["technical-defect","developer",[],{}],
  ["visual-design","designer",[],{}],
  ["human-vacancy","recruitment",[],{approved:true}],
] as const)("selects %s only with its own operating evidence", (kind,role,channels,flags)=>{
  const id=business("retail");
  const facts={
    offer:kind==="stock-tracking"?{...offer,fulfilment:"stock" as const}:offer,
    channels:[...channels],commitments:[],access:[],needs:[{...need(kind),...flags}]
  };
  recordBusinessOperatingEvidence(id,"retail",0,facts,now);
  expect(assessBusinessStaffing(id,"retail",now)).toMatchObject({decision:"hire",role,grantsAuthority:false,
    estimatedCost:null,capabilityGap:kind,outcome:"Verified result"});
  const negative={...facts,needs:[],channels:[]};
  recordBusinessOperatingEvidence(id,"retail",1,negative,now+1);
  expect(assessBusinessStaffing(id,"retail",now+1).decision).toBe("none");
});

it("requires authorised channels, measurable ads and an approved human vacancy",()=>{
  const id=business("retail");
  const cases=[
    {kind:"site-search" as const,channels:[channel("site",false,true)]},
    {kind:"paid-acquisition" as const,channels:[channel("paid",true,false)]},
    {kind:"referral-channel" as const,channels:[channel("referral",false,true)]},
    {kind:"human-vacancy" as const,channels:[]},
    {kind:"purchase" as const,channels:[]},
    {kind:"stock-tracking" as const,channels:[]},
  ];
  for(const [i,c] of cases.entries()){
    recordBusinessOperatingEvidence(id,"retail",i,{
      offer,channels:c.channels,commitments:[],access:[],
      needs:[{...need(c.kind),independentUnits:100,availableUnits:0,eligible:true,approved:false}]
    },now+i);
    expect(assessBusinessStaffing(id,"retail",now+i).decision).toBe("none");
  }
});

it("records a stalled connector as blocked and keeps unavailable access unknown",()=>{
  const id=business("retail");
  recordBusinessOperatingEvidence(id,"retail",0,{
    offer,channels:[],commitments:[],access:[{name:"site-api",available:null,revision:"a1"}],
    needs:[{...need("technical-defect"),requiredAccess:["site-api"],blocker:"Connector unavailable"}]
  },now);
  expect(assessBusinessStaffing(id,"retail",now)).toMatchObject({
    decision:"blocked",role:"developer",reason:"Connector unavailable",missingPermissions:["site-api"]
  });
  expect(assessBusinessStaffing(business("reports"),"reports",now).evidence).toEqual([]);
});

it("invalidates a recommendation when the underlying Business offer changes",()=>{
  const id=business("retail");
  recordBusinessOperatingEvidence(id,"retail",0,{
    offer,channels:[],commitments:[],access:[],needs:[need("visual-design")]
  },now);
  expect(assessBusinessStaffing(id,"retail",now).decision).toBe("hire");
  reconcileVentures(["retail","reports"].map((managerId,i)=>({
    key:"method-"+(i+1)+"-plan-1-v1",name:managerId,managerId,brief:managerId==="retail"?"Changed offer":"Offer",
    startedAt:now-1000,exposure:0,netCents:null,pending:true,completed:false,priority:1,evidence:"Operating offer"
  })),now+1);
  expect(readBusinessStaffingAssessment(id,"retail",now+1)).toBeUndefined();
  expect(assessBusinessStaffing(id,"retail",now+1).decision).toBe("none");
});

it("reuses a funded specialist and classifies excess independent work as capacity",async()=>{
  const {createConfiguredAgent}=await import("../local-config.js");
  const {withFinanceDatabase}=await import("../manual-finance.js");
  const {bindBusinessStackRole}=await import("../skills/business-stack.js");
  const {readFileSync,writeFileSync}=await import("node:fs");
  const assignment={method:1,plan:1,revision:"v1",procedure:"Manage",lessons:[],workerCapUsdCents:100};
  for(const [i,id] of ["retail","dev"].entries()){
    const jobId="approved-"+id;
    const dir=await createConfiguredAgent({id,name:id,instructions:"Manage",openRouterKey:"fixture",
      businessAssignment:assignment,proposalJobId:jobId});
    const file=join(dir,"agent.json");
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],unattended:{maxRequestNanos:10000000}}));
    withFinanceDatabase(db=>{
      db.exec(`CREATE TABLE IF NOT EXISTS worker_approvals(jobId TEXT PRIMARY KEY,agentId TEXT,request TEXT,assignment TEXT,reference TEXT,reserved INTEGER,confirmedAt INTEGER,retiredAt INTEGER);
        CREATE TABLE IF NOT EXISTS growth_worker_commitments(jobId TEXT,agentId TEXT,reference TEXT,amountCents INTEGER,actualCents INTEGER,evidence TEXT,closedAt INTEGER)`);
      const request={id,name:id,instructions:"Manage",provider:"openai",approval:{jobId,fingerprint:"abc",lessonIds:[],method:1,plan:1}};
      db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,?,NULL)").run(jobId,id,JSON.stringify(request),JSON.stringify(assignment),id,i+1);
      db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,100,0,NULL,NULL)").run(jobId,id,id);
    });
  }
  const id=business("retail");
  bindBusinessStackRole(id,"developer","dev");
  const facts={offer,channels:[],commitments:[],access:[],needs:[{...need("technical-defect"),independentUnits:2,availableUnits:2}]};
  recordBusinessOperatingEvidence(id,"retail",0,facts,now);
  expect(assessBusinessStaffing(id,"retail",now)).toMatchObject({decision:"reuse",role:"developer"});
  recordBusinessOperatingEvidence(id,"retail",1,{...facts,needs:[{...facts.needs[0],independentUnits:3}]},now+1);
  expect(assessBusinessStaffing(id,"retail",now+1)).toMatchObject({decision:"capacity",role:"developer"});
});
