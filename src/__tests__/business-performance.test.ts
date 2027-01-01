import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {operationStore} from "../commerce/commercial-store.js";
import {DAY,perthDate,evaluateBusinessDays,readBusinessPerformance,runBusinessPerformanceReview,
  recordBusinessAvailability,
  readBusinessPerformanceHistory,type BusinessEvidence} from "../commerce/business-performance.js";

const fixture = vi.hoisted(()=>({
  now:0,available:true,amount:0,cost:0,shared:0,at:0,ambiguous:false,refund:false,reversed:false
}));
vi.mock("../commerce/growth-snapshot.js",()=>({growthSnapshot:()=>({
  configured:true,reconciled:fixture.available,review:{reconciledAt:fixture.now},financial:{verifiedProfitCents:0,
    sharedOrUnallocatedCents:fixture.shared?null:0},
  unallocatedCash:0,unallocatedLabor:0,unallocatedPurchases:0,missingTax:[],acceptedCents:fixture.reversed?0:fixture.amount,
  sharedExpenses:{allocations:fixture.shared?[{businessId:"one",amountCents:fixture.shared,sourceId:"bill",
    periodStart:fixture.at,periodEnd:fixture.at+1,version:1}]:[],holds:[]},
  costAllocations:[],workers:[],economics:[]
})}));
vi.mock("../manual-finance.js",()=>({readFinanceProjection:(fn:Function)=>{
  const rows=fixture.amount?[{reference:"sale",amountCents:fixture.amount,acceptedAt:fixture.at,
    gstCents:0,deliveryCostCents:fixture.cost}]:[];
  return fn(null,{growth:{accepted:()=>fixture.reversed?[]:rows,acceptanceHistory:()=>rows,reconciliation:()=>({reconciledAt:fixture.now}),
    costAllocations:()=>[]},cardFeeHistory:()=>[]});
}}));
vi.mock("../commerce/service-orders.js",()=>({serviceOrders:()=>fixture.amount?
  [{reference:"sale",experimentId:1,accepted:!fixture.reversed,reversed:fixture.reversed}]:[]}));
vi.mock("../commerce/customer-payment-ledger.js",()=>({readCustomerPaymentLedger:()=>({
  payments:fixture.amount?[{reference:"sale",cohort:"1",currency:"AUD",netCents:fixture.reversed?0:fixture.amount,
    amountCents:fixture.amount,observedAt:fixture.at+1000,refundedCents:0,reversedCents:fixture.reversed?fixture.amount:0,
    history:[{state:"settled",observedAt:fixture.at-1,netCents:fixture.amount}],
    state:fixture.reversed?"reversed":fixture.refund?"refunded":"settled",paidAt:fixture.at-1,independentAt:fixture.at-1,
    timePrecision:fixture.ambiguous?"date":"instant"}]:[],review:[]
})}));

const start=Date.parse("2026-12-03T00:00:00+08:00");
const at=(n:number)=>start+n*DAY;
function evidence():BusinessEvidence {
  return {businessId:"one",openedAt:start,coveredUntil:at(40),events:[],availability:[],gaps:[]};
}
const sale=(n:number,cents:number)=>({id:"sale-"+n,at:at(n),kind:"sale" as const,cents});

describe("Perth Business clock",()=>{
  it.each([[69999,"improving"],[70000,"retained"],[70001,"retained"]] as const)(
    "compares %i cents without daily rounding",(amount,state)=>{
      const input=evidence();
      input.openedAt=start-7*3600000;
      input.events=[sale(-1,90000),sale(6,amount),sale(7,99999)];
      expect(evaluateBusinessDays(input,at(7)-1)).toHaveLength(6);
      expect(evaluateBusinessDays(input,at(7)).at(-1)).toMatchObject({day:"2026-12-09",state,weeklyNetCents:amount});
    });
  it("keeps one deadline, recovers, then starts a different decline across the year boundary",()=>{
    const input=evidence();
    input.events=[sale(13,70000)];
    const rows=evaluateBusinessDays(input,at(32));
    expect(rows.slice(6,13).every(r=>r.recovery?.dueOn===perthDate(at(13)))).toBe(true);
    expect(rows[13]).toMatchObject({state:"retained",recovery:null});
    expect(rows[20].recovery).toMatchObject({failedOn:perthDate(at(20)),dueOn:perthDate(at(27))});
    expect(rows[27].state).toBe("closed");
    expect(rows[31].day).toBe("2027-01-03");
  });
  it("counts zero and partial days, preserves outage cash and extends only the affected deadline",()=>{
    const input=evidence();
    input.availability=[
      {id:"partial",kind:"technical",independent:true,start:at(0)+1,end:at(1)},
      {id:"local",kind:"technical",independent:false,start:at(2),end:at(3)},
      {id:"verified",kind:"technical",independent:true,start:at(9),end:at(10)}];
    input.events=[sale(9,99999)];
    const rows=evaluateBusinessDays(input,at(15));
    expect(rows[6].recovery?.dueOn).toBe(perthDate(at(13)));
    expect(rows[9]).toMatchObject({netCents:99999,coverage:"outage",weeklyNetCents:0});
    expect(rows[13].recovery?.dueOn).toBe(perthDate(at(14)));
    expect(rows[14].state).toBe("closed");
  });
  it("keeps missing coverage, monitoring gaps and conflicting evidence unresolved",()=>{
    const input=evidence();
    input.events=[sale(1,50000),sale(1,50000)];
    expect(evaluateBusinessDays(input,at(7)).at(-1)?.weeklyNetCents).toBe(50000);
    input.events.push(sale(1,40000));
    expect(evaluateBusinessDays(input,at(25)).at(-1)?.state).toBe("unresolved");
    input.events=[];
    input.availability=[{id:"gap",kind:"uncertain",start:at(8),end:at(9),independent:true}];
    expect(evaluateBusinessDays(input,at(20)).at(-1)).toMatchObject({state:"unresolved",acceptsNewOrders:true});
    input.availability=[];
    input.coveredUntil=at(13);
    expect(evaluateBusinessDays(input,at(14)).at(-1)?.state).toBe("unresolved");
  });
});

