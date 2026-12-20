import {describe,expect,it} from "vitest";
import {assessWorkload} from "../commerce/workload-assessment.js";

const base=()=>({businessId:"b",requesterId:"a",role:"delivery",now:1000,
  units:Array.from({length:40},(_,i)=>({id:String(i),kind:"order",dueAt:26000,
    estimateMs:1000,independent:true,blocker:null,arrivedAt:900})),
  capacity:[{businessId:"b",agentId:"a",role:"delivery",start:1000,end:26000,
    unavailable:[],commitments:[],observedAt:1000,source:"confirmed slots",kind:"active" as const}],
  observations:[{kind:"order",durationMs:1000,finishedAt:950}]});

describe("scoped workload",()=>{
  it("finds a gap after commitments and removes it for confirmed additional capacity",()=>{
    const input=base();
    expect(assessWorkload(input).windows[0].gapMs).toBe(15000);
    expect(assessWorkload(input).recommendation).toBe("clone");
    input.capacity.push({...input.capacity[0],agentId:"peer",end:16000,kind:"approved" as "active"});
    expect(assessWorkload(input).windows[0].gapMs).toBe(0);
  });
});

it("checks each deadline and separates dependencies and other Businesses",()=>{
  const input=base();
  input.units=[
    {id:"urgent",kind:"urgent",dueAt:2000,estimateMs:2000,independent:true,blocker:null,arrivedAt:900},
    {id:"later",kind:"later",dueAt:26000,estimateMs:1000,independent:true,blocker:null,arrivedAt:900},
    ...(["buyer input","serial review","provider throttling","funding","carrier outage"] as const)
      .map((blocker,i)=>({id:"blocked"+i,kind:"order",dueAt:2000,estimateMs:1000,independent:true,blocker,arrivedAt:900}))
  ] as typeof input.units;
  input.capacity.push({...input.capacity[0],businessId:"foreign",agentId:"foreign"});
  input.observations.push({kind:"urgent",durationMs:2000,finishedAt:950},{kind:"later",durationMs:1000,finishedAt:950});
  const result=assessWorkload(input);
  expect(result.windows.map(w=>w.gapMs)).toEqual([1000,0]);
  expect(result.blockers).toHaveLength(5);
  expect(result.recommendation).toBe("clone");
  expect(assessWorkload(input).revision).toBe(result.revision);
  input.units[0].dueAt=4000;
  expect(assessWorkload(input).revision).not.toBe(result.revision);
});

it("reuses qualified capacity, deduplicates commitments and labels stale evidence",()=>{
  const input=base();
  input.capacity[0].unavailable=[{start:1000,end:3000}];
  input.capacity[0].commitments=[{start:2000,end:4000}];
  input.capacity.push({...input.capacity[0],agentId:"peer",end:19000,unavailable:[],commitments:[]});
  expect(assessWorkload(input).windows[0].totalMs).toBe(40000);
  expect(assessWorkload(input).recommendation).toBe("reuse");
  input.observations[0].finishedAt=-2000000000;
  expect(assessWorkload(input).confidence).toBe("low");
  expect(assessWorkload(input).missing).toContain("Observed duration for order");
});

it("requires sustained growth across three complete days",()=>{
  const day=86400000;
  const input={...base(),now:4*day,units:[{id:"open",kind:"order",dueAt:null,estimateMs:1000,independent:true,blocker:null,arrivedAt:day}],
    capacity:[{...base().capacity[0],start:4*day,end:5*day,observedAt:4*day}],
    observations:[{kind:"order",durationMs:1000,finishedAt:day}],
    events:[{at:day+1,kind:"arrival" as const},{at:day+2,kind:"completion" as const},
      {at:2*day+1,kind:"arrival" as const},{at:3*day+1,kind:"arrival" as const}]};
  expect(assessWorkload(input).sustained).toBe(false);
  input.events.splice(1,1);
  expect(assessWorkload(input).recommendation).toBe("review-growth");
});

it("does not divide a single serial unit across two peers",()=>{
  const input={...base(),units:[{id:"one",kind:"order",dueAt:2000,estimateMs:2000,
    independent:true,blocker:null,arrivedAt:900}],
    capacity:[{...base().capacity[0],end:2000},{...base().capacity[0],agentId:"peer",end:2000}],
    observations:[{kind:"order",durationMs:2000,finishedAt:950}]};
  expect(assessWorkload(input).windows[0]).toMatchObject({totalMs:2000,gapMs:1000,indivisibleGapMs:1000});
});
