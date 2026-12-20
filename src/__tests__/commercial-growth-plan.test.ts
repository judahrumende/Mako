import {describe,expect,it} from "vitest";
import {calculateCommercialGrowthPlan} from "../commerce/commercial-growth-plan.js";

const evidence={
  observedDays:30,deliveredOrders:10,newBuyers:6,activeBuyers:6,
  eligibleBuyers:4,retainedBuyers:2,contributionCents:50000,netReceiptsCents:100000,
  largestBuyerCents:40000,settlementDelayMs:0,availableSlots:100,capacityWindowMs:30*86400000,
};
const policy={reconciled:true,reserveShortfallCents:0,growthAvailableCents:1000,obligationsClear:true};

describe("commercial growth planning",()=>{
  it("bounds monthly volume by observed throughput and shows concentration sensitivity",()=>{
    const plan=calculateCommercialGrowthPlan(evidence,policy);
    expect(plan.scenarios.map(s=>s.day)).toEqual([30,90,180,365]);
    expect(plan.scenarios[0]).toMatchObject({orders:9,contributionCents:45000,withoutLargestBuyerCents:27000});
    expect(plan.scenarios[1]).toMatchObject({orders:29,contributionCents:145000});
    expect(plan.authorizesSpending).toBe(false);
  });
  it("keeps missing evidence unknown and declines expansion when obligations or reserves are unresolved",()=>{
    const unknown=calculateCommercialGrowthPlan({...evidence,eligibleBuyers:null},policy);
    expect(unknown.scenarios[0].contributionCents).toBeNull();
    expect(unknown.decision).toBe("decline expansion");
    const blocked=calculateCommercialGrowthPlan(evidence,{...policy,reserveShortfallCents:1});
    expect(blocked.decision).toBe("decline expansion");
    expect(blocked.authorizesSpending).toBe(false);
    expect(calculateCommercialGrowthPlan(evidence,{...policy,obligationsClear:false}).decision).toBe("decline expansion");
  });
  it("separates conditional future throughput from current slots and never expands from zero slots",()=>{
    const short=calculateCommercialGrowthPlan({...evidence,availableSlots:2,capacityWindowMs:7*86400000},policy);
    expect(short.scenarios[0]).toMatchObject({orders:9,withinWindowOrders:2,beyondWindowOrders:7});
    const none=calculateCommercialGrowthPlan({...evidence,availableSlots:0,capacityWindowMs:7*86400000},policy);
    expect(none.scenarios.every(s=>s.orders===0)).toBe(true);
    expect(none.decision).toBe("decline expansion");
    const tooLate=calculateCommercialGrowthPlan({...evidence,availableSlots:2,capacityWindowMs:7*86400000,
      settlementDelayMs:30*86400000},policy);
    expect(tooLate.decision).toBe("decline expansion");
  });
  it("accounts for settlement lag and refuses invalid or loss-making evidence",()=>{
    const delayed=calculateCommercialGrowthPlan({...evidence,settlementDelayMs:15*86400000},policy);
    expect(delayed.scenarios[0].orders).toBe(4);
    expect(calculateCommercialGrowthPlan({...evidence,availableSlots:2},policy).scenarios[0].orders).toBe(2);
    expect(calculateCommercialGrowthPlan({...evidence,availableSlots:null},policy).decision).toBe("decline expansion");
    expect(calculateCommercialGrowthPlan({...evidence,contributionCents:-1},policy).decision).toBe("decline expansion");
    expect(calculateCommercialGrowthPlan({...evidence,retainedBuyers:5},policy).scenarios[0].orders).toBeNull();
  });
});

import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {vi} from "vitest";
import {readCommercialGrowthPlan} from "../commerce/commercial-growth-evidence.js";
import {judgePortfolio} from "../commerce/commercial-judge.js";

it("makes the normal Judge expose the read-only plan and keeps an empty fleet unknown",()=>{
  const home=mkdtempSync(join(tmpdir(),"growth-plan-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const plan=readCommercialGrowthPlan();
    expect(plan).toEqual({availability:"available",plans:[],recurring:[],authorizesSpending:false});
    const judge=judgePortfolio({reconciled:false,unallocatedCash:0,unallocatedLabor:0,
      unallocatedPurchases:0,missingTax:[],experimentEconomics:[]},[],Date.now(),plan);
    expect(judge.growthPlan).toEqual(plan);
    expect(judge.reason).toContain("Growth review");
    expect(judge.winner).toBeNull();
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