describe("operation store replay",()=>{
  let home:string;
  beforeEach(()=>{
    home=mkdtempSync(join(tmpdir(),"mako-performance-"));
    vi.stubEnv("ARCHIPELAGO_HOME",home);
    Object.assign(fixture,{available:true,now:at(7),at:at(1),amount:70001,cost:1,shared:0,refund:false,reversed:false,ambiguous:false});
    operationStore(true,db=>{
      db.exec(`CREATE TABLE portfolio_admissions(businessId TEXT,openedAt INTEGER,trial INTEGER);
        CREATE TABLE obligations(businessId TEXT,permission TEXT);
        INSERT INTO obligations VALUES ('one','existing only')`);
      db.prepare("INSERT INTO portfolio_admissions VALUES(?,?,1),(?,?,2)").run("one",start,"two",start);
    });
  });
  afterEach(()=>{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});});
  it("reconciles real adapter inputs once per day and retains earlier evidence after late costs and refunds",()=>{
    expect(readBusinessPerformance(at(7)).overdue).toBe(2);
    expect(runBusinessPerformanceReview(fixture.now).items[0]).toMatchObject({state:"retained",weeklyNetCents:70000});
    runBusinessPerformanceReview(fixture.now);
    expect(readBusinessPerformanceHistory("one")).toHaveLength(7);
    fixture.shared=1;
    expect(runBusinessPerformanceReview(fixture.now).items[0]).toMatchObject({state:"unresolved",weeklyNetCents:null});
    fixture.refund=true;
    expect(runBusinessPerformanceReview(fixture.now).items[0].state).toBe("unresolved");
    expect(readBusinessPerformanceHistory("one").filter(r=>r.day===perthDate(at(6))).at(-1)?.state).toBe("unresolved");
    expect(readBusinessPerformanceHistory("two")).toHaveLength(14);
  });
  it("links a verified reversal to the original earning day and retains the delivery expense",()=>{
    runBusinessPerformanceReview(fixture.now);
    fixture.reversed=true;
    expect(runBusinessPerformanceReview(fixture.now).items[0]).toMatchObject({state:"improving",weeklyNetCents:-1});
    const revised=readBusinessPerformanceHistory("one").find(r=>r.revision===2 && r.day===perthDate(fixture.at));
    expect(revised?.events.find(e=>e.kind==="refund")).toMatchObject({
      at:fixture.at,sourceAt:fixture.at+1000,cents:-70001
    });
  });
  it("keeps source time precision and refuses stale reviews after a later identical read",()=>{
    fixture.ambiguous=true;
    fixture.at=at(3)-1;
    expect(runBusinessPerformanceReview(fixture.now).items[0].state).toBe("retained");
    const history=readBusinessPerformanceHistory("one");
    expect(history[2].events.find(e=>e.kind==="sale")).toMatchObject({
      at:fixture.at,sourceAt:fixture.at-1,precision:"date"
    });
    runBusinessPerformanceReview(fixture.now+5000);
    fixture.amount=0;
    runBusinessPerformanceReview(fixture.now+1000);
    expect(readBusinessPerformanceHistory("one")).toHaveLength(7);
    expect(readBusinessPerformance(fixture.now+5000).items[0].state).toBe("retained");
  });
  it("rolls back an interruption, catches up a month, and closes sales without moving any obligations",()=>{
    fixture.amount=0;
    recordBusinessAvailability("one",{id:"provider",kind:"technical",start:at(10),end:at(11),independent:true},1);
    runBusinessPerformanceReview(fixture.now);
    operationStore(true,db=>db.exec(`CREATE TRIGGER crash BEFORE INSERT ON business_performance
      WHEN NEW.day='2026-12-17' BEGIN SELECT RAISE(ABORT,'interrupted'); END`));
    fixture.now=at(31);
    expect(()=>runBusinessPerformanceReview(fixture.now)).toThrow("interrupted");
    expect(readBusinessPerformanceHistory("one")).toHaveLength(7);
    operationStore(true,db=>db.exec("DROP TRIGGER crash"));
    expect(runBusinessPerformanceReview(fixture.now).counts.closed).toBe(2);
    expect(runBusinessPerformanceReview(fixture.now).overdue).toBe(0);
    for (const [id,index] of [["one",14],["two",13]] as const) {
      const history=readBusinessPerformanceHistory(id);
      expect(history).toHaveLength(31);
      expect(history.find(r=>r.state==="closed")?.day).toBe(perthDate(at(index)));
    }
    expect(operationStore(false,db=>db.prepare("SELECT * FROM obligations").all()))
      .toEqual([{businessId:"one",permission:"existing only"}]);
    fixture.available=false;
    expect(runBusinessPerformanceReview(fixture.now).items[0]).toMatchObject({state:"unresolved",acceptsNewOrders:false});
  });
});
